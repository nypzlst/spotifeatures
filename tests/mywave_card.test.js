// Пульт «Моей волны»: показывает только трек волны (не трек из плейлиста) и зеленеет кнопка «В плейлист» после F7.
// Usage: node mywave_card.test.js <path-to-myWave.js>
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function setup() {
    const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window;
    w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (/^create/.test(k) ? () => ({ addColorStop() {} }) : () => {}) });
    const store = { "sqa:targetPlaylistUri": "spotify:playlist:target", "sqa:targetPlaylistName": "Солянка" };
    const st = { item: null, ctx: "", toggles: 0, plays: [] };
    const track = (id) => ({ uri: "spotify:track:" + id, name: "Song " + id, artists: [{ name: "Artist " + id }], images: [{ url: "https://i.scdn.co/image/" + id, width: 300 }] });
    w.Spicetify = {
        Player: {
            get data() { return { item: st.item, context: { uri: st.ctx } }; },
            isPlaying: () => true, togglePlay: () => { st.toggles++; }, next() {}, back() {},
            getProgress: () => 1000, getDuration: () => 200000, getVolume: () => 0.5,
            addEventListener() {}, removeEventListener() {},
        },
        Platform: { PlaylistAPI: { getContents: async () => ({ items: [] }) }, PlayerAPI: { play: async (ctx) => { st.plays.push(ctx); } }, LibraryAPI: {} },
        CosmosAsync: {}, LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        Topbar: { Button: function () {} }, Menu: { Item: function () { this.register = () => {}; } }, showNotification() {},
    };
    w.requestAnimationFrame = (f) => setTimeout(f, 50); w.cancelAnimationFrame = clearTimeout;
    w.eval(fs.readFileSync(path.join(__dirname, "..", "extension", "sfCore.js"), "utf8")); w.eval(src);
    return { w, st, track };
}
const q = (w, s) => w.document.querySelector(s);

(async () => {
    // 1. Играет плейлист (волна не включена) — пульт не показывает чужой трек
    {
        const { w, st, track } = setup();
        st.item = track("playlist"); st.ctx = "spotify:playlist:mine";
        w.__sfMyWave.open(); await sleep(30);
        const card = q(w, ".sf-mw-now");
        check("playlist track: card is idle", card.classList.contains("idle"));
        check("playlist track: its title is not shown", !q(w, ".sf-mw-now-title").textContent.includes("Song playlist"), q(w, ".sf-mw-now-title").textContent);
        check("playlist track: its cover is not shown", !q(w, ".sf-mw-cover").getAttribute("src") && !q(w, ".sf-mw-bg-cover").getAttribute("src"));
        check("playlist track: card says the wave isn't playing", /Волна не играет/.test(q(w, ".sf-mw-now-title").textContent) && /другая музыка/.test(q(w, ".sf-mw-now-artist").textContent));
        const css = q(w, "#sf-mywave-css").textContent;
        check("idle hides seek bar, add/like/dislike and prev/next", /\.sf-mw-now\.idle \.sf-mw-transport,\s*\.sf-mw-now\.idle \.sf-mw-actions,\s*\.sf-mw-now\.idle \.sf-mw-ctl-btn:not\(\.play\)\s*\{\s*display:\s*none/.test(css));
        q(w, ".sf-mw-ctl-btn.play").click();
        await sleep(20);
        check("▶ in idle card starts the wave, doesn't toggle the playlist", st.toggles === 0, `toggles=${st.toggles}`);
    }
    // 2. Играет волна — пульт показывает её трек
    {
        const { w, st, track } = setup();
        st.item = track("wave"); st.ctx = "spotify:internal:spotifeatures-wave:1";
        w.__sfMyWave.state.active = true;
        w.__sfMyWave.open(); await sleep(30);
        check("wave track: card is not idle", !q(w, ".sf-mw-now").classList.contains("idle"));
        check("wave track: title and cover shown", q(w, ".sf-mw-now-title").textContent === "Song wave" && q(w, ".sf-mw-cover").getAttribute("src") === "https://i.scdn.co/image/wave");
        q(w, ".sf-mw-ctl-btn.play").click();
        check("▶ on wave card toggles playback", st.toggles === 1);

        // 3. F7 из игры: quickAddPlaylist шлёт sf:quickadd — кнопка зеленеет
        const btn = q(w, ".sf-mw-fb-btn.add");
        check("before F7: button idle", btn.dataset.state === "idle" && !btn.classList.contains("done"), btn.textContent);
        w.dispatchEvent(new w.CustomEvent("sf:quickadd", { detail: { status: "added", trackUri: "spotify:track:wave", targetUri: "spotify:playlist:other" } }));
        await sleep(10);
        check("F7 into another playlist: button stays idle", !btn.classList.contains("done"));
        w.dispatchEvent(new w.CustomEvent("sf:quickadd", { detail: { status: "added", trackUri: "spotify:track:wave", targetUri: "spotify:playlist:target" } }));
        await sleep(10);
        check("after F7: button green «Добавлено»", btn.classList.contains("done") && btn.textContent.includes("Добавлено"), btn.textContent);
        st.item = track("wave2");
        w.__sfMyWave.open(); await sleep(30);
        const btn2 = q(w, ".sf-mw-fb-btn.add");
        check("next track: button idle again", !btn2.classList.contains("done"), btn2.textContent);
        w.dispatchEvent(new w.CustomEvent("sf:quickadd", { detail: { status: "duplicate", trackUri: "spotify:track:wave2", targetUri: "spotify:playlist:target" } }));
        await sleep(10);
        check("F7 on a track already there: «Уже в плейлисте»", btn2.classList.contains("done") && btn2.textContent.includes("Уже в плейлисте"), btn2.textContent);
    }
    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED"); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

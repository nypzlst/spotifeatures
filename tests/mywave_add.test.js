// Add-to-playlist marker + titlebar strip
const fs = require("fs");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
    const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window;
    w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (/^create/.test(k) ? () => ({ addColorStop() {} }) : () => {}) });
    const store = { "sqa:targetPlaylistUri": "spotify:playlist:target", "sqa:targetPlaylistName": "Солянка" };
    const playlist = ["spotify:track:old"];
    const st = { item: { uri: "spotify:track:new", name: "New" } };
    w.Spicetify = { Player: { get data() { return { item: st.item, context: {} }; }, isPlaying: () => true, addEventListener() {}, removeEventListener() {} },
        Platform: { PlaylistAPI: { getContents: async () => ({ items: playlist.map((uri) => ({ uri })) }), add: async (pl, uris, _, opts) => { st.silent = opts?.silent; await sleep(30); playlist.push(...uris); } }, PlayerAPI: {}, LibraryAPI: {} },
        CosmosAsync: {}, LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } }, Topbar: { Button: function () {} }, Menu: { Item: function () { this.register = () => {}; } }, showNotification() {} };
    w.requestAnimationFrame = (f) => setTimeout(f, 50); w.cancelAnimationFrame = clearTimeout;
    w.eval(require("fs").readFileSync(require("path").join(__dirname, "..", "extension", "sfCore.js"),"utf8")); w.eval(src);
    w.__sfMyWave.open();
    await sleep(20);
    const btn = w.document.querySelector(".sf-mw-fb-btn.add");
    check("no black titlebar strip", !w.document.querySelector(".sf-mw-titlebar"));
    check("idle state before adding", btn.dataset.state === "idle" && !btn.classList.contains("done"), btn.textContent);
    btn.click();
    await sleep(5);
    check("busy state while adding", btn.textContent.includes("Добавляю"), btn.textContent);
    await sleep(80);
    check("marked as added (green + check + text)", btn.classList.contains("done") && btn.classList.contains("pop") && btn.textContent.includes("Добавлено"), btn.textContent);
    check("only our message: Spotify is asked to stay silent", st.silent === true);
    st.item = { uri: "spotify:track:other" };
    w.__sfMyWave.open(); await sleep(30);
    const btn2 = w.document.querySelector(".sf-mw-fb-btn.add");
    check("next track resets the marker", !btn2.classList.contains("done"), btn2.textContent);
    st.item = { uri: "spotify:track:old" };
    w.__sfMyWave.open(); await sleep(30);
    const btn3 = w.document.querySelector(".sf-mw-fb-btn.add");
    check("track already in playlist shows «Уже в плейлисте»", btn3.classList.contains("done") && btn3.textContent.includes("Уже в плейлисте"), btn3.textContent);
    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED"); process.exit(fail ? 1 : 0);
})();

// Harness: runs myWave.js in jsdom with mocked Spicetify. Usage: node mywave.test.js <myWave.js>
const fs = require("fs");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) failures++; };

function mkTrack(i, o = {}) {
    return { uri: `spotify:track:t${i}`, name: o.name || `Song ${i}`, artists: [{ name: o.artist || `Artist ${i % 7}` }], duration: { milliseconds: 200000 }, isExplicit: !!o.explicit, isPlayable: o.playable !== false };
}
const radio = [];
for (let i = 0; i < 40; i++) radio.push(mkTrack(i));
radio.push(mkTrack(100, { name: "Hit (Sped Up)" }), mkTrack(101, { name: "Hit - Live" }), mkTrack(102, { explicit: true, name: "Dirty" }), mkTrack(103, { playable: false, name: "Greyed" }));

function setup() {
    const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window;
    w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (k === "createRadialGradient" ? () => ({ addColorStop() {} }) : () => {}) });
    const st = { playing: false, ctx: "", item: null, pauses: 0, played: [] };
    const store = {};
    w.Spicetify = {
        Player: {
            get data() { return { item: st.item, context: { uri: st.ctx } }; },
            isPlaying: () => st.playing,
            pause: () => { st.pauses++; st.playing = false; },
            togglePlay: () => { st.playing = !st.playing; },
            next() {}, back() {}, playUri: async () => {},
            addEventListener() {}, removeEventListener() {},
        },
        Platform: {
            PlaylistAPI: { getContents: async () => ({ items: radio }) },
            PlayerAPI: {
                play: async (ctx) => { st.ctx = ctx.uri; st.played = ctx.pages[0].items.map((x) => x.uri); st.item = { uri: st.played[0], name: "First", artists: [{ name: "A" }] }; st.playing = true; },
                addToQueue: async () => {},
            },
            LibraryAPI: { getTracks: async () => ({ items: [{ uri: "spotify:track:seed" }] }) },
        },
        CosmosAsync: { get: async () => ({ mediaItems: [{ uri: "spotify:playlist:radio" }] }) },
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        Topbar: { Button: function () {} },
        Menu: { Item: function () { this.register = () => {}; } },
        showNotification() {},
    };
    w.requestAnimationFrame = (f) => setTimeout(f, 50);
    w.cancelAnimationFrame = (id) => clearTimeout(id);
    w.eval(require("fs").readFileSync(require("path").join(__dirname, "..", "extension", "sfCore.js"),"utf8")); w.eval(src);
    return { w, st, store };
}
const ov = (w) => w.document.getElementById("sf-mywave-overlay");
const btnByText = (w, txt) => Array.from(w.document.querySelectorAll("#sf-mywave-overlay button")).find((b) => b.textContent.includes(txt));

(async () => {
    // 1. Close while wave is playing -> pause + overlay removed + wave off
    {
        const { w, st } = setup();
        w.__sfMyWave.open();
        check("overlay opens", !!ov(w));
        await w.__sfMyWave.start();
        await sleep(450);
        check("wave started from internal context", st.ctx.startsWith("spotify:internal:spotifeatures-wave") && st.playing);
        const css = w.document.getElementById("sf-mywave-css").textContent;
        // Spotify вычитает no-drag из drag независимо от вложенности: no-drag на весь оверлей = окно не тянется
        const rootRule = ((css.replace(/\/\*[\s\S]*?\*\//g, "").match(/#sf-mywave-overlay\s*\{([^}]*)\}/) || [])[1] || "").trim();
        check("overlay itself has no app-region (a full-screen no-drag would cancel every drag region)", rootRule && !/app-region/.test(rootRule), rootRule.slice(0, 80));
        check("clickable things are no-drag (clicks not eaten by window drag region)",
            /:is\(button, input[^)]*\.sf-mw-orb-wrap[^)]*\)\s*\{\s*-webkit-app-region:\s*no-drag/.test(css));
        const drag = ov(w).querySelector(".sf-mw-drag");
        check("window can be dragged by the top: full-width drag strip is the overlay's first child",
            drag && ov(w).firstElementChild === drag && /\.sf-mw-drag\s*\{[^}]*-webkit-app-region:\s*drag/.test(css) && /\.sf-mw-drag\s*\{[^}]*left:\s*0[^}]*right:\s*0/.test(css));
        btnByText(w, "Выключить волну").click();
        check("«Выключить волну» closes overlay", !ov(w));
        check("«Выключить волну» pauses the wave track", st.pauses === 1 && !st.playing);
        check("wave deactivated after close", w.__sfMyWave.state.active === false);
    }
    // 2. Minimize keeps playing
    {
        const { w, st } = setup();
        w.__sfMyWave.open();
        await w.__sfMyWave.start();
        await sleep(450);
        btnByText(w, "Свернуть").click();
        check("«Свернуть» hides overlay without pausing", !ov(w) && st.pauses === 0 && st.playing && w.__sfMyWave.state.active);
        w.__sfMyWave.open();
        w.document.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape" }));
        check("Esc minimizes without pausing", !ov(w) && st.pauses === 0);
    }
    // 3. Close when user plays something else -> no pause
    {
        const { w, st } = setup();
        w.__sfMyWave.open();
        await w.__sfMyWave.start();
        await sleep(450);
        st.ctx = "spotify:playlist:other"; st.item = { uri: "spotify:track:zzz" };
        btnByText(w, "Выключить волну").click();
        check("«Выключить волну» doesn't pause non-wave music", st.pauses === 0 && st.playing);
        check("«Выключить волну» turns the wave off even when other music plays", !w.__sfMyWave.state.active);
        w.__sfMyWave.open();
        btnByText(w, "Свернуть").click();
        check("«Свернуть» after it keeps the wave off and music playing", !w.__sfMyWave.state.active && st.playing);
    }
    // 4. Advanced filters
    {
        const { w, st } = setup();
        Object.assign(w.__sfMyWave.state.settings, { versions: "original", explicit: "clean", artistVariety: "1", batchSize: "20" });
        await w.__sfMyWave.start();
        await sleep(450);
        for (let k = 0; k < 40 && w.__sfMyWave.state.refillInFlight; k++) await sleep(50);
        const p = w.__sfMyWave.state.queuedUris.slice(); // первая пачка + дочищенный в фоне остаток
        check("filters: no sped up/live/explicit/unplayable", !p.some((u) => /t10[0-3]$/.test(u)), p.join(","));
        check("batch size 20 respected", p.length <= 20, `len=${p.length}`);
        check("artist variety 1: unique main artists", p.length === 7, `len=${p.length} (7 distinct artists in mock)`);
    }
    // 5. Pill click marks dirty and shows apply bar
    {
        const { w } = setup();
        w.__sfMyWave.open();
        await w.__sfMyWave.start();
        await sleep(450);
        btnByText(w, "Без explicit").click();
        check("setting change → dirty + apply bar shown", w.__sfMyWave.state.dirty && w.document.querySelector(".sf-mw-applybar").classList.contains("show"));
        check("new pill becomes active", btnByText(w, "Без explicit").classList.contains("active"));
    }
    console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
    process.exit(failures ? 1 : 0);
})();

// Taste memory, saved presets, fullscreen visualizer
const fs = require("fs");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const store = {};
const META = { "spotify:track:liked": { 222: { bpm: 176 }, 95: { energy: 0.92, valence: 0.5 } } };
const mk = (p, n) => Array.from({ length: n }, (_, i) => ({ uri: `spotify:track:${p}${i}`, name: p + i, artists: [{ name: p + i }], duration: { milliseconds: 200000 }, isPlayable: true }));

function boot() {
    const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window;
    const calls = { scale: [] };
    w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (k === "setTransform" ? (...a) => calls.scale.push(a[0]) : /^create/.test(k) ? () => ({ addColorStop() {} }) : () => {}) });
    const P = { plays: 0 };
    w.Spicetify = {
        Player: { data: { item: { uri: "spotify:track:liked", name: "Liked Song", artists: [{ name: "Fav Artist" }] }, context: { uri: "" } }, isPlaying: () => true, getProgress: () => 0, getDuration: () => 100000, addEventListener() {}, removeEventListener() {}, next() {}, back() {}, playUri: async () => {} },
        Platform: {
            PlaylistAPI: { getContents: async () => ({ items: mk("t", 30) }) },
            PlayerAPI: { play: async () => { P.plays++; } },
            LibraryAPI: { getTracks: async () => ({ items: [] }) },
            MetadataExtensionsAPI: { fetch: async (...args) => { const o = {}; for (const [u] of args) if (META[u]) o[u] = META[u]; return o; } },
        },
        GraphQL: { Definitions: {}, Request: async () => ({}) },
        CosmosAsync: { get: async () => ({ mediaItems: [{ uri: "spotify:playlist:r" }] }) },
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        Topbar: { Button: function () {} }, Menu: { Item: function () { this.register = () => {}; } }, showNotification() {},
    };
    w.requestAnimationFrame = (f) => setTimeout(() => f(performance.now()), 30); w.cancelAnimationFrame = clearTimeout;
    w.eval(require("fs").readFileSync(require("path").join(__dirname, "..", "extension", "sfCore.js"),"utf8")); w.eval(src);
    return { w, P, calls };
}
const btn = (w, text) => [...w.document.querySelectorAll("button")].find((b) => b.textContent.trim() === text);

(async () => {
    store["sf:myWaveSettings_v1"] = JSON.stringify({ mood: "gaming", tempo: "fast", experimental: true, visualizer: "orb", stillOrb: true });
    // ---- 1. taste memory
    const A = boot();
    A.w.__sfMyWave.open(); await sleep(30);
    btn(A.w, "Больше такого").click(); await sleep(500);
    const shiftA = A.w.__sfMyWave.state.expStats; // may be null (no wave started) — use storage
    const saved = JSON.parse(store["sf:myWaveTaste_v1"] || "null");
    check("likes saved to storage", saved && saved.moods.gaming && saved.moods.gaming.seeds.includes("spotify:track:liked") && saved.artists.some(([k, v]) => k === "fav artist" && v > 0), JSON.stringify(saved && saved.moods.gaming));
    check("tempo shift saved for this mood", saved.moods.gaming.bpmShift > 0, String(saved.moods.gaming.bpmShift));
    const B = boot(); // restart
    const st = B.w.__sfMyWave.state;
    check("after restart: liked seed and artist score restored", st.boostedSeeds.includes("spotify:track:liked") && st.artistScores.get("fav artist") > 0);
    st.settings.mood = "chill";
    check("taste is per mood (chill has no gaming likes)", st.boostedSeeds.length === 0);
    st.settings.mood = "gaming";
    B.w.__sfMyWave.open(); await sleep(30);
    const tasteText = B.w.document.querySelector(".sf-mw-taste-text").textContent;
    check("taste card shows what is remembered", /1 нравится/.test(tasteText) && /1 «больше такого»/.test(tasteText), tasteText);
    const reset = B.w.document.querySelector(".sf-mw-pill.danger");
    reset.click(); await sleep(10);
    check("«Забыть всё» asks for a second click", st.artistScores.size === 1 && /Точно/.test(reset.textContent));
    reset.click(); await sleep(10);
    check("second click forgets everything", st.artistScores.size === 0 && st.boostedSeeds.length === 0 && !store["sf:myWaveTaste_v1"]);
    btn(B.w, "Только эта сессия").click(); await sleep(10);
    btn(B.w, "Больше такого").click(); await sleep(500);
    check("«Только эта сессия» does not write to storage", !store["sf:myWaveTaste_v1"]);
    btn(B.w, "Помнить").click(); await sleep(10);

    // ---- 2. presets
    const C = boot();
    C.w.__sfMyWave.open(); await sleep(30);
    btn(C.w, "+ Сохранить текущие").click(); await sleep(10);
    const name = C.w.document.querySelector(".sf-mw-mp-name");
    name.value = "Кач"; btn(C.w, "Сохранить").click(); await sleep(20);
    check("preset saved", JSON.parse(store["sf:myWavePresets_v1"]).some((p) => p.name === "Кач" && p.settings.mood === "gaming" && p.settings.tempo === "fast"));
    const chip = () => [...C.w.document.querySelectorAll(".sf-mw-mp-chip")].find((c) => c.textContent.includes("Кач"));
    check("chip shown and active (settings match)", chip() && chip().classList.contains("active"));
    C.w.__sfMyWave.state.settings.mood = "chill"; C.w.__sfMyWave.state.settings.tempo = "slow";
    [...C.w.document.querySelectorAll(".sf-mw-mood")].find((t) => t.dataset.val === "rave").click(); await sleep(20);
    check("chip no longer active after changes", !chip().classList.contains("active"));
    const playsBefore = C.P.plays;
    chip().querySelector(".sf-mw-mp-go").click(); await sleep(400);
    const s3 = C.w.__sfMyWave.state.settings;
    check("one click applies the preset and starts the wave", s3.mood === "gaming" && s3.tempo === "fast" && s3.experimental === true && C.P.plays > playsBefore, `plays ${playsBefore}→${C.P.plays}`);
    check("visualizer choice not touched by presets", s3.visualizer === "orb");
    chip().querySelector(".sf-mw-mp-del").click(); await sleep(10);
    check("preset deleted", !chip() && JSON.parse(store["sf:myWavePresets_v1"]).length === 0);

    // ---- 3. fullscreen visualizer
    const fsb = C.w.document.querySelector(".sf-mw-viz-btn.fs");
    fsb.click(); await sleep(120);
    const layer = C.w.document.querySelector(".sf-mw-fs");
    // Играет не волна (обычный трек) — полноэкранный режим не показывает чужое название
    check("fullscreen layer opens; a non-wave track isn't shown", !!layer && /Волна/.test(C.w.document.querySelector(".sf-mw-fs-title").textContent) && !C.w.document.body.textContent.includes("Liked Song"), C.w.document.querySelector(".sf-mw-fs-title").textContent);
    C.calls.scale.length = 0; await sleep(120);
    check("visualizer is drawn scaled into the big canvas", C.calls.scale.some((x) => x > 1.5), C.calls.scale.slice(-3).join(","));
    C.w.document.dispatchEvent(new C.w.KeyboardEvent("keydown", { key: "Escape" })); await sleep(20);
    check("Esc closes fullscreen, panel stays open", !C.w.document.querySelector(".sf-mw-fs") && !!C.w.document.querySelector("#sf-mywave-overlay"));
    fsb.click(); await sleep(30);
    C.w.document.querySelector(".sf-mw-fs").click(); await sleep(350);
    check("click closes fullscreen", !C.w.document.querySelector(".sf-mw-fs"));
    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED"); process.exit(fail ? 1 : 0);
})();

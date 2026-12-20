// Visualizer beat sync: pulses must peak on analysis beats (offset grid), not on a t=0 BPM grid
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
    const st = { uri: "spotify:track:a", progress: 0, analysisCalls: 0 };
    // 128 BPM with first beat at 0.31 s (beat interval 0.46875 s), bars every 4 beats; quiet segment from 10 s
    const beats = Array.from({ length: 400 }, (_, i) => ({ start: 0.31 + i * 0.46875 }));
    const bars = beats.filter((_, i) => i % 4 === 0);
    const segments = [{ start: 0, loudness_max: -4 }, { start: 10, loudness_max: -33 }];
    w.Spicetify = { Player: { get data() { return { item: { uri: st.uri } }; }, isPlaying: () => true, getProgress: () => st.progress, addEventListener() {}, removeEventListener() {} },
        getAudioData: async (uri) => { st.analysisCalls++; if (uri.endsWith(":b")) throw new Error("no analysis"); return { beats, bars, segments, track: { tempo: 128 } }; },
        Platform: { PlaylistAPI: {}, PlayerAPI: {}, LibraryAPI: {} }, CosmosAsync: {}, LocalStorage: { get: () => null, set() {} },
        Topbar: { Button: function () {} }, Menu: { Item: function () { this.register = () => {}; } }, showNotification() {} };
    w.requestAnimationFrame = (f) => setTimeout(f, 50); w.cancelAnimationFrame = clearTimeout;
    w.eval(require("fs").readFileSync(require("path").join(__dirname, "..", "extension", "sfCore.js"),"utf8")); w.eval(src);
    w.__sfMyWave.open();
    await sleep(20);
    const bi = w.__sfMyWave._beatInfo;
    check("beatInfo hook available", typeof bi === "function");
    bi(true, 0); await sleep(20); // trigger analysis fetch
    const at = (ms) => { st.progress = ms - 40; return bi(true, 0); }; // compensate BEAT_LATENCY_MS
    const onBeat = at(310 + 0.46875 * 1000 * 5 + 5);       // 5 ms after a real beat
    const between = at(310 + 0.46875 * 1000 * 5 + 230);    // middle between beats
    const t0grid = at(0.46875 * 1000 * 5 + 5);              // where the old t=0 grid would fire
    check("strong pulse right after real beat", onBeat.pulse > 0.8, onBeat.pulse.toFixed(2));
    check("weak pulse between beats", between.pulse < 0.15, between.pulse.toFixed(2));
    check("no peak on the old t=0 grid (offset handled)", t0grid.pulse < 0.35, t0grid.pulse.toFixed(2));
    const quiet = at(310 + 0.46875 * 1000 * 30 + 5);       // ~14.4 s, quiet segment
    check("quiet part pulses weaker than loud part", quiet.pulse < onBeat.pulse * 0.6, `${quiet.pulse.toFixed(2)} vs ${onBeat.pulse.toFixed(2)}`);
    at(310 + 0.46875 * 1000 * 7 + 5);
    const barHit = at(310 + 0.46875 * 1000 * 8 + 5);       // beat 8 = bar start
    check("bar downbeat flagged", barHit.beat && barHit.bar);
    const pre = at(100);
    check("silence before first beat: almost no pulse", pre.pulse < 0.15, pre.pulse.toFixed(2));
    st.uri = "spotify:track:b"; bi(true, 0); await sleep(20);
    const fb = at(45);
    check("no analysis → falls back to BPM grid", fb.pulse > 0.55, fb.pulse.toFixed(2));
    check("analysis fetched once per track", st.analysisCalls === 2, String(st.analysisCalls));
    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED"); process.exit(fail ? 1 : 0);
})();

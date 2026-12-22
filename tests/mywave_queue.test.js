// «Моя волна»: очередь растёт порциями, не застревает на быстром старте и не идёт по кругу; сдвиг темпа от отзывов
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
const coreSrc = fs.readFileSync(path.join(__dirname, "..", "extension", "sfCore.js"), "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 8000) => { const t0 = Date.now(); while (!f() && Date.now() - t0 < ms) await sleep(20); return Boolean(f()); };
const T = (id) => "spotify:track:" + id;
const TASTE = "sf:myWaveTaste_v1", SETTINGS = "sf:myWaveSettings_v1", SESSION = "sf:myWaveSession_v1";
// 60 треков разных артистов, темп по метаданным подходит всем; что скажет анализ, решает audio(n)
const song = (id) => ({ uri: T(id), name: "name " + id, artists: [{ name: "a-" + id, uri: "spotify:artist:" + id }], duration: { milliseconds: 200000 }, isPlayable: true });
const sound = (tempo) => ({ track: { tempo, loudness: -14, duration: 200 }, segments: [] });
const later = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));
const CHILL = { mood: "chill", tempo: "slow", sound: "soft", vibe: "calm", batchSize: "32", artistVariety: "1", order: "smart" };

function boot({ audio = async () => sound(75), settings = CHILL, store = {}, bpm = 75, size = 90 } = {}) {
    const w = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", pretendToBeVisual: true }).window;
    w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (/^create/.test(k) ? () => ({ addColorStop() {} }) : () => {}) });
    const st = { ctx: [], idx: 0, ctxUri: "", ev: [], checks: 0, heard: [] };
    if (!store[SETTINGS]) store[SETTINGS] = JSON.stringify(settings);
    const cur = () => { const uri = st.ctx[st.idx]; st.heard.push(uri); w.Spicetify.Player.data = { item: song(uri.split(":").pop()), context: { uri: st.ctxUri } }; st.ev.forEach((f) => f()); };
    w.fetch = async () => ({ ok: false });
    w.Spicetify = {
        getAudioData: (uri) => audio(st.checks++, uri),
        Player: {
            data: { item: null, context: { uri: "" } }, isPlaying: () => true, getProgress: () => 1000, getDuration: () => 200000, playUri: async () => {}, pause() {}, removeEventListener() {},
            addEventListener: (ev, f) => { if (ev === "songchange") st.ev.push(f); },
            next: () => { st.idx = (st.idx + 1) % st.ctx.length; cur(); }, back: () => {}, // конец очереди — Spotify начинает её сначала
        },
        Platform: {
            PlaylistAPI: { getContents: async () => ({ items: Array.from({ length: size }, (_, i) => song("t" + i)) }) },
            PlayerAPI: { play: async (ctx, _o, o) => { st.ctx = ctx.pages[0].items.map((x) => x.uri); st.idx = o.skipTo.index; const same = st.ctxUri && st.heard[st.heard.length - 1] === st.ctx[st.idx]; st.ctxUri = ctx.uri; if (same) { w.Spicetify.Player.data.context.uri = ctx.uri; } else cur(); } },
            LibraryAPI: { getTracks: async () => ({ items: [song("lib")], totalLength: 1 }), contains: async () => [false] },
            MetadataExtensionsAPI: { fetch: async (...args) => Object.fromEntries(args.map(([u]) => [u, { 222: { bpm }, 95: { energy: 0.3, valence: 0.5 } }])) },
        },
        GraphQL: { Definitions: {}, Request: async () => ({ data: { artistUnion: { profile: { name: "x" }, relatedContent: { relatedArtists: { items: [] } } } } }) },
        CosmosAsync: { get: async (url) => ({ mediaItems: [{ uri: "spotify:playlist:" + encodeURIComponent(url) }] }) },
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        Topbar: { Button: function () {} }, Menu: { Item: function () { this.register = () => {}; } }, ContextMenu: { Item: function () { this.register = () => {}; } },
        showNotification() {},
    };
    w.requestAnimationFrame = (f) => setTimeout(f, 50); w.cancelAnimationFrame = clearTimeout;
    w.eval(coreSrc);
    w.eval(src);
    const wave = w.__sfMyWave;
    return { w, st, store, wave, ws: wave.state, next: () => w.Spicetify.Player.next(), saved: () => { const s = JSON.parse(store[SESSION] || "{}"); return (s.contextUris || []).length + (s.pendingUris || []).length; } };
}
// Анализ бракует три трека из пяти — примерно как в жизни («проверено 29, отбраковано 17»)
const picky = (ms) => (n) => later(ms, sound(n % 5 < 2 ? 75 : 125));

const cases = {
    async chunks() {
        const t = boot({ audio: picky(400) });
        await t.wave.start();
        const sizes = [t.ws.queuedUris.length];
        check("status says that more is coming", /подбираю ещё/.test(t.ws.statusText), t.ws.statusText);
        while (t.ws.refillInFlight && sizes.length < 400) { await sleep(20); if (sizes[sizes.length - 1] !== t.ws.queuedUris.length) sizes.push(t.ws.queuedUris.length); }
        check("the queue grows step by step, not all at the end", sizes.length >= 3 && Math.max(...sizes.slice(1).map((n, i) => n - sizes[i])) <= 16, sizes.join(" → "));
        check("the whole batch arrives", t.ws.queuedUris.length === 32 && new Set(t.ws.queuedUris).size === 32, String(t.ws.queuedUris.length));
        check("the status shows the real number", /впереди 31 трек(?!.*подбираю)/.test(t.ws.statusText), t.ws.statusText);
        check("the queue is saved before the next track (restart keeps it)", t.saved() === 32, String(t.saved()));
        const bad = t.ws.queuedUris.filter((u) => t.ws.expTrackInfo.get(u)?.analysed && t.ws.expTrackInfo.get(u).bpm === 125).length;
        check("tracks rejected by the analysis don't get in", bad === 0, String(bad));
    },
    async slow() {
        const t = boot({ audio: picky(2000) });
        await t.wave.start();
        const t0 = Date.now();
        check("slow network: more tracks come at once from what is already checked", await until(() => t.ws.queuedUris.length > 6, 1500), String(t.ws.queuedUris.length));
        check("slow network: twice as many within 15 s", await until(() => t.ws.queuedUris.length >= 18, 15000), `${t.ws.queuedUris.length} in ${Math.round((Date.now() - t0) / 1000)} s`);
    },
    async hung() {
        // Каждый девятый запрос не отвечает никогда
        const t = boot({ audio: (n) => (n % 9 === 3 ? new Promise(() => {}) : later(50, sound(75))) });
        const started = await Promise.race([t.wave.start().then(() => true), later(9000, false)]);
        check("a request that never answers doesn't block the start", started === true);
        check("…nor the rest of the wave", await until(() => t.ws.queuedUris.length >= 32 && !t.ws.refillInFlight, 25000), `${t.ws.queuedUris.length}, busy: ${t.ws.refillInFlight}`);
    },
    async browse() {
        // Листаем раз в полсекунды, а анализ отвечает по 3 секунды: раньше шесть треков шли по кругу
        const t = boot({ audio: (n) => later(n < 40 ? 50 : 3000, sound(n % 5 < 1 ? 75 : 125)) });
        await t.wave.start();
        for (let i = 0; i < 20; i++) { await sleep(500); t.next(); }
        const repeats = t.st.heard.filter((u, i, a) => a.indexOf(u) !== i && a[i - 1] !== u);
        check("fast browsing never loops the wave", repeats.length === 0, `${new Set(t.st.heard).size} different, repeats: ${repeats.length}`);
    },
    async refill() {
        const t = boot({ settings: { ...CHILL, batchSize: "10" }, audio: picky(100) });
        await t.wave.start();
        await until(() => !t.ws.refillInFlight);
        const before = t.ws.queuedUris.length;
        for (let i = 0; i < 6; i++) { await sleep(850); t.next(); }
        check("the wave refills itself near the end", await until(() => t.ws.queuedUris.length > before + 6), `${before} → ${t.ws.queuedUris.length}`);
        check("the refill has no duplicates", new Set(t.ws.queuedUris).size === t.ws.queuedUris.length);
    },
    async restart() {
        const t = boot({ audio: picky(300) });
        await t.wave.start();
        const first = t.wave.start();
        await first;
        await until(() => !t.ws.refillInFlight, 15000);
        check("starting again doesn't mix two waves", t.ws.queuedUris.length === 32 && new Set(t.ws.queuedUris).size === 32, String(t.ws.queuedUris.length));
    },
    async tempo() {
        const shift = (t) => Math.round(t.wave._debug.expTuning.bpmShift ?? t.wave._debug.expTuning().bpmShift);
        const dislike = async (bpm, times) => {
            const t = boot({ bpm, audio: async () => null });
            await t.wave.start();
            for (let i = 0; i < times; i++) { t.wave.releaseSkipGuard(); t.wave.feedback(false); await sleep(1000); }
            return t;
        };
        const [mid, fast, slowOnes] = await Promise.all([dislike(80, 4), dislike(100, 4), dislike(62, 2)]);
        check("«до 100»: «Не то» on 80 BPM doesn't move the tempo", shift(mid) === 0, String(shift(mid)));
        check("«Не то» on the fastest ones makes it a bit slower, within limits", shift(fast) < 0 && shift(fast) >= -10, String(shift(fast)));
        check("«Не то» on the slowest ones makes it faster", shift(slowOnes) > 0 && shift(slowOnes) <= 10, String(shift(slowOnes)));
    },
    async oldTempo() {
        const old = { v: 1, savedAt: Date.now(), artists: [], dislikes: [], moods: { chill: { bpmShift: -22, energyShift: -0.05, valenceShift: 0, liked: [], disliked: [], seeds: ["spotify:track:keep"] } } };
        const store = { [TASTE]: JSON.stringify(old) };
        const t = boot({ store });
        const shifts = (x) => { const e = typeof x.wave._debug.expTuning === "function" ? x.wave._debug.expTuning() : x.wave._debug.expTuning; return [Math.round(e.bpmShift), Math.round(e.energyShift * 100)].join(); };
        check("the wrong old tempo shift is dropped, the rest of the taste stays", shifts(t) === "0,-5", shifts(t));
        await t.wave.start();
        check("the target is what you chose: up to 100", /цель 0–100 BPM/.test(t.wave._debug.statsText()), t.wave._debug.statsText().slice(0, 200));
        t.wave._debug.saveTaste();
        const saved = JSON.parse(store[TASTE]);
        saved.moods.chill.bpmShift = 6;
        const again = boot({ store: { ...store, [TASTE]: JSON.stringify(saved) } });
        check("a new shift survives a restart", shifts(again).startsWith("6,"), shifts(again));
    },
};

(async () => {
    const res = await Promise.allSettled(Object.values(cases).map((f) => f()));
    res.forEach((r, i) => { if (r.status === "rejected") { fail++; console.log("FAIL  " + Object.keys(cases)[i] + " crashed: " + (r.reason?.stack || r.reason)); } });
    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
    process.exit(fail ? 1 : 0);
})();

// «Моя волна»: точность проверки (двойной темп, громкость), «Не то» по пресетам, живой счётчик треков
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
const song = (id) => ({ uri: T(id), name: "name " + id, artists: [{ name: "a-" + id, uri: "spotify:artist:" + id }], duration: { milliseconds: 200000 }, isPlayable: true });
const sound = (tempo) => ({ track: { tempo, loudness: -14, duration: 200 }, segments: [] });
const later = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));
const CHILL = { mood: "chill", tempo: "slow", sound: "soft", vibe: "calm", batchSize: "32", artistVariety: "1", order: "smart" };

// bpm — темп по метаданным, audio(n, uri) — что скажет анализ
function boot({ audio = async () => sound(75), settings = CHILL, store = {}, bpm = () => 75, size = 90 } = {}) {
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
            MetadataExtensionsAPI: { fetch: async (...args) => Object.fromEntries(args.map(([u]) => [u, { 222: { bpm: bpm(u) }, 95: { energy: 0.3, valence: 0.5 } }])) },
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
const num = (uri) => Number(uri.replace(/\D/g, "")) || 0;
// Громкость в dB и плотность звука → «энергия» волны: −14 — тихо (~0.1), −8 — средне (~0.55), −4 — громко (~0.9)
const loud = (tempo, level) => ({
    calm: { track: { tempo, loudness: -14, duration: 200 }, segments: [] },
    middle: { track: { tempo, loudness: -8.5, duration: 200 }, segments: Array.from({ length: 900 }, (_, i) => ({ start: i / 5, loudness_max: i % 2 ? -7 : -12 })) },
    dense: { track: { tempo, loudness: -4, duration: 200 }, segments: Array.from({ length: 1300 }, (_, i) => ({ start: i / 7, loudness_max: -3 })) },
}[level]);
const settled = (t) => until(() => !t.ws.refillInFlight, 25000);
const infoOf = (t) => t.ws.queuedUris.map((u) => t.ws.expTrackInfo.get(u)).filter(Boolean);
const count = (list, f) => list.filter(f).length;
const label = (t) => t.ws.statusText;

const cases = {
    async octave() {
        // Метаданные: 72 BPM, анализ у 60% треков насчитал 144 — вдвое больше
        const run = async (level, settings = CHILL) => {
            const t = boot({ bpm: () => 72, settings, audio: (n, uri) => later(5, loud(num(uri) % 10 < 6 ? 144 : 72, level)) });
            await t.wave.start(); await settled(t);
            return { t, s: t.ws.expStats, rows: infoOf(t) };
        };
        const ANY = { ...CHILL, mood: "mix", sound: "any", vibe: "any" };
        const [calm, middle, dense, fast] = await Promise.all([run("calm"), run("middle", ANY), run("dense", ANY), run("calm", { ...ANY, tempo: "fast" })]);
        check("a quiet track counted twice as fast stays in «до 100»", calm.s.analysisRejected === 0 && calm.rows.length === 32, `rejected ${calm.s.analysisRejected}, tracks ${calm.rows.length}`);
        check("…and is remembered with its real tempo", calm.rows.every((r) => r.bpm === 72), [...new Set(calm.rows.map((r) => r.bpm))].join());
        check("in between both numbers are fine", middle.s.analysisRejected === 0, String(middle.s.analysisRejected));
        check("a loud dense one is really fast and doesn't get into «до 100»", dense.s.analysisRejected > 0 && count(dense.rows, (r) => r.analysed && r.bpm > 110) === 0, `rejected ${dense.s.analysisRejected}`);
        check("a quiet 72 BPM track is not «Быстрый», but the wave still plays", fast.t.ws.active && fast.rows.length > 5 && count(fast.rows, (r) => r.analysed && r.bpm >= 130) === 0, String(count(fast.rows, (r) => r.bpm >= 130)));
    },
    async strictFirst() {
        // Половина попадает точно, остальное — чуть мимо: по темпу (110) или по громкости
        const kind = (uri) => num(uri) % 4;
        const audio = (n, uri) => later(5, kind(uri) < 2 ? loud(80, "calm") : kind(uri) === 2 ? loud(110, "calm") : loud(80, "middle"));
        const t = boot({ audio, settings: { ...CHILL, batchSize: "20" } });
        await t.wave.start(); await settled(t);
        const rows = infoOf(t);
        check("while exact matches are enough, only they are taken", rows.length === 20 && count(rows, (r) => r.bpm > 106 || r.energy > 0.56) === 0, `${count(rows, (r) => r.bpm > 106)} fast, ${count(rows, (r) => r.energy > 0.56)} loud of ${rows.length}`);
        // Точных всего пять: добираем ближайшими, а не обрываем волну
        const few = boot({ audio: (n, uri) => later(5, loud(num(uri) < 5 ? 80 : 107 + (num(uri) % 5), "calm")), settings: { ...CHILL, batchSize: "20" } });
        await few.wave.start(); await settled(few);
        const got = infoOf(few);
        check("too few exact ones: the wave is still full", few.ws.queuedUris.length === 20, String(few.ws.queuedUris.length));
        check("…and the diagnostics say so", /чуть мимо цели взято/.test(few.wave._debug.statsText()), few.wave._debug.statsText().slice(0, 300));
        check("the exact ones are all in", count(got, (r) => r.bpm === 80) === 5, String(count(got, (r) => r.bpm === 80)));
    },
    async limit() {
        // «До 100»: 118 BPM раньше проходило
        const t = boot({ audio: (n, uri) => later(5, loud(num(uri) % 2 ? 118 : 80, "calm")), settings: { ...CHILL, mood: "mix" } });
        await t.wave.start(); await settled(t);
        check("«до 100» doesn't let 118 BPM in", count(infoOf(t), (r) => r.analysed && r.bpm > 112) === 0, String(count(infoOf(t), (r) => r.analysed && r.bpm > 112)));
    },
    async slowStart() {
        // Точных мало, а анализ отвечает по полсекунды: старт не ждёт их дольше трёх секунд
        const t = boot({ audio: (n, uri) => later(500, loud(num(uri) % 12 ? 108 : 80, "calm")) });
        const t0 = Date.now();
        await t.wave.start();
        check("a rare match doesn't hold the start", Date.now() - t0 < 6500 && t.ws.queuedUris.length >= 6, `${Date.now() - t0} ms, ${t.ws.queuedUris.length}`);
    },
    async moods() {
        const store = {};
        const t = boot({ store });
        const { dislikeArtists, artistTaste, nudgeArtists, saveTaste, tasteSummary } = t.wave._debug;
        const s = (x, name, mood) => Math.round(x.wave._debug.artistTaste([name], { ...x.ws.settings, mood }));
        dislikeArtists(["Calm Guy"]); dislikeArtists(["Calm Guy"]);
        check("two «Не то» in «Чилл» are a full minus there", s(t, "Calm Guy", "chill") === -50, String(s(t, "Calm Guy", "chill")));
        check("…and only a small one in «Рейв»", s(t, "Calm Guy", "rave") === -13 || s(t, "Calm Guy", "rave") === -12, String(s(t, "Calm Guy", "rave")));
        nudgeArtists(["Skipped"], -8, true);
        check("skips work the same way", s(t, "Skipped", "chill") === -8 && s(t, "Skipped", "rave") === -2, `${s(t, "Skipped", "chill")} / ${s(t, "Skipped", "rave")}`);
        for (let i = 0; i < 12; i++) nudgeArtists(["Skipped"], -8, true);
        check("skips alone never go below -40", s(t, "Skipped", "chill") === -40, String(s(t, "Skipped", "chill")));
        check("the memory card counts such artists", tasteSummary().down === 2, String(tasteSummary().down));
        saveTaste();
        const again = boot({ store: { ...store } });
        check("a restart keeps it", s(again, "Calm Guy", "chill") === -50 && s(again, "Calm Guy", "rave") > -14 && again.ws.dislikes.get("calm guy") === 2, `${s(again, "Calm Guy", "chill")} / ${s(again, "Calm Guy", "rave")}`);
        t.ws.settings.mood = "rave";
        dislikeArtists(["Calm Guy"]);
        check("not liked in a second preset too — it's the artist, not the mood", s(t, "Calm Guy", "night") <= -60, String(s(t, "Calm Guy", "night")));
        t.ws.settings.mood = "mix";
        dislikeArtists(["Mixed"]);
        check("«Микс» has no mood: the minus is for all", s(t, "Mixed", "mix") === -20 && s(t, "Mixed", "chill") === -20, `${s(t, "Mixed", "chill")}`);
        t.ws.settings.mood = "chill";
        dislikeArtists(["Back"]);
        nudgeArtists(["Back"], 35, false);
        check("«Больше такого» brings the artist back in this preset", s(t, "Back", "chill") === 30, String(s(t, "Back", "chill")));
    },
    async counter() {
        const t = boot({ settings: { ...CHILL, batchSize: "10" }, audio: () => later(5, loud(75, "calm")) });
        await t.wave.start(); await settled(t);
        check("the line shows how many are ahead", /впереди 9 треков/.test(label(t)), label(t));
        t.next(); await sleep(50);
        check("…and goes down with every track", /впереди 8 треков/.test(label(t)), label(t));
        for (let i = 0; i < 4; i++) { await sleep(850); t.next(); }
        await until(() => t.ws.queuedUris.length > 16); await settled(t);
        const ahead = t.ws.queuedUris.length - 1 - t.ws.queuedUris.lastIndexOf(t.w.Spicetify.Player.data.item.uri);
        check("after a refill it grows", ahead > 8 && label(t).includes("впереди " + ahead + " "), `${ahead}: ${label(t)}`);
        t.wave.feedback(true); await until(() => /Запомнил|перестроена/.test(label(t)));
        check("a message about your feedback isn't replaced at once", /Запомнил|перестроена/.test(label(t)), label(t));
        t.next(); await sleep(50);
        check("…not even by a quick next track", /Запомнил|перестроена/.test(label(t)), label(t));
        await sleep(8200); t.next(); await sleep(50);
        check("…and later the counter is back", /впереди \d+ трек/.test(label(t)), label(t));
    },
};

(async () => {
    const res = await Promise.allSettled(Object.values(cases).map((f) => f()));
    res.forEach((r, i) => { if (r.status === "rejected") { fail++; console.log("FAIL  " + Object.keys(cases)[i] + " crashed: " + (r.reason?.stack || r.reason)); } });
    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
    process.exit(fail ? 1 : 0);
})();

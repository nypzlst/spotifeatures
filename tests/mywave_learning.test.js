// «Моя волна» учится: «Любимое» из своих треков, «Только новое» по всей медиатеке и истории,
// пропуски в обе стороны, затухание вкуса, сигналы без кнопок, стартовые треки под настроение
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");
const src = fs.readFileSync(process.argv[2], "utf8");
const statsSrc = fs.readFileSync(process.argv[3], "utf8");
const coreSrc = fs.readFileSync(path.join(__dirname, "..", "extension", "sfCore.js"), "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DAY = 86400000;
const U = (id) => "spotify:track:" + id;
const short = (arr) => arr.map((u) => u.split(":").pop());
const SLOW = { bpm: 75, energy: 0.25 }, FAST = { bpm: 160, energy: 0.9 };

function boot({ settings = {}, library = [], radio = [], store = {}, records = null, meta = {}, target = null, pageCap = Infinity } = {}) {
    const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window;
    w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (/^create/.test(k) ? () => ({ addColorStop() {} }) : () => {}) });
    w.indexedDB = new IDBFactory(); w.IDBKeyRange = IDBKeyRange;
    const song = (id, artist) => ({ uri: U(id), name: id, artists: [{ name: artist || "a-" + id }], duration: { milliseconds: 200000 }, isPlayable: true });
    const asSong = (x) => (typeof x === "string" ? song(x) : song(x[0], x[1]));
    const st = { ctx: [], idx: 0, ctxUri: "", ev: {}, seeds: [], pages: [], liked: new Set(), plays: 0 };
    const fire = (ev, data) => (st.ev[ev] || []).forEach((f) => f({ data }));
    if (target) store["sqa:targetPlaylistUri"] = "spotify:playlist:target";
    if (!store["sf:myWaveSettings_v1"]) store["sf:myWaveSettings_v1"] = JSON.stringify({ batchSize: "20", artistVariety: "3", ...settings });
    const setCur = (uri) => { w.Spicetify.Player.data = { item: { ...song(uri.split(":").pop()), artists: [{ name: st.artistOf?.[uri] || "a-" + uri.split(":").pop() }] }, context: { uri: st.ctxUri } }; fire("songchange"); };
    w.Spicetify = {
        Player: {
            data: { item: null, context: { uri: "" } }, isPlaying: () => true, getProgress: () => 1000, getDuration: () => 200000,
            addEventListener: (ev, f) => { (st.ev[ev] = st.ev[ev] || []).push(f); }, removeEventListener() {}, playUri: async () => {},
            next: () => { st.idx++; setCur(st.ctx[st.idx]); }, back: () => { st.idx--; setCur(st.ctx[st.idx]); },
        },
        Platform: {
            PlaylistAPI: {
                getContents: async (uri, o = {}) => {
                    if (uri !== "spotify:playlist:target") return { items: radio.map(asSong) };
                    st.targetReads = (st.targetReads || 0) + 1;
                    const from = o.offset || 0;
                    return { items: target.slice(from, from + Math.min(o.limit ?? Infinity, pageCap)).map(asSong), totalLength: target.length };
                },
            },
            PlayerAPI: { play: async (ctx, _o, o) => { st.plays++; st.ctx = ctx.pages[0].items.map((x) => x.uri); st.idx = o.skipTo.index; st.ctxUri = ctx.uri; setCur(st.ctx[st.idx]); } },
            LibraryAPI: {
                getTracks: async ({ offset, limit }) => { st.pages.push(offset); return { items: library.slice(offset, offset + limit).map(asSong), totalLength: library.length }; },
                contains: async (uri) => [st.liked.has(uri)],
            },
            MetadataExtensionsAPI: { fetch: async (...args) => { const o = {}; for (const [u] of args) { const m = meta[u.split(":").pop()]; if (m) o[u] = { 222: { bpm: m.bpm }, 95: { energy: m.energy, valence: 0.5 } }; } return o; } },
        },
        GraphQL: { Definitions: {}, Request: async () => ({}) },
        CosmosAsync: { get: async (url) => { if (url.includes("seed_to_playlist")) st.seeds.push(decodeURIComponent(url).match(/spotify:track:([^?]+)/)[1]); return { mediaItems: [{ uri: "spotify:playlist:radio" }] }; } },
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        Topbar: { Button: function () {} }, Menu: { Item: function () { this.register = () => {}; } }, showNotification() {},
    };
    w.requestAnimationFrame = (f) => setTimeout(f, 50); w.cancelAnimationFrame = clearTimeout;
    w.eval(coreSrc);
    if (records) w.eval(statsSrc);
    w.eval(src);
    const ws = w.__sfMyWave.state;
    return {
        w, st, ws, store, fire, setCur,
        async start() {
            if (records) await w.__sfStats.importAll(records);
            await w.__sfMyWave.start();
            for (let i = 0; i < 40 && ws.refillInFlight; i++) await sleep(25);
            await sleep(850); // контекст волны «остывает» 800 мс после пересборки
            return short(ws.queuedUris);
        },
        // трек играл ms и сменился
        leave(ms, move = () => w.Spicetify.Player.next()) { ws.lastTrackStartMs = Date.now() - ms; const uri = w.Spicetify.Player.data.item.uri; move(); return uri; },
        score: (uri) => ws.artistScores.get("a-" + uri.split(":").pop()) || 0,
    };
}
const ids = (p, n) => Array.from({ length: n }, (_, i) => p + i);
const metaFor = (list, m) => Object.fromEntries(list.map((id) => [id, m]));
const rec = (id, daysAgo, counted = true, artist = "a-" + id) => ({ uri: U(id), name: id, artists: [artist], durationMs: 200000, listenedMs: counted ? 190000 : 9000, ts: Date.now() - daysAgo * DAY, counted, skipped: !counted });

const cases = {
    async familiar() {
        const t = boot({ settings: { familiarity: "familiar" }, library: ids("lib", 60), radio: ids("r", 40) });
        const q = await t.start();
        const own = q.filter((x) => x.startsWith("lib")).length;
        check("«Любимое» plays your own tracks first", own >= q.length * 0.8, `${own} of ${q.length}`);
    },
    async familiarMood() {
        const slow = ids("slow", 30), fast = ids("fast", 30), r = ids("r", 40);
        const t = boot({ settings: { familiarity: "familiar", mood: "rave", tempo: "veryFast" }, library: [...slow, ...fast], radio: r, meta: { ...metaFor(slow, SLOW), ...metaFor(fast, FAST), ...metaFor(r, FAST) } });
        const q = await t.start();
        check("«Любимое» still respects the mood", q.some((x) => x.startsWith("fast")) && !q.some((x) => x.startsWith("slow")), q.join(","));
    },
    async strict() {
        const library = ids("lib", 1300);
        const t = boot({ settings: { familiarity: "strict" }, library, radio: [...ids("n", 20), "lib1250", "lib700", "heard1", "skipped1"], records: [rec("heard1", 200), rec("skipped1", 200, false)] });
        const q = await t.start();
        check("«Только новое»: whole library is loaded by pages", t.st.pages.includes(500) && t.st.pages.includes(1000), [...new Set(t.st.pages)].join(","));
        check("«Только новое»: old likes excluded", q.length >= 15 && !q.some((x) => x.startsWith("lib")), q.join(","));
        check("«Только новое»: anything from the listening history excluded", !q.includes("heard1") && !q.includes("skipped1"));
    },
    async discoveryFallback() {
        const heardIds = ids("h", 15);
        const t = boot({ settings: { familiarity: "discovery" }, library: ["lib0"], radio: [...ids("n", 3), ...heardIds], records: heardIds.map((x) => rec(x, 5)) });
        const q = await t.start();
        check("«Незнакомое»: heard tracks come back only when new ones run out", ids("n", 3).every((x) => q.includes(x)) && q.some((x) => x.startsWith("h")), q.join(","));
    },
    async skipsBothWays() {
        const r = ids("r", 60);
        const run = async (mood, m) => {
            const t = boot({ settings: { mood }, library: ["lib0"], radio: r, meta: metaFor(r, m) });
            await t.start();
            t.leave(6000); await sleep(850); // здесь же дописывается остаток первой пачки
            const plays = t.st.plays;
            t.leave(6000);
            for (let i = 0; i < 60 && !t.ws.pendingReplace; i++) await sleep(25);
            const tune = t.w.__sfMyWave._debug.expTuning;
            const old = t.st.ctx.slice(t.st.idx + 1);
            return { t, tune, old, plays };
        };
        const down = await run("chill", { bpm: 108, energy: 0.5 });
        check("chill: two skips of lively tracks lower tempo and energy", down.tune.bpmShift < 0 && down.tune.energyShift < 0, `${down.tune.bpmShift} ${down.tune.energyShift}`);
        check("skips rebuild what is ahead instead of appending to the end", Boolean(down.t.ws.pendingReplace) && down.t.st.plays === down.plays, `pending=${down.t.ws.pendingReplace?.uris.length} plays=${down.plays}→${down.t.st.plays} status=${down.t.ws.statusText}`);
        const nextOld = down.t.st.ctx[down.t.st.idx + 1];
        down.t.w.Spicetify.Player.next(); await sleep(50);
        check("a rebuild after skips doesn't cut off the track that has started", down.t.w.Spicetify.Player.data.item.uri === nextOld);
        const ahead = down.t.st.ctx.slice(down.t.st.idx);
        const fresh = down.t.ws.contextUris.slice(down.t.st.idx);
        check("after it comes the rebuilt pick", down.t.st.plays === down.plays + 1 && ahead.length >= 6 && ahead.join() === fresh.join() && ahead.join() !== down.old.join(), short(ahead).join(","));
        const up = await run("energy", { bpm: 116, energy: 0.66 });
        check("energy: two skips of slow tracks still raise them", up.tune.bpmShift > 0 && up.tune.energyShift > 0, `${up.tune.bpmShift} ${up.tune.energyShift}`);
        const mid = await run("chill", { bpm: 86, energy: 0.28 });
        check("skips of mid-range tracks change nothing", mid.tune.bpmShift === 0 && mid.tune.energyShift === 0 && !mid.t.ws.pendingReplace);
    },
    async decay() {
        const taste = (ageDays) => ({ "sf:myWaveTaste_v1": JSON.stringify({ v: 1, savedAt: Date.now() - ageDays * DAY, artists: [["x", 35], ["y", -60]], moods: {} }) });
        const once = boot({ store: taste(30) }).ws.artistScores.get("x");
        let store = taste(1 / 3);
        for (let i = 0; i < 90; i++) { // 30 дней по 3 перезапуска
            // затухание не зависит от окружения: одна загрузка + сохранение = один перезапуск
            const t = boot({ store });
            t.w.__sfMyWave._debug.saveTaste();
            const d = JSON.parse(store["sf:myWaveTaste_v1"]);
            if (i === 89) { store.final = Object.fromEntries(d.artists); break; }
            d.savedAt -= DAY / 3;
            store = { "sf:myWaveTaste_v1": JSON.stringify(d) };
            t.w.close();
        }
        check("taste fades the same with one restart or ninety", Math.abs(once - 35 * Math.pow(0.97, 30)) < 0.1 && Math.abs(store.final.x - once) < 0.2, `${once.toFixed(2)} vs ${store.final.x}`);
    },
    async signals() {
        const t = boot({ library: ["lib0"], radio: ids("r", 60) });
        await t.start();
        const done = t.leave(195000);
        check("finished track: small plus to the artist", t.score(done) === 4, String(t.score(done)));
        const early = t.leave(6000);
        check("early skip: minus to the artist", t.score(early) === -8, String(t.score(early)));
        const flip = t.leave(4000);
        check("flipping through (under 5 s) is not a skip", t.score(flip) === 0, String(t.score(flip)));
        const mid = t.leave(60000);
        check("left before the middle: small minus", t.score(mid) === -3, String(t.score(mid)));
        const most = t.leave(130000);
        check("left after the middle: neutral", t.score(most) === 0);
        const back = t.leave(6000, () => t.w.Spicetify.Player.back());
        check("«назад» is not a skip", t.score(back) === 0, String(t.score(back)));
        // 60 с по часам, из них 52 с на паузе — это 8 с прослушивания
        t.fire("onplaypause", { isPaused: true });
        t.ws.pausedSince = Date.now() - 52000;
        const paused = t.leave(60000);
        check("pause doesn't count as listening", t.score(paused) === -8, String(t.score(paused)));
        // повторное событие о том же треке не сбрасывает счёт
        t.ws.lastTrackStartMs = Date.now() - 60000;
        t.fire("songchange");
        const same = t.w.Spicetify.Player.data.item.uri;
        const base = t.score(same);
        t.w.Spicetify.Player.next();
        check("a repeated event for the same track keeps the clock", t.score(same) === base - 3, `${base} → ${t.score(same)}`);
        const uri = t.w.Spicetify.Player.data.item.uri;
        t.ws.artistScores.set("a-" + short([uri])[0], 35);
        t.leave(195000);
        check("implicit signals never lower or cap an explicit like", t.score(uri) === 35, String(t.score(uri)));
    },
    async saved() {
        const t = boot({ library: ["lib0"], radio: ids("r", 60) });
        await t.start();
        const cur = () => t.w.Spicetify.Player.data.item.uri;
        const f7 = cur();
        const plays = t.st.plays, ahead = t.st.ctx.join(), queued = t.ws.queuedUris.join();
        const quick = () => t.w.dispatchEvent(new t.w.CustomEvent("sf:quickadd", { detail: { status: "added", trackUri: f7, targetUri: "spotify:playlist:any" } }));
        quick(); quick(); await sleep(400);
        const tune = t.w.__sfMyWave._debug.expTuning;
        check("F7: a small plus to the artist, once", t.score(f7) === 6, String(t.score(f7)));
        check("F7: no new seed, no tempo/energy shift", !t.ws.boostedSeeds.includes(f7) && !tune.liked.length && !tune.bpmShift && !tune.energyShift);
        check("F7: tracks ahead stay as they were", t.st.plays === plays && t.st.ctx.join() === ahead && t.ws.queuedUris.join() === queued && !t.ws.pendingReplace && !t.ws.refillInFlight);
        t.w.__sfMyWave._debug.saveTaste();
        check("F7: remembered for later waves", JSON.parse(t.store["sf:myWaveTaste_v1"]).artists.some(([k, v]) => k === "a-" + short([f7])[0] && v > 5));
        t.leave(6000); await sleep(20);
        check("skip after F7 cancels nothing", t.score(f7) === 6);
        const both = cur(); t.st.liked.add(both);
        t.w.dispatchEvent(new t.w.CustomEvent("sf:quickadd", { detail: { status: "added", trackUri: both, targetUri: "spotify:playlist:any" } }));
        t.leave(100000); await sleep(20);
        check("♥ after F7 still counts as a strong signal", t.score(both) === 31 && t.ws.boostedSeeds.includes(both), String(t.score(both)));
        const liked = cur(); t.st.liked.add(liked);
        t.leave(100000); await sleep(20);
        check("♥ in Spotify during the track is a signal", t.score(liked) === 25 && t.ws.boostedSeeds.includes(liked), String(t.score(liked)));
        const wasLiked = t.st.ctx[t.st.idx + 1]; t.st.liked.add(wasLiked);
        t.leave(100000); await sleep(20);
        t.leave(100000); await sleep(20);
        check("a track liked long ago is not a new signal", t.score(wasLiked) === 0 && !t.ws.boostedSeeds.includes(wasLiked));
    },
    async blocked() {
        const store = {};
        const t = boot({ library: ["lib0"], radio: ids("r", 12), store });
        await t.start();
        const bad = t.w.Spicetify.Player.data.item.uri;
        t.w.__sfMyWave.feedback(false); await sleep(500);
        const t2 = boot({ library: ["lib0"], radio: ids("r", 12), store: { "sf:myWaveTaste_v1": store["sf:myWaveTaste_v1"], "sf:myWaveSettings_v1": store["sf:myWaveSettings_v1"] } });
        const q = await t2.start();
        check("«Не то» survives a restart: the track never comes back", q.length > 0 && !q.includes(short([bad])[0]), q.join(","));
    },
    async bigTarget() {
        // «Солянка» на 3000 треков: F7 дописывает в конец
        const target = ids("s", 3000);
        const num = (x) => Number(x.slice(1));
        const seeds = [];
        let perWave = 4;
        for (let i = 0; i < 6; i++) {
            const t = boot({ settings: { source: "target" }, target, radio: ids("r", 40) });
            perWave = t.w.SFWaveBrain ? 6 : 4; // «Супер-волна» отталкивается от большего числа треков
            await t.w.__sfMyWave.start();
            seeds.push(...t.st.seeds);
        }
        const fresh = seeds.filter((x) => num(x) >= 2900).length;
        check("big playlist: freshest additions are used most", seeds.length === 6 * perWave && seeds.every((x) => x.startsWith("s")) && fresh >= 5, `${fresh} of ${seeds.length}: ${seeds.join(",")}`);
        check("big playlist: older tracks are used too", seeds.some((x) => num(x) < 2900));
        const p = boot({ settings: { familiarity: "strict" }, target, pageCap: 700, library: ["lib0"], radio: [...ids("n", 20), "s5", "s1500", "s2999"] });
        const q = await p.start();
        check("big playlist is read to the end even if Spotify returns it in parts", p.ws.inTargetUris.size === 3000 && q.length >= 15 && !q.some((x) => x.startsWith("s")), `${p.ws.inTargetUris.size} ${q.join(",")}`);
        const reads = p.st.targetReads;
        await p.w.__sfMyWave.start(); await sleep(30);
        check("playlist is cached between batches", p.st.targetReads === reads, `${reads} → ${p.st.targetReads}`);
        target.push("fresh1");
        p.w.dispatchEvent(new p.w.CustomEvent("sf:quickadd", { detail: { status: "added", trackUri: U("fresh1"), targetUri: "spotify:playlist:target" } }));
        await p.w.__sfMyWave.start(); await sleep(30);
        check("F7 makes the wave re-read the playlist", p.st.targetReads > reads && p.ws.inTargetUris.size === 3001, String(p.ws.inTargetUris.size));
        const f = boot({ settings: { familiarity: "familiar", batchSize: "50" }, target, library: ids("lib", 100), radio: ids("r", 40) });
        const own = await f.start();
        const libs = own.filter((x) => x.startsWith("lib")).length;
        check("«Любимое»: a huge playlist doesn't push out the likes", libs >= 10 && own.length - libs >= 10, `likes ${libs} of ${own.length}`);
    },
    async history() {
        const r = ids("r", 40);
        const records = [];
        for (const id of r.slice(0, 20)) records.push(rec(id, 0.3)); // слушал сегодня
        for (let d = 1; d <= 3; d++) records.push(rec("r30", d, false)); // постоянно пропускает
        for (let d = 10; d <= 14; d++) records.push(rec("other" + d, d, true, "a-r31")); // любимый артист
        const t = boot({ library: ["lib0"], radio: r, records });
        const q = await t.start();
        const first = q.slice(0, 12);
        check("history: tracks heard today go last", !first.some((x) => r.slice(0, 20).includes(x)), first.join(","));
        check("history: constantly skipped track is out", !q.includes("r30"));
        check("history: favourite artist is near the top", q.indexOf("r31") >= 0 && q.indexOf("r31") < 8, String(q.indexOf("r31")));
        const off = boot({ settings: { tasteMemory: "off" }, library: ["lib0"], radio: r, records });
        await off.start();
        check("«Только эта сессия» ignores the history", off.ws.expStats.history === 0 && t.ws.expStats.history > 0);
    },
    async moodSeeds() {
        const slow = ids("slow", 40), fast = ids("fast", 12), r = ids("r", 40);
        const meta = { ...metaFor(slow, SLOW), ...metaFor(fast, FAST), ...metaFor(r, FAST) };
        const seeds = [];
        for (let i = 0; i < 4; i++) {
            const t = boot({ settings: { mood: "rave", tempo: "veryFast" }, library: [...slow, ...fast], radio: r, meta });
            t.w.Spicetify.Player.data.item = { uri: U("slow0"), name: "slow0", artists: [{ name: "s" }] }; // играет баллада
            await t.w.__sfMyWave.start();
            seeds.push(...t.st.seeds);
        }
        check("«Рейв» starts from the fast tracks of a mostly slow library", seeds.length >= 16 && seeds.every((x) => x.startsWith("fast")), seeds.join(","));
    },
};

// Случаи независимы (у каждого своё окно) — идут одновременно, ожидания не складываются
Promise.all(Object.entries(cases).map(([name, fn]) => fn().catch((e) => { check(name, false, e.stack); })))
    .then(() => { console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED"); process.exit(fail ? 1 : 0); });

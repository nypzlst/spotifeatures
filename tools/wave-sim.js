// Сравнение алгоритмов «Моей волны» на синтетических слушателях: node tools/wave-sim.js [слушателей] [пресет] [seed]
// Настоящий myWave.js работает в jsdom с выдуманным миром: артисты, треки, радио и метки Spotify зависят от скрытых
// векторов, которых алгоритм не видит. Обычный и новый подбор получают один и тот же мир и слушателя.
// Слушатели считаются параллельно (SIM_JOBS процессов). ENGINES — что сравниваем: classic, super, super-like (без признака,
// см. FEATURES в waveBrain.js), oracle (знает вкус слушателя — потолок для тех же кандидатов).
// ideal — «Супер-волна» с лучшими весами именно для этого слушателя, подобранными по его настоящему вкусу: потолок обучения.
// Слушатели разные (PEOPLE=same — почти одинаковые, для них учить нечего): кому-то важен артист, кому-то новизна, настроение, популярность.
// LEARN=1 — проверка самих весов, почти без шума: на одних и тех же кандидатах (после 60 реакций) сравнивает выбор
// «16 знакомых + 8 новых» по стартовым, выученным и идеальным весам. Так проверяй любую правку обучения.
// Пресеты (не mix): в настроении хочется своего. MOODTASTE=0…1 — насколько: 0 — того же, что в лайках, 1 — двух жанров
// этого настроения, лайки ни при чём (по умолчанию 0.6). Часть удачных треков слушатель сохраняет в плейлист.
// Это проверка логики, а не обещание: настоящий вкус сложнее. Веса подбирай на одних seed, проверяй на других.
"use strict";
const fs = require("fs");
const path = require("path");
const os = require("os");
const { fork } = require("child_process");
const { JSDOM } = require("jsdom");
const DIR = path.join(__dirname, "..", "extension");
const read = (f, dir = DIR) => fs.readFileSync(path.join(dir, f), "utf8").replace(/\r\n/g, "\n");
const has = (f) => fs.existsSync(path.join(DIR, f));

const USERS = Number(process.argv[2]) || 12;
const MOOD = process.argv[3] || "mix";
const SEED0 = Number(process.argv[4]) || 1;
const SESSIONS = Number(process.env.SESSIONS) || 6, PER_SESSION = 30, DIM = 10;
const LAG = Number(process.env.LAG ?? 400); // мс до ответа с полной медиатекой: у настоящей первая подборка её не дожидается
const ENGINES = (process.env.ENGINES || "classic,super").split(",");
const JOBS = Math.min(USERS, Number(process.env.SIM_JOBS) || Math.max(1, Math.min(4, os.cpus().length - 2)));
// Свои варианты: VARIANTS='{"super+смелее": [["строка в waveBrain.js", "замена"]]}' (и имя — в ENGINES);
// третьим — другой файл: ["строка", "замена", "myWave.js"]. OLD=папка + вариант old — расширения оттуда (сравнить с прошлой версией)
const VARIANTS = JSON.parse(process.env.VARIANTS || "{}");
const SAME = process.env.PEOPLE === "same";
const probe = [];
const sources = new Map();
const source = (f) => sources.get(f) || sources.set(f, new (require("vm").Script)(read(f), { filename: f })).get(f);

function rng(seed) {
    let a = seed >>> 0;
    const r = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    r.n = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
    r.pick = (a) => a[Math.floor(r() * a.length)];
    return r;
}
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const unit = (v) => { const n = Math.sqrt(dot(v, v)) || 1; return v.map((x) => x / n); };
const hash01 = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); h ^= h >>> 15; h = Math.imul(h, 2246822507); h ^= h >>> 13; return (h >>> 0) / 4294967296; };

const noise = (salt, i) => { let h = Math.imul(salt ^ i, 2654435761); h ^= h >>> 15; h = Math.imul(h, 2246822507); h ^= h >>> 13; return (h >>> 0) / 4294967296; };
const GENRES = [
    ["pop", "dance pop", 118, .62], ["rap", "trap", 142, .6], ["indie rock", "alternative", 124, .6], ["lo-fi", "chill beats", 82, .28],
    ["house", "edm", 126, .75], ["metal", "hard rock", 140, .88], ["folk", "singer-songwriter", 104, .32], ["ambient", "downtempo", 78, .2],
    ["drum and bass", "electronic", 172, .82], ["synthwave", "electropop", 112, .58], ["r&b", "soul", 94, .42], ["punk", "pop punk", 164, .85],
];
// Жанры, которые подходят настроению: из них составлены жанровые плейлисты и вкус «под настроение»
const MOOD_GENRES = { energy: [0, 4, 5, 8, 11], chill: [2, 3, 6, 7, 10], gaming: [4, 5, 8, 9], focus: [3, 7, 9], melancholy: [2, 6, 7, 10], night: [3, 7, 9, 10], rave: [4, 5, 8] };
const MOOD_TASTE = MOOD_GENRES[MOOD] ? Number(process.env.MOODTASTE ?? 0.6) : 0;
function makeWorld(seed) {
    const r = rng(seed);
    const gv = GENRES.map(() => unit(Array.from({ length: DIM }, () => r.n())));
    // У настоящего трека Spotify до дюжины меток: жанр, поджанры, настроение. Поджанр — точка рядом с жанром
    const styles = GENRES.flatMap((G, g) => Array.from({ length: 6 }, (_, k) => ({ name: `${G[0]} ${["wave", "core", "gaze", "classic", "southern", "nu"][k]}`, v: unit(gv[g].map((x) => x + 0.35 * r.n())) })));
    const artists = Array.from({ length: 900 }, (_, i) => {
        const g = Math.floor(r() * GENRES.length), g2 = r() < 0.25 ? Math.floor(r() * GENRES.length) : g;
        return { name: "Artist " + i, uri: "spotify:artist:a" + i, g, g2, pop: r() * r(), v: unit(gv[g].map((x, k) => 0.7 * x + 0.3 * gv[g2][k] + 0.2 * r.n())) };
    });
    const tracks = new Map();
    for (const a of artists) for (let k = 0; k < 10; k++) {
        const g = r() < 0.7 ? a.g : a.g2, G = GENRES[g];
        const energy = Math.max(0.03, Math.min(0.97, G[3] + 0.13 * r.n()));
        const tags = [], v = unit(a.v.map((x) => x + 0.13 * r.n()));
        if (r() > 0.15) {
            for (const { s, c } of styles.map((s) => ({ s, c: dot(s.v, v) + 0.12 * r.n() })).sort((x, y) => y.c - x.c).slice(0, 2 + Math.floor(r() * 5))) tags.push([s.name, Math.max(0.2, Math.min(0.95, c))]);
            tags.push([r() < 0.1 ? r.pick(GENRES)[0] : G[0], 0.5 + 0.4 * r()]);
            if (r() < 0.6) tags.push([G[1], 0.3 + 0.4 * r()]);
            if (r() < 0.5) tags.push([energy > 0.65 ? "energetic" : energy < 0.35 ? "calm" : r.pick(["happy", "sad", "romantic"]), 0.3 + 0.4 * r()]);
        }
        const uri = `spotify:track:${a.uri.slice(15)}x${k}`;
        tracks.set(uri, { uri, i: tracks.size + 1, name: `Song ${a.name}-${k}`, a, energy, bpm: Math.round(G[2] * (1 + 0.08 * r.n())), tags, v, pop: a.pop * (0.4 + 0.6 * r()) });
    }
    return { gv, artists, tracks, list: Array.from(tracks.values()), byUri: new Map(artists.map((a) => [a.uri, a])), lists: new Map(), related: new Map() };
}
function makeUser(world, seed) {
    const r = rng(seed * 7919 + 13);
    const loved = [];
    while (loved.length < 3) { const g = Math.floor(r() * GENRES.length); if (!loved.includes(g)) loved.push(g); }
    const centers = loved.map((g, i) => ({ v: unit(world.gv[g].map((x) => x + 0.22 * r.n())), w: [1, 0.92, 0.85][i] }));
    // Люди разные: одному важен артист, другому — звучание, третьему — конкретная песня
    const artistWeight = SAME ? 0.05 + 0.25 * r() : 0.5 * r() ** 1.5, soundWeight = 0.75 + 0.5 * r(), trackNoise = 0.05 + 0.2 * r();
    const novelty = SAME ? 0 : 0.15 * r.n(), crowd = SAME ? 0 : 0.25 * r.n(), moody = SAME ? 0.12 : 0.35 * r();
    // Громкость: одному всё равно, другой терпеть не может тихое (или наоборот)
    const loudness = SAME ? 0 : 0.8 * r.n();
    const artistBias = new Map(world.artists.map((a) => [a.name, artistWeight * r.n()]));
    const here = []; // чего хочется в этом настроении
    const rm = rng(seed * 31 + 5);
    while (MOOD_TASTE && here.length < 2) { const g = rm.pick(MOOD_GENRES[MOOD]); if (!here.some((c) => c.g === g)) here.push({ g, v: unit(world.gv[g].map((x) => x + 0.22 * rm.n())) }); }
    const sound = (t, mood) => (1 - mood) * Math.max(...centers.map((c) => c.w * dot(c.v, t.v))) + (mood && mood * Math.max(...here.map((c) => dot(c.v, t.v))));
    const raw = (t, mood = 0) => soundWeight * sound(t, mood) + artistBias.get(t.a.name) + crowd * t.pop + loudness * (t.energy - 0.5) + trackNoise * (noise(seed * 7717, t.i) * 2 - 1);
    // Порог свой у каждого: нравится (больше 50%) примерно каждый десятый трек мира
    const makeTaste = (mood) => { const all = Float64Array.from(world.list.map((t) => raw(t, mood))).sort(), bar = all[Math.floor(all.length * 0.9)]; return (t) => raw(t, mood) - bar + 0.8; };
    const taste = makeTaste(0), wanted = MOOD_TASTE ? makeTaste(MOOD_TASTE) : taste;
    const ranked = world.list.map((t) => ({ t, u: taste(t) + 0.12 * r.n() })).sort((a, b) => b.u - a.u);
    const library = [];
    while (library.length < 240) { const x = r() < 0.9 ? ranked[Math.floor(r() * r() * 1300)].t : r.pick(world.list); if (!library.includes(x)) library.push(x); }
    const known = new Set(library.map((t) => t.a.name)); // новизна — отношение к артистам, которых нет в лайках
    return { centers: MOOD_TASTE ? here : centers, taste: (t) => wanted(t) + (known.has(t.a.name) ? 0 : novelty), library, moody };
}

const taster = (() => { // настоящая computeTaste из «Моей статистики»
    const src = read("listeningStats.js");
    const from = src.indexOf("function tasteBook("), to = src.indexOf("async function taste(");
    return new Function(`const DAY = 86400000, TASTE_HALF_LIFE_DAYS = ${(src.match(/TASTE_HALF_LIFE_DAYS = (\d+)/) || [])[1] || 45}; ${src.slice(from, to)}; return computeTaste;`)();
})();

// n лучших без сортировки всех шести тысяч
function top(items, n, score) {
    const s = items.map(score), sorted = Float64Array.from(s).sort(), edge = sorted[Math.max(0, sorted.length - n)];
    return items.map((t, i) => ({ t, s: s[i] })).filter((x) => x.s >= edge).sort((a, b) => b.s - a.s).slice(0, n).map((x) => x.t);
}
// Логистическая регрессия на настоящем вкусе по всем кандидатам — веса, лучше которых для слушателя не бывает
function idealWeights(rows) {
    const K = rows[0].length - 1, m = Array.from({ length: K }, (_, k) => avg(rows, (r) => r[k]));
    const X = rows.map((r) => r.slice(0, K).map((v, k) => (k ? v - m[k] : 1))), y = rows.map((r) => 1 / (1 + Math.exp(-9 * (r[K] - 0.8))));
    let w = new Array(K).fill(0);
    for (let it = 0; it < 8; it++) {
        const A = Array.from({ length: K }, (_, a) => [...Array.from({ length: K }, (_, b) => (a === b ? 1 : 0)), -w[a]]);
        X.forEach((x, i) => {
            const p = 1 / (1 + Math.exp(-dot(x, w))), h = p * (1 - p);
            for (let a = 0; a < K; a++) { A[a][K] += x[a] * (y[i] - p); for (let b = 0; b < K; b++) A[a][b] += h * x[a] * x[b]; }
        });
        for (let i = 0; i < K; i++) { const q = A[i][i]; A[i] = A[i].map((v) => v / q); for (let j = 0; j < K; j++) if (j !== i) { const f = A[j][i]; if (f) A[j] = A[j].map((v, k) => v - f * A[i][k]); } }
        w = w.map((v, i) => v + A[i][K]);
    }
    return w;
}
function checkWeights(pools) {
    const like = (u) => 1 / (1 + Math.exp(-9 * (u - 0.8)));
    const ideal = idealWeights(pools.flatMap((b) => b.items.map((e) => [...e.x, e.u])));
    const pick = (b, w) => {
        const best = (fresh, n) => b.items.filter((e) => Boolean(e.fresh) === fresh).map((e) => [dot(e.x, w), e.u]).sort((p, q) => q[0] - p[0]).slice(0, n);
        return avg([...best(false, 16), ...best(true, 8)], (e) => like(e[1]));
    };
    return { start: avg(pools, (b) => pick(b, b.start)), learned: avg(pools, (b) => pick(b, b.learned)), ideal: avg(pools, (b) => pick(b, ideal)), idealWeights: ideal };
}
async function run(variant, world, user, seed, ideal = null) {
    const [engine, ...off] = variant.split("+")[0].split("-");
    const from = engine === "old" ? process.env.OLD : DIR;
    const r = rng(seed * 31 + 5); // случайность слушателя — одна для обоих алгоритмов
    const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" }), w = dom.window;
    const algo = rng(seed * 101 + 7);
    w.Math.random = algo;
    let now = Date.UTC(2026, 0, 5, 18);
    w.Date.now = () => now;
    const row = (t) => ({ uri: t.uri, name: t.name, artists: [{ name: t.a.name, uri: t.a.uri }], duration: { milliseconds: 200000 }, isPlayable: true });
    const near = (v, n, id) => { const salt = hash01(id) * 2 ** 31; return top(world.list, n, (t) => dot(v, t.v) + 0.25 * t.pop + 0.3 * noise(salt, t.i)); };
    const lists = world.lists; // радио от варианта не зависит
    const playlist = (uri) => {
        if (lists.has(uri)) return lists.get(uri);
        const id = decodeURIComponent(uri.replace("spotify:playlist:", ""));
        const seedTrack = world.tracks.get(id), seedArtist = world.byUri.get(id);
        const g = GENRES.findIndex((x) => id.includes(x[0]) || id.includes(x[1]));
        const v = seedTrack ? seedTrack.v : seedArtist ? seedArtist.v : world.gv[g >= 0 ? g : MOOD_GENRES[MOOD] ? MOOD_GENRES[MOOD][Math.floor(hash01(id) * MOOD_GENRES[MOOD].length)] : Math.floor(hash01(id) * GENRES.length)];
        lists.set(uri, near(v, 50, id));
        return lists.get(uri);
    };
    const store = { "sf:myWaveSettings_v1": JSON.stringify({ mood: MOOD, batchSize: "20", engine: engine === "classic" ? "classic" : "super" }) };
    const records = [], pools = [];
    w.fetch = async () => ({ ok: false });
    w.__sfStats = { taste: async ({ affinityFrom }) => taster(records, now, affinityFrom) };
    w.Spicetify = {
        getAudioData: async (uri) => { const t = world.tracks.get(uri); return { track: { tempo: t.bpm, loudness: -17 + 13 * t.energy, duration: 200 }, segments: Array.from({ length: Math.round(200 * (2 + 4.5 * t.energy)) }, () => ({ loudness_max: t.energy > 0.5 ? -7 : -12 })) }; },
        Player: { data: { item: null, context: { uri: "" } }, isPlaying: () => true, getProgress: () => 0, addEventListener() {}, removeEventListener() {}, next() {}, back() {}, playUri: async () => {} },
        Platform: {
            PlaylistAPI: { getContents: async (uri) => ({ items: playlist(uri).map(row) }) }, PlayerAPI: { play: async () => {} },
            LibraryAPI: { getTracks: async ({ offset, limit }) => (limit > 200 && LAG ? await new Promise((r) => setTimeout(r, LAG)) : 0, { items: user.library.slice(offset, offset + limit).map(row), totalLength: user.library.length }), contains: async () => [false] },
            MetadataExtensionsAPI: { fetch: async (...args) => Object.fromEntries(args.map(([u]) => { const t = world.tracks.get(u); const e = Math.round(40 + 140 * t.energy); return [u, { 222: { bpm: t.bpm }, 237: { lows: [e], mids: [e], highs: [e * 0.8] }, 6: { descriptors: t.tags.map(([text, weight]) => ({ text, weight })) } }]; })) },
        },
        GraphQL: { Definitions: {}, Request: async (def, vars) => {
            if (def.name === "queryArtistRelated") {
                const a = world.byUri.get(vars.uri);
                if (!world.related.has(a.uri)) world.related.set(a.uri, top(world.artists.filter((x) => x !== a), 15, (x) => dot(a.v, x.v) + 0.25 * hash01(a.uri + x.uri)));
                const items = world.related.get(a.uri);
                return { data: { artistUnion: { profile: { name: a.name }, relatedContent: { relatedArtists: { items: items.map((x) => ({ uri: x.uri, profile: { name: x.name } })) } } } } };
            }
            const term = vars.searchTerm || vars.query || "";
            return { data: { searchV2: { playlists: { items: [0, 1, 2].map((i) => ({ data: { uri: "spotify:playlist:" + encodeURIComponent(term + "#" + i) } })) } } } };
        } },
        CosmosAsync: { get: async (url) => ({ mediaItems: [{ uri: "spotify:playlist:" + url.match(/seed_to_playlist\/([^?]+)/)[1] }] }) },
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        Topbar: { Button: function () {} }, Menu: { Item: function () { this.register = () => {}; } }, ContextMenu: { Item: function () { this.register = () => {}; } }, showNotification() {},
    };
    w.console.warn = (...a) => { if (process.env.VERBOSE) console.log(...a); };
    const load = (f) => source(f).runInContext(ctx);
    const ctx = dom.getInternalVMContext();
    load("sfCore.js");
    if (has("waveBrain.js")) {
        let brain = read("waveBrain.js", from);
        const patch = (a, b) => { const next = brain.replace(a, b); if (next === brain) throw new Error("не нашёл в waveBrain.js: " + a); brain = next; };
        for (const name of off) patch(new RegExp(`\\["${name}", [^\\]]+\\]`), `["${name}", 0, 0, 0, 0.001]`);
        if (process.env.LEARN && engine !== "ideal") {
            w.__pool = (items, learned, start) => { if (records.length >= 60) pools.push({ items: Array.from(items, ([x, fresh, uri]) => ({ x: Array.from(x), fresh, u: user.taste(world.tracks.get(uri)) })), learned: Array.from(learned), start: Array.from(start) }); };
            patch("scored.sort(", "window.__pool(scored.map((e) => [e.tr.brain.x, e.fresh, e.tr.uri]), " + (brain.includes("function fit(") ? "fit().weights" : "weights") + ", FEATURES.map((f) => f[1])); scored.sort(");
        }
        if (engine === "oracle") { w.__taste = (uri) => user.taste(world.tracks.get(uri)); patch("score: (points || 0) + POINTS *", "score: 200 * window.__taste(tr.uri) + 0 *"); }
        for (const [a, b, file] of VARIANTS[variant] || []) if (!file) patch(a, b);
        if (ideal) { w.__ideal = ideal; patch("start = FEATURES.map((f) => f[1])", "start = Array.from(window.__ideal)"); patch("if (tr.brain?.x) {", "if (false) {"); }
        if ((process.env.PROBE && engine === "super") || engine === "ideal" && !ideal) { // признаки всех кандидатов рядом с настоящим вкусом
            w.__probe = (x, tr) => probe.push([...Array.from(x), user.taste(world.tracks.get(tr.uri))]);
            patch("tr.brain = {", "window.__probe(x, tr); tr.brain = {");
        }
        w.eval(brain);
    }
    let waveSrc = read("myWave.js", from);
    for (const [a, b, file] of VARIANTS[variant] || []) if (file === "myWave.js") { if (!waveSrc.includes(a)) throw new Error("не нашёл в myWave.js: " + a); waveSrc = waveSrc.replace(a, b); }
    w.eval(waveSrc);
    const wave = w.__sfMyWave, ws = wave.state, dbg = wave._debug;
    const tick = () => new Promise((res) => setImmediate(res));
    const settle = async () => { for (let i = 0; i < 12; i++) await tick(); };
    const libUris = new Set(user.library.map((t) => t.uri)), libArtists = new Set(user.library.map((t) => t.a.name));
    const lastPlayed = new Map();
    const out = [];
    let buildMs = 0, builds = 0;
    for (let s = 0; s < SESSIONS; s++) {
        ws.playedUris.clear(); ws.explicitUris.clear();
        const focus = r.pick(user.centers); // сегодня хочется чего-то одного чуть больше
        let queue = [], session = [];
        for (let n = 0; n < PER_SESSION;) {
            if (!queue.length) {
                const t0 = process.hrtime.bigint();
                try { queue = Array.from(await dbg.build(ws.settings, 12, { recentUris: session.slice(-15) })); }
                catch (err) { if (process.env.VERBOSE) console.log(engine, String(err)); break; }
                buildMs += Number(process.hrtime.bigint() - t0) / 1e6; builds++;
            }
            const uri = queue.shift().uri, t = world.tracks.get(uri);
            if (ws.playedUris.has(uri)) continue;
            n++; session.push(uri);
            const days = lastPlayed.has(uri) ? (now - lastPlayed.get(uri)) / 86400000 : 99;
            const u = user.taste(t) + user.moody * dot(focus.v, t.v) - (days < 3 ? 0.25 : 0);
            const p = 1 / (1 + Math.exp(-9 * (u - 0.8)));
            const x = r(), y = r();
            const good = x < p;
            ws.playedUris.add(uri); ws.lastTrackUri = uri; ws.lastTrackItem = { uri, artists: [t.a.name], durationMs: 200000 };
            w.Spicetify.Player.data.item = row(t);
            const listened = good ? 200000 : y < 0.75 ? 12000 : 60000;
            records.push({ uri, name: t.name, artists: [t.a.name], durationMs: 200000, ts: now, counted: listened >= 30000, skipped: !good });
            lastPlayed.set(uri, now);
            now += listened;
            if (good && p > 0.8 && y < 0.12) { wave.state.active = false; dbg.feedback(true); await settle(); queue = []; }
            else if (!good && p < 0.2 && y > 0.8) { dbg.feedback(false); await settle(); ws.dislikeHandledUri = ""; queue = []; }
            else {
                if (MOOD_TASTE && good && p > 0.7 && y > 0.7) w.dispatchEvent(new w.CustomEvent("sf:quickadd", { detail: { status: "added", trackUri: uri, targetUri: "spotify:playlist:any" } }));
                dbg.trackLeft(uri, listened);
            }
            await settle();
            const info = ws.expTrackInfo?.get(uri);
            out.push({ s, good, p, from: info?.fromGenre ? "плейлисты" : info?.fromRelated ? "похожие артисты" : "радио", lib: libUris.has(uri), newArtist: !libArtists.has(t.a.name), artist: t.a.name, g: t.a.g });
        }
        now += 2 * 86400000;
    }
    const learned = dbg.brain?.()?.weights?.();
    w.close();
    return { learned, out, ms: buildMs / builds, check: pools.length ? checkWeights(pools) : null };
}

const avg = (a, f) => (a.length ? a.reduce((s, x) => s + f(x), 0) / a.length : 0);
async function listener(i) {
    const seed = SEED0 * 1000 + i, world = makeWorld(seed), user = makeUser(world, seed), res = {};
    for (const e of ENGINES) {
        res[e] = await run(e, world, user, seed);
        if (e.startsWith("ideal")) res[e] = await run(e, world, user, seed, idealWeights(probe.splice(0)));
    }
    if (process.env.PROBE) fs.writeFileSync(path.join(process.env.PROBE, `probe-${i}.json`), JSON.stringify(probe.splice(0)));
    res.library = avg(user.library, (t) => 1 / (1 + Math.exp(-9 * (user.taste(t) - 0.8))));
    return res;
}
if (process.send) {
    process.on("message", async (i) => {
        try { process.send({ i, res: await listener(i) }); } catch (err) { console.error(err); process.exit(1); }
    });
} else if (process.env.ONE) { // один слушатель в этом же процессе — для профилировщика
    listener(Number(process.env.ONE)).then(() => process.exit(0));
} else (async () => {
    const results = new Array(USERS);
    let next = 0;
    await Promise.all(Array.from({ length: JOBS }, () => new Promise((resolve, reject) => {
        const child = fork(__filename, process.argv.slice(2));
        try { os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW); } catch (_) {} // не мешаем игре и музыке
        const give = () => { if (next < USERS) child.send(next++); else { child.disconnect(); resolve(); } };
        child.on("message", ({ i, res }) => { results[i] = res; give(); });
        child.on("exit", (code) => { if (code) reject(new Error("процесс слушателя упал")); });
        give();
    })));
    const total = Object.fromEntries(ENGINES.map((e) => [e, results.map((x) => x[e])]));
    const pct = (x) => (100 * x).toFixed(1).padStart(5) + "%";
    console.log(`слушателей ${USERS}, пресет ${MOOD}, seed ${SEED0}, треков на каждого до ${SESSIONS * PER_SESSION}; свои лайки нравятся ${pct(avg(results, (x) => x.library))}`);
    for (const e of ENGINES) {
        const runs = total[e], all = runs.flatMap((x) => x.out);
        const by = (f) => all.filter(f);
        console.log([
            e.padEnd(16),
            `нравится ${pct(avg(all, (x) => x.p))}`,
            `(день 1 ${pct(avg(by((x) => x.s === 0), (x) => x.p))} → 5–6 ${pct(avg(by((x) => x.s >= 4), (x) => x.p))})`,
            `новые артисты ${pct(avg(all, (x) => x.newArtist))}, из них нравится ${pct(avg(by((x) => x.newArtist), (x) => x.p))}`,
            `не из лайков ${pct(avg(by((x) => !x.lib), (x) => x.p))}`,
            `свои треки ${pct(avg(all, (x) => x.lib))}, артисты из лайков ${pct(avg(all, (x) => !x.newArtist))}`,
            `разных артистов ${avg(runs, (x) => new Set(x.out.map((y) => y.artist)).size / x.out.length * 100).toFixed(0)}/100`,
            `сборка ${avg(runs, (x) => x.ms).toFixed(0)} мс`,
        ].join(" · "));
    }
    if (process.env.SOURCES) for (const e of ENGINES) { // откуда пришли треки и как заходили
        const all = total[e].flatMap((x) => x.out);
        console.log(e.padEnd(16), ["радио", "похожие артисты", "плейлисты"].map((f) => { const a = all.filter((x) => x.from === f); return `${f} ${pct(a.length / all.length)}, нравится ${pct(avg(a, (x) => x.p))}`; }).join(" · "));
    }
    if (process.env.LEARN) for (const e of ENGINES.filter((x) => total[x][0].check)) {
        const c = total[e].map((x) => x.check), d = c.map((x) => x.learned - x.start), m = avg(d, (x) => x);
        console.log(`${e.padEnd(16)} выбор по весам: стартовые ${pct(avg(c, (x) => x.start))}, выученные ${pct(avg(c, (x) => x.learned))}, идеальные ${pct(avg(c, (x) => x.ideal))}; обучение ${(100 * m).toFixed(1)} п.п. ± ${(196 * Math.sqrt(avg(d, (x) => (x - m) ** 2) / Math.max(1, d.length - 1))).toFixed(1)}, лучше у ${d.filter((x) => x > 0).length} из ${d.length}`);
    }
    if (process.env.WEIGHTS) for (const e of ENGINES.filter((x) => !x.startsWith("classic"))) console.log(e, "веса:", Object.keys(total[e][0].learned).map((k) => `${k} ${avg(total[e], (x) => x.learned[k]).toFixed(2)}`).join(", "));
    for (const e of ENGINES.slice(1)) { // каждый против первого, на тех же слушателях
        const d = total[e].map((x, i) => avg(x.out, (y) => y.p) - avg(total[ENGINES[0]][i].out, (y) => y.p));
        const m = avg(d, (x) => x), se = Math.sqrt(avg(d, (x) => (x - m) ** 2) / Math.max(1, d.length - 1));
        console.log(`${e} − ${ENGINES[0]}: ${(100 * m).toFixed(1)} п.п. ± ${(196 * se).toFixed(1)}; лучше у ${d.filter((x) => x > 0).length} из ${d.length}`);
    }
    process.exit(0);
})();

// «Супер-волна»: ядро подбора (waveBrain.js) и его связь с волной.   node wave_brain.test.js <waveBrain.js> <waveBrain+myWave>
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x !== "" ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 8000) => { const t0 = Date.now(); while (!f() && Date.now() - t0 < ms) await sleep(20); return Boolean(f()); };

const win = {};
new Function("window", fs.readFileSync(process.argv[2], "utf8"))(win);
const B = win.SFWaveBrain;
let clock = Date.UTC(2026, 0, 1), s = 7;
const random = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
const make = () => B.create({ now: () => clock, random });
const track = (id, tags, o = {}) => ({ uri: "spotify:track:" + id, name: "Song " + id, artists: [o.artist || "A" + id], tags: tags.map(([text, weight]) => ({ text, weight })), waveEnergy: o.loud ?? 0.5, energy: o.loud ?? 0.5, bpm: o.bpm || 120, vocalShare: 0.4, bassRatio: 0.33, ...o.extra });
const METAL = [["metal", 0.9], ["hard rock", 0.5]], LOFI = [["lo-fi", 0.9], ["chill beats", 0.6]], POP = [["pop", 0.8]], JAZZ = [["jazz", 0.9]];
const many = (n, p, tags, o) => Array.from({ length: n }, (_, i) => track(p + i, tags, o));
const share = (list, p) => list.filter((t) => t.uri.includes(":" + p)).length;
const ranked = (b, items, taste) => b.rank(items, { explore: 0, ...taste }).scored.map((x) => x.tr);

// похожесть
{
    const all = [...many(5, "m", METAL, { loud: 0.9, bpm: 160 }), ...many(5, "l", LOFI, { loud: 0.2, bpm: 80 }), ...many(20, "p", POP)];
    const { similarity } = B.buildSpace(all);
    check("same genre is closer than another one", similarity(all[0], all[1]) > similarity(all[0], all[5]) + 0.4);
    const half = track("x", METAL, { loud: 0.9, bpm: 80 });
    check("80 and 160 BPM count as the same tempo", similarity(half, all[0]) > 0.95, similarity(half, all[0]).toFixed(2));
    check("a track without tags is unknown, not similar", similarity(track("n", []), all[0]) === null);
}
// две стороны вкуса
{
    const items = () => [...many(10, "m", METAL, { loud: 0.9 }), ...many(10, "l", LOFI, { loud: 0.2 }), ...many(10, "j", JAZZ), ...many(10, "p", POP)].map((tr) => ({ tr, points: 0 }));
    const likes = [...many(12, "em", METAL, { loud: 0.9 }), ...many(12, "el", LOFI, { loud: 0.2 })].map((tr) => ({ tr, w: 1 }));
    const top = ranked(make(), items(), { likes }).slice(0, 20);
    check("metal and lo-fi are two tastes, not an average", share(top, "m") === 10 && share(top, "l") === 10, `${share(top, "m")}/${share(top, "l")}`);
    // те же скипы и дослушивания внутри любимых жанров
    const reacts = [...many(8, "rm", METAL, { loud: 0.9 }).map((tr) => ({ tr, y: -1, w: 1 })), ...many(8, "rl", LOFI, { loud: 0.2 }).map((tr) => ({ tr, y: 1, w: 1 }))];
    const after = ranked(make(), items(), { likes, reacts }).slice(0, 10);
    check("skipping metal and finishing lo-fi puts lo-fi first", share(after, "l") === 10, String(share(after, "l")));
    const one = ranked(make(), items(), { likes: likes.slice(0, 1) });
    check("your filters outweigh a single like", ranked(make(), items().map((x) => ({ ...x, points: x.tr.uri.includes(":p") ? 12 : 0 })), { likes: likes.slice(0, 1) }).slice(0, 10).every((t) => t.uri.includes(":p")) && one.length === 40);
}
// обучение
{
    const b = make(), start = b.weights();
    for (let i = 0; i < 150; i++) {
        // слушателю важно совпадение радио, а любимый артист — нет
        const tr = track("t" + i, POP);
        tr.from = i % 2 ? [{ key: "a", rank: 0 }, { key: "b", rank: 0 }] : [{ key: "a", rank: 40 }];
        b.rank([{ tr, points: 0, artist: i % 4 < 2 ? 1 : 0 }], { explore: 0 });
        b.learn(tr, i % 2 ? "finish" : "skip", "mix");
    }
    const w = b.weights();
    check("a feature that works gets heavier", w.consensus > start.consensus + 0.2, `${start.consensus} → ${w.consensus.toFixed(2)}`);
    check("one that doesn't — not heavier", w.artist <= start.artist + 0.1, `${start.artist} → ${w.artist.toFixed(2)}`);
    const c = make();
    c.restore(JSON.parse(JSON.stringify(b.dump())));
    check("everything learned survives a restart", JSON.stringify(c.dump()) === JSON.stringify(b.dump()) && c.seen === 150);
    c.restore({ v: 2, features: B.FEATURES, samples: [[["x"], 1, 1, 1], "junk", [Array(B.FEATURES.length).fill(0), 7, 1, 1]], examples: "junk", seeds: [[1, 2]] });
    check("a broken save doesn't break the wave", c.weights().artist === start.artist && c.weights().like <= 2.5 && c.remembered("mix").length === 0);
    c.restore({ ...b.dump(), features: ["other"] });
    check("features changed in an update: weights start over, liked tracks stay", c.weights().consensus === start.consensus && c.remembered("mix").length > 0);
    // «Громче» и «любимый артист» ходят вместе, но слушателю важна только громкость
    const both = (n) => {
        const e = make();
        for (let i = 0; i < n; i++) {
            const pair = [0.9, 0.2].map((loud, k) => ({ tr: track(`q${i}-${k}`, POP, { loud }), points: 0, artist: (k === 0) === (i % 5 > 0) ? 1 : 0 }));
            e.rank([...pair, ...many(4, `f${i}-`, POP).map((tr) => ({ tr, points: 0 }))], { explore: 0 });
            pair.forEach(({ tr }, k) => e.learn(tr, k ? "finish" : "skip", "mix"));
        }
        return e.weights();
    };
    const quiet = both(60);
    check("someone who likes it quiet gets a minus for loudness", quiet.loud < -0.8, quiet.loud.toFixed(2));
    check("it is learned within an evening, not a month", both(15).loud < -0.35, both(15).loud.toFixed(2));
    const known = track("kn", POP), fresh1 = track("fr1", POP), fresh2 = track("fr2", POP);
    make().rank([{ tr: known, circle: 0.9, artist: 1 }, { tr: fresh1, circle: 0.8, fresh: true }, { tr: fresh2, circle: 0.1, fresh: true }], { explore: 0 });
    const circleAt = B.FEATURES.indexOf("circle");
    check("artist circles only judge new artists", known.brain.x[circleAt] === 0 && fresh1.brain.x[circleAt] > fresh2.brain.x[circleAt]);
    const bad = make();
    for (let i = 0; i < 60; i++) { const tr = track("z" + i, METAL); tr.from = [{ key: "good", rank: 0 }]; bad.rank([{ tr, artist: 1, points: 0 }], {}); bad.learn(tr, "dislike", "mix"); }
    check("no streak of dislikes makes a loved artist a minus", bad.weights().artist >= 0 && bad.weights().like >= 0);
    check("…but the radio they came from loses trust", bad.seedLuck("good") < -0.3, bad.seedLuck("good").toFixed(2));
    clock += 400 * 86400000;
    check("a year later it is forgotten", bad.seedLuck("good") > -0.15 && bad.remembered("mix").length === 0, bad.seedLuck("good").toFixed(2));
}
// настроения
{
    const b = make();
    b.learn(track("d", METAL), "dislike", "chill");
    const w = (mood) => b.remembered(mood)[0]?.w || 0;
    check("a dislike in «Chill» counts less in «Rave»", w("chill") > w("rave") * 2 && w("rave") > 0, `${w("chill")} / ${w("rave").toFixed(2)}`);
    const t = make();
    t.learn(track("a", METAL), "skip", "mix");
    check("one skip doesn't rebuild the wave", !t.sessionTurned("mix"));
    t.learn(track("b", METAL), "skip", "mix");
    check("two skips of the same music do", t.sessionTurned("mix"));
    t.learn(track("c", METAL), "skip", "mix");
    check("the third one is not a reason to rebuild again", !t.sessionTurned("mix"));
    const u = make();
    u.learn(track("a", METAL), "skip", "mix"); u.learn(track("b", LOFI, { loud: 0.1, bpm: 85 }), "skip", "mix");
    check("two skips of different music don't", !u.sessionTurned("mix"));
}
// память
{
    const b = make();
    b.learn(track("loved", METAL), "more", "mix");
    for (let i = 0; i < 700; i++) b.learn({ ...track("p" + i, POP), from: [{ key: "seed" + i, rank: 0 }] }, "finish", "mix");
    const kept = b.remembered("mix");
    check("«Больше такого» outlives hundreds of ordinary listens", kept.length === 300 && kept.some((e) => e.uri.endsWith(":loved")), String(kept.length));
    check("radio memory is limited, the fresh ones stay", b.dump().seeds.length === 600 && b.seedLuck("seed699") > 0 && b.seedLuck("seed0") === 0);
}
// «Похоже на…»: образец всего один, но это прямая просьба
{
    const items = () => [...many(10, "m", METAL, { loud: 0.9 }).map((tr) => ({ tr, points: 0 })), ...many(10, "p", POP).map((tr) => ({ tr, points: 8 }))];
    const likes = [{ tr: track("ref", METAL, { loud: 0.9 }), w: 2 }];
    const top = (sample) => share(ranked(make(), items(), { likes, sample }).slice(0, 10), "m");
    check("a sample leads the wave, a single like doesn't", top(true) === 10 && top(false) === 0, `${top(true)} / ${top(false)}`);
}
// подборка
{
    const b = make();
    const items = [...many(30, "m", METAL, { loud: 0.9 }).map((tr) => ({ tr, points: 3 })), ...many(30, "l", LOFI, { loud: 0.2 }).map((tr) => ({ tr, points: 0 }))];
    const order = b.compose(b.rank(items, { explore: 0 }), { count: 20 });
    check("the wave isn't twenty of the same", share(order.slice(0, 20), "l") >= 5, String(share(order.slice(0, 20), "l")));
    const blank = b.compose(b.rank([...many(30, "m", METAL).map((tr) => ({ tr, points: 12 })), ...many(30, "n", []).map((tr) => ({ tr, points: 0 }))], { explore: 0 }), { count: 20 });
    check("tracks without tags don't push out those that fit the filter", share(blank.slice(0, 20), "n") <= 2, String(share(blank.slice(0, 20), "n")));
    check("compose loses and repeats nothing", order.length === 60 && new Set(order).size === 60);
    const known = many(200, "k", POP).map((tr) => ({ tr, points: 40 })), fresh = many(60, "f", POP).map((tr) => ({ tr, points: 0, fresh: true }));
    const related = many(20, "r", POP, { extra: { fromRelated: true } }).map((tr) => ({ tr, points: -30, fresh: true }));
    const mix = b.compose(b.rank([...known, ...fresh, ...related], { explore: 0 }), { count: 30, share: 1 / 3 });
    check("new artists keep their third", share(mix.slice(0, 30), "f") + share(mix.slice(0, 30), "r") === 10, `${share(mix.slice(0, 30), "f")}+${share(mix.slice(0, 30), "r")}`);
    check("half of it — similar artists, even from the bottom of the list", share(mix.slice(0, 30), "r") === 5 && mix.length === 280, `${share(mix.slice(0, 30), "r")}, ${mix.length}`);
    const loud = [0.9, 0.2, 0.8, 0.3, 0.7, 0.4].map((l, i) => track("s" + i, POP, { loud: l, artist: i < 2 ? "Same" : "S" + i }));
    const seq = b.sequence(loud, track("prev", POP, { loud: 0.9, artist: "Same" }));
    const jump = (l) => l.slice(1).reduce((a, t, i) => a + Math.abs(t.energy - l[i].energy), 0);
    check("smooth order: fewer jumps in loudness", jump(seq) < jump(loud) * 0.6 && seq.length === 6, `${jump(loud).toFixed(1)} → ${jump(seq).toFixed(1)}`);
    check("the same artist doesn't play twice in a row", seq[0].artists[0] !== "Same");
    const seeds = b.pickSeeds([...many(10, "m", METAL, { loud: 0.9 }), ...many(3, "l", LOFI, { loud: 0.2 }), ...many(3, "j", JAZZ)].map((tr) => ({ tr, cost: 0 })), 3);
    check("starting points cover different sides of taste", ["m", "l", "j"].filter((p) => share(seeds, p)).length >= 2, seeds.map((t) => t.uri.slice(14)).join());
}

// ---- вместе с волной ----
function boot(store, settings = {}, { liked = ["l1", "l2", "l3"], libraryMs = 0 } = {}) {
    const w = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", pretendToBeVisual: true }).window;
    w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (/^create/.test(k) ? () => ({ addColorStop() {} }) : () => {}) });
    const KEY = "sf:myWaveSettings_v1";
    if (!store[KEY]) store[KEY] = JSON.stringify({ batchSize: "20", ...settings });
    const song = (id) => ({ uri: "spotify:track:" + id, name: id.startsWith("dup") ? `Twin (${id === "dup1" ? "Remastered 2011" : "Single Version"})` : "name " + id, artists: [{ name: id.startsWith("dup") ? "Twins" : "a-" + id, uri: "spotify:artist:" + id }], duration: { milliseconds: 200000 }, isPlayable: true });
    const st = { ctx: [], idx: 0, uri: "", ev: [], fetched: 0 };
    const cur = () => { w.Spicetify.Player.data = { item: song(st.ctx[st.idx].split(":").pop()), context: { uri: st.uri } }; st.ev.forEach((f) => f()); };
    w.fetch = async () => ({ ok: false });
    w.Spicetify = {
        Player: { data: { item: null, context: { uri: "" } }, isPlaying: () => true, getProgress: () => 1000, getDuration: () => 200000, playUri: async () => {}, pause() {}, removeEventListener() {}, addEventListener: (e, f) => { if (e === "songchange") st.ev.push(f); }, next: () => { st.idx++; cur(); }, back: () => {} },
        Platform: {
            PlaylistAPI: { getContents: async (uri) => ({ items: [...(uri.includes("dups") ? [] : ["dup1", "dup2"]), ...Array.from({ length: 40 }, (_, i) => (i < 15 ? "both" + i : decodeURIComponent(uri).split(":").pop().replace(/\W/g, "") + i))].map(song) }) },
            PlayerAPI: { play: async (c, _o, o) => { st.ctx = c.pages[0].items.map((x) => x.uri); st.idx = o.skipTo.index; st.uri = c.uri; cur(); } },
            LibraryAPI: { getTracks: async ({ offset, limit }) => { if (limit > 200 && libraryMs) await sleep(libraryMs); return { items: offset ? [] : liked.map(song), totalLength: liked.length }; }, contains: async () => [false] },
            MetadataExtensionsAPI: { fetch: async (...a) => { st.fetched += a.length; return Object.fromEntries(a.map(([u]) => [u, { 222: { bpm: 110 }, 237: { lows: [90], mids: [80], highs: [70] }, 6: { descriptors: [{ text: "pop", weight: 0.8 }] } }])); } },
        },
        GraphQL: { Definitions: {}, Request: async () => ({ data: { artistUnion: { profile: { name: "x" }, relatedContent: { relatedArtists: { items: [] } } } } }) },
        CosmosAsync: { get: async (url) => ({ mediaItems: [{ uri: "spotify:playlist:" + url.match(/seed_to_playlist\/([^?]+)/)[1] }] }) },
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        Topbar: { Button: function () {} }, Menu: { Item: function () { this.register = () => {}; } }, ContextMenu: { Item: function () { this.register = () => {}; } }, showNotification() {},
    };
    w.requestAnimationFrame = (f) => setTimeout(f, 50); w.cancelAnimationFrame = clearTimeout;
    w.eval(fs.readFileSync(path.join(__dirname, "..", "extension", "sfCore.js"), "utf8"));
    w.eval(fs.readFileSync(process.argv[3], "utf8"));
    return { w, st, store, wave: w.__sfMyWave, ws: w.__sfMyWave.state, dbg: w.__sfMyWave._debug };
}
const BRAIN = "sf:myWaveBrain_v1";
(async () => {
    const store = {};
    const t = boot(store);
    await t.wave.start(); await until(() => !t.ws.refillInFlight);
    const ids = t.ws.queuedUris.map((u) => u.split(":").pop());
    check("the new engine is on by default", t.ws.expStats.engine === "super" && /^Супер-волна/.test(t.dbg.statsText()), t.dbg.statsText().slice(0, 80));
    check("one song in two releases plays once", ids.filter((x) => x.startsWith("dup")).length <= 1);
    const info = t.ws.expTrackInfo.get(t.ws.queuedUris[0]);
    {
        const LOG = "sf:waveLog_v1";
        await until(() => store[LOG]);
        const row = JSON.parse(store[LOG])[0], line = t.wave.batchLog()[0];
        check("batch log: every track taken is marked", row.why === "запуск" && row.picked.replace(/\||запас:/g, "").length === t.ws.expStats.picked, `${row.picked} ${t.ws.expStats.picked}`);
        check("batch log: shows where tracks were lost", row.found[0] === t.ws.expStats.candidates && /кандидаты \d+ \(своих \d+\) → с громкостью \d+/.test(line) && !/undefined|NaN/.test(line), line);
        check("batch log: no track names", !/name |Twin/.test(store[LOG]));
        const full = boot({ [LOG]: JSON.stringify(Array.from({ length: 60 }, () => ({ at: 1, why: "старая", want: 1, picked: "." }))) });
        await full.wave.start(); await until(() => !full.ws.refillInFlight);
        const lines = full.wave.batchLog();
        check("batch log: survives a restart, old entries go first", lines.length === 60 && /старая/.test(lines[0]) && /запуск/.test(lines[59]), String(lines.length));
        const broken = boot({ [LOG]: "{oops" });
        check("batch log: broken storage doesn't stop the wave", (await broken.wave.start()) === true && broken.wave.batchLog().length === 1);
    }
    check("every track can say why it's here", t.ws.queuedUris.every((u) => t.ws.expTrackInfo.get(u)?.brain?.why), info.brain.why);
    const both = t.ws.queuedUris.map((u) => t.ws.expTrackInfo.get(u)).find((x) => x.name.includes("both"));
    check("a track from several radios knows it", both?.from.length >= 2, String(both?.from.length));
    t.dbg.feedback(true);
    t.dbg.trackLeft(t.ws.queuedUris[3], 200000);
    t.dbg.trackLeft(t.ws.queuedUris[4], 12000);
    await until(() => store[BRAIN]);
    await sleep(350);
    check("«Больше такого», finished and skipped are all learned", t.dbg.brain().seen === 3 && JSON.parse(store[BRAIN]).examples.length === 3, String(t.dbg.brain().seen));
    t.w.dispatchEvent(new t.w.CustomEvent("sf:quickadd", { detail: { status: "added", trackUri: t.ws.queuedUris[6], targetUri: "spotify:playlist:any" } }));
    check("a track saved into the playlist is a strong plus", t.dbg.brain().seen === 4 && t.dbg.brain().remembered("mix").some((e) => e.uri === t.ws.queuedUris[6] && e.strong && e.y > 0));
    t.dbg.trackLeft(t.ws.queuedUris[6], 200000);
    t.w.dispatchEvent(new t.w.CustomEvent("sf:quickadd", { detail: { status: "added", trackUri: "spotify:track:notwave", targetUri: "spotify:playlist:any" } }));
    check("…once, and only for tracks of the wave", t.dbg.brain().seen === 4, String(t.dbg.brain().seen));
    await sleep(350);
    const again = boot({ ...store });
    check("after a restart it remembers", again.dbg.brain().seen === 4);
    const before = t.st.fetched;
    await t.dbg.build(t.ws.settings, 10, {});
    const first = t.st.fetched - before, mid = t.st.fetched;
    await t.dbg.build(t.ws.settings, 10, {});
    check("your own tracks are not requested again and again", t.st.fetched - mid <= first, `${first}, ${t.st.fetched - mid}`);

    const classic = boot({}, { engine: "classic" });
    await classic.wave.start(); await until(() => !classic.ws.refillInFlight);
    classic.dbg.feedback(true); await sleep(400);
    check("«Обычный» works as before and learns nothing", classic.ws.expStats.engine === "classic" && classic.dbg.brain() === null && !classic.store[BRAIN]);
    const off = boot({}, { tasteMemory: "off" });
    await off.wave.start(); off.dbg.feedback(true); await sleep(400);
    check("«Только эта сессия»: nothing is saved", off.dbg.brain().seen === 1 && !off.store[BRAIN]);

    // Полная медиатека ещё грузится, а волна уже стартует
    const slow = boot({}, {}, { liked: ["both0", "both1", "both2", "l1"], libraryMs: 60000 });
    await slow.wave.start();
    const circle = slow.w.SFWaveBrain.FEATURES.indexOf("circle"), artist = slow.w.SFWaveBrain.FEATURES.indexOf("artist");
    const xs = Array.from(slow.ws.expTrackInfo.values()).map((x) => x.brain?.x).filter(Boolean);
    check("a slow library: the first tracks already know your artists", xs.length > 0 && xs.some((x) => x[circle] !== 0) && xs.some((x) => x[artist] > 0), `${xs.length} tracks`);
    // Громкость сыгравшего не должна попасть в следующую подборку как «место в прошлой»
    const cached = Array.from(t.dbg.featureCache.values()).filter((x) => x.energySrc === "wave");
    check("cached loudness is raw", cached.length > 0 && cached.every((x) => x.energy === x.waveEnergy), String(cached.length));

    const duel = boot({}, { engine: "compare" });
    const real = duel.w.Math.random;
    const batch = async (r) => { let n = 0; duel.w.Math.random = () => (n++ ? real() : r); const b = await duel.dbg.build(duel.ws.settings, 8, {}); duel.w.Math.random = real; return b; };
    await duel.wave.start(); await until(() => !duel.ws.refillInFlight);
    // сразу после подборки: следующая может взять те же треки
    const madeBy = (b) => Array.from(new Set((b.tracks || b).map((x) => duel.ws.expTrackInfo.get(x.uri || x)?.engine))).join();
    const e1 = madeBy(await batch(0.1)), a2 = await batch(0.9), engines = [e1, madeBy(a2)];
    check("«Сравнить вслепую»: a batch is made by one engine", engines.join("|") === "super|classic", engines.join("|"));
    check("the panel doesn't give away which one", duel.ws.expStats.engine === "compare" && /сравниваю вслепую/.test(duel.dbg.statsText()), duel.dbg.statsText().slice(0, 90));
    const votes = () => { const d = duel.dbg.brain().duel; return d.super.concat(d.classic); };
    const was = votes(), uri = (x) => x.uri || x;
    duel.dbg.trackLeft(uri((a2.tracks || a2)[0]), 200000);
    duel.dbg.trackLeft(uri((a2.tracks || a2)[0]), 200000);
    duel.dbg.trackLeft(uri((a2.tracks || a2)[1]), 12000);
    check("one track — one vote, for the engine that chose it", votes().map((v, i) => v - was[i]).join() === "0,0,1,1", votes().join());
    await until(() => duel.store[BRAIN]);
    check("the score survives a restart", (await sleep(350), JSON.parse(duel.store[BRAIN]).duel.classic.join()) === votes().slice(2).join());

    t.wave.open();
    const doc = t.w.document;
    const pill = (text) => Array.from(doc.querySelectorAll(".sf-mw-pill")).find((x) => x.textContent === text);
    const button = () => doc.querySelector(".sf-mw-super");
    check("the button shows it is on", button()?.classList.contains("on") && button().getAttribute("aria-checked") === "true" && /вкл$/.test(button().textContent), button()?.textContent);
    pill("Забыть всё").click(); pill("Точно? Нажми ещё раз").click();
    await sleep(400);
    check("«Забыть всё» forgets it too", !store[BRAIN] && t.dbg.brain().seen === 0);
    const engineSaved = () => JSON.parse(store["sf:myWaveSettings_v1"]).engine;
    const playing = t.w.Spicetify.Player.data.item.uri, ahead = () => t.ws.pendingReplace?.uris.length || 0;
    button().click();
    check("the button turns it off and remembers", engineSaved() === "classic" && !button().classList.contains("on") && /выкл$/.test(button().textContent));
    check("the wave ahead is rebuilt at once, no «Применить»", await until(() => ahead() > 0) && !t.ws.dirty && /^Обычный подбор/.test(t.ws.statusText), t.ws.statusText);
    check("the current track plays on", t.w.Spicetify.Player.data.item.uri === playing);
    t.ws.pendingReplace = null;
    button().click(); button().click(); button().click();
    check("quick clicks: the last one wins", await until(() => ahead() > 0) && engineSaved() === "super" && t.ws.expStats.engine === "super" && !t.ws.dirty, `${engineSaved()} ${t.ws.dirty}`);
    t.ws.dirty = true;
    t.ws.pendingReplace = null;
    button().click(); await sleep(150);
    check("unapplied filters are not applied behind your back", ahead() === 0 && t.ws.dirty && engineSaved() === "classic");
    pill("Сравнить вслепую").click();
    check("blind comparison is in the fine tuning", engineSaved() === "compare" && pill("Сравнить вслепую").classList.contains("active") && /сравнение$/.test(button().textContent));
    check("whoever turned it off keeps the usual wave", boot({}, { engine: "classic" }).ws.settings.engine === "classic");
    check("settings from before the Super Wave get it", boot({}, { mood: "chill" }).ws.settings.engine === "super");
    console.log(fail ? `\n${fail} FAILED` : "\nALL OK");
    process.exit(fail ? 1 : 0);
})();

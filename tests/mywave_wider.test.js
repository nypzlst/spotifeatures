// «Моя волна» шире: похожие артисты в подборе, вкус шире одного артиста, «Моя волна отсюда»
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
const coreSrc = fs.readFileSync(path.join(__dirname, "..", "extension", "sfCore.js"), "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T = (id) => "spotify:track:" + id;
const A = (name) => "spotify:artist:" + name;
const short = (arr) => arr.map((u) => u.split(":").pop());
const LIVE_HASH = "c".repeat(64);
const TASTE = "sf:myWaveTaste_v1", SETTINGS = "sf:myWaveSettings_v1";

// Трек "x@artist-7": артист виден из id. Радио от сида — 12 треков его «круга» (по артисту на трек).
// Похожие на артиста P: P~1 … P~8.
const artistOf = (id) => (id.includes("@") ? id.split("@")[1] : "a-" + id);
const song = (id) => ({ uri: T(id), name: "name " + id, artists: [{ name: artistOf(id), uri: A(artistOf(id)) }], duration: { milliseconds: 200000 }, isPlayable: true });

function boot({ settings = {}, library = ["lib0@Home"], store = {}, related = null, emptyRadio = () => false, meta = null } = {}) {
    const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window;
    w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (/^create/.test(k) ? () => ({ addColorStop() {} }) : () => {}) });
    const st = { ctx: [], idx: 0, ctxUri: "", ev: {}, seeds: [], asked: [], liked: new Set(), plays: [], menu: [], notes: [] };
    const fire = (ev, data) => (st.ev[ev] || []).forEach((f) => f({ data }));
    if (!store[SETTINGS]) store[SETTINGS] = JSON.stringify({ batchSize: "20", artistVariety: "3", ...settings });
    const setCur = (uri, ctxUri) => { if (ctxUri) st.ctxUri = ctxUri; w.Spicetify.Player.data = { item: song(uri.split(":").pop()), context: { uri: st.ctxUri } }; fire("songchange"); };
    const radio = (seed) => Array.from({ length: 12 }, (_, i) => `${seed.split(":").pop().replace(/@/g, "+")}.${i}@${seed.includes(":artist:") ? seed.split(":").pop() : "r" + i}`);
    w.fetch = async (url) => (url === "/xpui-routes-artist.js" ? { ok: true, text: async () => `x("queryArtistRelated","query","${LIVE_HASH}",null)` } : { ok: false });
    w.Spicetify = {
        Player: {
            data: { item: null, context: { uri: "" } }, isPlaying: () => true, getProgress: () => 42000, getDuration: () => 200000,
            addEventListener: (ev, f) => { (st.ev[ev] = st.ev[ev] || []).push(f); }, removeEventListener() {}, playUri: async () => {}, pause() {},
            next: () => { const go = () => { st.idx++; setCur(st.ctx[st.idx]); }; if (st.lag) st.lag(go); else go(); }, back: () => { st.idx--; setCur(st.ctx[st.idx]); },
        },
        Platform: {
            PlaylistAPI: { getContents: async (uri) => { const seed = decodeURIComponent(uri.replace("spotify:playlist:", "")); return { items: emptyRadio(seed) ? [] : radio(seed).map(song) }; } },
            PlayerAPI: { play: async (ctx, _o, o) => { st.plays.push(o); st.ctx = ctx.pages[0].items.map((x) => x.uri); st.idx = o.skipTo.index; st.ctxUri = ctx.uri; setCur(st.ctx[st.idx]); }, async skipToNext(row) { st.native = (st.native || 0) + 1; if (row) setCur(row.uri); else { st.idx++; setCur(st.ctx[st.idx]); } } },
            LibraryAPI: { getTracks: async ({ offset, limit }) => ({ items: library.slice(offset, offset + limit).map(song), totalLength: library.length }), contains: async (uri) => [st.liked.has(uri)] },
            MetadataExtensionsAPI: { fetch: async (...args) => Object.fromEntries(args.map(([u]) => [u, meta ? { 222: { bpm: meta.bpm }, 95: { energy: meta.energy, valence: 0.5 } } : {}])) },
        },
        GraphQL: {
            Definitions: {},
            Request: async (def, vars) => {
                if (def.name === "getTrackName") return { data: { trackUnion: { __typename: "Track", name: "name " + vars.uri.split(":").pop() } } };
                if (def.name !== "queryArtistRelated") return {};
                st.asked.push(vars.uri); st.hash = def.sha256Hash;
                const name = vars.uri.split(":").pop();
                const items = related ? await related(name) : Array.from({ length: 8 }, (_, i) => `${name}~${i + 1}`);
                return { data: { artistUnion: { profile: { name }, relatedContent: { relatedArtists: { items: items.map((n) => ({ uri: A(n), profile: { name: n } })) } } } } };
            },
        },
        CosmosAsync: { get: async (url) => { const seed = decodeURIComponent(url.match(/seed_to_playlist\/([^?]+)/)[1]); st.seeds.push(seed); return { mediaItems: [{ uri: "spotify:playlist:" + encodeURIComponent(seed) }] }; } },
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        Topbar: { Button: function () {} }, Menu: { Item: function () { this.register = () => {}; } },
        ContextMenu: { Item: function (name, onClick, shouldAdd) { this.register = () => st.menu.push({ name, onClick, shouldAdd }); } },
        showNotification: (m) => st.notes.push(m),
    };
    w.requestAnimationFrame = (f) => setTimeout(f, 50); w.cancelAnimationFrame = clearTimeout;
    w.eval(coreSrc);
    w.eval(src);
    const wave = w.__sfMyWave, ws = wave.state;
    const settle = async () => { for (let i = 0; i < 80 && ws.refillInFlight; i++) await sleep(25); await sleep(850); return short(ws.queuedUris); };
    return {
        w, st, ws, store, wave, setCur, settle,
        start: async () => { await wave.start(); return settle(); },
        from: async (uri) => { const ok = await wave.startFrom(uri); await settle(); return ok; },
        near: (name) => ws.nearScores.get(name.toLowerCase()) || 0,
        artistSeeds: () => st.seeds.filter((s) => s.includes(":artist:")).map((s) => s.split(":").pop()),
        filters: () => ["mood", "tempo", "duration", "sound", "vibe", "vocal"].map((k) => ws.settings[k]).join(),
        cur: () => w.Spicetify.Player.data.item.uri,
    };
}

const cases = {
    async pool() {
        const t = boot({ settings: { batchSize: "40" }, library: ["l1@One", "l2@Two"] });
        const q = await t.start();
        const rel = q.filter((x) => x.includes("~"));
        check("balanced: 3 similar artists join the pool", new Set(t.artistSeeds()).size === 3 && t.artistSeeds().every((n) => /^(One|Two)~\d$/.test(n)), t.artistSeeds().join());
        check("their tracks really get into the wave", rel.length >= 3 && rel.length < q.length, `${rel.length} of ${q.length}`);
        check("the request uses the hash of the installed Spotify", t.st.hash === LIVE_HASH);
        check("both of your artists give neighbours", new Set(t.artistSeeds().map((n) => n.split("~")[0])).size === 2);
        check("«Подбор» names the similar artists", t.artistSeeds().every((n) => t.wave._debug.statsText().includes(n)), t.wave._debug.statsText().slice(0, 160));
        const before = new Set(t.artistSeeds());
        await t.start();
        const second = t.artistSeeds().slice(before.size);
        check("the next pick takes other similar artists", second.length === 3 && second.every((n) => !before.has(n)), second.join());
    },
    async modes() {
        const own = boot({ settings: { familiarity: "familiar" }, library: Array.from({ length: 30 }, (_, i) => `l${i}@One`) });
        await own.start();
        check("«Любимое» doesn't add strangers", own.artistSeeds().length === 0);
        const neu = boot({ settings: { familiarity: "strict" } });
        await neu.start();
        check("«Только новое» takes more of them", new Set(neu.artistSeeds()).size === 5, neu.artistSeeds().join());
        const none = boot({ store: { [TASTE]: JSON.stringify({ v: 1, savedAt: Date.now(), artists: Array.from({ length: 7 }, (_, i) => [`home~${i + 1}`, -50]), dislikes: [], moods: {} }) } });
        await none.start();
        check("artists you marked «Не то» are not used", none.artistSeeds().join() === "Home~8", none.artistSeeds().join());
    },
    async broken() {
        const err = boot({ related: () => { throw new Error("bad hash"); } });
        const q = await err.start();
        check("no answer about similar artists: the wave still plays", err.ws.active && q.length > 5 && err.artistSeeds().length === 0, String(q.length));
        const slow = boot({ related: () => new Promise(() => {}) });
        const t0 = Date.now();
        await slow.wave.start();
        check("a hanging request doesn't hold the start for long", slow.ws.active && Date.now() - t0 < 6000, `${Date.now() - t0} ms`);
    },
    async spread() {
        const store = {};
        const t = boot({ store });
        await t.start();
        const bad = t.cur(), badArtist = artistOf(short([bad])[0]);
        t.wave.feedback(false);
        await sleep(900);
        check("first «Не то»: the track is out, the artist only a bit lower", t.ws.blockedUris.has(bad) && t.ws.artistScores.get(badArtist.toLowerCase()) === -20, String(t.ws.artistScores.get(badArtist.toLowerCase())));
        check("first «Не то» doesn't touch similar artists", t.ws.nearScores.size === 0);
        t.wave.releaseSkipGuard();
        t.st.ctx[t.st.idx + 1] = T("again@" + badArtist); t.w.Spicetify.Player.next(); await sleep(20);
        t.wave.feedback(false);
        for (let i = 0; i < 40 && !t.near(badArtist + "~1"); i++) await sleep(25);
        check("second one on the same artist is serious", t.ws.artistScores.get(badArtist.toLowerCase()) === -50, String(t.ws.artistScores.get(badArtist.toLowerCase())));
        check("…and lowers similar artists a little", t.near(badArtist + "~1") === -8 && t.near(badArtist + "~8") === -8, String(t.near(badArtist + "~1")));
        check("a similar artist is not blocked", !t.ws.blockedUris.has(T("x@" + badArtist + "~1")) && t.wave._debug.nearTaste([badArtist + "~1"]) === -8);
        await sleep(900);
        t.wave.releaseSkipGuard();
        const good = t.cur(), goodArtist = artistOf(short([good])[0]);
        const was = t.near(goodArtist + "~2"); // это может оказаться тот же артист, что и раньше
        t.wave.feedback(true); t.wave.feedback(true); await sleep(60);
        check("«Больше такого» raises them, once per track", t.near(goodArtist + "~2") === was + 8, `${was} → ${t.near(goodArtist + "~2")}`);
        // своя оценка артиста важнее чужой тени
        t.ws.nearScores.set("mine", -20); t.ws.artistScores.set("mine", 10);
        check("your own opinion of an artist wins", t.wave._debug.nearTaste(["mine"]) === 0);
        t.ws.nearScores.set("x1", -20); t.ws.nearScores.set("x2", -20);
        check("the correction is capped", t.wave._debug.nearTaste(["x1", "x2"]) === -20);
        const f7 = t.ws.contextUris[t.st.idx + 1]; t.w.Spicetify.Player.next(); await sleep(20);
        const size = t.ws.nearScores.size;
        t.w.dispatchEvent(new t.w.CustomEvent("sf:quickadd", { detail: { status: "added", trackUri: f7, targetUri: "spotify:playlist:any" } })); await sleep(60);
        check("F7 stays weak: neighbours are not touched", t.ws.nearScores.size === size);
        t.wave._debug.saveTaste();
        const saved = JSON.parse(store[TASTE]);
        const later = boot({ store: { ...store, [TASTE]: JSON.stringify({ ...saved, savedAt: Date.now() - 30 * 86400000 }) } });
        check("remembered after a restart and fades with time", Math.abs(later.near("x1") + 20 * Math.pow(0.97, 30)) < 0.05, later.near("x1").toFixed(2));
    },
    async crowd() {
        // Накопленный вкус: 15 любимых артистов с плюсом. Раньше они занимали всю волну целиком
        const favs = Array.from({ length: 15 }, (_, i) => "fav" + i);
        const run = async (plus, familiarity) => {
            const t = boot({
                settings: { batchSize: "32", artistVariety: "2", familiarity }, library: favs.map((f, i) => `l${i}@${f}`),
                store: { [TASTE]: JSON.stringify({ v: 1, savedAt: Date.now(), artists: favs.map((f) => [f, plus]), dislikes: [], moods: {} }) },
            });
            let n = 0;
            t.w.Spicetify.Platform.PlaylistAPI.getContents = async (uri) => {
                const seed = decodeURIComponent(uri.replace("spotify:playlist:", "")), a = seed.split(":").pop();
                const own = (i) => (i % 2 ? favs[(i * 7 + n) % 15] : "new" + (n % 90));
                return { items: Array.from({ length: 50 }, (_, i) => song(`t${n++}@${seed.includes(":artist:") ? (i < 8 ? a : a + "-" + (i % 20)) : own(i)}`)) };
            };
            const q = await t.start();
            const fresh = (list) => list.filter((x) => !/@fav\d+$/.test(x)).length;
            return { q, all: fresh(q), first: fresh(q.slice(0, 6)), rel: q.filter((x) => x.includes("~")).length, text: t.wave._debug.statsText() };
        };
        for (const plus of [4, 10, 35, 100]) {
            const r = await run(plus, "balanced");
            check(`favourites at +${plus}: every third track is still a new artist`, r.q.length === 32 && r.all >= 10 && r.all <= 14 && r.first === 2, `${r.all} of ${r.q.length}, first six: ${r.first}, similar: ${r.rel}`);
            if (plus === 35) {
                check("similar artists really get into the wave", r.rel >= 5, String(r.rel));
                check("«Подбор» shows how many new artists there are", new RegExp(`новых артистов: ${r.all} из 32`).test(r.text), r.text.slice(0, 220));
            }
        }
        const more = await run(35, "discovery");
        check("«Незнакомое»: half of the wave", more.all >= 15 && more.first === 3, `${more.all}, first six: ${more.first}`);
        const fam = await run(35, "familiar");
        check("«Любимое»: no places for strangers", fam.first === 0, String(fam.first));
    },
    async dislikeRules() {
        const t = boot();
        const s = (n) => Math.round(t.ws.artistScores.get(n) || 0);
        const { dislikeArtists, artistTaste } = t.wave._debug;
        dislikeArtists(["Main", "Guest"]);
        check("a guest gets much less than the main artist", s("main") === -20 && s("guest") === -8, `${s("main")} ${s("guest")}`);
        dislikeArtists(["Main"]); dislikeArtists(["Main"]);
        check("three in a row is a full minus", s("main") === -100, String(s("main")));
        for (const n of ["a", "b", "c"]) t.ws.artistScores.set(n, 35);
        check("a plus has a ceiling, even for three favourites in one track", artistTaste(["a", "b", "c"], { source: "taste" }) === 30 && artistTaste(["a"], { source: "taste" }) === 30);
        check("a minus has none", artistTaste(["main"], { source: "taste" }) === -100);
    },
    async oldTaste() {
        // Память от 1.7.0: −60 за одно «Не то», −100 за два, минусы всем похожим
        const old = { v: 1, savedAt: Date.now(), artists: [["once", -60], ["twice", -99.7], ["skipped", -24], ["liked", 35]], near: [["n1", -8], ["n2", 8]], moods: {} };
        const store = { [TASTE]: JSON.stringify(old) };
        const t = boot({ store });
        const s = (x, n) => Math.round(x.ws.artistScores.get(n) || 0);
        check("old minuses are softened once", s(t, "once") === -20 && s(t, "twice") === -50 && s(t, "skipped") === -24 && s(t, "liked") === 35, JSON.stringify([...t.ws.artistScores]));
        check("old minuses of similar artists are dropped, pluses stay", !t.near("n1") && t.near("n2") === 8);
        t.wave._debug.saveTaste();
        const again = boot({ store: { ...store } });
        check("a restart doesn't soften them again", s(again, "once") === -20 && s(again, "twice") === -50 && again.ws.dislikes.get("twice") === 2, JSON.stringify([...again.ws.dislikes]));
    },
    async liked() {
        const t = boot();
        await t.start();
        const uri = t.cur(), name = artistOf(short([uri])[0]);
        await sleep(20); t.st.liked.add(uri); t.ws.dislikes.set(name.toLowerCase(), 2);
        t.w.Spicetify.Player.next(); await sleep(80);
        check("♥ raises similar artists too", t.near(name + "~3") === 8, String(t.near(name + "~3")));
        check("♥ forgives old «Не то» of the artist", !t.ws.dislikes.has(name.toLowerCase()));
    },
    async forget() {
        const t = boot();
        await t.start();
        t.wave.open();
        t.ws.nearScores.set("x", -8);
        const btn = Array.from(t.w.document.querySelectorAll("button")).find((b) => b.textContent === "Забыть всё");
        btn.click(); btn.click();
        check("«Забыть всё» clears it as well", t.ws.nearScores.size === 0);
    },
    async hereTrack() {
        const rave = { mood: "rave", tempo: "veryFast", sound: "bass", vibe: "dance", familiarity: "discovery" };
        const boosted = { [TASTE]: JSON.stringify({ v: 1, savedAt: Date.now(), artists: [], moods: { mix: { seeds: [T("old@Old")] } } }) };
        const t = boot({ settings: rave, store: { ...boosted, [SETTINGS]: JSON.stringify({ batchSize: "20", ...rave }) }, meta: { bpm: 80, energy: 0.2 } });
        t.setCur(T("song@Calm"), "spotify:playlist:mine");
        const was = t.filters();
        t.ws.lastTrackStartMs = Date.now() - 42000;
        const ok = await t.from(T("song@Calm"));
        const q = short(t.ws.queuedUris);
        check("from the playing track: it goes on from the same place", ok && t.st.plays.length >= 1 && t.st.plays[0].seekTo === 42000 && t.cur() === T("song@Calm"), JSON.stringify(t.st.plays[0]));
        check("its listening time isn't reset", Date.now() - t.ws.lastTrackStartMs >= 42000);
        check("the track is first and appears once", q[0] === "song@Calm" && q.filter((x) => x === "song@Calm").length === 1 && q.length > 8, q.slice(0, 4).join());
        check("only this track and its neighbours are the source", t.st.seeds[0] === T("song@Calm") && t.st.seeds.slice(1).every((s) => s.startsWith("spotify:artist:Calm~")) && t.st.seeds.length === 5, t.st.seeds.join());
        check("«Рейв» doesn't filter a wave from a calm track", t.filters() === "mix,any,any,any,any,any" && !t.ws.expStats.nearest, t.filters());
        check("other settings are kept", t.ws.settings.familiarity === "discovery");
        check("status and message name the track", t.ws.statusText.includes("name song@Calm") && t.st.notes.some((n) => n.includes("name song@Calm")), t.ws.statusText);
        const goodUri = t.ws.contextUris[1]; t.w.Spicetify.Player.next(); await sleep(20);
        t.wave.feedback(true); await sleep(80);
        t.wave._debug.saveTaste();
        const moods = JSON.parse(t.store[TASTE]).moods;
        check("its likes don't leak into the usual «Микс»", moods.here.seeds.includes(goodUri) && moods.mix.seeds.join() === T("old@Old"), JSON.stringify(moods.mix.seeds));
        await sleep(900);
        t.setCur(T("z@Z"), "spotify:playlist:mine"); await sleep(20);
        check("switched to your playlist: old settings are back", !t.ws.active && t.filters() === was && t.ws.settings.expRef === null, t.filters());
        check("…and saved", JSON.parse(t.store[SETTINGS]).mood === "rave");
    },
    async hereArtist() {
        const t = boot({ settings: { expRef: { uri: T("ref@Ref"), label: "Ref" } } });
        await t.start();
        const ok = await t.from(A("Band"));
        check("from an artist: his radio and similar artists", ok && t.st.seeds.slice(-5)[0] === A("Band") && t.ws.settings.expRef.label === "Band", t.st.seeds.slice(-5).join());
        await t.wave.start(); await t.settle();
        check("restart while it plays keeps the source", t.ws.settings.expRef?.here === true);
        t.wave.open();
        t.w.document.querySelector(".sf-mw-ref-x").click();
        check("× brings back the previous «Похоже на…»", t.ws.settings.expRef?.label === "Ref" && !t.ws.settings.expRef.here && t.ws.dirty === true);
        await t.from(T("one@One"));
        await t.from(T("two@Two"));
        check("one after another: the original settings are still remembered", t.ws.settings.expRef.before.expRef?.label === "Ref");
        t.ws.settings.mood = "chill";
        t.setCur(T("z@Z"), "spotify:album:mine"); await sleep(20);
        check("filters changed on the way are kept", t.ws.settings.mood === "chill" && t.ws.settings.expRef?.label === "Ref");
    },
    async hereFails() {
        const t = boot({ settings: { mood: "chill" }, emptyRadio: (s) => s.includes("Dead"), related: (n) => (n === "Dead" ? [] : [n + "~1"]) });
        await t.start();
        const ctx = t.ws.contextUris.join(), cur = t.cur(), plays = t.st.plays.length;
        const ok = await t.wave.startFrom(T("nothing@Dead"));
        check("nothing found: the old wave goes on untouched", ok === false && t.ws.active && t.cur() === cur && t.ws.contextUris.join() === ctx && t.st.plays.length === plays);
        check("nothing found: settings are back", t.ws.settings.mood === "chill" && t.ws.settings.expRef === null);
    },
    async hereRestart() {
        const store = {};
        const t = boot({ settings: { mood: "chill" }, store });
        await t.from(T("song@Calm"));
        t.w.Spicetify.Player.next(); await sleep(20);
        const playing = t.cur();
        const same = boot({ store: { ...store } });
        same.st.ctxUri = ""; same.w.Spicetify.Player.data = { item: song(playing.split(":").pop()), context: { uri: "" } };
        await sleep(1300);
        check("Spotify restarted on a track of this wave: it goes on", same.ws.active && same.ws.settings.expRef?.here === true);
        const other = boot({ store: { ...store } });
        other.w.Spicetify.Player.data = { item: song("z@Z"), context: { uri: "spotify:playlist:mine" } };
        await sleep(1300);
        check("restarted with other music: old settings are back", !other.ws.active && other.ws.settings.mood === "chill" && other.ws.settings.expRef === null);
    },
    async guard() {
        const t = boot({ settings: { batchSize: "40" } });
        await t.start();
        t.wave.open();
        const P = t.w.Spicetify.Player, api = t.w.Spicetify.Platform.PlayerAPI;
        const button = (cls) => t.w.document.querySelector(cls);
        const held = () => t.w.document.querySelectorAll(".sf-mw-held").length;
        const scores = () => JSON.stringify([...t.ws.artistScores]);
        P.next(); await sleep(20);
        const a = t.cur(); P.next(); await sleep(20);
        check("without «Не то» you can flip through freely", t.cur() !== a && t.wave.skipGuardLeft() === 0 && held() === 0);
        const bad = t.cur();
        button(".sf-mw-fb-btn.dislike").click();
        const kept = t.cur(), after = scores();
        check("«Не то» switches the track and holds the new one", kept !== bad && t.wave.skipGuardLeft() > 4000, String(t.wave.skipGuardLeft()));
        P.next(); await api.skipToNext(); button(".sf-mw-fb-btn.dislike").click(); t.wave.feedback(false);
        check("no way to skip it: hotkey, Spotify's own button, second «Не то»", t.cur() === kept && !t.st.native);
        check("the second «Не то» doesn't mark or block it", !t.ws.blockedUris.has(kept) && scores() === after);
        check("one message, not one per press", t.st.notes.filter((n) => n.includes("дай треку поиграть")).length === 1, t.st.notes.slice(-1)[0]);
        check("the buttons look unavailable", held() === 2);
        await sleep(700); // подборка перестроилась, трек тот же
        check("rebuilding the wave keeps the hold", t.cur() === kept && t.wave.skipGuardLeft() > 0);
        t.ws.skipGuard.until = Date.now() - 1; await sleep(10);
        await api.skipToNext(); await sleep(20);
        check("after 5 seconds skipping works again", t.cur() !== kept && t.wave.skipGuardLeft() === 0 && t.st.native === 1);
        await sleep(900);
        // «Назад», трек из очереди и чужая музыка не блокируются
        button(".sf-mw-fb-btn.dislike").click(); const k2 = t.cur();
        P.back(); await sleep(20);
        check("«назад» works and lifts the hold", t.cur() !== k2 && t.wave.skipGuardLeft() === 0);
        await sleep(900);
        t.wave.releaseSkipGuard(); button(".sf-mw-fb-btn.dislike").click();
        await api.skipToNext({ uri: T("picked@Q") }); await sleep(20);
        check("a track picked from the queue plays at once", t.cur() === T("picked@Q"));
        await sleep(900);
        button(".sf-mw-fb-btn.dislike").click();
        await sleep(1500); // очередь после «Не то» пересобралась, но 5 секунд ещё не прошли
        check("still held before switching away", t.wave.skipGuardLeft() > 0);
        t.setCur(T("z@Z"), "spotify:playlist:mine"); await sleep(20);
        const n = t.st.native; await api.skipToNext();
        check("your own playlist is never held", !t.ws.active && t.st.native === n + 1);
    },
    async guardAsync() {
        // Как в жизни: Spotify сообщает о смене трека с задержкой, второе нажатие приходит раньше неё
        const t = boot();
        await t.start();
        const P = t.w.Spicetify.Player;
        const bad = t.cur();
        let pending = 0;
        t.w.Spicetify.Platform.PlayerAPI.play = async () => {};
        t.st.lag = (f) => { pending++; setTimeout(f, 150); };
        t.wave.feedback(false); t.wave.feedback(false); P.next();
        await sleep(400);
        check("a double press marks one track and skips one track", t.st.ctx[t.st.idx - 1] === bad && [...t.ws.blockedUris.keys()].join() === bad && pending === 1, `${pending} ${[...t.ws.blockedUris.keys()].join()}`);
        check("the hold starts when the new track starts", t.wave.skipGuardLeft() > 3500 && t.ws.skipGuard.uri === t.cur(), String(t.wave.skipGuardLeft()));
    },
    async menu() {
        const t = boot();
        const item = t.st.menu.find((m) => m.name === "Моя волна отсюда");
        check("menu item shows for one track or one artist only", Boolean(item)
            && item.shouldAdd([T("a")]) && item.shouldAdd([A("a")]) && !item.shouldAdd([T("a"), T("b")]) && !item.shouldAdd(["spotify:playlist:a"]) && !item.shouldAdd(["spotify:local:a"]) && !item.shouldAdd([]));
        item.onClick([T("song@Calm")]);
        for (let i = 0; i < 80 && !t.ws.active; i++) await sleep(25);
        check("clicking it starts the wave", t.ws.active && t.ws.contextUris[0] === T("song@Calm"));
        check("a track that isn't playing starts from the beginning", t.st.plays[0].seekTo === undefined);
    },
};

Promise.all(Object.entries(cases).map(([name, fn]) => fn().catch((e) => { check(name, false, e.stack); })))
    .then(() => { console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED"); process.exit(fail ? 1 : 0); });

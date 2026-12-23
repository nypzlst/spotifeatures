// Пресеты «Супер-волны» отдельно от лайков: источники, знакомые артисты, сохранения, своя память.
// Запуск: node mywave_presets.test.js <waveBrain.js + myWave.js с «Супер-волной»> <listeningStats.js>
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");
const src = fs.readFileSync(process.argv[2], "utf8"), statsSrc = fs.readFileSync(process.argv[3], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 8000) => { for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(20)) if (await f()) return true; return false; };
const track = (id) => "spotify:track:" + id;

// Жанровые плейлисты: в каждом половина — артисты из твоих лайков («Known …»), половина чужие
function boot(store, settings, { genres = true, stats = false } = {}) {
    const w = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", pretendToBeVisual: true }).window;
    w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (/^create/.test(k) ? () => ({ addColorStop() {} }) : () => {}) });
    store["sf:myWaveSettings_v1"] = JSON.stringify({ batchSize: "20", ...settings });
    const artistOf = (id) => (/^(lib|known)/.test(id) ? "Known " + id.replace(/\D/g, "") : "Artist " + id);
    const song = (id) => ({ uri: track(id), name: "name " + id, artists: [{ name: artistOf(id), uri: "spotify:artist:" + artistOf(id).replace(/\W/g, "") }], duration: { milliseconds: 200000 }, isPlayable: true });
    const st = { radios: [], searches: [], lists: [], ctx: [], idx: 0, uri: "", ev: [] };
    const cur = () => { w.Spicetify.Player.data = { item: song(st.ctx[st.idx].split(":").pop()), context: { uri: st.uri } }; st.ev.forEach((f) => f()); };
    const range = (n, f) => Array.from({ length: n }, (_, i) => song(f(i)));
    w.fetch = async () => ({ ok: false });
    w.Spicetify = {
        getAudioData: async () => ({ track: { tempo: 80, loudness: -14, duration: 200 }, segments: Array.from({ length: 500 }, () => ({ loudness_max: -13 })) }),
        Player: { data: { item: null, context: { uri: "" } }, isPlaying: () => true, getProgress: () => 1000, getDuration: () => 200000, playUri: async () => {}, pause() {}, removeEventListener() {}, addEventListener: (e, f) => { if (e === "songchange") st.ev.push(f); }, next: () => { st.idx++; cur(); }, back: () => {} },
        Platform: {
            PlaylistAPI: { getContents: async (uri) => {
                const id = uri.split(":").pop();
                if (id.startsWith("radio-")) return { items: range(30, (i) => id.replace(/\W/g, "") + "x" + i) };
                st.lists.push(id);
                return { items: range(40, (i) => (i % 2 ? "known" + (i + 40 * (id.length % 5)) : id.replace(/\W/g, "") + i)) };
            } },
            PlayerAPI: { play: async (c, _o, o) => { st.ctx = c.pages[0].items.map((x) => x.uri); st.idx = o.skipTo.index; st.uri = c.uri; cur(); } },
            LibraryAPI: { getTracks: async ({ offset }) => ({ items: offset ? [] : range(250, (i) => "lib" + i), totalLength: 250 }), contains: async () => [false] },
            MetadataExtensionsAPI: { fetch: async (...a) => Object.fromEntries(a.map(([u]) => [u, { 222: { bpm: 80 }, 237: { lows: [60], mids: [50], highs: [40] }, 6: { descriptors: [{ text: "ambient", weight: 0.8 }, { text: "calm", weight: 0.6 }] } }])) },
        },
        GraphQL: { Definitions: {}, Request: async (def, v) => {
            if (def.name !== "searchPlaylists") return { data: { artistUnion: { profile: { name: "x" }, relatedContent: { relatedArtists: { items: [] } } } } };
            st.searches.push(v.searchTerm);
            return { data: { searchV2: { playlists: { items: genres ? Array.from({ length: 6 }, (_, i) => ({ data: { uri: `spotify:playlist:${v.searchTerm.replace(/\W/g, "")}${"abcdef"[i]}` } })) : [] } } } };
        } },
        CosmosAsync: { get: async (url) => { const seed = decodeURIComponent(url.match(/seed_to_playlist\/([^?]+)/)[1]); st.radios.push(seed); return { mediaItems: [{ uri: "spotify:playlist:radio-" + seed.split(":").pop() }] }; } },
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        Topbar: { Button: function () {} }, Menu: { Item: function () { this.register = () => {}; } }, ContextMenu: { Item: function () { this.register = () => {}; } }, showNotification() {},
    };
    w.requestAnimationFrame = (f) => setTimeout(f, 50); w.cancelAnimationFrame = clearTimeout;
    w.eval(fs.readFileSync(path.join(__dirname, "..", "extension", "sfCore.js"), "utf8"));
    if (stats) { w.indexedDB = new IDBFactory(); w.IDBKeyRange = IDBKeyRange; }
    w.eval(src);
    if (stats) w.eval(statsSrc);
    return { w, st, store, wave: w.__sfMyWave, ws: w.__sfMyWave.state, dbg: w.__sfMyWave._debug };
}
const isMine = (u) => /:(lib|known)/.test(u);
const add = (t, uri) => t.w.dispatchEvent(new t.w.CustomEvent("sf:quickadd", { detail: { status: "added", trackUri: uri, targetUri: "spotify:playlist:any" } }));
const start = async (t) => { await t.wave.start(); await until(() => !t.ws.refillInFlight); return t.ws.queuedUris.slice(); };

(async () => {
    const store = {};
    const t = boot(store, { mood: "chill" });
    const played = await start(t);
    // Радио от лайков нужно только ради знакомых артистов: остальное из него (radiolib…) в волну не попадает
    const fromLikes = (list) => list.filter((x) => String(x.uri || x).includes(":radiolib"));
    check("«Чилл» doesn't grow from your likes", played.length >= 15 && !fromLikes(played).length && t.st.radios.every(isMine) && t.st.radios.length <= 3, `радио: ${t.st.radios.length}, треков: ${played.length}`);
    check("…but from its own genre playlists", t.st.searches.length === 5 && t.st.lists.length === 10, `${t.st.searches.join(", ")}; плейлистов ${t.st.lists.length}`);
    const mine = played.filter(isMine).length;
    check("familiar artists: some, but at most 1 of 5", mine > 0 && mine <= played.length / 5, `${mine} из ${played.length}`);
    check("the panel says so", t.ws.expStats.preset && t.ws.expStats.guests === mine && /пресет отдельно от лайков/.test(t.dbg.statsText()), t.dbg.statsText().slice(0, 160));
    // Перестройка впереди продолжает счёт: только что звучали гости — следующих пока не будет
    const guests = played.filter(isMine), others = played.filter((u) => !isMine(u));
    const crowded = await t.dbg.build(t.ws.settings, 5, { recentUris: [...others.slice(0, 5), ...guests.slice(0, 3)] });
    check("a rebuild doesn't let extra ones in", crowded.length === 5 && !crowded.some((x) => x.guest));

    // Сохранил из пресета в плейлист
    const saved = played.find((u) => !isMine(u)), brain = t.dbg.brain();
    add(t, saved);
    check("a saved track is a strong plus for this preset", brain.remembered("chill", { own: true }).some((e) => e.uri === saved && e.strong && e.y > 0));
    check("…and not for another one", brain.remembered("rave", { own: true }).length === 0);
    t.dbg.trackLeft(played.filter((u) => !isMine(u))[1], 200000);
    const lists = new Set(t.st.lists);
    t.st.radios.length = t.st.lists.length = 0;
    const next = await t.dbg.build(t.ws.settings, 20, {});
    check("the next tracks come from what worked here", t.st.radios.includes(saved) && next.some((x) => x.uri.includes("radio" + saved.split(":").pop())) && !fromLikes(next).length, t.st.radios.join(", "));
    check("genre playlists are rotated", t.st.lists.length === 10 && t.st.lists.every((x) => !lists.has(x)));

    // Знакомый артист, проверенный в пресете, — уже не гость
    const guest = played.find(isMine);
    add(t, guest);
    const again = await t.dbg.build(t.ws.settings, 20, {});
    const name = "known " + guest.replace(/\D/g, "");
    check("an artist proven in the preset is no longer limited", again.filter((x) => x.artists[0].toLowerCase() === name).every((x) => !x.guest));

    // Память пресетов разная и переживает перезапуск
    await sleep(400);
    const rave = boot({ ...store }, { mood: "rave", tempo: "any" });
    await rave.dbg.build(rave.ws.settings, 20, {});
    check("«Рейв» doesn't take what worked in «Чилл»", !rave.st.radios.includes(saved), rave.st.radios.slice(0, 3).join(", "));
    const chill = boot({ ...store }, { mood: "chill" });
    await chill.dbg.build(chill.ws.settings, 20, {});
    check("«Чилл» remembers after a restart", chill.st.radios.includes(saved));

    // Что не меняется
    const mix = boot({}, { mood: "mix" });
    await mix.dbg.build(mix.ws.settings, 20, {});
    check("«Микс» still starts from your likes", mix.st.radios.some(isMine) && !mix.ws.expStats.preset);
    const own = boot({}, { mood: "chill", source: "liked" });
    await own.dbg.build(own.ws.settings, 20, {});
    check("a taste base picked by hand wins", own.st.radios.some(isMine) && !own.ws.expStats.preset);
    const loved = boot({}, { mood: "chill", familiarity: "familiar" });
    await loved.dbg.build(loved.ws.settings, 20, {});
    check("«Любимое» in a preset still means your tracks", loved.st.radios.some(isMine) && !loved.ws.expStats.preset);
    const usual = boot({}, { mood: "chill", engine: "classic" });
    await usual.dbg.build(usual.ws.settings, 20, {});
    check("the usual wave is untouched", usual.st.radios.some(isMine) && !usual.ws.expStats.preset);
    const empty = boot({}, { mood: "chill" }, { genres: false });
    const rescue = await empty.dbg.build(empty.ws.settings, 20, {});
    check("no playlists found: the wave still plays, from your library", rescue.length > 0 && empty.st.radios.some(isMine) && /искал и от твоих треков/.test(empty.dbg.statsText()));

    // Подпись базы вкуса
    t.wave.open();
    const pill = () => Array.from(t.w.document.querySelectorAll(".sf-mw-pill")).find((b) => b.dataset.val === "taste");
    check("the taste base is called what it is", pill()?.textContent === "По настроению", pill()?.textContent);

    // «Моя статистика» знает, из какого пресета трек
    const s = boot({}, { mood: "chill" }, { stats: true });
    await start(s);
    const S = s.w.__sfStats, uri = s.w.Spicetify.Player.data.item.uri;
    await until(() => S._debug.current()?.uri === uri);
    S._debug.current().listenedMs = 190000;
    s.w.Spicetify.Player.next();
    await until(async () => (await S.exportAll()).length > 0);
    const [rec] = await S.exportAll();
    check("stats: a wave track carries its preset and engine", rec?.preset === "chill" && rec.engine === "super", JSON.stringify([rec?.preset, rec?.engine]));
    check("stats: listening is known per preset", (await S.taste()).tracks.get(uri)?.moods?.chill?.[0] === 1);

    console.log(fail ? `\n${fail} FAILED` : "\nall passed");
    process.exit(fail ? 1 : 0);
})();

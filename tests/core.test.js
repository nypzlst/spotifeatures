// Harness: sfCore.js (search hashes, metadata batching, analysis cache, health checks) + settingsCenter backup.
// Usage: node core.test.js <extension dir>
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
require("fake-indexeddb/auto");
const dir = process.argv[2];
const core = fs.readFileSync(path.join(dir, "sfCore.js"), "utf8");
const center = fs.readFileSync(path.join(dir, "settingsCenter.js"), "utf8");

let failures = 0;
const check = (name, cond, extra = "") => {
    console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
    if (!cond) failures++;
};
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function makeWorld(opts = {}) {
    const dom = new JSDOM(
        `<!doctype html><body><div class="Root__top-container"><nav class="Root__nav-bar"></nav><main class="Root__main-view"></main><footer class="Root__now-playing-bar"></footer><input data-top-bar-search="true"></div></body>`,
        { runScripts: "outside-only", pretendToBeVisual: true }
    );
    const w = dom.window;
    const store = new Map(Object.entries(opts.storage || {}));
    const notes = [];
    const gqlCalls = [];
    const metaCalls = [];
    let analysisCalls = 0;
    w.indexedDB = indexedDB;
    w.fetch = async (url) => {
        if (url === "/xpui-routes-search.js") {
            if (opts.noBundle) return { ok: false };
            return { ok: true, text: async () => `x("searchPlaylists","query","${"a".repeat(64)}");y("searchTracks","query","${"b".repeat(64)}")` };
        }
        return { ok: false };
    };
    w.Spicetify = {
        LocalStorage: { get: (k) => (store.has(k) ? store.get(k) : null), set: (k, v) => store.set(k, String(v)) },
        showNotification: (msg, isErr) => notes.push({ msg, isErr }),
        Player: {
            data: { item: { uri: "spotify:track:abc", artists: [{ uri: "spotify:artist:me", name: "Me" }] } },
            next() {}, back() {}, togglePlay() {}, seek() {}, getProgress() { return 0; }, setVolume() {}, getVolume() { return 1; },
        },
        GraphQL: {
            Definitions: {},
            Request: async (def, vars) => {
                gqlCalls.push({ def, vars });
                if (opts.searchBroken) throw new Error("bad hash");
                if (def.name === "queryArtistRelated") {
                    if (opts.relatedBroken) return { errors: [{ message: "PersistedQueryNotFound" }] };
                    return { data: { artistUnion: { profile: { name: "Me" }, relatedContent: { relatedArtists: { items: [{ uri: "spotify:artist:n1", profile: { name: "N1" } }, { uri: "", profile: { name: "bad" } }, null] } } } } };
                }
                return { data: { searchV2: { playlists: { items: [{ data: { uri: "spotify:playlist:1", name: "Lofi" } }, { data: { uri: "spotify:album:x" } }, { item: { data: { uri: "spotify:playlist:2" } } }] } } } };
            },
        },
        getAudioData: async (uri) => {
            analysisCalls++;
            if (uri.endsWith("bad")) throw new Error("404");
            return { track: { tempo: 120, loudness: -6 }, beats: [{ start: 0 }], segments: [] };
        },
        Platform: {
            version: opts.version || "1.3.14.3042",
            PlayerAPI: { play() {}, addToQueue() {} },
            PlaylistAPI: { getContents() {}, add() {}, remove() {} },
            LibraryAPI: { getTracks() {} },
            RootlistAPI: {},
            NativeAPI: { setWindowButtonsVisibility() {} },
            FocusMainWindowAPI: { _windowStateClient: { setWindowState() {}, closeWindow() {} } },
            MetadataExtensionsAPI: {
                fetch: async (...reqs) => {
                    metaCalls.push(reqs);
                    if (opts.metaRejectFull && reqs[0].length > 3) throw new Error("unsupported ext");
                    const out = {};
                    for (const r of reqs) out[r[0]] = { 222: { bpm: 128 }, 237: { lows: [1], mids: [1], highs: [1] }, ...opts.metaExtra };
                    return out;
                },
            },
        },
        Topbar: { Button: function () {} },
        Menu: { Item: function () { this.register = () => {}; } },
        ContextMenu: { Item: function () {} },
        PopupModal: { display: (o) => { w.__modal = o; }, hide() {} },
        Playbar: { Button: function () {} },
    };
    w.eval(core);
    return { w, store, notes, gqlCalls, metaCalls, get analysisCalls() { return analysisCalls; } };
}

(async () => {
    // --- поиск
    {
        const t = makeWorld();
        const C = t.w.SFCore;
        check("SFCore exposed", !!C && C.version === 1);
        const h = await C.gql.hashes();
        check("live hash picked from bundle", h.searchPlaylists === "a".repeat(64) && h.searchTracks === "b".repeat(64));
        check("fallback hash kept for missing op", h.searchArtists === C.gql.FALLBACK_HASHES.searchArtists);
        const pls = await C.gql.searchPlaylists("lofi", 5, 10);
        check("searchPlaylists keeps only playlists (both wrappers)", pls.map((d) => d.uri).join() === "spotify:playlist:1,spotify:playlist:2");
        const v = t.gqlCalls[0].vars;
        check("search vars carry term/limit/offset + defaults", v.searchTerm === "lofi" && v.limit === 5 && v.offset === 10 && v.includeAudiobooks === false);
        check("search uses live hash", t.gqlCalls[0].def.sha256Hash === "a".repeat(64));
        t.w.Spicetify.GraphQL.Definitions.searchTracks = { name: "native" };
        check("native definition preferred", (await C.gql.def("searchTracks")).name === "native");
    }
    // --- «есть ли трек в плейлисте»
    {
        const P = "spotify:playlist:p";
        const uri = (i) => "spotify:track:t" + i;
        const run = async (over = {}, size = 3000) => {
            const t = makeWorld();
            const rows = Array.from({ length: size }, (_, i) => ({ uri: uri(i) }));
            const calls = { full: 0, small: 0, item: 0 };
            t.w.Spicetify.Platform.PlaylistAPI = {
                getContents: async (_, o) => { if (o?.limit) calls.small++; else calls.full++; return { items: rows.slice(0, o?.limit || size) }; },
                getItem: async (_, u) => { calls.item++; return rows.find((r) => r.uri === u) || null; },
                ...over,
            };
            return { has: (u) => t.w.SFCore.playlist.has(P, u), warm: () => t.w.SFCore.playlist.warm(P), calls, rows };
        };
        const a = await run();
        check("playlist.has: finds a track in the middle, misses a foreign one", (await a.has(uri(2500))) === true && (await a.has(uri(9999))) === false);
        check("…and never loads the whole playlist", a.calls.full === 0 && a.calls.small === 1, JSON.stringify(a.calls));
        a.rows.push({ uri: uri(9999) });
        check("…a track added a moment ago is seen", (await a.has(uri(9999))) === true);
        const w = await run();
        await w.warm();
        const before = w.calls.item;
        await w.has(uri(1));
        check("warmed up: one lookup per question", w.calls.item === before + 1 && w.calls.small === 1, JSON.stringify(w.calls));
        const old = await run({ getItem: undefined });
        check("no getItem in Spotify: reads the playlist", (await old.has(uri(7))) === true && (await old.has(uri(9999))) === false && old.calls.full === 2);
        const liar = await run({ getItem: async () => null });
        check("getItem finds nothing at all: isn't trusted", (await liar.has(uri(7))) === true && liar.calls.full === 1);
        let n = 0;
        const broken = await run({ getItem: async (_, u) => { if (++n > 1) throw new Error("boom"); return { uri: u }; } });
        check("getItem breaks later: reads the playlist", (await broken.has(uri(7))) === true && broken.calls.full === 1);
        const empty = await run({}, 0);
        check("empty playlist", (await empty.has(uri(1))) === false);
    }
    // --- метаданные
    {
        const t = makeWorld({ metaRejectFull: true });
        const C = t.w.SFCore;
        const uris = Array.from({ length: 160 }, (_, i) => "spotify:track:t" + i);
        const progress = [];
        const res = await C.meta.fetch(uris.concat(uris.slice(0, 5)), [222, 237, 95, 218], (d, n) => progress.push(d + "/" + n));
        check("meta: all unique uris resolved via fallback", Object.keys(res).length === 160 && res["spotify:track:t0"][222].bpm === 128);
        check("meta: 3 batches × (full + fallback) = 6 calls", t.metaCalls.length === 6, String(t.metaCalls.length));
        check("meta: progress reported per batch", progress.join() === "75/160,150/160,160/160", progress.join());
        const wm = C.meta.waveformMetrics({ lows: [100, 100], mids: [50], highs: [50] });
        check("waveformMetrics 0..255 scale", wm && Math.abs(wm.energy - 200 / 765) < 1e-9 && Math.abs(wm.bassRatio - 0.5) < 1e-9);
        check("waveformMetrics empty -> null", C.meta.waveformMetrics({ lows: [] }) === null && C.meta.waveformMetrics(null) === null);
        // Настоящие ответы Spotify 1.3.14: Future — Mask Off и лоу-фай трек
        const rawTags = (b64) => ({ typeUrl: "type.googleapis.com/spotify.descriptorextension.ExtensionDescriptorData", value: Uint8Array.from(Buffer.from(b64, "base64")) });
        const maskOff = C.meta.descriptors(rawTags("Cj0KA3JhcBUp7W0/GgEBIiZzcG90aWZ5OmNvbmNlcHQ6NGJyYjZubnNIS0hFanlUSmhHWDRmSSoG0KDRjdC/CkAKBHRyYXAVWMpiPxoBASImc3BvdGlmeTpjb25jZXB0OjFGOFQ4WExiSDkzUXNXMkNjc0NlTTkqCNCi0YDRjdC/CkkKB2hpcCBob3AVqDVdPxoCAQciJnNwb3RpZnk6Y29uY2VwdDowOFE5aGh0UmFmVXhzWFd5SDJCbzlWKg3QpdC40L8t0YXQvtC/CkgKB3BvcCByYXAV0gBOPxoBASImc3BvdGlmeTpjb25jZXB0OjFOZ0lzazlROUVmVXR5WUc2aE5QdGcqDdCf0L7Qvy3RgNGN0L8KXgoQc291dGhlcm4gaGlwIGhvcBUE5zw/GgMBCQoiJnNwb3RpZnk6Y29uY2VwdDozdzc4UEhlb0YwUmhmc0V0SVhjckdLKhjQrtC20L3Ri9C5INGF0LjQvy3RhdC+0L8KRQoHcHVtcCB1cBXgnDE/GgECIiZzcG90aWZ5OmNvbmNlcHQ6NnRBRzVmUHJOcFIxQkxCdXpyWUVseSoK0JTRgNCw0LnQsgpJCgZnYW1pbmcV78kjPxoCAw0iJnNwb3RpZnk6Y29uY2VwdDo2Y3lXd2pnWmNWSmJ2aXRNbU1lVGpsKg7Qk9C10LnQvNC40L3QswpDCgVjcnVuaxXnHRc/GgEBIiZzcG90aWZ5OmNvbmNlcHQ6NDB1RkVneE9nTllzc01GenNUNDVydSoK0JrRgNCw0L3QugpQCgptb3RpdmF0aW9uFYC3ED8aAQIiJnNwb3RpZnk6Y29uY2VwdDo0a2lWT3lCN1RoQUg2U0Y2NU1XamVOKhLQnNC+0YLQuNCy0LDRhtC40Y8KQwoFYmVhdHMVjEoKPxoBECImc3BvdGlmeTpjb25jZXB0OjU3U2JEQUFwWmJlYW1UNmpSdGs0OGIqCtCg0LjRgtC80YsKVAoEZmFzdBU4ZwQ/GgICECImc3BvdGlmeTpjb25jZXB0OjU3bGpTa2N0ZnRTbTJVb2R6dGtZb24qG9CR0YvRgdGC0YDQsNGPINC80YPQt9GL0LrQsApWCgxnYW5nc3RlciByYXAVNxoAPxoCAQkiJnNwb3RpZnk6Y29uY2VwdDo3bUFBVHQ0OVNrczFTQlowUVJ1YzNGKhXQk9Cw0L3Qs9GB0YLQsC3RgNGN0L8="));
        const lofi = C.meta.descriptors(rawTags("CkMKBWJlYXRzFXzyQD8aARAiJnNwb3RpZnk6Y29uY2VwdDo1N1NiREFBcFpiZWFtVDZqUnRrNDhiKgrQoNC40YLQvNGLCkgKCHJlbGF4aW5nFTnWFT8aAQIiJnNwb3RpZnk6Y29uY2VwdDo0cHloVkFkRVdSdXU3dXh3MjJJU095KgzQoNC10LvQsNC60YEKWQoFY2hpbGwVguIHPxoDAgMQIiZzcG90aWZ5OmNvbmNlcHQ6MFpUeDlLR05TUVQ5dTlPQ05OODZOYioe0KDQsNGB0YHQu9Cw0LHQu9C10L3QvdC+0YHRgtGMClIKC2NoaWxsIGJlYXRzFXNoAT8aAQEiJnNwb3RpZnk6Y29uY2VwdDo3Z2RIeVgwdlprMnJTNlJRcWlWcVJwKhPQp9C40LvQuy3RgNC40YLQvNGL"));
        check("descriptors: real Spotify bytes", maskOff.length === 12 && maskOff[0].text === "rap" && Math.abs(maskOff[0].weight - 0.93) < 0.01 && maskOff[4].text === "southern hip hop", JSON.stringify(maskOff.slice(0, 3)));
        check("descriptors: lo-fi track", lofi.map((d) => d.text).join() === "beats,relaxing,chill,chill beats", JSON.stringify(lofi));
        check("descriptors: ready list, junk and nothing", C.meta.descriptors({ descriptors: [{ text: "Phonk", weight: 0.9 }] })[0].text === "phonk"
            && [null, undefined, {}, { value: null }, { value: Uint8Array.from([10, 200, 1, 2]) }, { value: Uint8Array.from([255, 255]) }, "x"].every((x) => C.meta.descriptors(x).length === 0));
        // Кривая вокала: заголовок настоящий (22050 Гц, шаг 315), дальше — точки: 13–14 — тихо, от 64 — голос
        const rawVoice = (points) => { const len = [(points.length & 127) | 128, points.length >> 7]; return { typeUrl: "type.googleapis.com/spotify.playlistmixing.extensions.mixvocalactivity.VocalActivity", value: Uint8Array.from([0x0d, 0x00, 0x44, 0xac, 0x46, 0x10, 0x01, 0x20, 0xbb, 0x02, 0x2a, ...len, ...points]) }; };
        const curve = (voiced) => Array.from({ length: 1000 }, (_, i) => (i < voiced * 1000 ? 100 : 14));
        check("vocalShare: song, instrumental", C.meta.vocalShare(rawVoice(curve(0.55))) === 0.55 && C.meta.vocalShare(rawVoice(curve(0))) === 0, String(C.meta.vocalShare(rawVoice(curve(0.55)))));
        check("vocalShare: junk and nothing -> null", [null, undefined, {}, { hasVocals: true }, { value: Uint8Array.from([255, 255]) }, { value: Uint8Array.from([0x2a, 200, 1, 5]) }].every((x) => C.meta.vocalShare(x) === null));
        const metaCheck = async (kinds) => {
            const h = makeWorld({ metaExtra: kinds });
            await h.w.SFCore.health.run();
            return h.w.SFCore.health.list().find((x) => x.id === "meta");
        };
        const good = await metaCheck({ 6: rawTags("CkMKBWJlYXRzFXzyQD8aARAiJnNwb3RpZnk6Y29uY2VwdDo1N1NiREFBcFpiZWFtVDZqUnRrNDhiKgrQoNC40YLQvNGL"), 218: rawVoice(curve(0.5)) });
        const odd = await metaCheck({ 6: { typeUrl: "x", value: Uint8Array.from([255, 255]) }, 218: { typeUrl: "x", value: Uint8Array.from([255, 255]) } });
        check("health: genres and vocals are read", good.status === "ok", JSON.stringify(good));
        check("health: unknown format is reported", odd.status === "warn" && /жанры и настроение, вокал/.test(odd.detail), JSON.stringify(odd));
        check("collectStrings filters uris/urls", C.utils.collectStrings({ a: ["Phonk", "spotify:x", "http://y", "x"], b: { c: "Drift" } }).join() === "phonk,drift");
    }
    // --- аудио-анализ
    {
        const t = makeWorld();
        const C = t.w.SFCore;
        const [a1, a2] = await Promise.all([C.audio.analysis("spotify:track:ok"), C.audio.analysis("spotify:track:ok")]);
        check("analysis: deduped in-flight", t.analysisCalls === 1 && a1 === a2 && a1.track.tempo === 120);
        check("analysis: error -> null", (await C.audio.analysis("spotify:track:bad")) === null);
        check("analysis: non-track -> null w/o call", (await C.audio.analysis("spotify:episode:x")) === null && t.analysisCalls === 2);
        for (let i = 0; i < 60; i++) await C.audio.analysis("spotify:track:n" + i);
        await C.audio.analysis("spotify:track:ok");
        check("analysis: cache bounded (old entry evicted and refetched)", t.analysisCalls === 63, String(t.analysisCalls));
    }
    // --- самопроверка
    {
        const t = makeWorld();
        const C = t.w.SFCore;
        const res = await C.health.run();
        const by = Object.fromEntries(res.map((r) => [r.id, r.status]));
        check("health: all checks ran", ["search", "meta", "analysis", "player", "library", "window", "layout", "ui"].every((k) => k in by), JSON.stringify(by));
        check("health: search warns on fallback hashes", by.search === "warn", JSON.stringify(res.find((r) => r.id === "search")));
        const others = Object.entries(by).filter(([k]) => k !== "search");
        check("health: rest ok", others.every(([, s]) => s === "ok"), JSON.stringify(by));
        const calls = () => t.gqlCalls.filter((c) => c.def.name === "queryArtistRelated").length;
        const before = calls();
        const rel = await C.gql.relatedArtists("spotify:artist:me");
        await C.gql.relatedArtists("spotify:artist:me");
        check("related artists: parsed, junk rows dropped", rel.name === "Me" && rel.artists.length === 1 && rel.artists[0].uri === "spotify:artist:n1", JSON.stringify(rel));
        check("related artists: cached, fallback hash when the bundle is missing", calls() === before + 1 && /^3d031d6c/.test(t.gqlCalls.at(-1).def.sha256Hash));
        const b = makeWorld({ relatedBroken: true });
        const none = await b.w.SFCore.gql.relatedArtists("spotify:artist:me");
        await b.w.SFCore.gql.relatedArtists("spotify:artist:me");
        check("related artists: refused request gives an empty list and is not repeated at once", none.artists.length === 0 && b.gqlCalls.length === 1);
        await b.w.SFCore.health.run();
        const relHealth = b.w.SFCore.health.list().find((r) => r.id === "related");
        check("health: refused related artists -> warning, not a failure", relHealth.status === "warn", JSON.stringify(relHealth));
    }
    {
        const t = makeWorld({ searchBroken: true });
        const C = t.w.SFCore;
        delete t.w.Spicetify.Platform.PlayerAPI.addToQueue;
        t.w.document.querySelector(".Root__nav-bar").remove();
        t.w.document.querySelector(".Root__now-playing-bar").remove();
        t.w.document.querySelector("input").remove();
        await C.health.run();
        const by = Object.fromEntries(C.health.list().map((r) => [r.id, r]));
        check("health: broken search -> fail", by.search.status === "fail");
        check("health: missing addToQueue -> fail names it", by.player.status === "fail" && by.player.detail.includes("addToQueue"));
        check("health: 3 layout parts missing -> fail", by.layout.status === "fail" && by.layout.detail.includes("строка поиска"));
        // уведомление один раз на версию
        const notifyFlow = async () => { t.w.SFCore.health.report("x", "X", "ok", ""); };
        t.w.SFCore.health.report("lyricsLayout", "Оформление текста песен", "warn", "сломалось", "Cinema");
        check("report: notification shown with control-center hint", t.notes.length === 1 && t.notes[0].msg.includes("Центре управления") && t.notes[0].isErr === true, JSON.stringify(t.notes));
        t.w.SFCore.health.report("lyricsLayout", "Оформление текста песен", "warn", "сломалось", "Cinema");
        check("report: same state -> no repeat", t.notes.length === 1);
        await notifyFlow();
        const saved = JSON.parse(t.store.get("sf:healthLast_v1"));
        check("health state persisted with version", saved.version === "1.3.14.3042" && saved.sig.includes("search:fail"));
    }
    {
        // запуск после обновления: в прошлый раз 1.3.13 и всё ок
        const t = makeWorld({ searchBroken: true, storage: { "sf:healthLast_v1": JSON.stringify({ version: "1.3.13.1", sig: "" }) } });
        t.w.SFCore.health.report("search", "Поиск Spotify", "fail", "нет", "поиск");
        check("notification mentions Spotify update", t.notes.length === 1 && t.notes[0].msg.includes("после обновления Spotify до 1.3.14.3042"), t.notes[0]?.msg);
        const t2 = makeWorld({ storage: { "sf:healthLast_v1": JSON.stringify({ version: "1.3.14.3042", sig: "search:fail" }) } });
        t2.w.SFCore.health.report("search", "Поиск Spotify", "fail", "нет", "поиск");
        check("same problem, same version -> silent", t2.notes.length === 0);
    }
    // --- бэкап (settingsCenter)
    {
        const t = makeWorld({ storage: { "sf:myWaveTaste_v1": '{"v":1}', "sf:myWavePresets_v1": "[1]", "sqa:targetPlaylistUri": "spotify:playlist:z", "unrelated": "x" } });
        const w = t.w;
        // обои в IndexedDB
        await new Promise((res, rej) => {
            const req = indexedDB.open("spotifeatures_theme_studio_db", 1);
            req.onupgradeneeded = () => req.result.createObjectStore("wallpapers", { keyPath: "id" });
            req.onsuccess = () => {
                const tx = req.result.transaction("wallpapers", "readwrite");
                tx.objectStore("wallpapers").put({ id: "wp_1", name: "cat", blob: new Blob([new Uint8Array([1, 2, 3, 250])], { type: "image/png" }), createdAt: 5 });
                tx.oncomplete = () => { req.result.close(); res(); };
                tx.onerror = () => rej(tx.error);
            };
        });
        w.Blob = Blob;
        let downloaded = null;
        w.URL.createObjectURL = (b) => { downloaded = b; return "blob:x"; };
        w.URL.revokeObjectURL = () => {};
        w.HTMLAnchorElement.prototype.click = function () {};
        w.FileReader = class {
            readAsDataURL(b) {
                b.arrayBuffer().then((ab) => { this.result = `data:${b.type};base64,` + Buffer.from(ab).toString("base64"); this.onload(); });
            }
        };
        w.eval(center);
        const sc = w.__sfSettingsCenter;
        check("settings center exposes backup api", sc && typeof sc.exportBackup === "function" && typeof sc.applyBackup === "function");
        const r = await sc.exportBackup(true);
        const json = JSON.parse(await downloaded.text());
        check("export: schema v2 + taste/presets keys", json.schema === "spotifeatures-backup-v2" && json.data["sf:myWaveTaste_v1"] === '{"v":1}' && json.data["sf:myWavePresets_v1"] === "[1]" && !("unrelated" in json.data));
        check("export: wallpaper blob as data url", json.wallpapers.length === 1 && json.wallpapers[0].blob.__sfBlob === "data:image/png;base64,AQID+g==" && r.wallpapers === 1);
        const r2 = await sc.exportBackup(false);
        const json2 = JSON.parse(await downloaded.text());
        check("export without wallpapers", !("wallpapers" in json2) && r2.wallpapers === 0);

        // импорт в «чистый» Spotify
        const t2 = makeWorld(); t2.w.Blob = Blob;
        t2.w.eval(center);
        await new Promise((res) => { const q = indexedDB.deleteDatabase("spotifeatures_theme_studio_db"); q.onsuccess = q.onerror = res; });
        json.wallpapers.push({ id: "../bad id", blob: { __sfBlob: "data:x;base64,AA==" } });
        const ir = await t2.w.__sfSettingsCenter.applyBackup(json);
        check("import: keys restored", t2.store.get("sf:myWaveTaste_v1") === '{"v":1}' && t2.store.get("sqa:targetPlaylistUri") === "spotify:playlist:z" && ir.keys === 3, JSON.stringify(ir));
        check("import: bad wallpaper id skipped", ir.wallpapers === 1);
        const back = await new Promise((res) => {
            const req = indexedDB.open("spotifeatures_theme_studio_db", 1);
            req.onsuccess = () => {
                const g = req.result.transaction("wallpapers").objectStore("wallpapers").get("wp_1");
                g.onsuccess = () => { req.result.close(); res(g.result); };
            };
        });
        const bytes = back && back.blob ? new Uint8Array(await back.blob.arrayBuffer()) : null;
        check("import: wallpaper blob restored byte-exact", bytes && bytes.join() === "1,2,3,250" && back.blob.type === "image/png" && back.name === "cat");
        let threw = false;
        try { await t2.w.__sfSettingsCenter.applyBackup({ schema: "other", data: {} }); } catch (_) { threw = true; }
        check("import: foreign schema rejected", threw);
        const old = await t2.w.__sfSettingsCenter.applyBackup({ schema: "spotifeatures-backup-v1", data: { "sf:lyricsVisualMode": "cinema" } });
        check("import: v1 files still accepted", old.keys === 1 && old.wallpapers === 0);
        // модалка: карточка совместимости
        await t2.w.SFCore.health.run();
        t2.w.__sfSettingsCenter.open();
        const txt = t2.w.__modal.content.textContent;
        check("modal: compatibility card rendered", txt.includes("Совместимость со Spotify") && txt.includes("Поиск Spotify") && txt.includes("Spotify 1.3.14.3042"));
        check("modal: wallpaper checkbox present", txt.includes("галерею обоев"));

        // «Собрать отчёт»: версии, самопроверка, настройки, журнал ошибок
        check("modal: report button present", txt.includes("Собрать отчёт"));
        t2.w.console.error("boom from test", new t2.w.Error("bad thing"));
        t2.w.console.warn("careful " + "x".repeat(1000));
        t2.w.__sfQuickAdd = { bridge: () => ({ websocket: true, http: false, active: true }) };
        t2.w.Spicetify.LocalStorage.set("sf:ytmInbox_v1", JSON.stringify({ playlistId: "PLsecret123456", autoSync: true }));
        t2.w.Spicetify.LocalStorage.set("sf:ytmInboxPool_v1", JSON.stringify({ items: [{ videoId: "vid1", title: "private song" }] }));
        t2.w.Spicetify.LocalStorage.set("sf:ytmInboxApiKey_v1", "AIzaSECRET");
        t2.w.__sfMyWave = { batchLog: () => ["23.12 23:33:09 перестройка · взято ССС"] };
        const rep = await t2.w.__sfSettingsCenter.buildReport();
        delete t2.w.__sfMyWave;
        check("report: how the wave picked its batches", /── Подборки[^\n]*\n[^\n]*С — из лайков[^\n]*\n23\.12 23:33:09 перестройка · взято ССС\n/.test(rep));
        check("report: no YouTube key, playlist link or tracks", !/AIzaSECRET|PLsecret|private song/.test(rep) && /sf:ytmInbox_v1 = .*autoSync/.test(rep), rep.split("\n").filter((l) => /ytm/i.test(l)).join(" | "));
        check("report: versions", rep.includes("SpotiFeatures: " + t2.w.SFCore.release) && rep.includes("Spotify: 1.3.14.3042"), rep.split("\n").slice(0, 4).join(" | "));
        check("report: health results", rep.includes("── Самопроверка ──") && rep.includes("Поиск Spotify"));
        check("report: settings included", rep.includes("sqa:targetPlaylistUri = spotify:playlist:z"));
        check("report: tray bridge state", rep.includes("Трей-агент: подключён (WebSocket)"));
        check("report: console errors captured", /E boom from test Error: bad thing/.test(rep), rep.split("── Последние")[1]);
        check("report: long messages truncated", rep.split("\n").every((l) => l.length < 1200));
        const lg = t2.w.SFCore.log.recent();
        for (let i = 0; i < 200; i++) t2.w.console.warn("spam " + i);
        check("log: ring buffer bounded", t2.w.SFCore.log.recent().length <= 80 && lg.length >= 2);
    }
    console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
    process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

// Harness: listeningStats.js — tracking, persistence, computeStats, backup import, UI render.
// Usage: node stats.test.js <path-to-listeningStats.js>
const fs = require("fs");
const { JSDOM } = require("jsdom");
const { indexedDB: fakeIDB, IDBKeyRange } = require("fake-indexeddb");
const src = fs.readFileSync(process.argv[2], "utf8");

let failures = 0;
const check = (name, cond, extra = "") => {
    console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
    if (!cond) failures++;
};
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function makeWorld(opts = {}) {
    const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window;
    const store = new Map(Object.entries(opts.storage || {}));
    const listeners = {};
    const created = [];
    const added = [];
    const played = [];
    const pushed = [];
    w.indexedDB = opts.idb || fakeIDB;
    w.IDBKeyRange = IDBKeyRange;
    const track = (id, dur = 200000) => ({
        uri: "spotify:track:" + id,
        name: "Song " + id,
        duration: { milliseconds: dur },
        artists: [{ name: "Artist " + id[0], uri: "spotify:artist:" + id[0] }],
        album: { name: "Album " + id[0], uri: "spotify:album:" + id[0], images: [{ url: "https://i.scdn.co/image/" + id, width: 300 }] },
    });
    let playing = true;
    w.Spicetify = {
        LocalStorage: { get: (k) => (store.has(k) ? store.get(k) : null), set: (k, v) => store.set(k, String(v)) },
        showNotification() {},
        Player: {
            data: { item: track(opts.first || "a1"), context: { uri: "spotify:playlist:ctx" } },
            isPlaying: () => playing,
            addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
            playUri: async (u) => { played.push(u); },
        },
        Platform: {
            History: { push: (p) => pushed.push(p) },
            RootlistAPI: { createPlaylist: async (name) => { created.push(name); return "spotify:playlist:new"; } },
            PlaylistAPI: { add: async (uri, uris) => { added.push({ uri, uris }); }, updateDetails: async () => {} },
        },
        Topbar: { Button: function () {} },
        Menu: { Item: function () { this.register = () => {}; } },
    };
    w.eval(src);
    const S = w.__sfStats;
    return {
        w, S, store, created, added, played, pushed,
        setPlaying: (v) => { playing = v; },
        change: (id, dur) => { w.Spicetify.Player.data.item = track(id, dur); (listeners.songchange || []).forEach((f) => f()); },
        cur: () => S._debug.current(),
    };
}

async function idbAll(S) { await tick(30); return S._debug.allRecords(); }

(async () => {
    const DAY = 86400000;
    // --- память для «Моей волны»
    {
        const { S } = makeWorld({ idb: new (require("fake-indexeddb").IDBFactory)() });
        const now = Date.now();
        const rec = (id, artist, daysAgo, counted) => ({ uri: "spotify:track:" + id, name: id, artists: [artist], durationMs: 200000, listenedMs: counted ? 180000 : 9000, ts: now - daysAgo * DAY, counted, skipped: !counted });
        const recs = [1, 2, 3, 4].map((d) => rec("fav", "Good", d, true)).concat([1, 2, 3].map((d) => rec("bad", "Bad", d, false)), [rec("once", "Once", 1, false), rec("old", "Old", 400, true)]);
        const t = S.computeTaste(recs, now);
        check("taste: plays and skips per track", t.tracks.get("spotify:track:fav").plays === 4 && t.tracks.get("spotify:track:bad").skips === 3 && t.tracks.get("spotify:track:bad").heard === 0);
        check("taste: artist scores follow plays/skips", t.artists.get("good") > 8 && t.artists.get("bad") < -8, JSON.stringify([...t.artists]));
        check("taste: one skip isn't a verdict, very old plays fade", !t.artists.has("once") && !t.artists.has("old"));
        const f = S.computeTaste(recs, now, now - 1.5 * DAY);
        check("taste: affinityFrom forgets likes but not the fact of hearing", f.tracks.get("spotify:track:fav").plays === 1 && f.tracks.get("spotify:track:fav").heard === 4);
        await S.importAll(recs);
        check("taste(): reads IndexedDB", (await S.taste()).tracks.size === 4);
    }
    // --- учёт прослушиваний
    {
        const t = makeWorld();
        check("api exposed", t.S && typeof t.S.open === "function" && typeof t.S.exportAll === "function");
        check("current track snapshot", t.cur() && t.cur().uri === "spotify:track:a1" && t.cur().artists[0] === "Artist a" && t.cur().image.startsWith("https://"));
        t.cur().listenedMs = 45000;
        t.change("b1", 240000);
        t.cur().listenedMs = 9000; // скип
        t.change("c1", 20000);    // короткий трек 20 с
        t.cur().listenedMs = 11000; // больше половины — засчитано
        t.change("d1");
        t.cur().listenedMs = 3000; // меньше 5 с — не пишется
        t.change("e1");
        const recs = await idbAll(t.S);
        const by = Object.fromEntries(recs.map((r) => [r.uri.split(":").pop(), r]));
        check("4 tracks -> 3 records (sub-5s ignored)", recs.length === 3 && !by.d1, recs.map((r) => r.uri).join());
        check("a1 counted, not skipped", by.a1.counted === true && by.a1.skipped === false && by.a1.listenedMs >= 45000 && by.a1.listenedMs < 46000, String(by.a1.listenedMs));
        check("b1 skip (9s of 4min)", by.b1.counted === false && by.b1.skipped === true);
        check("c1 short track: half listened counts", by.c1.counted === true && by.c1.skipped === false);
        check("record has hour/weekday/context/album", Number.isInteger(by.a1.hour) && by.a1.weekday >= 0 && by.a1.weekday <= 6 && by.a1.context === "spotify:playlist:ctx" && by.a1.albumUri === "spotify:album:a");
        // повтор того же трека: не считается новым, пока старое не набрало 30 с
        t.cur().listenedMs = 10000;
        const before = (await idbAll(t.S)).length;
        t.change("e1");
        check("same-track songchange under 30s: no split", (await idbAll(t.S)).length === before && t.cur().listenedMs === 10000);
        // пауза не засчитывается
        t.setPlaying(false);
        const ms0 = t.cur().listenedMs;
        await tick(1200);
        t.S._debug.tick();
        check("paused time not counted", t.cur().listenedMs === ms0);
        t.setPlaying(true);
    }
    // --- переживает перезапуск
    {
        const pending = JSON.stringify({ uri: "spotify:track:zz", name: "Z", artists: ["Q"], artistUris: ["spotify:artist:q"], album: "", albumUri: "", image: "", durationMs: 180000, context: "", startedAt: Date.now() - 100000, listenedMs: 95000, savedAt: Date.now() - 5000 });
        const idb = new (require("fake-indexeddb").IDBFactory)();
        const t = makeWorld({ idb, storage: { "sf:statsPending_v1": pending } });
        const recs = await idbAll(t.S);
        check("pending track from before restart recorded", recs.length === 1 && recs[0].uri === "spotify:track:zz" && recs[0].counted === true);
        check("pending key cleared", !t.store.get("sf:statsPending_v1"));
        const stale = JSON.stringify({ uri: "spotify:track:old", listenedMs: 90000, startedAt: 1, savedAt: Date.now() - 10 * 3600 * 1000 });
        const t2 = makeWorld({ idb: new (require("fake-indexeddb").IDBFactory)(), storage: { "sf:statsPending_v1": stale } });
        check("stale pending (>6h) ignored", (await idbAll(t2.S)).length === 0);
    }
    // --- подсчёт
    {
        const t = makeWorld({ idb: new (require("fake-indexeddb").IDBFactory)() });
        const now = new Date(2026, 11, 20, 15, 0, 0).getTime();
        const mk = (uri, daysAgo, hour, ms, counted = true, artist = "X", skipped = false) => {
            const d = new Date(now - daysAgo * DAY);
            d.setHours(hour, 10, 0, 0);
            return { uri, name: uri, artists: [artist], artistUris: ["spotify:artist:" + artist], album: "Al" + artist, albumUri: "spotify:album:" + artist, image: "", ts: d.getTime(), hour, weekday: (d.getDay() + 6) % 7, listenedMs: ms, counted, skipped };
        };
        const recs = [
            mk("t1", 100, 10, 180000), // давно — новая для всей истории
            mk("t1", 0, 14, 180000),
            mk("t1", 1, 14, 180000),
            mk("t2", 0, 9, 200000, true, "Y"),
            mk("t3", 3, 22, 10000, false, "Y", true),
            mk("t4", 20, 22, 240000, true, "Z"),
        ];
        const all = t.S.computeStats(recs, "all", now);
        check("all: totals", all.plays === 5 && all.events === 6 && all.skips === 1 && all.uniqueTracks === 3 && all.uniqueArtists === 3, JSON.stringify({ p: all.plays, e: all.events, s: all.skips, u: all.uniqueTracks, a: all.uniqueArtists }));
        check("all: top track/artist", all.topTracks[0].uri === "t1" && all.topTracks[0].plays === 3 && all.topArtists[0].name === "X");
        const today = t.S.computeStats(recs, "today", now);
        check("today: only today's", today.plays === 2 && today.totalMs === 380000 && today.timeline.length === 24 && today.timeline[14].ms === 180000);
        const week = t.S.computeStats(recs, "week", now);
        check("week: 7 day buckets, last is today", week.timeline.length === 7 && week.timeline[6].ms === 380000 && week.timeline[5].ms === 180000 && week.timeline[3].ms === 10000, JSON.stringify(week.timeline.map((x) => x.ms)));
        check("week: new tracks = t2 only (t1 heard 100 days ago)", week.newTracks === 1);
        const month = t.S.computeStats(recs, "month", now);
        check("month: 30 buckets, includes 20 days ago", month.timeline.length === 30 && month.plays === 4);
        const year = t.S.computeStats(recs, "year", now);
        check("year: 12 month buckets", year.timeline.length === 12 && year.timeline[11].label === "дек");
        check("streak: today + yesterday", all.streak === 2, String(all.streak));
        check("peak hour", all.peakHour === 14 || all.peakHour === 22, String(all.peakHour));
    }
    // --- бэкап
    {
        const t = makeWorld({ idb: new (require("fake-indexeddb").IDBFactory)() });
        const list = [{ uri: "spotify:track:x", ts: 1000, listenedMs: 50000, counted: true, artists: ["A"], hour: 1, weekday: 0 }, { uri: "bad" }, { uri: "spotify:track:y", ts: 2000, listenedMs: 40000, counted: true, artists: [], hour: 2, weekday: 1 }];
        check("import adds valid records", (await t.S.importAll(list)) === 2);
        check("re-import doesn't duplicate", (await t.S.importAll(list)) === 0);
        const ex = await t.S.exportAll();
        check("export without ids", ex.length === 2 && !("id" in ex[0]));
    }
    // --- окно
    {
        const t = makeWorld({ idb: new (require("fake-indexeddb").IDBFactory)() });
        t.S.open();
        await tick(50);
        check("empty state text", t.w.document.querySelector(".sf-st-empty")?.textContent.includes("Здесь пока пусто"));
        t.S.close();
        const now = Date.now();
        await t.S.importAll(Array.from({ length: 14 }, (_, i) => ({ uri: "spotify:track:s" + (i % 12), name: "S" + i, artists: ["Art" + (i % 3)], artistUris: ["spotify:artist:r" + (i % 3)], album: "Alb", albumUri: "spotify:album:q", image: "https://i.scdn.co/image/x", ts: now - i * 3600000, hour: 3, weekday: 2, listenedMs: 120000, counted: true, skipped: false })));
        t.S.open();
        await tick(60);
        const d = t.w.document;
        const txt = d.querySelector(".sf-st-panel").textContent;
        check("render: tiles + lists", txt.includes("музыки за период") && txt.includes("Топ треков") && txt.includes("Топ артистов") && txt.includes("Топ альбомов"), txt.slice(0, 200));
        check("render: 10 top tracks + show more", d.querySelectorAll(".sf-st-card .sf-st-list")[0].children.length === 10 && txt.includes("Показать больше"));
        // клик по треку — играет
        d.querySelector(".sf-st-row").click();
        await tick(10);
        check("click track plays it", t.played.length === 1 && t.played[0].startsWith("spotify:track:s"));
        // артист — переход на страницу
        Array.from(d.querySelectorAll(".sf-st-card")).find((c) => c.querySelector(".sf-st-card-title").textContent.startsWith("Топ артистов")).querySelector(".sf-st-row").click();
        check("click artist opens page + closes", t.pushed[0] && t.pushed[0].startsWith("/artist/") && !d.querySelector(".sf-st-overlay"), t.pushed.join());
        // период «Сегодня»
        t.S.open();
        await tick(40);
        const todayBtn = Array.from(d.querySelectorAll(".sf-st-tabs .sf-st-btn")).find((b) => b.textContent === "Сегодня");
        todayBtn.click();
        await tick(40);
        check("switch period re-renders", todayBtn.classList.contains("active") && d.querySelector(".sf-st-card-title").textContent === "По часам");
        // сохранить в плейлист
        const save = Array.from(d.querySelectorAll(".sf-st-btn")).find((b) => b.textContent.startsWith("Сохранить топ"));
        save.click();
        await tick(30);
        check("top saved as playlist", t.created.length === 1 && t.created[0].startsWith("Мой топ · Сегодня") && t.added[0].uris.length >= 1);
        // Esc закрывает
        d.dispatchEvent(new t.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        check("Esc closes", !d.querySelector(".sf-st-overlay"));
    }
    // --- «Забытые любимые»
    {
        const t = makeWorld({ idb: new (require("fake-indexeddb").IDBFactory)() });
        const now = Date.now(), DAY = 86400000;
        const rec = (id, daysAgo, extra = {}) => ({ uri: "spotify:track:" + id, name: id, artists: ["A"], ts: now - daysAgo * DAY, listenedMs: 180000, counted: true, skipped: false, ...extra });
        const recs = [
            ...[90, 88, 85, 80, 70].map((d) => rec("oldfav", d)),          // 5 раз, последний — 70 дней назад
            ...[60, 50, 45].map((d) => rec("midfav", d)),                  // 3 раза, 45 дней назад
            ...[100, 2].map((d) => rec("recent", d)), rec("recent", 1), rec("recent", 1.5), // слушаю сейчас
            ...[80, 79].map((d) => rec("twice", d)),                       // 2 раза — мало
            ...[90, 89, 88].map((d) => rec("skipper", d, { counted: true })), ...[87, 86, 85, 84].map((d) => rec("skipper", d, { counted: false, skipped: true })),
        ];
        const f = t.S.computeForgotten(recs, now);
        const u = f.items.map((x) => x.name);
        check("forgotten: often played + long ago", u[0] === "oldfav" && u.includes("midfav"), u.join(","));
        check("forgotten: excludes recent, rare and mostly-skipped", !u.includes("recent") && !u.includes("twice") && !u.includes("skipper"), u.join(","));
        check("forgotten: history long enough → ready", f.readyInDays === 0 && f.historyDays >= 99);
        const young = t.S.computeForgotten([rec("x", 5), rec("x", 4), rec("x", 3)], now);
        check("forgotten: short history → 'ready in N days'", young.items.length === 0 && young.readyInDays === 25, JSON.stringify(young));

        // UI: мало истории → давние лайки как запасной вариант; кнопки играют и сохраняют
        let ctxPlayed = null;
        t.w.Spicetify.Platform.PlayerAPI = { play: async (ctx) => { ctxPlayed = ctx; } };
        t.w.Spicetify.Platform.LibraryAPI = { getTracks: async ({ offset }) => ({ items: offset ? [] : [
            { uri: "spotify:track:like_old", name: "Old Like", artists: [{ name: "L" }], addedAt: new Date(now - 400 * DAY).toISOString(), album: { images: [{ url: "u", width: 300 }] } },
            { uri: "spotify:track:like_new", name: "New Like", artists: [{ name: "L" }], addedAt: new Date(now - 10 * DAY).toISOString() },
            { uri: "spotify:track:x", name: "Heard", artists: [{ name: "L" }], addedAt: now - 500 * DAY },
        ] }) };
        await t.S.importAll([rec("x", 3), rec("x", 2), rec("x", 1)]);
        t.S.open();
        await tick(80);
        const d = t.w.document;
        const card = Array.from(d.querySelectorAll(".sf-st-card")).find((c) => c.querySelector(".sf-st-card-title").textContent === "Забытые любимые");
        const ctext = card ? card.textContent : "";
        check("forgotten card: fallback shows old likes not heard", ctext.includes("Old Like") && !ctext.includes("New Like") && !ctext.includes("Heard") && /через/.test(ctext), ctext.slice(0, 260));
        Array.from(card.querySelectorAll("button")).find((b) => b.textContent.includes("Слушать")).click();
        await tick(20);
        check("forgotten: play uses one temporary context", ctxPlayed && ctxPlayed.uri.startsWith("spotify:internal:spotifeatures-forgotten") && ctxPlayed.pages[0].items[0].uri === "spotify:track:like_old");
        Array.from(card.querySelectorAll("button")).find((b) => b.textContent.includes("Сохранить")).click();
        await tick(30);
        check("forgotten: saved as playlist", t.created.some((n) => n.startsWith("Забытые любимые")) && t.added.some((a) => a.uris.includes("spotify:track:like_old")), t.created.join("|"));
        t.S.close();
    }
    console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
    process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

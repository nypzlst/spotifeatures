// «С телефона» (ytmInbox.js): разбор ссылок и названий YouTube, синхронизация через YouTube Data API,
// сопоставление со Spotify, добавление в плейлист и окно пула.
const fs = require("fs");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Каталог «Spotify» для поиска
const CATALOG = [
    { uri: "spotify:track:blinding", name: "Blinding Lights", artists: ["The Weeknd"] },
    { uri: "spotify:track:blindingsped", name: "Blinding Lights - Sped Up", artists: ["The Weeknd", "Speedy"] },
    { uri: "spotify:track:kukla", name: "Кукла колдуна", artists: ["Король и Шут"] },
    { uri: "spotify:track:other", name: "Some Other Song", artists: ["Nobody"] },
];
function searchResp(term) {
    const words = term.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = CATALOG.filter((t) => words.some((w) => `${t.name} ${t.artists.join(" ")}`.toLowerCase().includes(w)));
    return {
        data: { searchV2: { tracksV2: { items: hits.map((t) => ({ item: { data: {
            uri: t.uri, name: t.name,
            artists: { items: t.artists.map((a) => ({ profile: { name: a } })) },
            albumOfTrack: { name: "Album", coverArt: { sources: [{ url: "https://i.scdn.co/image/" + t.uri.split(":").pop(), width: 64 }] } },
            duration: { totalMilliseconds: 200000 },
        } } })) } } },
    };
}

const yt = (videoId, title, channel) => ({ snippet: { title, videoOwnerChannelTitle: channel, publishedAt: "2026-12-20T10:00:00Z", thumbnails: {} }, contentDetails: { videoId } });

function boot({ store = {}, ytPages, ytError, targetContents = [] } = {}) {
    const dom = new JSDOM("<!doctype html><head></head><body></body>", { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window;
    const st = { adds: [], likedAdds: [], notes: [], modal: null, fetches: [], plays: [], searches: 0 };
    w.fetch = async (url) => {
        st.fetches.push(url);
        if (ytError) return { ok: false, status: ytError.status, json: async () => ytError.body };
        const token = (url.match(/pageToken=([^&]+)/) || [])[1] || "";
        const page = ytPages[token ? Number(token) : 0];
        return { ok: true, status: 200, json: async () => page };
    };
    w.Spicetify = {
        Player: { data: {}, playUri: async (u) => { st.plays.push(u); } },
        Platform: {
            PlaylistAPI: {
                getContents: async () => ({ items: targetContents.map((uri) => ({ uri })) }),
                add: async (uri, uris) => { st.adds.push({ uri, uris }); },
            },
            RootlistAPI: { getContents: async () => ({ items: [{ type: "playlist", uri: "spotify:playlist:soljanka", name: "Солянка" }, { type: "folder", name: "Папка", items: [{ type: "playlist", uri: "spotify:playlist:deep", name: "Глубоко" }] }] }) },
            LibraryAPI: { add: async ({ uris }) => { st.likedAdds.push(uris); }, contains: async (...u) => u.map(() => false) },
        },
        LocalStorage: { get: (k) => (k in store ? store[k] : null), set: (k, v) => { store[k] = v; } },
        PopupModal: { display: (o) => { st.modal = o; w.document.body.append(o.content); }, hide() {} },
        Topbar: { Button: function (label) { this.label = label; this.element = w.document.createElement("button"); } },
        showNotification: (t) => st.notes.push(t),
    };
    w.SFCore = {
        gql: {
            entity: (e) => e?.item?.data || e?.data || e || null,
            search: async (op, term) => { st.searches++; return searchResp(term); },
        },
    };
    w.eval(src);
    return { w, st, store, api: w.__sfYtmInbox, dbg: w.__sfYtmInbox._debug };
}

(async () => {
    // ---------- разбор ----------
    const A = boot();
    const P = A.dbg.parsePlaylistId;
    check("id из ссылки music.youtube.com", P("https://music.youtube.com/playlist?list=PLabc123_DEF-456&si=xyz") === "PLabc123_DEF-456");
    check("id из ссылки youtube.com/watch", P("https://www.youtube.com/watch?v=aaa&list=PLqwertyuiop12") === "PLqwertyuiop12");
    check("голый id", P("PLqwertyuiop12") === "PLqwertyuiop12");
    check("мусор — пусто", P("привет") === "" && P("") === "");

    const Y = (t, c) => JSON.stringify(A.dbg.parseYt(t, c));
    check("канал «- Topic»: название как есть", Y("Blinding Lights", "The Weeknd - Topic") === JSON.stringify({ title: "Blinding Lights", artist: "The Weeknd" }), Y("Blinding Lights", "The Weeknd - Topic"));
    check("клип «Артист - Трек (Official Video)»", Y("The Weeknd - Blinding Lights (Official Video)", "TheWeekndVEVO") === JSON.stringify({ title: "Blinding Lights", artist: "The Weeknd" }), Y("The Weeknd - Blinding Lights (Official Video)", "TheWeekndVEVO"));
    check("кириллица и [Клип]", Y("Король и Шут — Кукла колдуна [Клип]", "КиШ") === JSON.stringify({ title: "Кукла колдуна", artist: "Король и Шут" }), Y("Король и Шут — Кукла колдуна [Клип]", "КиШ"));
    check("(Remix) в скобках остаётся", A.dbg.cleanTitle("Song (Remix)") === "Song (Remix)" && A.dbg.cleanTitle("Song (Lyrics) | HD") === "Song");

    const S = A.dbg.scoreCandidate;
    const exact = S({ title: "Blinding Lights", artist: "The Weeknd" }, { name: "Blinding Lights", artists: ["The Weeknd"] });
    const sped = S({ title: "Blinding Lights", artist: "The Weeknd" }, { name: "Blinding Lights - Sped Up", artists: ["The Weeknd"] });
    const wrong = S({ title: "Blinding Lights", artist: "The Weeknd" }, { name: "Some Other Song", artists: ["Nobody"] });
    check("точное совпадение ≥ 0.75", exact >= 0.75, String(exact));
    check("sped up ниже оригинала и < 0.75", sped < exact && sped < 0.75, String(sped));
    check("чужой трек < 0.45", wrong < 0.45, String(wrong));

    // ---------- синхронизация ----------
    const pages = [
        { items: [yt("v1", "Blinding Lights", "The Weeknd - Topic"), yt("v2", "Deleted video", ""), yt("v3", "Король и Шут - Кукла колдуна (Official Video)", "КиШ")], nextPageToken: "1" },
        { items: [yt("v4", "Совсем неизвестная песня", "Ноунейм")] },
    ];
    const store = {
        "sf:ytmInbox_v1": JSON.stringify({ playlistId: "PLtest12345678" }),
        "sf:ytmInboxApiKey_v1": "AIzaTEST",
        "sqa:targetPlaylistUri": "spotify:playlist:soljanka",
        "sqa:targetPlaylistName": "Солянка",
    };
    const B = boot({ store, ytPages: pages, targetContents: ["spotify:track:kukla"] });
    const r = await B.api.sync();
    let list = B.api.list();
    check("sync: 3 трека (удалённый пропущен)", r.added === 3 && list.length === 3, JSON.stringify(r));
    check("запрос к googleapis с ключом и плейлистом, обе страницы", B.st.fetches.length === 2 && /googleapis\.com\/youtube\/v3\/playlistItems/.test(B.st.fetches[0]) && /key=AIzaTEST/.test(B.st.fetches[0]) && /playlistId=PLtest12345678/.test(B.st.fetches[0]) && /pageToken=1/.test(B.st.fetches[1]));
    const v1 = list.find((x) => x.videoId === "v1");
    const v3 = list.find((x) => x.videoId === "v3");
    const v4 = list.find((x) => x.videoId === "v4");
    check("v1 сопоставлен с оригиналом, не со sped up", v1.match?.uri === "spotify:track:blinding" && v1.confidence === "ok", JSON.stringify(v1.match));
    check("v1: есть варианты для выбора", Array.isArray(v1.alts) && v1.alts.some((a) => a.uri === "spotify:track:blindingsped"));
    check("v3 кириллица сопоставлен", v3.match?.uri === "spotify:track:kukla", JSON.stringify(v3.match));
    check("v4 не найден", !v4.match && v4.confidence === "none", JSON.stringify(v4));
    check("все в статусе new", list.every((x) => x.status === "new"));
    check("ключ API не лежит в настройках/пуле", !/AIzaTEST/.test(store["sf:ytmInbox_v1"]) && !/AIzaTEST/.test(store["sf:ytmInboxPool_v1"]));

    const r2 = await B.api.sync();
    check("повторный sync не дублирует", r2.added === 0 && B.api.list().length === 3);

    // ---------- окно ----------
    await B.api.open();
    await sleep(50);
    const doc = B.w.document;
    const rows = () => Array.from(doc.querySelectorAll(".sf-yi-row"));
    check("окно открыто, 3 строки", B.st.modal && rows().length === 3, String(rows().length));
    const kRow = rows().find((x) => x.textContent.includes("Кукла колдуна"));
    check("метка «уже в плейлисте» для трека из целевого плейлиста", kRow && kRow.textContent.includes("уже в плейлисте"));
    const nRow = rows().find((x) => x.textContent.includes("нет в Spotify"));
    check("ненайденный: кнопка ＋ выключена", nRow && nRow.querySelector(".sf-yi-ic.add").disabled);
    const target = doc.querySelector(".sf-yi-sel");
    check("выбор плейлиста: Любимые + плейлисты из папок, выбрана Солянка", target && target.options.length === 3 && target.value === "spotify:playlist:soljanka", target && Array.from(target.options).map((o) => o.textContent).join("|"));

    // ＋ по одному треку
    const bRow = rows().find((x) => x.textContent.includes("Blinding Lights"));
    bRow.querySelector(".sf-yi-ic.add").click();
    await sleep(30);
    check("＋ добавил трек в Солянку", B.st.adds.length === 1 && B.st.adds[0].uri === "spotify:playlist:soljanka" && B.st.adds[0].uris[0] === "spotify:track:blinding", JSON.stringify(B.st.adds));
    check("статус added", B.api.list().find((x) => x.videoId === "v1").status === "added");
    check("во вкладке «Новые» осталось 2", rows().length === 2, String(rows().length));

    // ✕ пропуск
    rows().find((x) => x.textContent.includes("нет в Spotify")).querySelector('[title="Пропустить"]').click();
    await sleep(10);
    check("✕ пропустил трек", B.api.list().find((x) => x.videoId === "v4").status === "skipped" && rows().length === 1);

    // «Добавить уверенные» — Кукла уже в плейлисте: статус added, но повторно не добавляем
    const allBtn = Array.from(doc.querySelectorAll(".sf-yi-btn")).find((b) => b.textContent.includes("Добавить уверенные"));
    check("кнопка «Добавить уверенные (1)»", allBtn && allBtn.textContent.includes("(1)"), allBtn && allBtn.textContent);
    allBtn.click();
    await sleep(30);
    check("дубль в плейлист не отправлен", B.st.adds.length === 1 || B.st.adds[1].uris.length === 0, JSON.stringify(B.st.adds));
    check("новых не осталось", B.api.newCount() === 0);

    // вкладка «Пропущены» → вернуть
    Array.from(doc.querySelectorAll(".sf-yi-tabs button")).find((b) => b.textContent.startsWith("Пропущены")).click();
    check("вкладка «Пропущены»: 1 строка", rows().length === 1);
    rows()[0].querySelector('[title="Вернуть в новые"]').click();
    check("↺ вернул в новые", B.api.newCount() === 1);

    // ручной поиск через «⋯»
    Array.from(doc.querySelectorAll(".sf-yi-tabs button")).find((b) => b.textContent.startsWith("Новые")).click();
    rows()[0].querySelector('[title^="Другой вариант"]').click();
    const q = doc.querySelector(".sf-yi-alts .sf-yi-in");
    q.value = "Some Other Song";
    Array.from(doc.querySelectorAll(".sf-yi-alts .sf-yi-btn")).find((b) => b.textContent === "Искать").click();
    await sleep(30);
    const alt = Array.from(doc.querySelectorAll(".sf-yi-alt")).find((a) => a.textContent.includes("Some Other Song"));
    check("ручной поиск показал варианты", Boolean(alt));
    alt.click();
    const v4b = B.api.list().find((x) => x.videoId === "v4");
    check("выбор варианта ставит совпадение", v4b.match?.uri === "spotify:track:other" && v4b.confidence === "ok");
    rows()[0].querySelector(".sf-yi-ic.add").click();
    await sleep(30);
    check("после выбора трек добавляется", B.st.adds.some((a) => a.uris.includes("spotify:track:other")));

    // смена целевого плейлиста на Любимые
    target.value = "spotify:collection:tracks";
    target.dispatchEvent(new B.w.Event("change"));
    await sleep(20);
    check("целевой — Любимые, сохранён в настройках", JSON.parse(store["sf:ytmInbox_v1"]).targetUri === "spotify:collection:tracks");

    // ---------- ошибки ----------
    const E = boot({ store: { "sf:ytmInbox_v1": JSON.stringify({ playlistId: "PLtest12345678" }), "sf:ytmInboxApiKey_v1": "bad" }, ytError: { status: 400, body: { error: { message: "API key not valid", errors: [{ reason: "keyInvalid" }] } } } });
    const re = await E.api.sync({ silent: true });
    check("неверный ключ → понятная ошибка", /Ключ API не подходит/.test(re.error), re.error);
    const N = boot({ store: { "sf:ytmInbox_v1": JSON.stringify({ playlistId: "PLtest12345678" }), "sf:ytmInboxApiKey_v1": "k" }, ytError: { status: 404, body: { error: { errors: [{ reason: "playlistNotFound" }] } } } });
    const rn = await N.api.sync({ silent: true });
    check("закрытый плейлист → подсказка про доступ по ссылке", /По ссылке/.test(rn.error), rn.error);

    // ---------- настройка ----------
    const C = boot({ store: {}, ytPages: [{ items: [yt("x1", "Blinding Lights", "The Weeknd - Topic")] }] });
    await C.api.open();
    const cd = C.w.document;
    check("без настроек открывается экран настройки", Boolean(cd.querySelector(".sf-yi-setup")));
    const [inPl, inKey] = cd.querySelectorAll(".sf-yi-setup .sf-yi-in");
    inPl.value = "https://music.youtube.com/playlist?list=LM";
    cd.querySelector(".sf-yi-btn.main").click();
    await sleep(10);
    check("«Понравившиеся» (LM) отклонены", /закрыты для API/.test(cd.querySelector(".sf-yi-setup .sf-yi-status").textContent));
    inPl.value = "https://music.youtube.com/playlist?list=PLnew123456789";
    inKey.value = "AIzaNEW";
    cd.querySelector(".sf-yi-btn.main").click();
    await sleep(80);
    check("после проверки сохранено и показан пул", C.store["sf:ytmInboxApiKey_v1"] === "AIzaNEW" && JSON.parse(C.store["sf:ytmInbox_v1"]).playlistId === "PLnew123456789" && !cd.querySelector(".sf-yi-setup"));
    check("и сразу подтянулся трек", C.api.list().length === 1, String(C.api.list().length));

    // ---------- после первой настройки ----------
    check("после первой настройки сразу виден выбор плейлистов", cd.querySelector(".sf-yi-sel").options.length === 3, String(cd.querySelector(".sf-yi-sel").options.length));
    Array.from(cd.querySelectorAll(".sf-yi-btn")).find((b) => b.textContent === "⚙").click();
    C.st.modal.content.remove();
    await C.api.open();
    check("закрыл окно на настройках — снова открывается список", !cd.querySelector(".sf-yi-setup"));

    const cfg = (extra = {}) => ({ "sf:ytmInbox_v1": JSON.stringify({ playlistId: "PLtest12345678" }), "sf:ytmInboxApiKey_v1": "k", "sqa:targetPlaylistUri": "spotify:playlist:soljanka", ...extra });
    const one = [{ items: [yt("v1", "Blinding Lights", "The Weeknd - Topic")] }];

    // ---------- сбой поиска ----------
    const F = boot({ store: cfg(), ytPages: one });
    const realSearch = F.w.SFCore.gql.search;
    F.w.SFCore.gql.search = async () => { throw new Error("offline"); };
    await F.api.sync();
    check("сбой поиска — не «нет в Spotify»", !F.api.list()[0].matchedAt && F.api.list()[0].confidence !== "none", JSON.stringify(F.api.list()[0]));
    F.w.SFCore.gql.search = async () => ({ errors: [{ message: "x" }], data: null });
    await F.api.sync();
    check("ответ с ошибкой — тоже сбой", !F.api.list()[0].matchedAt);
    F.w.SFCore.gql.search = realSearch;
    await F.api.sync();
    check("поиск ожил — трек нашёлся", F.api.list()[0].match?.uri === "spotify:track:blinding");
    const day = 86400000;
    const G = boot({ store: cfg({ "sf:ytmInboxPool_v1": JSON.stringify({ items: ["old", "today"].map((id) => ({ videoId: id, rawTitle: "Blinding Lights", title: "Blinding Lights", artist: "The Weeknd", status: "new", match: null, alts: [], confidence: "none", matchedAt: Date.now() - (id === "old" ? 2 * day : 1000) })) }) }), ytPages: [{ items: [] }] });
    await G.dbg.matchPending();
    check("пустой результат перепроверяется через сутки, не раньше", G.api.list().map((x) => Boolean(x.match)).join() === "true,false", G.api.list().map((x) => Boolean(x.match)).join());

    // ---------- подбор и добавление не дублируются ----------
    const D = boot({ store: cfg(), ytPages: one });
    await Promise.all([D.api.sync(), D.dbg.matchPending(), D.dbg.matchPending()]);
    await D.dbg.matchPending();
    check("один трек ищется один раз", D.st.searches === 1, String(D.st.searches));
    const it = D.api.list();
    await Promise.all([D.dbg.addItems(it), D.dbg.addItems(it)]);
    check("два быстрых нажатия — одно добавление", D.st.adds.length === 1, JSON.stringify(D.st.adds));

    const H = boot({ store: cfg(), ytPages: one });
    await H.api.sync();
    H.w.Spicetify.Platform.PlaylistAPI.getContents = async () => { throw new Error("offline"); };
    const refused = await H.dbg.addItems(H.api.list()).then(() => false, () => true);
    check("плейлист не прочитался — ничего не добавляем вслепую", refused && !H.st.adds.length && H.api.newCount() === 1);
    H.w.Spicetify.Platform.PlaylistAPI.getContents = async (uri, o = {}) => ({ items: [["spotify:track:a"], ["spotify:track:blinding"]][o.offset || 0].map((uri) => ({ uri })), totalLength: 2 });
    await H.dbg.addItems(H.api.list());
    check("плейлист частями дочитывается до конца: дубля нет", !H.st.adds.length, JSON.stringify(H.st.adds));

    // ---------- большие плейлисты ----------
    const page = (from, n, next) => ({ items: Array.from({ length: n }, (_, i) => yt("b" + (from + i), "Blinding Lights", "The Weeknd - Topic")), ...(next ? { nextPageToken: String(next) } : {}) });
    const big = Array.from({ length: 25 }, (_, i) => page(i * 50, 50, i < 24 ? i + 1 : 0));
    const decided = Array.from({ length: 900 }, (_, i) => ({ videoId: "b" + i, rawTitle: "t", title: "t", artist: "a", status: "skipped", decidedAt: i + 1, matchedAt: 1, alts: [{ uri: "x", name: "n", artists: [] }] }));
    const L = boot({ store: cfg({ "sf:ytmInboxPool_v1": JSON.stringify({ items: decided }) }), ytPages: big });
    const r1 = await L.api.sync();
    check("плейлист больше 500: новые в конце видны", r1.added === 100 && L.api.list().some((x) => x.videoId === "b999"), String(r1.added));
    const r3 = await L.api.sync();
    check("решённые не возвращаются как новые", r3.added === 0 && L.api.list().filter((x) => x.status === "skipped").length === 900, JSON.stringify(r3));
    await L.api.open();
    check("больше 1000 треков — честное предупреждение", /больше 1000 треков/.test(L.w.document.body.textContent));
    check("варианты старых решённых не занимают место", L.api.list().filter((x) => x.status === "skipped" && x.alts.length).length === 200);
    L.w.fetch = async () => ({ ok: true, status: 200, json: async () => page(500, 20, 0) });
    await L.api.sync();
    const left = L.api.list();
    check("убранные из плейлиста старые решённые уходят, новые остаются", left.length === 800 && left.filter((x) => x.status === "new").length === 100 && left.some((x) => x.videoId === "b500"), String(left.length));

    // ---------- смена плейлиста посреди обновления ----------
    const M = boot({ store: cfg(), ytPages: one });
    let release;
    M.w.fetch = (url) => new Promise((res) => { release = () => res({ ok: true, status: 200, json: async () => one[0] }); });
    const slow = M.api.sync();
    await sleep(5);
    M.store["sf:ytmInbox_v1"] = JSON.stringify({ playlistId: "PLother1234567" });
    M.dbg.reload();
    release();
    await slow;
    check("треки прежнего плейлиста не попадают в новый", M.api.list().length === 0);

    // ---------- окно не мешает ----------
    const U = boot({ store: cfg(), ytPages: [page(0, 40, 0)] });
    await U.api.sync(); await U.api.open(); await sleep(30);
    const ud = U.w.document;
    ud.querySelector(".sf-yi-list").scrollTop = 500;
    ud.querySelectorAll('[title="Пропустить"]')[20].click();
    check("после ✕ список не прыгает в начало", ud.querySelector(".sf-yi-list").scrollTop === 500);
    ud.querySelector('[title^="Другой вариант"]').click();
    const typed = ud.querySelector(".sf-yi-alts .sf-yi-in");
    typed.focus(); typed.value = "печатаю";
    await U.api.sync();
    check("обновление не стирает то, что печатаешь", ud.querySelector(".sf-yi-alts .sf-yi-in")?.value === "печатаю");

    // ---------- переполненное хранилище ----------
    const Q = boot({ store: cfg(), ytPages: one });
    const set = Q.w.Spicetify.LocalStorage.set;
    Q.w.Spicetify.LocalStorage.set = (k, v) => { if (k === "sf:ytmInboxPool_v1" && v.includes("blindingsped")) throw new Error("QuotaExceededError"); set(k, v); };
    await Q.api.sync();
    check("нет места — жертвуем вариантами, а не треками", JSON.parse(Q.store["sf:ytmInboxPool_v1"]).items[0].match?.uri === "spotify:track:blinding");

    console.log(fail ? `\n${fail} FAIL` : "\nвсё ок");
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

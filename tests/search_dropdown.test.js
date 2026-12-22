// searchDropdown.js: перехват ввода, подсказки, клавиатура, история и ⚡ из списка
const fs = require("fs");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Ждём состояние, а не фиксированное время: под нагрузкой (4 теста сразу, CI) паузы «впритык» флакают
const until = async (fn, ms = 8000) => { const t0 = Date.now(); while (!fn() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 10)); return Boolean(fn()); };
const HIST = "spotifeatures:searchDropdownHistory";

const track = (id, name) => ({ item: { data: { __typename: "Track", uri: `spotify:track:${id}`, name, artists: { items: [{ profile: { name: "Artist" } }] }, albumOfTrack: { coverArt: { sources: [{ url: "https://i/640", width: 640 }, { url: "https://i/64", width: 64 }] } } } } });
const page = (q) => ({ data: { searchV2: {
    topResultsV2: { itemsV2: [track("top", `${q} top`)] },
    tracksV2: { items: [track("top", `${q} top`), track("t2", `${q} two`)] },
    artists: { items: [{ data: { __typename: "Artist", uri: "spotify:artist:a1", profile: { name: `${q} artist` } } }] },
    albumsV2: { items: [{ data: { __typename: "Album", uri: "spotify:album:b1", name: `${q} album`, artists: { items: [] } } }] },
    playlists: { items: [{ data: { __typename: "Playlist", uri: "spotify:playlist:p1", name: `${q} list`, ownerV2: { data: { name: "me" } } } }] },
} } });

function world({ respond, store = {}, addFails = 0 } = {}) {
    const dom = new JSDOM(`<!doctype html><head></head><body><div id="global-nav-bar"><form role="search"><input data-top-bar-search="true"></form></div><input id="other"><main id="out"></main></body>`,
        { runScripts: "outside-only", pretendToBeVisual: true, url: "https://xpui.app.spotify.com/" });
    const w = dom.window;
    const st = { pushed: [], played: [], added: [], notes: [], requests: [], reactInput: 0, listeners: [] };
    w.Element.prototype.scrollIntoView = () => {};
    w.console.warn = () => {};
    w.Spicetify = {
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        Player: { playUri: (u) => st.played.push(u) },
        GraphQL: { Request: async (def, vars) => { st.requests.push(`${def.name}:${vars.searchTerm}`); return (respond || ((d, v) => page(v.searchTerm)))(def, vars); } },
        Platform: {
            History: { push: (p) => { st.pushed.push(p); st.listeners.forEach((f) => f()); }, listen: (f) => st.listeners.push(f) },
            PlaylistAPI: { add: async (uri, uris) => { if (addFails-- > 0) throw new Error("no"); st.added.push(`${uri}<${uris}`); } },
            LibraryAPI: { add: async ({ uris }) => st.added.push(`liked<${uris}`) },
        },
        showNotification: (m, err) => st.notes.push((err ? "!" : "") + m),
    };
    w.SFCore = { gql: { hashes: async () => ({}), defFrom: (name) => ({ name }) } };
    w.eval(src);
    const d = w.document;
    const input = d.querySelector("input[data-top-bar-search]");
    input.addEventListener("input", () => st.reactInput++); // обработчик Spotify
    const type = (text, el = input) => { el.value = text; el.dispatchEvent(new w.Event("input", { bubbles: true })); };
    const key = (k) => input.dispatchEvent(new w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    const pop = () => d.querySelector(".sf-sdd-popup");
    const rows = () => Array.from(d.querySelectorAll(".sf-sdd-row"));
    return { w, d, st, store, input, type, key, pop, rows, open: () => Boolean(pop()?.classList.contains("open")), titles: () => rows().map((r) => r.querySelector(".sf-sdd-title").textContent) };
}

(async () => {
    // 1. Ввод не уводит на страницу поиска, а показывает подсказки
    let t = world();
    t.input.focus();
    check("фокус открывает недавний поиск", t.open() && /Недавний поиск/.test(t.pop().textContent));
    t.type("abc");
    await until(() => t.rows().length);
    check("Spotify не видит ввод и не переключает страницу", t.st.reactInput === 0 && t.st.pushed.length === 0);
    check("подсказки: треки, артист, альбом, плейлист без повторов", t.titles().join("|") === "abc top|abc two|abc artist|abc album|abc list", t.titles().join("|"));
    check("обложка — самая маленькая", t.rows()[0].querySelector("img").src === "https://i/64");
    t.type("x", t.d.getElementById("other"));
    check("другие поля ввода не трогаем", t.st.requests.length === 1, t.st.requests.join());

    // 2. Клавиатура
    t.key("ArrowDown"); t.key("ArrowDown"); t.key("ArrowUp"); t.key("Enter");
    check("↓↓↑ Enter включает первый трек", t.st.played.join() === "spotify:track:top" && !t.open(), t.st.played.join());
    t.type("AC/DC & co");
    t.key("Enter");
    check("Enter без выбора → полный поиск", t.st.pushed.at(-1) === "/search/AC%2FDC%20%26%20co", t.st.pushed.join());
    t.type("   ");
    t.key("Enter");
    check("пустой запрос никуда не ведёт", t.st.pushed.length === 1);
    t.key("Escape");
    check("Esc закрывает список", !t.open());

    // 3. Выбрал строку стрелкой, передумал и допечатал: Enter ищет новый текст, а не открывает старую строку
    t = world();
    t.type("abc");
    await until(() => t.rows().length);
    t.key("ArrowDown");
    t.type("abcd");
    t.key("Enter");
    check("допечатал после выбора → Enter ищет новый текст", t.st.played.length === 0 && t.st.pushed.join() === "/search/abcd", `played=${t.st.played} pushed=${t.st.pushed}`);

    // 4. Медленный старый ответ не перетирает новый; закрытый список не открывается сам
    const done = [];
    t = world({ respond: async (d, v) => { await sleep(v.searchTerm === "old" ? 700 : 10); done.push(v.searchTerm); return page(v.searchTerm); } });
    t.type("old");
    await until(() => t.st.requests.includes("searchDesktop:old"));
    t.type("new");
    await until(() => done.includes("new") && done.includes("old"));
    await sleep(30);
    check("опоздавший ответ игнорируется", t.titles()[0] === "new top", t.titles().join("|"));
    t.type("late");
    t.key("Escape");
    await sleep(250);
    check("ответ после закрытия не открывает список", !t.open());

    // 5. Основной запрос сломан → запасные по категориям; сломано всё → честное сообщение
    t = world({ respond: (d, v) => { if (d.name === "searchDesktop") throw new Error("hash"); return page(v.searchTerm); } });
    t.type("abc");
    await until(() => t.rows().length);
    check("запасные запросы работают", t.titles().includes("abc two") && t.st.requests.length === 4, t.st.requests.join());
    t = world({ respond: () => { throw new Error("offline"); } });
    t.type("abc");
    await until(() => /Быстрых/.test(t.pop().textContent));
    check("поиск недоступен → подсказка про Enter", /Быстрых совпадений нет/.test(t.pop().textContent), t.pop().textContent);

    // 6. Названия — только текст
    t = world({ respond: () => ({ data: { searchV2: { tracksV2: { items: [track("x", "<img src=x onerror=alert(1)>")] } } } }) });
    t.type("abc");
    await until(() => t.rows().length);
    check("HTML в названии не исполняется", t.titles()[0].startsWith("<img") && !t.pop().querySelector(".sf-sdd-title img"));

    // 7. История
    const many = Array.from({ length: 8 }, (_, i) => ({ kind: "query", query: `q${i}`, title: `q${i}` }));
    t = world({ store: { [HIST]: JSON.stringify(many) } });
    t.type("q3");
    t.key("Enter");
    let h = JSON.parse(t.store[HIST]);
    check("повтор поднимается наверх без дубля, не больше 8", h.length === 8 && h[0].query === "q3" && h.filter((x) => x.query === "q3").length === 1, h.map((x) => x.query).join());
    t.type("");
    t.rows()[1].querySelector(".remove").click();
    h = JSON.parse(t.store[HIST]);
    check("✕ убирает одну запись", h.length === 7 && !h.some((x) => x.query === "q0"), h.map((x) => x.query).join());
    t.d.querySelector(".sf-sdd-clear-btn").click();
    check("«Очистить» убирает всё", t.store[HIST] === "[]" && !t.rows().length);
    t = world({ store: { [HIST]: "{oops" } });
    t.type("");
    check("битая история не ломает поиск", t.open() && !t.rows().length);

    // 8. ⚡ прямо из списка
    const bolt = async (opts) => {
        const x = world(opts);
        x.type("abc");
        await until(() => x.rows().length);
        x.rows()[0].querySelector(".sf-sdd-icon-btn").click();
        await until(() => x.st.notes.length);
        return x;
    };
    t = await bolt();
    check("плейлист не выбран → просим выбрать", !t.st.added.length && t.st.notes[0]?.startsWith("!"), t.st.notes.join());
    t = await bolt({ store: { "sqa:targetPlaylistUri": "spotify:playlist:z", "sqa:targetPlaylistName": "Солянка" } });
    check("трек уходит в выбранный плейлист и не включается", t.st.added.join() === "spotify:playlist:z<spotify:track:top" && !t.st.played.length && t.st.notes[0].includes("Солянка"), JSON.stringify(t.st.added));
    t = await bolt({ store: { "sqa:targetPlaylistUri": "spotify:collection:tracks" } });
    check("цель «Любимые» → в медиатеку", t.st.added.join() === "liked<spotify:track:top", t.st.added.join());
    t = await bolt({ store: { "sqa:targetPlaylistUri": "spotify:playlist:z" }, addFails: 2 });
    check("не добавилось → сообщаем об ошибке", !t.st.added.length && t.st.notes.length === 1 && t.st.notes[0].startsWith("!"), t.st.notes.join());

    // 9. Клик мимо закрывает
    t.d.getElementById("out").dispatchEvent(new t.w.MouseEvent("mousedown", { bubbles: true }));
    check("клик мимо закрывает список", !t.open());

    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
    process.exit(fail ? 1 : 0);
})();

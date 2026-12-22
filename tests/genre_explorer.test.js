// genreExplorer.js: данные и раскладка карты, поиск жанра, лента плейлистов, строка на главной
const fs = require("fs");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Ждём состояние, а не фиксированное время: под нагрузкой (4 теста сразу, CI) паузы «впритык» флакают
const until = async (fn, ms = 8000) => { const t0 = Date.now(); while (!fn() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 10)); return Boolean(fn()); };
const pl = (id, extra = {}) => ({ uri: `spotify:playlist:${id}`, name: `P ${id}`, ownerV2: { data: { name: "me" } }, images: { items: [{ sources: [{ url: `https://i/${id}`, width: 300 }] }] }, ...extra });

function world({ search, store = {}, path = "/" } = {}) {
    const dom = new JSDOM(`<!doctype html><head></head><body><div class="Root__main-view"><div data-testid="home-page"><section><div id="first"></div></section></div></div></body>`,
        { runScripts: "outside-only", pretendToBeVisual: true, url: "https://xpui.app.spotify.com/" });
    const w = dom.window;
    const st = { pushed: [], played: [], searches: [], notes: [], controls: [], listeners: [], menu: {} };
    const ctx = new Proxy({}, { get: (o, k) => (k in o ? o[k] : k === "measureText" ? (t) => ({ width: t.length * 6.6 }) : k === "createRadialGradient" ? () => ({ addColorStop() {} }) : () => {}), set: (o, k, v) => { o[k] = v; return true; } });
    w.HTMLCanvasElement.prototype.getContext = () => ctx;
    w.console.warn = () => {};
    const loc = { pathname: path };
    w.Spicetify = {
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        GraphQL: { Request: async () => ({}) },
        Player: { playUri: (u) => st.played.push(u) },
        Platform: { History: { location: loc, push: (p) => { st.pushed.push(p); go(p); }, listen: (f) => st.listeners.push(f) } },
        Menu: { Item: class { constructor(name, _, fn) { st.menu[name] = fn; } register() {} } },
        showNotification: (m) => st.notes.push(m),
    };
    const go = (p) => { loc.pathname = p; st.listeners.forEach((f) => f()); };
    w.SFCore = { gql: { searchPlaylists: async (term, limit, offset) => { st.searches.push(`${term}@${offset}`); return (search || (() => [pl("1"), pl("2")]))(term, limit, offset); } } };
    w.__sfWindowControls = { acquire: (r) => st.controls.push("+" + r), release: (r) => st.controls.push("-" + r) };
    // Глобальный Math в jsdom очень медленный, раскладка карты считалась бы по 3 с на каждый мир
    w.eval(`((Math) => {${src}\n})(Math)`);
    const d = w.document;
    return { w, d, st, store, go, G: w.__genreExplorer, map: () => d.getElementById("ge-genre-map"), row: () => d.getElementById("ge-genre-row"), title: () => d.querySelector("#ge-genre-map h3")?.textContent, cards: (root) => Array.from(root.querySelectorAll(".ge-card")) };
}

(async () => {
    // 1. Данные и раскладка
    let t = world();
    t.G.openMap();
    const all = [];
    for (const btn of t.d.querySelectorAll(".ge-legend button")) { btn.click(); all.push(btn.textContent); }
    check("все семейства открываются", all.length === t.G.families && new Set(all).size === all.length, `${all.length}`);
    // Имена и координаты: каждый жанр находится, у каждого есть место на карте
    const names = Array.from(new Set(src.slice(src.indexOf("const FAMILIES"), src.indexOf("// Детерминированный")).match(/\["[^"]+", "[^"]+"\]/g).flatMap((x) => JSON.parse(x)[1].split("|"))));
    check("счётчик жанров совпадает с данными", names.length === t.G.genres, `${names.length} / ${t.G.genres}`);
    t.G.closeMap();
    const bad = [];
    for (const name of [names[0], names[Math.floor(names.length / 2)], names[names.length - 1]]) {
        t.G.openMap(name);
        await sleep(300);
        if (t.title() !== name) bad.push(name);
        const v = t.G._map.view;
        if (![v.x, v.y, v.s].every(Number.isFinite)) bad.push(name + ": координаты");
    }
    check("карта открывается на нужном жанре", !bad.length, bad.join());
    check("повторное открытие не плодит карты", t.d.querySelectorAll("#ge-genre-map").length === 1);
    t.d.dispatchEvent(new t.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    check("Esc закрывает карту и отпускает кнопки окна", !t.map() && t.st.controls.at(-1) === "-genremap", t.st.controls.join());

    // 2. Поиск жанра
    t = world();
    t.G.openMap();
    const s = t.d.querySelector("#ge-genre-map input");
    const type = (v) => { s.value = v; s.dispatchEvent(new t.w.Event("input", { bubbles: true })); };
    const key = (k) => s.dispatchEvent(new t.w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    type("TRIP");
    const sugg = Array.from(t.d.querySelectorAll(".ge-sugg div")).map((x) => x.firstChild.nextSibling.textContent);
    check("подсказки находят жанр без учёта регистра", sugg.includes("trip hop"), sugg.join());
    key("Enter");
    check("Enter открывает первый вариант", t.title() === sugg[0], t.title());
    t.d.querySelector("#ge-genre-map .ge-map-top button:nth-of-type(2)").click(); // «Обзор»
    check("«Обзор» возвращает общий список", t.title() === "Все жанры", t.title());
    key("Enter");
    check("Enter в пустом поле ничего не открывает", t.title() === "Все жанры", t.title());
    type("jazz"); type("");
    key("Enter");
    check("стёр запрос → Enter ничего не открывает", t.title() === "Все жанры", t.title());
    type("zzzz"); key("ArrowDown"); key("ArrowUp"); key("Enter");
    check("ничего не нашлось → без ошибок", t.title() === "Все жанры" && /Ничего не нашлось/.test(t.d.querySelector(".ge-sugg").textContent));

    // 3. Лента плейлистов: догрузка, повторы, конец, ошибка
    const full = (term, limit, offset) => Array.from({ length: limit }, (_, i) => pl(`${offset + i}`)); // запросы-варианты дают те же
    t = world({ search: full });
    t.G.openMap("trip hop");
    let side = t.d.querySelector(".ge-side");
    await until(() => t.cards(side).length);
    check("первая порция загружена", t.cards(side).length >= 24, String(t.cards(side).length));
    const more = side.querySelector(".ge-more");
    for (let i = 0; i < 12 && more.style.display !== "none"; i++) { more.click(); await until(() => !more.disabled); }
    const n = t.cards(side).length;
    check("догрузка заканчивается, повторов нет", more.style.display === "none" && n === 150 && new Set(t.cards(side).map((c) => c.title)).size === n, `${n}, запросов ${t.st.searches.length}`);

    let broken = true;
    t = world({ search: () => { if (broken) throw new Error("offline"); return [pl("ok")]; } });
    t.G.openMap("trip hop");
    side = t.d.querySelector(".ge-side");
    await until(() => /не ответил/.test(side.textContent));
    check("поиск упал → понятное сообщение", /Поиск не ответил/.test(side.textContent));
    broken = false;
    side.querySelector(".ge-more").click();
    await until(() => t.cards(side).length);
    check("«Показать ещё» повторяет попытку", t.cards(side).length === 1);
    side.querySelector(".ge-play").click();
    check("▶ на карточке включает, но не уводит", t.st.played.join() === "spotify:playlist:ok" && !t.st.pushed.length);
    t.cards(side)[0].click();
    check("клик по карточке открывает плейлист и закрывает карту", t.st.pushed.join() === "/playlist/ok" && !t.map(), t.st.pushed.join());

    t = world({ search: () => [pl("x", { name: "<img src=x onerror=1>", images: { items: [{ sources: [{ url: "javascript:1" }] }] } })] });
    t.G.openMap("trip hop");
    await until(() => t.d.querySelector(".ge-side .ge-card"));
    const card = t.cards(t.d.querySelector(".ge-side"))[0];
    check("чужие данные: HTML — текст, картинка только https", card.querySelector(".ge-name").textContent.startsWith("<img") && !card.querySelector("img"));

    // 4. Строка на главной
    t = world();
    await sleep(800);
    check("по умолчанию строки нет и поиск не дёргается", !t.row() && !t.st.searches.length, t.st.searches.join());
    t.G.openMap("trip hop");
    Array.from(t.d.querySelectorAll(".ge-actions button")).find((b) => b.textContent.includes("На главную")).click();
    t.G.closeMap();
    await until(() => t.row() && t.cards(t.row()).length);
    check("«На главную» закрепляет жанр", t.row()?.querySelector(".ge-genre").textContent === "trip hop" && t.cards(t.row()).length === 2, t.row()?.textContent.slice(0, 60));
    const seen = [];
    for (let i = 0; i < 20; i++) {
        const before = t.row().querySelector(".ge-genre").textContent;
        Array.from(t.row().querySelectorAll("button")).find((b) => b.textContent.includes("Другой")).click();
        if (t.row().querySelector(".ge-genre").textContent === before) seen.push(before);
    }
    check("🎲 никогда не выдаёт тот же жанр", !seen.length, seen.join());
    t.go("/playlist/1");
    check("ушёл с главной → строка убрана сразу", !t.row());
    t.go("/");
    await until(() => t.row());
    check("вернулся → строка на месте", Boolean(t.row()));
    Array.from(t.row().querySelectorAll("button")).find((b) => b.textContent === "✕").click();
    t.go("/playlist/1"); t.go("/");
    await sleep(800);
    check("✕ скрывает строку насовсем", !t.row() && t.store["ge:rowEnabled_v2"] === "0");

    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
    process.exit(fail ? 1 : 0);
})();

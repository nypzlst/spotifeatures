// lyricsVisual.js: самопроверка «Оформление текста песен» — классы Spotify, на которых держится режим «Текст».
// Если рядом установлен Spotify (%APPDATA%\Spotify\Apps\xpui), сверяет их с его настоящим CSS —
// запускать после каждого обновления Spotify: npm test -- lyrics
// Usage: node lyrics_health.test.js <lyricsVisual.js> <sfCore.js>
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
const core = fs.readFileSync(process.argv[3], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const listSrc = src.match(/const LYRICS_CLASSES = \[([\s\S]*?)\n\s*\];/)[1];
const LISTED = Array.from(listSrc.matchAll(/cls: "([^"]+)"/g), (m) => m[1]);
// Классы старых версий Spotify: правила для них остались запасными и на новой версии ни к чему не цепляются
const LEGACY = new Set(["Zg6tXwNaAAopLykLK7Cw"]);

const filler = Array.from({ length: 260 }, (_, i) => `.fill${i}{color:red}`).join("");
const snapshot = `n.miniCssF=e=>""+(({1:"route-a",2:"route-b"})[e]||e)+".css";n.f.miniCss=function(e,t,o){if(d[e])t.push(d[e]);else 0!==d[e]&&({1:1,2:1})[e]&&t.push(d[e]=x(e))}`;
const spotifyFiles = (classes) => ({
    "xpui-snapshot.js": snapshot,
    "xpui-snapshot.css": filler + classes.map((c) => `.${c}{a:b}`).join(""),
    "route-a.css": ".a{a:b}",
    "route-b.css": ".b{a:b}",
});

// order: "core-first" | "core-last" — ядро может загрузиться и после расширения
function world({ files = spotifyFiles(LISTED), mode = null, order = "core-first", body = "", path: pathname = "/" } = {}) {
    const dom = new JSDOM(`<!doctype html><body><div class="Root__top-container"><div class="Root__main-view"></div>${body}</div></body>`,
        { runScripts: "outside-only", pretendToBeVisual: true, url: "https://xpui.app.spotify.com/" });
    const w = dom.window;
    const store = { "sf:lyricsVisualMode": mode };
    const notes = [];
    w.Spicetify = {
        Player: { data: { item: { uri: "spotify:track:a", name: "Alpha", artists: [{ name: "X" }], metadata: {} } }, addEventListener() {} },
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        Platform: { version: "1.3.14", History: { location: { pathname }, push() {}, listen() {} } },
        showNotification: (m) => notes.push(m),
    };
    w.HTMLCanvasElement.prototype.getContext = () => null;
    w.localStorage.setItem("sf:lyricsModernFlagsInit_v2", "1");
    w.fetch = async (url) => {
        const f = files[String(url).replace(/^\//, "")];
        return f == null ? { ok: false, text: async () => "" } : { ok: true, text: async () => f };
    };
    if (order === "core-first") { w.eval(core); w.eval(src); } else { w.eval(src); w.eval(core); }
    const result = async () => (await w.SFCore.health.run()).filter((r) => r.id === "lyricsLayout");
    return { w, d: w.document, notes, result };
}

(async () => {
    // 1. Список в расширении полный: новый хэшированный класс нельзя добавить мимо самопроверки
    const used = new Set(src.match(/\.[A-Za-z][A-Za-z0-9_-]{19}(?![\w-])/g)
        .map((c) => c.slice(1))
        .filter((c) => /[0-9]/.test(c) && /[A-Z]/.test(c) && /[a-z]/.test(c)));
    const unlisted = Array.from(used).filter((c) => !LISTED.includes(c) && !LEGACY.has(c));
    check("все хэшированные классы файла есть в LYRICS_CLASSES", used.size >= 9 && !unlisted.length, `${used.size} шт. ${unlisted.join(", ")}`);
    const unused = LISTED.filter((c) => src.split(c).length < 3);
    check("в LYRICS_CLASSES нет лишних", !unused.length, unused.join(", "));

    // 2. Всё на месте / переименована деталь / переименована основа
    let r = await world().result();
    check("все классы на месте → ok", r.length === 1 && r[0].status === "ok", JSON.stringify(r));
    r = await world({ files: spotifyFiles(LISTED.filter((c) => c !== "bYKUVT7r4f49BUfLyTHQ")) }).result();
    check("пропала деталь → предупреждение и понятно, что именно", r[0].status === "warn" && /1 из \d+/.test(r[0].detail) && r[0].detail.includes("строка перевода"), JSON.stringify(r));
    r = await world({ files: spotifyFiles(LISTED.filter((c) => c !== "SOT5gG00YqnGQ4uR7PwQ")) }).result();
    check("пропала активная строка → не работает", r[0].status === "fail" && r[0].detail.includes("активная строка"), JSON.stringify(r));

    // 3. Без ложных тревог
    r = await world({ files: {} }).result();
    check("стили Spotify не прочитались → не проверено, а не поломка", r[0].status === "skip", JSON.stringify(r));
    r = await world({ files: spotifyFiles([]), mode: "classic" }).result();
    check("стиль «Классика» → проверка не нужна", r[0].status === "skip", JSON.stringify(r));
    r = await world({ order: "core-last" }).result();
    check("ядро загрузилось позже расширения → проверка всё равно есть", r.length === 1 && r[0].status === "ok", JSON.stringify(r));

    // 4. Текст открыт: слова есть, а строк с нашим классом нет
    const cinema = (line) => `<div class="Root__cinema-view"><div>${line}</div></div>`;
    const broken = world({ body: cinema('<div class="NEWCLASS"><div class="lyrics-lyricsContent-text">la</div></div>') });
    await sleep(20);
    const live = broken.w.SFCore.health.list().find((x) => x.id === "lyricsLayout");
    check("сменилась вёрстка строк → сообщаем сразу", live?.status === "fail" && broken.notes.some((n) => n.includes("Оформление текста песен")), JSON.stringify({ live, notes: broken.notes }));
    r = await broken.result();
    check("…и повторная самопроверка не прячет поломку", r[0].status === "fail", JSON.stringify(r));
    const fine = world({ body: cinema('<div class="J4_kkGYm5hjbZlztykxr"><div class="lyrics-lyricsContent-text">la</div></div>') });
    await sleep(20);
    check("обычный текст → тишина", !fine.notes.length && !fine.w.SFCore.health.list().some((x) => x.id === "lyricsLayout"), JSON.stringify(fine.notes));
    const empty = world({ body: cinema("<p>обложка</p>") });
    await sleep(20);
    check("текста нет → тишина", !empty.notes.length, JSON.stringify(empty.notes));

    // 5. Настоящий Spotify на этой машине (на CI пропускается)
    const xpui = process.env.APPDATA ? path.join(process.env.APPDATA, "Spotify", "Apps", "xpui") : "";
    if (xpui && fs.existsSync(path.join(xpui, "xpui-snapshot.js"))) {
        const real = {};
        for (const f of fs.readdirSync(xpui)) if (f.endsWith(".css") || f === "xpui-snapshot.js") real[f] = fs.readFileSync(path.join(xpui, f), "utf8");
        r = await world({ files: real }).result();
        check(`все классы режима «Текст» есть в установленном Spotify (${LISTED.length} шт.)`, r[0].status === "ok", JSON.stringify(r));
    } else {
        console.log("SKIP  сверка с установленным Spotify — нет %APPDATA%\\Spotify\\Apps\\xpui");
    }

    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
    process.exit(fail ? 1 : 0);
})();

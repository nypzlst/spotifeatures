// Theme Studio: «сторож» классов Spotify (SFCore.css.missingClasses + проверка «Слои темы»).
// Если рядом установлен Spotify (%APPDATA%\Spotify\Apps\xpui), дополнительно сверяет ВСЕ классы
// из правил темы с его настоящим CSS — запускать после каждого обновления Spotify: npm test -- theme
// Usage: node theme_layers.test.js <themeStudio.js> <sfCore.js>
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
const theme = fs.readFileSync(process.argv[2], "utf8");
const core = fs.readFileSync(process.argv[3], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };

// CSS темы прямо из исходника: style.textContent = `...`; внутри injectGlobalThemeStyles
const themeCss = (() => {
    const start = theme.indexOf('style.id = "sf-theme-studio-styles"');
    const open = theme.indexOf("`", start);
    const close = theme.indexOf("`;", open + 1);
    return theme.slice(open + 1, close);
})();
check("CSS темы извлечён из исходника", themeCss.length > 5000 && themeCss.includes("data-sf-theme-active"));

// files: { "xpui-snapshot.js": "...", "name.css": "..." } — что отдаёт fetch("/…")
function world(files) {
    const dom = new JSDOM(`<!doctype html><body></body>`, { runScripts: "outside-only" });
    const w = dom.window;
    w.Spicetify = { LocalStorage: { get: () => null, set() {} } }; // без Platform: авто-проверка не стартует
    w.fetchCalls = 0;
    w.fetch = async (url) => {
        w.fetchCalls++;
        const f = files[String(url).replace(/^\//, "")];
        return f == null ? { ok: false, text: async () => "" } : { ok: true, text: async () => f };
    };
    w.eval(core);
    return w;
}
const filler = Array.from({ length: 260 }, (_, i) => `.fill${i}{color:red}`).join("");
// Рантайм webpack как в Spotify 1.3.14: чанки с CSS + имена файлов (у 1942 имени нет -> 1942.css)
const snapshot = `n.miniCssF=e=>""+(({1367:"route-a",9602:"dwp-dodo"})[e]||e)+".css";` +
    `n.f.miniCss=function(e,t,o){if(d[e])t.push(d[e]);else 0!==d[e]&&({1367:1,1942:1,9602:1})[e]&&t.push(d[e]=x(e))}`;

(async () => {
    // 1. Читает ВСЕ CSS из карты webpack, включая ленивые и безымянные чанки
    const files = {
        "xpui-snapshot.js": snapshot,
        "xpui-snapshot.css": filler + ".base-one{a:b}",
        "route-a.css": ".alive-one{color:red}",
        "1942.css": "@media (min-width:1px){.alive-two{color:blue}} @container x (width>0){.in-container{a:b}}",
        "dwp-dodo.css": ".lazy-dodo{a:b}",
    };
    const w = world(files);
    const set = await w.SFCore.css.spotifyClasses();
    check("читает основной CSS", set.has("base-one"));
    check("читает ленивый CSS с именем (route-a.css)", set.has("alive-one"));
    check("читает безымянный чанк как 1942.css", set.has("alive-two") && set.has("in-container"));
    const calls = w.fetchCalls;
    await w.SFCore.css.spotifyClasses();
    check("результат кэшируется", w.fetchCalls === calls, `${calls} -> ${w.fetchCalls}`);

    const css = `html[data-sf-theme-active="true"] .alive-one, html[data-sf-theme-active="true"] .dead-one { x:1 }
                 html[data-sf-theme-active="true"] .alive-two .sf-own { x:1 }
                 html[data-sf-theme-active="true"] .lazy-dodo { x:1 }
                 .not-scoped { x:1 }`;
    const r = await w.SFCore.css.missingClasses(css, { scope: "data-sf-theme-active" });
    check("находит класс, которого нет у Spotify", r && r.missing.length === 1 && r.missing[0] === "dead-one", JSON.stringify(r));
    check("свои sf-* и селекторы вне scope не считает", r && r.total === 4, JSON.stringify(r));

    // 2. Стили не прочитались — никаких выводов (null), и следующая попытка снова идёт в сеть
    const w3 = world({});
    check("без стилей Spotify возвращает null", (await w3.SFCore.css.missingClasses(css, { scope: "data-sf-theme-active" })) === null);
    const c3 = w3.fetchCalls;
    await w3.SFCore.css.missingClasses(css, {});
    check("после неудачи пробует снова", w3.fetchCalls > c3);

    // 3. register: своя проверка попадает в самопроверку, повторная с тем же id заменяет
    const w4 = world(files);
    w4.SFCore.health.register({ id: "x-test", label: "X", features: "", run: async () => ["warn", "detail"] });
    w4.SFCore.health.register({ id: "x-test", label: "X2", features: "", run: async () => ["ok", ""] });
    const list = await w4.SFCore.health.run();
    const mine = list.filter((x) => x.id === "x-test");
    check("register добавляет проверку и заменяет по id", mine.length === 1 && mine[0].label === "X2" && mine[0].status === "ok", JSON.stringify(mine));
    const rc = await w.SFCore.css.missingClasses("/* see .dead-in-comment.js */ html[data-sf-theme-active] .alive-one{a:1}", { scope: "data-sf-theme-active" });
    check("комментарии в CSS не считаются селекторами", rc && rc.missing.length === 0 && rc.total === 1, JSON.stringify(rc));
    check("themeStudio регистрирует проверку theme-layers", /health\.register\(\{\s*id: "theme-layers"/.test(theme));

    // 4. Настоящий Spotify на этой машине (локально; на CI пропускается)
    const xpui = process.env.APPDATA ? path.join(process.env.APPDATA, "Spotify", "Apps", "xpui") : "";
    if (xpui && fs.existsSync(path.join(xpui, "xpui-snapshot.js"))) {
        const real = {};
        for (const f of fs.readdirSync(xpui)) if (f.endsWith(".css") || f === "xpui-snapshot.js") real[f] = fs.readFileSync(path.join(xpui, f), "utf8");
        const wr = world(real);
        const jsOnly = new RegExp(theme.match(/THEME_JS_ONLY_CLASSES = \/(.+)\/;/)[1]);
        const rr = await wr.SFCore.css.missingClasses(themeCss, { scope: "data-sf-theme-active", ignore: jsOnly });
        check(`все классы темы есть в CSS установленного Spotify (${rr ? rr.total : "?"} шт.)`, rr && rr.missing.length === 0, rr ? rr.missing.join(", ") : "стили не прочитались");
        const has = await wr.SFCore.css.spotifyClasses();
        check("ленивый CSS плейлиста (venMPE3…, 1942.css) найден", has.has("venMPE3QitySGonlITLf") && has.has("playlist-playlist-actionBarBackground-background"));
    } else {
        console.log("SKIP  сверка с установленным Spotify — нет %APPDATA%\\Spotify\\Apps\\xpui");
    }
    process.exit(fail ? 1 : 0);
})();

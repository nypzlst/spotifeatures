// Transparent window controls in themeStudio.js (+ acquire from My Wave)
const fs = require("fs");
const { JSDOM } = require("jsdom");
const theme = fs.readFileSync(process.argv[2], "utf8");
const wave = fs.readFileSync(process.argv[3], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function setup(themeEnabled) {
    const dom = new JSDOM("<!doctype html><head></head><body></body>", { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window;
    w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (/^create/.test(k) ? () => ({ addColorStop() {} }) : () => {}) });
    const log = { vis: [], states: [], close: 0, winState: 1 };
    const store = { "sf:themeStudioSettings_v1": JSON.stringify({ enabled: themeEnabled }) };
    w.indexedDB = undefined;
    w.Spicetify = {
        Player: { data: {}, isPlaying: () => false, addEventListener() {}, removeEventListener() {} },
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        PopupModal: { display() {}, hide() {} }, Topbar: { Button: function () {} }, Menu: { Item: function () { this.register = () => {}; } },
        Keyboard: { registerShortcut() {} }, showNotification() {}, CosmosAsync: {},
        Platform: {
            PlaylistAPI: {}, PlayerAPI: {}, LibraryAPI: {}, History: { listen() {}, location: { pathname: "/" } },
            NativeAPI: { setWindowButtonsVisibility: async (v) => { log.vis.push(v); } },
            FocusMainWindowAPI: { _windowStateClient: {
                setWindowState: async (r) => { log.states.push(r.state); if (r.state !== 3) log.winState = r.state; },
                getWindowState: async () => ({ state: log.winState }),
                closeWindow: async () => { log.close++; },
            } },
        },
    };
    w.requestAnimationFrame = (f) => setTimeout(f, 50); w.cancelAnimationFrame = clearTimeout;
    w.eval(theme);
    w.eval(require("fs").readFileSync(require("path").join(__dirname, "..", "extension", "sfCore.js"),"utf8")); w.eval(wave);
    return { w, log };
}
const btn = (w, cls) => w.document.querySelector(`#sf-window-controls .${cls}`);
(async () => {
    {
        const { w, log } = setup(true);
        await sleep(60);
        check("theme on: native buttons hidden", log.vis[log.vis.length - 1] === false, JSON.stringify(log.vis));
        check("theme on: own 3 transparent buttons", w.document.querySelectorAll("#sf-window-controls button").length === 3);
        const css = w.document.getElementById("sf-window-controls-css").textContent;
        check("buttons have transparent background", /#sf-window-controls button \{[^}]*background: transparent/.test(css));
        // Нативные зоны клика остаются: 3 × 54×64 px страницы от правого края — наши кнопки должны совпадать
        check("buttons match native hit zones (54×64 each)", /#sf-window-controls button \{[^}]*width: 54px;[^}]*height: 64px;/.test(css), (css.match(/#sf-window-controls button \{[^}]*\}/) || [""])[0].slice(0, 80));
        const box = w.document.getElementById("sf-window-controls");
        check("controls pinned to the top-right corner", /#sf-window-controls \{[^}]*top: 0;[^}]*right: 0;/.test(css) && box.children.length === 3);
        btn(w, "sf-wc-min").click(); await sleep(10);
        check("minimize → state 3", log.states[0] === 3);
        btn(w, "sf-wc-max").click(); await sleep(200);
        check("maximize → state 2 and icon becomes restore", log.states[1] === 2 && btn(w, "sf-wc-max").textContent === "\uE923");
        btn(w, "sf-wc-max").click(); await sleep(200);
        check("second click → back to normal (1)", log.states[2] === 1);
        btn(w, "sf-wc-close").click(); await sleep(10);
        check("close → closeWindow", log.close === 1);
        await w.Spicetify.Platform.NativeAPI.setWindowButtonsVisibility(true); // Spotify after cinema exit
        check("Spotify can't bring native buttons back while ours are on", log.vis[log.vis.length - 1] === false);
    }
    {
        const { w, log } = setup(false);
        await sleep(60);
        check("theme off: native buttons untouched", log.vis.length === 0 && !w.document.getElementById("sf-window-controls"));
        w.__sfMyWave.open(); await sleep(20);
        check("My Wave open (no theme): own buttons shown, native hidden", !!w.document.getElementById("sf-window-controls") && log.vis[log.vis.length - 1] === false);
        [...w.document.querySelectorAll("#sf-mywave-overlay button")].find((b) => b.textContent.includes("Свернуть")).click(); await sleep(20);
        check("My Wave closed: native buttons restored", !w.document.getElementById("sf-window-controls") && log.vis[log.vis.length - 1] === true);
        check("no black strip in My Wave anymore", !/sf-mw-titlebar/.test(wave));
    }
    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED"); process.exit(fail ? 1 : 0);
})();

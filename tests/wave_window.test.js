// Окно «Моей волны» — отдельный файл (myWaveUi.js): порядок загрузки и работа без него.
// Запуск: node wave_window.test.js <myWave.js> <myWaveUi.js>
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
const wave = fs.readFileSync(process.argv[2], "utf8"), ui = fs.readFileSync(process.argv[3], "utf8");
const core = fs.readFileSync(path.join(__dirname, "..", "extension", "sfCore.js"), "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };

function boot(files) {
    const w = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", pretendToBeVisual: true }).window;
    w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (/^create/.test(k) ? () => ({ addColorStop() {} }) : () => {}) });
    const store = {}, ev = {}, notes = [];
    w.Spicetify = {
        Player: { data: { item: { uri: "spotify:track:a", name: "A" } }, isPlaying: () => true, getProgress: () => 1000, getDuration: () => 200000, getVolume: () => 0.5, getMute: () => false, addEventListener: (e, f) => (ev[e] = ev[e] || []).push(f), removeEventListener() {} },
        Platform: { PlaylistAPI: {}, PlayerAPI: {}, LibraryAPI: { contains: async () => [false] } }, CosmosAsync: {},
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        Topbar: { Button: function () {} }, Menu: { Item: function () { this.register = () => {}; } }, showNotification: (t) => notes.push(t),
    };
    w.eval(core);
    for (const f of files) w.eval(f);
    const fire = (e) => (ev[e] || []).forEach((f) => f({}));
    return { w, notes, fire, root: () => w.document.getElementById("sf-mywave-overlay") };
}

// Spotify грузит расширения по отдельности: окно может прийти и раньше волны, и позже
for (const [name, files] of [["before", [ui, wave]], ["after", [wave, ui]]]) {
    const t = boot(files);
    t.w.__sfMyWave.open();
    check(`the window opens when its file is loaded ${name} the wave`, Boolean(t.root()) && !t.notes.length, t.notes.join());
    const status = () => t.root().querySelector(".sf-mw-super").getAttribute("aria-checked");
    t.w.__sfMyWave.state.settings.engine = "super";
    t.fire("onplaypause");
    check("…and follows the wave", status() === "true");
    t.w.__sfMyWave.open();
    check("opening twice keeps one window", t.w.document.querySelectorAll("#sf-mywave-overlay").length === 1);
}
{
    const t = boot([wave]);
    t.fire("onplaypause"); t.fire("songchange");
    check("without the window file the wave still loads", Boolean(t.w.__sfMyWave.start));
    t.w.__sfMyWave.open();
    check("…and opening says what to do", !t.root() && /install\.bat/.test(t.notes.join()), t.notes.join());
}
// Окно получает от волны ровно то, что просит
const asked = ui.match(/const \{([\s\S]*?)\} = wave;/)[1].match(/\w+/g).sort().join();
const given = wave.match(/window\.SFWaveUi\(\{([\s\S]*?)\}\)/)[1].match(/\w+/g).sort().join();
check("the wave gives the window everything it asks for", asked === given);
console.log(fail ? `\n${fail} FAILED` : "\nall passed");
process.exit(fail ? 1 : 0);

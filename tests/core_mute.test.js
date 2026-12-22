// sfCore.js: setMute/toggleMute работают и там, где Spicetify кликает по исчезнувшей кнопке.
// Если рядом установлен Spotify, проверяет, что нынешняя кнопка звука в нём есть: npm test -- mute
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const NOW = '<button data-testid="volume-bar-toggle-mute-button"></button>';
const OLD = '<button class="volume-bar__icon-button"></button>';

function world(html, volume = 0.6) {
    const dom = new JSDOM(`<!doctype html><body>${html}</body>`, { runScripts: "outside-only" });
    const w = dom.window;
    const p = { volume, before: volume, clicks: 0 };
    w.document.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
        p.clicks++;
        if (p.volume) { p.before = p.volume; p.volume = 0; } else p.volume = p.before;
    }));
    // так это устроено в spicetifyWrapper.js 2.46.7
    const P = {
        getVolume: () => p.volume,
        setVolume: (v) => { p.volume = v; },
        getMute: () => P.getVolume() === 0,
        setMute: (e) => { if (e !== P.getMute()) w.document.querySelector(".volume-bar__icon-button")?.click(); },
        toggleMute: () => P.setMute(!P.getMute()),
    };
    w.Spicetify = { Player: P, LocalStorage: { get: () => null, set() {} } };
    w.eval(src);
    return { w, p, P };
}

let t = world(NOW);
t.P.toggleMute();
check("toggleMute выключает звук через нынешнюю кнопку", t.p.volume === 0 && t.p.clicks === 1);
t.P.setMute(true);
check("уже выключен → второй клик не включает обратно", t.p.volume === 0 && t.p.clicks === 1);
t.P.toggleMute();
check("toggleMute возвращает прежнюю громкость", t.p.volume === 0.6 && t.p.clicks === 2);

t = world(OLD);
t.P.toggleMute();
check("старый Spotify: работает родной способ, клик один", t.p.volume === 0 && t.p.clicks === 1);

t = world("");
t.P.toggleMute();
const off = t.p.volume;
t.P.toggleMute();
check("кнопки нет совсем → через громкость и обратно", off === 0 && t.p.volume === 0.6, `${off} → ${t.p.volume}`);
t = world(NOW.replace("<button", "<button disabled"), 0);
t.w.__sfVolumeSaver = { getSaved: () => ({ volume: 0.35 }) };
t.P.setMute(false);
check("запустились без звука → громкость из Volume Saver", t.p.volume === 0.35, String(t.p.volume));

// Кнопки нет, а громкость только что поменяли: Spotify ещё отдаёт старую (100%), но MuteHelper узнает новую
t = world("", 1);
const jobs = [];
const mh = {
    behind: 0.35, muted: false,
    onVolumeChange(v) { if (v) mh.behind = v; mh.muted = v === 0; },
    mute() { if (!mh.muted) { mh.muted = true; mh.behind = t.p.volume; t.P.setVolume(0); } },
    unmute() { if (mh.muted) { mh.muted = false; t.P.setVolume(mh.behind); } },
};
const flush = () => { while (jobs.length) jobs.shift()(); };
t.P.setVolume = (v) => jobs.push(() => { t.p.volume = v; mh.onVolumeChange(v); });
t.w.Spicetify.Platform = { PlaybackAPI: { getMuteHelper: () => mh } };
t.P.setVolume(0.8);
t.P.setMute(true);
flush();
const quiet = t.p.volume;
t.P.setMute(false);
flush();
check("кнопки нет, громкость только что изменилась → возвращаются 80%, а не 100%", quiet === 0 && t.p.volume === 0.8, `${quiet} → ${t.p.volume}`);

const xpui = process.env.APPDATA ? path.join(process.env.APPDATA, "Spotify", "Apps", "xpui") : "";
if (xpui && fs.existsSync(path.join(xpui, "xpui-snapshot.js"))) {
    const has = fs.readdirSync(xpui).some((f) => f.endsWith(".js") && /volume-bar-toggle-mute-button|volume-bar__icon-button/.test(fs.readFileSync(path.join(xpui, f), "utf8")));
    check("кнопка звука есть в установленном Spotify", has);
    const mod = path.join(xpui, "xpui-modules.js");
    const js = fs.existsSync(mod) ? fs.readFileSync(mod, "utf8") : "";
    check("MuteHelper есть в установленном Spotify", /getMuteHelper\(\)\{/.test(js) && /onVolumeChange\(\w+\)\{0!==/.test(js) && /async unmute\(\)\{/.test(js));
} else {
    console.log("SKIP  сверка с установленным Spotify — нет %APPDATA%\\Spotify\\Apps\\xpui");
}
console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
process.exit(fail ? 1 : 0);

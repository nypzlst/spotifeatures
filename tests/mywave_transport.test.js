// Seek + volume controls (Experimental only)
const fs = require("fs");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
    const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window;
    w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (/^create/.test(k) ? () => ({ addColorStop() {} }) : () => {}) });
    let frames = 0;
    const pl = { pos: 65000, dur: 200000, vol: 0.6, muted: false, seeks: [], toggles: 0 };
    const store = {};
    w.Spicetify = {
        Player: {
            data: { item: { uri: "spotify:track:a", name: "A" } }, isPlaying: () => true,
            getProgress: () => pl.pos, getDuration: () => pl.dur, seek: (ms) => { pl.seeks.push(ms); if (pl.lag) setTimeout(() => { pl.pos = ms; }, pl.lag); else pl.pos = ms; },
            getVolume: () => pl.vol, setVolume: (v) => { pl.vol = v; }, getMute: () => pl.muted, toggleMute: () => { pl.muted = !pl.muted; pl.toggles++; },
            addEventListener() {}, removeEventListener() {},
        },
        Platform: { PlaylistAPI: {}, PlayerAPI: {}, LibraryAPI: {} }, CosmosAsync: {},
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        Topbar: { Button: function () {} }, Menu: { Item: function () { this.register = () => {}; } }, showNotification() {},
    };
    w.requestAnimationFrame = (f) => { frames++; return setTimeout(f, 20); }; w.cancelAnimationFrame = clearTimeout;
    w.eval(require("fs").readFileSync(require("path").join(__dirname, "..", "extension", "sfCore.js"),"utf8")); w.eval(src);
    w.__sfMyWave.open(); await sleep(30);
    const q = (sel) => w.document.querySelector(sel);
    await sleep(300);
    check("seek and volume always shown", q(".sf-mw-transport").style.display === "" && q(".sf-mw-vol").style.display === "");
    const times = [...w.document.querySelectorAll(".sf-mw-seek .sf-mw-time")].map((e) => e.textContent);
    check("time shows position / duration", times[0] === "1:05" && times[1] === "3:20", times.join(" / "));
    check("seek bar at 32.5%", q(".sf-mw-seek .sf-mw-range").value === "325");
    const seek = q(".sf-mw-seek .sf-mw-range");
    seek.value = "500"; seek.dispatchEvent(new w.Event("input")); seek.dispatchEvent(new w.Event("change"));
    check("dragging seek → Player.seek(100000)", pl.seeks[0] === 100000, JSON.stringify(pl.seeks));
    check("the same place is not sent twice on release", pl.seeks.length === 1, JSON.stringify(pl.seeks));

    // ---- нажатие перематывает сразу, перетаскивание — когда ползунок замер
    const step = (v) => { seek.value = String(v); seek.dispatchEvent(new w.Event("input")); };
    const time = () => q(".sf-mw-seek .sf-mw-time").textContent;
    pl.seeks.length = 0; pl.lag = 900;
    seek.dispatchEvent(new w.Event("pointerdown"));
    step(200);
    check("press seeks at once, before release", pl.seeks.join() === "40000", pl.seeks.join());
    for (let v = 210; v <= 300; v += 10) step(v);
    check("no seeks while the slider is moving", pl.seeks.length === 1, pl.seeks.join());
    await sleep(200);
    check("a rested slider seeks without release", pl.seeks.join() === "40000,60000", pl.seeks.join());
    step(700);
    w.dispatchEvent(new w.Event("pointerup")); seek.dispatchEvent(new w.Event("change"));
    check("release seeks to the final place at once", pl.seeks.join() === "40000,60000,140000", pl.seeks.join());
    const seen = [];
    for (let i = 0; i < 8; i++) { await sleep(150); seen.push(time()); }
    check("slider stays at the new place while Spotify catches up", seen.every((x) => /^2:2\d$/.test(x)), seen.join(" "));
    check("nothing is sent after release", pl.seeks.length === 3, pl.seeks.join());
    seek.dispatchEvent(new w.Event("pointerdown")); w.dispatchEvent(new w.Event("pointerup"));
    await sleep(200);
    check("a press without moving seeks nothing", pl.seeks.length === 3, pl.seeks.join());
    pl.lag = 0;

    // ---- анимация
    const viz = (id) => q(`.sf-mw-viz-btn[data-val="${id}"]`);
    check("animation is off by default, fullscreen button hidden", viz("off").classList.contains("active") && q(".sf-mw-viz-btn.fs").style.display === "none");
    let f0 = frames; await sleep(200);
    check("nothing is redrawn while it is off", frames === f0, `${frames - f0} frames`);
    w.document.querySelector('.sf-mw-mood[data-val="rave"]').click(); await sleep(200);
    check("another preset repaints the still orb once", frames === f0 + 1, `${frames - f0} frames`);
    viz("particles").click(); f0 = frames; await sleep(200);
    check("choosing a style starts the animation", frames - f0 >= 3 && q(".sf-mw-viz-btn.fs").style.display === "", `${frames - f0} frames`);
    viz("off").click(); await sleep(60); f0 = frames; await sleep(200);
    check("and «Выкл» stops it", frames === f0, `${frames - f0} frames`);
    check("the choice is saved", JSON.parse(store["sf:myWaveSettings_v1"]).visualizer === "off");

    const vol = q(".sf-mw-vol .sf-mw-range");
    check("volume slider shows 60%", vol.value === "60" && q(".sf-mw-time.vol").textContent === "60%");
    vol.value = "25"; vol.dispatchEvent(new w.Event("input")); vol.dispatchEvent(new w.Event("change"));
    check("volume slider → setVolume(0.25)", Math.abs(pl.vol - 0.25) < 1e-9);
    q(".sf-mw-vol").dispatchEvent(new w.WheelEvent("wheel", { deltaY: -100, cancelable: true }));
    check("wheel up → +5%", Math.abs(pl.vol - 0.3) < 1e-9, String(pl.vol));
    q(".sf-mw-mute").click(); await sleep(350);
    check("mute toggles and slider shows 0%", pl.toggles === 1 && vol.value === "0" && q(".sf-mw-mute").dataset.icon === "off");
    pl.pos = 120000; await sleep(1000);
    check("position keeps updating", w.document.querySelector(".sf-mw-seek .sf-mw-time").textContent === "2:00");
    [...w.document.querySelectorAll("#sf-mywave-overlay button")].find((b) => b.textContent.includes("Свернуть")).click();
    const before = pl.seeks.length; await sleep(400);
    check("overlay closed: no errors, timer stopped", !q("#sf-mywave-overlay") && pl.seeks.length === before);
    // старые настройки: анимация гаснет один раз, новый выбор остаётся
    const boot = (saved) => {
        store["sf:myWaveSettings_v1"] = JSON.stringify(saved);
        w.__sfMyWave = undefined; w.eval(src);
        return w.__sfMyWave.state.settings;
    };
    const old = boot({ mood: "chill", visualizer: "particles" });
    check("old settings: animation goes off, the rest is kept", old.visualizer === "off" && old.mood === "chill", old.visualizer);
    check("a style chosen after that is kept", boot({ ...old, visualizer: "rings" }).visualizer === "rings");
    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED"); process.exit(fail ? 1 : 0);
})();

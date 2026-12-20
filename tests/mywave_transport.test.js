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
    const pl = { pos: 65000, dur: 200000, vol: 0.6, muted: false, seeks: [], toggles: 0 };
    const store = {};
    w.Spicetify = {
        Player: {
            data: { item: { uri: "spotify:track:a", name: "A" } }, isPlaying: () => true,
            getProgress: () => pl.pos, getDuration: () => pl.dur, seek: (ms) => { pl.seeks.push(ms); pl.pos = ms; },
            getVolume: () => pl.vol, setVolume: (v) => { pl.vol = v; }, getMute: () => pl.muted, toggleMute: () => { pl.muted = !pl.muted; pl.toggles++; },
            addEventListener() {}, removeEventListener() {},
        },
        Platform: { PlaylistAPI: {}, PlayerAPI: {}, LibraryAPI: {} }, CosmosAsync: {},
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        Topbar: { Button: function () {} }, Menu: { Item: function () { this.register = () => {}; } }, showNotification() {},
    };
    w.requestAnimationFrame = (f) => setTimeout(f, 50); w.cancelAnimationFrame = clearTimeout;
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
    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED"); process.exit(fail ? 1 : 0);
})();

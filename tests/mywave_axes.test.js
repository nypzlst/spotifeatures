// Checks the split Duration / Sound / Vibe cards and old-setting migration
const fs = require("fs");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
function setup(store) {
    const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window;
    w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (k === "createRadialGradient" || k === "createLinearGradient" ? () => ({ addColorStop() {} }) : () => {}) });
    w.Spicetify = { Player: { data: {}, isPlaying: () => false, addEventListener() {}, removeEventListener() {} }, Platform: { PlaylistAPI: {}, PlayerAPI: {}, LibraryAPI: {} }, CosmosAsync: {},
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } }, Topbar: { Button: function () {} }, Menu: { Item: function () { this.register = () => {}; } }, showNotification() {} };
    w.requestAnimationFrame = (f) => setTimeout(f, 50); w.cancelAnimationFrame = clearTimeout;
    w.eval(require("fs").readFileSync(require("path").join(__dirname, "..", "extension", "sfCore.js"),"utf8")); w.eval(src);
    return w;
}
const key = src.match(/SETTINGS_KEY\s*=\s*"([^"]+)"/)[1];
const w = setup({ [key]: JSON.stringify({ texture: "bass", mood: "chill" }) });
const st = w.__sfMyWave.state.settings;
check("old texture=bass migrated to sound=bass", st.sound === "bass" && st.duration === "any" && !("texture" in st), JSON.stringify({ sound: st.sound, duration: st.duration }));
w.__sfMyWave.open();
const titles = [...w.document.querySelectorAll(".sf-mw-card-title")].map((e) => e.textContent);
check("separate Длительность / Звучание / Вайб трека cards", ["Длительность", "Звучание", "Вайб трека"].every((t) => titles.includes(t)) && !titles.includes("Длительность и звучание"), titles.join(" | "));
const card = (t) => [...w.document.querySelectorAll(".sf-mw-card")].find((c) => c.querySelector(".sf-mw-card-title").textContent === t);
check("Звучание has 7 options", card("Звучание").querySelectorAll(".sf-mw-pill").length === 7);
check("Темп has 6 options", card("Темп (BPM)").querySelectorAll(".sf-mw-pill").length === 6);
const epic = [...card("Длительность").querySelectorAll(".sf-mw-pill")].find((b) => b.textContent.includes("6+"));
epic.click();
check("clicking duration pill updates only duration", st.duration === "epic" && st.sound === "bass" && card("Длительность").querySelector(".active") === epic);
console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED"); process.exit(fail ? 1 : 0);

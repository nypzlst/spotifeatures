// Harness: extracts fadeVolumeTo + switchMusicForPhase from focusDj.js and runs them with stubs;
// then loads the whole extension in jsdom and clicks the timer buttons inside its window.
// Usage: node focusdj.test.js <path-to-focusDj.js>
const fs = require("fs");
const { JSDOM } = require("jsdom");
const { createPopupModal } = require("./popup_modal_mock");
const src = fs.readFileSync(process.argv[2], "utf8");
const start = src.indexOf("    async function fadeVolumeTo(");
const end = src.indexOf("    function startPomodoroSession(");
if (start < 0 || end < 0) throw new Error("functions not found");
const body = src.slice(start, end);

let failures = 0;
const check = (name, cond, extra = "") => {
    console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
    if (!cond) failures++;
};

async function scenario(userVolume, source) {
    const log = [];
    let vol = userVolume;
    let playing = true;
    const Spicetify = {
        Player: {
            getVolume: () => vol,
            setVolume: (v) => { vol = v; log.push(v); },
            isPlaying: () => playing,
            pause: () => { playing = false; },
            playUri: async () => {},
            setShuffle: () => {},
            data: {},
            getProgress: () => 0,
        },
        Platform: {},
    };
    const factory = new Function(
        "Spicetify", "window",
        `let isCrossfading = false; let baselineVolume = 0.75; const phaseResumeMemory = {};
         const PAUSE_ON_BREAK = "__pause__";
         const sleep = () => Promise.resolve();
         const loadSettings = () => ({ smoothFade: true, soundChime: false, enableShuffle: false, focusSource: ${JSON.stringify(source)}, breakSource: ${JSON.stringify(source)} });
         const playGentlePhaseChime = () => {};
         const saveCurrentPlaybackToPhaseMemory = () => {};
         const resolveSourceToPlaylistUri = async (s) => "spotify:playlist:X";
         ${body}
         return switchMusicForPhase;`
    );
    const switchMusicForPhase = factory(Spicetify, {});
    await switchMusicForPhase("break", "focus");
    return { max: Math.max(...log), final: vol };
}

// Окно фокус-диджея (Spicetify.PopupModal, мок как настоящий): кнопки таймера внутри окна не должны его закрывать
async function modalScenario() {
    const dom = new JSDOM("<!doctype html><head></head><body></body>", { runScripts: "outside-only" });
    const w = dom.window;
    const modal = createPopupModal(w);
    const played = [];
    const store = {
        "sf:focusDjSettings_v1": JSON.stringify({
            focusMinutes: 25, breakMinutes: 5, focusSource: "spotify:playlist:F", breakSource: "spotify:playlist:B",
            smoothFade: false, soundChime: false, enableShuffle: false,
        }),
    };
    w.SFCore = { gql: { searchPlaylists: async () => [] } };
    w.Spicetify = {
        Player: {
            data: {}, getVolume: () => 0.5, setVolume() {}, isPlaying: () => true, pause() {}, setShuffle() {},
            getProgress: () => 0, playUri: async (uri) => { played.push(uri); },
        },
        Platform: { RootlistAPI: { getContents: async () => ({ items: [] }) }, PlayerAPI: {} },
        PopupModal: modal.api,
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        GraphQL: {},
        Topbar: { Button: function () {} },
        showNotification() {},
    };
    w.eval(src);
    await (w.__sfHub || []).find((x) => x.id === "focus").open();
    const root = modal.main();
    check("Focus DJ: окно открыто", modal.isOpen() && /Фокус-диджей/.test(modal.title));
    const shown = () => [...root.querySelectorAll(".sf-fdj-controls button")].filter((b) => b.style.display !== "none");
    const labels = () => shown().map((b) => b.textContent).join(" | ");
    const press = async (text) => {
        const b = shown().find((x) => x.textContent.includes(text));
        if (!b) return false;
        b.click();
        await modal.settle();
        return true;
    };
    const clock = () => root.querySelector(".sf-fdj-clock").textContent;

    check("до запуска: одна кнопка «Начать фокус»", labels() === "▶ Начать фокус", labels());
    await press("Начать фокус");
    check("«Начать фокус» не закрывает окно", modal.isOpen() && modal.hidden === 0, `hidden=${modal.hidden}`);
    check("фокус запущен: пауза / к перерыву / стоп, музыка фокуса", labels() === "⏸ Пауза | ☕ К перерыву | ⏹ Стоп" && clock() === "25:00" && played.join() === "spotify:playlist:F", `${labels()} · ${clock()} · ${played.join()}`);
    await press("Пауза");
    check("«Пауза» не закрывает окно", modal.isOpen() && modal.hidden === 0, `hidden=${modal.hidden}`);
    check("на паузе: кнопка «Продолжить»", labels().startsWith("▶ Продолжить") && /На паузе/.test(root.textContent), labels());
    await press("Продолжить");
    check("«Продолжить» не закрывает окно, снова «Пауза»", modal.isOpen() && modal.hidden === 0 && labels().startsWith("⏸ Пауза"), labels());
    await press("К перерыву");
    check("«К перерыву» не закрывает окно", modal.isOpen() && modal.hidden === 0, `hidden=${modal.hidden}`);
    check("перерыв: часы 05:00, кнопка «К фокусу», музыка перерыва", clock() === "05:00" && labels().includes("🎯 К фокусу") && played[1] === "spotify:playlist:B", `${labels()} · ${clock()} · ${played.join()}`);
    await press("Стоп");
    check("«Стоп» не закрывает окно", modal.isOpen() && modal.hidden === 0, `hidden=${modal.hidden}`);
    check("остановлен: снова только «Начать фокус»", labels() === "▶ Начать фокус" && clock() === "25:00", `${labels()} · ${clock()}`);
    const before = { open: modal.isOpen(), hidden: modal.hidden };
    root.querySelector(".sf-fdj-presets button").click(); // 25 / 5: перерисовывает часы, сам чип остаётся
    await modal.settle();
    check("пресет времени не закрывает окно", modal.isOpen() === before.open && modal.hidden === before.hidden);
}

(async () => {
    for (const v of [0.05, 0.02, 0.0, 0.3]) {
        const r = await scenario(v, "spotify:playlist:X");
        check(`switch playlist @ ${v * 100}%: never louder than user, ends at user volume`, r.max <= v + 1e-9 && Math.abs(r.final - v) < 1e-9, `max=${r.max.toFixed(3)} final=${r.final.toFixed(3)}`);
        const p = await scenario(v, "__pause__");
        check(`pause-on-break @ ${v * 100}%: never louder than user, ends at user volume`, p.max <= v + 1e-9 && Math.abs(p.final - v) < 1e-9, `max=${p.max.toFixed(3)} final=${p.final.toFixed(3)}`);
    }
    await modalScenario();
    console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
    process.exit(failures ? 1 : 0);
})();

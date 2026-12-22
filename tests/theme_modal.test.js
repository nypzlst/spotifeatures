// Theme Studio: окно (Spicetify.PopupModal) не закрывается от кликов внутри — чипы цвета, карточки галереи,
// удаление обоев. Мок окна ведёт себя как настоящий: см. popup_modal_mock.js.
// Usage: node theme_modal.test.js <path-to-themeStudio.js>
const fs = require("fs");
const { JSDOM } = require("jsdom");
const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");
const { createPopupModal } = require("./popup_modal_mock");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SETTINGS_KEY = "sf:themeStudioSettings_v1";

function idbPut(idb, entry) {
    return new Promise((resolve, reject) => {
        const req = idb.open("spotifeatures_theme_studio_db", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("wallpapers", { keyPath: "id" });
        req.onsuccess = () => {
            const tx = req.result.transaction("wallpapers", "readwrite");
            tx.objectStore("wallpapers").put(entry);
            tx.oncomplete = () => { req.result.close(); resolve(); };
            tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
    });
}

async function setup() {
    const dom = new JSDOM("<!doctype html><head></head><body></body>", { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window;
    w.HTMLMediaElement.prototype.pause = () => {};
    w.HTMLMediaElement.prototype.play = async () => {};
    w.indexedDB = new IDBFactory();
    w.IDBKeyRange = IDBKeyRange;
    // одна сохранённая картинка в галерее (без blob и с готовым акцентом — без canvas)
    await idbPut(w.indexedDB, { id: "wp1", name: "Арт", mediaKind: "image", remoteUrl: "https://example.invalid/a.png", accentHex: "#336699", createdAt: 1 });
    const modal = createPopupModal(w);
    const store = { [SETTINGS_KEY]: JSON.stringify({ enabled: false, colorPreset: "auto" }) };
    w.Spicetify = {
        Player: { data: {}, isPlaying: () => false, addEventListener() {}, removeEventListener() {} },
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        PopupModal: modal.api,
        Topbar: { Button: function () {} },
        Keyboard: { registerShortcut() {} },
        showNotification() {},
        Platform: {},
    };
    w.eval(src);
    const entry = (w.__sfHub || []).find((x) => x.id === "theme");
    await entry.open();
    return { w, modal, settings: () => JSON.parse(store[SETTINGS_KEY]) };
}

(async () => {
    let { w, modal, settings } = await setup();
    let root = modal.main(); // ищем внутри окна, даже если оно уже закрылось
    const $$ = (sel) => [...root.querySelectorAll(sel)];
    check("окно студии открыто", modal.isOpen() && /Студия темы/.test(modal.title));
    const activeChips = () => $$(".sf-ts-color-chip.active").map((c) => c.textContent);

    // 1. Чипы акцентного цвета: клик выбирает пресет и не закрывает окно
    const chips = $$(".sf-ts-color-chip");
    check("8 чипов цвета, активен «Авто»", chips.length === 8 && activeChips().join() === "🎨 Авто (под арт)", activeChips().join());
    chips.find((c) => c.textContent.includes("Sakura")).click();
    await modal.settle();
    check("клик по чипу цвета не закрывает окно", modal.isOpen() && modal.hidden === 0, `hidden=${modal.hidden}`);
    check("чип выбран: настройка сохранена, активен только он", settings().colorPreset === "sakura" && activeChips().join() === "🌸 Sakura Pink", `${settings().colorPreset} / ${activeChips().join()}`);
    for (const label of ["Miku", "Spotify", "Авто"]) {
        $$(".sf-ts-color-chip").find((c) => c.textContent.includes(label)).click();
        await modal.settle();
    }
    check("несколько кликов по чипам подряд — окно открыто", modal.isOpen() && modal.hidden === 0 && settings().colorPreset === "auto" && activeChips().length === 1);

    // 2. Своя палитра (input type=color): пресет «custom», ни один чип не активен
    const picker = root.querySelector(".sf-ts-colors input[type=color]");
    picker.value = "#123456";
    picker.dispatchEvent(new w.Event("input"));
    await modal.settle();
    check("своя палитра: custom, чипы без active, палитра на месте", settings().colorPreset === "custom" && settings().customHex === "#123456" && activeChips().length === 0 && picker.isConnected);
    $$(".sf-ts-color-chip")[1].click();
    await modal.settle();
    check("после палитры чип снова выбирается", modal.isOpen() && settings().colorPreset === "sakura" && activeChips().length === 1);

    // 3. Галерея перерисовывается только после чтения IndexedDB — клик по карточкам окно не закрывает
    // (новое окно: результат не зависит от чипов выше)
    ({ w, modal, settings } = await setup());
    root = modal.main();
    const cards = () => $$(".sf-ts-gallery .sf-ts-card");
    check("галерея: обложка трека + сохранённый арт", cards().length === 2, String(cards().length));
    cards()[1].click();
    await sleep(150);
    check("клик по карточке арта не закрывает окно", modal.isOpen() && modal.hidden === 0, `hidden=${modal.hidden}`);
    check("арт стал фоном, карточка активна", settings().activeWallpaperId === "wp1" && settings().enabled === true && cards()[1]?.classList.contains("active"));
    cards()[0].click();
    await sleep(150);
    check("клик по «Обложке трека» не закрывает окно", modal.isOpen() && modal.hidden === 0 && settings().activeWallpaperId === "__current_track_cover__" && cards()[0].classList.contains("active"));
    cards()[1].querySelector(".sf-ts-card-del").click();
    await sleep(150);
    check("удаление арта из галереи не закрывает окно", modal.isOpen() && modal.hidden === 0 && cards().length === 1, `cards=${cards().length}`);

    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.log("FAIL  исключение: " + (e && e.stack || e)); process.exit(1); });

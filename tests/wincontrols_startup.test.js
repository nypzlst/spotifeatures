// Кнопки окна сразу после запуска Spotify (themeStudio.js).
// Расширения стартуют раньше, чем Spotify создаст свою платформу: spicetifyWrapper.js держит Spicetify.Platform
// пустым и переносит туда NativeAPI / FocusMainWindowAPI / ControlMessageAPI позже — опросом раз в 50 мс, когда
// появится Spicetify._platform (а Spotify выставляет его после десятка IPC-запросов). Тема при этом включается
// сразу, а нативные кнопки окна стоят на своей полупрозрачной чёрной плашке, пока их не спрячут.
// Тест повторяет этот порядок с настройками пользователя (тема, обои из галереи, без смены обоев по трекам):
// кнопки должны стать прозрачными сами, без каких-либо действий в окне, а плашка — не мелькать поверх обоев.
// Usage: node wincontrols_startup.test.js <path-to-themeStudio.js>
"use strict";
const fs = require("fs");
const { JSDOM } = require("jsdom");
const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

// Запуск Spotify: расширение уже выполняется, а Spicetify.Platform ещё пуст
async function boot(themeSettings) {
    const dom = new JSDOM("<!doctype html><head></head><body></body>", { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window;
    w.HTMLMediaElement.prototype.pause = () => {};
    w.HTMLMediaElement.prototype.play = async () => {};
    w.indexedDB = new IDBFactory();
    w.IDBKeyRange = IDBKeyRange;
    // обои из галереи с готовым акцентом (без canvas) — как wp_… у пользователя
    await idbPut(w.indexedDB, { id: "wp1", name: "Арт", mediaKind: "image", remoteUrl: "https://example.invalid/a.png", accentHex: "#336699", createdAt: 1 });
    const log = { vis: [], heights: [], nativeReads: 0 };
    const store = { "sf:themeStudioSettings_v1": JSON.stringify(themeSettings) };
    const songchange = [];
    const platform = {};
    w.Spicetify = {
        Player: {
            data: null,
            isPlaying: () => false,
            addEventListener: (type, fn) => { if (type === "songchange") songchange.push(fn); },
            removeEventListener() {},
        },
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        PopupModal: { display() {}, hide() {} },
        Topbar: { Button: function () {} },
        Keyboard: { registerShortcut() {} },
        showNotification() {},
        Platform: new Proxy(platform, { get: (t, k) => { if (k === "NativeAPI") log.nativeReads++; return t[k]; } }),
    };
    w.eval(src);
    // часы страницы: сдвиг вперёд, чтобы проверить пределы ожидания без реального ожидания
    const realNow = w.Date.now.bind(w.Date);
    let skew = 0;
    w.Date.now = () => realNow() + skew;
    const skipAhead = (ms) => { skew += ms; };
    // Spotify создал платформу, обёртка Spicetify перенесла API из реестра
    const platformReady = () => Object.assign(platform, {
        version: "1.3.14.3042",
        NativeAPI: { setWindowButtonsVisibility: async (v) => { log.vis.push(v); } },
        FocusMainWindowAPI: { _windowStateClient: {
            setWindowState: async () => {},
            getWindowState: async () => ({ state: 1 }),
            closeWindow: async () => {},
        } },
        ControlMessageAPI: { setTitlebarHeight: async (h) => { log.heights.push(h); } },
    });
    // Spotify восстановил последний трек — первое songchange после запуска
    const restoreTrack = () => {
        w.Spicetify.Player.data = { item: { uri: "spotify:track:1", images: [] } };
        songchange.forEach((fn) => fn());
    };
    return { w, log, platformReady, restoreTrack, skipAhead };
}

const ownButtons = (w) => w.document.querySelectorAll("#sf-window-controls button").length;
const lastVis = (log) => log.vis[log.vis.length - 1];
const wallpaperShown = (w) => w.getComputedStyle(w.document.getElementById("sf-wallpaper-img")).visibility !== "hidden";

(async () => {
    // 1. Тема с обоями из галереи, смена обоев по трекам выключена — настройки пользователя
    {
        const { w, log, platformReady, restoreTrack } = await boot({ enabled: true, activeWallpaperId: "wp1", rotateOnSongChange: false, colorPreset: "miku" });
        await sleep(300);
        const img = w.document.getElementById("sf-wallpaper-img");
        check("старт: тема включена, обои уже загружены из галереи", w.document.documentElement.getAttribute("data-sf-theme-active") === "true" && /example\.invalid/.test(img?.src || ""), img?.src);
        check("старт: без API свои кнопки не рисуем — нативные ещё на месте", ownButtons(w) === 0 && log.vis.length === 0 && w.__sfWindowControls.active === false);
        check("старт: пока нативную плашку не спрятать, картинка обоев скрыта", !wallpaperShown(w));
        const reads = log.nativeReads;
        await sleep(500);
        const perSec = (log.nativeReads - reads) * 2;
        check("API ждём одним опросом, без пачки таймеров", perSec > 0 && perSec <= 30, `${perSec} проверок/с`);

        platformReady();
        restoreTrack();
        await sleep(150);
        check("платформа готова: нативные кнопки спрятаны без действий в окне", lastVis(log) === false, JSON.stringify(log.vis));
        check("платформа готова: свои прозрачные кнопки на месте", ownButtons(w) === 3 && w.__sfWindowControls.active === true);
        check("платформа готова: обои показаны вместе с прозрачными кнопками", wallpaperShown(w));

        const n = log.vis.length;
        await w.Spicetify.Platform.ControlMessageAPI.setTitlebarHeight(53); // эффект зума Spotify (≈83%)
        await sleep(10);
        check("пересчёт высоты заголовка доходит до Spotify", log.heights.includes(53), JSON.stringify(log.heights));
        check("после пересчёта высоты нативные кнопки снова спрятаны", log.vis.length === n + 1 && lastVis(log) === false, JSON.stringify(log.vis));
        await w.Spicetify.Platform.NativeAPI.setWindowButtonsVisibility(true); // Spotify после выхода из Cinema
        check("Spotify не возвращает нативные кнопки поверх своих", lastVis(log) === false, JSON.stringify(log.vis));
        const reads2 = log.nativeReads;
        await sleep(300);
        check("после успеха опрос остановлен", log.nativeReads === reads2, `${log.nativeReads - reads2} лишних проверок`);
    }

    // 2. Тема выключена и ничего не просит прозрачных кнопок — нативные не трогаем и API не ждём
    {
        const { w, log, platformReady } = await boot({ enabled: false });
        await sleep(200);
        platformReady();
        await sleep(150);
        check("тема выключена: нативные кнопки не тронуты", log.vis.length === 0 && ownButtons(w) === 0);
        check("тема выключена: API не опрашиваем", log.nativeReads === 0, `${log.nativeReads} проверок`);
    }

    // 3. «Моя волна» попросила кнопки во время запуска (тема выключена)
    {
        const { w, log, platformReady } = await boot({ enabled: false });
        w.__sfWindowControls.acquire("mywave");
        await sleep(200);
        check("acquire до платформы: ждём API", ownButtons(w) === 0 && log.vis.length === 0);
        platformReady();
        await sleep(150);
        check("acquire до платформы: кнопки появились, как только пришёл API", ownButtons(w) === 3 && lastVis(log) === false, JSON.stringify(log.vis));
        w.__sfWindowControls.release("mywave");
        check("release: нативные кнопки вернулись", ownButtons(w) === 0 && lastVis(log) === true, JSON.stringify(log.vis));
        await w.Spicetify.Platform.ControlMessageAPI.setTitlebarHeight(64);
        await sleep(10);
        check("свои кнопки выключены: пересчёт высоты нативные не прячет", lastVis(log) === true && log.vis.length === 2, JSON.stringify(log.vis));
    }

    // 4. Попросила и отпустила ещё до платформы — по приходу API ничего не делаем
    {
        const { w, log, platformReady } = await boot({ enabled: false });
        w.__sfWindowControls.acquire("mywave");
        await sleep(100);
        w.__sfWindowControls.release("mywave");
        await sleep(100);
        platformReady();
        await sleep(150);
        check("acquire+release до платформы: нативные кнопки не тронуты", log.vis.length === 0 && ownButtons(w) === 0, JSON.stringify(log.vis));
    }

    // 5. API так и не появилось (другая версия Spotify): обои держим не дольше 5 с, опрос — не дольше 2 мин
    {
        const { w, log, skipAhead } = await boot({ enabled: true, activeWallpaperId: "wp1" });
        await sleep(200);
        check("нет API: сначала обои придержаны", !wallpaperShown(w));
        skipAhead(5500);
        await sleep(150);
        check("нет API: через 5 с обои показаны и с нативными кнопками", wallpaperShown(w) && ownButtons(w) === 0);
        skipAhead(120000);
        await sleep(150);
        const reads = log.nativeReads;
        await sleep(300);
        check("нет API: через 2 мин опрос прекращён", log.nativeReads === reads, `${log.nativeReads - reads} проверок`);
    }

    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
    process.exit(fail ? 1 : 0);
})();

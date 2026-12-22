// NAME: Theme & Anime Wallpaper Studio
// AUTHOR: Antigravity
// DESCRIPTION: Кастомизация темы и фона Spotify: установка любых аниме-фотокарточек, GIF и MP4/WebM видео-обоев (загрузка с ПК, вставка через Ctrl+V из буфера, Drag & Drop или по URL), личная галерея с авто-сменой под треки, авто-подбор акцентного цвета под картинку и настройка прозрачности стеклянных панелей.

(function ThemeWallpaperStudioExtension() {
    if (
        !window.Spicetify ||
        !Spicetify.Player ||
        !Spicetify.LocalStorage ||
        !Spicetify.PopupModal
    ) {
        setTimeout(ThemeWallpaperStudioExtension, 300);
        return;
    }

    const SETTINGS_KEY = "sf:themeStudioSettings_v1";
    const DB_NAME = "spotifeatures_theme_studio_db";
    const DB_STORE = "wallpapers";
    const TRACK_COVER_ID = "__current_track_cover__";

    const COLOR_PRESETS = [
        { id: "auto", label: "🎨 Авто (под арт)", hex: "#a855f7" },
        { id: "sakura", label: "🌸 Sakura Pink", hex: "#ff5ca8" },
        { id: "cyber", label: "💜 Cyber Lain", hex: "#a855f7" },
        { id: "miku", label: "🩵 Miku Cyan", hex: "#22d3ee" },
        { id: "crimson", label: "🩸 Akatsuki Red", hex: "#ff3b5c" },
        { id: "amber", label: "🧡 Sunset Gold", hex: "#fb923c" },
        { id: "mono", label: "❄️ Pure Ice", hex: "#e5e7eb" },
        { id: "spotify", label: "💚 Spotify", hex: "#1ed760" },
    ];

    const ICON_PALETTE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 16 16" fill="currentColor"><path d="M8 1a7 7 0 0 0-7 7c0 3.87 3.13 7 7 7 1.1 0 2-.9 2-2 0-.51-.2-.98-.52-1.34-.3-.34-.48-.78-.48-1.26 0-1.05.85-1.9 1.9-1.9H12a3 3 0 0 0 3-3c0-2.76-3.13-4.5-7-4.5zm-3.25 6a1.1 1.1 0 1 1 0-2.2 1.1 1.1 0 0 1 0 2.2zm2.5-2a1.1 1.1 0 1 1 0-2.2 1.1 1.1 0 0 1 0 2.2zm3.5 0a1.1 1.1 0 1 1 0-2.2 1.1 1.1 0 0 1 0 2.2zm2.25 2.2a1.1 1.1 0 1 1 0-2.2 1.1 1.1 0 0 1 0 2.2z"/></svg>`;

    const DEFAULT_SETTINGS = {
        enabled: true,
        turboMode: true,        // ⚡ Турбо-режим 144 FPS (без тяжёлого backdrop-filter на скролле)
        activeWallpaperId: TRACK_COVER_ID, // По умолчанию — обложка трека, пока не загрузишь свой арт
        rotateOnSongChange: false,
        colorPreset: "auto",
        customHex: "#ff5ca8",
        extractedHex: "#a855f7",
        dimPercent: 44,         // Затемнение фона (0..90)
        bgBlurPx: 0,            // Размытие самой картинки (0..32)
        panelOpacityPercent: 54,// Плотность панелей Spotify (10..92, меньше = прозрачнее)
        glassBlurPx: 0,         // Backdrop blur панелей (0 по умолчанию — ноль лагов при скролле!)
        posX: 50,               // Горизонтальное кадрирование (0..100%)
        posY: 32,               // Вертикальное кадрирование (0..100% — 32% отлично держит лица аниме-артов!)
        fitMode: "cover",       // "cover" | "contain"
    };

    let settings = loadSettings();
    let activeObjectUrl = null;
    let wallpaperRootEl = null;
    let wallpaperImgEl = null;
    let wallpaperVideoEl = null;
    let activeMediaType = "none"; // "image" | "video" | "none"

    function loadSettings() {
        try {
            const raw = Spicetify.LocalStorage.get(SETTINGS_KEY);
            if (!raw) return { ...DEFAULT_SETTINGS };
            const merged = { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) || {}) };
            // Миграция для плавности: если включён turboMode, отключаем тяжёлый backdrop-filter на скролле
            if (merged.turboMode === undefined) {
                merged.turboMode = true;
                merged.glassBlurPx = 0;
            }
            return merged;
        } catch (_) {
            return { ...DEFAULT_SETTINGS };
        }
    }

    function saveSettings() {
        try {
            Spicetify.LocalStorage.set(SETTINGS_KEY, JSON.stringify(settings));
        } catch (_) {}
    }

    // ---------------------------------------------------------
    // IndexedDB — хранилище локальных картинок, GIF и MP4 без лимита 5 МБ
    // ---------------------------------------------------------
    function openDb() {
        return new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, 1);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(DB_STORE)) {
                    db.createObjectStore(DB_STORE, { keyPath: "id" });
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }

    async function dbGetAllWallpapers() {
        const db = await openDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(DB_STORE, "readonly");
            const store = tx.objectStore(DB_STORE);
            const req = store.getAll();
            req.onsuccess = () => {
                const items = Array.isArray(req.result) ? req.result : [];
                items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
                resolve(items);
            };
            req.onerror = () => reject(req.error);
        });
    }

    async function dbGetWallpaper(id) {
        if (!id) return null;
        const db = await openDb();
        return new Promise((resolve) => {
            const tx = db.transaction(DB_STORE, "readonly");
            const req = tx.objectStore(DB_STORE).get(id);
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => resolve(null);
        });
    }

    async function dbSaveWallpaper(entry) {
        const db = await openDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(DB_STORE, "readwrite");
            tx.objectStore(DB_STORE).put(entry);
            tx.oncomplete = () => resolve(entry);
            tx.onerror = () => reject(tx.error);
        });
    }

    async function dbDeleteWallpaper(id) {
        const db = await openDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(DB_STORE, "readwrite");
            tx.objectStore(DB_STORE).delete(id);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    }

    // ---------------------------------------------------------
    // Цветовая математика и авто-извлечение яркого акцента из аниме-арта
    // ---------------------------------------------------------
    function hexToRgb(hex) {
        const clean = String(hex || "#1ed760").replace("#", "").trim();
        const full =
            clean.length === 3
                ? clean
                      .split("")
                      .map((c) => c + c)
                      .join("")
                : clean.padEnd(6, "0").slice(0, 6);
        const num = parseInt(full, 16);
        if (!Number.isFinite(num)) return { r: 30, g: 215, b: 96 };
        return {
            r: (num >> 16) & 255,
            g: (num >> 8) & 255,
            b: num & 255,
        };
    }

    function rgbToHex(r, g, b) {
        const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
        return (
            "#" +
            [clamp(r), clamp(g), clamp(b)]
                .map((v) => v.toString(16).padStart(2, "0"))
                .join("")
        );
    }

    function brightenHex(hex, amount = 24) {
        const { r, g, b } = hexToRgb(hex);
        return rgbToHex(r + amount, g + amount, b + amount);
    }

    function extractVibrantAccentFromImageSource(srcUrl) {
        return new Promise((resolve) => {
            if (!srcUrl) {
                resolve("#ff5ca8");
                return;
            }
            const img = new Image();
            img.crossOrigin = "Anonymous";
            const timeout = setTimeout(() => resolve("#ff5ca8"), 2500);

            img.onload = () => {
                clearTimeout(timeout);
                try {
                    const canvas = document.createElement("canvas");
                    const size = 48;
                    canvas.width = size;
                    canvas.height = size;
                    const ctx = canvas.getContext("2d");
                    ctx.drawImage(img, 0, 0, size, size);
                    const data = ctx.getImageData(0, 0, size, size).data;

                    // Группируем насыщенные пиксели в 12 корзин по оттенку (Hue)
                    const buckets = Array.from({ length: 12 }, () => ({
                        weight: 0,
                        r: 0,
                        g: 0,
                        b: 0,
                    }));

                    for (let i = 0; i < data.length; i += 4) {
                        const r = data[i];
                        const g = data[i + 1];
                        const b = data[i + 2];
                        const a = data[i + 3];
                        if (a < 128) continue;

                        const max = Math.max(r, g, b);
                        const min = Math.min(r, g, b);
                        const delta = max - min;
                        const lum = (max + min) / 510; // 0..1
                        if (delta < 24 || lum < 0.12 || lum > 0.9) continue;

                        const sat = delta / (255 - Math.abs(max + min - 255) || 1);
                        let hue = 0;
                        if (max === r) hue = ((g - b) / delta) % 6;
                        else if (max === g) hue = (b - r) / delta + 2;
                        else hue = (r - g) / delta + 4;
                        hue = Math.round(hue * 60);
                        if (hue < 0) hue += 360;

                        const bIdx = Math.floor(hue / 30) % 12;
                        const w = sat * sat * (1 - Math.abs(lum - 0.55));
                        buckets[bIdx].weight += w;
                        buckets[bIdx].r += r * w;
                        buckets[bIdx].g += g * w;
                        buckets[bIdx].b += b * w;
                    }

                    buckets.sort((a, b) => b.weight - a.weight);
                    const best = buckets[0];
                    if (best && best.weight > 0.1) {
                        let rr = best.r / best.weight;
                        let gg = best.g / best.weight;
                        let bb = best.b / best.weight;
                        // Слегка подтягиваем яркость, чтобы акцент сочно смотрелся на тёмном стекле
                        const peak = Math.max(rr, gg, bb, 1);
                        if (peak < 185) {
                            const boost = 205 / peak;
                            rr *= boost;
                            gg *= boost;
                            bb *= boost;
                        }
                        resolve(rgbToHex(rr, gg, bb));
                        return;
                    }
                } catch (_) {}
                resolve("#ff5ca8");
            };

            img.onerror = () => {
                clearTimeout(timeout);
                resolve("#ff5ca8");
            };
            img.src = srcUrl;
        });
    }

    function createThumbnailDataUrl(fileOrBlob, isVideo) {
        return new Promise((resolve) => {
            const tempUrl = URL.createObjectURL(fileOrBlob);
            const cleanup = () => {
                setTimeout(() => URL.revokeObjectURL(tempUrl), 1000);
            };

            if (isVideo) {
                const vid = document.createElement("video");
                vid.muted = true;
                vid.playsInline = true;
                vid.preload = "metadata";
                const t = setTimeout(() => {
                    cleanup();
                    resolve({ thumb: "", accent: "#a855f7" });
                }, 3500);

                vid.onloadeddata = () => {
                    vid.currentTime = Math.min(0.5, (vid.duration || 1) * 0.2);
                };
                vid.onseeked = async () => {
                    clearTimeout(t);
                    try {
                        const c = document.createElement("canvas");
                        c.width = 160;
                        c.height = 100;
                        c.getContext("2d").drawImage(vid, 0, 0, c.width, c.height);
                        const thumb = c.toDataURL("image/jpeg", 0.78);
                        const accent = await extractVibrantAccentFromImageSource(thumb);
                        cleanup();
                        resolve({ thumb, accent });
                    } catch (_) {
                        cleanup();
                        resolve({ thumb: "", accent: "#a855f7" });
                    }
                };
                vid.onerror = () => {
                    clearTimeout(t);
                    cleanup();
                    resolve({ thumb: "", accent: "#a855f7" });
                };
                vid.src = tempUrl;
                return;
            }

            const img = new Image();
            const t = setTimeout(() => {
                cleanup();
                resolve({ thumb: "", accent: "#ff5ca8" });
            }, 3500);

            img.onload = async () => {
                clearTimeout(t);
                try {
                    const c = document.createElement("canvas");
                    const ratio = Math.min(200 / (img.width || 200), 140 / (img.height || 140), 1);
                    c.width = Math.max(40, Math.round((img.width || 200) * ratio));
                    c.height = Math.max(40, Math.round((img.height || 140) * ratio));
                    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
                    const thumb = c.toDataURL("image/jpeg", 0.8);
                    const accent = await extractVibrantAccentFromImageSource(thumb);
                    cleanup();
                    resolve({ thumb, accent });
                } catch (_) {
                    cleanup();
                    resolve({ thumb: "", accent: "#ff5ca8" });
                }
            };
            img.onerror = () => {
                clearTimeout(t);
                cleanup();
                resolve({ thumb: "", accent: "#ff5ca8" });
            };
            img.src = tempUrl;
        });
    }

    // ---------------------------------------------------------
    // Слой обоев и глобальный CSS стеклянной темы для Spotify 1.3.14+
    // ---------------------------------------------------------
    function injectGlobalThemeStyles() {
        if (document.getElementById("sf-theme-studio-styles")) return;
        const style = document.createElement("style");
        style.id = "sf-theme-studio-styles";
        style.textContent = `
            /* Слой обоев позади всего интерфейса Spotify — contain: strict изолирует слой в кэше GPU! */
            #sf-wallpaper-root {
                position: fixed;
                inset: 0;
                z-index: 0;
                pointer-events: none;
                overflow: hidden;
                display: none;
                background: #090a0f;
                contain: strict;
            }
            html[data-sf-theme-active="true"] #sf-wallpaper-root {
                display: block;
            }

            /* Когда окно Spotify свёрнуто (например, во время игры), замораживаем все CSS-анимации */
            html[data-sf-window-hidden="true"] *,
            html[data-sf-window-hidden="true"] *::before,
            html[data-sf-window-hidden="true"] *::after {
                animation-play-state: paused !important;
            }

            #sf-wallpaper-img,
            #sf-wallpaper-video {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                object-fit: var(--sf-wp-fit, cover);
                object-position: var(--sf-wp-pos-x, 50%) var(--sf-wp-pos-y, 32%);
                transform: translateZ(0) scale(var(--sf-wp-scale, 1));
                backface-visibility: hidden;
            }
            html[data-sf-has-bg-blur="true"] #sf-wallpaper-img,
            html[data-sf-has-bg-blur="true"] #sf-wallpaper-video {
                filter: blur(var(--sf-wp-blur, 0px));
            }
            /* Запуск Spotify: пока нативные кнопки окна нельзя спрятать (см. syncWindowControls),
               картинку не показываем — их чёрная плашка видна поверх обоев, но не на тёмном фоне */
            html[data-sf-wc-wait="true"] #sf-wallpaper-img,
            html[data-sf-wc-wait="true"] #sf-wallpaper-video {
                visibility: hidden;
            }

            #sf-wallpaper-dim {
                position: absolute;
                inset: 0;
                background:
                    radial-gradient(circle at 50% 35%, rgba(8, 9, 14, calc(var(--sf-wp-dim, 0.42) * 0.78)) 0%, rgba(6, 7, 11, min(0.95, calc(var(--sf-wp-dim, 0.42) + 0.16))) 100%);
                pointer-events: none;
            }

            /* Делаем корневые контейнеры Spotify прозрачными, чтобы сквозь них просвечивал арт */
            html[data-sf-theme-active="true"],
            html[data-sf-theme-active="true"] body,
            html[data-sf-theme-active="true"] #main,
            html[data-sf-theme-active="true"] .Root__top-container {
                background: transparent !important;
                background-color: transparent !important;
            }

            html[data-sf-theme-active="true"] .Root__top-container {
                position: relative;
                z-index: 1;
            }

            /* Переопределение переменных Encore и Spicetify (без тяжёлых :not(... *) селекторов для мгновенного отклика меню!) */
            html[data-sf-theme-active="true"],
            html[data-sf-theme-active="true"] .encore-dark-theme:not(.encore-bright-accent-set) {
                --spice-main: rgba(14, 15, 20, var(--sf-panel-alpha, 0.48)) !important;
                --spice-sidebar: rgba(10, 11, 16, var(--sf-panel-alpha, 0.48)) !important;
                --spice-player: rgba(12, 13, 18, min(0.92, calc(var(--sf-panel-alpha, 0.48) + 0.14))) !important;
                --spice-card: rgba(24, 26, 34, min(0.88, calc(var(--sf-panel-alpha, 0.48) + 0.12))) !important;
                --spice-main-elevated: rgba(26, 28, 36, min(0.9, calc(var(--sf-panel-alpha, 0.48) + 0.16))) !important;
                --spice-highlight: rgba(255, 255, 255, 0.1) !important;
                --spice-highlight-elevated: rgba(255, 255, 255, 0.14) !important;
                --spice-tab-active: rgba(var(--sf-accent-rgb, 255, 92, 168), 0.24) !important;

                --spice-button: var(--sf-accent, #ff5ca8) !important;
                --spice-button-active: var(--sf-accent-bright, #ff7ab8) !important;
                --spice-rgb-button: var(--sf-accent-rgb, 255, 92, 168) !important;
                --spice-rgb-button-active: var(--sf-accent-rgb, 255, 92, 168) !important;

                --background-base: rgba(14, 15, 20, var(--sf-panel-alpha, 0.48)) !important;
                --background-highlight: rgba(255, 255, 255, 0.1) !important;
                --background-press: rgba(255, 255, 255, 0.06) !important;
                --background-elevated-base: rgba(22, 24, 32, min(0.9, calc(var(--sf-panel-alpha, 0.48) + 0.18))) !important;
                --background-elevated-highlight: rgba(34, 37, 48, min(0.94, calc(var(--sf-panel-alpha, 0.48) + 0.24))) !important;
                /* «Тонированные» плашки (ярлыки на главной, чипы фильтров) — нейтральное стекло, а не цвет акцента:
                   акцент поверх обоев другого цвета давал грязные синие/зелёные прямоугольники */
                --background-tinted-base: rgba(255, 255, 255, 0.08) !important;
                --background-tinted-highlight: rgba(255, 255, 255, 0.14) !important;
                --background-tinted-press: rgba(255, 255, 255, 0.05) !important;

                --essential-bright-accent: var(--sf-accent-bright, #ff7ab8) !important;
                --essential-positive: var(--sf-accent, #ff5ca8) !important;
            }

            /* Фирменная круглая кнопка Play и акцентные кнопки окрашиваются в выбранный цвет темы */
            html[data-sf-theme-active="true"] .encore-bright-accent-set {
                --background-base: var(--sf-accent, #ff5ca8) !important;
                --background-highlight: var(--sf-accent-bright, #ff7ab8) !important;
                --background-press: var(--sf-accent, #ff5ca8) !important;
                color: #090a0d !important;
            }

            /* Стеклянные основные панели Spotify — БЕЗ тяжёлого backdrop-filter по умолчанию (144 FPS на скролле и ресайзе!) */
            html[data-sf-theme-active="true"] .Root__nav-bar,
            html[data-sf-theme-active="true"] .Root__main-view,
            html[data-sf-theme-active="true"] .Root__right-sidebar aside {
                background-color: rgba(14, 15, 20, var(--sf-panel-alpha, 0.54)) !important;
                border: 1px solid rgba(255, 255, 255, 0.07);
                border-radius: 10px;
                contain: layout style;
            }

            /* Убираем дублирующийся глухой фон у вложенных обёрток левой и правой боковых панелей,
               чтобы обе боковые панели были так же полупрозрачны, как центральная */
            html[data-sf-theme-active="true"] .Root__right-sidebar,
            html[data-sf-theme-active="true"] .Root__right-sidebar > div,
            html[data-sf-theme-active="true"] .Root__nav-bar > div,
            html[data-sf-theme-active="true"] .Root__nav-bar nav,
            html[data-sf-theme-active="true"] [data-testid="left-sidebar-container"],
            html[data-sf-theme-active="true"] [data-testid="left-sidebar-container"] > div,
            html[data-sf-theme-active="true"] .main-yourLibraryX-entryPoints,
            html[data-sf-theme-active="true"] .main-yourLibraryX-library,
            html[data-sf-theme-active="true"] .main-yourLibraryX-libraryContainer,
            html[data-sf-theme-active="true"] .main-yourLibraryX-libraryRootlist,
            html[data-sf-theme-active="true"] .main-yourLibraryX-header,
            html[data-sf-theme-active="true"] .main-yourLibraryX-filterArea,
            html[data-sf-theme-active="true"] .main-nowPlayingView-container,
            html[data-sf-theme-active="true"] [data-testid="NPV_Panel_OpenDiv"],
            html[data-sf-theme-active="true"] [data-testid="NPV_Panel_OpenDiv"] > div {
                background: transparent !important;
                background-color: transparent !important;
                box-shadow: none !important;
            }

            /* Сбрасываем --background-base внутри боковых панелей (кроме ярких кнопок и карточек),
               чтобы даже обфусцированные обёртки Spotify 1.3.14 не перекрывали полупрозрачность */
            html[data-sf-theme-active="true"] .Root__nav-bar > *,
            html[data-sf-theme-active="true"] .Root__right-sidebar aside > * {
                --background-base: transparent !important;
                --spice-sidebar: transparent !important;
                --spice-main: transparent !important;
            }

            /* Свёрнутая правая панель (узкое окно → «peek»-полоска 40px со стрелкой «<»).
               Spotify прячет под ней содержимое панели за плашкой .Root__right-sidebar-overlay
               с фоном var(--background-base). Мы делаем эту переменную прозрачной, поэтому
               плашка должна получить собственный плотный фон, иначе сквозь неё видны
               обрезанные заголовки «Сейчас играет». */
            html[data-sf-theme-active="true"] .Root__right-sidebar-collapsed.Root__right-sidebar-peek {
                background-color: rgba(14, 15, 20, var(--sf-panel-alpha, 0.54)) !important;
                border: 1px solid rgba(255, 255, 255, 0.07);
            }
            html[data-sf-theme-active="true"] .Root__right-sidebar-collapsed .Root__right-sidebar-overlay {
                background-color: rgb(18, 20, 27) !important;
                border-radius: 10px;
            }
            html[data-sf-theme-active="true"] .Root__right-sidebar-collapsed .Root__right-sidebar-overlayWrapper {
                border-radius: 10px;
            }

            /* Карточки внутри правой панели (Сведения, Артист, Очередь) — аккуратное полупрозрачное стекло */
            html[data-sf-theme-active="true"] .Root__right-sidebar .main-nowPlayingView-section {
                background-color: rgba(18, 20, 28, min(0.75, calc(var(--sf-panel-alpha, 0.54) + 0.08))) !important;
            }

            html[data-sf-theme-active="true"] .Root__now-playing-bar,
            html[data-sf-theme-active="true"] #global-nav-bar {
                background-color: rgba(10, 11, 16, min(0.9, calc(var(--sf-panel-alpha, 0.54) + 0.12))) !important;
            }

            /* Включаем backdrop-filter ТОЛЬКО если пользователь сам выключил Турбо и выставил матовость > 0 */
            html[data-sf-theme-active="true"][data-sf-glass-blur-on="true"] .Root__nav-bar,
            html[data-sf-theme-active="true"][data-sf-glass-blur-on="true"] .Root__main-view,
            html[data-sf-theme-active="true"][data-sf-glass-blur-on="true"] .Root__right-sidebar aside,
            html[data-sf-theme-active="true"][data-sf-glass-blur-on="true"] .Root__now-playing-bar {
                backdrop-filter: blur(var(--sf-glass-blur, 0px)) !important;
            }

            /* Контекстные меню, тултипы и модальные окна — плотные без тормозящих шейдеров */
            html[data-sf-theme-active="true"] #context-menu ul,
            html[data-sf-theme-active="true"] [data-tippy-root] [role="menu"],
            html[data-sf-theme-active="true"] .GenericModal > div,
            html[data-sf-theme-active="true"] [role="dialog"] {
                --background-base: rgba(18, 20, 26, 0.96) !important;
                --background-elevated-base: rgba(22, 24, 31, 0.97) !important;
                background-color: rgba(18, 20, 26, 0.96) !important;
                backdrop-filter: none !important;
            }

            /* Цвет обложки (плейлист, альбом, артист, микс) с темой убираем ЦЕЛИКОМ — поверх обоев он ложился
               несколькими слоями с жёсткими краями: заливка шапки, градиент под кнопкой Play (173px) и заливка
               верхней полосы при прокрутке. Классы — из CSS самого Spotify 1.3.14 (1942.css / 5709.css). */
            html[data-sf-theme-active="true"] .main-entityHeader-backgroundColor,
            html[data-sf-theme-active="true"] .main-entityHeader-overlay,
            html[data-sf-theme-active="true"] .main-actionBarBackground-background,
            html[data-sf-theme-active="true"] .playlist-playlist-actionBarBackground-background,
            html[data-sf-theme-active="true"] .gwZSIA8NaEYkjOgbOuZa.C2Sk74W6RXTckFrl3KgE::before,
            html[data-sf-theme-active="true"] .playlist-playlist-mixingBackground::after,
            html[data-sf-theme-active="true"] .main-topBar-mixingBackground::after {
                background: none !important;
                background-color: transparent !important;
                background-image: none !important;
            }
            /* ГЛАВНАЯ ПРИЧИНА цветных плашек. Spotify 1.3.14 красит страницу плейлиста/альбома/артиста не классами,
               а ИНЛАЙН-переменными в атрибуте style конкретных элементов: --background-base, --background-base-70,
               --background-base-20, --bgColor (1942.js / 1367.js: style={...higherContrastColors}). Инлайн-переменная на
               ближайшем предке всегда перебивала наши значения с <html>, поэтому любой компонент с var(--background-base)
               внутри страницы оставался цвета обложки. !important в таблице стилей сильнее инлайна без !important —
               переопределяем переменные прямо на этих элементах, как бы ни назывались их классы. */
            html[data-sf-theme-active="true"] .Root__main-view[style*="--background-base"],
            html[data-sf-theme-active="true"] .Root__main-view [style*="--background-base"],
            html[data-sf-theme-active="true"] .Root__main-view [style*="--bgColor"] {
                --background-base: transparent !important;
                --background-base-70: transparent !important;
                --background-base-20: transparent !important;
                --background-base-min-contrast: transparent !important;
                --bgColor: transparent !important;
                --background-highlight: rgba(255, 255, 255, 0.1) !important;
                --background-press: rgba(255, 255, 255, 0.06) !important;
                --background-elevated-base: rgba(22, 24, 32, min(0.9, calc(var(--sf-panel-alpha, 0.48) + 0.18))) !important;
                --background-elevated-highlight: rgba(34, 37, 48, min(0.94, calc(var(--sf-panel-alpha, 0.48) + 0.24))) !important;
                --background-tinted-base: rgba(255, 255, 255, 0.08) !important;
                --background-tinted-highlight: rgba(255, 255, 255, 0.14) !important;
            }
            /* Отдельный слой с инлайн-заливкой 70% цвета обложки, проявляется при прокрутке (полоса с резким краем) */
            html[data-sf-theme-active="true"] [data-testid="overscroll-background"] {
                display: none !important;
            }
            /* Шапка-фото (радио, миксы, артисты): блок 40vh с фото и затемнением #0000→#0009 (1942.js MlWLm9…/FNyVAJ…).
               Без цветной заливки его низ обрывался прямоугольником поверх списка треков — растворяем низ в обоях. */
            html[data-sf-theme-active="true"] .MlWLm9_5qALi6Ay0_OCr,
            html[data-sf-theme-active="true"] .FNyVAJwiyJvKSs7fgcmI {
                -webkit-mask-image: linear-gradient(to bottom, #000 0%, #000 45%, transparent 100%) !important;
                mask-image: linear-gradient(to bottom, #000 0%, #000 45%, transparent 100%) !important;
            }
            /* Липкие элементы без своего фона стали бы прозрачными — даём им тёмное стекло, чтобы текст не наезжал */
            html[data-sf-theme-active="true"] .main-topBar-background {
                background-color: rgba(14, 15, 20, 0.82) !important;
            }
            html[data-sf-theme-active="true"] .iPo4a2lbrsxW9Iedav3h.main-trackList-trackListHeader,
            html[data-sf-theme-active="true"] .WLAk85ZDVJOveF8S8x2S {
                background: rgba(14, 15, 20, 0.88) !important;
                /* на страницах радио/миксов полоса не доходит до краёв окна на несколько пикселей —
                   дотягиваем фон в стороны тенью того же цвета (main view сам обрезает лишнее) */
                box-shadow: -32px 0 0 rgba(14, 15, 20, 0.88), 32px 0 0 rgba(14, 15, 20, 0.88) !important;
            }

            /* Слой внутри шапки-фото, проявляется при прокрутке (min-height 340px) — без заливки,
               иначе поверх треков появляется тёмный прямоугольник */
            html[data-sf-theme-active="true"] .venMPE3QitySGonlITLf::after,
            html[data-sf-theme-active="true"] .AE3dcjFNJ9068_vrnLB6::after {
                background: none !important;
            }
            /* Цветная полоса 256px на главной: Spotify перекрашивает её в цвет плитки под курсором
               (и заново после прокрутки вверх / Alt+Tab) — на обоях это фиолетовое «свечение», убираем целиком */
            html[data-sf-theme-active="true"] .main-home-homeHeader {
                display: none !important;
            }

            /* Липкая полоска фильтров на главной («Все / Музыка / Подкасты») — прозрачная */
            html[data-sf-theme-active="true"] .main-home-filterChipsSection,
            html[data-sf-theme-active="true"] .main-home-filterChipsSection > div,
            html[data-sf-theme-active="true"] .main-home-filterChipsContainer {
                background: transparent !important;
                background-color: transparent !important;
                box-shadow: none !important;
            }

            html[data-sf-theme-active="true"] .main-view-container__scroll-node-child,
            html[data-sf-theme-active="true"] section[data-testid="playlist-page"],
            html[data-sf-theme-active="true"] .contentSpacing {
                background: transparent !important;
            }

            /* Стили самого окна студии тем */
            .sf-ts-wrap {
                display: flex;
                flex-direction: column;
                gap: 13px;
                color: #fff;
                font-size: 13px;
            }
            .sf-ts-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                flex-wrap: wrap;
            }
            .sf-ts-dropzone {
                border: 1.5px dashed rgba(255, 255, 255, 0.24);
                border-radius: 10px;
                padding: 12px 14px;
                background: rgba(255, 255, 255, 0.04);
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                flex-wrap: wrap;
                transition: border-color 0.15s ease, background 0.15s ease;
            }
            .sf-ts-dropzone.dragover {
                border-color: var(--sf-accent, #ff5ca8);
                background: rgba(255, 255, 255, 0.1);
            }
            .sf-ts-btn {
                padding: 8px 15px;
                border-radius: 500px;
                border: none;
                background: var(--sf-accent, #ff5ca8);
                color: #090a0d;
                font-weight: 700;
                font-size: 12.5px;
                cursor: pointer;
                transition: transform 0.1s ease, filter 0.1s ease;
                white-space: nowrap;
            }
            .sf-ts-btn:hover {
                transform: scale(1.03);
                filter: brightness(1.08);
            }
            .sf-ts-btn.secondary {
                background: rgba(255, 255, 255, 0.12);
                color: #fff;
            }
            .sf-ts-input {
                flex: 1;
                min-width: 180px;
                padding: 8px 11px;
                border-radius: 8px;
                border: 1px solid rgba(255, 255, 255, 0.16);
                background: rgba(0, 0, 0, 0.42);
                color: #fff;
                font-size: 12.5px;
                outline: none;
            }
            .sf-ts-gallery {
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
                gap: 8px;
                max-height: 165px;
                overflow-y: auto;
                padding: 4px 2px;
            }
            .sf-ts-card {
                position: relative;
                height: 74px;
                border-radius: 8px;
                overflow: hidden;
                cursor: pointer;
                border: 2px solid rgba(255, 255, 255, 0.12);
                background: rgba(255, 255, 255, 0.06);
                display: flex;
                align-items: center;
                justify-content: center;
                text-align: center;
                font-size: 11.5px;
                font-weight: 600;
                padding: 4px;
                transition: transform 0.12s ease, border-color 0.12s ease;
            }
            .sf-ts-card:hover {
                transform: translateY(-1px);
                border-color: rgba(255, 255, 255, 0.4);
            }
            .sf-ts-card.active {
                border-color: var(--sf-accent, #ff5ca8);
                box-shadow: 0 0 0 1px var(--sf-accent, #ff5ca8);
            }
            .sf-ts-card img {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                object-fit: cover;
            }
            .sf-ts-card-badge {
                position: absolute;
                left: 5px;
                bottom: 4px;
                font-size: 10px;
                padding: 1px 5px;
                border-radius: 4px;
                background: rgba(0, 0, 0, 0.68);
                color: #fff;
            }
            .sf-ts-card-del {
                position: absolute;
                top: 4px;
                right: 4px;
                width: 20px;
                height: 20px;
                border-radius: 50%;
                border: none;
                background: rgba(0, 0, 0, 0.72);
                color: #fff;
                font-size: 11px;
                cursor: pointer;
                opacity: 0;
                transition: opacity 0.12s ease;
            }
            .sf-ts-card:hover .sf-ts-card-del {
                opacity: 1;
            }
            .sf-ts-card-del:hover {
                background: #e91429;
            }
            .sf-ts-colors {
                display: flex;
                gap: 6px;
                flex-wrap: wrap;
                align-items: center;
            }
            .sf-ts-color-chip {
                padding: 5px 11px;
                border-radius: 500px;
                border: 1px solid rgba(255, 255, 255, 0.16);
                background: rgba(255, 255, 255, 0.06);
                color: #fff;
                font-size: 11.5px;
                font-weight: 600;
                cursor: pointer;
            }
            .sf-ts-color-chip.active {
                border-color: var(--sf-accent, #ff5ca8);
                background: rgba(var(--sf-accent-rgb, 255, 92, 168), 0.25);
            }
            .sf-ts-sliders {
                display: grid;
                grid-template-columns: 1fr 1fr;
                gap: 10px 16px;
                background: rgba(0, 0, 0, 0.24);
                padding: 10px 12px;
                border-radius: 10px;
            }
            .sf-ts-slider-box {
                display: flex;
                flex-direction: column;
                gap: 4px;
            }
            .sf-ts-slider-head {
                display: flex;
                justify-content: space-between;
                font-size: 11.5px;
                color: rgba(255, 255, 255, 0.8);
            }
            .sf-ts-slider-box input[type="range"] {
                width: 100%;
                accent-color: var(--sf-accent, #ff5ca8);
                cursor: pointer;
            }
        `;
        document.head.appendChild(style);
    }

    function ensureWallpaperDom() {
        injectGlobalThemeStyles();
        if (wallpaperRootEl && document.body.contains(wallpaperRootEl)) return;

        wallpaperRootEl = document.createElement("div");
        wallpaperRootEl.id = "sf-wallpaper-root";

        wallpaperImgEl = document.createElement("img");
        wallpaperImgEl.id = "sf-wallpaper-img";
        wallpaperImgEl.alt = "";
        wallpaperImgEl.style.display = "none";

        wallpaperVideoEl = document.createElement("video");
        wallpaperVideoEl.id = "sf-wallpaper-video";
        wallpaperVideoEl.muted = true;
        wallpaperVideoEl.loop = true;
        wallpaperVideoEl.autoplay = true;
        wallpaperVideoEl.playsInline = true;
        wallpaperVideoEl.style.display = "none";

        const dimEl = document.createElement("div");
        dimEl.id = "sf-wallpaper-dim";

        wallpaperRootEl.appendChild(wallpaperImgEl);
        wallpaperRootEl.appendChild(wallpaperVideoEl);
        wallpaperRootEl.appendChild(dimEl);

        document.body.insertBefore(wallpaperRootEl, document.body.firstChild);
    }

    function getActiveAccentHex() {
        if (settings.colorPreset === "custom") {
            return settings.customHex || "#ff5ca8";
        }
        if (settings.colorPreset === "auto") {
            return settings.extractedHex || "#a855f7";
        }
        const found = COLOR_PRESETS.find((p) => p.id === settings.colorPreset);
        return found ? found.hex : "#ff5ca8";
    }

    function applyCssVariables() {
        ensureWallpaperDom();
        const root = document.documentElement;

        const isThemeActive = Boolean(settings.enabled);
        root.setAttribute("data-sf-theme-active", isThemeActive ? "true" : "false");
        if (typeof syncWindowControls === "function") setTimeout(syncWindowControls, 0);
        root.setAttribute("data-sf-has-bg-blur", settings.bgBlurPx > 0 ? "true" : "false");
        root.setAttribute(
            "data-sf-glass-blur-on",
            !settings.turboMode && settings.glassBlurPx > 0 ? "true" : "false"
        );

        const hex = getActiveAccentHex();
        const bright = brightenHex(hex, 26);
        const { r, g, b } = hexToRgb(hex);

        root.style.setProperty("--sf-accent", hex);
        root.style.setProperty("--sf-accent-bright", bright);
        root.style.setProperty("--sf-accent-rgb", `${r}, ${g}, ${b}`);

        root.style.setProperty("--sf-wp-dim", String((settings.dimPercent / 100).toFixed(2)));
        root.style.setProperty("--sf-wp-blur", `${settings.bgBlurPx}px`);
        // Чуть увеличиваем scale при размытии фона, чтобы по краям не появлялся ореол
        const scale = settings.bgBlurPx > 0 ? (1 + settings.bgBlurPx * 0.004).toFixed(3) : "1";
        root.style.setProperty("--sf-wp-scale", scale);

        root.style.setProperty(
            "--sf-panel-alpha",
            String((settings.panelOpacityPercent / 100).toFixed(2))
        );
        root.style.setProperty("--sf-glass-blur", `${settings.glassBlurPx}px`);
        root.style.setProperty("--sf-wp-pos-x", `${settings.posX}%`);
        root.style.setProperty("--sf-wp-pos-y", `${settings.posY}%`);
        root.style.setProperty("--sf-wp-fit", settings.fitMode || "cover");
    }

    function getCurrentTrackCoverUrl() {
        const item = Spicetify.Player.data?.item || Spicetify.Player.data?.track;
        if (!item) return "";
        let url = "";
        if (Array.isArray(item.images) && item.images.length > 0) {
            const sorted = item.images
                .filter((i) => i?.url)
                .slice()
                .sort((a, b) => (b.width || 0) - (a.width || 0));
            url = sorted[0]?.url || "";
        }
        if (!url) {
            url =
                item.metadata?.image_xlarge_url ||
                item.metadata?.image_large_url ||
                item.album?.images?.[0]?.url ||
                "";
        }
        if (url.startsWith("spotify:image:")) {
            url = "https://i.scdn.co/image/" + url.slice("spotify:image:".length);
        }
        return url;
    }

    function releaseActiveObjectUrl() {
        if (activeObjectUrl) {
            try {
                URL.revokeObjectURL(activeObjectUrl);
            } catch (_) {}
            activeObjectUrl = null;
        }
    }

    async function applyActiveWallpaperMedia() {
        ensureWallpaperDom();
        applyCssVariables();

        if (!settings.enabled) {
            wallpaperVideoEl.pause();
            return;
        }

        if (settings.activeWallpaperId === TRACK_COVER_ID) {
            releaseActiveObjectUrl();
            const cover = getCurrentTrackCoverUrl();
            activeMediaType = cover ? "image" : "none";
            wallpaperVideoEl.pause();
            wallpaperVideoEl.style.display = "none";
            if (cover) {
                wallpaperImgEl.src = cover;
                wallpaperImgEl.style.display = "block";
                if (settings.colorPreset === "auto") {
                    settings.extractedHex = await extractVibrantAccentFromImageSource(cover);
                    applyCssVariables();
                }
            } else {
                wallpaperImgEl.style.display = "none";
            }
            return;
        }

        const entry = await dbGetWallpaper(settings.activeWallpaperId);
        releaseActiveObjectUrl();

        if (!entry) {
            activeMediaType = "none";
            wallpaperImgEl.style.display = "none";
            wallpaperVideoEl.pause();
            wallpaperVideoEl.style.display = "none";
            return;
        }

        let srcUrl = entry.remoteUrl || "";
        if (entry.blob) {
            activeObjectUrl = URL.createObjectURL(entry.blob);
            srcUrl = activeObjectUrl;
        }

        if (entry.accentHex) {
            settings.extractedHex = entry.accentHex;
        } else if (srcUrl && entry.mediaKind !== "video") {
            settings.extractedHex = await extractVibrantAccentFromImageSource(srcUrl);
        }

        if (entry.mediaKind === "video") {
            activeMediaType = "video";
            wallpaperImgEl.style.display = "none";
            wallpaperVideoEl.src = srcUrl;
            wallpaperVideoEl.style.display = "block";
            if (!document.hidden) {
                wallpaperVideoEl.play().catch(() => {});
            }
        } else {
            activeMediaType = "image";
            wallpaperVideoEl.pause();
            wallpaperVideoEl.removeAttribute("src");
            wallpaperVideoEl.style.display = "none";
            wallpaperImgEl.src = srcUrl;
            wallpaperImgEl.style.display = "block";
        }

        applyCssVariables();
    }

    // Экономия 100% GPU/CPU во время игры в Dota 2: если окно Spotify свёрнуто, ставим видео и анимации на паузу
    function syncWindowVisibility() {
        document.documentElement.setAttribute(
            "data-sf-window-hidden",
            document.hidden ? "true" : "false"
        );
        if (!wallpaperVideoEl || activeMediaType !== "video" || !settings.enabled) return;
        if (document.hidden) {
            wallpaperVideoEl.pause();
        } else {
            wallpaperVideoEl.play().catch(() => {});
        }
    }
    document.addEventListener("visibilitychange", syncWindowVisibility);
    syncWindowVisibility();

    Spicetify.Player.addEventListener("songchange", async () => {
        if (!settings.enabled) return;

        if (settings.activeWallpaperId === TRACK_COVER_ID) {
            setTimeout(() => applyActiveWallpaperMedia(), 200);
            return;
        }

        if (settings.rotateOnSongChange) {
            try {
                const all = await dbGetAllWallpapers();
                if (all.length > 1) {
                    const others = all.filter((w) => w.id !== settings.activeWallpaperId);
                    const pick = others[Math.floor(Math.random() * others.length)];
                    if (pick) {
                        settings.activeWallpaperId = pick.id;
                        saveSettings();
                        await applyActiveWallpaperMedia();
                    }
                }
            } catch (_) {}
        }
    });

    // ---------------------------------------------------------
    // Добавление нового фона (файл / буфер обмена Ctrl+V / URL)
    // ---------------------------------------------------------
    // Сжимаем гигантские (>2560px) статичные PNG/BMP из буфера обмена до оптимального 2K WebP, чтобы не забивать видеопамять
    function optimizeLargeStaticImage(file) {
        return new Promise((resolve) => {
            const mime = (file.type || "").toLowerCase();
            if (mime === "image/gif" || /\.gif$/i.test(file.name || "") || file.size < 1800 * 1024) {
                resolve(file);
                return;
            }
            const tmpUrl = URL.createObjectURL(file);
            const img = new Image();
            const cleanup = () => setTimeout(() => URL.revokeObjectURL(tmpUrl), 500);
            img.onload = () => {
                const maxDim = 2560;
                if (img.width <= maxDim && img.height <= maxDim && file.size < 4 * 1024 * 1024) {
                    cleanup();
                    resolve(file);
                    return;
                }
                try {
                    const scale = Math.min(maxDim / img.width, maxDim / img.height, 1);
                    const c = document.createElement("canvas");
                    c.width = Math.round(img.width * scale);
                    c.height = Math.round(img.height * scale);
                    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
                    c.toBlob(
                        (outBlob) => {
                            cleanup();
                            resolve(outBlob || file);
                        },
                        "image/webp",
                        0.9
                    );
                } catch (_) {
                    cleanup();
                    resolve(file);
                }
            };
            img.onerror = () => {
                cleanup();
                resolve(file);
            };
            img.src = tmpUrl;
        });
    }

    async function addWallpaperFromFile(file) {
        if (!file) return null;
        const mime = (file.type || "").toLowerCase();
        const name = file.name || "Аниме-арт";
        const isVideo =
            mime.startsWith("video/") || /\.(mp4|webm)$/i.test(name);
        const isImage =
            mime.startsWith("image/") || /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(name);

        if (!isVideo && !isImage) {
            Spicetify.showNotification("Поддерживаются картинки, GIF, MP4 и WebM", true);
            return null;
        }

        const storedBlob = isImage ? await optimizeLargeStaticImage(file) : file;
        const { thumb, accent } = await createThumbnailDataUrl(storedBlob, isVideo);
        const entry = {
            id: "wp_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
            name,
            mediaKind: isVideo ? "video" : "image",
            isGif: mime === "image/gif" || /\.gif$/i.test(name),
            blob: storedBlob,
            remoteUrl: "",
            thumbDataUrl: thumb,
            accentHex: accent,
            createdAt: Date.now(),
        };

        await dbSaveWallpaper(entry);
        settings.activeWallpaperId = entry.id;
        settings.extractedHex = accent;
        settings.enabled = true;
        saveSettings();
        await applyActiveWallpaperMedia();
        return entry;
    }

    async function addWallpaperFromUrl(rawUrl) {
        const url = (rawUrl || "").trim();
        if (!/^https?:\/\//i.test(url)) {
            Spicetify.showNotification("Вставь прямую ссылку (https://...) на картинку, GIF или MP4", true);
            return null;
        }

        const isVideo = /\.(mp4|webm)(\?.*)?$/i.test(url);
        const isGif = /\.gif(\?.*)?$/i.test(url);

        // Пробуем скачать в Blob, чтобы обойти CORS и работать даже оффлайн
        let blob = null;
        let thumb = "";
        let accent = "#ff5ca8";

        try {
            const resp = await fetch(url);
            if (resp.ok) {
                const fetchedBlob = await resp.blob();
                if (
                    fetchedBlob.type.startsWith("image/") ||
                    fetchedBlob.type.startsWith("video/")
                ) {
                    blob = fetchedBlob;
                    const meta = await createThumbnailDataUrl(
                        blob,
                        isVideo || fetchedBlob.type.startsWith("video/")
                    );
                    thumb = meta.thumb;
                    accent = meta.accent;
                }
            }
        } catch (_) {
            // Если хост не отдаёт CORS для fetch, сохраняем прямую ссылку для <img>/<video>
            if (!isVideo) {
                accent = await extractVibrantAccentFromImageSource(url);
            }
        }

        const entry = {
            id: "wp_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
            name: url.split("/").pop()?.split("?")[0] || "Фон по ссылке",
            mediaKind: isVideo ? "video" : "image",
            isGif,
            blob,
            remoteUrl: blob ? "" : url,
            thumbDataUrl: thumb || (!isVideo ? url : ""),
            accentHex: accent,
            createdAt: Date.now(),
        };

        await dbSaveWallpaper(entry);
        settings.activeWallpaperId = entry.id;
        settings.extractedHex = accent;
        settings.enabled = true;
        saveSettings();
        await applyActiveWallpaperMedia();
        return entry;
    }

    // ---------------------------------------------------------
    // UI Модального окна Theme & Anime Wallpaper Studio
    // ---------------------------------------------------------
    async function openThemeStudioModal() {
        ensureWallpaperDom();

        const container = document.createElement("div");
        container.className = "sf-ts-wrap";

        // 1. Главный тумблер + авто-смена из галереи
        const headerRow = document.createElement("div");
        headerRow.className = "sf-ts-row";

        const enableLabel = document.createElement("label");
        enableLabel.style.display = "flex";
        enableLabel.style.alignItems = "center";
        enableLabel.style.gap = "8px";
        enableLabel.style.cursor = "pointer";
        enableLabel.style.fontWeight = "700";
        const enableCb = document.createElement("input");
        enableCb.type = "checkbox";
        enableCb.checked = settings.enabled;
        enableCb.style.width = "17px";
        enableCb.style.height = "17px";
        enableCb.style.accentColor = "var(--sf-accent, #ff5ca8)";
        enableCb.onchange = () => {
            settings.enabled = enableCb.checked;
            saveSettings();
            applyActiveWallpaperMedia();
        };
        const enableSpan = document.createElement("span");
        enableSpan.textContent = "✨ Включить кастомную тему и прозрачное стекло";
        enableLabel.appendChild(enableCb);
        enableLabel.appendChild(enableSpan);

        const rotateLabel = document.createElement("label");
        rotateLabel.style.display = "flex";
        rotateLabel.style.alignItems = "center";
        rotateLabel.style.gap = "7px";
        rotateLabel.style.cursor = "pointer";
        rotateLabel.style.fontSize = "12px";
        const rotateCb = document.createElement("input");
        rotateCb.type = "checkbox";
        rotateCb.checked = settings.rotateOnSongChange;
        rotateCb.style.accentColor = "var(--sf-accent, #ff5ca8)";
        rotateCb.onchange = () => {
            settings.rotateOnSongChange = rotateCb.checked;
            saveSettings();
        };
        const rotateSpan = document.createElement("span");
        rotateSpan.textContent = "🔀 Менять карточку из галереи на каждом треке";
        rotateLabel.appendChild(rotateCb);
        rotateLabel.appendChild(rotateSpan);

        const turboLabel = document.createElement("label");
        turboLabel.style.display = "flex";
        turboLabel.style.alignItems = "center";
        turboLabel.style.gap = "7px";
        turboLabel.style.cursor = "pointer";
        turboLabel.style.fontSize = "12px";
        turboLabel.title = "Отключает тяжёлый шейдер backdrop-filter на скроллящихся списках — даёт максимальный FPS без лагов";
        const turboCb = document.createElement("input");
        turboCb.type = "checkbox";
        turboCb.checked = settings.turboMode !== false;
        turboCb.style.accentColor = "var(--sf-accent, #ff5ca8)";
        turboCb.onchange = () => {
            settings.turboMode = turboCb.checked;
            saveSettings();
            applyCssVariables();
        };
        const turboSpan = document.createElement("span");
        turboSpan.textContent = "⚡ Турбо FPS (без лагов скролла)";
        turboLabel.appendChild(turboCb);
        turboLabel.appendChild(turboSpan);

        headerRow.appendChild(enableLabel);
        headerRow.appendChild(turboLabel);
        headerRow.appendChild(rotateLabel);
        container.appendChild(headerRow);

        // 2. Зона загрузки: кнопка с ПК, Drag & Drop, Ctrl+V из буфера и URL
        const dropzone = document.createElement("div");
        dropzone.className = "sf-ts-dropzone";

        const fileInput = document.createElement("input");
        fileInput.type = "file";
        fileInput.accept = "image/*,video/mp4,video/webm";
        fileInput.multiple = true;
        fileInput.style.display = "none";

        const uploadBtn = document.createElement("button");
        uploadBtn.className = "sf-ts-btn";
        uploadBtn.textContent = "📁 Выбрать арт / GIF / MP4 с ПК";
        uploadBtn.onclick = () => fileInput.click();

        const dropHint = document.createElement("span");
        dropHint.style.fontSize = "12px";
        dropHint.style.opacity = "0.8";
        dropHint.innerHTML =
            "или перетащи файл сюда, либо нажми <strong>Ctrl + V</strong> (скопировав любую картинку в браузере/ТГ/Дискорде!)";

        fileInput.onchange = async () => {
            const files = Array.from(fileInput.files || []);
            for (const f of files) {
                await addWallpaperFromFile(f);
            }
            fileInput.value = "";
            enableCb.checked = settings.enabled;
            await renderGallery();
            renderColorChips();
            Spicetify.showNotification("🎨 Фон обновлён!");
        };

        dropzone.ondragover = (e) => {
            e.preventDefault();
            dropzone.classList.add("dragover");
        };
        dropzone.ondragleave = () => dropzone.classList.remove("dragover");
        dropzone.ondrop = async (e) => {
            e.preventDefault();
            dropzone.classList.remove("dragover");
            const files = Array.from(e.dataTransfer?.files || []);
            for (const f of files) {
                await addWallpaperFromFile(f);
            }
            enableCb.checked = settings.enabled;
            await renderGallery();
            renderColorChips();
            if (files.length > 0) Spicetify.showNotification("🎨 Фон добавлен в галерею!");
        };

        dropzone.appendChild(fileInput);
        dropzone.appendChild(uploadBtn);
        dropzone.appendChild(dropHint);
        container.appendChild(dropzone);

        // Вставка по URL
        const urlRow = document.createElement("div");
        urlRow.className = "sf-ts-row";
        const urlInput = document.createElement("input");
        urlInput.type = "text";
        urlInput.className = "sf-ts-input";
        urlInput.placeholder = "Или вставь прямую ссылку на аниме-арт / GIF / MP4 (https://...)";
        const urlBtn = document.createElement("button");
        urlBtn.className = "sf-ts-btn secondary";
        urlBtn.textContent = "🔗 Добавить по ссылке";
        urlBtn.onclick = async () => {
            if (!urlInput.value.trim()) return;
            urlBtn.textContent = "Загрузка...";
            const added = await addWallpaperFromUrl(urlInput.value);
            urlBtn.textContent = "🔗 Добавить по ссылке";
            if (added) {
                urlInput.value = "";
                enableCb.checked = settings.enabled;
                await renderGallery();
                renderColorChips();
                Spicetify.showNotification("🎨 Фон по ссылке установлен!");
            }
        };
        urlRow.appendChild(urlInput);
        urlRow.appendChild(urlBtn);
        container.appendChild(urlRow);

        // 3. Мини-галерея сохранённых фотокарточек
        const galleryEl = document.createElement("div");
        galleryEl.className = "sf-ts-gallery";
        container.appendChild(galleryEl);

        async function renderGallery() {
            const items = await dbGetAllWallpapers();
            galleryEl.innerHTML = "";

            // Спец-карточка: Обложка играющего сейчас трека на весь Spotify
            const coverCard = document.createElement("div");
            coverCard.className =
                "sf-ts-card" + (settings.activeWallpaperId === TRACK_COVER_ID ? " active" : "");
            coverCard.innerHTML = `<span>💿 Обложка<br>текущего трека</span>`;
            coverCard.onclick = async () => {
                settings.activeWallpaperId = TRACK_COVER_ID;
                settings.enabled = true;
                enableCb.checked = true;
                saveSettings();
                await applyActiveWallpaperMedia();
                await renderGallery();
                renderColorChips();
            };
            galleryEl.appendChild(coverCard);

            for (const item of items) {
                const card = document.createElement("div");
                card.className =
                    "sf-ts-card" + (settings.activeWallpaperId === item.id ? " active" : "");
                card.title = item.name || "Фон";

                if (item.thumbDataUrl) {
                    const img = document.createElement("img");
                    img.src = item.thumbDataUrl;
                    img.alt = "";
                    card.appendChild(img);
                } else {
                    const txt = document.createElement("span");
                    txt.textContent = item.mediaKind === "video" ? "🎬 Видео" : "🖼 Арт";
                    card.appendChild(txt);
                }

                if (item.mediaKind === "video" || item.isGif) {
                    const badge = document.createElement("span");
                    badge.className = "sf-ts-card-badge";
                    badge.textContent = item.mediaKind === "video" ? "MP4" : "GIF";
                    card.appendChild(badge);
                }

                const delBtn = document.createElement("button");
                delBtn.className = "sf-ts-card-del";
                delBtn.title = "Удалить из галереи";
                delBtn.textContent = "✕";
                delBtn.onclick = async (e) => {
                    e.stopPropagation();
                    await dbDeleteWallpaper(item.id);
                    if (settings.activeWallpaperId === item.id) {
                        const rest = await dbGetAllWallpapers();
                        settings.activeWallpaperId = rest[0]?.id || "";
                        saveSettings();
                        await applyActiveWallpaperMedia();
                    }
                    await renderGallery();
                };
                card.appendChild(delBtn);

                card.onclick = async () => {
                    settings.activeWallpaperId = item.id;
                    settings.enabled = true;
                    enableCb.checked = true;
                    saveSettings();
                    await applyActiveWallpaperMedia();
                    await renderGallery();
                    renderColorChips();
                };

                galleryEl.appendChild(card);
            }
        }

        // 4. Акцентный цвет интерфейса Spotify (Пресеты + Палитра)
        const colorsRow = document.createElement("div");
        colorsRow.className = "sf-ts-colors";

        const colorPicker = document.createElement("input");
        colorPicker.type = "color";
        colorPicker.value = settings.customHex || "#ff5ca8";
        colorPicker.title = "Выбрать любой свой цвет акцента";
        colorPicker.style.width = "30px";
        colorPicker.style.height = "28px";
        colorPicker.style.border = "none";
        colorPicker.style.background = "transparent";
        colorPicker.style.cursor = "pointer";
        colorPicker.oninput = () => {
            settings.colorPreset = "custom";
            settings.customHex = colorPicker.value;
            saveSettings();
            applyCssVariables();
            renderColorChips();
        };

        // Чипы создаются один раз, renderColorChips только переносит «active». Пересоздавать их
        // по клику нельзя: кликнутый чип пропал бы из окна раньше, чем клик дойдёт до оверлея
        // Spicetify.PopupModal, а тот закрывает окно, если цель клика уже не внутри него.
        const colorChips = COLOR_PRESETS.map((pr) => {
            const chip = document.createElement("button");
            chip.className = "sf-ts-color-chip";
            chip.textContent = pr.label;
            chip.onclick = () => {
                settings.colorPreset = pr.id;
                saveSettings();
                applyCssVariables();
                renderColorChips();
            };
            colorsRow.appendChild(chip);
            return chip;
        });
        colorsRow.appendChild(colorPicker);

        function renderColorChips() {
            COLOR_PRESETS.forEach((pr, i) => {
                colorChips[i].classList.toggle("active", settings.colorPreset === pr.id);
            });
        }

        renderColorChips();
        container.appendChild(colorsRow);

        // 5. Живые ползунки настройки фона, стекла и позиции лица персонажа
        const slidersGrid = document.createElement("div");
        slidersGrid.className = "sf-ts-sliders";

        function addSlider(title, min, max, initialVal, unit, onInput) {
            const box = document.createElement("div");
            box.className = "sf-ts-slider-box";
            const head = document.createElement("div");
            head.className = "sf-ts-slider-head";
            const nameSpan = document.createElement("span");
            nameSpan.textContent = title;
            const valSpan = document.createElement("span");
            valSpan.textContent = `${initialVal}${unit}`;
            head.appendChild(nameSpan);
            head.appendChild(valSpan);

            const range = document.createElement("input");
            range.type = "range";
            range.min = String(min);
            range.max = String(max);
            range.value = String(initialVal);
            range.oninput = () => {
                const v = Number(range.value);
                valSpan.textContent = `${v}${unit}`;
                onInput(v);
            };

            box.appendChild(head);
            box.appendChild(range);
            slidersGrid.appendChild(box);
        }

        addSlider("Затемнение фона (читаемость текста)", 0, 90, settings.dimPercent, "%", (v) => {
            settings.dimPercent = v;
            saveSettings();
            applyCssVariables();
        });

        addSlider("Плотность панелей Spotify (стекло)", 10, 92, settings.panelOpacityPercent, "%", (v) => {
            settings.panelOpacityPercent = v;
            saveSettings();
            applyCssVariables();
        });

        addSlider("Размытие самой картинки", 0, 32, settings.bgBlurPx, "px", (v) => {
            settings.bgBlurPx = v;
            saveSettings();
            applyCssVariables();
        });

        addSlider("Матовость стекла панелей", 0, 24, settings.glassBlurPx, "px", (v) => {
            settings.glassBlurPx = v;
            saveSettings();
            applyCssVariables();
        });

        addSlider("Сдвиг арта по вертикали (лицо в кадр)", 0, 100, settings.posY, "%", (v) => {
            settings.posY = v;
            saveSettings();
            applyCssVariables();
        });

        addSlider("Сдвиг арта по горизонтали", 0, 100, settings.posX, "%", (v) => {
            settings.posX = v;
            saveSettings();
            applyCssVariables();
        });

        container.appendChild(slidersGrid);

        // Перехват Ctrl+V прямо пока открыто окно студии тем!
        async function onPasteHandler(e) {
            if (!document.body.contains(container)) {
                window.removeEventListener("paste", onPasteHandler);
                return;
            }
            if (e.target === urlInput) return;

            const items = Array.from(e.clipboardData?.items || []);
            for (const item of items) {
                if (item.kind === "file") {
                    const blob = item.getAsFile();
                    if (blob) {
                        e.preventDefault();
                        await addWallpaperFromFile(blob);
                        enableCb.checked = settings.enabled;
                        await renderGallery();
                        renderColorChips();
                        Spicetify.showNotification("🎨 Картинка из буфера (Ctrl+V) установлена на фон!");
                        return;
                    }
                }
            }
        }
        window.addEventListener("paste", onPasteHandler);

        await renderGallery();

        Spicetify.PopupModal.display({
            title: "🎨 Студия темы и аниме-фонов Spotify",
            content: container,
            isLarge: true,
        });
    }

    // Кнопка палитры 🎨 в верхней панели Spotify (Topbar)
    if (Spicetify.Topbar?.Button) {
        const btn = new Spicetify.Topbar.Button(
            "🎨 Тема и аниме-фон Spotify (Theme Studio)",
            ICON_PALETTE_SVG,
            () => openThemeStudioModal()
        );
        (window.__sfHub = window.__sfHub || []).push({ id: "theme", title: "Тема и фон", desc: "Обои, GIF/MP4, акцентный цвет", group: "look", order: 1, icon: ICON_PALETTE_SVG, open: () => openThemeStudioModal(), button: btn });
    } else if (Spicetify.Playbar?.Button) {
        new Spicetify.Playbar.Button(
            "🎨 Тема и фон Spotify",
            "heart",
            () => openThemeStudioModal()
        ).register();
    }

    // Горячая клавиша внутри Spotify (Ctrl + Shift + B — быстро открыть студию фона)
    if (Spicetify.Keyboard?.registerShortcut) {
        try {
            Spicetify.Keyboard.registerShortcut(
                { key: "b", ctrl: true, shift: true },
                () => openThemeStudioModal()
            );
        } catch (_) {}
    }

    // ------------------------------------------------------------------
    // Прозрачные кнопки окна. Нативные «свернуть / развернуть / закрыть» Spotify рисует
    // на полупрозрачной чёрной плашке, которая уродливо видна поверх обоев темы и
    // полноэкранных пультов. Прячем нативные кнопки (тот же внутренний API, что
    // использует Cinema-режим Spotify) и рисуем свои: только иконки, без фона.
    // Включаются при активной теме или по запросу других расширений
    // (window.__sfWindowControls.acquire/release — «Моя волна», «Карта жанров»).
    // ------------------------------------------------------------------
    const WC_ID = "sf-window-controls";
    const WIN_STATE = { NORMAL: 1, MAXIMIZED: 2, MINIMIZED: 3 };
    // Расширение стартует раньше, чем Spotify создаст платформу: до этого Spicetify.Platform пуст, а
    // NativeAPI / FocusMainWindowAPI обёртка Spicetify переносит туда позже, опросом раз в 50 мс.
    // Тема включается сразу, поэтому первые вызовы syncWindowControls приходят раньше API — ждём его
    // тем же шагом. Через 2 минуты без API считаем, что в этой версии Spotify его нет.
    const WC_RETRY_MS = 50;
    const WC_WAIT_MS = 120000;
    // Пока ждём, картинку обоев не показываем (data-sf-wc-wait): на почти чёрном фоне загрузки нативная
    // полупрозрачная плашка не видна, а поверх обоев — тёмный прямоугольник в углу. Дольше 5 с обои
    // не держим: на очень медленном старте лучше плашка, чем пустое окно.
    const WC_HOLD_WALLPAPER_MS = 5000;
    const wcLoadedAt = Date.now();
    let wcRetryTimer = 0;
    const wcReasons = new Set();
    let wcShown = false;
    let wcPatched = false;

    function getWindowApis() {
        const P = Spicetify.Platform || {};
        const native = P.NativeAPI;
        const ws = P.FocusMainWindowAPI?._windowStateClient;
        const ok =
            native && typeof native.setWindowButtonsVisibility === "function" &&
            ws && typeof ws.setWindowState === "function" && typeof ws.closeWindow === "function";
        return ok ? { native, ws } : null;
    }

    // Spotify сам возвращает нативные кнопки (выход из Cinema / полноэкранного режима) —
    // пока наши кнопки включены, держим нативные скрытыми.
    function patchNativeVisibility(native) {
        if (wcPatched) return;
        wcPatched = true;
        const orig = native.setWindowButtonsVisibility.bind(native);
        native.__sfOrigSetVisibility = orig;
        native.setWindowButtonsVisibility = (visible) => orig(wcShown ? false : visible);
        // Высоту заголовка Spotify задаёт и после запуска (эффект зума в интерфейсе). Теперь наше
        // «спрятать» приходит раньше этого пересчёта, поэтому повторяем его после — на случай, если
        // нативная часть вместе с новой высотой вернёт свои кнопки.
        const cm = Spicetify.Platform?.ControlMessageAPI;
        if (cm && typeof cm.setTitlebarHeight === "function") {
            const setHeight = cm.setTitlebarHeight.bind(cm);
            cm.setTitlebarHeight = (h) =>
                Promise.resolve(setHeight(h)).finally(() => {
                    if (wcShown) Promise.resolve(orig(false)).catch(() => {});
                });
        }
    }

    function ensureWcStyles() {
        if (document.getElementById(WC_ID + "-css")) return;
        const st = document.createElement("style");
        st.id = WC_ID + "-css";
        st.textContent = `
            #${WC_ID} {
                position: fixed;
                top: 0;
                right: 0;
                z-index: 2147483000;
                display: flex;
                -webkit-app-region: no-drag;
            }
            /* Нативные кнопки только спрятаны: Windows по-прежнему отдаёт клики в их зоны
               (свернуть / развернуть / закрыть — по 54×64 px страницы от правого края,
               масштабируются вместе с зумом Spotify). Наши кнопки повторяют эти зоны точь-в-точь,
               иначе при зуме ≠ 100% «Свернуть» частично попадает в зону «Развернуть». */
            #${WC_ID} button {
                width: 54px;
                height: 64px;
                border: 0;
                padding: 0;
                margin: 0;
                background: transparent;
                color: rgba(255, 255, 255, 0.9);
                font-family: "Segoe Fluent Icons", "Segoe MDL2 Assets";
                font-size: 10px;
                cursor: default;
                -webkit-app-region: no-drag;
                transition: background-color 0.12s, color 0.12s;
                text-shadow: 0 0 6px rgba(0, 0, 0, 0.55);
            }
            #${WC_ID} button:hover { background: rgba(255, 255, 255, 0.1); color: #fff; }
            #${WC_ID} button:active { background: rgba(255, 255, 255, 0.06); }
            #${WC_ID} button.sf-wc-close:hover { background: #c42b1c; color: #fff; text-shadow: none; }
            html:fullscreen #${WC_ID}, :fullscreen ~ #${WC_ID} { display: none; }
        `;
        document.head.appendChild(st);
    }

    async function getWinState(ws) {
        try {
            const r = await ws.getWindowState({});
            return r?.state || 0;
        } catch (_) {
            return 0;
        }
    }

    async function refreshMaxIcon() {
        const apis = getWindowApis();
        const btn = document.querySelector(`#${WC_ID} .sf-wc-max`);
        if (!apis || !btn) return;
        const maxed = (await getWinState(apis.ws)) === WIN_STATE.MAXIMIZED;
        btn.textContent = maxed ? "\uE923" : "\uE922";
        btn.title = maxed ? "Свернуть в окно" : "Развернуть";
    }

    function buildWindowControls(apis) {
        ensureWcStyles();
        const box = document.createElement("div");
        box.id = WC_ID;
        const mk = (cls, glyph, title, fn) => {
            const b = document.createElement("button");
            b.type = "button";
            b.className = cls;
            b.textContent = glyph;
            b.title = title;
            b.setAttribute("aria-label", title);
            b.addEventListener("click", (e) => {
                e.stopPropagation();
                Promise.resolve(fn()).catch((err) => console.warn("[ThemeStudio] window control failed:", err));
            });
            return b;
        };
        box.append(
            mk("sf-wc-min", "\uE921", "Свернуть", () => apis.ws.setWindowState({ state: WIN_STATE.MINIMIZED })),
            mk("sf-wc-max", "\uE922", "Развернуть", async () => {
                const cur = await getWinState(apis.ws);
                await apis.ws.setWindowState({ state: cur === WIN_STATE.MAXIMIZED ? WIN_STATE.NORMAL : WIN_STATE.MAXIMIZED });
                setTimeout(refreshMaxIcon, 150);
            }),
            mk("sf-wc-close", "\uE8BB", "Закрыть", () => apis.ws.closeWindow({}))
        );
        document.body.appendChild(box);
        refreshMaxIcon();
    }

    let wcResizeTimer = 0;
    function onWcResize() {
        clearTimeout(wcResizeTimer);
        wcResizeTimer = setTimeout(refreshMaxIcon, 200);
    }
    function onWcFullscreen() {
        const box = document.getElementById(WC_ID);
        if (box) box.style.display = document.fullscreenElement ? "none" : "";
    }

    function holdWallpaper(on) {
        if (on) document.documentElement.setAttribute("data-sf-wc-wait", "true");
        else document.documentElement.removeAttribute("data-sf-wc-wait");
    }

    function syncWindowControls() {
        const want = Boolean(settings.enabled) || wcReasons.size > 0;
        if (want === wcShown) {
            holdWallpaper(false);
            return;
        }
        const apis = getWindowApis();
        if (!apis) {
            // Без этого ожидания при запуске оставались нативные кнопки на чёрной плашке поверх обоев —
            // до первого вызова, который снова дёрнет синхронизацию («Моя волна», правка темы).
            const waited = Date.now() - wcLoadedAt;
            if (!wcRetryTimer && waited < WC_WAIT_MS) {
                wcRetryTimer = setTimeout(() => {
                    wcRetryTimer = 0;
                    syncWindowControls();
                }, WC_RETRY_MS);
            }
            holdWallpaper(Boolean(settings.enabled) && waited < WC_HOLD_WALLPAPER_MS);
            return; // API так и не появилось (другая версия Spotify) — остаются нативные кнопки
        }
        holdWallpaper(false);
        patchNativeVisibility(apis.native);
        wcShown = want;
        const orig = apis.native.__sfOrigSetVisibility;
        if (want) {
            Promise.resolve(orig(false)).catch(() => {});
            if (!document.getElementById(WC_ID)) buildWindowControls(apis);
            window.addEventListener("resize", onWcResize);
            document.addEventListener("fullscreenchange", onWcFullscreen);
        } else {
            document.getElementById(WC_ID)?.remove();
            window.removeEventListener("resize", onWcResize);
            document.removeEventListener("fullscreenchange", onWcFullscreen);
            if (!document.fullscreenElement) Promise.resolve(orig(true)).catch(() => {});
        }
    }

    window.__sfWindowControls = {
        acquire(reason) {
            wcReasons.add(String(reason || "ext"));
            syncWindowControls();
        },
        release(reason) {
            wcReasons.delete(String(reason || "ext"));
            syncWindowControls();
        },
        get active() {
            return wcShown;
        },
    };

    // Сторож для «Совместимость со Spotify»: правила темы цепляются за классы Spotify, часть из них
    // обфусцирована (venMPE3Qit…) и меняется при обновлениях. Если класса больше нет ни в одном стиле
    // Spotify — правило мёртвое, и цветные плашки поверх обоев вернутся. Сообщаем, сколько и какие.
    // Классы, которые Spotify ставит из JS, но без собственного CSS-правила — в его стилях их не найти
    const THEME_JS_ONLY_CLASSES = /^(sf-|GenericModal$)/;
    function registerThemeHealthCheck() {
        const core = window.SFCore;
        if (!core?.health?.register || !core.css?.missingClasses) return false;
        core.health.register({
            id: "theme-layers",
            label: "Слои темы",
            features: "Theme Studio: прозрачные панели, без цветных плашек поверх обоев",
            run: async () => {
                const style = document.getElementById("sf-theme-studio-styles");
                if (!style) return ["skip", "тема выключена"];
                const res = await core.css.missingClasses(style.textContent, { scope: "data-sf-theme-active", ignore: THEME_JS_ONLY_CLASSES });
                if (!res) return ["skip", "стили Spotify ещё не загрузились"];
                if (!res.missing.length) return ["ok", ""];
                const shown = res.missing.slice(0, 4).join(", ") + (res.missing.length > 4 ? "…" : "");
                return [
                    res.missing.length >= 6 ? "fail" : "warn",
                    `Spotify переименовал ${res.missing.length} из ${res.total} классов: ${shown}`,
                ];
            },
        });
        return true;
    }
    if (!registerThemeHealthCheck()) window.addEventListener("sfcore-ready", registerThemeHealthCheck, { once: true });

    applyActiveWallpaperMedia();
    console.log("[ThemeStudio] Плагин кастомной темы и фонов успешно загружен.");
})();

// NAME: Lyrics Cinema Visual (MS Store Style)
// AUTHOR: Antigravity
// DESCRIPTION: Современный визуал режима «Текст» (как в свежей версии из MS Store): анимированный размытый фон из обложки трека, Cinema-режим с карточкой обложки, плавная глубина и свечение активной строки, плюс активация встроенных флагов перевода текста, Canvas и текста в боковой панели.

(function LyricsCinemaVisualExtension() {
    if (
        !window.Spicetify ||
        !Spicetify.Player ||
        !Spicetify.LocalStorage ||
        !Spicetify.Platform
    ) {
        setTimeout(LyricsCinemaVisualExtension, 300);
        return;
    }

    const FLAGS_INIT_KEY = "sf:lyricsModernFlagsInit_v2";
    const VISUAL_MODE_KEY = "sf:lyricsVisualMode"; // "cinema" | "ambient" | "classic"

    // ---------------------------------------------------------
    // 1. Активация встроенных современных флагов Spotify (1 раз)
    //    - Текст и Cinema-разворот из правой панели Now Playing
    //    - Динамические цвета боковой панели из обложки
    //    - Улучшенный Cinema Mode
    //    - Видео-обложки Canvas (canvas-play-loop)
    //    - Встроенная кнопка перевода текста песен (ALL_LANGUAGES)
    // ---------------------------------------------------------
    function ensureModernSpotifyFlags() {
        if (localStorage.getItem(FLAGS_INIT_KEY) === "1") return false;

        let expOverrides = {};
        try {
            const parsed = JSON.parse(localStorage.getItem("spicetify-exp-features") || "{}");
            if (parsed && typeof parsed === "object") expOverrides = parsed;
        } catch (_) {}

        const desired = {
            enableRightSidebarLyrics: {
                description: "Show lyrics in the right sidebar",
                value: true,
            },
            enableRightSidebarExtractedColors: {
                description: "Extract background color based on artwork image",
                value: true,
            },
            enableImprovedCinemaMode: {
                description: "Enable improved cinema mode",
                value: true,
            },
            enableCanvasNpv: {
                description: "Enables short, looping visuals on tracks.",
                value: "canvas-play-on-hover",
                values: {
                    CONTROL: "control",
                    CANVAS_PLAY_LOOP: "canvas-play-loop",
                    CANVAS_PLAY_ON_HOVER: "canvas-play-on-hover",
                },
            },
            enableLyricsTranslations: {
                description: "Enable Lyrics Translations",
                value: "ALL_LANGUAGES",
                values: {
                    CONTROL: "CONTROL",
                    SYSTEM_LANGUAGE: "SYSTEM_LANGUAGE",
                    ALL_LANGUAGES: "ALL_LANGUAGES",
                },
            },
        };

        for (const [key, cfg] of Object.entries(desired)) {
            expOverrides[key] = { ...(expOverrides[key] || {}), ...cfg };
        }

        try {
            localStorage.setItem("spicetify-exp-features", JSON.stringify(expOverrides));
            localStorage.setItem(FLAGS_INIT_KEY, "1");
        } catch (_) {
            return false;
        }

        // Пробуем также применить через RemoteConfigDebugAPI и перезагрузить интерфейс 1 раз,
        // чтобы expFeatures.js подхватил флаги до старта модулей xpui.js
        (async () => {
            try {
                const debugApi = Spicetify.Platform?.RemoteConfigDebugAPI;
                if (debugApi?.setOverride) {
                    await debugApi.setOverride({ source: "web", type: "boolean", name: "enableRightSidebarLyrics" }, true);
                    await debugApi.setOverride({ source: "web", type: "boolean", name: "enableRightSidebarExtractedColors" }, true);
                    await debugApi.setOverride({ source: "web", type: "boolean", name: "enableImprovedCinemaMode" }, true);
                    await debugApi.setOverride({ source: "web", type: "enum", name: "enableCanvasNpv" }, "canvas-play-on-hover");
                    await debugApi.setOverride({ source: "web", type: "enum", name: "enableLyricsTranslations" }, "ALL_LANGUAGES");
                }
            } catch (_) {}
            setTimeout(() => location.reload(), 150);
        })();

        return true;
    }

    if (ensureModernSpotifyFlags()) {
        return;
    }

    // ---------------------------------------------------------
    // Split Zen Mode (плагин Spotify Rofls): обложку с текстом на весь экран показывает он, и кнопка «Текст» открывает
    // его, а наше оформление не запускается. Не запустился за ZEN_WAIT_MS или сломался при открытии — работает наше,
    // как без плагина. Ожил позже — кнопка снова ведёт в него
    // ---------------------------------------------------------
    const ZEN_WAIT_MS = 20000;
    // Список расширений известен до их запуска, а сами они стартуют в любом порядке
    const zenEnabled = () => Boolean(window.__spicetifySplitZen) || (Spicetify.Config?.extensions || []).includes("split-zen-mode.js");

    function followZen() {
        document.addEventListener("click", (e) => {
            const btn = e.target?.closest?.("button");
            if (!btn || !isLyricsEntry(btn) || !openZenLyrics()) return;
            // Текст Spotify уже открыт — то же нажатие закроет его, иначе он останется под Zen Mode
            if (btn.dataset.active === "true") return;
            e.preventDefault();
            e.stopImmediatePropagation(); // наш обработчик той же кнопки мог уже включиться
        }, true);
        const giveUpAt = Date.now() + ZEN_WAIT_MS;
        const look = () => {
            if (window.__spicetifySplitZen?.open) {
                // Zen Mode ищет текст и вне Spotify, поэтому кнопка нужна и там, где Spotify её погасил
                watchPlayerBarLyricsButton();
                Spicetify.Player.addEventListener("songchange", resetLyricsButtons);
            } else if (Date.now() < giveUpAt) {
                setTimeout(look, 500);
            } else {
                console.warn("[LyricsVisual] Split Zen Mode включён, но не запустился — включаю оформление SpotiFeatures.");
                startOwnView();
            }
        };
        look();
    }

    // false — Zen Mode не открылся: нажатие достаётся Spotify, дальше текст оформляем мы
    function openZenLyrics() {
        const zen = window.__spicetifySplitZen;
        if (!zen?.open) return false;
        try {
            zen.open();
            if (zen.isOpen?.() === false) throw new Error("окно не открылось");
        } catch (err) {
            console.warn("[LyricsVisual] Split Zen Mode не открылся — включаю оформление SpotiFeatures.", err);
            try { zen.close?.(); } catch (_) {}
            startOwnView();
            return false;
        }
        // Он помнит последнюю вкладку (сначала это плейлист), а нажали «Текст». Нет текста — вкладка погашена
        const tab = zen.getOverlay?.()?.querySelector('[data-tab="lyrics"]');
        if (tab && !tab.classList.contains("active")) tab.click();
        return true;
    }

    // Кнопка «Текст» в плеере и «развернуть» у карточки текста в правой панели (у неё нет своего testid, только подпись)
    function isLyricsEntry(btn) {
        if (btn.dataset.testid === "lyrics-button") return true;
        if (!btn.closest('[data-testid="lyrics-npv-section"]')) return false;
        const words = Spicetify.Locale?._dictionary || {};
        const label = btn.getAttribute("aria-label");
        return Boolean(label) && ["fullscreen", "cinema-mode"].some((k) => words["web-player.now-playing-view.lyrics." + k] === label);
    }

    // ---------------------------------------------------------
    // 2. Режимы визуала текста ("cinema" | "ambient" | "classic")
    // ---------------------------------------------------------
    const MODES = [
        { id: "cinema", label: "✨ Кино + Обложка" },
        { id: "ambient", label: "🌌 Живой фон" },
        { id: "classic", label: "🎨 Классика" },
    ];

    function getVisualMode() {
        const saved = Spicetify.LocalStorage.get(VISUAL_MODE_KEY);
        return MODES.some((m) => m.id === saved) ? saved : "cinema";
    }

    function cycleVisualMode() {
        const cur = getVisualMode();
        const idx = MODES.findIndex((m) => m.id === cur);
        const next = MODES[(idx + 1) % MODES.length];
        Spicetify.LocalStorage.set(VISUAL_MODE_KEY, next.id);
        applyRootAttributes();
        updateAllMountedHuds();
        Spicetify.showNotification(`Режим текста: ${next.label}`);
    }

    function applyRootAttributes() {
        document.documentElement.setAttribute("data-sf-lyrics-mode", getVisualMode());
    }

    // ---------------------------------------------------------
    // 3. Получение обложки и метаданных текущего трека
    // ---------------------------------------------------------
    function extractTrackVisualData() {
        const item = Spicetify.Player.data?.item || Spicetify.Player.data?.track;
        if (!item) {
            return { coverUrl: "", title: "", artist: "", album: "" };
        }

        let coverUrl = "";
        if (Array.isArray(item.images) && item.images.length > 0) {
            // Выбираем изображение максимального качества
            const sorted = item.images
                .filter((img) => img && img.url)
                .slice()
                .sort((a, b) => (b.width || 0) - (a.width || 0));
            coverUrl = sorted[0]?.url || "";
        }
        if (!coverUrl) {
            coverUrl =
                item.metadata?.image_xlarge_url ||
                item.metadata?.image_large_url ||
                item.metadata?.image_url ||
                item.album?.images?.[0]?.url ||
                "";
        }

        // Конвертируем spotify:image:<hex> -> https://i.scdn.co/image/<hex>
        if (coverUrl.startsWith("spotify:image:")) {
            coverUrl = "https://i.scdn.co/image/" + coverUrl.slice("spotify:image:".length);
        }

        const title = item.name || item.metadata?.title || "";
        let artist = "";
        if (Array.isArray(item.artists) && item.artists.length > 0) {
            artist = item.artists
                .map((a) => a?.name)
                .filter(Boolean)
                .join(", ");
        } else if (item.metadata?.artist_name) {
            artist = item.metadata.artist_name;
        }
        const album = item.album?.name || item.metadata?.album_title || "";

        return { coverUrl, title, artist, album };
    }

    // Кэш предрендеренного размытого фона и преобладающих цветов обложки (считается 1 раз на смену трека -> 0% нагрузки на GPU!)
    let lastAnalyzedCoverSrc = "";
    let lastAnalyzedResult = null;

    function rgbToHsl(r, g, b) {
        r /= 255; g /= 255; b /= 255;
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        let h = 0, s = 0;
        const l = (max + min) / 2;
        if (max !== min) {
            const d = max - min;
            s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
            if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
            else if (max === g) h = ((b - r) / d + 2) / 6;
            else h = ((r - g) / d + 4) / 6;
        }
        return [h, s, l];
    }

    function hslToRgb(h, s, l) {
        h = ((h % 1) + 1) % 1;
        if (s === 0) {
            const v = Math.round(l * 255);
            return [v, v, v];
        }
        const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
        const p = 2 * l - q;
        const hue2rgb = (t) => {
            if (t < 0) t += 1;
            if (t > 1) t -= 1;
            if (t < 1 / 6) return p + (q - p) * 6 * t;
            if (t < 1 / 2) return q;
            if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
            return p;
        };
        return [
            Math.round(hue2rgb(h + 1 / 3) * 255),
            Math.round(hue2rgb(h) * 255),
            Math.round(hue2rgb(h - 1 / 3) * 255),
        ];
    }

    function extractDominantColors(ctx, sz) {
        try {
            const data = ctx.getImageData(0, 0, sz, sz).data;
            // 24 корзины по оттенку (hue) для цветных пикселей
            const hueBuckets = Array.from({ length: 24 }, () => ({ r: 0, g: 0, b: 0, w: 0 }));
            let totalLum = 0;
            let pixelCount = 0;
            let totalColorWeight = 0;

            for (let i = 0; i < data.length; i += 4) {
                const a = data[i + 3];
                if (a < 128) continue;
                const r = data[i], g = data[i + 1], b = data[i + 2];
                const [h, s, l] = rgbToHsl(r, g, b);
                totalLum += l;
                pixelCount++;

                // Игнорируем совсем выжженный белый и абсолютный чёрный при поиске оттенка
                if (l < 0.045 || l > 0.965) continue;
                if (s < 0.12) continue;

                const bi = Math.min(23, Math.floor(h * 24));
                // Сильный приоритет насыщенным цветам (даже если их 5% на ч/б обложке, как красный логотип bôa!)
                const lumFactor = 1 - Math.min(0.75, Math.abs(l - 0.5) * 1.3);
                const weight = (0.4 + s * s * 3.8) * lumFactor;
                hueBuckets[bi].r += r * weight;
                hueBuckets[bi].g += g * weight;
                hueBuckets[bi].b += b * weight;
                hueBuckets[bi].w += weight;
                totalColorWeight += weight;
            }

            const avgLum = pixelCount > 0 ? totalLum / pixelCount : 0.3;
            const ranked = hueBuckets
                .map((bk, idx) => ({ ...bk, idx }))
                .filter((bk) => bk.w > 0)
                .sort((a, b) => b.w - a.w);

            // Случай 1: Чисто чёрно-белая / белая / серая обложка (как VOGUE — почти нет цветных пикселей)
            const minColorThreshold = Math.max(4, pixelCount * 0.012);
            if (!ranked.length || totalColorWeight < minColorThreshold) {
                // Не слишком белый для белых обложек и не слишком чёрный для чёрных!
                // Светлая обложка -> мягкий стальной графит (L=26%), тёмная -> глубокий бархатный слейт (L=21%)
                const monoHue = avgLum > 0.55 ? 0.61 : 0.64; // благородный холодный оттенок ~220-230°
                const monoSat = 0.14;
                const monoLum = avgLum > 0.65 ? 0.27 : avgLum < 0.22 ? 0.21 : 0.24;
                const domRgb = hslToRgb(monoHue, monoSat, monoLum);
                const domDarkRgb = hslToRgb(monoHue, monoSat + 0.04, monoLum - 0.08);
                const secRgb = hslToRgb(monoHue - 0.04, monoSat + 0.06, monoLum + 0.06);
                return {
                    dom: domRgb.join(", "),
                    domDark: domDarkRgb.join(", "),
                    sec: secRgb.join(", "),
                };
            }

            // Случай 2: На обложке есть выраженный цвет (или яркий цветовой акцент)
            const top = ranked[0];
            const [th, ts, tl] = rgbToHsl(top.r / top.w, top.g / top.w, top.b / top.w);

            // Жёсткий безопасный коридор яркости: [0.22 .. 0.30]
            // -> Светлые обложки НЕ слепят и белый текст идеально читается;
            // -> Тёмные обложки НЕ проваливаются в чёрный и сохраняют сочный оттенок!
            const clampedLum = Math.min(0.30, Math.max(0.22, 0.23 + (tl - 0.35) * 0.16));
            const clampedSat = Math.min(0.70, Math.max(0.36, ts * 0.95));
            const darkLum = Math.max(0.13, clampedLum - 0.09);

            const domRgb = hslToRgb(th, clampedSat, clampedLum);
            const domDarkRgb = hslToRgb(th, Math.min(0.74, clampedSat * 1.04), darkLum);

            // Вторичный оттенок из палитры обложки для мягкого объёма
            const second = ranked.find(
                (bk) => Math.abs(bk.idx - top.idx) >= 3 && Math.abs(bk.idx - top.idx) <= 21
            );
            let secRgb;
            if (second && second.w > top.w * 0.14) {
                const [sh, ss] = rgbToHsl(second.r / second.w, second.g / second.w, second.b / second.w);
                secRgb = hslToRgb(
                    sh,
                    Math.min(0.72, Math.max(0.38, ss * 0.95)),
                    Math.min(0.35, clampedLum + 0.05)
                );
            } else {
                secRgb = hslToRgb(th + 0.06, Math.min(0.68, clampedSat), Math.min(0.34, clampedLum + 0.05));
            }

            return {
                dom: domRgb.join(", "),
                domDark: domDarkRgb.join(", "),
                sec: secRgb.join(", "),
            };
        } catch (_) {
            return null;
        }
    }

    async function loadCoverImageSource(coverUrl) {
        try {
            const resp = await fetch(coverUrl);
            if (resp.ok) {
                const blob = await resp.blob();
                if (typeof createImageBitmap === "function") {
                    return await createImageBitmap(blob);
                }
            }
        } catch (_) {}

        return new Promise((resolve) => {
            const img = new Image();
            img.crossOrigin = "Anonymous";
            const timer = setTimeout(() => resolve(null), 2500);
            img.onload = () => {
                clearTimeout(timer);
                resolve(img);
            };
            img.onerror = () => {
                clearTimeout(timer);
                resolve(null);
            };
            img.src = coverUrl;
        });
    }

    async function analyzeCoverAndPreblur(coverUrl) {
        if (!coverUrl) return { dataUrl: "", colors: null };
        if (coverUrl === lastAnalyzedCoverSrc && lastAnalyzedResult) {
            return lastAnalyzedResult;
        }

        const source = await loadCoverImageSource(coverUrl);
        if (!source) return { dataUrl: coverUrl, colors: null };

        try {
            // 1. Считываем преобладающий цвет на 48x48 (без blur)
            const sampleCanvas = document.createElement("canvas");
            sampleCanvas.width = 48;
            sampleCanvas.height = 48;
            const sCtx = sampleCanvas.getContext("2d", { willReadFrequently: true });
            sCtx.drawImage(source, 0, 0, 48, 48);
            const colors = extractDominantColors(sCtx, 48);

            // 2. Предрендерим мягкий размытый фон 96x96
            const blurCanvas = document.createElement("canvas");
            const sz = 96;
            blurCanvas.width = sz;
            blurCanvas.height = sz;
            const bCtx = blurCanvas.getContext("2d");
            bCtx.filter = "blur(14px) saturate(1.45) brightness(0.82)";
            bCtx.drawImage(source, -16, -16, sz + 32, sz + 32);
            const dataUrl = blurCanvas.toDataURL("image/jpeg", 0.85);

            if (typeof source.close === "function") source.close();

            const res = { dataUrl, colors };
            lastAnalyzedCoverSrc = coverUrl;
            lastAnalyzedResult = res;
            return res;
        } catch (_) {
            if (typeof source.close === "function") source.close();
            return { dataUrl: coverUrl, colors: null };
        }
    }

    async function syncTrackArtworkToCss() {
        const { coverUrl } = extractTrackVisualData();
        updateAllMountedHuds();
        if (!coverUrl) {
            document.documentElement.style.setProperty("--sf-lyrics-cover", "none");
            return;
        }
        const { dataUrl, colors } = await analyzeCoverAndPreblur(coverUrl);
        const cssVal = dataUrl ? `url("${dataUrl.replace(/"/g, '\\"')}")` : "none";
        document.documentElement.style.setProperty("--sf-lyrics-cover", cssVal);
        if (colors) {
            document.documentElement.style.setProperty("--sf-lyrics-dom", colors.dom);
            document.documentElement.style.setProperty("--sf-lyrics-dom-dark", colors.domDark);
            document.documentElement.style.setProperty("--sf-lyrics-sec", colors.sec);
        }
    }

    // ---------------------------------------------------------
    // 4. Стили Cinema-режима текста (CSS Container Queries + GPU Mesh)
    // ---------------------------------------------------------
    function injectLyricsStyles() {
        if (document.getElementById("sf-lyrics-visual-styles")) return;
        const style = document.createElement("style");
        style.id = "sf-lyrics-visual-styles";
        style.textContent = `
            @keyframes sfLyricsOrbA {
                0%   { transform: translate3d(-3%, -2%, 0) scale(1.26); }
                33%  { transform: translate3d(3%, -3%, 0) scale(1.34); }
                66%  { transform: translate3d(2%, 3%, 0) scale(1.28); }
                100% { transform: translate3d(-3%, -2%, 0) scale(1.26); }
            }

            /* Разблокируем кнопку микрофона («Текст») в плеере даже для треков без текста */
            button[data-testid="lyrics-button"][disabled],
            button[data-testid="lyrics-button"][aria-disabled="true"] {
                pointer-events: auto !important;
                cursor: pointer !important;
                opacity: 0.78 !important;
            }
            button[data-testid="lyrics-button"][disabled]:hover,
            button[data-testid="lyrics-button"][aria-disabled="true"]:hover {
                opacity: 1 !important;
                color: #fff !important;
            }

            /* Фон страницы /lyrics (неподвижный цвет палитры обложки — двигается ТОЛЬКО текст!) */
            html[data-sf-on-lyrics-page="true"]:not([data-sf-lyrics-mode="classic"]) .Root__main-view {
                container-type: inline-size;
                container-name: sf-lyrics;
                position: relative !important;
                overflow: clip !important;
                isolation: isolate !important;
                background: linear-gradient(145deg, rgb(var(--sf-lyrics-dom, 38, 44, 58)) 0%, rgb(var(--sf-lyrics-dom-dark, 22, 26, 36)) 100%) !important;
                border: none !important;
            }
            html[data-sf-on-lyrics-page="true"] .Root__main-view:hover .sf-lyrics-mode-btn {
                opacity: 1;
            }
            html[data-sf-on-lyrics-page="true"]:not([data-sf-lyrics-mode="classic"]) .Root__main-view::before {
                content: "";
                position: absolute;
                inset: -12%;
                background-image: var(--sf-lyrics-cover, none);
                background-size: cover;
                background-position: center;
                opacity: 0.22;
                pointer-events: none;
                z-index: -2;
                transform: translateZ(0) scale(1.26);
                animation: sfLyricsOrbA 36s ease-in-out infinite;
            }
            html[data-sf-on-lyrics-page="true"]:not([data-sf-lyrics-mode="classic"]) .Root__main-view::after {
                content: "";
                position: absolute;
                inset: 0;
                background:
                    radial-gradient(circle at 22% 45%, rgba(var(--sf-lyrics-sec, 48, 68, 96), 0.38) 0%, transparent 58%),
                    linear-gradient(180deg, rgba(0, 0, 0, 0.16) 0%, rgba(0, 0, 0, 0.1) 50%, rgba(0, 0, 0, 0.34) 100%);
                pointer-events: none;
                z-index: -1;
            }

            /* Когда на /lyrics нет текста — скрываем серую заглушку Spotify и показываем чистый Cinema-экран с крупной обложкой */
            html[data-sf-empty-lyrics="true"]:not([data-sf-lyrics-mode="classic"]) .Root__main-view > *:not(.sf-lyrics-empty-hud) {
                opacity: 0 !important;
                pointer-events: none !important;
            }

            /* HUD для треков без текста на странице /lyrics — в стиле нативного Cinema Mode (крупная обложка по центру) */
            .sf-lyrics-empty-hud {
                position: absolute;
                inset: 0;
                pointer-events: none;
                z-index: 4;
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                gap: 20px;
                padding: 32px;
            }
            .sf-lyrics-empty-cover-wrap {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 18px;
                text-align: center;
            }
            .sf-lyrics-empty-cover-wrap .sf-lyrics-cover-img {
                width: clamp(240px, 44vh, 420px);
                height: clamp(240px, 44vh, 420px);
                border-radius: 14px;
                box-shadow:
                    0 28px 70px rgba(0, 0, 0, 0.55),
                    0 0 0 1px rgba(255, 255, 255, 0.08);
            }
            .sf-lyrics-empty-cover-wrap .sf-lyrics-track-meta {
                align-items: center;
                text-align: center;
                max-width: 520px;
            }
            .sf-lyrics-empty-cover-wrap .sf-lyrics-track-title {
                font-size: clamp(20px, 2.2vw, 28px);
                text-align: center;
            }
            .sf-lyrics-empty-cover-wrap .sf-lyrics-track-artist {
                font-size: clamp(14px, 1.3vw, 17px);
                text-align: center;
            }

            .lyrics-lyrics-container,
            .Root__cinema-view[data-sf-cinema-lyrics="true"] {
                container-type: inline-size;
                container-name: sf-lyrics;
                position: relative !important;
                overflow: clip !important;
                isolation: isolate !important;
            }

            /* В Cinema Mode льём ТОЧНО тем же цветом, который даёт сам Spotify (--sf-spotify-lyrics-bg),
               без конкурирующих слоёв — благодаря этому верх и низ 100% единого цвета без швов! */
            html:not([data-sf-lyrics-mode="classic"]) .Root__cinema-view[data-sf-cinema-lyrics="true"] {
                background: var(--sf-spotify-lyrics-bg, #181818) !important;
                background-color: var(--sf-spotify-lyrics-bg, #181818) !important;
                border: none !important;
                outline: none !important;
                box-shadow: none !important;
                border-radius: 8px !important;
            }

            /* В полноэкранном режиме (Fullscreen / скрытые контролы) заливаем ровно 100vw x 100vh без полос сверху и снизу */
            :fullscreen .Root__cinema-view[data-sf-cinema-lyrics="true"],
            html:not([data-sf-lyrics-mode="classic"]) .Root__cinema-view--controls-hidden[data-sf-cinema-lyrics="true"] {
                position: fixed !important;
                inset: 0 !important;
                width: 100vw !important;
                height: 100vh !important;
                margin: 0 !important;
                border-radius: 0 !important;
            }

            /* Убираем только чёрный outline у контейнера скролла и верхнее затемнение при скролле, не ломая цвет Spotify */
            html:not([data-sf-lyrics-mode="classic"]) .Root__cinema-view[data-sf-cinema-lyrics="true"] .wtCMUhX_QmNKSCghbq4h {
                outline: none !important;
                background: var(--sf-spotify-lyrics-bg, #181818) !important;
            }

            html:not([data-sf-lyrics-mode="classic"]) .Root__cinema-view[data-sf-cinema-lyrics="true"] .Ke_cNZcH3Yvd2QEbgKJk::before {
                opacity: 0 !important;
            }

            /* На старой странице /lyrics (.lyrics-lyrics-container) оставляем мягкий живой фон */
            html:not([data-sf-lyrics-mode="classic"]) .lyrics-lyrics-container {
                background: var(--sf-spotify-lyrics-bg, #181818) !important;
            }

            html:not([data-sf-lyrics-mode="classic"]) .lyrics-lyrics-background {
                background: transparent !important;
                overflow: visible !important;
                z-index: auto !important;
                pointer-events: none !important;
            }

            /* В режиме "ambient" (если выбран вручную) можно включить мягкую текстуру обложки */
            html[data-sf-lyrics-mode="ambient"] .lyrics-lyrics-background::before {
                content: "";
                position: absolute;
                inset: -12%;
                background-image: var(--sf-lyrics-cover, none);
                background-size: cover;
                background-position: center;
                opacity: 0.28;
                pointer-events: none;
                z-index: -2;
                transform: translateZ(0) scale(1.26);
                animation: sfLyricsOrbA 36s ease-in-out infinite;
            }

            html[data-sf-window-hidden="true"] .lyrics-lyrics-background::before {
                animation-play-state: paused !important;
            }

            /* Плавное затухание текста у верхнего и нижнего краёв Cinema Mode */
            html:not([data-sf-lyrics-mode="classic"]) .Root__cinema-view[data-sf-cinema-lyrics="true"] .os-viewport {
                -webkit-mask-image: linear-gradient(180deg, transparent 0%, #000 10%, #000 86%, transparent 100%);
                mask-image: linear-gradient(180deg, transparent 0%, #000 10%, #000 86%, transparent 100%);
            }

            .lyrics-lyrics-contentContainer {
                position: relative;
                z-index: 1;
            }

            /* Современная типографика — только лёгкие композитные свойства transform + opacity (0 лагов при скролле!) */
            html:not([data-sf-lyrics-mode="classic"]) .lyrics-lyricsContent-lyric,
            html:not([data-sf-lyrics-mode="classic"]) .J4_kkGYm5hjbZlztykxr {
                transition:
                    transform 0.28s cubic-bezier(0.22, 1, 0.36, 1),
                    opacity 0.28s ease,
                    color 0.24s ease !important;
                transform-origin: left center;
                padding-top: 6px;
                padding-bottom: 6px;
                cursor: pointer;
            }

            /* Прошедшие (уже спетые) строки — мягко приглушены */
            html:not([data-sf-lyrics-mode="classic"]) .lyrics-lyricsContent-lyric:not(.lyrics-lyricsContent-active):not(.lyrics-lyricsContent-unsynced),
            html:not([data-sf-lyrics-mode="classic"]) .J4_kkGYm5hjbZlztykxr.y45YX8smwP4lW13IQulz {
                color: rgba(255, 255, 255, 0.28) !important;
                transform: scale(0.975);
            }

            /* Будущие строки — чуть ярче прошедших, чтобы удобно читать наперёд */
            html:not([data-sf-lyrics-mode="classic"]) .J4_kkGYm5hjbZlztykxr.l_p6nU70V4sJ7XaycCp3 {
                color: rgba(255, 255, 255, 0.48) !important;
                transform: scale(0.988);
            }

            /* При наведении курсора на область текста делаем строки ярче для удобного чтения */
            html:not([data-sf-lyrics-mode="classic"]) .lyrics-lyrics-contentWrapper:hover .lyrics-lyricsContent-lyric:not(.lyrics-lyricsContent-active):not(.lyrics-lyricsContent-unsynced),
            html:not([data-sf-lyrics-mode="classic"]) .sf-lyrics-lines-wrap:hover .J4_kkGYm5hjbZlztykxr:not(.SOT5gG00YqnGQ4uR7PwQ):not(.tTJvSBNfeQLp4kyD7ULO) {
                color: rgba(255, 255, 255, 0.68) !important;
            }

            html:not([data-sf-lyrics-mode="classic"]) .lyrics-lyricsContent-lyric.lyrics-lyricsContent-isInteractive:hover,
            html:not([data-sf-lyrics-mode="classic"]) .J4_kkGYm5hjbZlztykxr:hover {
                color: rgba(255, 255, 255, 0.96) !important;
                transform: scale(1.015);
            }

            /* Активная поющаяся строка — ярко-белая с мягким свечением */
            html:not([data-sf-lyrics-mode="classic"]) .lyrics-lyricsContent-lyric.lyrics-lyricsContent-active,
            html:not([data-sf-lyrics-mode="classic"]) .J4_kkGYm5hjbZlztykxr.SOT5gG00YqnGQ4uR7PwQ {
                color: #ffffff !important;
                transform: scale(1.04);
                text-shadow: 0 4px 22px rgba(255, 255, 255, 0.32);
            }

            /* Несинхронизированный текст всегда чёткий и комфортный */
            html:not([data-sf-lyrics-mode="classic"]) .lyrics-lyricsContent-lyric.lyrics-lyricsContent-unsynced,
            html:not([data-sf-lyrics-mode="classic"]) .J4_kkGYm5hjbZlztykxr.tTJvSBNfeQLp4kyD7ULO {
                color: rgba(255, 255, 255, 0.9) !important;
            }

            /* Строка перевода под основным текстом */
            html:not([data-sf-lyrics-mode="classic"]) .lyrics-lyricsContent-lyric .Zg6tXwNaAAopLykLK7Cw,
            html:not([data-sf-lyrics-mode="classic"]) .J4_kkGYm5hjbZlztykxr .bYKUVT7r4f49BUfLyTHQ {
                font-size: 0.62em;
                opacity: 0.84;
                margin-top: 4px;
                font-weight: 500;
            }

            /* В Cinema Mode скрываем HUD, если активна не вкладка текста (например, видео/обложка/артист) */
            .Root__cinema-view:not([data-sf-cinema-lyrics="true"]) > .sf-lyrics-hud {
                display: none !important;
            }

            /* HUD внутри .lyrics-lyrics-background (не мешает React-дереву!) */
            .sf-lyrics-hud {
                position: absolute;
                inset: 0;
                pointer-events: none;
                z-index: 4;
            }

            /* Плавающая карточка обложки слева (только на широком экране >= 820px в режиме cinema) */
            .sf-lyrics-artwork-panel {
                display: none;
                position: absolute;
                left: clamp(28px, 5vw, 76px);
                top: 50%;
                transform: translateY(-50%);
                width: clamp(200px, 24cqw, 300px);
                flex-direction: column;
                align-items: flex-start;
                gap: 16px;
                pointer-events: none;
            }

            .sf-lyrics-cover-img {
                width: 100%;
                aspect-ratio: 1 / 1;
                border-radius: 16px;
                object-fit: cover;
                box-shadow:
                    0 24px 55px rgba(0, 0, 0, 0.62),
                    0 0 0 1px rgba(255, 255, 255, 0.1);
                transition: transform 0.4s ease, opacity 0.35s ease;
            }

            .sf-lyrics-track-meta {
                display: flex;
                flex-direction: column;
                gap: 4px;
                width: 100%;
            }

            .sf-lyrics-track-title {
                font-size: clamp(18px, 1.8cqw, 24px);
                font-weight: 800;
                color: #ffffff;
                line-height: 1.22;
                text-shadow: 0 2px 14px rgba(0, 0, 0, 0.45);
                display: -webkit-box;
                -webkit-line-clamp: 2;
                -webkit-box-orient: vertical;
                overflow: hidden;
            }

            .sf-lyrics-track-artist {
                font-size: clamp(13px, 1.2cqw, 16px);
                font-weight: 600;
                color: rgba(255, 255, 255, 0.72);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* Переключатель режима визуала в правом нижнем углу окна текста (не перекрывает кнопки закрытия Cinema Mode сверху) */
            .sf-lyrics-mode-btn {
                position: absolute;
                bottom: 20px;
                right: 24px;
                z-index: 6;
                pointer-events: auto;
                padding: 6px 13px;
                border-radius: 500px;
                border: 1px solid rgba(255, 255, 255, 0.16);
                background: rgba(15, 16, 20, 0.62);
                color: rgba(255, 255, 255, 0.88);
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
                opacity: 0;
                transition: opacity 0.2s ease, background 0.15s ease, transform 0.12s ease;
            }

            .lyrics-lyrics-container:hover .sf-lyrics-mode-btn,
            .Root__cinema-view[data-sf-cinema-lyrics="true"]:hover .sf-lyrics-mode-btn {
                opacity: 1;
            }

            .sf-lyrics-mode-btn:hover {
                background: rgba(255, 255, 255, 0.18);
                color: #fff;
                transform: scale(1.03);
            }

            /* В широком окне (>= 820px) в режиме "cinema" показываем карточку обложки слева и сдвигаем текст правее */
            @container sf-lyrics (min-width: 820px) {
                html[data-sf-lyrics-mode="cinema"] .sf-lyrics-artwork-panel {
                    display: flex;
                }
                html[data-sf-lyrics-mode="cinema"] .lyrics-lyrics-contentWrapper {
                    margin-left: clamp(275px, 31cqw, 415px) !important;
                    max-width: min(760px, 60cqw) !important;
                }
                html[data-sf-lyrics-mode="cinema"] .Root__cinema-view[data-sf-cinema-lyrics="true"] .sf-lyrics-lines-wrap,
                html[data-sf-on-lyrics-page="true"][data-sf-lyrics-mode="cinema"] .Root__main-view .sf-lyrics-lines-wrap {
                    margin-left: 0 !important;
                    padding-left: clamp(290px, 32cqw, 430px) !important;
                    padding-right: clamp(24px, 4cqw, 64px) !important;
                    box-sizing: border-box !important;
                    max-width: 100% !important;
                    width: 100% !important;
                }
            }

            /* В узкой правой боковой панели скрываем кнопку смены режима, чтобы не перекрывать заголовок */
            @container sf-lyrics (max-width: 460px) {
                .sf-lyrics-mode-btn {
                    display: none;
                }
            }
        `;
        document.head.appendChild(style);
    }

    // ---------------------------------------------------------
    // 5. Монтирование HUD внутрь .lyrics-lyrics-background
    //    (у .lyrics-lyrics-background в React нет дочерних узлов, поэтому нулевой конфликт с React Fiber!)
    // ---------------------------------------------------------
    function ensureHudInBackground(bgEl) {
        const mounted = bgEl?.querySelector(":scope > .sf-lyrics-hud");
        if (!bgEl || mounted) {
            // Карточку создали раньше, чем появились данные о треке, — заполняем сейчас
            if (mounted && !mounted.querySelector(".sf-lyrics-track-title")?.textContent) populateHudElement(mounted);
            return;
        }

        // Поднимаем стек для кликабельности кнопки переключателя, оставляя фон позади текста
        const hud = document.createElement("div");
        hud.className = "sf-lyrics-hud";

        const panel = document.createElement("div");
        panel.className = "sf-lyrics-artwork-panel";

        const img = document.createElement("img");
        img.className = "sf-lyrics-cover-img";
        img.alt = "";

        const meta = document.createElement("div");
        meta.className = "sf-lyrics-track-meta";

        const titleEl = document.createElement("div");
        titleEl.className = "sf-lyrics-track-title";

        const artistEl = document.createElement("div");
        artistEl.className = "sf-lyrics-track-artist";

        meta.appendChild(titleEl);
        meta.appendChild(artistEl);
        panel.appendChild(img);
        panel.appendChild(meta);

        const modeBtn = document.createElement("button");
        modeBtn.type = "button";
        modeBtn.className = "sf-lyrics-mode-btn";
        modeBtn.title = "Переключить стиль оформления текста";
        modeBtn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            cycleVisualMode();
        });

        hud.appendChild(panel);
        hud.appendChild(modeBtn);
        bgEl.appendChild(hud);

        populateHudElement(hud);
    }

    function populateHudElement(hud) {
        const { coverUrl, title, artist } = extractTrackVisualData();
        const img = hud.querySelector(".sf-lyrics-cover-img");
        const titleEl = hud.querySelector(".sf-lyrics-track-title");
        const artistEl = hud.querySelector(".sf-lyrics-track-artist");
        const modeBtn = hud.querySelector(".sf-lyrics-mode-btn");

        if (img) {
            if (coverUrl) {
                if (img.getAttribute("src") !== coverUrl) {
                    img.setAttribute("src", coverUrl);
                }
                img.style.display = "";
            } else {
                img.style.display = "none";
            }
        }
        if (titleEl) titleEl.textContent = title;
        if (artistEl) artistEl.textContent = artist;
        if (modeBtn) {
            const cur = MODES.find((m) => m.id === getVisualMode()) || MODES[0];
            modeBtn.textContent = cur.label;
        }
    }

    function updateAllMountedHuds() {
        document.querySelectorAll(".sf-lyrics-hud").forEach((hud) => populateHudElement(hud));
    }

    function isOnLyricsPage() {
        const p = Spicetify.Platform?.History?.location?.pathname || "";
        return p === "/lyrics" || p.startsWith("/lyrics/");
    }

    function syncLyricsPageAttribute() {
        const onLyrics = isOnLyricsPage();
        document.documentElement.setAttribute("data-sf-on-lyrics-page", onLyrics ? "true" : "false");
        if (!onLyrics) {
            document.documentElement.removeAttribute("data-sf-empty-lyrics");
            document.querySelectorAll(".Root__main-view > .sf-lyrics-hud").forEach((n) => n.remove());
        }
    }

    function tryToggleNativeCinemaMode() {
        // Если Cinema Mode уже открыт — закрываем его кнопкой свернуть
        const cinema = document.querySelector(".Root__cinema-view");
        if (cinema) {
            const closeBtn = cinema.querySelector(
                'button[aria-label*="Свернуть"], button[aria-label*="Закрыть"], button[aria-label*="Collapse"], button[aria-label*="Close"]'
            );
            if (closeBtn) {
                closeBtn.click();
                return true;
            }
        }
        // Если открыта правая панель Now Playing — нажимаем кнопку «Кинотеатр» / «Развернуть»
        const expandBtn = findNpvExpandButton();
        if (expandBtn) {
            expandBtn.click();
            return true;
        }
        // Панель «Сейчас играет» закрыта — открываем её и сразу разворачиваем в Кинотеатр (как у треков с текстом)
        const npvToggle = document.querySelector(
            'button[data-testid="control-button-npv"], .Root__now-playing-bar button[aria-label*="Сейчас играет"], .Root__now-playing-bar button[aria-label*="Now playing view"]'
        );
        if (npvToggle) {
            npvToggle.click();
            let tries = 0;
            const waitExpand = () => {
                const btn = findNpvExpandButton();
                if (btn) {
                    btn.click();
                    return;
                }
                if (++tries < 15) setTimeout(waitExpand, 100);
                else Spicetify.Platform?.History?.push?.("/lyrics"); // Кинотеатр недоступен — свой экран с обложкой
            };
            setTimeout(waitExpand, 120);
            return true;
        }
        return false;
    }

    function findNpvExpandButton() {
        const npv = document.querySelector(".Root__right-sidebar");
        if (!npv) return null;
        return npv.querySelector(
            'button[aria-label*="Кинотеатр"], button[aria-label*="Cinema"], button[aria-label*="Развернуть"], button[aria-label*="Expand"]'
        );
    }

    // Есть ли текст у текущего трека по метаданным плеера: true / false / null (неизвестно)
    function currentTrackHasLyrics() {
        const meta = Spicetify.Player.data?.item?.metadata;
        const v = meta ? meta.has_lyrics : undefined;
        if (v === true || v === "true") return true;
        if (v === false || v === "false") return false;
        return null;
    }

    // Разблокируем кнопку «Текст» в нижней панели (и в Cinema Mode), даже если у трека нет текста
    function unlockLyricsButtons() {
        const hasLyrics = currentTrackHasLyrics();
        document.querySelectorAll('button[data-testid="lyrics-button"]').forEach((btn) => {
            if (hasLyrics === false) btn.dataset.sfWasDisabled = "1"; // два трека без текста подряд — React кнопку заново не гасит
            if (hasLyrics === true) delete btn.dataset.sfWasDisabled;
            if (btn.disabled || btn.getAttribute("aria-disabled") === "true") {
                btn.dataset.sfWasDisabled = "1";
                btn.disabled = false;
                btn.removeAttribute("disabled");
                btn.setAttribute("aria-disabled", "false");
                btn.title = window.__spicetifySplitZen ? "Открыть текст в Split Zen Mode" : "Открыть режим Кинотеатр / Текст";
            } else if (!btn.dataset.sfWasDisabled) {
                btn.removeAttribute("data-sf-was-disabled");
            }
        });
    }

    function resetLyricsButtons() {
        document.querySelectorAll('button[data-testid="lyrics-button"]').forEach((btn) => {
            delete btn.dataset.sfWasDisabled;
        });
        unlockLyricsButtons();
    }

    // Spotify гасит кнопку «Текст» не сразу, а когда узнаёт, что текста нет (через долю секунды после смены трека,
    // иногда позже). Следим только за атрибутами disabled в нижнем плеере — дёшево и без наблюдения за всем body.
    let barWatched = false;
    function watchPlayerBarLyricsButton(attempt = 0) {
        if (barWatched) return;
        const bar = document.querySelector(".Root__now-playing-bar");
        if (!bar) {
            if (attempt < 60) setTimeout(() => watchPlayerBarLyricsButton(attempt + 1), 500);
            return;
        }
        barWatched = true;
        let queued = false;
        const mo = new MutationObserver(() => {
            if (queued) return;
            queued = true;
            requestAnimationFrame(() => {
                queued = false;
                unlockLyricsButtons();
            });
        });
        mo.observe(bar, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled", "aria-disabled"] });
        unlockLyricsButtons();
    }

    function bindUnlockedLyricsClick() {
        document.addEventListener(
            "click",
            (e) => {
                const btn = e.target?.closest?.('button[data-testid="lyrics-button"]');
                if (!btn) return;
                const known = currentTrackHasLyrics();
                const hadNoLyrics =
                    known === false ||
                    (known === null &&
                        (btn.dataset.sfWasDisabled === "1" || btn.disabled || btn.getAttribute("aria-disabled") === "true"));
                if (!hadNoLyrics) return;

                e.preventDefault();
                e.stopPropagation();

                // Сначала пробуем открыть нативный Cinema Mode Spotify (крупная обложка на весь экран)
                if (tryToggleNativeCinemaMode()) {
                    return;
                }

                if (isOnLyricsPage()) {
                    if (Spicetify.Platform?.History?.goBack) {
                        Spicetify.Platform.History.goBack();
                    } else {
                        Spicetify.Platform?.History?.push?.("/");
                    }
                } else {
                    Spicetify.Platform?.History?.push?.("/lyrics");
                }
            },
            true
        );
    }

    function ensureEmptyLyricsHud() {
        if (!isOnLyricsPage()) return;
        const mainView = document.querySelector(".Root__main-view");
        if (!mainView) return;

        // Если на странице есть реальный текст — пустой Cinema-экран убираем
        const hasRealLyrics = Boolean(
            mainView.querySelector(".lyrics-lyricsContent-text, .lyrics-lyricsContent-lyric")
        );
        const existing = mainView.querySelector(":scope > .sf-lyrics-empty-hud");
        if (hasRealLyrics) {
            document.documentElement.removeAttribute("data-sf-empty-lyrics");
            if (existing) existing.remove();
            return;
        }

        document.documentElement.setAttribute("data-sf-empty-lyrics", "true");

        let hud = existing;
        if (!hud) {
            hud = document.createElement("div");
            hud.className = "sf-lyrics-empty-hud sf-lyrics-hud";

            const wrap = document.createElement("div");
            wrap.className = "sf-lyrics-empty-cover-wrap";

            const img = document.createElement("img");
            img.className = "sf-lyrics-cover-img";
            img.alt = "";

            const meta = document.createElement("div");
            meta.className = "sf-lyrics-track-meta";

            const titleEl = document.createElement("div");
            titleEl.className = "sf-lyrics-track-title";

            const artistEl = document.createElement("div");
            artistEl.className = "sf-lyrics-track-artist";

            meta.append(titleEl, artistEl);
            wrap.append(img, meta);
            hud.appendChild(wrap);

            const modeBtn = document.createElement("button");
            modeBtn.type = "button";
            modeBtn.className = "sf-lyrics-mode-btn";
            modeBtn.style.opacity = "0.88";
            modeBtn.title = "Переключить стиль оформления текста";
            modeBtn.addEventListener("click", (e) => {
                e.preventDefault();
                e.stopPropagation();
                cycleVisualMode();
            });
            hud.appendChild(modeBtn);
            mainView.appendChild(hud);
        }
        populateHudElement(hud);
    }

    function syncSpotifyNativeLyricsColor(rootEl) {
        if (!rootEl) return;
        const lyricsBox = rootEl.querySelector(".wYWhVPZoG93lR7ogMIug") || rootEl;
        const raw =
            lyricsBox.style?.getPropertyValue("--lyrics-color-background") ||
            getComputedStyle(lyricsBox).getPropertyValue("--lyrics-color-background");
        const color = (raw || "").trim();
        if (color && color !== "transparent" && color !== "rgba(0, 0, 0, 0)") {
            document.documentElement.style.setProperty("--sf-spotify-lyrics-bg", color);
        }
    }

    // Сторож для «Совместимость со Spotify»: оформление держится на хэшированных классах Spotify, а они
    // меняются при обновлениях. Проверяем их по стилям Spotify сразу после запуска, не дожидаясь, пока
    // откроют текст. Новый хэшированный класс в этом файле — добавить сюда (следит tests/lyrics_health).
    // core: без этого класса оформление не работает совсем; остальные — отдельные детали.
    const LYRICS_CLASSES = [
        { cls: "J4_kkGYm5hjbZlztykxr", part: "строки текста", core: true },
        { cls: "SOT5gG00YqnGQ4uR7PwQ", part: "активная строка", core: true },
        { cls: "Root__cinema-view", part: "окно Cinema Mode", core: true },
        { cls: "y45YX8smwP4lW13IQulz", part: "спетые строки" },
        { cls: "l_p6nU70V4sJ7XaycCp3", part: "будущие строки" },
        { cls: "tTJvSBNfeQLp4kyD7ULO", part: "текст без таймкодов" },
        { cls: "bYKUVT7r4f49BUfLyTHQ", part: "строка перевода" },
        { cls: "lyrics-lyricsContent-text", part: "слова строки" },
        { cls: "wtCMUhX_QmNKSCghbq4h", part: "фон Cinema Mode" },
        { cls: "Ke_cNZcH3Yvd2QEbgKJk", part: "затемнение сверху" },
        { cls: "wYWhVPZoG93lR7ogMIug", part: "цвет фона от Spotify" },
    ];
    const LYRICS_HEALTH = { id: "lyricsLayout", label: "Оформление текста песен", features: "Cinema Mode и /lyrics" };
    const LYRICS_DOM_BROKEN = "Spotify поменял вёрстку строк — подсветка активной строки не работает, текст показывается как обычно";
    let lyricsDomBroken = false; // текст на экране есть, а строк с нашим классом нет

    async function checkLyricsClasses() {
        if (getVisualMode() === "classic") return ["skip", "выбран стиль «Классика»"];
        if (lyricsDomBroken) return ["fail", LYRICS_DOM_BROKEN];
        // Лимит самопроверки — 8 с. На слабом ПК стили могут читаться дольше: это не поломка, а «не проверено»
        const have = await Promise.race([
            window.SFCore.css.spotifyClasses().catch(() => null),
            new Promise((r) => setTimeout(() => r(null), 6000)),
        ]);
        if (!have) return ["skip", "стили Spotify ещё не загрузились"];
        const missing = LYRICS_CLASSES.filter((x) => !have.has(x.cls));
        if (!missing.length) return ["ok", ""];
        return [
            missing.some((x) => x.core) ? "fail" : "warn",
            `Spotify переименовал ${missing.length} из ${LYRICS_CLASSES.length} классов: ${missing.map((x) => x.part).join(", ")}`,
        ];
    }
    function registerLyricsHealthCheck() {
        const core = window.SFCore;
        if (!core?.health?.register || !core.css?.spotifyClasses) return false;
        core.health.register({ ...LYRICS_HEALTH, run: checkLyricsClasses });
        return true;
    }

    // Второй рубеж, когда текст открыт: слова на экране есть, а строк с нашим классом нет — Spotify сменил
    // вёрстку, хотя сам класс в стилях мог остаться. (data-testid у строк в Spotify 1.3.14 пустой.)
    function reportLyricsLayout(root) {
        if (lyricsDomBroken || !root.querySelector(".lyrics-lyricsContent-text")) return;
        if (root.querySelector(".J4_kkGYm5hjbZlztykxr")) return;
        lyricsDomBroken = true;
        window.SFCore?.health?.report(LYRICS_HEALTH.id, LYRICS_HEALTH.label, "fail", LYRICS_DOM_BROKEN, LYRICS_HEALTH.features);
    }

    function markCinemaLyricsState(cinemaEl) {
        reportLyricsLayout(cinemaEl);
        const firstLine = cinemaEl.querySelector(".J4_kkGYm5hjbZlztykxr");
        const hasLyrics = Boolean(firstLine || cinemaEl.querySelector(".lyrics-lyricsContent-text"));
        if (hasLyrics) {
            if (cinemaEl.getAttribute("data-sf-cinema-lyrics") !== "true") {
                cinemaEl.setAttribute("data-sf-cinema-lyrics", "true");
            }

            // Копируем родной цвет текста самого Spotify на весь контейнер, чтобы верх и низ совпадали 1-в-1
            syncSpotifyNativeLyricsColor(cinemaEl);

            if (firstLine?.parentElement) {
                firstLine.parentElement.classList.add("sf-lyrics-lines-wrap");
            }
            ensureHudInBackground(cinemaEl);
        } else if (cinemaEl.hasAttribute("data-sf-cinema-lyrics")) {
            cinemaEl.removeAttribute("data-sf-cinema-lyrics");
        }
    }

    function scanLyricsContainers() {
        syncLyricsPageAttribute();
        unlockLyricsButtons();

        if (isOnLyricsPage()) {
            const mainView = document.querySelector(".Root__main-view");
            if (mainView) {
                const { coverUrl } = extractTrackVisualData();
                if (coverUrl && coverUrl !== lastAnalyzedCoverSrc) {
                    syncTrackArtworkToCss();
                }
                reportLyricsLayout(mainView);
                const firstLine = mainView.querySelector(".J4_kkGYm5hjbZlztykxr");
                if (firstLine?.parentElement) {
                    firstLine.parentElement.classList.add("sf-lyrics-lines-wrap");
                    mainView.querySelector(":scope > .sf-lyrics-empty-hud")?.remove();
                    document.documentElement.removeAttribute("data-sf-empty-lyrics");
                    ensureHudInBackground(mainView);
                } else {
                    mainView.querySelector(":scope > .sf-lyrics-hud:not(.sf-lyrics-empty-hud)")?.remove();
                    ensureEmptyLyricsHud();
                }
            }
            document
                .querySelectorAll(".lyrics-lyrics-container > .lyrics-lyrics-background")
                .forEach((bgEl) => ensureHudInBackground(bgEl));
        }

        const cinemaEl = document.querySelector(".Root__cinema-view");
        if (cinemaEl) {
            markCinemaLyricsState(cinemaEl);
        }
    }

    let ownViewStarted = false;
    function startOwnView() {
        if (ownViewStarted) return;
        ownViewStarted = true;
        injectLyricsStyles();
        if (!registerLyricsHealthCheck()) window.addEventListener("sfcore-ready", registerLyricsHealthCheck, { once: true });
        applyRootAttributes();
        bindUnlockedLyricsClick();
        watchPlayerBarLyricsButton();
        syncTrackArtworkToCss();
        scanLyricsContainers();

        Spicetify.Player.addEventListener("songchange", () => {
            resetLyricsButtons();
            syncTrackArtworkToCss();
            setTimeout(() => {
                syncTrackArtworkToCss();
                scanLyricsContainers();
            }, 350);
        });

        // Троттлинг MutationObserver (только если открыт /lyrics или Cinema Mode — 0% нагрузки при клике на аватарку и ресайзе панелей!)
        let scanScheduled = false;
        const observer = new MutationObserver(() => {
            if (scanScheduled) return;
            if (!isOnLyricsPage() && !document.querySelector(".Root__cinema-view")) return;
            scanScheduled = true;
            setTimeout(() => {
                scanScheduled = false;
                scanLyricsContainers();
            }, 400);
        });
        const topContainer = document.querySelector(".Root__top-container") || document.body;
        observer.observe(topContainer, { childList: true, subtree: true });

        if (Spicetify.Platform?.History?.listen) {
            Spicetify.Platform.History.listen(() => {
                setTimeout(scanLyricsContainers, 100);
            });
        }

        console.log("[LyricsVisual] Плагин современного визуала режима «Текст» успешно загружен.");
    }

    window.__sfLyricsVisual = { ownView: () => ownViewStarted };
    if (zenEnabled()) followZen();
    else startOwnView();
})();

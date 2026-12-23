// NAME: My Wave Window (окно «Моей волны»)
// AUTHOR: Antigravity
// DESCRIPTION: Пульт «Моей волны»: сфера, плеер, настройки. Сама волна — в myWave.js: она создаёт окно и передаёт ему всё нужное

// wave — то, что волна открывает окну (список — в openOverlay в myWave.js). Своих решений о музыке здесь нет:
// окно показывает waveState и зовёт функции волны. Возвращает { open, close, refresh }
window.SFWaveUi = function createWaveWindow(wave) {
    const {
        waveState, MOODS, MOOD_PRESETS, MOOD_PROFILES, ICON_WAVE_SVG,
        saveSettings, presetWave, searchWaveReference, expStatsText,
        startOrRefreshWave, reattachWave, stopWave, endHereWave, setWaveEngine, isWaveTrackPlaying,
        recordWaveFeedback, skipGuardLeft, addCurrentTrackToTargetPlaylist, loadTargetPlaylistUris,
        tasteSummary, forgetTaste, setTasteMemory,
    } = wave;

    const OVERLAY_ID = "sf-mywave-overlay";
    const PRESETS_KEY = "sf:myWavePresets_v1"; // свои сохранённые пресеты

    // ---- Варианты настроек ----
    const FAMILIARITY = [
        { id: "familiar", label: "Любимое" },
        { id: "balanced", label: "Баланс" },
        { id: "discovery", label: "Незнакомое" },
        { id: "strict", label: "Только новое" },
    ];

    const VOCALS = [
        { id: "any", label: "Любой" },
        { id: "instrumental", label: "Без слов" },
        { id: "lessVocal", label: "Поменьше вокала" },
        { id: "vocal", label: "С вокалом" },
    ];

    const SOURCES = [
        { id: "taste", label: "Мой вкус" },
        { id: "current", label: "От текущего трека" },
        { id: "liked", label: "Любимые треки" },
        { id: "fresh", label: "Свежие лайки" },
        { id: "target", label: "От целевого плейлиста" },
        { id: "wide", label: "Широкий охват" },
        { id: "none", label: "Без привязки ко мне", expOnly: true },
    ];

    const TEMPOS = [
        { id: "any", label: "Любой" },
        { id: "verySlow", label: "Очень медленный (до 80)" },
        { id: "slow", label: "Медленный (до 100)" },
        { id: "mid", label: "Средний (100–130)" },
        { id: "fast", label: "Быстрый (130+)" },
        { id: "veryFast", label: "Очень быстрый (150+)" },
    ];

    const DURATIONS = [
        { id: "any", label: "Любая" },
        { id: "short", label: "Короткие (< 3 мин)" },
        { id: "medium", label: "Средние (3–4,5 мин)" },
        { id: "long", label: "Длинные (4+ мин)" },
        { id: "epic", label: "Очень длинные (6+ мин)" },
    ];

    const SOUNDS = [
        { id: "any", label: "Любое" },
        { id: "bass", label: "Плотный бас" },
        { id: "soft", label: "Мягкое и тихое" },
        { id: "bright", label: "Яркое и звонкое" },
        { id: "loud", label: "Громкое и плотное" },
        { id: "acoustic", label: "Живое / акустика" },
        { id: "electronic", label: "Электронное" },
    ];

    const VIBES = [
        { id: "any", label: "Любой" },
        { id: "happy", label: "Весёлый" },
        { id: "dark", label: "Мрачный" },
        { id: "dance", label: "Танцевальный" },
        { id: "calm", label: "Спокойный" },
        { id: "epic", label: "Эпичный" },
    ];

    // Тонкая настройка волны
    const ARTIST_VARIETY = [
        { id: "1", label: "1 трек артиста" },
        { id: "2", label: "До 2 треков" },
        { id: "3", label: "До 3 треков" },
    ];

    const ORDERS = [
        { id: "smart", label: "Как подобрала волна" },
        { id: "smooth", label: "Плавные переходы (BPM)" },
        { id: "shuffle", label: "Вперемешку" },
    ];

    const VERSIONS = [
        { id: "all", label: "Любые версии" },
        { id: "noSpeed", label: "Без sped up / slowed" },
        { id: "original", label: "Только оригиналы" },
    ];

    const EXPLICIT = [
        { id: "allow", label: "Можно explicit" },
        { id: "clean", label: "Без explicit" },
    ];
    const BATCH_SIZES = [
        { id: "20", label: "20 треков" },
        { id: "32", label: "32 трека" },
        { id: "50", label: "50 треков" },
    ];

    let overlayRefreshFn = null; // есть, только пока окно открыто
    let orbAnimId = null;
    let escListener = null;
    let transportTimer = 0; // обновление полосы времени/громкости

    function el(tag, cls, text) {
        const node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text != null) node.textContent = text;
        return node;
    }

    function extractCover(item) {
        if (!item) return "";
        let url = "";
        if (Array.isArray(item.images) && item.images.length) {
            const best = item.images.find((i) => i && i.url && (i.width || 0) >= 160) || item.images[0];
            url = best?.url || "";
        }
        if (!url) {
            url = item.metadata?.image_url || item.album?.images?.[0]?.url || "";
        }
        if (url.startsWith("spotify:image:")) {
            url = "https://i.scdn.co/image/" + url.slice("spotify:image:".length);
        }
        return /^https:\/\//.test(url) ? url : "";
    }

    // «Мой вкус» в пресете «Супер-волны» значит другое — так и называем
    const sourceLabel = (settings) => (presetWave(settings) ? "По настроению" : SOURCES.find((x) => x.id === settings.source)?.label || "");

    // ---- Свои пресеты: именованные наборы всех настроек волны ----
    const PRESET_FIELDS = ["mood", "familiarity", "tempo", "duration", "sound", "vibe", "vocal", "source",
        "artistVariety", "order", "versions", "explicit", "batchSize", "expRef"];
    function loadUserPresets() {
        try {
            const arr = JSON.parse(Spicetify.LocalStorage.get(PRESETS_KEY) || "[]");
            return Array.isArray(arr) ? arr.filter((p) => p && typeof p.name === "string" && p.settings) : [];
        } catch (_) {
            return [];
        }
    }
    function saveUserPresets(list) {
        try { Spicetify.LocalStorage.set(PRESETS_KEY, JSON.stringify(list.slice(0, 24))); } catch (_) {}
    }
    function snapshotSettings(st) {
        const out = {};
        for (const k of PRESET_FIELDS) out[k] = st[k] && typeof st[k] === "object" ? { ...st[k] } : st[k];
        if (out.expRef?.here) out.expRef = { uri: out.expRef.uri, label: out.expRef.label };
        return out;
    }
    function presetEquals(a, b) {
        return PRESET_FIELDS.every((k) => JSON.stringify(a[k] ?? null) === JSON.stringify(b[k] ?? null));
    }

    const PRESET_KEYS = ["tempo", "sound", "vibe", "vocal"];
    // Подписи темпа (здесь «быстрый» без верхней границы)
    const EXP_TEMPO_LABELS = { verySlow: "до 80 BPM", slow: "до 100 BPM", mid: "100–130 BPM", fast: "130+ BPM", veryFast: "150+ BPM" };
    const presetLabel = (list, id) => (list.find((x) => x.id === id) || {}).label || id;
    function presetSummary(moodId) {
        const pr = MOOD_PRESETS[moodId];
        const prof = MOOD_PROFILES[moodId];
        if (!pr) return "";
        const parts = [];
        if (pr.tempo !== "any") parts.push(EXP_TEMPO_LABELS[pr.tempo]);
        else if (prof?.bpm) parts.push(`${prof.bpm[0]}–${prof.bpm[1]} BPM`);
        if (pr.sound !== "any") parts.push(presetLabel(SOUNDS, pr.sound));
        if (pr.vibe !== "any") parts.push(presetLabel(VIBES, pr.vibe));
        if (pr.vocal !== "any") parts.push(presetLabel(VOCALS, pr.vocal));
        return parts.length ? parts.join(" · ") : "Без ограничений — только твой вкус";
    }
    function presetMatches(settings) {
        const pr = MOOD_PRESETS[settings.mood];
        return !pr || PRESET_KEYS.every((k) => settings[k] === pr[k]);
    }

    // ------------------------------------------------------------------
    // Стили и анимированная живая сфера на Canvas
    // ------------------------------------------------------------------
    function injectStyles() {
        if (document.getElementById("sf-mywave-css")) return;
        const style = document.createElement("style");
        style.id = "sf-mywave-css";
        style.textContent = `
            #${OVERLAY_ID} {
                --mw-c1: #a855f7;
                --mw-c2: #38bdf8;
                --mw-c3: #f472b6;
                position: fixed;
                inset: 0;
                z-index: 9998;
                background: #07080c;
                color: #fff;
                overflow-y: auto;
                overflow-x: hidden;
                box-sizing: border-box;
                font-family: var(--encore-body-font-stack, sans-serif);
                /* Без -webkit-app-region на самом оверлее: Spotify вычитает зоны no-drag из всех зон drag
                   независимо от вложенности, и no-drag на весь экран убивал перетаскивание окна за верх */
                animation: sfMwFadeIn 0.22s ease-out;
            }
            #${OVERLAY_ID} { scrollbar-width: none; }
            #${OVERLAY_ID}::-webkit-scrollbar { width: 0; height: 0; display: none; }
            @keyframes sfMwFadeIn { from { opacity: 0; } to { opacity: 1; } }
            #${OVERLAY_ID} button { font-family: inherit; }
            /* Верх окна Spotify — зона перетаскивания (.body-drag-top, 60px). Всё, что нажимается,
               вырезаем из неё (no-drag), иначе Windows «съедает» клики; остальное тянет окно. */
            #${OVERLAY_ID} :is(button, input, select, textarea, a, .sf-mw-orb-wrap, .sf-mw-vol) { -webkit-app-region: no-drag; }
            /* Своя полоса перетаскивания на всю ширину над шапкой (шапка ниже 60px Spotify);
               прокручивается вместе с шапкой, чтобы не перекрывать ползунки и фильтры ниже. */
            .sf-mw-drag {
                position: absolute;
                top: 0;
                left: 0;
                right: 0;
                height: 84px;
                -webkit-app-region: drag;
            }

            /* Фон: размытая обложка + свечение цветов настроения (статичные слои, без backdrop-filter) */
            .sf-mw-bg {
                position: fixed;
                inset: 0;
                pointer-events: none;
                overflow: hidden;
                z-index: 0;
            }
            .sf-mw-bg-cover {
                position: absolute;
                inset: -10%;
                width: 120%;
                height: 120%;
                object-fit: cover;
                filter: blur(70px) saturate(1.5);
                opacity: 0.28;
                transform: translateZ(0);
                transition: opacity 0.6s ease;
            }
            .sf-mw-bg-tint {
                position: absolute;
                inset: 0;
                background:
                    radial-gradient(60% 55% at 18% 8%, color-mix(in srgb, var(--mw-c1) 34%, transparent) 0%, transparent 70%),
                    radial-gradient(55% 50% at 88% 22%, color-mix(in srgb, var(--mw-c2) 26%, transparent) 0%, transparent 72%),
                    radial-gradient(70% 60% at 50% 105%, color-mix(in srgb, var(--mw-c3) 22%, transparent) 0%, transparent 70%),
                    linear-gradient(180deg, rgba(7, 8, 12, 0.35) 0%, rgba(7, 8, 12, 0.88) 60%, #07080c 100%);
                transition: background 0.6s ease;
            }

            .sf-mw-shell {
                position: relative;
                z-index: 1;
                max-width: 1100px;
                margin: 0 auto;
                padding: 22px 32px 120px;
                box-sizing: border-box;
            }

            /* Шапка */
            @media (max-width: 1420px) {
                .sf-mw-top { padding-right: 150px; } /* не залезаем под кнопки окна */
            }
            .sf-mw-top {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 16px;
                min-height: 52px;
                margin-bottom: 8px;
            }
            .sf-mw-brand {
                display: flex;
                align-items: center;
                gap: 12px;
                font-size: 28px;
                font-weight: 800;
                letter-spacing: -0.02em;
            }
            .sf-mw-logo {
                width: 40px;
                height: 40px;
                border-radius: 12px;
                display: flex;
                align-items: center;
                justify-content: center;
                background: linear-gradient(135deg, var(--mw-c1), var(--mw-c2));
                box-shadow: 0 6px 20px color-mix(in srgb, var(--mw-c1) 45%, transparent);
            }
            .sf-mw-logo svg { width: 22px; height: 22px; color: #fff; }
            .sf-mw-live {
                display: none;
                align-items: center;
                gap: 7px;
                padding: 5px 11px;
                border-radius: 999px;
                font-size: 12.5px;
                font-weight: 700;
                letter-spacing: 0.06em;
                text-transform: uppercase;
                background: rgba(30, 215, 96, 0.14);
                color: #4ade80;
                border: 1px solid rgba(30, 215, 96, 0.35);
            }
            .sf-mw-live.on { display: inline-flex; }
            .sf-mw-live::before {
                content: "";
                width: 7px;
                height: 7px;
                border-radius: 50%;
                background: #22c55e;
                box-shadow: 0 0 0 0 rgba(34, 197, 94, 0.7);
                animation: sfMwPulse 1.6s infinite;
            }
            #${OVERLAY_ID}.still .sf-mw-live::before { animation: none; }
            @keyframes sfMwPulse {
                0% { box-shadow: 0 0 0 0 rgba(34, 197, 94, 0.6); }
                70% { box-shadow: 0 0 0 7px rgba(34, 197, 94, 0); }
                100% { box-shadow: 0 0 0 0 rgba(34, 197, 94, 0); }
            }
            .sf-mw-top-actions { display: flex; gap: 8px; }
            .sf-mw-top-btn {
                display: inline-flex;
                align-items: center;
                gap: 8px;
                height: 40px;
                padding: 0 18px;
                border-radius: 999px;
                border: 1px solid rgba(255, 255, 255, 0.14);
                background: rgba(255, 255, 255, 0.08);
                color: #fff;
                font-size: 15px;
                font-weight: 700;
                cursor: pointer;
                transition: background 0.15s, border-color 0.15s, transform 0.1s;
            }
            .sf-mw-top-btn:hover { background: rgba(255, 255, 255, 0.16); }
            .sf-mw-top-btn:active { transform: scale(0.97); }
            .sf-mw-super {
                display: inline-flex;
                align-items: center;
                gap: 10px;
                height: 40px;
                padding: 0 18px;
                border-radius: 999px;
                border: 1px solid rgba(255, 255, 255, 0.16);
                background: rgba(255, 255, 255, 0.07);
                color: #fff;
                font-size: 14.5px;
                font-weight: 700;
                cursor: pointer;
                -webkit-app-region: no-drag;
                transition: background 0.2s, border-color 0.2s, box-shadow 0.2s;
            }
            .sf-mw-super:hover { background: rgba(255, 255, 255, 0.14); }
            .sf-mw-super:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
            .sf-mw-super small { font-size: 12px; font-weight: 600; color: rgba(255, 255, 255, 0.6); }
            .sf-mw-super-dot { width: 10px; height: 10px; border-radius: 50%; background: rgba(255, 255, 255, 0.3); }
            .sf-mw-super.on { background: linear-gradient(100deg, rgba(124, 58, 237, 0.85), rgba(219, 39, 119, 0.85)); border-color: rgba(255, 255, 255, 0.4); box-shadow: 0 4px 22px rgba(168, 85, 247, 0.4); }
            .sf-mw-super.on small { color: rgba(255, 255, 255, 0.9); }
            .sf-mw-super.on .sf-mw-super-dot { background: #fff; box-shadow: 0 0 8px #fff; }
            .sf-mw-exp-line {
                max-width: 360px;
                margin-top: 6px;
                font-size: 12px;
                line-height: 1.45;
                color: rgba(255, 255, 255, 0.55);
                text-align: center;
            }
            .sf-mw-ref { margin-bottom: 12px; }
            .sf-mw-ref-row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
            .sf-mw-ref-input, .sf-mw-mp-name {
                flex: 1 1 260px;
                height: 38px;
                padding: 0 14px;
                border-radius: 999px;
                border: 1px solid rgba(255, 255, 255, 0.14);
                background: rgba(255, 255, 255, 0.06);
                color: #fff;
                font: inherit;
                font-size: 14px;
                outline: none;
            }
            .sf-mw-ref-input:focus, .sf-mw-mp-name:focus { border-color: rgba(255, 255, 255, 0.35); }
            .sf-mw-ref-chip { display: flex; align-items: center; gap: 6px; }
            .sf-mw-ref-cur {
                padding: 7px 12px;
                border-radius: 999px;
                background: linear-gradient(135deg, var(--mw-c1), var(--mw-c3));
                font-size: 13px;
                font-weight: 700;
                max-width: 320px;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .sf-mw-ref-x {
                width: 28px;
                height: 28px;
                border-radius: 50%;
                border: 1px solid rgba(255, 255, 255, 0.2);
                background: transparent;
                color: #fff;
                font-size: 16px;
                cursor: pointer;
            }
            .sf-mw-ref-results { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
            .sf-mw-ref-results:empty { display: none; }
            .sf-mw-ref-hint { font-size: 13px; color: rgba(255, 255, 255, 0.5); }
            .sf-mw-top-btn.close:hover { background: rgba(244, 63, 94, 0.22); border-color: rgba(244, 63, 94, 0.6); }

            /* Герой: сфера + сейчас играет */
            .sf-mw-hero {
                display: grid;
                grid-template-columns: minmax(300px, 1fr) minmax(340px, 1.15fr);
                gap: 28px;
                align-items: center;
                margin: 10px 0 34px;
            }
            @media (max-width: 860px) {
                .sf-mw-hero { grid-template-columns: 1fr; }
            }
            .sf-mw-orb-col {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 14px;
            }
            .sf-mw-orb-wrap {
                position: relative;
                width: 300px;
                height: 300px;
                display: flex;
                align-items: center;
                justify-content: center;
                cursor: pointer;
                transition: transform 0.25s ease;
            }
            .sf-mw-orb-wrap:hover { transform: scale(1.025); }
            .sf-mw-orb-canvas {
                position: absolute;
                inset: 0;
                width: 300px;
                height: 300px;
                pointer-events: none;
            }
            .sf-mw-orb-btn {
                position: relative;
                z-index: 2;
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 4px;
                border-radius: 999px;
                margin-top: -18px;
                padding: 12px 28px;
                background: rgba(8, 9, 14, 0.62);
                border: 1.5px solid rgba(255, 255, 255, 0.26);
                color: #fff;
                font-size: 20px;
                font-weight: 800;
                cursor: pointer;
                box-shadow: 0 14px 36px rgba(0, 0, 0, 0.5);
                transition: border-color 0.2s, box-shadow 0.2s, background 0.2s;
            }
            .sf-mw-orb-btn:hover { background: rgba(8, 9, 14, 0.78); border-color: rgba(255, 255, 255, 0.45); }
            .sf-mw-orb-btn.dirty {
                border-color: #1ed760;
                box-shadow: 0 0 28px rgba(30, 215, 96, 0.5);
            }
            .sf-mw-orb-sub {
                font-size: 12px;
                font-weight: 600;
                letter-spacing: 0.04em;
                color: rgba(255, 255, 255, 0.62);
            }
            .sf-mw-viz {
                display: flex;
                gap: 4px;
                padding: 4px;
                border-radius: 999px;
                background: rgba(255, 255, 255, 0.06);
                border: 1px solid rgba(255, 255, 255, 0.1);
            }
            .sf-mw-viz-btn {
                padding: 6px 12px;
                white-space: nowrap;
                border: 0;
                border-radius: 999px;
                background: transparent;
                color: rgba(255, 255, 255, 0.72);
                font-size: 13px;
                font-weight: 700;
                cursor: pointer;
                transition: background 0.15s, color 0.15s;
            }
            .sf-mw-viz-btn:hover { color: #fff; background: rgba(255, 255, 255, 0.08); }
            .sf-mw-viz-btn.fs { display: inline-flex; align-items: center; padding: 6px 10px; }
            .sf-mw-fs {
                position: fixed;
                inset: 0;
                z-index: 60;
                background:
                    radial-gradient(60% 60% at 50% 50%, color-mix(in srgb, var(--mw-c1) 22%, transparent) 0%, transparent 70%),
                    #05060a;
                cursor: none;
            }
            .sf-mw-fs:not(.idle) { cursor: default; }
            .sf-mw-fs-canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
            .sf-mw-fs-head {
                position: absolute;
                top: 7vh;
                left: 0;
                right: 0;
                text-align: center;
                pointer-events: none;
                text-shadow: 0 2px 24px rgba(0, 0, 0, 0.6);
            }
            .sf-mw-fs-title { font-size: clamp(26px, 3.6vw, 56px); font-weight: 800; letter-spacing: -0.01em; padding: 0 8vw; }
            .sf-mw-fs-artist { margin-top: 8px; font-size: clamp(15px, 1.6vw, 24px); color: rgba(255, 255, 255, 0.7); }
            .sf-mw-fs-hint {
                position: absolute;
                bottom: 4vh;
                left: 0;
                right: 0;
                text-align: center;
                font-size: 13px;
                color: rgba(255, 255, 255, 0.45);
                transition: opacity 0.6s;
            }
            .sf-mw-fs.idle .sf-mw-fs-hint { opacity: 0; }
            .sf-mw-mp-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
            .sf-mw-mp-chip {
                display: inline-flex;
                align-items: center;
                border-radius: 999px;
                border: 1px solid rgba(255, 255, 255, 0.14);
                background: rgba(255, 255, 255, 0.06);
                overflow: hidden;
            }
            .sf-mw-mp-chip.active { background: linear-gradient(135deg, var(--mw-c1), var(--mw-c2)); border-color: transparent; }
            .sf-mw-mp-go {
                padding: 9px 6px 9px 16px;
                border: 0;
                background: transparent;
                color: #fff;
                font-size: 14.5px;
                font-weight: 700;
                cursor: pointer;
            }
            .sf-mw-mp-del {
                width: 30px;
                height: 36px;
                border: 0;
                background: transparent;
                color: rgba(255, 255, 255, 0.45);
                font-size: 16px;
                cursor: pointer;
            }
            .sf-mw-mp-del:hover { color: #fff; }
            .sf-mw-mp-chip:hover { border-color: rgba(255, 255, 255, 0.3); }
            .sf-mw-mp-add {
                padding: 9px 15px;
                border-radius: 999px;
                border: 1px dashed rgba(255, 255, 255, 0.3);
                background: transparent;
                color: rgba(255, 255, 255, 0.8);
                font-size: 14px;
                font-weight: 700;
                cursor: pointer;
            }
            .sf-mw-mp-add:hover { color: #fff; border-color: rgba(255, 255, 255, 0.55); }
            .sf-mw-mp-form { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 10px; }
            .sf-mw-mp-name { flex: 0 1 340px; }
            .sf-mw-taste-text { font-size: 13px; line-height: 1.45; color: rgba(255, 255, 255, 0.65); margin-bottom: 10px; }
            .sf-mw-pill.danger:hover { background: rgba(244, 63, 94, 0.25); border-color: rgba(244, 63, 94, 0.6); }
            .sf-mw-viz-btn.active { background: rgba(255, 255, 255, 0.92); color: #0b0c10; }
            .sf-mw-bg-cover:not([src]) { display: none; }
            .sf-mw-status {
                font-size: 15.5px;
                color: rgba(255, 255, 255, 0.82);
                text-align: center;
                max-width: 360px;
                min-height: 22px;
            }
            .sf-mw-summary {
                display: flex;
                flex-wrap: wrap;
                justify-content: center;
                gap: 6px;
            }
            .sf-mw-summary span {
                font-size: 12.5px;
                font-weight: 600;
                padding: 4px 10px;
                border-radius: 999px;
                background: rgba(255, 255, 255, 0.07);
                border: 1px solid rgba(255, 255, 255, 0.1);
                color: rgba(255, 255, 255, 0.78);
            }

            .sf-mw-now {
                position: relative;
                display: flex;
                flex-direction: column;
                gap: 18px;
                padding: 22px;
                border-radius: 22px;
                background: linear-gradient(160deg, rgba(255, 255, 255, 0.09), rgba(255, 255, 255, 0.035));
                border: 1px solid rgba(255, 255, 255, 0.12);
                box-shadow: 0 20px 50px rgba(0, 0, 0, 0.35);
            }
            /* Играет не волна: пульт не показывает чужой трек и кнопки, которые к нему не относятся */
            .sf-mw-now.idle .sf-mw-transport,
            .sf-mw-now.idle .sf-mw-actions,
            .sf-mw-now.idle .sf-mw-ctl-btn:not(.play) { display: none; }
            .sf-mw-now-head {
                display: flex;
                align-items: center;
                gap: 18px;
                min-width: 0;
            }
            .sf-mw-cover {
                width: 118px;
                height: 118px;
                flex: 0 0 auto;
                border-radius: 14px;
                object-fit: cover;
                background: linear-gradient(135deg, var(--mw-c1), var(--mw-c2));
                box-shadow: 0 14px 34px color-mix(in srgb, var(--mw-c1) 35%, rgba(0, 0, 0, 0.5));
            }
            .sf-mw-cover:not([src]), .sf-mw-cover[src=""] { visibility: visible; }
            .sf-mw-now-meta { flex: 1; min-width: 0; }
            .sf-mw-now-tag {
                font-size: 12px;
                font-weight: 700;
                letter-spacing: 0.08em;
                text-transform: uppercase;
                color: rgba(255, 255, 255, 0.55);
                margin-bottom: 6px;
            }
            .sf-mw-now-tag.wave { color: color-mix(in srgb, var(--mw-c2) 75%, #fff); }
            .sf-mw-now-title {
                font-weight: 800;
                font-size: 22px;
                line-height: 1.2;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            .sf-mw-now-artist {
                margin-top: 3px;
                font-size: 15.5px;
                color: rgba(255, 255, 255, 0.7);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            .sf-mw-transport { margin: 4px 0 2px; }
            .sf-mw-seek, .sf-mw-vol {
                display: flex;
                align-items: center;
                gap: 10px;
            }
            .sf-mw-vol { justify-content: center; margin: -2px auto 2px; max-width: 260px; width: 100%; }
            .sf-mw-time {
                min-width: 38px;
                font-size: 12px;
                font-variant-numeric: tabular-nums;
                color: rgba(255, 255, 255, 0.6);
                text-align: center;
            }
            .sf-mw-time.vol { min-width: 34px; text-align: left; }
            .sf-mw-range {
                --pct: 0%;
                flex: 1;
                height: 4px;
                margin: 0;
                -webkit-appearance: none;
                appearance: none;
                border-radius: 999px;
                background: linear-gradient(90deg, #fff var(--pct), rgba(255, 255, 255, 0.18) var(--pct));
                cursor: pointer;
                outline: none;
            }
            .sf-mw-range:hover { background: linear-gradient(90deg, var(--mw-c1) 0%, var(--mw-c3) var(--pct), rgba(255, 255, 255, 0.22) var(--pct)); }
            .sf-mw-range::-webkit-slider-thumb {
                -webkit-appearance: none;
                width: 12px;
                height: 12px;
                border-radius: 50%;
                background: #fff;
                box-shadow: 0 1px 4px rgba(0, 0, 0, 0.5);
                opacity: 0;
                transition: opacity 0.12s;
            }
            .sf-mw-range:hover::-webkit-slider-thumb, .sf-mw-range:active::-webkit-slider-thumb, .sf-mw-range:focus-visible::-webkit-slider-thumb { opacity: 1; }
            .sf-mw-mute {
                width: 30px;
                height: 30px;
                flex: 0 0 auto;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                border: 0;
                border-radius: 50%;
                background: transparent;
                color: rgba(255, 255, 255, 0.8);
                cursor: pointer;
            }
            .sf-mw-mute:hover { color: #fff; background: rgba(255, 255, 255, 0.1); }
            .sf-mw-controls {
                display: flex;
                align-items: center;
                justify-content: center;
                gap: 14px;
            }
            .sf-mw-ctl-btn {
                width: 44px;
                height: 44px;
                border-radius: 50%;
                border: 1px solid rgba(255, 255, 255, 0.16);
                background: rgba(255, 255, 255, 0.08);
                color: #fff;
                cursor: pointer;
                display: flex;
                align-items: center;
                justify-content: center;
                transition: background 0.15s, transform 0.1s;
            }
            .sf-mw-ctl-btn svg { width: 18px; height: 18px; }
            .sf-mw-ctl-btn:hover { background: rgba(255, 255, 255, 0.18); transform: scale(1.06); }
            .sf-mw-ctl-btn.play {
                width: 58px;
                height: 58px;
                background: #fff;
                color: #090a0d;
                border-color: #fff;
                box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
            }
            .sf-mw-ctl-btn.play svg { width: 22px; height: 22px; }
            .sf-mw-actions {
                display: grid;
                grid-template-columns: repeat(3, 1fr);
                gap: 8px;
            }
            .sf-mw-fb-btn {
                height: 40px;
                padding: 0 12px;
                border-radius: 12px;
                border: 1px solid rgba(255, 255, 255, 0.14);
                background: rgba(255, 255, 255, 0.07);
                color: #fff;
                font-size: 14px;
                font-weight: 700;
                cursor: pointer;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                transition: background 0.15s, border-color 0.15s;
            }
            .sf-mw-fb-btn:hover { background: rgba(255, 255, 255, 0.15); }
            .sf-mw-fb-btn.add:hover { background: rgba(56, 189, 248, 0.24); border-color: #38bdf8; }
            .sf-mw-fb-btn.add { display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
            .sf-mw-add-text { overflow: hidden; text-overflow: ellipsis; }
            .sf-mw-add-icon { display: none; flex: 0 0 auto; width: 18px; height: 18px; border-radius: 50%; background: #1ed760; color: #04120a; align-items: center; justify-content: center; }
            .sf-mw-fb-btn.add.done { background: rgba(30, 215, 96, 0.18); border-color: rgba(30, 215, 96, 0.75); color: #b9f5cf; }
            .sf-mw-fb-btn.add.done .sf-mw-add-icon { display: inline-flex; }
            .sf-mw-fb-btn.add.pop { animation: sfMwAddPop 0.45s ease-out; }
            .sf-mw-fb-btn.add.pop .sf-mw-add-icon { animation: sfMwCheckIn 0.45s ease-out; }
            @keyframes sfMwAddPop { 0% { transform: scale(1); box-shadow: 0 0 0 0 rgba(30, 215, 96, 0.6); } 40% { transform: scale(1.05); } 100% { transform: scale(1); box-shadow: 0 0 0 14px rgba(30, 215, 96, 0); } }
            @keyframes sfMwCheckIn { 0% { transform: scale(0) rotate(-30deg); } 70% { transform: scale(1.25); } 100% { transform: scale(1); } }
            .sf-mw-fb-btn.like:hover { background: rgba(30, 215, 96, 0.24); border-color: #1ed760; }
            .sf-mw-held { opacity: 0.4; cursor: not-allowed !important; }
            .sf-mw-fb-btn.dislike:hover { background: rgba(244, 63, 94, 0.24); border-color: #f43f5e; }

            /* Секции настроек */
            .sf-mw-section { margin-bottom: 26px; }
            .sf-mw-section-title {
                display: flex;
                align-items: baseline;
                gap: 10px;
                font-size: 19px;
                font-weight: 800;
                margin: 0 0 12px 2px;
            }
            .sf-mw-section-title small {
                font-size: 13px;
                font-weight: 500;
                color: rgba(255, 255, 255, 0.5);
            }
            .sf-mw-moods {
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(196px, 1fr));
                gap: 10px;
            }
            .sf-mw-mood {
                position: relative;
                text-align: left;
                padding: 14px 16px;
                min-height: 82px;
                border-radius: 16px;
                border: 1px solid rgba(255, 255, 255, 0.1);
                background: rgba(255, 255, 255, 0.05);
                color: #fff;
                cursor: pointer;
                overflow: hidden;
                transition: transform 0.12s, border-color 0.15s, background 0.15s;
            }
            .sf-mw-mood::before {
                content: "";
                position: absolute;
                inset: 0;
                background: linear-gradient(135deg, var(--m1), var(--m2) 55%, var(--m3));
                opacity: 0.16;
                transition: opacity 0.2s;
            }
            .sf-mw-mood:hover { transform: translateY(-2px); border-color: rgba(255, 255, 255, 0.24); }
            .sf-mw-mood:hover::before { opacity: 0.3; }
            .sf-mw-mood.active { border-color: rgba(255, 255, 255, 0.85); box-shadow: 0 10px 28px color-mix(in srgb, var(--m1) 40%, transparent); }
            .sf-mw-mood.active::before { opacity: 0.62; }
            .sf-mw-mood b, .sf-mw-mood span, .sf-mw-mood i { position: relative; display: block; }
            .sf-mw-mood-preset { display: none !important; }
            .sf-mw-moods.presets .sf-mw-mood-preset {
                display: block !important;
                margin-top: 8px;
                padding-top: 7px;
                border-top: 1px solid rgba(255, 255, 255, 0.12);
                font-style: normal;
                font-size: 11.5px;
                font-weight: 700;
                line-height: 1.4;
                color: rgba(255, 255, 255, 0.92);
            }
            .sf-mw-mood.edited .sf-mw-mood-preset::after {
                content: " · свои правки";
                font-weight: 600;
                color: rgba(255, 255, 255, 0.6);
            }
            .sf-mw-mood b { font-size: 16px; font-weight: 800; margin-bottom: 4px; }
            .sf-mw-mood span { font-size: 12.5px; line-height: 1.35; color: rgba(255, 255, 255, 0.78); }

            .sf-mw-grid {
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
                gap: 12px;
            }
            .sf-mw-card {
                background: rgba(255, 255, 255, 0.045);
                border: 1px solid rgba(255, 255, 255, 0.09);
                border-radius: 18px;
                padding: 16px 18px 18px;
                display: flex;
                flex-direction: column;
                gap: 12px;
            }
            .sf-mw-card-title {
                font-size: 13px;
                font-weight: 700;
                text-transform: uppercase;
                letter-spacing: 0.08em;
                color: rgba(255, 255, 255, 0.58);
            }
            .sf-mw-pills {
                display: flex;
                flex-wrap: wrap;
                gap: 8px;
            }
            .sf-mw-pill {
                padding: 9px 15px;
                border-radius: 999px;
                border: 1px solid rgba(255, 255, 255, 0.14);
                background: rgba(255, 255, 255, 0.06);
                color: rgba(255, 255, 255, 0.92);
                font-size: 14.5px;
                font-weight: 600;
                cursor: pointer;
                transition: background 0.15s, border-color 0.15s, transform 0.1s;
            }
            .sf-mw-pill:hover { background: rgba(255, 255, 255, 0.14); transform: translateY(-1px); }
            .sf-mw-pill.active {
                background: linear-gradient(135deg, var(--mw-c1), var(--mw-c2));
                border-color: transparent;
                color: #fff;
                box-shadow: 0 6px 18px color-mix(in srgb, var(--mw-c1) 38%, transparent);
            }

            .sf-mw-advanced {
                border-radius: 18px;
                border: 1px solid rgba(255, 255, 255, 0.09);
                background: rgba(255, 255, 255, 0.03);
                padding: 4px 18px;
            }
            .sf-mw-advanced > summary {
                list-style: none;
                cursor: pointer;
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 14px 0;
                font-size: 17px;
                font-weight: 800;
            }
            .sf-mw-advanced > summary::-webkit-details-marker { display: none; }
            .sf-mw-advanced > summary::after {
                content: "▾";
                font-size: 16px;
                color: rgba(255, 255, 255, 0.6);
                transition: transform 0.2s;
            }
            .sf-mw-advanced[open] > summary::after { transform: rotate(180deg); }
            .sf-mw-advanced .sf-mw-grid { padding-bottom: 18px; }
            .sf-mw-advanced .sf-mw-card { background: rgba(255, 255, 255, 0.035); }

            .sf-mw-footer {
                margin-top: 18px;
                text-align: center;
                font-size: 12.5px;
                color: rgba(255, 255, 255, 0.4);
            }

            /* Плавающая панель «Применить настройки» */
            .sf-mw-applybar {
                position: fixed;
                left: 50%;
                bottom: 28px;
                z-index: 3;
                display: flex;
                align-items: center;
                gap: 14px;
                padding: 10px 10px 10px 20px;
                border-radius: 999px;
                background: rgba(16, 18, 25, 0.96);
                border: 1px solid rgba(255, 255, 255, 0.14);
                box-shadow: 0 16px 40px rgba(0, 0, 0, 0.55);
                font-size: 14.5px;
                font-weight: 600;
                transform: translate(-50%, 140%);
                opacity: 0;
                pointer-events: none;
                transition: transform 0.25s cubic-bezier(0.2, 0.9, 0.3, 1.2), opacity 0.2s;
            }
            .sf-mw-applybar.show {
                transform: translate(-50%, 0);
                opacity: 1;
                pointer-events: auto;
            }
            .sf-mw-applybar button {
                height: 38px;
                padding: 0 18px;
                border-radius: 999px;
                border: 0;
                background: #1ed760;
                color: #062b12;
                font-size: 14.5px;
                font-weight: 800;
                cursor: pointer;
            }
            .sf-mw-applybar button:hover { background: #3be477; }
        `;
        document.head.appendChild(style);
    }

    const SVG_PREV = `<svg viewBox="0 0 16 16" fill="currentColor"><path d="M3.3 1a.7.7 0 0 1 .7.7v5.15l9.95-5.744a.7.7 0 0 1 1.05.606v12.575a.7.7 0 0 1-1.05.607L4 9.149V14.3a.7.7 0 0 1-.7.7H1.7a.7.7 0 0 1-.7-.7V1.7a.7.7 0 0 1 .7-.7h1.6z"/></svg>`;
    const SVG_NEXT = `<svg viewBox="0 0 16 16" fill="currentColor"><path d="M12.7 1a.7.7 0 0 0-.7.7v5.15L2.05 1.107A.7.7 0 0 0 1 1.712v12.575a.7.7 0 0 0 1.05.607L12 9.149V14.3a.7.7 0 0 0 .7.7h1.6a.7.7 0 0 0 .7-.7V1.7a.7.7 0 0 0-.7-.7h-1.6z"/></svg>`;
    const SVG_PLAY = `<svg viewBox="0 0 16 16" fill="currentColor"><path d="M3 1.713a.7.7 0 0 1 1.05-.607l10.89 6.288a.7.7 0 0 1 0 1.212L4.05 14.894A.7.7 0 0 1 3 14.288V1.713z"/></svg>`;
    const SVG_PAUSE = `<svg viewBox="0 0 16 16" fill="currentColor"><path d="M2.7 1a.7.7 0 0 0-.7.7v12.6a.7.7 0 0 0 .7.7h2.6a.7.7 0 0 0 .7-.7V1.7a.7.7 0 0 0-.7-.7H2.7zm8 0a.7.7 0 0 0-.7.7v12.6a.7.7 0 0 0 .7.7h2.6a.7.7 0 0 0 .7-.7V1.7a.7.7 0 0 0-.7-.7h-2.6z"/></svg>`;

    // Визуалайзеры в центре пульта. Пульсация синхронизирована с BPM текущего трека
    // (BPM приходит из MetadataExtensionsAPI при сборке волны; без него — 110 BPM).
    // Реальные доли трека из аудио-анализа Spotify (Spicetify.getAudioData → spclient audio-analysis).
    // beats/bars — начала долей и тактов в секундах, loud — громкость сегментов (для силы удара).
    const beatGridCache = new Map(); // uri -> { beats, bars, segStarts, segLoud, tempo } | null (нет данных)
    const beatGridPending = new Set();
    const BEAT_LATENCY_MS = 40; // звук выходит из колонок чуть позже, чем идёт прогресс плеера

    function requestBeatGrid(uri) {
        if (!uri || !uri.startsWith("spotify:track:") || beatGridCache.has(uri) || beatGridPending.has(uri)) return;
        beatGridPending.add(uri);
        // общий аудио-анализ (sfCore.js): ошибки уже превращены в null, цикл анимации не падает
        window.SFCore.audio.analysis(uri)
            .then((a) => {
                const beats = (a?.beats || []).map((b) => Number(b.start)).filter(Number.isFinite);
                const bars = (a?.bars || []).map((b) => Number(b.start)).filter(Number.isFinite);
                const segs = Array.isArray(a?.segments) ? a.segments : [];
                const tempo = Number(a?.track?.tempo) || 0;
                if (tempo >= 50 && tempo <= 220 && !waveState.bpmByUri.has(uri)) waveState.bpmByUri.set(uri, Math.round(tempo));
                beatGridCache.set(uri, beats.length > 8 ? {
                    beats,
                    bars,
                    segStarts: segs.map((x) => Number(x.start) || 0),
                    segLoud: segs.map((x) => Number(x.loudness_max) || -60),
                    tempo,
                } : null);
            })
            .catch(() => beatGridCache.set(uri, null))
            .finally(() => beatGridPending.delete(uri));
        if (beatGridCache.size > 60) beatGridCache.delete(beatGridCache.keys().next().value);
    }

    // Индекс последнего элемента массива, который <= t (бинарный поиск)
    function floorIndex(arr, t) {
        let lo = 0, hi = arr.length - 1, ans = -1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (arr[mid] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
        }
        return ans;
    }

    const VISUALIZERS = [
        { id: "off", label: "Выкл" },
        { id: "orb", label: "Сфера" },
        { id: "rings", label: "Кольца" },
        { id: "blob", label: "Блоб" },
        { id: "particles", label: "Частицы" },
    ];

    function hexToRgb(hex) {
        const h = hex.replace("#", "");
        return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
    function rgba(hex, a) {
        const [r, g, b] = hexToRgb(hex);
        return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, a)).toFixed(3)})`;
    }

    const visualizerOff = () => (waveState.settings.visualizer || "off") === "off";
    let redrawOrb = null; // перерисовать неподвижную сферу или запустить анимацию снова

    function startOrbAnimation(canvas) {
        if (orbAnimId) cancelAnimationFrame(orbAnimId);
        const baseCtx = canvas.getContext("2d");
        let ctx = baseCtx; // в полноэкранном режиме рисуем тем же кодом в большой холст
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const SIZE = 300;
        canvas.width = SIZE * dpr;
        canvas.height = SIZE * dpr;
        baseCtx.scale(dpr, dpr);
        const cx = SIZE / 2;
        const cy = SIZE / 2;
        let t = 0;
        let lastBeatIndex = "";
        let lastFrameTs = performance.now();
        let smoothPulse = 0;
        const rings = []; // для «Пульс-колец»: { r, a }
        const particles = [];
        for (let i = 0; i < 90; i++) {
            particles.push({
                ang: Math.random() * Math.PI * 2,
                dist: 40 + Math.random() * 80,
                speed: 0.002 + Math.random() * 0.006,
                size: 0.8 + Math.random() * 2.2,
                color: i % 3,
                kick: 0,
            });
        }

        // Полноэкранный режим: hd > 1 — масштаб рисунка. Мягкие свечения, нормальные для 300px,
        // при увеличении расплываются в «мыло», поэтому в hd рисуем чётче: твёрдые ядра, тонкие линии.
        let hd = 1;
        let hdParticles = null;
        function getHdParticles() {
            if (hdParticles) return hdParticles;
            hdParticles = [];
            for (let i = 0; i < 280; i++) {
                const far = Math.random();
                hdParticles.push({
                    ang: Math.random() * Math.PI * 2,
                    dist: 34 + Math.pow(far, 0.8) * 118,
                    speed: 0.0015 + Math.random() * 0.005,
                    size: 0.55 + Math.random() * Math.random() * 2.1,
                    color: i % 3,
                    tw: Math.random() * Math.PI * 2, // мерцание
                    kick: 0,
                });
            }
            return hdParticles;
        }

        function currentBpm(uri) {
            const bpm = waveState.bpmByUri.get(uri) || 0;
            return bpm >= 50 && bpm <= 220 ? bpm : 110;
        }

        // Возвращает { pulse 0..1 (резкая атака, плавный спад), beat — новая доля, bar — новая доля стала началом такта }
        function beatInfo(isPlaying, now) {
            if (!isPlaying) {
                return { pulse: 0.35 + Math.sin(now / 900) * 0.35, beat: false, bar: false }; // спокойное «дыхание» на паузе
            }
            const uri = Spicetify.Player.data?.item?.uri || "";
            requestBeatGrid(uri);
            const progressMs = Number(Spicetify.Player.getProgress?.());
            const hasProgress = Number.isFinite(progressMs) && progressMs >= 0;
            const tSec = ((hasProgress ? progressMs : now) + BEAT_LATENCY_MS) / 1000;
            const grid = beatGridCache.get(uri);

            if (grid && hasProgress) {
                const i = floorIndex(grid.beats, tSec);
                if (i >= 0) {
                    const start = grid.beats[i];
                    const next = grid.beats[i + 1] || start + 60 / (grid.tempo || currentBpm(uri));
                    const phase = Math.min(1, (tSec - start) / Math.max(0.15, next - start));
                    // сила удара — от громкости сегмента на этой доле (-35 dB … 0 dB)
                    const si = floorIndex(grid.segStarts, start + 0.02);
                    const loud = si >= 0 ? grid.segLoud[si] : -12;
                    const strength = 0.45 + 0.55 * Math.max(0, Math.min(1, (loud + 35) / 35));
                    const bi = floorIndex(grid.bars, start + 0.05);
                    const onBar = bi >= 0 && Math.abs(grid.bars[bi] - start) < 0.06;
                    const key = uri + "#" + i;
                    const beat = key !== lastBeatIndex;
                    lastBeatIndex = key;
                    return { pulse: Math.min(1, Math.exp(-phase * 5.5) * strength * (onBar ? 1.2 : 1)), beat, bar: beat && onBar };
                }
                // до первой доли (тишина в начале трека) — почти без пульса
                return { pulse: 0.08, beat: false, bar: false };
            }

            // Нет аудио-анализа: сетка по BPM от начала трека
            const beats = (tSec * 1000 * currentBpm(uri)) / 60000;
            const idx = Math.floor(beats);
            const key = uri + "#" + idx;
            const beat = key !== lastBeatIndex;
            lastBeatIndex = key;
            return { pulse: Math.exp(-(beats - idx) * 5.5), beat, bar: beat && idx % 4 === 0 };
        }

        if (window.__sfMyWave) window.__sfMyWave._beatInfo = beatInfo; // для отладки/тестов синхронизации

        function drawOrb(mood, pulse, isPlaying) {
            ctx.globalCompositeOperation = "lighter";
            for (let b = 0; b < 3; b++) {
                const angle = t * (0.7 + b * 0.25) + (b * Math.PI * 2) / 3;
                const ox = cx + Math.cos(angle) * (18 + b * 5);
                const oy = cy + Math.sin(angle * 1.15) * (18 + b * 5);
                const r = (82 + Math.sin(t * 1.4 + b) * 10) * (1 + pulse * 0.14);
                const grad = ctx.createRadialGradient(ox, oy, 8, ox, oy, r);
                if (hd > 1) {
                    grad.addColorStop(0, rgba(mood.colors[b], 0.85));
                    grad.addColorStop(0.42, rgba(mood.colors[b], 0.42));
                    grad.addColorStop(0.72, rgba(mood.colors[b], 0.08));
                    grad.addColorStop(1, rgba(mood.colors[b], 0));
                } else {
                    grad.addColorStop(0, rgba(mood.colors[b], 0.8));
                    grad.addColorStop(0.55, rgba(mood.colors[b], 0.33));
                    grad.addColorStop(1, rgba(mood.colors[b], 0));
                }
                ctx.fillStyle = grad;
                ctx.beginPath();
                ctx.arc(ox, oy, r, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.globalCompositeOperation = "source-over";
            const ringCount = hd > 1 ? 4 : 2;
            for (let k = 0; k < ringCount; k++) {
                ctx.beginPath();
                for (let a = 0; a <= Math.PI * 2 + 0.01; a += Math.PI / (hd > 1 ? 180 : 60)) {
                    const wobble = Math.sin(a * 6 + t * (2 + k)) * (isPlaying ? 3 + pulse * 4 : 2);
                    const rr = 118 + k * (hd > 1 ? 9 : 14) + wobble + pulse * 6;
                    const x = cx + Math.cos(a) * rr;
                    const y = cy + Math.sin(a) * rr;
                    if (a === 0) ctx.moveTo(x, y);
                    else ctx.lineTo(x, y);
                }
                ctx.strokeStyle = rgba(mood.colors[k % 3], k === 0 ? 0.34 + pulse * 0.25 : hd > 1 ? 0.28 - k * 0.04 : 0.2);
                ctx.lineWidth = hd > 1 ? 1.6 / hd : 1.4; // ~1.6px на экране при любом масштабе
                ctx.stroke();
            }
        }

        function drawRings(mood, pulse, beat, isPlaying, bar) {
            if (beat && isPlaying) rings.push({ r: 62, a: bar ? 1 : 0.75, w: bar ? 1.8 : 1 });
            if (!isPlaying && rings.length < 1 && Math.random() < 0.01) rings.push({ r: 62, a: 0.5 });
            for (let i = rings.length - 1; i >= 0; i--) {
                const ring = rings[i];
                ring.r += 1.5;
                ring.a *= 0.972;
                if (ring.r > 150 || ring.a < 0.02) {
                    rings.splice(i, 1);
                    continue;
                }
                ctx.beginPath();
                ctx.arc(cx, cy, ring.r, 0, Math.PI * 2);
                ctx.strokeStyle = rgba(mood.colors[i % 3], ring.a);
                ctx.lineWidth = ((2.5 * ring.a + 0.6) * (ring.w || 1)) / (hd > 1 ? Math.sqrt(hd) : 1);
                ctx.stroke();
            }
            const R = 58 * (1 + pulse * 0.18);
            const glow = ctx.createRadialGradient(cx, cy, R * 0.4, cx, cy, R * (hd > 1 ? 1.5 : 2.1));
            glow.addColorStop(0, rgba(mood.colors[0], 0.5));
            glow.addColorStop(1, rgba(mood.colors[1], 0));
            ctx.fillStyle = glow;
            ctx.beginPath();
            ctx.arc(cx, cy, R * (hd > 1 ? 1.5 : 2.1), 0, Math.PI * 2);
            ctx.fill();
            const core = ctx.createRadialGradient(cx - R * 0.3, cy - R * 0.35, R * 0.1, cx, cy, R);
            core.addColorStop(0, "rgba(255,255,255,0.95)");
            core.addColorStop(0.25, rgba(mood.colors[2], 0.95));
            core.addColorStop(1, rgba(mood.colors[0], 0.95));
            ctx.fillStyle = core;
            ctx.beginPath();
            ctx.arc(cx, cy, R, 0, Math.PI * 2);
            ctx.fill();
        }

        function drawBlob(mood, pulse) {
            const R = 84 * (1 + pulse * 0.12);
            const glowR = R * (hd > 1 ? 1.45 : 1.9);
            const glow = ctx.createRadialGradient(cx, cy, R * 0.6, cx, cy, glowR);
            glow.addColorStop(0, rgba(mood.colors[1], 0.35 + pulse * 0.2));
            glow.addColorStop(1, rgba(mood.colors[1], 0));
            ctx.fillStyle = glow;
            ctx.beginPath();
            ctx.arc(cx, cy, glowR, 0, Math.PI * 2);
            ctx.fill();

            for (let layer = 0; layer < 2; layer++) {
                ctx.beginPath();
                const k = layer === 0 ? 1 : 0.72;
                for (let a = 0; a <= Math.PI * 2 + 0.01; a += Math.PI / 90) {
                    const n =
                        Math.sin(a * 3 + t * 1.1 + layer) * 0.09 +
                        Math.sin(a * 5 - t * 1.6) * 0.05 * (1 + pulse) +
                        Math.sin(a * 7 + t * 2.3 + layer * 2) * 0.035;
                    const rr = R * k * (1 + n);
                    const x = cx + Math.cos(a) * rr;
                    const y = cy + Math.sin(a) * rr;
                    if (a === 0) ctx.moveTo(x, y);
                    else ctx.lineTo(x, y);
                }
                ctx.closePath();
                const g = ctx.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
                g.addColorStop(0, rgba(mood.colors[layer], layer === 0 ? 0.92 : 0.7));
                g.addColorStop(1, rgba(mood.colors[2 - layer], layer === 0 ? 0.92 : 0.55));
                ctx.fillStyle = g;
                ctx.fill();
            }
            // Блик
            const hl = ctx.createRadialGradient(cx - R * 0.35, cy - R * 0.4, 2, cx - R * 0.35, cy - R * 0.4, R * 0.6);
            hl.addColorStop(0, "rgba(255,255,255,0.45)");
            hl.addColorStop(1, "rgba(255,255,255,0)");
            ctx.fillStyle = hl;
            ctx.beginPath();
            ctx.arc(cx - R * 0.35, cy - R * 0.4, R * 0.6, 0, Math.PI * 2);
            ctx.fill();
        }

        function drawParticlesHd(mood, pulse, beat, isPlaying) {
            ctx.globalCompositeOperation = "lighter";
            const coreR = 50 * (1 + pulse * 0.25);
            const core = ctx.createRadialGradient(cx, cy, 2, cx, cy, coreR);
            core.addColorStop(0, rgba(mood.colors[0], 0.9));
            core.addColorStop(0.35, rgba(mood.colors[1], 0.35));
            core.addColorStop(1, rgba(mood.colors[1], 0));
            ctx.fillStyle = core;
            ctx.beginPath();
            ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
            ctx.fill();
            const px = 1 / hd; // один экранный пиксель в координатах рисунка
            for (const p of getHdParticles()) {
                if (beat && isPlaying) p.kick = (6 + Math.random() * 14) * (p.dist / 100);
                p.kick *= 0.9;
                p.ang += p.speed * (isPlaying ? 1.6 : 0.6);
                const d = p.dist + p.kick + Math.sin(t * 2 + p.ang * 3) * 3;
                const x = cx + Math.cos(p.ang) * d;
                const y = cy + Math.sin(p.ang) * d;
                const s = Math.max(px * 1.2, p.size * (1 + pulse * 0.5));
                const tw = 0.75 + 0.25 * Math.sin(t * 3 + p.tw);
                // небольшой ореол + твёрдое ядро — чёткая точка, а не размытое пятно
                const g = ctx.createRadialGradient(x, y, s * 0.6, x, y, s * 2.2);
                g.addColorStop(0, rgba(mood.colors[p.color], 0.35 * tw));
                g.addColorStop(1, rgba(mood.colors[p.color], 0));
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.arc(x, y, s * 2.2, 0, Math.PI * 2);
                ctx.fill();
                ctx.fillStyle = rgba(mood.colors[p.color], 0.95 * tw);
                ctx.beginPath();
                ctx.arc(x, y, s, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.globalCompositeOperation = "source-over";
        }

        function drawParticles(mood, pulse, beat, isPlaying) {
            if (hd > 1) return drawParticlesHd(mood, pulse, beat, isPlaying);
            ctx.globalCompositeOperation = "lighter";
            const core = ctx.createRadialGradient(cx, cy, 4, cx, cy, 56 * (1 + pulse * 0.2));
            core.addColorStop(0, rgba(mood.colors[0], 0.85));
            core.addColorStop(0.6, rgba(mood.colors[1], 0.3));
            core.addColorStop(1, rgba(mood.colors[1], 0));
            ctx.fillStyle = core;
            ctx.beginPath();
            ctx.arc(cx, cy, 56 * (1 + pulse * 0.2), 0, Math.PI * 2);
            ctx.fill();
            for (const p of particles) {
                if (beat && isPlaying) p.kick = 10 + Math.random() * 16;
                p.kick *= 0.9;
                p.ang += p.speed * (isPlaying ? 1.6 : 0.6);
                const d = p.dist + p.kick + Math.sin(t * 2 + p.ang * 3) * 4;
                const x = cx + Math.cos(p.ang) * d;
                const y = cy + Math.sin(p.ang) * d;
                const s = p.size * (1 + pulse * 0.6);
                const g = ctx.createRadialGradient(x, y, 0, x, y, s * 3);
                g.addColorStop(0, rgba(mood.colors[p.color], 0.9));
                g.addColorStop(1, rgba(mood.colors[p.color], 0));
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.arc(x, y, s * 3, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.globalCompositeOperation = "source-over";
        }

        function frame(now) {
            if (!document.getElementById(OVERLAY_ID)) {
                orbAnimId = null;
                return;
            }
            const mood = MOODS.find((m) => m.id === waveState.settings.mood) || MOODS[0];
            if (visualizerOff()) {
                // Один кадр — и цикл останавливается: ни перерисовок, ни запросов анализа ради битов
                ctx = baseCtx;
                hd = 1;
                ctx.clearRect(0, 0, SIZE, SIZE);
                t = 1;
                drawOrb(mood, 0.35, false);
                stillMood = mood.id;
                orbAnimId = null;
                return;
            }
            stillMood = "";
            const dt = Math.min(50, now - lastFrameTs);
            lastFrameTs = now;
            const isPlaying = Boolean(Spicetify.Player.isPlaying?.());
            t += (waveState.loading ? 0.08 : isPlaying ? 0.03 : 0.011) * (dt / 16.7);

            const { pulse, beat, bar } = beatInfo(isPlaying, now);
            // удар — мгновенно, спад — плавно (иначе пульс запаздывает за битом)
            smoothPulse = pulse > smoothPulse ? pulse : smoothPulse + (pulse - smoothPulse) * 0.45;

            const fs = waveState.fsCanvas && waveState.fsCanvas.isConnected ? waveState.fsCanvas : null;
            if (fs) {
                // Полный экран: тот же рисунок 300×300, увеличенный и по центру, в чётком режиме (hd)
                const W = fs.clientWidth || window.innerWidth;
                const H = fs.clientHeight || window.innerHeight;
                if (fs.width !== Math.round(W * dpr) || fs.height !== Math.round(H * dpr)) {
                    fs.width = Math.round(W * dpr);
                    fs.height = Math.round(H * dpr);
                }
                const fctx = fs.getContext("2d");
                fctx.setTransform(1, 0, 0, 1, 0, 0);
                fctx.clearRect(0, 0, fs.width, fs.height);
                const k = (Math.min(W, H * 0.74) / SIZE) * 0.95; // место сверху под название трека
                fctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * (W / 2 - (SIZE / 2) * k), dpr * (H * 0.57 - (SIZE / 2) * k));
                ctx = fctx;
                hd = k;
            } else {
                ctx = baseCtx;
                ctx.clearRect(0, 0, SIZE, SIZE);
            }
            const style = waveState.settings.visualizer;
            if (style === "rings") drawRings(mood, smoothPulse, beat, isPlaying, bar);
            else if (style === "blob") drawBlob(mood, smoothPulse);
            else if (style === "particles") drawParticles(mood, smoothPulse, beat, isPlaying);
            else drawOrb(mood, smoothPulse, isPlaying);
            ctx = baseCtx;
            hd = 1;

            orbAnimId = requestAnimationFrame(frame);
        }

        let stillMood = ""; // пресет, чьими цветами нарисована неподвижная сфера
        redrawOrb = () => {
            if (orbAnimId || (visualizerOff() && stillMood === waveState.settings.mood)) return;
            orbAnimId = requestAnimationFrame(frame);
        };
        orbAnimId = requestAnimationFrame(frame);
    }

    // stop = true («⏹ Выключить волну»): выключаем волну; если сейчас играет её трек — ставим на паузу,
    //   чужую музыку не трогаем. Раньше при чужой музыке волна оставалась включённой, и кнопка
    //   работала ровно как «Свернуть».
    // stop = false («— Свернуть» / Esc): просто прячем пульт, волна играет дальше.
    function closeOverlay(stop = false) {
        if (stop) stopWave();
        waveState.fsCanvas = null;
        try { if (document.fullscreenElement) document.exitFullscreen(); } catch (_) {}
        document.getElementById(OVERLAY_ID)?.remove();
        window.__sfWindowControls?.release("mywave");
        if (orbAnimId) {
            cancelAnimationFrame(orbAnimId);
            orbAnimId = null;
        }
        redrawOrb = null;
        if (escListener) {
            document.removeEventListener("keydown", escListener);
            escListener = null;
        }
        clearInterval(transportTimer);
        transportTimer = 0;
        overlayRefreshFn = null;
    }

    function openOverlay() {
        closeOverlay(false);
        injectStyles();

        const root = el("div");
        root.id = OVERLAY_ID;
        root.appendChild(el("div", "sf-mw-drag")); // первым: всё, что no-drag и идёт позже, вырезается из полосы

        const bg = el("div", "sf-mw-bg");
        const bgCover = el("img", "sf-mw-bg-cover");
        bgCover.alt = "";
        bgCover.addEventListener("error", () => bgCover.removeAttribute("src"));
        bg.append(bgCover, el("div", "sf-mw-bg-tint"));
        root.appendChild(bg);

        const shell = el("div", "sf-mw-shell");
        root.appendChild(shell);

        // ---- Шапка ----
        const top = el("div", "sf-mw-top");
        const brand = el("div", "sf-mw-brand");
        const logo = el("div", "sf-mw-logo");
        logo.innerHTML = ICON_WAVE_SVG;
        const liveBadge = el("span", "sf-mw-live", "В эфире");
        brand.append(logo, el("span", null, "Моя волна"), liveBadge);

        const topActions = el("div", "sf-mw-top-actions");
        const minimizeBtn = el("button", "sf-mw-top-btn", "— Свернуть");
        minimizeBtn.type = "button";
        minimizeBtn.title = "Спрятать пульт — музыка играет дальше, волна подкачивает треки (Esc)";
        minimizeBtn.addEventListener("click", () => closeOverlay(false));
        const closeBtn = el("button", "sf-mw-top-btn close", "⏹ Выключить волну");
        closeBtn.type = "button";
        closeBtn.title = "Остановить волну: трек волны встанет на паузу, подкачка прекратится";
        closeBtn.addEventListener("click", () => closeOverlay(true));
        topActions.append(minimizeBtn, closeBtn);
        top.append(brand, topActions);
        shell.appendChild(top);

        // ---- Герой: сфера + сейчас играет ----
        const hero = el("div", "sf-mw-hero");

        const orbCol = el("div", "sf-mw-orb-col");
        const orbWrap = el("div", "sf-mw-orb-wrap");
        const canvas = document.createElement("canvas");
        canvas.className = "sf-mw-orb-canvas";
        const orbBtn = el("button", "sf-mw-orb-btn");
        orbBtn.type = "button";
        const orbLabel = el("span", null, "▶ Моя волна");
        const orbSub = el("span", "sf-mw-orb-sub", "");
        orbBtn.append(orbLabel, orbSub);
        orbWrap.append(canvas);
        orbWrap.title = "Нажми на сферу, чтобы запустить / обновить волну";
        orbWrap.addEventListener("click", () => startOrRefreshWave());
        orbBtn.addEventListener("click", () => startOrRefreshWave());
        // Режим «Супер-волна»
        const superBtn = el("button", "sf-mw-super");
        superBtn.type = "button";
        superBtn.setAttribute("role", "switch");
        superBtn.title = "Подбор, который учится на твоих реакциях: лайках, дослушанных и пропущенных треках";
        const superState = el("small", null, "");
        superBtn.append(el("i", "sf-mw-super-dot"), el("span", null, "Супер-волна"), superState);
        superBtn.addEventListener("click", () => setWaveEngine(waveState.settings.engine === "super" ? "classic" : "super"));
        if (!window.SFWaveBrain) superBtn.style.display = "none";
        const statusEl = el("div", "sf-mw-status", waveState.statusText);
        const summaryEl = el("div", "sf-mw-summary");
        const expLine = el("div", "sf-mw-exp-line");

        // Переключатель визуалайзера (не трогает саму волну — без «Применить»)
        const vizBar = el("div", "sf-mw-viz");
        const vizBtns = VISUALIZERS.map((v) => {
            const b = el("button", "sf-mw-viz-btn", v.label);
            b.type = "button";
            b.dataset.val = v.id;
            b.title = v.id === "off" ? "Без анимации: неподвижная сфера" : "Анимация в такт музыке";
            b.addEventListener("click", (e) => {
                e.stopPropagation();
                waveState.settings.visualizer = v.id;
                saveSettings(waveState.settings);
                showVisualizer();
            });
            vizBar.appendChild(b);
            return b;
        });
        const fsBtn = el("button", "sf-mw-viz-btn fs");
        fsBtn.type = "button";
        fsBtn.title = "Визуалайзер на весь экран (Esc — выйти)";
        fsBtn.innerHTML = `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4"/></svg>`;
        fsBtn.addEventListener("click", (e) => { e.stopPropagation(); openFullscreenViz(); });
        vizBar.appendChild(fsBtn);
        function showVisualizer() {
            const off = visualizerOff();
            vizBtns.forEach((x) => x.classList.toggle("active", x.dataset.val === (off ? "off" : waveState.settings.visualizer)));
            fsBtn.style.display = off ? "none" : ""; // разворачивать на весь экран нечего
            root.classList.toggle("still", off);
            redrawOrb?.();
        }

        // ---- Полноэкранный визуалайзер ----
        let fsLayer = null;
        let fsTitle = null;
        let fsArtist = null;
        let fsIdleTimer = 0;
        function fsShowCursor() {
            if (!fsLayer) return;
            fsLayer.classList.remove("idle");
            clearTimeout(fsIdleTimer);
            fsIdleTimer = setTimeout(() => fsLayer && fsLayer.classList.add("idle"), 2500);
        }
        function openFullscreenViz() {
            if (fsLayer) return;
            fsLayer = el("div", "sf-mw-fs");
            const fsCanvas = document.createElement("canvas");
            fsCanvas.className = "sf-mw-fs-canvas";
            const head = el("div", "sf-mw-fs-head");
            fsTitle = el("div", "sf-mw-fs-title", "");
            fsArtist = el("div", "sf-mw-fs-artist", "");
            head.append(fsTitle, fsArtist);
            const hint = el("div", "sf-mw-fs-hint", "Esc или клик — выйти · двойной клик — во весь монитор");
            fsLayer.append(fsCanvas, head, hint);
            fsLayer.addEventListener("click", () => {
                clearTimeout(fsClickTimer);
                fsClickTimer = setTimeout(closeFullscreenViz, 260);
            });
            fsLayer.addEventListener("dblclick", (e) => {
                e.stopPropagation();
                clearTimeout(fsClickTimer);
                try {
                    if (document.fullscreenElement) document.exitFullscreen();
                    else fsLayer.requestFullscreen?.();
                } catch (_) {}
            });
            fsLayer.addEventListener("mousemove", fsShowCursor);
            root.appendChild(fsLayer);
            waveState.fsCanvas = fsCanvas;
            fsShowCursor();
            refreshUi();
        }
        function closeFullscreenViz() {
            clearTimeout(fsClickTimer);
            if (!fsLayer) return;
            try { if (document.fullscreenElement) document.exitFullscreen(); } catch (_) {}
            clearTimeout(fsIdleTimer);
            fsLayer.remove();
            fsLayer = null;
            waveState.fsCanvas = null;
        }
        // одиночный клик закрывает, двойной — во весь монитор (ждём, не двойной ли это клик)
        let fsClickTimer = 0;

        orbCol.append(orbWrap, orbBtn, superBtn, vizBar, statusEl, expLine, summaryEl);

        const nowBox = el("div", "sf-mw-now");
        const nowHead = el("div", "sf-mw-now-head");
        const nowImg = el("img", "sf-mw-cover");
        nowImg.alt = "";
        nowImg.addEventListener("error", () => nowImg.removeAttribute("src"));
        const nowMeta = el("div", "sf-mw-now-meta");
        const nowTag = el("div", "sf-mw-now-tag", "Сейчас играет");
        const nowTitle = el("div", "sf-mw-now-title", "Ничего не играет");
        const nowArtist = el("div", "sf-mw-now-artist", "Нажми на сферу, чтобы запустить волну");
        nowMeta.append(nowTag, nowTitle, nowArtist);
        nowHead.append(nowImg, nowMeta);

        const controls = el("div", "sf-mw-controls");
        const prevBtn = el("button", "sf-mw-ctl-btn");
        prevBtn.type = "button";
        prevBtn.title = "Предыдущий трек";
        prevBtn.innerHTML = SVG_PREV;
        prevBtn.addEventListener("click", () => {
            if (waveState.active && waveState.needsReattach) reattachWave(-1, 0);
            else Spicetify.Player.back();
        });

        const playPauseBtn = el("button", "sf-mw-ctl-btn play");
        playPauseBtn.type = "button";
        playPauseBtn.title = "Пауза / Воспроизведение";
        playPauseBtn.innerHTML = SVG_PLAY;
        playPauseBtn.addEventListener("click", () => {
            if (!isWaveTrackPlaying()) {
                // Играет не волна — кнопка включает волну, а не чужой плейлист
                if (waveState.active && waveState.needsReattach) reattachWave(0, 0);
                else startOrRefreshWave();
                return;
            }
            Spicetify.Player.togglePlay();
            setTimeout(() => overlayRefreshFn && overlayRefreshFn(), 120);
        });

        const nextBtn = el("button", "sf-mw-ctl-btn");
        nextBtn.type = "button";
        nextBtn.title = "Следующий трек";
        nextBtn.innerHTML = SVG_NEXT;
        nextBtn.addEventListener("click", () => {
            if (waveState.active && waveState.needsReattach) reattachWave(1, 0);
            else Spicetify.Player.next();
        });
        controls.append(prevBtn, playPauseBtn, nextBtn);

        const actions = el("div", "sf-mw-actions");
        const targetPlaylistLabel = Spicetify.LocalStorage.get("sqa:targetPlaylistName") || "Любимые";
        const addPlBtn = el("button", "sf-mw-fb-btn add");
        const addPlIcon = el("span", "sf-mw-add-icon");
        addPlIcon.innerHTML = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5l3.2 3.2L13 4.8"/></svg>`;
        const addPlText = el("span", "sf-mw-add-text", `В «${targetPlaylistLabel}»`);
        addPlBtn.append(addPlIcon, addPlText);
        addPlBtn.type = "button";
        addPlBtn.title = "Добавить текущий трек в целевой плейлист";
        addPlBtn.addEventListener("click", () => addCurrentTrackToTargetPlaylist());
        const likeBtn = el("button", "sf-mw-fb-btn like", "Больше такого");
        likeBtn.type = "button";
        likeBtn.addEventListener("click", () => recordWaveFeedback(true));
        const dislikeBtn = el("button", "sf-mw-fb-btn dislike", "Не то");
        dislikeBtn.type = "button";
        dislikeBtn.addEventListener("click", () => recordWaveFeedback(false));
        actions.append(addPlBtn, likeBtn, dislikeBtn);

        // ---- Перемотка и громкость ----
        const fmtTime = (ms) => {
            const t = Math.max(0, Math.floor((ms || 0) / 1000));
            return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
        };
        const setFill = (input) => {
            const max = Number(input.max) || 1;
            input.style.setProperty("--pct", `${Math.max(0, Math.min(100, (Number(input.value) / max) * 100))}%`);
        };

        const seekRow = el("div", "sf-mw-seek");
        const seekCur = el("span", "sf-mw-time", "0:00");
        const seekBar = el("input", "sf-mw-range");
        seekBar.type = "range";
        seekBar.min = "0";
        seekBar.max = "1000";
        seekBar.step = "1";
        seekBar.value = "0";
        seekBar.title = "Перемотка";
        const seekTot = el("span", "sf-mw-time", "0:00");
        seekRow.append(seekCur, seekBar, seekTot);
        // Перематываем сразу по нажатию, а не когда кнопку отпустили. Пока ползунок тащат — как только он
        // замер, иначе звук рвался бы на каждом шаге. При отпускании то же место повторно не шлём.
        const SEEK_REST_MS = 120;
        const SEEK_CATCH_UP_MS = 4000;
        const SEEK_NEAR_MS = 1500;
        let seekHeld = false;     // кнопка мыши нажата на ползунке
        let seekDragging = false; // и ползунок уже сдвинули
        let seekFresh = true;    // первое движение после нажатия
        let seekRestTimer = 0;
        let seekTarget = null;   // { ms, at, uri } — куда перемотали, пока плеер это не подтвердил
        let seekSentValue = "";
        const playingUri = () => Spicetify.Player.data?.item?.uri || "";
        const sendSeek = () => {
            clearTimeout(seekRestTimer);
            const dur = Number(Spicetify.Player.getDuration?.()) || 0;
            if (dur <= 0 || seekSentValue === seekBar.value) return;
            const ms = Math.round((Number(seekBar.value) / 1000) * dur);
            seekSentValue = seekBar.value;
            seekTarget = { ms, at: Date.now(), uri: playingUri() };
            try { Spicetify.Player.seek(ms); } catch (_) { seekTarget = null; }
        };
        const endSeek = () => {
            if (seekDragging) sendSeek();
            clearTimeout(seekRestTimer);
            seekDragging = false;
            seekFresh = true;
            seekSentValue = "";
        };
        // Spotify сообщает новое место с опозданием: до этого ползунок идёт от точки перемотки, а не прыгает назад
        const shownPosition = (dur) => {
            const pos = Number(Spicetify.Player.getProgress?.()) || 0;
            if (!seekTarget) return pos;
            const passed = Date.now() - seekTarget.at;
            const expected = seekTarget.ms + (Spicetify.Player.isPlaying?.() ? passed : 0);
            if (seekTarget.uri !== playingUri() || passed > SEEK_CATCH_UP_MS || Math.abs(pos - expected) < SEEK_NEAR_MS) {
                seekTarget = null;
                return pos;
            }
            return Math.min(expected, dur);
        };
        seekBar.addEventListener("pointerdown", () => {
            seekHeld = true;
            seekDragging = false; // пока ползунок не сдвинули, отпускание ничего не перематывает
            seekFresh = true;
            seekSentValue = "";
            // «change» не придёт, если отпустили на прежнем месте или нажатие прервалось
            const done = () => {
                window.removeEventListener("pointerup", done);
                window.removeEventListener("pointercancel", done);
                setTimeout(() => { seekHeld = false; endSeek(); }, 0);
            };
            window.addEventListener("pointerup", done);
            window.addEventListener("pointercancel", done);
        });
        seekBar.addEventListener("input", () => {
            seekDragging = true;
            const dur = Number(Spicetify.Player.getDuration?.()) || 0;
            seekCur.textContent = fmtTime((Number(seekBar.value) / 1000) * dur);
            setFill(seekBar);
            clearTimeout(seekRestTimer);
            if (seekFresh) sendSeek();
            else seekRestTimer = setTimeout(sendSeek, SEEK_REST_MS);
            seekFresh = false;
        });
        seekBar.addEventListener("change", endSeek);
        seekBar.addEventListener("keydown", (e) => e.stopPropagation());

        const volRow = el("div", "sf-mw-vol");
        const muteBtn = el("button", "sf-mw-mute");
        muteBtn.type = "button";
        muteBtn.title = "Выключить / включить звук";
        const volBar = el("input", "sf-mw-range vol");
        volBar.type = "range";
        volBar.min = "0";
        volBar.max = "100";
        volBar.step = "1";
        volBar.title = "Громкость";
        const volVal = el("span", "sf-mw-time vol", "");
        volRow.append(muteBtn, volBar, volVal);
        let volDragging = false;
        let lastNonZeroVol = 0.5;
        const SVG_VOL_ON = `<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M9.7 1.3a.7.7 0 0 0-.74.08L4.6 4.8H1.7a.7.7 0 0 0-.7.7v5a.7.7 0 0 0 .7.7h2.9l4.36 3.42A.7.7 0 0 0 10 14V2a.7.7 0 0 0-.3-.7z"/><path d="M12 4.5a5 5 0 0 1 0 7M11.2 6.3a2.5 2.5 0 0 1 0 3.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`;
        const SVG_VOL_OFF = `<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M9.7 1.3a.7.7 0 0 0-.74.08L4.6 4.8H1.7a.7.7 0 0 0-.7.7v5a.7.7 0 0 0 .7.7h2.9l4.36 3.42A.7.7 0 0 0 10 14V2a.7.7 0 0 0-.3-.7z"/><path d="M11.5 6l3.5 4M15 6l-3.5 4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`;
        const applyVolume = (v) => {
            v = Math.max(0, Math.min(1, v));
            try { Spicetify.Player.setVolume(v); } catch (_) {}
            if (v > 0) lastNonZeroVol = v;
            volBar.value = String(Math.round(v * 100));
            volVal.textContent = `${Math.round(v * 100)}%`;
            setFill(volBar);
        };
        volBar.addEventListener("pointerdown", () => {
            volDragging = true;
            window.addEventListener("pointerup", () => { volDragging = false; }, { once: true });
        });
        volBar.addEventListener("input", () => { volDragging = true; applyVolume(Number(volBar.value) / 100); });
        volBar.addEventListener("change", () => { volDragging = false; });
        volBar.addEventListener("keydown", (e) => e.stopPropagation());
        volRow.addEventListener("wheel", (e) => {
            e.preventDefault();
            const cur = Number(Spicetify.Player.getVolume?.()) || 0;
            applyVolume(cur + (e.deltaY < 0 ? 0.05 : -0.05));
        }, { passive: false });
        muteBtn.addEventListener("click", () => {
            const cur = Number(Spicetify.Player.getVolume?.()) || 0;
            if (typeof Spicetify.Player.toggleMute === "function") {
                Spicetify.Player.toggleMute();
            } else {
                applyVolume(cur > 0 ? 0 : lastNonZeroVol);
            }
            setTimeout(updateTransport, 80);
        });

        const transport = el("div", "sf-mw-transport");
        transport.append(seekRow);

        function updateTransport() {
            if (!document.getElementById(OVERLAY_ID) || transport.style.display === "none") return;
            const dur = Number(Spicetify.Player.getDuration?.()) || 0;
            if (!seekDragging && !seekHeld) {
                const pos = shownPosition(dur);
                seekBar.value = String(dur > 0 ? Math.round((pos / dur) * 1000) : 0);
                seekCur.textContent = fmtTime(pos);
                setFill(seekBar);
            }
            seekTot.textContent = fmtTime(dur);
            const muted = typeof Spicetify.Player.getMute === "function" ? Boolean(Spicetify.Player.getMute()) : false;
            const vol = Number(Spicetify.Player.getVolume?.());
            const shown = muted ? 0 : Number.isFinite(vol) ? vol : 0;
            if (!volDragging) {
                volBar.value = String(Math.round(shown * 100));
                volVal.textContent = `${Math.round(shown * 100)}%`;
                setFill(volBar);
            }
            if (shown > 0) lastNonZeroVol = shown;
            const icon = shown > 0 ? "on" : "off";
            if (muteBtn.dataset.icon !== icon) {
                muteBtn.dataset.icon = icon;
                muteBtn.innerHTML = icon === "on" ? SVG_VOL_ON : SVG_VOL_OFF;
            }
        }
        clearInterval(transportTimer);
        transportTimer = setInterval(updateTransport, 250);

        nowBox.append(nowHead, transport, controls, volRow, actions);
        hero.append(orbCol, nowBox);
        shell.appendChild(hero);

        // ---- Настройки ----
        const allRefreshers = [];
        allRefreshers.push(() => {
            const held = skipGuardLeft() > 0;
            for (const b of [nextBtn, dislikeBtn]) b.classList.toggle("sf-mw-held", held);
        });

        function onSettingChanged() {
            saveSettings(waveState.settings);
            if (waveState.active) waveState.dirty = true;
            if (overlayRefreshFn) overlayRefreshFn();
        }

        function buildOptionCard(title, items, settingKey) {
            const card = el("div", "sf-mw-card");
            card.appendChild(el("div", "sf-mw-card-title", title));
            const pills = el("div", "sf-mw-pills");
            const btns = [];
            for (const item of items) {
                const b = el("button", "sf-mw-pill", item.label);
                b.type = "button";
                b.dataset.val = item.id;
                b.addEventListener("click", () => {
                    if (waveState.settings[settingKey] === item.id) return;
                    waveState.settings[settingKey] = item.id;
                    onSettingChanged();
                });
                if (item.expOnly) b.classList.add("exp-only");
                btns.push(b);
                pills.appendChild(b);
            }
            allRefreshers.push(() => btns.forEach((x, i) => {
                x.classList.toggle("active", x.dataset.val === waveState.settings[settingKey]);
                if (items[i].id === "taste") x.textContent = sourceLabel({ ...waveState.settings, source: "taste" });
                if (items[i].expOnly) x.style.display = waveState.settings.experimental ? "" : "none";
                if (settingKey === "tempo") {
                    const expLabel = EXP_TEMPO_LABELS[items[i].id];
                    x.textContent = waveState.settings.experimental && expLabel ? `${items[i].label.replace(/\s*\(.*\)$/, "")} (${expLabel.replace(" BPM", "")})` : items[i].label;
                }
            }));
            card.appendChild(pills);
            return card;
        }

        // Настроение — крупные плитки с цветами
        const moodSection = el("div", "sf-mw-section");
        const moodTitle = el("div", "sf-mw-section-title", "Настроение и занятие");
        const moodHint = el("small", null, "цвета сферы меняются под вайб");
        moodTitle.appendChild(moodHint);
        const moodGrid = el("div", "sf-mw-moods");
        const moodBtns = [];
        for (const m of MOODS) {
            const tile = el("button", "sf-mw-mood");
            tile.type = "button";
            tile.dataset.val = m.id;
            tile.style.setProperty("--m1", m.colors[0]);
            tile.style.setProperty("--m2", m.colors[1]);
            tile.style.setProperty("--m3", m.colors[2]);
            const presetLine = el("i", "sf-mw-mood-preset", presetSummary(m.id));
            tile.append(el("b", null, m.label), el("span", null, m.desc), presetLine);
            tile.addEventListener("click", () => {
                const st = waveState.settings;
                if (st.experimental) {
                    // Плитка — пресет: ставит темп, звучание, вайб и вокал
                    if (st.mood === m.id && presetMatches(st)) return;
                    st.mood = m.id;
                    Object.assign(st, MOOD_PRESETS[m.id]);
                    onSettingChanged();
                    return;
                }
                if (st.mood === m.id) return;
                st.mood = m.id;
                onSettingChanged();
            });
            moodBtns.push(tile);
            moodGrid.appendChild(tile);
        }
        allRefreshers.push(() => {
            const st = waveState.settings;
            moodBtns.forEach((x) => {
                const on = x.dataset.val === st.mood;
                x.classList.toggle("active", on);
                x.classList.toggle("edited", Boolean(on && st.experimental && !presetMatches(st)));
            });
            moodGrid.classList.toggle("presets", Boolean(st.experimental));
            moodTitle.firstChild.textContent = st.experimental ? "Пресеты волны" : "Настроение и занятие";
            moodHint.textContent = st.experimental ? "плитка выставляет темп, звучание, вайб и вокал — дальше можно подправить ниже" : "цвета сферы меняются под вайб";
        });
        moodSection.append(moodTitle, moodGrid);
        shell.appendChild(moodSection);

        // ---- Мои пресеты ----
        const myPresetsSection = el("div", "sf-mw-section sf-mw-mypresets");
        const myTitle = el("div", "sf-mw-section-title", "Мои пресеты");
        myTitle.appendChild(el("small", null, "все настройки волны под одним именем — клик запускает волну"));
        const myRow = el("div", "sf-mw-mp-row");
        const mySaveBtn = el("button", "sf-mw-mp-add", "+ Сохранить текущие");
        mySaveBtn.type = "button";
        const mySaveForm = el("div", "sf-mw-mp-form");
        const myName = el("input", "sf-mw-mp-name");
        myName.placeholder = "Название, например: Кач, Работа, Ночь";
        myName.maxLength = 32;
        const myOk = el("button", "sf-mw-pill", "Сохранить");
        myOk.type = "button";
        const myCancel = el("button", "sf-mw-pill", "Отмена");
        myCancel.type = "button";
        mySaveForm.append(myName, myOk, myCancel);
        myPresetsSection.append(myTitle, myRow, mySaveForm);
        shell.appendChild(myPresetsSection);

        let presetFormOpen = false;
        const setPresetForm = (open) => {
            presetFormOpen = open;
            mySaveForm.style.display = open ? "" : "none";
            mySaveBtn.style.display = open ? "none" : "";
            if (open) { myName.value = ""; setTimeout(() => myName.focus(), 0); }
        };
        setPresetForm(false);
        mySaveBtn.addEventListener("click", () => setPresetForm(true));
        myCancel.addEventListener("click", () => setPresetForm(false));
        const commitPreset = () => {
            const name = myName.value.trim();
            if (!name) { myName.focus(); return; }
            const list = loadUserPresets();
            const snap = snapshotSettings(waveState.settings);
            const same = list.findIndex((x) => x.name.toLowerCase() === name.toLowerCase());
            if (same >= 0) list[same] = { name, settings: snap };
            else list.push({ name, settings: snap });
            saveUserPresets(list);
            setPresetForm(false);
            Spicetify.showNotification?.(`Пресет «${name}» сохранён`);
            refreshUi();
        };
        myOk.addEventListener("click", commitPreset);
        myName.addEventListener("keydown", (e) => {
            e.stopPropagation();
            if (e.key === "Enter") commitPreset();
            if (e.key === "Escape") setPresetForm(false);
        });

        function renderMyPresets() {
            const list = loadUserPresets();
            const chips = list.map((pr) => {
                const chip = el("div", "sf-mw-mp-chip");
                if (presetEquals(pr.settings, waveState.settings)) chip.classList.add("active");
                const go = el("button", "sf-mw-mp-go", pr.name);
                go.type = "button";
                go.title = "Применить и запустить волну";
                go.addEventListener("click", () => {
                    Object.assign(waveState.settings, snapshotSettings({ ...waveState.settings, ...pr.settings }));
                    saveSettings(waveState.settings);
                    waveState.expStats = null;
                    startOrRefreshWave();
                    refreshUi();
                });
                const del = el("button", "sf-mw-mp-del", "×");
                del.type = "button";
                del.title = "Удалить пресет";
                del.addEventListener("click", (e) => {
                    e.stopPropagation();
                    saveUserPresets(loadUserPresets().filter((x) => x.name !== pr.name));
                    refreshUi();
                });
                chip.append(go, del);
                return chip;
            });
            if (!chips.length) chips.push(el("span", "sf-mw-ref-hint", "Пока пусто — настрой волну и сохрани"));
            myRow.replaceChildren(...chips, mySaveBtn);
        }
        allRefreshers.push(renderMyPresets);

        const mainSection = el("div", "sf-mw-section");
        mainSection.appendChild(el("div", "sf-mw-section-title", "Характер волны"));
        const grid = el("div", "sf-mw-grid");
        grid.append(
            buildOptionCard("Знакомость", FAMILIARITY, "familiarity"),
            buildOptionCard("Темп (BPM)", TEMPOS, "tempo"),
            buildOptionCard("Длительность", DURATIONS, "duration"),
            buildOptionCard("Звучание", SOUNDS, "sound"),
            buildOptionCard("Вайб трека", VIBES, "vibe"),
            buildOptionCard("Вокал", VOCALS, "vocal"),
            buildOptionCard("База твоего вкуса", SOURCES, "source")
        );
        // «Похоже на…»
        const refCard = el("div", "sf-mw-card sf-mw-ref");
        refCard.appendChild(el("div", "sf-mw-card-title", "Похоже на…"));
        const refRow = el("div", "sf-mw-ref-row");
        const refInput = el("input", "sf-mw-ref-input");
        refInput.placeholder = "Трек или артист, например: Ultrakill, Waterflame…";
        const refChip = el("div", "sf-mw-ref-chip");
        const refResults = el("div", "sf-mw-ref-results");
        refRow.append(refInput, refChip);
        refCard.append(refRow, refResults);
        let refSeq = 0;
        let refTimer = 0;
        refInput.addEventListener("input", () => {
            clearTimeout(refTimer);
            const q = refInput.value.trim();
            if (q.length < 2) { refResults.replaceChildren(); return; }
            refTimer = setTimeout(async () => {
                const seq = ++refSeq;
                refResults.replaceChildren(el("span", "sf-mw-ref-hint", "Ищу…"));
                let items = [];
                try { items = await searchWaveReference(q); } catch (_) {}
                if (seq !== refSeq) return;
                refResults.replaceChildren(
                    ...(items.length ? items.map((it) => {
                        const b = el("button", "sf-mw-pill", `${it.kind}: ${it.label}`);
                        b.type = "button";
                        b.addEventListener("click", () => {
                            waveState.settings.expRef = { uri: it.uri, label: it.label };
                            refInput.value = "";
                            refResults.replaceChildren();
                            onSettingChanged();
                        });
                        return b;
                    }) : [el("span", "sf-mw-ref-hint", "Ничего не нашлось")])
                );
            }, 350);
        });
        refInput.addEventListener("keydown", (e) => e.stopPropagation()); // не ловить Esc/горячие клавиши Spotify при вводе
        allRefreshers.push(() => {
            const r = waveState.settings.expRef;
            refCard.style.display = waveState.settings.experimental ? "" : "none";
            refChip.replaceChildren();
            if (r) {
                const chip = el("span", "sf-mw-ref-cur", r.here ? `Волна отсюда: ${r.label}` : r.label);
                const x = el("button", "sf-mw-ref-x", "×");
                x.type = "button";
                x.title = r.here ? "Убрать — вернутся прежние настройки волны" : "Убрать — волна снова от твоего вкуса";
                x.addEventListener("click", () => {
                    if (waveState.settings.expRef?.here) endHereWave();
                    else waveState.settings.expRef = null;
                    onSettingChanged();
                });
                refChip.append(chip, x);
            }
        });
        mainSection.appendChild(refCard);
        mainSection.appendChild(grid);
        shell.appendChild(mainSection);

        const advanced = document.createElement("details");
        advanced.className = "sf-mw-advanced";
        advanced.appendChild(el("summary", null, "Тонкая настройка"));
        const advGrid = el("div", "sf-mw-grid");
        if (window.SFWaveBrain) {
            const card = el("div", "sf-mw-card");
            const pills = el("div", "sf-mw-pills");
            const blind = el("button", "sf-mw-pill", "Сравнить вслепую");
            blind.type = "button";
            blind.title = "Каждую подборку делает случайный алгоритм — обычный или «Супер-волна», а волна считает, чьи треки ты чаще дослушиваешь";
            blind.addEventListener("click", () => setWaveEngine(waveState.settings.engine === "compare" ? "super" : "compare"));
            allRefreshers.push(() => blind.classList.toggle("active", waveState.settings.engine === "compare"));
            pills.append(blind);
            card.append(el("div", "sf-mw-card-title", "Супер-волна или обычная?"), pills);
            advGrid.append(card);
        }
        advGrid.append(
            buildOptionCard("Разнообразие артистов", ARTIST_VARIETY, "artistVariety"),
            buildOptionCard("Порядок треков", ORDERS, "order"),
            buildOptionCard("Версии треков", VERSIONS, "versions"),
            buildOptionCard("Explicit-контент", EXPLICIT, "explicit"),
            buildOptionCard("Размер волны за раз", BATCH_SIZES, "batchSize")
        );
        // Память вкуса
        const tasteCard = el("div", "sf-mw-card sf-mw-taste");
        tasteCard.appendChild(el("div", "sf-mw-card-title", "Память вкуса"));
        const tasteText = el("div", "sf-mw-taste-text", "");
        const tastePills = el("div", "sf-mw-pills");
        const tasteOn = el("button", "sf-mw-pill", "Помнить");
        const tasteOff = el("button", "sf-mw-pill", "Только эта сессия");
        const tasteReset = el("button", "sf-mw-pill danger", "Забыть всё");
        [tasteOn, tasteOff, tasteReset].forEach((b) => { b.type = "button"; });
        tastePills.append(tasteOn, tasteOff, tasteReset);
        tasteCard.append(tasteText, tastePills);
        tasteOn.addEventListener("click", () => {
            setTasteMemory(true);
            refreshUi();
        });
        tasteOff.addEventListener("click", () => {
            setTasteMemory(false);
            refreshUi();
        });
        let resetArmed = 0;
        tasteReset.addEventListener("click", () => {
            if (Date.now() - resetArmed > 3000) {
                resetArmed = Date.now();
                tasteReset.textContent = "Точно? Нажми ещё раз";
                setTimeout(() => { tasteReset.textContent = "Забыть всё"; }, 3000);
                return;
            }
            resetArmed = 0;
            forgetTaste();
            tasteReset.textContent = "Забыть всё";
            Spicetify.showNotification?.("Волна забыла твой вкус");
            refreshUi();
        });
        allRefreshers.push(() => {
            const on = waveState.settings.tasteMemory !== "off";
            tasteOn.classList.toggle("active", on);
            tasteOff.classList.toggle("active", !on);
            const t = tasteSummary();
            const parts = [];
            if (t.up || t.down) parts.push(`артистов: ${t.up} нравится, ${t.down} нет`);
            if (t.near) parts.push(`похожих на них: ${t.near}`);
            if (t.liked || t.disliked) parts.push(`треков: ${t.liked} «больше такого», ${t.disliked} «не то»`);
            if (t.tuned) parts.push(`подстроено пресетов: ${t.tuned}`);
            if (on && t.history) parts.push(`в «Моей статистике» треков: ${t.history}`);
            tasteText.textContent = (parts.length ? parts.join(" · ") : "Пока ничего — жми «Больше такого» и «Не то», волна запомнит")
                + (on ? "" : " (после перезапуска забудется)");
        });
        advGrid.appendChild(tasteCard);

        advanced.appendChild(advGrid);
        shell.appendChild(advanced);

        shell.appendChild(el("div", "sf-mw-footer", "Esc или «Свернуть» — спрятать пульт, музыка играет дальше • «Выключить волну» — остановить её"));

        // ---- Плавающая панель применения ----
        const applyBar = el("div", "sf-mw-applybar");
        applyBar.appendChild(el("span", null, "Настройки изменены"));
        const applyBtn = el("button", null, "Применить");
        applyBtn.type = "button";
        applyBtn.addEventListener("click", () => startOrRefreshWave());
        applyBar.appendChild(applyBtn);
        root.appendChild(applyBar);

        function labelOf(list, id) {
            return (list.find((x) => x.id === id) || list[0]).label;
        }

        function refreshUi() {
            const s = waveState.settings;
            const mood = MOODS.find((m) => m.id === s.mood) || MOODS[0];
            root.style.setProperty("--mw-c1", mood.colors[0]);
            root.style.setProperty("--mw-c2", mood.colors[1]);
            root.style.setProperty("--mw-c3", mood.colors[2]);

            allRefreshers.forEach((fn) => fn());
            showVisualizer();

            const waveOn = isWaveTrackPlaying();
            liveBadge.classList.toggle("on", waveOn && Boolean(Spicetify.Player.isPlaying?.()));

            orbBtn.classList.toggle("dirty", Boolean(waveState.dirty && !waveState.loading));
            orbLabel.textContent = waveState.loading
                ? "Настраиваю…"
                : waveState.dirty
                ? "Применить"
                : waveState.active
                ? "Обновить волну"
                : "▶ Моя волна";
            superBtn.classList.toggle("on", s.engine === "super");
            superBtn.setAttribute("aria-checked", String(s.engine === "super"));
            superState.textContent = s.engine === "super" ? "вкл" : s.engine === "compare" ? "сравнение" : "выкл";
            orbSub.textContent = waveState.loading ? "подбираю треки" : mood.label;
            statusEl.textContent = waveState.dirty
                ? "Настройки изменены — нажми на сферу, чтобы обновить волну"
                : waveState.active
                ? waveState.statusText
                : mood.desc;

            summaryEl.replaceChildren(
                ...[
                    labelOf(FAMILIARITY, s.familiarity),
                    s.experimental && EXP_TEMPO_LABELS[s.tempo] ? `Темп ${EXP_TEMPO_LABELS[s.tempo]}` : labelOf(TEMPOS, s.tempo),
                    labelOf(VOCALS, s.vocal),
                    sourceLabel(s.source === "none" && !s.experimental ? { ...s, source: "taste" } : s),
                    s.duration !== "any" ? labelOf(DURATIONS, s.duration) : "",
                    s.sound !== "any" ? labelOf(SOUNDS, s.sound) : "",
                    s.vibe !== "any" ? labelOf(VIBES, s.vibe) : "",
                ].filter(Boolean).map((txt) => el("span", null, txt))
            );

            applyBar.classList.toggle("show", Boolean(waveState.dirty && !waveState.loading));
            transport.style.display = s.experimental ? "" : "none";
            volRow.style.display = s.experimental ? "" : "none";
            if (s.experimental) updateTransport();
            expLine.style.display = s.experimental ? "" : "none";
            if (s.experimental) {
                const why = waveOn && waveState.settings.engine === "super" ? waveState.expTrackInfo?.get(Spicetify.Player.data?.item?.uri || "")?.brain?.why : "";
                expLine.textContent = (why ? `Почему этот трек: ${why}. ` : "") + expStatsText();
            }

            const playing = waveOn && Boolean(Spicetify.Player.isPlaying?.());
            nowBox.classList.toggle("idle", !waveOn);
            playPauseBtn.title = waveOn ? "Пауза / Воспроизведение" : "Включить волну";
            const wantIcon = playing ? "pause" : "play";
            if (playPauseBtn.dataset.icon !== wantIcon) {
                playPauseBtn.dataset.icon = wantIcon;
                playPauseBtn.innerHTML = playing ? SVG_PAUSE : SVG_PLAY;
            }

            const item = waveOn ? Spicetify.Player.data?.item : null;
            if (!waveOn) {
                // Чужой трек (плейлист, альбом) в пульте волны не показываем
                if (nowImg.dataset.cov) {
                    nowImg.dataset.cov = "";
                    nowImg.removeAttribute("src");
                    bgCover.removeAttribute("src");
                }
                nowTag.textContent = "Моя волна";
                nowTitle.textContent = waveState.active ? "Волна на паузе" : "Волна не играет";
                nowArtist.textContent = Spicetify.Player.data?.item
                    ? "Сейчас играет другая музыка — нажми ▶, чтобы вернуться в волну"
                    : "Нажми ▶, чтобы запустить волну";
                if (fsTitle) {
                    fsTitle.textContent = nowTitle.textContent;
                    fsArtist.textContent = "";
                }
            }
            if (item) {
                const cov = extractCover(item);
                if (cov && nowImg.dataset.cov !== cov) {
                    nowImg.dataset.cov = cov;
                    nowImg.src = cov;
                    bgCover.src = cov;
                }
                nowTitle.textContent = item.name || "Без названия";
                nowArtist.textContent = Array.isArray(item.artists)
                    ? item.artists.map((a) => a?.name).filter(Boolean).join(", ")
                    : "";
                nowTag.textContent = waveOn ? "Играет из волны" : "Сейчас играет";
                if (fsTitle) {
                    fsTitle.textContent = nowTitle.textContent;
                    fsArtist.textContent = nowArtist.textContent;
                }
            }
            {
                const curUri = Spicetify.Player.data?.item?.uri || "";
                const added = waveState.addedUris.has(curUri);
                const already = !added && waveState.inTargetUris.has(curUri);
                const state = waveState.addBusy ? "busy" : added ? "added" : already ? "already" : "idle";
                if (addPlBtn.dataset.state !== state || addPlBtn.dataset.uri !== curUri) {
                    const justAdded = state === "added" && addPlBtn.dataset.state === "busy" && addPlBtn.dataset.uri === curUri;
                    addPlBtn.dataset.state = state;
                    addPlBtn.dataset.uri = curUri;
                    addPlBtn.classList.toggle("done", added || already);
                    addPlBtn.classList.toggle("pop", justAdded);
                    addPlText.textContent =
                        state === "busy" ? "Добавляю…"
                        : added ? "Добавлено"
                        : already ? "Уже в плейлисте"
                        : `В «${targetPlaylistLabel}»`;
                    addPlBtn.title = added || already ? `Трек уже в «${targetPlaylistLabel}»` : "Добавить текущий трек в целевой плейлист";
                }
                nowTag.classList.toggle("wave", waveOn);
            }
        }

        overlayRefreshFn = refreshUi;
        escListener = (e) => {
            if (e.key !== "Escape") return;
            if (fsLayer) { closeFullscreenViz(); return; }
            closeOverlay(false);
        };
        document.addEventListener("keydown", escListener);

        document.body.appendChild(root);
        window.__sfWindowControls?.acquire("mywave"); // прозрачные кнопки окна поверх пульта
        waveState.targetCheckedFor = ""; // перечитываем плейлист при каждом открытии пульта
        loadTargetPlaylistUris();
        refreshUi();
        startOrbAnimation(canvas);
    }

    return { open: openOverlay, close: closeOverlay, refresh: () => { if (overlayRefreshFn) overlayRefreshFn(); } };
};

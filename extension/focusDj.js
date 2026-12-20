// NAME: Focus DJ (Pomodoro Timer & Smooth Vibe Switcher)
// AUTHOR: Antigravity
// DESCRIPTION: Встроенный в Spotify Pomodoro-диджей для работы и учёбы: во время фокуса крутит музыку без вокала (эмбиент / электронику / lo-fi или выбранный плейлист), а на перерыве плавно уводит громкость и переключает на бодрый плейлист (с запоминанием позиции).

(function FocusDjExtension() {
    if (
        !window.Spicetify ||
        !Spicetify.Player ||
        !Spicetify.Platform ||
        !Spicetify.Platform.RootlistAPI ||
        !Spicetify.PopupModal ||
        !Spicetify.LocalStorage ||
        !Spicetify.GraphQL
    ) {
        setTimeout(FocusDjExtension, 300);
        return;
    }

    const SETTINGS_KEY = "sf:focusDjSettings_v1";
    const LIKED_SONGS_URI = "spotify:collection:tracks";
    const PAUSE_ON_BREAK = "special:pause";

    const AUTO_PRESETS = [
        {
            id: "auto:ambient",
            label: "🌌 Авто: Deep Ambient & Space (без вокала)",
            query: "deep ambient instrumental focus",
        },
        {
            id: "auto:lofi",
            label: "🎹 Авто: Lo-Fi Study Beats (без вокала)",
            query: "lofi beats instrumental study",
        },
        {
            id: "auto:jungle",
            label: "⚡ Авто: Atmospheric Jungle / Liquid DnB (Instrumental)",
            query: "atmospheric liquid dnb instrumental",
        },
        {
            id: "auto:piano",
            label: "🎻 Авто: Dark Piano & Neo-Classical",
            query: "dark piano neoclassical instrumental",
        },
        {
            id: "auto:upbeat",
            label: "🔥 Авто: Energetic Phonk & Boost (для перерыва)",
            query: "phonk drift energetic",
        },
    ];

    const ICON_TIMER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 16 16" fill="currentColor"><path d="M5.5 1a.75.75 0 0 0 0 1.5h1.75v1.06a6.25 6.25 0 1 0 1.5 0V2.5h1.75a.75.75 0 0 0 0-1.5h-5zM8 5a4.75 4.75 0 1 1 0 9.5A4.75 4.75 0 0 1 8 5zm.75 1.75a.75.75 0 0 0-1.5 0v2.8c0 .25.12.48.33.62l1.9 1.27a.75.75 0 1 0 .84-1.24L8.75 9.15V6.75z"/></svg>`;

    const FALLBACK_SEARCH_PLAYLISTS_HASH =
        "fc3a690182167dbad20ac7a03f842b97be4e9737710600874cb903f30112ad58";

    let resolvedAutoUris = new Map(); // auto:id -> spotify:playlist:...
    let liveSearchPlaylistsHash = null;

    // Состояние таймера
    let timerState = {
        active: false,
        paused: false,
        phase: "focus", // "focus" | "break"
        remainingSec: 45 * 60,
        completedFocusSessions: 0,
    };

    // Память позиции воспроизведения для каждой фазы, чтобы не начинать с 1-го трека на каждом цикле
    const phaseResumeMemory = {
        focus: null, // { playlistUri, trackUri, positionMs }
        break: null,
    };

    let tickInterval = null;
    let isCrossfading = false;
    let baselineVolume = 0.75;
    let pillEl = null;
    let modalRefreshFn = null;

    function loadSettings() {
        const defaultBreakUri =
            Spicetify.LocalStorage.get("sqa:targetPlaylistUri") || "auto:upbeat";
        const defaults = {
            focusMinutes: 45,
            breakMinutes: 10,
            focusSource: "auto:ambient",
            breakSource: defaultBreakUri,
            smoothFade: true,
            soundChime: true,
            enableShuffle: true,
        };
        try {
            const raw = Spicetify.LocalStorage.get(SETTINGS_KEY);
            if (!raw) return defaults;
            const parsed = JSON.parse(raw);
            return { ...defaults, ...(parsed || {}) };
        } catch (_) {
            return defaults;
        }
    }

    function saveSettings(next) {
        try {
            Spicetify.LocalStorage.set(SETTINGS_KEY, JSON.stringify(next));
        } catch (_) {}
    }

    function formatClock(sec) {
        const s = Math.max(0, Math.floor(sec));
        const m = Math.floor(s / 60);
        const r = s % 60;
        return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
    }

    // Мягкий синтезированный дзен-аккорд через Web Audio API (без внешних файлов)
    function playGentlePhaseChime(isBreak) {
        try {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) return;
            const ctx = new AudioCtx();
            const notes = isBreak ? [523.25, 659.25, 783.99] : [440, 554.37, 659.25];
            const now = ctx.currentTime;

            notes.forEach((freq, idx) => {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = "sine";
                osc.frequency.setValueAtTime(freq, now + idx * 0.11);

                gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
                gain.gain.exponentialRampToValueAtTime(0.09, now + idx * 0.11 + 0.04);
                gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 1.1);

                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start(now + idx * 0.11);
                osc.stop(now + idx * 0.11 + 1.15);
            });

            setTimeout(() => {
                ctx.close().catch(() => {});
            }, 1800);
        } catch (_) {}
    }

    async function getSearchPlaylistsDef() {
        if (Spicetify.GraphQL?.Definitions?.searchPlaylists) {
            return Spicetify.GraphQL.Definitions.searchPlaylists;
        }
        if (!liveSearchPlaylistsHash) {
            try {
                const resp = await fetch("/xpui-routes-search.js");
                if (resp.ok) {
                    const txt = await resp.text();
                    const m = txt.match(/"searchPlaylists","query","([a-f0-9]{64})"/);
                    if (m?.[1]) liveSearchPlaylistsHash = m[1];
                }
            } catch (_) {}
        }
        return {
            name: "searchPlaylists",
            operation: "query",
            sha256Hash: liveSearchPlaylistsHash || FALLBACK_SEARCH_PLAYLISTS_HASH,
            value: null,
        };
    }

    async function resolveSourceToPlaylistUri(sourceId) {
        if (!sourceId || sourceId === PAUSE_ON_BREAK) return sourceId;
        if (!sourceId.startsWith("auto:")) return sourceId;
        if (resolvedAutoUris.has(sourceId)) return resolvedAutoUris.get(sourceId);

        const preset = AUTO_PRESETS.find((p) => p.id === sourceId) || AUTO_PRESETS[0];
        try {
            const def = await getSearchPlaylistsDef();
            const resp = await Spicetify.GraphQL.Request(def, {
                searchTerm: preset.query,
                offset: 0,
                limit: 8,
                numberOfTopResults: 5,
                includeAudiobooks: false,
                includePreReleases: false,
                includeAlbumPreReleases: false,
                includeAuthors: false,
                includeEpisodeContentRatingsV2: false,
            });
            const items = resp?.data?.searchV2?.playlists?.items || [];
            for (const entry of items) {
                const d = entry?.data || entry?.item?.data || entry;
                if (d?.uri && d.uri.includes(":playlist:")) {
                    resolvedAutoUris.set(sourceId, d.uri);
                    return d.uri;
                }
            }
        } catch (err) {
            console.warn("[FocusDJ] Не удалось найти авто-плейлист через GraphQL:", err);
        }
        return LIKED_SONGS_URI;
    }

    function sleep(ms) {
        return new Promise((r) => setTimeout(r, ms));
    }

    function saveCurrentPlaybackToPhaseMemory(phaseName) {
        try {
            const data = Spicetify.Player.data;
            const trackUri = data?.item?.uri || data?.track?.uri || "";
            const contextUri = data?.context?.uri || data?.context_uri || "";
            const positionMs = Spicetify.Player.getProgress?.() || 0;
            if (trackUri && trackUri.startsWith("spotify:track:")) {
                phaseResumeMemory[phaseName] = {
                    contextUri,
                    trackUri,
                    positionMs,
                };
            }
        } catch (_) {}
    }

    async function fadeVolumeTo(targetVol, durationMs) {
        const startVol = Spicetify.Player.getVolume?.() ?? baselineVolume;
        const steps = 14;
        const stepMs = Math.max(25, Math.round(durationMs / steps));
        for (let i = 1; i <= steps; i++) {
            const v = startVol + ((targetVol - startVol) * i) / steps;
            try {
                Spicetify.Player.setVolume(Math.max(0, Math.min(1, v)));
            } catch (_) {}
            await sleep(stepMs);
        }
    }

    async function switchMusicForPhase(targetPhase, previousPhase = null) {
        const settings = loadSettings();
        if (settings.soundChime) {
            playGentlePhaseChime(targetPhase === "break");
        }

        if (isCrossfading) return;
        isCrossfading = true;
        window.__sfVolumeCrossfading = true;

        try {
            // Всегда запоминаем реальную громкость пользователя (даже тихую, например 5%),
            // иначе после затухания громкость «подпрыгнет» до старого/дефолтного значения.
            // Захват посреди нашего же затухания исключён флагом isCrossfading выше.
            const currentVol = Spicetify.Player.getVolume?.();
            if (typeof currentVol === "number" && currentVol >= 0 && currentVol <= 1) {
                baselineVolume = currentVol;
            }
            const fadeFloor = Math.min(0.04, baselineVolume);

            if (previousPhase) {
                saveCurrentPlaybackToPhaseMemory(previousPhase);
            }

            const rawSource =
                targetPhase === "focus" ? settings.focusSource : settings.breakSource;

            if (rawSource === PAUSE_ON_BREAK) {
                if (settings.smoothFade && Spicetify.Player.isPlaying?.()) {
                    await fadeVolumeTo(Math.min(0.03, fadeFloor), 1800);
                }
                Spicetify.Player.pause?.();
                if (settings.smoothFade) {
                    Spicetify.Player.setVolume?.(baselineVolume);
                }
                return;
            }

            const targetUri = await resolveSourceToPlaylistUri(rawSource);
            if (!targetUri) return;

            if (settings.smoothFade && Spicetify.Player.isPlaying?.()) {
                await fadeVolumeTo(fadeFloor, 2000);
            }

            if (settings.enableShuffle && Spicetify.Player.setShuffle) {
                try {
                    Spicetify.Player.setShuffle(true);
                } catch (_) {}
            }

            const mem = phaseResumeMemory[targetPhase];
            const playerApi = Spicetify.Platform?.PlayerAPI;

            let started = false;
            if (
                mem &&
                mem.contextUri === targetUri &&
                mem.trackUri &&
                playerApi &&
                typeof playerApi.play === "function"
            ) {
                try {
                    await playerApi.play(
                        { uri: targetUri },
                        {},
                        {
                            skipTo: { uri: mem.trackUri },
                            seekTo: Math.max(0, mem.positionMs || 0),
                        }
                    );
                    started = true;
                } catch (_) {}
            }

            if (!started) {
                await Spicetify.Player.playUri(targetUri);
            }

            if (settings.smoothFade) {
                await sleep(250);
                await fadeVolumeTo(baselineVolume, 2000);
            }
        } catch (err) {
            console.warn("[FocusDJ] Ошибка переключения плейлиста:", err);
            try {
                Spicetify.Player.setVolume(baselineVolume);
            } catch (_) {}
        } finally {
            isCrossfading = false;
            window.__sfVolumeCrossfading = false;
        }
    }

    // ---------------------------------------------------------
    // Управление циклом Pomodoro
    // ---------------------------------------------------------
    function startPomodoroSession(startPhase = "focus") {
        const settings = loadSettings();
        timerState.active = true;
        timerState.paused = false;
        timerState.phase = startPhase;
        timerState.remainingSec =
            (startPhase === "focus" ? settings.focusMinutes : settings.breakMinutes) * 60;

        ensureTimerInterval();
        updateHudPill();
        if (modalRefreshFn) modalRefreshFn();

        Spicetify.showNotification(
            startPhase === "focus"
                ? `🎯 Сессия фокуса запущена (${settings.focusMinutes} мин)`
                : `☕ Перерыв запущен (${settings.breakMinutes} мин)`
        );
        switchMusicForPhase(startPhase, null);
    }

    function togglePausePomodoro() {
        if (!timerState.active) return;
        timerState.paused = !timerState.paused;
        updateHudPill();
        if (modalRefreshFn) modalRefreshFn();
    }

    function skipToNextPhase() {
        if (!timerState.active) return;
        const settings = loadSettings();
        const prev = timerState.phase;
        if (prev === "focus") {
            timerState.completedFocusSessions++;
            timerState.phase = "break";
            timerState.remainingSec = settings.breakMinutes * 60;
            Spicetify.showNotification(
                `☕ Фокус завершён! Время перерыва (${settings.breakMinutes} мин)`
            );
        } else {
            timerState.phase = "focus";
            timerState.remainingSec = settings.focusMinutes * 60;
            Spicetify.showNotification(
                `🎯 Перерыв окончен! Возвращаемся в фокус (${settings.focusMinutes} мин)`
            );
        }
        timerState.paused = false;
        updateHudPill();
        if (modalRefreshFn) modalRefreshFn();
        switchMusicForPhase(timerState.phase, prev);
    }

    function stopPomodoroSession() {
        timerState.active = false;
        timerState.paused = false;
        if (tickInterval) {
            clearInterval(tickInterval);
            tickInterval = null;
        }
        updateHudPill();
        if (modalRefreshFn) modalRefreshFn();
        Spicetify.showNotification("⏹ Таймер Фокус-диджея остановлен");
    }

    function ensureTimerInterval() {
        if (tickInterval) clearInterval(tickInterval);
        tickInterval = setInterval(() => {
            if (!timerState.active || timerState.paused) return;
            timerState.remainingSec--;
            if (timerState.remainingSec <= 0) {
                skipToNextPhase();
            } else {
                updateHudPill();
                if (modalRefreshFn) modalRefreshFn();
            }
        }, 1000);
    }

    // ---------------------------------------------------------
    // Компактный живой индикатор таймера в верхней панели Spotify
    // ---------------------------------------------------------
    function injectStyles() {
        if (document.getElementById("sf-focusdj-styles")) return;
        const style = document.createElement("style");
        style.id = "sf-focusdj-styles";
        style.textContent = `
            .sf-fdj-pill {
                position: fixed;
                top: 12px;
                right: 170px;
                z-index: 9998;
                display: none;
                align-items: center;
                gap: 7px;
                padding: 5px 13px;
                border-radius: 500px;
                background: rgba(18, 20, 24, 0.95);
                border: 1px solid rgba(30, 215, 96, 0.45);
                color: #ffffff;
                font-size: 12.5px;
                font-weight: 700;
                cursor: pointer;
                box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
                transition: transform 0.12s ease, border-color 0.2s ease;
                -webkit-app-region: no-drag;
            }
            .sf-fdj-pill.visible {
                display: inline-flex;
            }
            .sf-fdj-pill.break {
                border-color: rgba(255, 164, 43, 0.6);
                color: #ffd48a;
            }
            .sf-fdj-pill.paused {
                border-color: rgba(255, 255, 255, 0.28);
                opacity: 0.82;
            }
            .sf-fdj-pill:hover {
                transform: scale(1.04);
            }

            .sf-fdj-wrap {
                display: flex;
                flex-direction: column;
                gap: 14px;
                color: var(--spice-text, #fff);
                font-size: 13.5px;
            }
            .sf-fdj-hero {
                padding: 16px 18px;
                border-radius: 12px;
                background: linear-gradient(135deg, rgba(30, 215, 96, 0.14), rgba(0, 0, 0, 0.32));
                border: 1px solid rgba(30, 215, 96, 0.28);
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 14px;
                flex-wrap: wrap;
            }
            .sf-fdj-hero.break {
                background: linear-gradient(135deg, rgba(255, 164, 43, 0.16), rgba(0, 0, 0, 0.32));
                border-color: rgba(255, 164, 43, 0.35);
            }
            .sf-fdj-clock {
                font-size: 32px;
                font-weight: 800;
                letter-spacing: 0.03em;
                font-variant-numeric: tabular-nums;
            }
            .sf-fdj-controls {
                display: flex;
                gap: 8px;
                flex-wrap: wrap;
            }
            .sf-fdj-presets {
                display: flex;
                gap: 8px;
                flex-wrap: wrap;
            }
            .sf-fdj-chip {
                padding: 6px 13px;
                border-radius: 500px;
                border: 1px solid rgba(255, 255, 255, 0.15);
                background: rgba(255, 255, 255, 0.06);
                color: #fff;
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
            }
            .sf-fdj-chip:hover {
                background: rgba(255, 255, 255, 0.13);
            }
            .sf-fdj-grid {
                display: grid;
                grid-template-columns: 1fr 1fr;
                gap: 12px;
            }
            .sf-fdj-field {
                display: flex;
                flex-direction: column;
                gap: 6px;
            }
            .sf-fdj-label {
                font-size: 12px;
                font-weight: 700;
                color: rgba(255, 255, 255, 0.72);
            }
            .sf-fdj-input,
            .sf-fdj-select {
                width: 100%;
                padding: 8px 11px;
                border-radius: 8px;
                border: 1px solid rgba(255, 255, 255, 0.16);
                background: rgba(0, 0, 0, 0.38);
                color: #fff;
                font-size: 13px;
                outline: none;
            }
            .sf-fdj-select option {
                background: #181818;
                color: #fff;
            }
            .sf-fdj-btn {
                padding: 9px 18px;
                border-radius: 500px;
                border: none;
                background: #1ed760;
                color: #000;
                font-weight: 700;
                font-size: 13px;
                cursor: pointer;
                transition: transform 0.1s ease, filter 0.1s ease;
            }
            .sf-fdj-btn:hover {
                transform: scale(1.02);
                filter: brightness(1.06);
            }
            .sf-fdj-btn.secondary {
                background: rgba(255, 255, 255, 0.12);
                color: #fff;
            }
            .sf-fdj-btn.danger {
                background: rgba(233, 20, 41, 0.85);
                color: #fff;
            }
            .sf-fdj-toggles {
                display: flex;
                flex-direction: column;
                gap: 8px;
                padding-top: 4px;
            }
            .sf-fdj-check-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                cursor: pointer;
                font-size: 13px;
            }
        `;
        document.head.appendChild(style);
    }

    function ensureHudPill() {
        injectStyles();
        if (pillEl && document.body.contains(pillEl)) return pillEl;
        pillEl = document.createElement("div");
        pillEl.className = "sf-fdj-pill";
        pillEl.title = "Открыть пульт Фокус-диджея (Pomodoro)";
        pillEl.onclick = () => openFocusDjModal();
        document.body.appendChild(pillEl);
        return pillEl;
    }

    function updateHudPill() {
        const el = ensureHudPill();
        if (!timerState.active) {
            el.className = "sf-fdj-pill";
            return;
        }
        const cls = ["sf-fdj-pill", "visible"];
        if (timerState.phase === "break") cls.push("break");
        if (timerState.paused) cls.push("paused");
        el.className = cls.join(" ");

        const icon = timerState.paused ? "⏸" : timerState.phase === "focus" ? "🎯" : "☕";
        const label = timerState.phase === "focus" ? "Фокус" : "Перерыв";
        el.textContent = `${icon} ${label} • ${formatClock(timerState.remainingSec)}`;
    }

    async function fetchUserPlaylists() {
        const out = [
            {
                uri: LIKED_SONGS_URI,
                displayName: "💚 Мои Любимые треки (Liked Songs)",
            },
        ];
        const seen = new Set([LIKED_SONGS_URI]);

        function walk(node, prefix) {
            const items = Array.isArray(node?.items) ? node.items : [];
            for (const item of items) {
                if (!item) continue;
                if (item.type === "folder" || Array.isArray(item.items)) {
                    const next = item.name ? (prefix ? `${prefix} / ${item.name}` : item.name) : prefix;
                    walk(item, next);
                } else if (item.uri && item.uri.includes(":playlist")) {
                    if (seen.has(item.uri)) continue;
                    seen.add(item.uri);
                    out.push({
                        uri: item.uri,
                        displayName: prefix
                            ? `🎵 ${prefix} / ${item.name || "Плейлист"}`
                            : `🎵 ${item.name || "Плейлист"}`,
                    });
                }
            }
        }

        try {
            const root = await Spicetify.Platform.RootlistAPI.getContents();
            walk(root, "");
        } catch (_) {}
        return out;
    }

    async function openFocusDjModal() {
        injectStyles();

        const container = document.createElement("div");
        container.className = "sf-fdj-wrap";

        let settings = loadSettings();
        const userPlaylists = await fetchUserPlaylists();

        // 1. Верхний блок живого таймера и управления
        const hero = document.createElement("div");
        const heroLeft = document.createElement("div");
        const heroPhaseTitle = document.createElement("div");
        heroPhaseTitle.style.fontSize = "12.5px";
        heroPhaseTitle.style.fontWeight = "700";
        heroPhaseTitle.style.opacity = "0.85";

        const heroClock = document.createElement("div");
        heroClock.className = "sf-fdj-clock";

        const heroCycle = document.createElement("div");
        heroCycle.style.fontSize = "12px";
        heroCycle.style.opacity = "0.7";

        heroLeft.appendChild(heroPhaseTitle);
        heroLeft.appendChild(heroClock);
        heroLeft.appendChild(heroCycle);

        const heroControls = document.createElement("div");
        heroControls.className = "sf-fdj-controls";

        hero.appendChild(heroLeft);
        hero.appendChild(heroControls);
        container.appendChild(hero);

        function renderHero() {
            hero.className =
                "sf-fdj-hero" + (timerState.active && timerState.phase === "break" ? " break" : "");

            if (!timerState.active) {
                heroPhaseTitle.textContent = "⏳ Таймер готов к запуску";
                heroClock.textContent = `${String(settings.focusMinutes).padStart(2, "0")}:00`;
            } else {
                const statusWord = timerState.paused
                    ? "На паузе"
                    : timerState.phase === "focus"
                    ? "🎯 Режим глубокого фокуса"
                    : "☕ Время перерыва и отдыха";
                heroPhaseTitle.textContent = statusWord;
                heroClock.textContent = formatClock(timerState.remainingSec);
            }

            heroCycle.textContent = `Завершено сессий фокуса за запуск: ${timerState.completedFocusSessions}`;
            heroControls.innerHTML = "";

            if (!timerState.active) {
                const startBtn = document.createElement("button");
                startBtn.className = "sf-fdj-btn";
                startBtn.textContent = "▶ Начать фокус";
                startBtn.onclick = () => startPomodoroSession("focus");
                heroControls.appendChild(startBtn);
            } else {
                const pauseBtn = document.createElement("button");
                pauseBtn.className = "sf-fdj-btn";
                pauseBtn.textContent = timerState.paused ? "▶ Продолжить" : "⏸ Пауза";
                pauseBtn.onclick = () => togglePausePomodoro();

                const skipBtn = document.createElement("button");
                skipBtn.className = "sf-fdj-btn secondary";
                skipBtn.textContent =
                    timerState.phase === "focus" ? "☕ К перерыву" : "🎯 К фокусу";
                skipBtn.onclick = () => skipToNextPhase();

                const stopBtn = document.createElement("button");
                stopBtn.className = "sf-fdj-btn danger";
                stopBtn.textContent = "⏹ Стоп";
                stopBtn.onclick = () => stopPomodoroSession();

                heroControls.appendChild(pauseBtn);
                heroControls.appendChild(skipBtn);
                heroControls.appendChild(stopBtn);
            }
        }

        modalRefreshFn = renderHero;

        // 2. Быстрые пресеты времени
        const presetsRow = document.createElement("div");
        presetsRow.className = "sf-fdj-presets";
        [
            { f: 25, b: 5, label: "🍅 25 / 5 мин (Классика)" },
            { f: 45, b: 10, label: "⚡ 45 / 10 мин (Глубокий фокус)" },
            { f: 60, b: 15, label: "🚀 60 / 15 мин (Марафон)" },
            { f: 90, b: 20, label: "🧠 90 / 20 мин (Поток)" },
        ].forEach((pr) => {
            const chip = document.createElement("button");
            chip.className = "sf-fdj-chip";
            chip.textContent = pr.label;
            chip.onclick = () => {
                focusMinInput.value = String(pr.f);
                breakMinInput.value = String(pr.b);
                persistCurrentForm();
                renderHero();
            };
            presetsRow.appendChild(chip);
        });
        container.appendChild(presetsRow);

        // 3. Минуты Фокуса и Перерыва
        const timeGrid = document.createElement("div");
        timeGrid.className = "sf-fdj-grid";

        const fField = document.createElement("div");
        fField.className = "sf-fdj-field";
        fField.innerHTML = `<span class="sf-fdj-label">Длительность фокуса (мин)</span>`;
        const focusMinInput = document.createElement("input");
        focusMinInput.type = "number";
        focusMinInput.min = "1";
        focusMinInput.max = "240";
        focusMinInput.className = "sf-fdj-input";
        focusMinInput.value = String(settings.focusMinutes);
        fField.appendChild(focusMinInput);

        const bField = document.createElement("div");
        bField.className = "sf-fdj-field";
        bField.innerHTML = `<span class="sf-fdj-label">Длительность перерыва (мин)</span>`;
        const breakMinInput = document.createElement("input");
        breakMinInput.type = "number";
        breakMinInput.min = "1";
        breakMinInput.max = "120";
        breakMinInput.className = "sf-fdj-input";
        breakMinInput.value = String(settings.breakMinutes);
        bField.appendChild(breakMinInput);

        timeGrid.appendChild(fField);
        timeGrid.appendChild(bField);
        container.appendChild(timeGrid);

        // 4. Выбор музыки для Фокуса и Перерыва
        const musicFocusField = document.createElement("div");
        musicFocusField.className = "sf-fdj-field";
        musicFocusField.innerHTML = `<span class="sf-fdj-label">🎯 Что включать во время фокуса (без вокала / концентрация):</span>`;
        const focusSourceSelect = document.createElement("select");
        focusSourceSelect.className = "sf-fdj-select";

        for (const ap of AUTO_PRESETS.filter((p) => p.id !== "auto:upbeat")) {
            const opt = document.createElement("option");
            opt.value = ap.id;
            opt.textContent = ap.label;
            focusSourceSelect.appendChild(opt);
        }
        for (const pl of userPlaylists) {
            const opt = document.createElement("option");
            opt.value = pl.uri;
            opt.textContent = pl.displayName;
            focusSourceSelect.appendChild(opt);
        }
        focusSourceSelect.value = settings.focusSource;
        if (!focusSourceSelect.value) focusSourceSelect.selectedIndex = 0;
        musicFocusField.appendChild(focusSourceSelect);
        container.appendChild(musicFocusField);

        const musicBreakField = document.createElement("div");
        musicBreakField.className = "sf-fdj-field";
        musicBreakField.innerHTML = `<span class="sf-fdj-label">☕ Что включать на перерыве (отдых / бодрый плейлист):</span>`;
        const breakSourceSelect = document.createElement("select");
        breakSourceSelect.className = "sf-fdj-select";

        const pauseOpt = document.createElement("option");
        pauseOpt.value = PAUSE_ON_BREAK;
        pauseOpt.textContent = "⏸ Ставить музыку на паузу (тишина на перерыве)";
        breakSourceSelect.appendChild(pauseOpt);

        const upbeatPreset = AUTO_PRESETS.find((p) => p.id === "auto:upbeat");
        if (upbeatPreset) {
            const opt = document.createElement("option");
            opt.value = upbeatPreset.id;
            opt.textContent = upbeatPreset.label;
            breakSourceSelect.appendChild(opt);
        }
        for (const pl of userPlaylists) {
            const opt = document.createElement("option");
            opt.value = pl.uri;
            opt.textContent = pl.displayName;
            breakSourceSelect.appendChild(opt);
        }
        breakSourceSelect.value = settings.breakSource;
        if (!breakSourceSelect.value) breakSourceSelect.selectedIndex = 1;
        musicBreakField.appendChild(breakSourceSelect);
        container.appendChild(musicBreakField);

        // 5. Переключатели плавного кроссфейда, колокольчика и шаффла
        const togglesBox = document.createElement("div");
        togglesBox.className = "sf-fdj-toggles";

        function buildToggle(labelText, initialChecked, onChange) {
            const row = document.createElement("label");
            row.className = "sf-fdj-check-row";
            const sp = document.createElement("span");
            sp.textContent = labelText;
            const cb = document.createElement("input");
            cb.type = "checkbox";
            cb.checked = initialChecked;
            cb.style.accentColor = "#1ed760";
            cb.style.width = "17px";
            cb.style.height = "17px";
            cb.onchange = () => onChange(cb.checked);
            row.appendChild(sp);
            row.appendChild(cb);
            return row;
        }

        let fadeChecked = settings.smoothFade;
        let chimeChecked = settings.soundChime;
        let shuffleChecked = settings.enableShuffle;

        togglesBox.appendChild(
            buildToggle(
                "🎛 Плавный DJ-переход громкости (мягкий увод звука и продолжение с того же трека)",
                fadeChecked,
                (v) => {
                    fadeChecked = v;
                    persistCurrentForm();
                }
            )
        );
        togglesBox.appendChild(
            buildToggle(
                "🔔 Мягкий звуковой аккорд при смене фокуса и перерыва",
                chimeChecked,
                (v) => {
                    chimeChecked = v;
                    persistCurrentForm();
                }
            )
        );
        togglesBox.appendChild(
            buildToggle(
                "🔀 Включать перемешивание (Shuffle) при запуске плейлиста",
                shuffleChecked,
                (v) => {
                    shuffleChecked = v;
                    persistCurrentForm();
                }
            )
        );
        container.appendChild(togglesBox);

        function persistCurrentForm() {
            const fMin = Math.max(1, Math.min(240, parseInt(focusMinInput.value, 10) || 45));
            const bMin = Math.max(1, Math.min(120, parseInt(breakMinInput.value, 10) || 10));
            settings = {
                focusMinutes: fMin,
                breakMinutes: bMin,
                focusSource: focusSourceSelect.value,
                breakSource: breakSourceSelect.value,
                smoothFade: fadeChecked,
                soundChime: chimeChecked,
                enableShuffle: shuffleChecked,
            };
            saveSettings(settings);
        }

        focusMinInput.onchange = () => {
            persistCurrentForm();
            renderHero();
        };
        breakMinInput.onchange = () => persistCurrentForm();
        focusSourceSelect.onchange = () => persistCurrentForm();
        breakSourceSelect.onchange = () => persistCurrentForm();

        renderHero();

        Spicetify.PopupModal.display({
            title: "⏳ Фокус-диджей — Pomodoro для работы и учёбы",
            content: container,
            isLarge: true,
        });
    }

    // Кнопка в верхней панели Spotify (Topbar)
    if (Spicetify.Topbar?.Button) {
        new Spicetify.Topbar.Button(
            "⏳ Фокус-диджей (Pomodoro для работы и учёбы)",
            ICON_TIMER_SVG,
            () => openFocusDjModal()
        );
    } else if (Spicetify.Playbar?.Button) {
        new Spicetify.Playbar.Button(
            "⏳ Фокус-диджей (Pomodoro)",
            "clock",
            () => openFocusDjModal()
        ).register();
    }

    ensureHudPill();
    console.log("[FocusDJ] Плагин Фокус-диджея (Pomodoro) успешно загружен.");
})();

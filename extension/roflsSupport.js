// NAME: Rofls Support (SpotiFeatures)
// AUTHOR: SpotiFeatures
// DESCRIPTION: Дружба с плагинами Spotify Rofls (github.com/Sssanji/Spotify_Rofls), если они установлены: кнопки в общем меню, настройки в бэкапе, клик по треку «Моей волны» в Split Zen Mode, прозрачные кнопки окна в нём и одна карточка трека вместо двух. Самих плагинов здесь нет, они ставятся из своего репозитория.

(function RoflsSupport() {
    if (!window.Spicetify || !Spicetify.Player || !Spicetify.LocalStorage || !Spicetify.Platform || !Spicetify.Platform.PlayerAPI) {
        setTimeout(RoflsSupport, 300);
        return;
    }
    if (window.__sfRofls) return;

    const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

    // api — глобальное имя, которое плагин создаёт, когда готов. Дополнения Zen Mode (без tile) настраиваются
    // вкладками в его же окне, отдельные плитки им не нужны
    const PLUGINS = [
        {
            file: "split-zen-mode.js", title: "Split Zen Mode", api: "__spicetifySplitZen", settings: "spicetify-split-zen:settings:v1",
            tile: { id: "rofls-zen", desc: "Обложка, плейлист и текст на весь экран", open: (p) => p.open(), icon: svg(`<rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2"/><path d="M8 2.75v10.5"/>`) },
        },
        {
            file: "listening-tracker.js", title: "Listening Tracker", api: "__spicetifyListeningTracker", settings: "spicetify-listening-tracker:settings:v1",
            tile: { id: "rofls-tracker", desc: "История, жанры и карта альбомов", open: (p) => p.open(), icon: svg(`<path d="M2.5 13.5v-4M6.2 13.5v-8M9.8 13.5v-6M13.5 13.5v-11"/>`) },
        },
        {
            file: "track-metadata-bar.js", title: "Track Metadata Bar", api: "__spicetifyTrackMetadata", settings: "spicetify-track-metadata:settings:v1",
            tile: { id: "rofls-metadata", desc: "Качество, жанр, BPM и тональность в плеере", open: (p) => p.openSettings(), icon: svg(`<rect x="1.75" y="4.75" width="12.5" height="6.5" rx="3.25"/><path d="M5 8h2M9.5 8H11"/>`) },
        },
        {
            file: "track-overlay.js", title: "Track Overlay", api: "__spicetifyTrackOverlay", settings: "spicetify-track-overlay:settings:v2",
            tile: { id: "rofls-overlay", desc: "Карточка трека поверх окон и игр", open: (p) => p.openSettings(), icon: svg(`<rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2"/><path d="M8.5 5.75h3"/>`) },
        },
        { file: "ambient-backdrop.js", title: "Ambient Backdrop", api: "__spicetifyAmbientOpenSettings", settings: "spicetify-ambient-backdrop:settings:v3" },
        { file: "zen-physical-deck.js", title: "Zen Physical Deck", api: "__spicetifyPhysicalDeckOpenSettings", settings: "spicetify-zen-physical-deck:settings:v1" },
        { file: "zen-stage-screensaver.js", title: "Zen Stage Screensaver", api: "__spicetifyStageScreensaverOpenSettings", settings: "spicetify-zen-stage-screensaver:settings:v1" },
        { file: "zen-atmosphere.js", title: "Zen Atmosphere", api: "__spicetifyAtmosphereOpenSettings", settings: "spicetify-zen-atmosphere:settings:v1" },
    ];
    const OVERLAY = PLUGINS.find((p) => p.api === "__spicetifyTrackOverlay");
    const isLoaded = (p) => Boolean(window[p.api]);

    // ------------------------------------------------------------------
    // 1. Плитки в общем меню. Плагины ждут плеер сами и появляются в любом порядке
    // ------------------------------------------------------------------
    const LOOK_EVERY_MS = 1000;
    const LOOK_FOR_MS = 60000;
    const startedAt = Date.now();
    const shown = new Set();
    function lookForPlugins() {
        for (const p of PLUGINS) {
            if (!p.tile || shown.has(p.api) || !isLoaded(p)) continue;
            shown.add(p.api);
            (window.__sfHub = window.__sfHub || []).push({
                id: p.tile.id, title: p.title, desc: p.tile.desc, group: "rofls", order: PLUGINS.indexOf(p) + 1, icon: p.tile.icon,
                open: () => p.tile.open(window[p.api]),
            });
        }
        const waiting = PLUGINS.some((p) => p.tile && !shown.has(p.api));
        if (waiting && Date.now() - startedAt < LOOK_FOR_MS) setTimeout(lookForPlugins, LOOK_EVERY_MS);
    }

    // ------------------------------------------------------------------
    // 2. Клик по треку в списке Split Zen Mode, когда играет «Моя волна», подборка Smart Splitter или «Забытые любимые».
    // Zen Mode просит Spotify открыть текущий контекст по адресу, а у этих подборок адрес временный: без
    // самого списка треков Spotify такой не найдёт. Запоминаем список, когда подборку включают, и переходим сами.
    // ------------------------------------------------------------------
    const TEMP_CONTEXT_RE = /^spotify:internal:spotifeatures-/;
    let lastTemp = null; // { uri, items, origin }

    function queueTracks() {
        const q = Spicetify.Queue || {};
        const plain = (list) => (Array.isArray(list) ? list : []).map((t) => t?.contextTrack || t).filter((t) => t && t.uri);
        return { before: plain(q.prevTracks), now: plain([q.track])[0] || null, next: plain(q.nextTracks) };
    }

    // null — перейти сами не можем, пусть Spotify разбирается с исходным запросом
    function jumpInTemp(api, play, context, skipTo) {
        const currentUri = String(Spicetify.Player.data?.context?.uri || Spicetify.Player.data?.context_uri || "");
        if (currentUri !== context.uri) return null;
        const q = queueTracks();
        const same = (t) => (skipTo.uid ? t.uid === skipTo.uid : Boolean(skipTo.uri) && t.uri === skipTo.uri);
        if (q.now && same(q.now)) {
            Spicetify.Player.seek?.(0);
            return Promise.resolve();
        }
        // Впереди: так же переходит сам Spotify при клике в очереди, порядок и история сохраняются
        const ahead = q.next.find(same);
        if (ahead && typeof api.skipToNext === "function") return Promise.resolve(api.skipToNext({ uri: ahead.uri, uid: ahead.uid || null }));
        // Уже звучал: включаем тот же список заново с этого места
        const target = q.before.find(same) || (skipTo.uri ? { uri: skipTo.uri } : null);
        if (!target || !lastTemp || lastTemp.uri !== context.uri) return null;
        const index = lastTemp.items.map((i) => i.uri).lastIndexOf(target.uri);
        if (index < 0) return null;
        const uri = context.uri.replace(/[^:]*$/, String(Date.now()));
        return play({ uri, pages: [{ items: lastTemp.items }] }, lastTemp.origin, { skipTo: { index }, shuffle: false });
    }

    function patchPlay() {
        const api = Spicetify.Platform.PlayerAPI;
        if (typeof api.play !== "function" || api.play.__sfRofls) return;
        const orig = api.play;
        const play = function (context, origin, options, ...rest) {
            if (context && TEMP_CONTEXT_RE.test(String(context.uri || ""))) {
                const items = context.pages?.[0]?.items;
                if (Array.isArray(items)) {
                    lastTemp = { uri: context.uri, items, origin: origin || {} };
                } else if (options?.skipTo) {
                    const jump = jumpInTemp(api, play.bind(api), context, options.skipTo);
                    if (jump) return jump;
                }
            }
            return orig.call(this, context, origin, options, ...rest);
        };
        play.__sfRofls = true;
        api.play = play;
    }

    // ------------------------------------------------------------------
    // 3. Кнопки окна: в Zen Mode — наши прозрачные вместо тёмной плашки Spotify, в «Витрине» — никаких
    // ------------------------------------------------------------------
    const STAGE_ATTR = "data-sf-rofls-stage";
    const style = document.createElement("style");
    style.id = "sf-rofls-css";
    style.textContent = `html[${STAGE_ATTR}] #sf-window-controls { opacity: 0; }`;
    document.head.appendChild(style);

    window.addEventListener("split-zen:toggle", (e) => {
        if (e.detail?.active) {
            window.__sfWindowControls?.acquire("rofls-zen");
        } else {
            window.__sfWindowControls?.release("rofls-zen");
            document.documentElement.removeAttribute(STAGE_ATTR);
        }
    });
    window.addEventListener("zen-stage-screensaver:toggle", (e) => {
        document.documentElement.toggleAttribute(STAGE_ATTR, Boolean(e.detail?.active));
    });

    // ------------------------------------------------------------------
    // 4. Track Overlay и наш трей показывают карточку на каждый новый трек, по умолчанию в одном и том же углу.
    // Раз Track Overlay поставили и не выключили, а его программа отвечает, — карточку показывает он
    // ------------------------------------------------------------------
    const OVERLAY_PORT = 29715;
    const OVERLAY_WAIT_MS = 400;
    async function showsTrackCard() {
        if (!isLoaded(OVERLAY)) return false;
        let saved = null;
        try { saved = JSON.parse(Spicetify.LocalStorage.get(OVERLAY.settings) || "null"); } catch (_) {}
        if (saved?.enabled === false) return false;
        const port = Number(saved?.port) || OVERLAY_PORT;
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), OVERLAY_WAIT_MS);
        try {
            return (await fetch(`http://127.0.0.1:${port}/status`, { signal: ctrl.signal })).ok;
        } catch (_) {
            return false; // программа не запущена: карточку показываем мы
        } finally {
            clearTimeout(timer);
        }
    }

    // ------------------------------------------------------------------
    // 5. «Совместимость со Spotify» и отчёт: какие плагины включены и все ли запустились
    // ------------------------------------------------------------------
    function status() {
        const enabled = (Spicetify.Config?.extensions || []).map(String);
        return PLUGINS.filter((p) => isLoaded(p) || enabled.includes(p.file)).map((p) => ({ title: p.title, file: p.file, loaded: isLoaded(p) }));
    }

    function registerHealthCheck() {
        if (!status().length) return; // плагинов нет — и строки в карточке нет
        window.SFCore.health.register({
            id: "rofls",
            label: "Плагины Spotify Rofls",
            features: "Split Zen Mode, Listening Tracker, Track Overlay и дополнения",
            run: async () => {
                const off = status().filter((p) => !p.loaded).map((p) => p.title);
                if (off.length) return ["warn", `не запустились: ${off.join(", ")}`];
                const zen = PLUGINS.find((p) => p.api === "__spicetifySplitZen");
                const addons = PLUGINS.filter((p) => !p.tile && isLoaded(p)).map((p) => p.title);
                if (addons.length && !isLoaded(zen)) return ["warn", `${addons.join(", ")}: без Split Zen Mode не работают`];
                return ["ok", status().map((p) => p.title).join(", ")];
            },
        });
    }

    patchPlay();
    lookForPlugins();
    if (window.SFCore) registerHealthCheck();
    else window.addEventListener("sfcore-ready", registerHealthCheck, { once: true });

    window.__sfRofls = { status, showsTrackCard, settingsKeys: PLUGINS.map((p) => p.settings) };
})();

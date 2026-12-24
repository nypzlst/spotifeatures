// NAME: My Wave (Моя волна — Endless Adaptive Radio)
// AUTHOR: Antigravity
// DESCRIPTION: Бесконечная адаптивная «Моя волна» в духе Яндекс Музыки прямо внутри Spotify: живая анимированная сфера, настройка по вайбу, знакомости и вокалу, внутренний ML-движок рекомендаций Spotify (seed_to_playlist + MetadataExtensionsAPI), адаптация к лайкам/скипам на лету и автоподгрузка очереди.

(function MyWaveExtension() {
    if (
        !window.Spicetify ||
        !Spicetify.Player ||
        !Spicetify.Platform ||
        !Spicetify.Platform.PlaylistAPI ||
        !Spicetify.Platform.PlayerAPI ||
        !Spicetify.CosmosAsync ||
        !Spicetify.LocalStorage ||
        !window.SFCore
    ) {
        setTimeout(MyWaveExtension, 350);
        return;
    }

    const SETTINGS_KEY = "sf:myWaveSettings_v1";
    const SESSION_KEY = "sf:myWaveSession_v1"; // пул текущей волны — переживает перезапуск Spotify
    const TASTE_KEY = "sf:myWaveTaste_v1";     // память вкуса: лайки, «не то», скипы — между запусками
    const BATCH_LOG_KEY = "sf:waveLog_v1";     // журнал подборок для отчёта: только счётчики, без названий треков
    const BRAIN_KEY = "sf:myWaveBrain_v1";     // чему научилась «Супер-волна» (waveBrain.js)
    const EXT = {
        TRACK_DESCRIPTOR: 6,
        TRACK_EXTRA_AUDIO_ATTRIBUTES: 95,
        VOCAL_ACTIVITY: 218,
        AUDIO_ATTRIBUTES_V2: 222,
        THREEBAND_WAVEFORMS: 237,
    };

    const ICON_WAVE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M1.2 9.4c1.3 0 1.9-1.6 3.1-1.6 1.2 0 1.8 1.6 3.1 1.6 1.3 0 1.9-1.6 3.1-1.6 1.2 0 1.8 1.6 3.1 1.6.5 0 .9-.2 1.2-.5v1.8c-.4.2-.8.3-1.2.3-1.7 0-2.3-1.6-3.1-1.6-.8 0-1.4 1.6-3.1 1.6-1.7 0-2.3-1.6-3.1-1.6-.8 0-1.4 1.6-3.1 1.6-.4 0-.8-.1-1.2-.3V8.9c.3.3.7.5 1.2.5zm0-4.2c1.3 0 1.9-1.6 3.1-1.6 1.2 0 1.8 1.6 3.1 1.6 1.3 0 1.9-1.6 3.1-1.6 1.2 0 1.8 1.6 3.1 1.6.5 0 .9-.2 1.2-.5v1.8c-.4.2-.8.3-1.2.3-1.7 0-2.3-1.6-3.1-1.6-.8 0-1.4 1.6-3.1 1.6-1.7 0-2.3-1.6-3.1-1.6-.8 0-1.4 1.6-3.1 1.6-.4 0-.8-.1-1.2-.3V4.7c.3.3.7.5 1.2.5z"/></svg>`;

    const MOODS = [
        { id: "mix", label: "Микс", colors: ["#a855f7", "#38bdf8", "#f472b6"], desc: "Идеальный баланс всех настроений" },
        { id: "energy", label: "Энергия", colors: ["#fb923c", "#ef4444", "#facc15"], desc: "Бодрые треки и высокий темп" },
        { id: "chill", label: "Чилл", colors: ["#38bdf8", "#2dd4bf", "#6366f1"], desc: "Спокойный атмосферный поток" },
        { id: "gaming", label: "Кач / Игры", colors: ["#f43f5e", "#c026d3", "#fb7185"], desc: "Драйв, бас и плотный ритм для каток" },
        { id: "focus", label: "Фокус", colors: ["#34d399", "#06b6d4", "#60a5fa"], desc: "Ровный темп, минимум отвлекающего вокала" },
        { id: "melancholy", label: "Меланхолия", colors: ["#818cf8", "#6366f1", "#c084fc"], desc: "Глубокий, грустный и лиричный вайб" },
        { id: "night", label: "Ночной вайб", colors: ["#6366f1", "#3b82f6", "#ec4899"], desc: "Ночной синт, дрим-поп и атмосферная электроника" },
        { id: "rave", label: "Рейв / Разнос", colors: ["#ec4899", "#f97316", "#a855f7"], desc: "Максимальная энергия, жёсткий бас и скорость" },
    ];

    // settings.engine: super — «Супер-волна» (основной), classic — обычный подбор (кнопка под сферой), compare — «Сравнить вслепую»:
    // каждая подборка случайным алгоритмом, счёт — в строке подбора
    const COMPARE_MIN = 40; // меньше реакций на каждый алгоритм — счёт ещё случайность
    // Пометки особых версий в названии трека
    const QUICK_START_COUNT = 6; // столько треков проверяем до старта волны, остальное — в фоне
    const BACKGROUND_CHUNK = 8;  // фон отдаёт треки такими порциями, а не всё разом в конце
    const SPARE_COUNT = 4;       // столько непроверенных берём из запаса, если очередь вот-вот кончится
    const ANALYSIS_TIMEOUT_MS = 6000; // один зависший запрос не должен держать всю волну
    const VERIFY_LIMIT_MS = 10000;    // дольше не проверяем: добираем треками, у которых темп известен без анализа
    const QUICK_STRICT_MS = 3000;     // на старте точных попаданий ждём не дольше, потом годятся и «почти»
    const SPEED_VERSION_RE = /(^|[^a-zа-яё0-9])(sped\s*up|speed\s*up|slowed|nightcore|daycore|reverb(ed)?)([^a-zа-яё0-9]|$)/i;
    const NON_ORIGINAL_RE = /(^|[^a-zа-яё0-9])(remix|rmx|live|cover|karaoke|acoustic|mashup|bootleg|8d|bass\s*boosted|instrumental|acapella|a\s*cappella|hardtekk?|tekk|hardtechno)([^a-zа-яё0-9]|$)/i;
    // Жанровые пометки пересборки — только в скобках или после « - » («Song (Hardstyle)», «Song - Techno Version»),
    // чтобы не задеть обычные названия вроде «Flip» или «House of Memories»
    const VERSION_TAG_RE = /(^|[^a-zа-яё0-9])(hardstyle|hard\s*techno|techno|phonk|jersey(\s*club)?|drill|house|trap|dnb|drum\s*(and|&|n)\s*bass|edm|vip|flip|rework|re-?edit|bootleg|frenchcore|speedcore|gabber|hardcore)([^a-zа-яё0-9]|$)/i;
    function versionTags(name) {
        const s = String(name || "");
        const parts = [...s.matchAll(/[(\[]([^)\]]*)[)\]]/g)].map((m) => m[1]);
        const dash = s.indexOf(" - ");
        if (dash >= 0) parts.push(s.slice(dash + 3));
        return parts.join(" | ");
    }
    // Не оригинал: ускоренные/замедленные, ремиксы, кавер-версии и жанровые пересборки (хардтек и т. п.)
    function isNonOriginalVersion(tr) {
        const name = String(tr?.name || "");
        if (SPEED_VERSION_RE.test(name) || NON_ORIGINAL_RE.test(name) || VERSION_TAG_RE.test(versionTags(name))) return true;
        // Хардтек-пересборки часто выходят от «артистов» с этим словом в имени
        const artists = (tr?.artists || []).map((a) => (typeof a === "string" ? a : a?.name || "")).join(" | ");
        return /(^|[^a-zа-яё0-9])(hardtekk?|tekk)([^a-zа-яё0-9]|$)/i.test(artists);
    }

    function loadSettings() {
        const defaults = {
            mood: "mix",
            familiarity: "balanced",
            vocal: "any",
            source: "taste",
            tempo: "any",
            duration: "any",
            sound: "any",
            vibe: "any",
            artistVariety: "2",
            order: "smart",
            versions: "all",
            explicit: "allow",
            batchSize: "32",
            visualizer: "off",
            stillOrb: true, // анимация выключена по умолчанию (отметка разового переключения, см. ниже)
            experimental: true,
            engine: "super",
            expRef: null,
            tasteMemory: "on",
        };
        try {
            const raw = Spicetify.LocalStorage.get(SETTINGS_KEY);
            if (!raw) return defaults;
            const saved = JSON.parse(raw) || {};
            // Миграция старой общей оси «Длительность и звучание»
            if (saved.texture && saved.texture !== "any") {
                if (saved.texture === "short" || saved.texture === "long") saved.duration = saved.duration || saved.texture;
                else if (saved.texture === "bass" || saved.texture === "soft") saved.sound = saved.sound || saved.texture;
            }
            delete saved.texture;
            // Анимация сферы теперь по умолчанию выключена: у старых настроек гасим её один раз,
            // дальше решает переключатель под сферой
            if (!saved.stillOrb) saved.visualizer = "off";
            saved.stillOrb = true;
            return { ...defaults, ...saved, experimental: true }; // новый подбор — основной
        } catch (_) {
            return defaults;
        }
    }

    function saveSettings(s) {
        try {
            Spicetify.LocalStorage.set(SETTINGS_KEY, JSON.stringify(s));
        } catch (_) {}
    }

    // Живое состояние текущей сессии «Моей волны»
    const waveState = {
        active: false,
        loading: false,
        dirty: false,
        settings: loadSettings(),
        playedUris: new Set(),
        queuedUris: [],
        knownLibraryUris: new Set(),
        knownArtists: new Set(), // артисты из лайков и целевого плейлиста (в нижнем регистре)
        contextUris: [],         // треки текущего контекста волны (для «назад»)
        pendingUris: [],         // подкачанные треки, которые допишем в контекст при смене трека
        contextRebuilding: false,
        needsReattach: false,    // волна восстановлена после перезапуска, но Spotify играет не наш контекст
        addedUris: new Set(),      // треки, добавленные в целевой плейлист (кнопка показывает «Добавлено»)
        inTargetUris: new Set(),   // треки, которые уже лежали в целевом плейлисте
        targetCheckedFor: "",      // uri плейлиста, для которого заполнен inTargetUris
        addBusy: false,
        artistScores: new Map(), // artistLower -> delta (-100 .. +100); минус одного пресета лежит отдельно, в tasteByMood[…].artists
        dislikes: new Map(),     // artistLower -> сколько раз нажал «Не то» на его треках (лайк обнуляет)
        nearScores: new Map(),   // artistLower -> слабая поправка от похожих на него артистов (-20 .. +20)
        relatedUsed: new Set(),  // от каких похожих артистов уже брали треки в этой сессии
        blockedUris: new Map(),  // uri -> когда нажал «Не то»: такой трек волна больше не ставит
        explicitUris: new Set(), // треки, о которых ты уже сказал прямо (♥, «Больше такого», «Не то») — косвенные сигналы по ним не нужны
        playlistUris: new Set(), // добавленные в плейлист в этой сессии: слабый плюс уже засчитан, пропуск его не отменяет
        lastTrackUri: "",
        lastTrackStartMs: 0,
        lastTrackItem: null,     // { uri, artists, durationMs } — кто играл до смены трека
        pausedMs: 0,             // сколько текущий трек стоял на паузе (не считаем прослушанным)
        pausedSince: 0,
        likedAtStart: null,      // был ли трек в «Любимых», когда начался (null — неизвестно)
        refillInFlight: false,
        takeSpare: null,         // (n) => ещё n подходящих, но не проверенных треков текущей подборки
        startToken: 0,           // номер запуска волны (фоновая дочистка старого запуска не трогает новый)
        reloadToken: 0,          // номер мягкой перестройки после «Больше такого» / «Не то» (побеждает последняя)
        skipGuard: null,         // { from, uri, until, told } — после «Не то» новый трек несколько секунд нельзя пропустить
        pendingReplace: null,    // { anchorUri, uris } — свежая подборка, заменит треки после anchorUri
        bpmByUri: new Map(),      // uri -> BPM (для пульсации визуалайзера)
        statusText: "Настрой волну и жми на сферу",
    };

    // Строка под сферой: сообщение («Запомнил!…») или живой счётчик, который считается заново при каждом показе.
    // Сообщение держится до первой смены трека, но не меньше STATUS_HOLD_MS.
    const STATUS_HOLD_MS = 8000;
    let statusMessage = waveState.statusText;
    let statusAt = 0;
    let statusLive = false;
    Object.defineProperty(waveState, "statusText", {
        get: () => (statusLive ? liveStatus() : statusMessage),
        set: (text) => { statusMessage = text; statusAt = Date.now(); statusLive = false; },
        enumerable: true, configurable: true,
    });
    function liveStatus() {
        const ref = waveState.settings.expRef;
        const label = ref?.here ? `от «${ref.label}»` : (MOODS.find((m) => m.id === waveState.settings.mood) || MOODS[0]).label;
        const list = waveState.queuedUris;
        let idx = list.lastIndexOf(Spicetify.Player.data?.item?.uri || "");
        if (idx < 0) idx = list.lastIndexOf(waveState.lastTrackUri);
        const ahead = list.length - 1 - Math.max(0, idx);
        const parts = [];
        if (ahead > 0) parts.push(`впереди ${ahead} ${plural(ahead, "трек", "трека", "треков")}`);
        if (waveState.refillInFlight || ahead <= 0) parts.push("подбираю ещё…");
        return `Волна запущена • ${label} • ${parts.join(", ")}`;
    }

    // Окно волны — myWaveUi.js. Создаётся при первом открытии; пока закрыто, refreshWindow ничего не делает
    let waveWindow = null;
    const refreshWindow = () => waveWindow?.refresh();

    // ------------------------------------------------------------------
    // 1. Вспомогательные функции работы с треками и API Spotify 1.3.14
    // ------------------------------------------------------------------
    // Общие утилиты, поиск, аудио-данные и анализ — sfCore.js
    const Core = window.SFCore;
    const shuffleArray = (arr) => Core.utils.shuffle(arr);

    // Главный артист трека (uri + имя): нужен для похожих артистов, а в самих треках волны хранятся только имена
    const artistByTrack = new Map();
    function rememberArtist(t) {
        const a = Array.isArray(t?.artists) ? t.artists[0] : null;
        if (!a?.name || !String(a.uri || "").startsWith("spotify:artist:")) return;
        artistByTrack.set(t.uri, { uri: a.uri, name: a.name });
        if (artistByTrack.size > 20000) artistByTrack.delete(artistByTrack.keys().next().value);
    }
    function normalizeTrackRow(row) {
        const t = row?.track || row;
        if (!t?.uri || !t.uri.startsWith("spotify:track:")) return null;
        rememberArtist(t);
        const artists = Array.isArray(t.artists)
            ? t.artists.map((a) => a?.name).filter(Boolean)
            : [];
        const wf = row?.threeBandWaveform || null;
        const wm = Core.meta.waveformMetrics(wf);
        const energy = wm ? wm.energy : null;
        const bassRatio = wm ? wm.bassRatio : null;
        const highRatio = wm ? wm.highRatio : null;
        let durationMs = 0;
        if (typeof t.duration === "number") durationMs = t.duration;
        else if (typeof t.duration?.milliseconds === "number") durationMs = t.duration.milliseconds;

        return {
            uri: t.uri,
            name: String(t.name || "Без названия"),
            artists,
            artistLabel: artists.join(", "),
            durationMs,
            bpm: typeof row?.bpm === "number" && row.bpm > 0 ? Math.round(row.bpm) : 0,
            energy,
            bassRatio,
            highRatio,
            valence: null,
            danceability: null,
            acousticness: null,
            isInstrumental: null,
            vocalShare: null,
            isExplicit: t.isExplicit === true || row?.isExplicit === true,
            isPlayable: t.isPlayable !== false && row?.isPlayable !== false,
        };
    }

    // Жёсткие фильтры из «Тонкой настройки» (до ранжирования)
    function passesHardFilters(tr, settings) {
        if (!tr.isPlayable) return false;
        if (settings.familiarity === "strict" && isKnownTrack(tr.uri)) return false;
        if (settings.explicit === "clean" && tr.isExplicit) return false;
        if (settings.versions === "noSpeed" && SPEED_VERSION_RE.test(tr.name)) return false;
        if (settings.versions === "original" && isNonOriginalVersion(tr)) return false;
        // Правила авто-скипа: то, что всё равно пропустится, в волну не берём
        try { if (window.__sfAutoSkip?.shouldExclude?.(tr)) return false; } catch (_) {}
        return true;
    }

    // Порядок треков внутри пачки
    function orderBatch(picked, settings, prev = null) {
        if (picked.length < 3) return picked;
        if (settings.order === "smart" && superWave(settings)) return superWave(settings).sequence(picked, prev);
        if (settings.order === "shuffle") return shuffleArray(picked);
        if (settings.order !== "smooth") return picked;

        // Жадная цепочка: каждый следующий трек — ближайший по BPM/энергии к предыдущему
        const withBpm = picked.filter((t) => t.bpm > 0);
        const noBpm = picked.filter((t) => !(t.bpm > 0));
        if (withBpm.length < 3) return picked;
        const chain = [withBpm.shift()];
        while (withBpm.length) {
            const last = chain[chain.length - 1];
            let bestIdx = 0;
            let bestDist = Infinity;
            for (let i = 0; i < withBpm.length; i++) {
                const c = withBpm[i];
                const dE = last.energy !== null && c.energy !== null ? Math.abs(last.energy - c.energy) * 40 : 0;
                const d = Math.abs(last.bpm - c.bpm) + dE;
                if (d < bestDist) {
                    bestDist = d;
                    bestIdx = i;
                }
            }
            chain.push(withBpm.splice(bestIdx, 1)[0]);
        }
        return chain.concat(noBpm);
    }

    // ---- Долгая память: история из «Моей статистики» (listeningStats.js) ----
    const DAY_MS = 86400000;
    const HISTORY_TTL_MS = 10 * 60 * 1000;
    const HISTORY_WAIT_MS = 1500; // дольше старт волны не держим — история подъедет к следующей пачке
    const FAVORITE_PLAYS = 3;     // столько прослушиваний — трек «знакомый», даже без лайка
    let heard = { tracks: new Map(), artists: new Map() };
    let heardAt = 0;
    let heardLoad = null;
    function resetHistory() {
        heard = { tracks: new Map(), artists: new Map() };
        heardAt = 0;
        heardLoad = null;
    }
    function loadHistory() {
        // «Только эта сессия» — прошлые прослушивания тоже не учитываем
        if (waveState.settings.tasteMemory === "off" || typeof window.__sfStats?.taste !== "function") return Promise.resolve();
        if (heardAt && Date.now() - heardAt < HISTORY_TTL_MS) return Promise.resolve();
        if (!heardLoad) {
            const load = window.__sfStats.taste({ affinityFrom: waveState.settings.historyFrom || 0 })
                .then((res) => {
                    if (heardLoad !== load) return; // пока грузили, память сбросили
                    if (res?.tracks && res?.artists) heard = res;
                    heardAt = Date.now();
                })
                .catch((err) => console.warn("[MyWave] listening history failed:", err))
                .finally(() => { if (heardLoad === load) heardLoad = null; });
            heardLoad = load;
        }
        return Promise.race([heardLoad, new Promise((r) => setTimeout(r, HISTORY_WAIT_MS))]);
    }
    // Для «Незнакомого» и «Только нового» трек, который ты уже слышал, — не новый
    function isHeardBefore(uri, settings) {
        const h = heard.tracks.get(uri);
        if (!h) return false;
        if (settings.familiarity === "strict") return true;
        return h.heard >= 2 || Date.now() - h.lastTs < 30 * DAY_MS;
    }
    // Чаще пропускаешь, чем слушаешь, или нажал «Не то»
    function isRejectedTrack(uri) {
        if (waveState.blockedUris.has(uri)) return true;
        const h = heard.tracks.get(uri);
        return Boolean(h && h.skips >= 2 && h.skips > h.plays);
    }
    // Недавно звучал — ниже в рейтинге, чтобы волна не ходила по кругу; любимые артисты — выше
    function historyScore(tr, settings) {
        let score = 0;
        const h = heard.tracks.get(tr.uri);
        if (h) {
            const favorite = settings.familiarity === "familiar"; // «Любимое» и должно повторяться, но не каждый день
            const days = (Date.now() - h.lastTs) / DAY_MS;
            if (days < 1) score -= favorite ? 45 : 60;
            else if (days < 3) score -= favorite ? 15 : 35;
            else if (days < 7) score -= favorite ? 0 : 20;
            if (h.skips) score -= Math.min(30, 15 * h.skips * Math.pow(0.5, (Date.now() - h.lastSkipTs) / DAY_MS / 30));
            if (favorite) score += Math.min(15, h.plays * 3);
        }
        return score;
    }
    // Плюс ограничен: иначе один-два самых любимых артиста (или трек с тремя любимыми сразу) всегда выигрывают
    // у остальных любимых, и волна ходит по кругу. Минус не ограничен.
    const ARTIST_BONUS_MAX = 30;
    function artistTaste(artists, settings) {
        let own = 0, history = 0;
        const local = moodTaste(tasteKey(settings)).artists;
        for (const a of artists) {
            own += (waveState.artistScores.get(a.toLowerCase()) || 0) + (local.get(a.toLowerCase()) || 0);
            history += heard.artists.get(a.toLowerCase()) || 0;
        }
        if (settings.source === "none") history = 0;
        return Math.min(ARTIST_BONUS_MAX, own + Math.max(-30, Math.min(30, history)) + nearTaste(artists));
    }

    function rememberKnownArtists(tr) {
        for (const a of tr.artists) waveState.knownArtists.add(a.toLowerCase());
    }
    // «Знакомый» трек: в лайках, в целевом плейлисте или ты его часто слушаешь
    function isKnownTrack(uri) {
        return waveState.knownLibraryUris.has(uri) || waveState.inTargetUris.has(uri)
            || (heard.tracks.get(uri)?.plays || 0) >= FAVORITE_PLAYS;
    }

    // Все «Любимые треки», а не только свежие: нужны и «Любимому», и «Только новому»
    const LIBRARY_TTL_MS = 10 * 60 * 1000;
    const LIBRARY_PAGE = 500;
    const LIBRARY_MAX = 10000;
    let libraryRows = [];
    let libraryAt = 0;
    let libraryLoad = null;
    let libraryFirst = []; // первая страница лайков: полная медиатека грузится секунды, а волна стартует раньше
    const likedRows = () => (libraryRows.length ? libraryRows : libraryFirst);
    function fetchFullLibrary() {
        if (libraryAt && Date.now() - libraryAt < LIBRARY_TTL_MS) return Promise.resolve(libraryRows);
        if (libraryLoad) return libraryLoad;
        libraryLoad = (async () => {
            const api = Spicetify.Platform.LibraryAPI;
            if (!api?.getTracks) return libraryRows;
            const rows = [];
            const seen = new Set();
            try {
                for (let offset = 0; offset < LIBRARY_MAX;) {
                    const page = await api.getTracks({ offset, limit: LIBRARY_PAGE });
                    const items = Array.isArray(page?.items) ? page.items : [];
                    const before = seen.size;
                    for (const it of items) {
                        const tr = normalizeTrackRow(it);
                        if (!tr || seen.has(tr.uri)) continue;
                        seen.add(tr.uri);
                        rows.push(tr);
                        waveState.knownLibraryUris.add(tr.uri);
                        rememberKnownArtists(tr);
                    }
                    offset += items.length;
                    const total = Number(page?.totalLength ?? page?.unfilteredTotalLength);
                    if (seen.size === before) break; // страница пустая или повторилась
                    if (Number.isFinite(total) ? offset >= total : items.length < LIBRARY_PAGE) break;
                }
                libraryAt = Date.now();
            } catch (err) {
                console.warn("[MyWave] library load failed:", err);
            }
            if (rows.length) libraryRows = rows;
            return libraryRows;
        })().finally(() => { libraryLoad = null; });
        return libraryLoad;
    }

    // Быстро: вся медиатека, если она уже загружена, иначе первая страница (остальное догрузится в фоне)
    async function fetchLibraryTracks(limit = 120) {
        if (libraryAt && Date.now() - libraryAt < LIBRARY_TTL_MS) return libraryRows;
        const rows = [];
        try {
            if (Spicetify.Platform.LibraryAPI?.getTracks) {
                const res = await Spicetify.Platform.LibraryAPI.getTracks({ offset: 0, limit });
                for (const it of Array.isArray(res?.items) ? res.items : []) {
                    const tr = normalizeTrackRow(it);
                    if (!tr) continue;
                    rows.push(tr);
                    waveState.knownLibraryUris.add(tr.uri);
                    rememberKnownArtists(tr);
                }
                libraryFirst = rows;
                fetchFullLibrary();
            }
        } catch (_) {}
        return rows;
    }

    // Целевой плейлист (куда добавляет F7) целиком, свежие добавления — первыми.
    // Он может расти до тысяч треков, поэтому кэшируем; после добавления перечитываем (targetList.at = 0).
    const PLAYLIST_PAGE = 10000; // Spotify отдаёт весь плейлист одним запросом; если вдруг меньше — дочитаем
    const targetList = { uri: "", at: 0, rows: [], load: null };
    function targetPlaylistUri() {
        const uri = Spicetify.LocalStorage.get("sqa:targetPlaylistUri") || "";
        return uri.includes(":playlist:") ? uri : "";
    }
    function fetchTargetPlaylistTracks() {
        const uri = targetPlaylistUri();
        if (!uri) return Promise.resolve([]);
        if (targetList.uri !== uri) Object.assign(targetList, { uri, at: 0, rows: [], load: null });
        if (targetList.at && Date.now() - targetList.at < LIBRARY_TTL_MS) return Promise.resolve(targetList.rows);
        if (targetList.load) return targetList.load;
        const load = (async () => {
            const rows = [];
            const seen = new Set();
            try {
                for (let offset = 0; ;) {
                    const page = await Spicetify.Platform.PlaylistAPI.getContents(uri, { offset, limit: PLAYLIST_PAGE });
                    const items = Array.isArray(page?.items) ? page.items : [];
                    const before = seen.size;
                    for (const it of items) {
                        const tr = normalizeTrackRow(it);
                        if (!tr || seen.has(tr.uri)) continue;
                        seen.add(tr.uri);
                        rows.push({ tr, added: Date.parse(it.addedAt) || 0, pos: rows.length });
                    }
                    offset += items.length;
                    if (seen.size === before || !(offset < Number(page?.totalLength))) break;
                }
            } catch (err) {
                console.warn("[MyWave] target playlist load failed:", err);
                return targetList.rows;
            }
            // По дате добавления, а если её нет — с конца: F7 дописывает в конец
            rows.sort((a, b) => b.added - a.added || b.pos - a.pos);
            const list = rows.map((r) => r.tr);
            if (targetList.uri !== uri) return list; // пока читали, выбрали другой плейлист
            targetList.rows = list;
            // Если за время чтения что-то добавили, at уже сброшен другим чтением — его и дождёмся
            if (targetList.load === load) targetList.at = Date.now();
            waveState.inTargetUris = seen;
            list.forEach(rememberKnownArtists);
            return list;
        })().finally(() => { if (targetList.load === load) targetList.load = null; });
        targetList.load = load;
        return load;
    }
    function targetPlaylistChanged() {
        targetList.at = 0;
        targetList.load = null;
    }

    // Из большого списка (свежие — первыми): все свежие и немного случайных старых
    function freshAndSome(rows, fresh, older) {
        return [...rows.slice(0, fresh), ...shuffleArray(rows.slice(fresh)).slice(0, older)];
    }
    // Поровну из каждого списка, чтобы плейлист на тысячи треков не вытеснил лайки
    function mixEvenly(lists, limit) {
        const queues = lists.map((l) => shuffleArray(l));
        const out = [];
        const seen = new Set();
        while (out.length < limit && queues.some((q) => q.length)) {
            for (const q of queues) {
                const tr = q.pop();
                if (!tr || seen.has(tr.uri) || out.length >= limit) continue;
                seen.add(tr.uri);
                out.push(tr);
            }
        }
        return out;
    }

    // То, что часто слушаешь, но мог и не лайкнуть
    function historyFavorites(limit = 60) {
        return Array.from(heard.tracks.values())
            .filter((h) => h.plays >= FAVORITE_PLAYS && h.plays > h.skips)
            .sort((a, b) => b.plays - a.plays)
            .slice(0, limit)
            .map((h) => normalizeTrackRow({ uri: h.uri, name: h.name, artists: h.artists.map((name) => ({ name })), duration: h.durationMs }))
            .filter(Boolean);
    }

    // Насколько трек не попадает в темп/энергию/позитив настроения: 0 — подходит
    function seedMisfit(tr, tg) {
        const out = (v, r, scale) => Math.min(3, (v < r[0] ? r[0] - v : v > r[1] ? v - r[1] : 0) / scale);
        let misfit = 0;
        if (tg.bpm) {
            const eb = effectiveBpm(tr, tg.bpm);
            misfit += eb > 0 ? out(eb, tg.bpm, 20) : 0.7;
        }
        if (tg.energy) misfit += tr.energy !== null ? out(tr.energy, tg.energy, 0.15) : 0.7;
        if (tg.valence) misfit += tr.valence !== null ? out(tr.valence, tg.valence, 0.2) : 0.3;
        if (tg.prof.calmGenres && isRapTrack(tr)) misfit += 3; // радио от рэпа — это рэп, и весь он отсеется
        if (!vocalFits(tr, tg.vocal) || isWordy(tr, tg.vocal)) misfit += 3;
        if (againstVibe(tr, tg.vibe)) misfit += 1.5;
        return misfit;
    }

    const SUPER_SEEDS = 6;  // «Супер-волне» выбор побольше: худшее она отсеет сама
    const SEED_SAMPLE = 60; // из стольких случайных треков выбираем стартовые под настроение
    async function pickSeedUris(settings) {
        if (settings.source === "none") settings = { ...settings, source: "taste" }; // «Без привязки» сюда не доходит; на всякий случай — как «Мой вкус»
        const seeds = [];
        const currentUri = Spicetify.Player.data?.item?.uri || "";
        const hasCurrent = currentUri.startsWith("spotify:track:") && !waveState.blockedUris.has(currentUri);

        // Всегда учитываем свежие лайки текущей сессии волны
        for (const u of waveState.boostedSeeds.slice(-2)) {
            if (!seeds.includes(u)) seeds.push(u);
        }

        if (settings.source === "current" && hasCurrent) {
            fetchFullLibrary(); // в фоне: чтобы знать, что из радио тебе уже знакомо
            return [currentUri, ...seeds.filter((u) => u !== currentUri)];
        }

        // Если волна целиком от плейлиста — ждём его, иначе не держим старт дольше LIBRARY_WAIT_MS
        const targetReady = settings.source === "target"
            ? fetchTargetPlaylistTracks()
            : Promise.race([fetchTargetPlaylistTracks(), new Promise((r) => setTimeout(() => r(targetList.rows), LIBRARY_WAIT_MS))]);
        const [lib, target] = await Promise.all([fetchLibraryTracks(), targetReady]);
        const max = settings.source === "wide" ? 7 : superWave(settings) ? SUPER_SEEDS : 4;
        let pool = [];
        if (settings.source === "target") pool = freshAndSome(target, 100, 100);
        else if (settings.source === "liked") pool = lib;
        else if (settings.source === "fresh") pool = lib.slice(0, 25);
        else if (settings.source === "wide") pool = mixEvenly([lib, target], 400);
        else if (settings.source === "taste") {
            // Свежие лайки, немного старых, целевой плейлист и то, что реально слушаешь
            pool = [...freshAndSome(lib, 80, 60), ...freshAndSome(target, 80, 60), ...historyFavorites()];
        }
        if (settings.source === "wide" && hasCurrent && !seeds.includes(currentUri)) seeds.push(currentUri);

        const taken = new Set(seeds);
        const sample = [];
        for (const tr of shuffleArray(pool)) {
            if (sample.length >= SEED_SAMPLE) break;
            if (taken.has(tr.uri) || isRejectedTrack(tr.uri)) continue;
            taken.add(tr.uri);
            sample.push({ ...tr });
        }
        // «Мой вкус» иногда отталкивается и от текущего трека — если он подходит под настроение
        let current = null;
        if (settings.source === "taste" && hasCurrent && !seeds.includes(currentUri) && Math.random() < 0.65) {
            current = sample.find((t) => t.uri === currentUri) || normalizeTrackRow(Spicetify.Player.data.item);
            if (current && !sample.includes(current)) sample.push(current);
        }

        const tg = expTargets(settings);
        const targeted = Boolean(tg.bpm || tg.energy || tg.valence || tg.vocal !== "any" || VIBE_AXIS[tg.vibe]);
        const brain = superWave(settings);
        if ((targeted || brain) && sample.length) {
            await enrichFromCache(sample);
            calibrateWaveEnergy(sample);
        }
        const rank = (tr) => {
            const plays = heard.tracks.get(tr.uri)?.plays || 0;
            return (targeted ? seedMisfit(tr, tg) * 10 : 0) + Math.random() * 4 - Math.min(2, plays * 0.4);
        };
        if (current && (!targeted || seedMisfit(current, tg) <= 0.75)) seeds.push(current.uri);
        if (brain) {
            // «Супер-волна»: разные стороны вкуса и радио, которые раньше заходили
            const list = sample.filter((t) => t !== current && !seeds.includes(t.uri)).map((tr) => ({ tr, cost: rank(tr) }));
            const taken = seeds.map((u) => featureCache.get(u) || waveState.expTrackInfo?.get(u) || (current?.uri === u ? current : null)).filter(Boolean);
            seeds.push(...brain.pickSeeds(list, Math.max(0, max - seeds.length), taken).map((t) => t.uri));
        }
        const ranked = sample.filter((t) => t !== current).map((tr) => ({ tr, r: rank(tr) })).sort((a, b) => a.r - b.r);
        // Сначала разные артисты, чтобы радио не повторялось; потом — кто остался
        const artists = new Set();
        for (const unique of [true, false]) {
            for (const { tr } of ranked) {
                if (seeds.length >= max) break;
                const a = (tr.artists[0] || "").toLowerCase();
                if (seeds.includes(tr.uri) || (unique && a && artists.has(a))) continue;
                if (a) artists.add(a);
                seeds.push(tr.uri);
            }
        }

        if (seeds.length === 0 && hasCurrent) seeds.push(currentUri);
        return seeds.slice(0, max);
    }

    async function fetchRadioPlaylistForSeed(seedUri) {
        try {
            const url = `https://spclient.wg.spotify.com/inspiredby-mix/v2/seed_to_playlist/${encodeURIComponent(seedUri)}?response-format=json`;
            const resp = await Spicetify.CosmosAsync.get(url);
            const mediaUri = resp?.mediaItems?.[0]?.uri || "";
            if (!mediaUri) return [];

            let page;
            try {
                page = await Spicetify.Platform.PlaylistAPI.getContents(mediaUri, {
                    offset: 0,
                    limit: 55,
                    trackExtensions: [EXT.AUDIO_ATTRIBUTES_V2, EXT.THREEBAND_WAVEFORMS],
                });
            } catch (_) {
                page = await Spicetify.Platform.PlaylistAPI.getContents(mediaUri);
            }

            const items = Array.isArray(page?.items) ? page.items : [];
            const out = [];
            for (const row of items) {
                const tr = normalizeTrackRow(row);
                if (tr) out.push(tr);
            }
            return out;
        } catch (err) {
            console.warn("[MyWave] seed_to_playlist failed for", seedUri, err);
            return [];
        }
    }

    function scoreTrackForWave(tr, settings) {
        let score = 50 + Math.random() * 14 + axisScore(tr, settings);
        // Вкус по артистам: кнопки, сигналы, «Моя статистика» и похожие артисты
        score += artistTaste(tr.artists, settings);
        // Долгая память: повторы, пропуски и любимые артисты из «Моей статистики»
        score += historyScore(tr, settings);
        return score;
    }
    // Насколько трек попадает в выбранные настройки волны — без личного вкуса и случайности
    function axisScore(tr, settings) {
        let score = 0;
        const isKnown = isKnownTrack(tr.uri);

        // 1. Знакомое ↔ Незнакомое
        if (settings.familiarity === "discovery" || settings.familiarity === "strict") {
            if (isKnown) score -= 90;
            else score += 20;
        } else if (settings.familiarity === "familiar") {
            if (isKnown) score += 40;
        } else {
            if (!isKnown) score += 8;
        }

        // 2. Вайб / Настроение
        const e = tr.energy;
        const bpm = tr.bpm;
        const val = tr.valence;
        const bass = tr.bassRatio;

        if (settings.mood === "energy") {
            if (e !== null) score += (e - 0.5) * 45;
            if (bpm > 0) score += bpm >= 118 ? 16 : -10;
        } else if (settings.mood === "chill") {
            if (e !== null) score += (0.55 - e) * 48;
            if (bpm > 0) score += bpm <= 108 ? 15 : -12;
        } else if (settings.mood === "gaming") {
            if (e !== null) score += (e - 0.48) * 42;
            if (bpm > 0) score += bpm >= 122 ? 18 : -8;
            if (bass !== null && bass > 0.34) score += 14;
        } else if (settings.mood === "focus") {
            if (tr.isInstrumental === true) score += 32;
            else if (tr.isInstrumental === false) score -= 14;
            if (e !== null) score += e >= 0.2 && e <= 0.65 ? 14 : -10;
        } else if (settings.mood === "melancholy") {
            if (val !== null) score += (0.48 - val) * 50;
            if (e !== null) score += e <= 0.62 ? 14 : -10;
        } else if (settings.mood === "night") {
            if (e !== null) score += e >= 0.3 && e <= 0.72 ? 18 : -10;
            if (val !== null) score += (0.55 - val) * 30;
            if (bpm > 0) score += bpm >= 90 && bpm <= 128 ? 14 : -6;
        } else if (settings.mood === "rave") {
            if (e !== null) score += (e - 0.52) * 58;
            if (bpm > 0) score += bpm >= 132 ? 24 : -14;
            if (bass !== null && bass > 0.34) score += 18;
        }

        // 3. Вокал
        if (settings.vocal === "instrumental") {
            if (tr.isInstrumental === true) score += 45;
            else if (tr.isInstrumental === false) score -= 45;
        } else if (settings.vocal === "lessVocal") {
            if (tr.vocalShare !== null) score += 15 - 60 * Math.max(0, Math.min(0.7, tr.vocalShare) - 0.2); // немного голоса — тоже хорошо
            else if (tr.isInstrumental === true) score += 22;
            else if (tr.isInstrumental === false) score -= 8;
        } else if (settings.vocal === "vocal") {
            if (tr.isInstrumental === false) score += 25;
            else if (tr.isInstrumental === true) score -= 35;
        }

        // 4. Темп (BPM)
        if (bpm > 0) {
            if (settings.tempo === "verySlow") score += bpm < 80 ? 30 : bpm < 95 ? 0 : -20;
            else if (settings.tempo === "slow") score += bpm >= 80 && bpm < 100 ? 28 : -16;
            else if (settings.tempo === "mid") score += bpm >= 100 && bpm <= 130 ? 24 : -14;
            else if (settings.tempo === "fast") score += bpm > 130 && bpm <= 150 ? 28 : -16;
            else if (settings.tempo === "veryFast") score += bpm > 150 ? 30 : bpm > 138 ? 0 : -20;
        }

        // 5. Длительность
        const dur = tr.durationMs;
        if (dur > 0) {
            if (settings.duration === "short") score += dur <= 185000 ? 26 : -18;
            else if (settings.duration === "medium") score += dur >= 180000 && dur <= 270000 ? 22 : -14;
            else if (settings.duration === "long") score += dur >= 240000 ? 26 : -16;
            else if (settings.duration === "epic") score += dur >= 360000 ? 34 : dur >= 300000 ? 6 : -22;
        }

        // 6. Звучание (по волноформе и аудио-атрибутам, если они есть)
        const high = tr.highRatio;
        const ac = tr.acousticness;
        if (settings.sound === "bass" && bass !== null) {
            score += (bass - 0.3) * 70;
        } else if (settings.sound === "soft" && e !== null) {
            score += (0.58 - e) * 42;
        } else if (settings.sound === "bright" && high !== null) {
            score += (high - 0.28) * 80;
        } else if (settings.sound === "loud" && e !== null) {
            score += (e - 0.5) * 50;
        } else if (settings.sound === "acoustic") {
            if (ac !== null) score += (ac - 0.4) * 60;
            else if (bass !== null && e !== null) score += (0.32 - bass) * 40 + (0.55 - e) * 20;
        } else if (settings.sound === "electronic") {
            if (ac !== null) score += (0.3 - ac) * 50;
            else if (bass !== null) score += (bass - 0.3) * 40;
        }

        // 7. Вайб трека
        const dance = tr.danceability;
        if (settings.vibe === "happy") {
            if (val !== null) score += (val - 0.5) * 55;
        } else if (settings.vibe === "dark") {
            if (val !== null) score += (0.42 - val) * 55;
            if (e !== null) score += e >= 0.35 ? 6 : 0;
        } else if (settings.vibe === "dance") {
            if (dance !== null) score += (dance - 0.55) * 60;
            if (bpm > 0) score += bpm >= 110 && bpm <= 132 ? 12 : -6;
        } else if (settings.vibe === "calm") {
            if (e !== null) score += (0.45 - e) * 45;
            if (bpm > 0) score += bpm <= 105 ? 10 : -8;
        } else if (settings.vibe === "epic") {
            if (e !== null) score += (e - 0.55) * 35;
            if (dur > 0) score += dur >= 240000 ? 10 : -4;
            if (val !== null) score += val <= 0.5 ? 6 : -4;
        }

        return score;
    }

    async function buildWaveBatch(settings, desiredCount = 30, opts = {}) {
        const log = startBatchLog(settings, desiredCount, opts.why);
        try {
            return await buildWaveBatchExperimental(settings, desiredCount, { ...opts, log });
        } catch (err) {
            log.error = String(err?.message || err).slice(0, 120);
            throw err;
        } finally {
            log.ms = Date.now() - log.at;
            saveBatchLog();
        }
    }

    // ---- Журнал подборок: сколько треков было и на каком шаге отсеялось. Нужен отчёту («Собрать отчёт»), чтобы
    // по нему было видно, почему волна вдруг ставит одно и то же. На сам подбор не влияет.
    const BATCH_LOG_MAX = 60;
    let batchLog = null;
    let batchLogTimer = 0;
    function batchLogRows() {
        if (batchLog) return batchLog;
        try { batchLog = JSON.parse(Spicetify.LocalStorage.get(BATCH_LOG_KEY) || "[]"); } catch (_) {}
        if (!Array.isArray(batchLog)) batchLog = [];
        return batchLog;
    }
    function startBatchLog(settings, want, why = "подбор") {
        const row = { at: Date.now(), why, engine: settings.engine, set: [settings.mood, settings.familiarity, settings.source].join("/"), want, picked: "" };
        const rows = batchLogRows();
        rows.push(row);
        if (rows.length > BATCH_LOG_MAX) rows.splice(0, rows.length - BATCH_LOG_MAX);
        return row;
    }
    function saveBatchLog() {
        clearTimeout(batchLogTimer);
        batchLogTimer = setTimeout(() => {
            try { Spicetify.LocalStorage.set(BATCH_LOG_KEY, JSON.stringify(batchLogRows())); } catch (_) {}
        }, 1000);
    }
    const isOwnTrack = (t) => waveState.knownLibraryUris.has(t.uri) || waveState.inTargetUris.has(t.uri);
    const countOwn = (list) => [list.length, list.filter(isOwnTrack).length]; // [всего, из них из лайков и целевого плейлиста]
    function logPicked(log, tracks, mark = "") {
        if (!log || !tracks.length) return;
        log.picked += (log.picked ? "|" : "") + mark + tracks.map((t) => (isOwnTrack(t) ? "С" : isNewArtist(t) ? "н" : ".")).join("");
        saveBatchLog();
    }
    // Строки для отчёта, новые — последними
    function batchLogText() {
        const pad = (n) => String(n).padStart(2, "0");
        const own = (x) => (x ? `${x[0]} (своих ${x[1]})` : "—");
        const range = (r, digits) => r.map((x) => Number(x).toFixed(digits)).join("–");
        return batchLogRows().map((r) => {
            const d = new Date(r.at);
            const parts = [
                `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${r.why}`,
                `${r.engine}, ${r.set}, нужно ${r.want}`,
            ];
            if (r.radios) parts.push(`радио ${r.radios.join("+") || 0}, от похожих ${r.related}, жанры ${r.genre}`);
            if (r.found) parts.push(`кандидаты ${own(r.found)} → с громкостью ${own(r.loud)} → с темпом ${own(r.tempo)} → прошли ${own(r.passed)}`);
            if (r.reasons) parts.push(`отсеяно ${r.reasons}, уровень ${r.level}`);
            if (r.energy || r.bpm) parts.push(`фильтр${r.bpm ? ` темп ${range(r.bpm, 0)}` : ""}${r.energy ? ` энергия ${range(r.energy, 2)}` : ""}`);
            if (r.check) parts.push(`анализ: точных ${r.check[0]}, почти ${r.check[1]}, без проверки ${r.check[2]}, мимо ${r.check[3]}`);
            parts.push(r.error ? `ОШИБКА ${r.error}` : `взято ${r.picked || "0"}`, `${((r.ms || 0) / 1000).toFixed(1)} с`);
            return parts.join(" · ");
        });
    }

    // ==================================================================
    // ПОДБОР ВОЛНЫ (бывший режим «Experimental», теперь основной)
    // Как устроен:
    //  1. Аудио-данные запрашиваются в рабочем формате MetadataExtensionsAPI
    //     (как в Smart Splitter): fetch([uri, ...ext], …) → resp[uri][ext].
    //  2. Пул кандидатов расширяется жанровыми плейлистами под настроение,
    //     а не только радио от треков из библиотеки.
    //  3. Жёсткие фильтры по темпу/энергии (с учётом двойного темпа), с
    //     автоматическим ослаблением, если треков не хватает.
    //  4. «Похоже на…» — волна от выбранного трека или артиста.
    //  5. Ранние скипы в сессии сдвигают пороги темпа/энергии.
    // ==================================================================
    const EXP_EXT = Core.meta.EXT;

    // Профили настроений: диапазоны темпа/энергии/позитива и поисковые запросы жанровых плейлистов
    const MOOD_PROFILES = {
        mix: { bpm: null, energy: null, valence: null, terms: [] },
        energy: { bpm: [112, 185], energy: [0.6, 1], valence: null,
            terms: ["workout hits", "high energy", "electro house", "pop punk", "drum and bass", "power workout"] },
        chill: { bpm: [60, 112], energy: [0, 0.55], valence: null, calmGenres: true,
            terms: ["chill vibes", "lofi beats", "chillhop", "indie chill", "chill electronic", "bedroom pop"] },
        gaming: { bpm: [128, 200], energy: [0.68, 1], valence: null,
            terms: ["ultrakill", "geometry dash", "breakcore", "phonk", "dubstep", "drum and bass", "hardstyle", "industrial metal", "gaming music", "electro house"] },
        focus: { bpm: [70, 128], energy: [0.15, 0.62], valence: null, instrumental: true,
            terms: ["deep focus", "instrumental study", "ambient electronic", "post-rock", "focus flow", "minimal electronic"] },
        melancholy: { bpm: null, energy: [0, 0.62], valence: [0, 0.42],
            terms: ["sad indie", "melancholic", "slowcore", "sad songs", "dark folk", "sad piano"] },
        night: { bpm: [80, 132], energy: [0.3, 0.75], valence: [0, 0.6],
            terms: ["night drive", "synthwave", "dream pop", "darkwave", "late night vibes", "chillwave"] },
        rave: { bpm: [134, 210], energy: [0.75, 1], valence: null,
            terms: ["rave", "hard techno", "hardstyle", "drum and bass", "gabber", "breakcore", "frenchcore"] },
    };

    // «Чилл» (calmGenres): темп и громкость у рэп-хита бывают как у лоу-фая, поэтому смотрим ещё и на жанры Spotify.
    // Рэпу здесь не место, если лоу-фай/эмбиент в треке не выражен примерно так же сильно (у инструментальных битов
    // часто есть и то, и другое). Поп- и танцевальные хиты, где спокойные метки слабее, — в конец списка
    const RAP_TAG = /\b(rap|trap|hip hop|crunk|drill|grime|phonk)\b/;
    const CALM_GENRE_TAG = /^(chill beats|lo-?fi.*|chillhop|chillwave|downtempo|ambient|trip hop)$/;
    const CALM_TAG = /^(chill|calm|relaxing|soothing|peaceful|tranquil|quiet|mellow|gentle|cozy)$/;
    const HIT_TAG = /^(pop|dance|dance pop|club|edm|reggaeton|latin pop|metal|punk|hard rock)$/;
    const tagWeight = (tr, re) => (tr.tags || []).reduce((max, t) => (re.test(t.text) ? Math.max(max, t.weight) : max), 0);
    function isRapTrack(tr) {
        const rap = tagWeight(tr, RAP_TAG);
        return rap > 0 && rap > tagWeight(tr, CALM_GENRE_TAG) + 0.1;
    }
    function isHitTrack(tr) {
        return tagWeight(tr, HIT_TAG) >= Math.max(tagWeight(tr, CALM_GENRE_TAG), tagWeight(tr, CALM_TAG)) + 0.2;
    }

    // Настроение, танцевальность и «живость»: своих чисел для них Spotify больше не присылает, поэтому считаем
    // по меткам: 0.5 — поровну, ближе к 1 — перевешивает первое, ближе к 0 — второе, null — меток нет
    const HAPPY_TAG = /^(happy|upbeat|funny|happy hardcore|bubblegum pop)$/;
    const SAD_TAG = /^(sad|melancholy|dark|spooky|angst|angry|moody)$/;
    const DANCE_TAG = /^(dance|dance pop|club|disco|edm|house|.* house|techno|reggaeton|dancehall|afrobeats)$/;
    const STILL_TAG = /^(calm|relaxing|soothing|peaceful|tranquil|quiet|gentle|slow|ambient|lullaby)$/;
    const LIVE_TAG = /^(acoustic|singer-songwriter|folk|.* folk|folk (rock|pop)|classical|classical piano|orchestral|symphony|jazz|smooth jazz|bossa nova|bluegrass|country|americana|a cappella)$/;
    const SYNTH_TAG = /^(electronic|electronica|electro|electropop|edm|house|.* house|techno|minimal techno|trance|dubstep|drum and bass|synthwave|synthpop|hardstyle|happy hardcore|chillstep)$/;
    function tagBalance(tr, plus, minus) {
        const a = tagWeight(tr, plus), b = tagWeight(tr, minus);
        return a || b ? 0.5 + (a - b) / 2 : null;
    }
    // Вайб, которому трек прямо противоречит: грустный — «Весёлому» (злой и тёмный лишь теряет очки: «Энергия» тоже
    // «Весёлая», а бодрое часто злое), весёлый — «Мрачному», спокойный — «Танцевальному»
    const VIBE_AXIS = {
        happy: (tr) => tagWeight(tr, /^(sad|melancholy)$/) > tagWeight(tr, HAPPY_TAG),
        dark: (tr) => tr.valence !== null && tr.valence > 0.65,
        dance: (tr) => tr.danceability !== null && tr.danceability < 0.35,
    };
    const againstVibe = (tr, vibe) => Boolean(VIBE_AXIS[vibe]?.(tr));

    // Вокал. Доля времени с голосом: у инструментала — до 5% (сэмплы, вздохи), в обычной песне — около половины
    const WORDLESS_SHARE = 0.05;
    const SUNG_SHARE = 0.12;
    const WORDY_SHARE = 0.35;
    function vocalFits(tr, vocal) {
        if (vocal === "instrumental") return tr.isInstrumental !== false;
        if (vocal === "vocal") return tr.isInstrumental !== true;
        return true;
    }
    const isWordy = (tr, vocal) => vocal === "lessVocal" && tr.vocalShare !== null && tr.vocalShare > WORDY_SHARE;

    // «Быстрый/медленный» — открытые диапазоны: «Быстрый» = от 130 и выше
    const TEMPO_RANGES = {
        verySlow: [0, 80],
        slow: [0, 100],
        mid: [100, 130],
        fast: [130, 240],
        veryFast: [150, 240],
    };

    // Сдвиги порогов от ранних скипов в текущей сессии
    // ---- Память вкуса: отдельно для каждого настроения/пресета (лайк в «Чилле» не тянет «Рейв») ----
    const BLOCK_DAYS = 180;  // столько дней не ставим трек после «Не то»
    const NOTICEABLE = 15;   // слабые косвенные сигналы в карточке «Память вкуса» не считаем
    const tasteByMood = {};
    // У «Волны отсюда» своя память настроек: она не подмешивает прошлые лайки «Микса» и не портит их
    const tasteKey = (settings) => (settings?.expRef?.here ? "here" : settings?.mood) || "mix";
    function moodTaste(mood) {
        const m = mood || tasteKey(waveState.settings);
        if (!tasteByMood[m]) tasteByMood[m] = { bpmShift: 0, energyShift: 0, valenceShift: 0, liked: [], disliked: [], seeds: [], artists: new Map(), loved: new Map() };
        return tasteByMood[m];
    }
    // Самая низкая оценка артиста: общая вместе с минусом того пресета, где он не подошёл сильнее всего
    function worstScore(key) {
        const local = Object.values(tasteByMood).map((t) => t.artists.get(key) || 0);
        return (waveState.artistScores.get(key) || 0) + Math.min(0, ...local);
    }
    const expTuning = { skips: [] };
    for (const key of ["bpmShift", "energyShift", "valenceShift", "liked", "disliked"]) {
        Object.defineProperty(expTuning, key, {
            get: () => moodTaste()[key],
            set: (v) => { moodTaste()[key] = v; scheduleTasteSave(); },
        });
    }
    // Лайкнутые треки как семена — тоже по настроению
    Object.defineProperty(waveState, "boostedSeeds", { get: () => moodTaste().seeds, configurable: true });

    let tasteSaveTimer = 0;
    function scheduleTasteSave() {
        clearTimeout(tasteSaveTimer);
        tasteSaveTimer = setTimeout(saveTaste, 300);
    }
    // Старое потихоньку забывается: −3% в день. tasteAt — до какого момента уже посчитано,
    // поэтому частые сохранения и перезапуски ничего не «замораживают».
    let tasteAt = Date.now();
    function decayTaste(now = Date.now()) {
        const days = (now - tasteAt) / DAY_MS;
        if (days < 0) tasteAt = now; // часы перевели назад
        if (days < 1 / 24) return;
        const decay = Math.pow(0.97, days);
        for (const scores of [waveState.artistScores, waveState.nearScores, ...Object.values(tasteByMood).flatMap((t) => [t.artists, t.loved])]) {
            for (const [k, v] of scores) {
                if (Math.abs(v * decay) < 1) scores.delete(k);
                else scores.set(k, v * decay);
            }
        }
        for (const t of Object.values(tasteByMood)) {
            t.bpmShift *= decay;
            t.energyShift *= decay;
            t.valenceShift *= decay;
        }
        for (const k of waveState.dislikes.keys()) if (worstScore(k) > -5) waveState.dislikes.delete(k);
        for (const [u, ts] of waveState.blockedUris) if (now - ts > BLOCK_DAYS * DAY_MS) waveState.blockedUris.delete(u);
        tasteAt = now;
    }
    function saveTaste() {
        if (waveState.settings.tasteMemory === "off") return;
        try {
            decayTaste();
            const strongest = (scores) => Array.from(scores.entries()).filter(([, v]) => Math.abs(v) >= 1)
                .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 400).map(([k, v]) => [k, Number(v.toFixed(4))]);
            const moods = {};
            for (const [m, t] of Object.entries(tasteByMood)) {
                moods[m] = {
                    bpmShift: t.bpmShift, energyShift: t.energyShift, valenceShift: t.valenceShift,
                    liked: t.liked.slice(-6), disliked: t.disliked.slice(-6), seeds: t.seeds.slice(-10), artists: strongest(t.artists), loved: strongest(t.loved),
                };
            }
            const artists = strongest(waveState.artistScores);
            const near = strongest(waveState.nearScores);
            const blocked = Array.from(waveState.blockedUris.entries()).slice(-500);
            Spicetify.LocalStorage.set(TASTE_KEY, JSON.stringify({ v: 1, tempoRule: 2, savedAt: tasteAt, artists, near, dislikes: Array.from(waveState.dislikes.entries()).slice(-400), moods, blocked }));
        } catch (_) {}
    }
    function loadTaste() {
        if (waveState.settings.tasteMemory === "off") return;
        try {
            const d = JSON.parse(Spicetify.LocalStorage.get(TASTE_KEY) || "null");
            if (!d || d.v !== 1) return;
            for (const [k, v] of d.artists || []) if (Number.isFinite(v)) waveState.artistScores.set(k, v);
            for (const [k, v] of d.near || []) if (Number.isFinite(v)) waveState.nearScores.set(k, v);
            if (Array.isArray(d.dislikes)) {
                for (const [k, n] of d.dislikes) if (Number.isFinite(n)) waveState.dislikes.set(k, n);
            } else softenOldDislikes();
            for (const [u, ts] of d.blocked || []) if (typeof u === "string" && Number.isFinite(ts)) waveState.blockedUris.set(u, ts);
            for (const [m, t] of Object.entries(d.moods || {})) {
                const cur = moodTaste(m);
                // Сдвиг темпа до 1.7.3 копился с ошибкой (см. tempoSpan) — один раз начинаем его заново
                cur.bpmShift = d.tempoRule === 2 ? Number(t.bpmShift) || 0 : 0;
                cur.energyShift = Number(t.energyShift) || 0;
                cur.valenceShift = Number(t.valenceShift) || 0;
                cur.liked = Array.isArray(t.liked) ? t.liked : [];
                cur.disliked = Array.isArray(t.disliked) ? t.disliked : [];
                cur.seeds = Array.isArray(t.seeds) ? t.seeds.filter((u) => typeof u === "string") : [];
                for (const [k, v] of Array.isArray(t.artists) ? t.artists : []) if (Number.isFinite(v)) cur.artists.set(k, v);
                for (const [k, v] of Array.isArray(t.loved) ? t.loved : []) if (Number.isFinite(v)) cur.loved.set(k, v);
            }
            tasteAt = Number(d.savedAt) || Date.now();
            decayTaste();
        } catch (_) {}
    }
    // До 1.7.1 одно «Не то» давало −60 каждому артисту трека и сразу минус всем похожим. Приводим накопленное
    // к новым шагам: одно «Не то» ≈ −20, два ≈ −50. Слабые минусы за пропуски не трогаем.
    function softenOldDislikes() {
        for (const [k, v] of waveState.artistScores) {
            if (v > -41) continue; // пропуски опускают не ниже −40
            const twice = v <= -75;
            waveState.artistScores.set(k, twice ? v / 2 : v / 3);
            waveState.dislikes.set(k, twice ? 2 : 1);
        }
        for (const [k, v] of waveState.nearScores) if (v < 0) waveState.nearScores.delete(k);
    }
    function forgetTaste() {
        for (const k of Object.keys(tasteByMood)) delete tasteByMood[k];
        waveState.artistScores.clear();
        waveState.nearScores.clear();
        waveState.dislikes.clear();
        nearGiven.clear();
        tasteEpoch++;
        waveState.blockedUris.clear();
        waveState.explicitUris.clear();
        waveState.playlistUris.clear();
        expTuning.skips = [];
        // Историю в «Моей статистике» не стираем, но вкус по ней считаем заново с этого момента
        waveState.settings.historyFrom = Date.now();
        saveSettings(waveState.settings);
        resetHistory();
        clearTimeout(brainSaveTimer);
        brainInstance = null;
        radioMemory.clear();
        radioVersion++;
        try { Spicetify.LocalStorage.set(TASTE_KEY, ""); Spicetify.LocalStorage.set(BRAIN_KEY, ""); } catch (_) {}
    }
    function tasteSummary() {
        let liked = 0, disliked = 0, tuned = 0;
        for (const t of Object.values(tasteByMood)) {
            liked += t.liked.length || t.seeds.length;
            disliked += t.disliked.length;
            if (t.bpmShift || t.energyShift || t.valenceShift) tuned++;
        }
        const names = new Set(waveState.artistScores.keys());
        for (const t of Object.values(tasteByMood)) for (const k of t.artists.keys()) names.add(k);
        const down = Array.from(names).filter((k) => worstScore(k) <= -NOTICEABLE).length;
        return { liked, disliked, tuned, up: Array.from(waveState.artistScores.values()).filter((v) => v >= NOTICEABLE).length, down, near: waveState.nearScores.size, history: heard.tracks.size };
    }
    loadTaste();

    // ---- «Супер-волна» (waveBrain.js): подбор, который учится. Без файла или с «Обычным» работает прежний ----
    let brainInstance = null;
    function superWave(settings = waveState.settings) {
        if ((settings.engine !== "super" && settings.engine !== "compare") || !window.SFWaveBrain) return null;
        if (!brainInstance) {
            brainInstance = window.SFWaveBrain.create();
            if (waveState.settings.tasteMemory !== "off") {
                try { brainInstance.restore(JSON.parse(Spicetify.LocalStorage.get(BRAIN_KEY) || "null")); } catch (_) {}
            }
        }
        return brainInstance;
    }
    let brainSaveTimer = 0;
    function saveBrain() {
        clearTimeout(brainSaveTimer);
        if (!brainInstance || waveState.settings.tasteMemory === "off") return;
        try { Spicetify.LocalStorage.set(BRAIN_KEY, JSON.stringify(brainInstance.dump())); } catch (_) {}
    }
    // ---- Пресеты «Супер-волны» ----
    // «Микс» — про твой вкус. Остальные пресеты — про настроение: отталкиваются от жанровых плейлистов и от того, что
    // зашло в этом же пресете, а лайки и целевой плейлист только подсказывают знакомых артистов. Выбрал базу вкуса,
    // «Любимое» или «Похоже на…» сам — волна слушается. withLibrary — запасной ход: плейлисты Spotify не нашлись
    const isPresetMood = (settings) => (settings.mood || "mix") !== "mix" && !settings.expRef;
    function presetWave(settings) {
        return isPresetMood(settings) && settings.source === "taste" && settings.familiarity !== "familiar"
            && !settings.withLibrary && Boolean(superWave(settings));
    }
    const PRESET_GUESTS = 1 / 5;    // не больше стольких мест — знакомым артистам, которых этот пресет ещё не проверил
    const PRESET_NEW = 0.4;         // доля новых артистов против «Микса»
    const PRESET_SEEDS = 5;         // от скольких удачных треков пресета берём радио
    const PRESET_PROVEN = 8;        // с такой оценкой в пресете артист здесь уже свой: сохранил трек или дважды дослушал
    const PRESET_LOVE_FULL = 15;    // с такой оценкой артист в пресете любимый
    const PRESET_HINT = 0.8;        // насколько любовь к артисту в целом помогает ему в пресете
    // Оценка артиста внутри пресета: минус, поставленный здесь, и общий минус. Общий плюс не считаем — это про «Микс»
    const presetMinus = (artists, settings) => artists.reduce((sum, a) => sum + (moodTaste(tasteKey(settings)).artists.get(a.toLowerCase()) || 0)
        + Math.min(0, waveState.artistScores.get(a.toLowerCase()) || 0), 0);
    const presetLove = (artists, settings) => Math.max(0, ...artists.map((a) => moodTaste(tasteKey(settings)).loved.get(a.toLowerCase()) || 0));
    function isGuest(tr, settings) {
        return (isKnownTrack(tr.uri) || tr.artists.some((a) => waveState.knownArtists.has(a.toLowerCase())))
            && presetLove(tr.artists, settings) < PRESET_PROVEN;
    }
    // Из какого пресета трек. Не из волны — «Микс»: лайк посреди чужого альбома ничего не говорит о «Чилле»
    function waveMoodOf(uri) {
        const mood = waveState.expTrackInfo?.get(uri)?.waveMood;
        if (mood) return mood;
        return waveState.contextUris.includes(uri) || waveState.queuedUris.includes(uri) ? tasteKey(waveState.settings) : "";
    }
    function trackByUri(uri) {
        const h = heard.tracks.get(uri);
        return featureCache.get(uri) || waveState.expTrackInfo?.get(uri)
            || normalizeTrackRow({ uri, name: h?.name || "", artists: (h?.artists || []).map((name) => ({ name })), duration: h?.durationMs });
    }
    // Отправные точки пресета — то, что здесь зашло. Пока ничего не зашло, хватит жанровых плейлистов
    async function pickPresetSeeds(settings, brain) {
        const mood = tasteKey(settings);
        const hits = new Map(moodTaste(mood).seeds.map((u) => [u, 2]));
        for (const e of brain.remembered(mood, { own: true })) if (e.y > 0) hits.set(e.uri, e.strong ? 2 : 1);
        const list = shuffleArray(Array.from(hits).filter(([u]) => !isRejectedTrack(u))).sort((a, b) => b[1] - a[1]).slice(0, SEED_SAMPLE)
            .map(([u, w]) => ({ tr: trackByUri(u), w })).filter((x) => x.tr).map((x) => ({ ...x, tr: { ...x.tr } }));
        if (!list.length) return [];
        await enrichFromCache(list.map((x) => x.tr));
        calibrateWaveEnergy(list.map((x) => x.tr));
        const tg = expTargets(settings);
        return brain.pickSeeds(list.map(({ tr, w }) => ({ tr, cost: seedMisfit(tr, tg) * 10 + Math.random() * 6 - 3 * w })), PRESET_SEEDS, [], mood).map((t) => t.uri);
    }

    // Знакомые артисты под настроение: из библиотеки берём подходящие треки, из их радио — только твоих же артистов.
    // Остальное из этих радио не берём: иначе лайки снова вели бы весь пресет
    const GUEST_SAMPLE = 150;
    const GUEST_RADIOS = 3;
    async function fetchPresetGuests(settings) {
        const sample = mixEvenly([likedRows(), targetList.rows], GUEST_SAMPLE).filter((t) => !isRejectedTrack(t.uri)).map((t) => ({ ...t }));
        await enrichFromCache(sample);
        calibrateWaveEnergy(sample);
        const tg = expTargets(settings);
        const fits = shuffleArray(sample.filter((t) => expPasses(t, tg, 0) && seedMisfit(t, tg) < 0.5));
        const radios = await Promise.all(fits.slice(0, GUEST_RADIOS).map((t) => fetchRadioPlaylistForSeed(t.uri)));
        return fits.concat(radios.flat().filter((t) => t.artists.some((a) => waveState.knownArtists.has(a.toLowerCase()))));
    }

    // Реакция на трек. Возвращает true, если настроение сменилось и треки впереди пора пересобрать
    function brainLearn(uri, kind) {
        const brain = superWave();
        if (!brain || !uri) return false;
        const mood = waveMoodOf(uri) || "mix";
        const tr = waveState.expTrackInfo?.get(uri) || featureCache.get(uri) || { uri, artists: trackArtists(uri) };
        brain.learn(tr, kind, mood);
        // energy у сыгравшего — место в его подборке; следующей нужна сырая громкость, место она посчитает сама
        if (!featureCache.has(uri) && (tr.tags || tr.bpm > 0)) featureCache.set(uri, { ...tr, energy: tr.energySrc === "wave" ? tr.waveEnergy : tr.energy });
        clearTimeout(brainSaveTimer);
        brainSaveTimer = setTimeout(saveBrain, 300);
        return kind === "skip" && brain.sessionTurned(mood);
    }

    // Жанры и звук твоих треков: за ними ходим один раз за запуск Spotify, а не на каждую подборку
    const FEATURE_CACHE_MAX = 6000;
    const featureCache = new Map(); // uri -> трек с данными (tags, waveEnergy, bpm…)
    const FEATURE_FIELDS = ["bpm", "energy", "energySrc", "waveEnergy", "bassRatio", "highRatio", "valence", "danceability", "acousticness", "isInstrumental", "vocalShare", "tags"];
    async function enrichFromCache(tracks) {
        const missing = tracks.filter((t) => !featureCache.has(t.uri));
        const asked = new Set(missing);
        try { if (missing.length) await expEnrichTracks(missing); } catch (_) {}
        for (const t of missing) if (t.tags || t.waveEnergy !== undefined || t.bpm > 0) featureCache.set(t.uri, { ...t });
        while (featureCache.size > FEATURE_CACHE_MAX) featureCache.delete(featureCache.keys().next().value);
        for (const t of tracks) {
            const f = featureCache.get(t.uri);
            if (f && !asked.has(t)) for (const k of FEATURE_FIELDS) if (f[k] !== undefined) t[k] = f[k];
        }
    }

    // Сколько треков артиста у тебя в лайках и целевом плейлисте: десять лайков одному артисту — это любовь
    let artistCounts = { key: "", map: new Map() };
    function likedArtistCounts() {
        const key = `${likedRows().length}|${libraryAt}|${targetList.uri}|${targetList.at}`;
        if (artistCounts.key !== key) {
            const map = new Map();
            // Плейлист весит столько же: чуть меньше — и в «Любимом» лайки вытесняют его целиком
            for (const tr of new Map([...likedRows(), ...targetList.rows].map((t) => [t.uri, t])).values()) for (const a of tr.artists) map.set(a.toLowerCase(), (map.get(a.toLowerCase()) || 0) + 1);
            artistCounts = { key, map };
        }
        return artistCounts.map;
    }
    // Любовь к артистам трека: 0…1 — лайки, прослушивания и твои отзывы вместе
    function artistLove(artists, settings) {
        const counts = settings.source === "none" ? null : likedArtistCounts();
        const likes = counts ? Math.max(0, ...artists.map((a) => counts.get(a.toLowerCase()) || 0)) : 0;
        if (presetWave(settings)) return Math.min(1, presetLove(artists, settings) / PRESET_LOVE_FULL + PRESET_HINT * Math.min(1, 0.25 * Math.log2(1 + likes)));
        return Math.min(1, Math.max(0, artistTaste(artists, settings)) / ARTIST_BONUS_MAX + 0.25 * Math.log2(1 + likes));
    }
    // Кто с кем попадается в радио за этот запуск: от чего радио -> артисты каждого трека. Сами треки старых радио в
    // подборку не возвращаем: на симуляторе это ничего не дало, а собиралась она вдвое дольше
    const RADIO_MEMORY = 30;
    const radioMemory = new Map();
    let circles = { key: "", map: new Map() };
    let radioVersion = 0;
    function rememberRadios(lists, keys) {
        lists.forEach((list, i) => {
            if (list.length < 5) return;
            radioMemory.delete(keys[i]);
            radioMemory.set(keys[i], list.map((t) => t.artists));
            radioVersion++;
        });
        while (radioMemory.size > RADIO_MEMORY) radioMemory.delete(radioMemory.keys().next().value);
    }
    // Круг артиста: в радио с какими артистами он попадается. Радио, где много твоих любимых, — твоё, и незнакомые
    // из него подходят чаще. Одно радио может ошибиться, несколько — вряд ли. Считаем заново, когда догрузилась
    // медиатека или прибавилось радио: иначе первая подборка запомнила бы, что любимых артистов у тебя нет
    function artistCircles(settings) {
        likedArtistCounts();
        const key = `${artistCounts.key}|${radioVersion}|${settings.source === "none"}|${presetWave(settings)}|${tasteKey(settings)}`;
        if (circles.key === key) return circles.map;
        const map = new Map();
        for (const tracks of radioMemory.values()) {
            const love = tracks.map((artists) => artistLove(artists, settings));
            const total = love.reduce((a, x) => a + x, 0);
            tracks.forEach((artists, i) => {
                const q = (total - love[i]) / (tracks.length - 1); // себя не считаем
                for (const a of artistKeys({ artists })) {
                    const c = map.get(a) || map.set(a, { sum: 0, n: 0 }).get(a);
                    c.sum += q;
                    c.n++;
                }
            });
        }
        circles = { key, map };
        return map;
    }
    function circleOf(tr, map) {
        const c = map.get(artistKeys(tr)[0]);
        return c ? (c.sum / c.n) * (0.7 + 0.3 * Math.min(1, c.n / 4)) : null;
    }

    // Карта вкуса: что нравится и как ты реагировал на остальное. Что именно — зависит от «Базы вкуса»
    const TASTE_CHUNK = 75;            // столько треков Spotify отдаёт одним запросом
    const REACTS_MAX = 160;
    const TASTE_WAIT_START_MS = 1200;  // старт волны дольше не держим: хватит того, что успело, остальное — к следующей пачке
    const TASTE_WAIT_REFILL_MS = 6000;
    const tasteSample = { key: "", at: 0, likes: [] };
    async function tasteExamples(settings, { brain, ref, seeds, radioLists, quick }) {
        const mood = tasteKey(settings);
        const preset = presetWave(settings); // только то, как ты слушал этот пресет
        const likes = new Map(), reacts = new Map();
        const add = (map, tr, w, y) => { if (tr && (map.get(tr.uri)?.w || 0) < w) map.set(tr.uri, { tr, w, y }); };
        const byUri = (uri) => featureCache.get(uri) || waveState.expTrackInfo?.get(uri) || normalizeTrackRow({ uri, name: heard.tracks.get(uri)?.name || "", artists: [] });
        if (ref) {
            // «Похоже на…» и «Волна отсюда»: образец — сам трек (или песни артиста), а не вся твоя медиатека
            if (ref.uri.startsWith("spotify:track:")) add(likes, { ...byUri(ref.uri), name: ref.label.split(" — ")[0] }, 2);
            else {
                const own = (radioLists[0] || []).filter((t) => artistByTrack.get(t.uri)?.uri === ref.uri);
                for (const t of (own.length ? own : radioLists[0] || []).slice(0, 12)) add(likes, t, 1);
            }
        } else if (settings.source !== "none" && !preset) {
            const key = `${settings.source}|${targetPlaylistUri()}|${libraryRows.length > 0}`; // догрузилась медиатека — образцы берём из всей
            if (tasteSample.key !== key || Date.now() - tasteSample.at > LIBRARY_TTL_MS || !tasteSample.likes.length) {
                const target = settings.source === "liked" || settings.source === "fresh" ? [] : targetList.rows;
                const lib = settings.source === "target" ? [] : likedRows().length ? likedRows() : await fetchLibraryTracks();
                const list = [
                    ...lib.slice(0, settings.source === "fresh" ? 30 : 60).map((tr) => ({ tr, w: 1 })),
                    ...(settings.source === "fresh" ? [] : shuffleArray(lib.slice(60)).slice(0, 90)).map((tr) => ({ tr, w: 0.7 })),
                    ...freshAndSome(target, 40, settings.source === "target" ? 100 : 20).map((tr) => ({ tr, w: 0.7 })),
                ];
                Object.assign(tasteSample, { key, at: Date.now(), likes: list });
            }
            for (const { tr, w } of tasteSample.likes) if (!isRejectedTrack(tr.uri)) add(likes, tr, w);
            for (const tr of historyFavorites(50)) add(likes, tr, Math.min(1.6, 0.8 + 0.1 * (heard.tracks.get(tr.uri)?.plays || 0)));
        }
        if (preset) {
            const here = Array.from(heard.tracks.values()).filter((h) => h.moods?.[mood]).sort((a, b) => b.lastTs - a.lastTs).slice(0, REACTS_MAX);
            for (const h of here) {
                const [plays, skips] = h.moods[mood];
                add(reacts, trackByUri(h.uri), Math.min(1.5, 0.5 + 0.25 * (plays + skips)), (plays - skips) / (plays + skips));
            }
        } else if (settings.source !== "none" && !ref) {
            // «Моя статистика» помнит и дослушанное, и пропуски — карта полезна с первого запуска
            const played = Array.from(heard.tracks.values()).filter((h) => h.plays + h.skips > 0).sort((a, b) => b.lastTs - a.lastTs).slice(0, REACTS_MAX);
            for (const h of played) add(reacts, byUri(h.uri), Math.min(1.5, 0.5 + 0.25 * (h.plays + h.skips)), (h.plays - h.skips) / (h.plays + h.skips));
            for (const uri of Array.from(waveState.blockedUris.keys()).slice(-40)) add(reacts, byUri(uri), 0.4, -1); // из старой памяти: настроение неизвестно
        }
        for (const e of brain.remembered(mood, { own: preset })) {
            reacts.delete(e.uri); // свежий прямой ответ точнее общей статистики
            add(reacts, byUri(e.uri), e.w, e.y);
            if ((e.strong || preset) && e.y > 0) add(likes, byUri(e.uri), e.w); // у пресета лайков нет — хватит и дослушанного
            else if (e.strong) likes.delete(e.uri);
        }
        // Самые весомые и свежие реакции: прямые ответы, потом статистика (она идёт от новых к старым)
        const answers = Array.from(reacts.values()).sort((a, b) => b.w - a.w).slice(0, REACTS_MAX);
        const all = [...likes.values(), ...answers];
        // Порциями: если время вышло, пригодится то, что уже загружено
        const load = (async () => {
            const first = all.filter((e) => e.w >= 1).concat(all.filter((e) => e.w < 1)).map((e) => e.tr).filter((t) => !featureCache.has(t.uri));
            for (let i = 0; i < first.length; i += TASTE_CHUNK) await enrichFromCache(first.slice(i, i + TASTE_CHUNK));
        })().catch((err) => console.warn("[MyWave] taste map failed:", err));
        await Promise.race([load, new Promise((r) => setTimeout(r, quick ? TASTE_WAIT_START_MS : TASTE_WAIT_REFILL_MS))]);
        const ready = (list) => list.filter((e) => featureCache.has(e.tr.uri)).map((e) => ({ tr: { ...featureCache.get(e.tr.uri), name: e.tr.name }, w: e.w, y: e.y }));
        return { likes: ready(Array.from(likes.values())), reacts: ready(answers), sample: Boolean(ref) };
    }

    // Одна песня в разных изданиях (сингл, альбом, ремастер) — в волне один раз: остаётся та, что встретилась первой
    const songKeyCache = new Map(); // uri -> ключи: названия тысяч лайков не разбираем на каждую подборку
    function songKeysOf(t) {
        let keys = songKeyCache.get(t.uri);
        if (!keys) {
            keys = Core.utils.songKeys?.(t) || [];
            songKeyCache.set(t.uri, keys);
            if (songKeyCache.size > 20000) songKeyCache.delete(songKeyCache.keys().next().value);
        }
        return keys;
    }
    function dropSameSongs(tracks, settings, recentUris) {
        const taken = new Set();
        const remember = (t) => { for (const k of songKeysOf(t)) taken.add(k); };
        for (const u of waveState.playedUris) { const t = waveState.expTrackInfo?.get(u); if (t) remember(t); }
        for (const u of recentUris || []) { const t = waveState.expTrackInfo?.get(u); if (t && !waveState.playedUris.has(u)) remember(t); }
        if (settings.familiarity === "strict" || settings.familiarity === "discovery") for (const t of [...libraryRows, ...targetList.rows]) remember(t);
        return tracks.filter((t) => {
            const keys = songKeysOf(t);
            if (keys.some((k) => taken.has(k))) return false;
            remember(t);
            return true;
        });
    }

    // Насколько смело пробовать незнакомое
    const EXPLORE = { familiar: 0.6, balanced: 1, discovery: 1.3, strict: 1.3 };
    function superOrder(pool, settings, tg, { brain, taste, share, isLast, recentUris, count, guests }) {
        const base = scoreSettings(settings);
        const preset = presetWave(settings);
        const circleMap = artistCircles(settings);
        const items = pool.map((tr) => {
            const artist = preset ? presetMinus(tr.artists, settings) : artistTaste(tr.artists, settings);
            const fresh = isNewArtist(tr);
            tr.guest = preset && isGuest(tr, settings);
            return {
                tr, fresh, guest: tr.guest,
                artist: artistLove(tr.artists, settings),
                circle: circleOf(tr, circleMap),
                points: axisScore(tr, base) + targetScore(tr, tg) + historyScore(tr, settings) + Math.min(0, artist) - (isLast(tr) ? 1000 : 0),
            };
        });
        const ranked = brain.rank(items, { ...taste, mood: tasteKey(settings), explore: EXPLORE[settings.familiarity] ?? 1 });
        const recent = (recentUris || []).slice(-8).map((u) => waveState.expTrackInfo?.get(u)).filter(Boolean);
        const last = new Set(pool.filter(isLast));
        const order = brain.compose({ ...ranked, scored: ranked.scored.filter((x) => !last.has(x.tr)) }, { count, share, edge: NEW_ARTIST_EDGE, recent, ...(preset ? { guests: PRESET_GUESTS, guestRoom: guestRoom(guests) } : {}) });
        return order.concat(ranked.scored.filter((x) => last.has(x.tr)).map((x) => x.tr));
    }

    // Пресеты настроений: что именно ставит каждая плитка
    const MOOD_PRESETS = {
        mix: { tempo: "any", sound: "any", vibe: "any", vocal: "any" },
        energy: { tempo: "any", sound: "loud", vibe: "happy", vocal: "any" },
        chill: { tempo: "slow", sound: "soft", vibe: "calm", vocal: "any" },
        gaming: { tempo: "fast", sound: "bass", vibe: "epic", vocal: "any" },
        focus: { tempo: "mid", sound: "soft", vibe: "calm", vocal: "instrumental" },
        melancholy: { tempo: "any", sound: "acoustic", vibe: "dark", vocal: "any" },
        night: { tempo: "any", sound: "electronic", vibe: "dark", vocal: "any" },
        rave: { tempo: "veryFast", sound: "bass", vibe: "dance", vocal: "any" },
    };
    // --- Поиск через Pathfinder GraphQL (плейлисты, треки, артисты)
    async function expSearch(opName, term, limit) {
        if (!Spicetify.GraphQL?.Request) return null;
        return Core.gql.search(opName, term, { limit });
    }
    function expEntity(entry) {
        return entry?.item?.data || entry?.data || entry || null;
    }
    async function expSearchPlaylists(term, limit = 8) {
        try {
            const resp = await expSearch("searchPlaylists", term, limit);
            return (resp?.data?.searchV2?.playlists?.items || [])
                .map((e) => expEntity(e)?.uri)
                .filter((u) => typeof u === "string" && u.includes(":playlist:"));
        } catch (_) {
            return [];
        }
    }

    // «Похоже на…»: поиск треков и артистов для референса
    async function searchWaveReference(query) {
        const out = [];
        const [tr, ar] = await Promise.all([
            expSearch("searchTracks", query, 5).catch(() => null),
            expSearch("searchArtists", query, 3).catch(() => null),
        ]);
        for (const e of ar?.data?.searchV2?.artists?.items || []) {
            const d = expEntity(e);
            if (d?.uri?.startsWith("spotify:artist:")) out.push({ uri: d.uri, label: String(d.profile?.name || d.name || "Артист"), kind: "Артист" });
        }
        for (const e of tr?.data?.searchV2?.tracksV2?.items || tr?.data?.searchV2?.tracks?.items || []) {
            const d = expEntity(e);
            if (!d?.uri?.startsWith("spotify:track:")) continue;
            const artists = (d.artists?.items || []).map((a) => a?.profile?.name || a?.name).filter(Boolean).join(", ");
            out.push({ uri: d.uri, label: `${d.name || "Трек"}${artists ? " — " + artists : ""}`, kind: "Трек" });
        }
        return out.slice(0, 7);
    }

    async function expPlaylistTracks(uri, limit = 80) {
        try {
            const page = await Spicetify.Platform.PlaylistAPI.getContents(uri, { offset: 0, limit });
            return (Array.isArray(page?.items) ? page.items : []).map(normalizeTrackRow).filter(Boolean);
        } catch (_) {
            return [];
        }
    }

    // Жанровые плейлисты под настроение: 3 случайных запроса × до 2 плейлистов
    // Пресеты держатся на этих плейлистах, поэтому каждый раз берём те, что давно не брали: иначе волна пойдёт по кругу
    const genreUse = new Map(); // запрос или плейлист -> сколько раз брали за этот запуск
    function leastUsed(list, count) {
        const taken = shuffleArray(list).sort((a, b) => (genreUse.get(a) || 0) - (genreUse.get(b) || 0)).slice(0, count);
        for (const x of taken) genreUse.set(x, (genreUse.get(x) || 0) + 1);
        return taken;
    }
    async function fetchMoodGenrePool(settings) {
        const prof = MOOD_PROFILES[settings.mood] || MOOD_PROFILES.mix;
        const noTaste = settings.source === "none";
        let terms = prof.terms.slice();
        if (settings.tempo === "veryFast" && !terms.length) terms = ["drum and bass", "breakcore", "speed metal"];
        if (settings.tempo === "verySlow" && !terms.length) terms = ["slow jams", "ambient", "downtempo"];
        const wordless = settings.vocal === "instrumental" ? shuffleArray(["instrumental beats", "instrumental electronic", "instrumental rock", "ambient instrumental"]) : [];
        if (noTaste || presetWave(settings)) {
            // Без вкуса: добавляем запросы по выбранному звучанию/вайбу, а для «Микса» — общие подборки
            const AXIS_TERMS = {
                bass: ["bass music", "bass boosted"], soft: ["soft pop", "acoustic chill"], bright: ["indie pop", "summer hits"],
                loud: ["rock anthems", "metal essentials"], acoustic: ["acoustic hits", "folk"], electronic: ["electronic hits", "edm"],
                happy: ["happy hits", "feel good"], dark: ["dark", "dark electronic"], dance: ["dance hits", "dance party"],
                calm: ["calm", "peaceful"], epic: ["epic music", "epic"],
            };
            // В пресете — только то, что ты поменял сам: свои запросы у него точнее («Рейву» не нужны танцевальные хиты)
            const usual = noTaste ? {} : MOOD_PRESETS[settings.mood] || {};
            for (const axis of ["sound", "vibe"]) if (settings[axis] !== usual[axis]) for (const t of AXIS_TERMS[settings[axis]] || []) if (!terms.includes(t)) terms.push(t);
            if (!terms.length && !wordless.length) terms = ["top hits", "viral hits", "new music friday", "global top 50", "hot hits", "all out 2010s", "indie mix"];
        }
        if (!terms.length && !wordless.length) return [];
        const preset = presetWave(settings);
        const picked = preset ? leastUsed(terms, 5) : shuffleArray(terms).slice(0, noTaste ? 5 : 3);
        if (wordless.length) picked.push(...wordless.slice(0, picked.length ? 1 : 3)); // «Без слов»: в обычных плейлистах такого мало
        const lists = await Promise.all(picked.map((t) => expSearchPlaylists(t, 8)));
        const playlistUris = [];
        for (const l of lists) for (const u of preset ? leastUsed(l, 2) : shuffleArray(l.slice(0, 5)).slice(0, noTaste ? 3 : 2)) playlistUris.push(u);
        const trackLists = await Promise.all(playlistUris.map((u) => expPlaylistTracks(u, 80)));
        const out = [];
        for (const l of trackLists) for (const t of l) { t.fromGenre = true; out.push(t); }
        return out;
    }

    // Аудио-данные в рабочем формате (как в Smart Splitter)
    async function expEnrichTracks(tracks) {
        if (!Core.meta.api() || !tracks.length) return;
        const byUri = new Map();
        for (const t of tracks) {
            if (!byUri.has(t.uri)) byUri.set(t.uri, []);
            byUri.get(t.uri).push(t);
        }
        const uris = Array.from(byUri.keys());
        const exts = [EXP_EXT.AUDIO_ATTRIBUTES_V2, EXP_EXT.THREEBAND_WAVEFORMS, EXP_EXT.TRACK_EXTRA_AUDIO_ATTRIBUTES, EXP_EXT.VOCAL_ACTIVITY, EXP_EXT.TRACK_DESCRIPTOR];
        const resp = await Core.meta.fetch(uris, exts);
        {
            for (const uri of uris) {
                const ext = resp[uri];
                if (!ext) continue;
                const attr = ext[EXP_EXT.AUDIO_ATTRIBUTES_V2];
                const extra = ext[EXP_EXT.TRACK_EXTRA_AUDIO_ATTRIBUTES];
                const wf = ext[EXP_EXT.THREEBAND_WAVEFORMS];
                const voc = ext[EXP_EXT.VOCAL_ACTIVITY];
                const desc = ext[EXP_EXT.TRACK_DESCRIPTOR];
                for (const tr of byUri.get(uri)) {
                    const bpm = Number(attr?.bpm ?? attr?.tempo);
                    if (bpm > 0 && !tr.bpm) tr.bpm = Math.round(bpm);
                    if (extra && typeof extra === "object") {
                        if (typeof extra.energy === "number") { tr.energy = extra.energy; tr.energySrc = "attr"; }
                        if (typeof extra.valence === "number") tr.valence = extra.valence;
                        if (typeof extra.danceability === "number") tr.danceability = extra.danceability;
                        if (typeof extra.acousticness === "number") tr.acousticness = extra.acousticness;
                        if (typeof extra.instrumentalness === "number") tr.isInstrumental = extra.instrumentalness >= 0.52;
                    }
                    const wm = Core.meta.waveformMetrics(wf);
                    if (wm) {
                        tr.waveEnergy = wm.energy;
                        if (tr.energy === null) { tr.energy = tr.waveEnergy; tr.energySrc = "wave"; }
                        tr.bassRatio = wm.bassRatio;
                        tr.highRatio = wm.highRatio;
                    }
                    if (voc && typeof voc === "object" && tr.isInstrumental === null) {
                        const share = Core.meta.vocalShare(voc);
                        if (share !== null) {
                            tr.vocalShare = share;
                            tr.isInstrumental = share < WORDLESS_SHARE ? true : share >= SUNG_SHARE ? false : null;
                        } else if (typeof voc.hasVocals === "boolean") tr.isInstrumental = !voc.hasVocals;
                        else if (Array.isArray(voc.segments)) tr.isInstrumental = voc.segments.length === 0;
                    }
                    const tags = Core.meta.descriptors(desc);
                    if (tags.length) tr.tags = tags;
                    tr.valence = tr.valence ?? tagBalance(tr, HAPPY_TAG, SAD_TAG);
                    tr.danceability = tr.danceability ?? tagBalance(tr, DANCE_TAG, STILL_TAG);
                    tr.acousticness = tr.acousticness ?? tagBalance(tr, LIVE_TAG, SYNTH_TAG);
                }
            }
        }
    }

    // Энергия из волновой формы — громкость в своей шкале, а не 0..1 как у Spotify.
    // Переводим её в место трека в списке: 0.8 = громче 80% остальных.
    function calibrateWaveEnergy(tracks) {
        const waveE = tracks.filter((t) => t.energySrc === "wave").sort((a, b) => a.waveEnergy - b.waveEnergy);
        if (waveE.length >= 15) waveE.forEach((t, i) => { t.energy = (i + 0.5) / waveE.length; });
        return waveE;
    }

    // Темп с учётом двойного/половинного: 87 BPM у энергичного DnB — на самом деле 174
    function effectiveBpm(tr, range) {
        const b = tr.bpm;
        if (!(b > 0)) return 0;
        const opts = [b];
        if (b < 105 && (tr.energy === null || tr.energy >= 0.6)) opts.push(b * 2);
        if (b > 165 && tr.energy !== null && tr.energy < 0.45) opts.push(b / 2);
        if (tr.bpmAlt > 0) opts.push(tr.bpmAlt);
        if (!range) return b;
        const dist = (x) => (x < range[0] ? range[0] - x : x > range[1] ? x - range[1] : 0);
        return opts.sort((a, c) => dist(a) - dist(c))[0];
    }

    // Метаданные и анализ нередко расходятся ровно вдвое: 72 и 144 — та же песня, посчитанная по-разному.
    // Решает звук: тихая ощущается медленной, громкая и плотная — быстрой, а посередине годятся оба числа.
    const CALM_ENERGY = 0.5;
    const DENSE_ENERGY = 0.62;
    function settleTempo(tr, tempo) {
        const meta = tr.bpm;
        tr.bpm = Math.round(tempo);
        if (!(meta > 0) || tr.energy === null) return;
        const slow = Math.min(meta, tempo), fast = Math.max(meta, tempo);
        if (Math.abs(fast / slow - 2) > 0.1) return;
        if (tr.energy < CALM_ENERGY) tr.bpm = Math.round(slow);
        else if (tr.energy > DENSE_ENERGY) tr.bpm = Math.round(fast);
        else tr.bpmAlt = Math.round(tr.bpm === Math.round(slow) ? fast : slow);
    }

    // Музыки медленнее 60 и быстрее 200 BPM почти нет. Середину «до 100» считаем как 80, а не 50: от 50 любой
    // трек «слишком быстрый», и каждое «Не то» тянуло темп вниз независимо от того, что играло
    const tempoSpan = (bpm) => [Math.min(Math.max(60, bpm[0]), bpm[1]), Math.max(Math.min(200, bpm[1]), bpm[0])];
    const tempoDrift = (settings, max) => (TEMPO_RANGES[settings.tempo] ? 10 : max); // темп выбран явно — отзывы уводят его чуть-чуть
    function expTargets(settings) {
        const prof = MOOD_PROFILES[settings.mood] || MOOD_PROFILES.mix;
        let bpm = TEMPO_RANGES[settings.tempo] || prof.bpm;
        const drift = tempoDrift(settings, 30);
        const bpmShift = Math.max(-drift, Math.min(drift, expTuning.bpmShift));
        let energy = prof.energy ? prof.energy.slice() : null;
        const clamp01 = (x) => Math.max(0, Math.min(1, x));
        if (bpm) bpm = [Math.max(0, bpm[0] + bpmShift), bpm[1] + bpmShift];
        if (energy) energy = [clamp01(Math.min(0.95, energy[0] + expTuning.energyShift)), clamp01(Math.max(0.1, energy[1] + expTuning.energyShift))];
        else if (expTuning.energyShift > 0) energy = [Math.min(0.9, 0.3 + expTuning.energyShift), 1];
        else if (expTuning.energyShift < 0) energy = [0, Math.max(0.3, 0.8 + expTuning.energyShift)];
        let valence = prof.valence ? prof.valence.slice() : null;
        // Нижний край «от нуля» не двигаем: иначе несколько «Не то» в «Ночном вайбе» выгнали бы оттуда всё мрачное
        if (valence) valence = [valence[0] > 0 ? clamp01(valence[0] + expTuning.valenceShift) : 0, clamp01(Math.max(0.2, valence[1] + expTuning.valenceShift))];
        if (settings.sound === "loud") energy = [Math.max(energy ? energy[0] : 0, 0.6), 1];
        if (settings.sound === "soft") energy = [0, Math.min(energy ? energy[1] : 1, 0.55)];
        if (settings.vibe === "calm") energy = [0, Math.min(energy ? energy[1] : 1, 0.5)];
        return { prof, bpm, energy, valence, vocal: settings.vocal || "any", vibe: settings.vibe };
    }

    function expRejectReason(tr, tg, level) {
        if (expPasses(tr, tg, level)) return "";
        if (tg.bpm && !expPasses(tr, { ...tg, energy: null, valence: null }, level)) return "bpm";
        if (tg.energy && !expPasses(tr, { ...tg, bpm: null, valence: null }, level)) return "energy";
        return "valence";
    }

    // level 0 — строго, 1 — диапазоны шире на 15%, 2 — плюс треки без данных.
    // 15% — от настоящей ширины (60–100, а не 0–100): иначе «до 100» пропускало 121 BPM
    function expPasses(tr, tg, level) {
        const widen = level >= 1 ? 0.15 : 0;
        const allowUnknown = level >= 2;
        if (tg.bpm) {
            const eb = effectiveBpm(tr, tg.bpm);
            if (eb > 0) {
                const [slow, fast] = tempoSpan(tg.bpm);
                const span = (fast - slow) * widen + 6;
                if (eb < tg.bpm[0] - span || eb > tg.bpm[1] + span) return false;
            } else if (!allowUnknown) return false;
        }
        if (tg.energy) {
            if (tr.energy !== null) {
                if (tr.energy < tg.energy[0] - 0.06 - widen || tr.energy > tg.energy[1] + 0.06 + widen) return false;
            } else if (!allowUnknown) return false;
        }
        if (tg.valence && tr.valence !== null) {
            if (tr.valence < tg.valence[0] - 0.08 - widen || tr.valence > tg.valence[1] + 0.08 + widen) return false;
        }
        return true;
    }

    const scoreSettings = (settings) => (settings.source === "none" && settings.familiarity === "familiar" ? { ...settings, familiarity: "balanced" } : settings);
    // Попадание в темп и энергию пресета
    function targetScore(tr, tg) {
        let score = 0;
        if (tg.bpm) {
            const eb = effectiveBpm(tr, tg.bpm);
            if (eb > 0) {
                const out = eb < tg.bpm[0] ? tg.bpm[0] - eb : eb > tg.bpm[1] ? eb - tg.bpm[1] : 0;
                score += 24 - Math.min(40, out * 1.5);
            } else score -= 22;
        }
        if (tg.energy) {
            if (tr.energy !== null) {
                const out = tr.energy < tg.energy[0] ? tg.energy[0] - tr.energy : tr.energy > tg.energy[1] ? tr.energy - tg.energy[1] : 0;
                score += 22 - Math.min(40, out * 120);
            } else score -= 18;
        }
        if (tg.prof.instrumental && tr.isInstrumental === true) score += 18;
        return score;
    }
    function expScore(tr, settings, tg) {
        let score = scoreTrackForWave(tr, scoreSettings(settings)) + targetScore(tr, tg); // все обычные оси (звучание, вайб, вокал, длительность…)
        if (tr.fromGenre || tr.fromRelated) score += 12;
        // Похожесть на лайкнутые треки сессии и непохожесть на «Не то»
        const eb2 = effectiveBpm(tr, tg.bpm);
        if (expTuning.liked.length) {
            const lb = expTuning.liked.filter((x) => x.bpm > 0);
            const le = expTuning.liked.filter((x) => x.energy !== null);
            if (eb2 > 0 && lb.length) {
                const avg = lb.reduce((a, x) => a + x.bpm, 0) / lb.length;
                score += 14 - Math.min(14, Math.abs(eb2 - avg) * 0.4);
            }
            if (tr.energy !== null && le.length) {
                const avg = le.reduce((a, x) => a + x.energy, 0) / le.length;
                score += 12 - Math.min(12, Math.abs(tr.energy - avg) * 40);
            }
        }
        for (const d of expTuning.disliked) {
            const nearB = d.bpm > 0 && eb2 > 0 ? Math.abs(eb2 - d.bpm) < 7 : false;
            const nearE = d.energy !== null && tr.energy !== null ? Math.abs(tr.energy - d.energy) < 0.08 : false;
            if (nearB && nearE) score -= 20;
            else if (nearB || nearE) score -= 6;
        }
        return score;
    }

    // ---- Проверка по аудио-анализу Spotify (тот же, что даёт биты визуалайзеру) ----
    // Метаданные плейлистов часто врут: темп вдвое меньше, «энергия» — лишь громкость волновой формы.
    // Аудио-анализ даёт настоящий темп, громкость (dB) и плотность звука — по ним проверяем лучших кандидатов.
    const analysisCache = new Map();
    function fetchAnalysisFeatures(uri) {
        if (analysisCache.has(uri)) return analysisCache.get(uri);
        const pr = Core.audio.analysis(uri)
            .then((a) => {
                const tempo = Number(a?.track?.tempo) || 0;
                const loud = Number(a?.track?.loudness);
                const dur = Number(a?.track?.duration) || 0;
                const segs = Array.isArray(a?.segments) ? a.segments : [];
                if (!(tempo > 0) && !Number.isFinite(loud)) return null;
                // плотность атак: сегментов в секунду (тихая музыка ~2–3, плотная электроника 5+)
                const segRate = dur > 0 ? segs.length / dur : 0;
                // доля громких моментов
                const loudMax = segs.map((x) => Number(x.loudness_max)).filter(Number.isFinite);
                const hot = loudMax.length ? loudMax.filter((v) => v > -9).length / loudMax.length : 0;
                const n = (v, lo, hi) => Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
                const energy = Number.isFinite(loud)
                    ? 0.5 * n(loud, -17, -4) + 0.25 * n(segRate, 2, 6.5) + 0.25 * hot
                    : null;
                return { tempo, tempoConf: Number(a?.track?.tempo_confidence) || 0, loud, energy };
            })
            .catch(() => null);
        analysisCache.set(uri, pr);
        if (analysisCache.size > 1500) analysisCache.delete(analysisCache.keys().next().value);
        return pr;
    }

    // Идём по рейтингу сверху вниз, проверяем аудио-анализом, отбрасываем то, что не подходит.
    // После анализа темп и громкость уже точные, поэтому accepted — только настоящие попадания. near — чуть мимо цели:
    // пригодятся, если за strictMs попаданий не набралось.
    async function verifyByAnalysis(ordered, tg, need, strictMs = VERIFY_LIMIT_MS) {
        const result = { accepted: [], near: [], unchecked: [], checked: 0, rejected: 0, rejectedUris: new Set() };
        if (!tg.bpm && !tg.energy) {
            result.accepted = ordered.slice();
            return result;
        }
        const sort = (tr) => {
            if (expPasses(tr, tg, 0)) result.accepted.push(tr);
            else if (expPasses(tr, tg, 1)) result.near.push(tr);
            else { result.rejected++; result.rejectedUris.add(tr.uri); }
        };
        const fresh = [];
        for (const tr of ordered) if (tr.analysed) sort(tr); else fresh.push(tr); // проверены в прошлой порции
        const budget = Math.min(fresh.length, Math.max(40, need * 3), 120);
        const start = Date.now();
        const enough = () => {
            const exact = result.accepted.length;
            return exact >= need + 6 || (exact + result.near.length >= need + 6 && (exact >= need || Date.now() - start > strictMs));
        };
        let i = 0;
        const worker = async () => {
            while (i < budget && !enough() && Date.now() - start < VERIFY_LIMIT_MS) {
                const tr = fresh[i++];
                let timer;
                const f = await Promise.race([
                    fetchAnalysisFeatures(tr.uri),
                    new Promise((r) => { timer = setTimeout(() => r(null), ANALYSIS_TIMEOUT_MS); }),
                ]);
                clearTimeout(timer);
                if (!f) { result.unchecked.push(tr); continue; }
                result.checked++;
                if (f.energy !== null) { tr.energy = f.energy; tr.energySrc = "analysis"; }
                if (f.tempo > 0) settleTempo(tr, f.tempo);
                tr.analysed = true;
                sort(tr);
            }
        };
        await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
        // сохраняем порядок рейтинга
        const rank = new Map(ordered.map((t, k) => [t.uri, k]));
        result.accepted.sort((a, b) => rank.get(a.uri) - rank.get(b.uri));
        result.near = result.near.map((tr) => ({ tr, miss: seedMisfit(tr, tg) })).sort((a, b) => a.miss - b.miss).map((x) => x.tr); // ближайшие первыми
        result.unchecked.push(...fresh.slice(i));
        return result;
    }

    // Все артисты трека (с фитами), в нижнем регистре
    function artistKeys(tr) {
        return (tr?.artists || [])
            .map((a) => String(typeof a === "string" ? a : a?.name || "").trim().toLowerCase())
            .filter(Boolean);
    }

    // Финальный отбор: не больше maxPerArtist треков одного артиста — считаем всех артистов трека,
    // включая фиты (artistCount продолжается между пачками и заранее учитывает треки, что уже в волне)
    // Гости пресета: сколько их уже прозвучало и стоит рядом. Счёт общий на всю волну, а не на порцию: перестройки после
    // пропусков не должны ни обнулять очередь гостя, ни пускать лишних. Первый может прийти сразу, не дожидаясь пятого места
    function guestCount(uris) {
        const near = (uris || []).map((u) => waveState.expTrackInfo?.get(u)).filter(Boolean);
        return { taken: near.filter((t) => t.guest).length, total: near.length + 3 };
    }
    const guestRoom = (g) => PRESET_GUESTS * (g.total + 1) - g.taken; // 1 и больше — гостю пора
    // guests — счёт из guestCount, продолжается между порциями
    function pickVerified(verified, desiredCount, maxPerArtist, artistCount, guests = null) {
        const finalOrder = verified.accepted.concat(verified.accepted.length >= desiredCount ? [] : verified.near.concat(verified.unchecked));
        const picked = [], later = [];
        for (const tr of finalOrder) {
            if (picked.length >= desiredCount) break;
            if (guests && tr.guest && guestRoom(guests) < 0.999) { later.push(tr); continue; }
            const keys = artistKeys(tr);
            if (keys.some((a) => (artistCount.get(a) || 0) >= maxPerArtist)) continue;
            for (const a of keys) artistCount.set(a, (artistCount.get(a) || 0) + 1);
            picked.push(tr);
            if (guests) { guests.total++; if (tr.guest) guests.taken++; }
        }
        // Кроме гостей, никого не нашлось: лучше они, чем тишина
        if (!picked.length && later.length) return pickVerified({ accepted: later, near: [], unchecked: [] }, desiredCount, maxPerArtist, artistCount);
        return picked;
    }

    // Сколько раз каждый артист уже звучит рядом: недавняя история и то, что стоит впереди
    function seedArtistCount(uris) {
        const counts = new Map();
        for (const uri of uris || []) {
            const info = waveState.expTrackInfo?.get(uri);
            for (const a of artistKeys(info)) counts.set(a, (counts.get(a) || 0) + 1);
        }
        return counts;
    }

    // Треки волны рядом с текущим: до 15 сыгранных + (для подкачки) всё, что впереди
    function recentWaveUris(includeAhead) {
        const list = waveState.queuedUris || [];
        const cur = Spicetify.Player.data?.item?.uri || "";
        let idx = list.lastIndexOf(cur);
        if (idx < 0) idx = list.lastIndexOf(waveState.lastTrackUri);
        if (idx < 0) return includeAhead ? list.slice(-40) : [];
        return list.slice(Math.max(0, idx - 15), includeAhead ? list.length : idx + 1);
    }

    function rememberPicked(picked, tg) {
        if (!waveState.expTrackInfo) waveState.expTrackInfo = new Map();
        for (const t of picked) {
            if (tg.compare) t.engine = tg.compare;
            t.waveMood = tg.waveMood;
            waveState.expTrackInfo.set(t.uri, t);
            const eb = effectiveBpm(t, tg.bpm);
            if (eb > 0) waveState.bpmByUri.set(t.uri, Math.round(eb));
        }
    }

    const LIBRARY_WAIT_MS = 3000;
    const OWN_TRACKS_MAX = 240; // столько своих треков проверяем за раз в «Любимом»
    // opts.quickCount: быстрый старт — проверяем аудио-анализом только первые треки,
    // а остаток пачки (уже найденные кандидаты) дочищаем в фоне порциями через batch.continueInBackground(deliver)
    // ---- Похожие артисты: расширяем круг за пределы радио от твоих треков ----
    const RELATED_RADIOS = { familiar: 0, balanced: 3, discovery: 5, strict: 5 }; // от скольких похожих артистов берём радио
    const RELATED_RADIOS_REF = 4;     // «Похоже на…» и «Волна отсюда»: радио одно, без соседей оно быстро кончается
    const RELATED_WAIT_MS = 1200;     // на старте дольше обычных радио не ждём — возьмём в следующую пачку
    const RELATED_REFILL_MS = 8000;
    async function fetchRelatedPool(seeds, radiosReady, count, wantsNew) {
        const artistOf = (uri) => (uri.startsWith("spotify:artist:") ? { uri, name: "" } : artistByTrack.get(uri));
        let from = seeds.map(artistOf).filter(Boolean);
        if (!from.length) {
            // Трек видим впервые: его артист станет известен из его же радио
            const radios = await radiosReady;
            from = seeds.map(artistOf).filter(Boolean);
            if (!from.length) from = radios.map((l) => l[0] && artistByTrack.get(l[0].uri)).filter(Boolean);
        }
        from = shuffleArray(Array.from(new Map(from.map((a) => [a.uri, a])).values())).slice(0, 4);
        const found = await Promise.all(from.map((a) => Core.gql.relatedArtists(a.uri)));
        const own = new Set(from.map((a) => a.uri));
        const lists = found.map((f) => {
            const rows = f.artists.filter((a) => !own.has(a.uri) && ownTaste(a.name) > -30);
            const fresh = rows.filter((a) => !waveState.relatedUsed.has(a.uri));
            const rank = (a) => {
                const heardIt = heard.artists.has(a.name.toLowerCase());
                return Math.random() * 20 + Math.max(-15, Math.min(15, ownTaste(a.name) + nearTaste([a.name]))) - (wantsNew && heardIt ? 20 : 0);
            };
            return (fresh.length ? fresh : rows).map((a) => ({ a, r: rank(a) })).sort((x, y) => x.r - y.r).map((x) => x.a);
        });
        // По очереди от каждого твоего артиста, чтобы один не занял всё
        const picked = new Map();
        while (picked.size < count && lists.some((l) => l.length)) {
            for (const l of lists) {
                const a = l.pop();
                if (a && picked.size < count) picked.set(a.uri, a);
            }
        }
        const artists = Array.from(picked.values());
        for (const a of artists) waveState.relatedUsed.add(a.uri);
        const radios = await Promise.all(artists.map((a) => fetchRadioPlaylistForSeed(a.uri)));
        return { artists: artists.filter((_, i) => radios[i].length), radios: radios.filter((l) => l.length), tracks: radios.flat().map((t) => ({ ...t, fromRelated: true })) };
    }

    // Новый артист: не из лайков и плейлиста, и ты его ещё никак не оценивал — ни кнопками, ни прослушиванием
    function isNewArtist(tr) {
        return tr.artists.length > 0 && !isKnownTrack(tr.uri)
            && tr.artists.every((a) => !waveState.knownArtists.has(a.toLowerCase()) && Math.abs(ownTaste(a)) < 1);
    }
    // Новым артистам — постоянные места, иначе любимые вытесняют их целиком: у них плюс, у новых ноль.
    // Места идут вперемешку с самого начала: конец пачки срезают перестройки после «Не то».
    // Сверх своей доли новый проходит, только если знакомые под эту волну заметно хуже (недавно звучали, «Не то»).
    const NEW_ARTIST_EDGE = 20;
    const NEW_ARTIST_SHARE = { familiar: 0, balanced: 1 / 3, discovery: 1 / 2, strict: 1 / 2 };
    function weaveNewArtists(ranked, share) {
        if (!share) return ranked.map((x) => x.tr);
        const fresh = ranked.filter((x) => isNewArtist(x.tr));
        const rest = ranked.filter((x) => !fresh.includes(x));
        const out = [];
        let due = 0; // сколько мест накопилось для новых
        while (fresh.length || rest.length) {
            due += share;
            const takeNew = fresh.length > 0 && (!rest.length || due > 0.999 || fresh[0].score > rest[0].score + NEW_ARTIST_EDGE);
            if (takeNew) due = Math.max(0, due - 1);
            out.push((takeNew ? fresh : rest).shift().tr);
        }
        return out;
    }

    async function buildWaveBatchExperimental(settings, desiredCount = 30, opts = {}) {
        // «Сравнить вслепую»: каждую подборку делает случайный из двух алгоритмов
        const compare = settings.engine === "compare" && Boolean(window.SFWaveBrain);
        if (compare) settings = { ...settings, engine: Math.random() < 0.5 ? "super" : "classic" };
        const brain = superWave(settings);
        const ref = settings.expRef && typeof settings.expRef.uri === "string" ? settings.expRef : null;
        const noTaste = settings.source === "none";
        const preset = presetWave(settings);
        await loadHistory();
        let seeds;
        if (ref) {
            seeds = [ref.uri];
            for (const u of waveState.boostedSeeds.slice(-2)) if (!seeds.includes(u)) seeds.push(u);
            if (ref.uri.startsWith("spotify:track:")) waveState.bpmByUri.delete(ref.uri);
        } else if (noTaste) {
            // Без привязки к библиотеке: только то, что лайкнул прямо в этой волне
            seeds = waveState.boostedSeeds.slice(-2);
        } else if (preset) {
            // Библиотека нужна, только чтобы узнавать знакомых артистов
            const known = Promise.all([fetchFullLibrary(), fetchTargetPlaylistTracks()]).catch(() => {});
            seeds = await pickPresetSeeds(settings, brain);
            await Promise.race([known, new Promise((r) => setTimeout(r, LIBRARY_WAIT_MS))]);
        } else {
            seeds = await pickSeedUris(settings);
        }

        // «Незнакомое» / «Только новое»: нужно знать всё, что у тебя уже есть (лайки + целевой плейлист)
        const wantsNew = settings.familiarity === "discovery" || settings.familiarity === "strict";
        if (wantsNew) {
            try { await Promise.all([fetchFullLibrary(), loadTargetPlaylistUris()]); } catch (_) {}
        }

        // «Любимое»: сами твои треки — тоже кандидаты, а не только радио от них
        let ownTracks = [];
        if (settings.familiarity === "familiar" && !noTaste && !ref && settings.source !== "current") {
            const own = [];
            if (settings.source !== "target") {
                // Большая медиатека грузится несколько секунд — волну этим не держим, хватит того, что успело
                const full = await Promise.race([fetchFullLibrary(), new Promise((r) => setTimeout(() => r(null), LIBRARY_WAIT_MS))]);
                own.push(full || await fetchLibraryTracks(LIBRARY_PAGE));
            }
            if (settings.source === "target" || settings.source === "taste" || settings.source === "wide") own.push(await fetchTargetPlaylistTracks());
            if (settings.source === "taste" || settings.source === "wide") own.push(historyFavorites());
            ownTracks = mixEvenly(own.map((list) => list.filter((t) => !waveState.playedUris.has(t.uri))), OWN_TRACKS_MAX).map((t) => ({ ...t, fromLibrary: true }));
        }

        const prof = MOOD_PROFILES[settings.mood] || MOOD_PROFILES.mix;
        // Сколько тянуть из жанровых плейлистов: «Любимое» — меньше, «Незнакомое» — больше
        const wantGenre = !ref && (noTaste || prof.terms.length || settings.tempo === "veryFast" || settings.tempo === "verySlow" || settings.vocal === "instrumental");
        const radiosReady = Promise.all(seeds.map(fetchRadioPlaylistForSeed));
        const noRelated = { artists: [], tracks: [] };
        const relatedCount = ref ? RELATED_RADIOS_REF : noTaste || !seeds.length ? 0 : RELATED_RADIOS[settings.familiarity] ?? RELATED_RADIOS.balanced;
        const relatedReady = !relatedCount ? noRelated : Promise.race([
            fetchRelatedPool(seeds, radiosReady, relatedCount, wantsNew).catch((err) => {
                console.warn("[MyWave] related artists failed:", err);
                return noRelated;
            }),
            radiosReady.then(() => new Promise((r) => setTimeout(() => r(noRelated), opts.quickCount && !opts.patient ? RELATED_WAIT_MS : RELATED_REFILL_MS))),
        ]);
        const guestsReady = !preset ? [] : Promise.race([
            fetchPresetGuests(settings).catch((err) => { console.warn("[MyWave] preset guests failed:", err); return []; }),
            radiosReady.then(() => new Promise((r) => setTimeout(() => r([]), opts.quickCount && !opts.patient ? RELATED_WAIT_MS : RELATED_REFILL_MS))),
        ]);
        const [radioLists, genrePool, related, guestPool] = await Promise.all([
            radiosReady,
            wantGenre && (noTaste || settings.familiarity !== "familiar") ? fetchMoodGenrePool(settings) : Promise.resolve([]),
            relatedReady,
            guestsReady,
        ]);
        const log = opts.log || {};
        Object.assign(log, { radios: radioLists.map((l) => l.length), related: related.tracks.length, genre: genrePool.length });
        if (compare) log.engine = `compare:${settings.engine}`;
        if (preset && !genrePool.length && !radioLists.some((l) => l.length)) return buildWaveBatchExperimental({ ...settings, withLibrary: true }, desiredCount, opts);
        if (!seeds.length && !genrePool.length) {
            throw new Error(noTaste
                ? "Не удалось найти плейлисты под этот пресет — попробуй другой или «Похоже на…»"
                : "Включи любой трек или выбери «Похоже на…», чтобы волне было от чего оттолкнуться");
        }

        // Кто посоветовал трек и на каком месте: совпадение нескольких радио — сильный сигнал
        const from = new Map();
        if (brain) {
            const note = (list, key) => list.forEach((t, rank) => {
                const f = from.get(t.uri) || from.set(t.uri, []).get(t.uri);
                if (!f.some((x) => x.key === key)) f.push({ key, rank });
            });
            radioLists.forEach((l, i) => note(l, seeds[i]));
            (related.radios || []).forEach((l, i) => note(l, related.artists[i].uri));
            rememberRadios(radioLists, seeds);
            rememberRadios(related.radios || [], related.artists.map((a) => a.uri));
        }

        const seen = new Set(waveState.playedUris);
        let candidates = [];
        const heardOnly = []; // «Незнакомое»: уже слышал, но не в лайках — пригодится, если нового мало
        let heardDropped = 0;
        const pushAll = (list) => {
            for (const tr of list) {
                if (seen.has(tr.uri)) continue;
                seen.add(tr.uri);
                if (!passesHardFilters(tr, settings)) continue;
                if (isRejectedTrack(tr.uri)) continue; // «Не то» или постоянно пропускаешь
                if (wantsNew && isKnownTrack(tr.uri)) continue; // «Незнакомое» — без твоих треков
                if (wantsNew && isHeardBefore(tr.uri, settings)) {
                    heardDropped++;
                    if (settings.familiarity !== "strict") heardOnly.push(tr);
                    continue;
                }
                candidates.push(tr);
            }
        };
        pushAll(ownTracks);
        for (const l of radioLists) pushAll(l);
        pushAll(related.tracks);
        pushAll(genrePool);
        pushAll(guestPool);
        if (candidates.length < Math.min(desiredCount, 12)) candidates.push(...heardOnly);
        if (!candidates.length) throw new Error("Под такие фильтры ничего не нашлось. Ослабь «Тонкую настройку».");

        if (brain) candidates = dropSameSongs(candidates, settings, opts.recentUris);
        for (const t of candidates) {
            t.analysed = false; // отметка живёт только внутри одной подборки
            if (from.has(t.uri)) t.from = from.get(t.uri);
        }
        const tasteReady = brain ? tasteExamples(settings, { brain, ref, seeds, radioLists, quick: Boolean(opts.quickCount) && !opts.patient }) : null;
        if (brain) await enrichFromCache(candidates);
        else await expEnrichTracks(candidates);

        const waveE = calibrateWaveEnergy(candidates);
        const rawWaveMedian = waveE.length ? waveE[Math.floor(waveE.length / 2)].waveEnergy : null;

        Object.assign(log, { found: countOwn(candidates), loud: countOwn(candidates.filter((t) => t.energy !== null)), tempo: countOwn(candidates.filter((t) => t.bpm > 0)) });

        const tg = expTargets(settings);
        if (compare) tg.compare = settings.engine;
        tg.waveMood = tasteKey(settings);
        // Почему треки отсеиваются (для диагностики)
        const reasons = { bpm: 0, energy: 0, valence: 0, genre: 0, vocal: 0 };
        // Убираем совсем, если есть из чего играть: пустая волна хуже рэпа в «Чилле» или пары слов
        const keepOnly = (reason, fits) => {
            const left = candidates.filter(fits);
            if (left.length < Math.min(desiredCount, 5)) return;
            reasons[reason] = candidates.length - left.length;
            candidates = left;
        };
        if (tg.prof.calmGenres && !ref) keepOnly("genre", (t) => !isRapTrack(t)); // «Похоже на…» с рэпером — просьба прямая
        keepOnly("vocal", (t) => vocalFits(t, tg.vocal));
        for (const t of candidates) {
            const r = expRejectReason(t, tg, 0);
            if (r) reasons[r]++;
        }
        let level = 0;
        let pool = candidates.filter((t) => expPasses(t, tg, 0));
        while (pool.length < Math.min(desiredCount, 12) && level < 2) {
            level++;
            pool = candidates.filter((t) => expPasses(t, tg, level));
        }
        Object.assign(log, { passed: countOwn(pool), level, energy: tg.energy, bpm: tg.bpm, reasons: Object.entries(reasons).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(", ") || "0" });
        // В плейлистах пресета под такие настройки почти никого — ищем и от твоей библиотеки: лучше так, чем мимо настроения
        if (preset && level > 0) return buildWaveBatchExperimental({ ...settings, withLibrary: true }, desiredCount, opts);
        let nearest = false;
        if (pool.length < 5) { pool = candidates; nearest = true; } // никто не прошёл — берём ближайших по рейтингу

        const guests = preset ? guestCount(opts.recentUris) : null;
        const taste = await tasteReady;
        const maxPerArtist = Math.max(1, parseInt(settings.artistVariety, 10) || 2);
        // Предварительный отбор с учётом артистов, затем проверка аудио-анализом
        const limitArtists = (list, trackOf) => {
            const count = new Map();
            return list.filter((x) => {
                const a = (trackOf(x).artists[0] || "").toLowerCase();
                const c = count.get(a) || 0;
                if (a && c >= maxPerArtist + 1) return false;
                count.set(a, c + 1);
                return true;
            });
        };
        // После всех остальных, даже если артист любимый (очками их не сдвинуть, места любимых артистов идут отдельно):
        // хиты в «Чилле», сплошной вокал в «Поменьше вокала», грустное в «Весёлом» и так далее
        const isLast = (tr) => Boolean((tg.prof.calmGenres && !ref && isHitTrack(tr)) || isWordy(tr, tg.vocal) || againstVibe(tr, tg.vibe));
        const share = (NEW_ARTIST_SHARE[settings.familiarity] ?? NEW_ARTIST_SHARE.balanced) * (preset ? PRESET_NEW : 1);
        let ordered;
        if (brain) {
            ordered = limitArtists(superOrder(pool, settings, tg, { brain, taste, share, isLast, recentUris: opts.recentUris, count: desiredCount * 2, guests }), (tr) => tr);
        } else {
            const ranked = limitArtists(pool.map((tr) => ({ tr, score: expScore(tr, settings, tg) })).sort((a, b) => b.score - a.score), (x) => x.tr);
            ordered = weaveNewArtists(ranked.filter((x) => !isLast(x.tr)), share).concat(ranked.filter((x) => isLast(x.tr)).map((x) => x.tr));
        }
        const quickCount = Math.max(0, Math.min(desiredCount, parseInt(opts.quickCount, 10) || 0));
        const firstNeed = quickCount || desiredCount;
        const verified = await verifyByAnalysis(ordered, tg, firstNeed, quickCount ? QUICK_STRICT_MS : VERIFY_LIMIT_MS);
        log.check = [verified.accepted.length, verified.near.length, verified.unchecked.length, verified.rejected];
        const exact = (t) => t.analysed && expPasses(t, tg, 0);
        const countNear = (list) => (tg.bpm || tg.energy ? list.filter((t) => t.analysed && !exact(t)).length : 0);
        let artistCount = seedArtistCount(opts.recentUris);
        let picked = pickVerified(verified, firstNeed, maxPerArtist, artistCount, guests);
        if (!picked.length && artistCount.size) {
            // Все кандидаты — артисты, что только что звучали: лучше повтор, чем оборванная волна
            artistCount = new Map();
            picked = pickVerified(verified, firstNeed, maxPerArtist, artistCount, guests);
        }
        rememberPicked(picked, tg);
        logPicked(log, picked);

        const known = candidates.filter((t) => t.bpm > 0).length;
        const knownE = candidates.filter((t) => t.energy !== null).length;
        waveState.expStats = {
            candidates: candidates.length,
            fromGenre: candidates.filter((t) => t.fromGenre).length,
            fromLibrary: candidates.filter((t) => t.fromLibrary).length,
            fromRelated: candidates.filter((t) => t.fromRelated).length,
            relatedNames: related.artists.map((a) => a.name),
            picked: picked.length,
            near: countNear(picked),
            newArtists: picked.filter(isNewArtist).length,
            heardDropped,
            history: heard.tracks.size,
            seeds: seeds.slice(),
            bpmKnown: known,
            energyKnown: knownE,
            passed: nearest ? 0 : pool.length,
            nearest,
            reasons,
            analysed: verified.checked,
            analysisRejected: verified.rejected,
            medBpm: (() => { const b = candidates.map((t) => effectiveBpm(t, tg.bpm)).filter((x) => x > 0).sort((x, y) => x - y); return b.length ? Math.round(b[Math.floor(b.length / 2)]) : 0; })(),
            rawWaveMedian,
            energyFromWave: waveE.length,
            level,
            bpm: tg.bpm,
            energy: tg.energy,
            vocal: tg.vocal,
            ref: ref ? ref.label : "",
            noTaste,
            preset,
            withLibrary: Boolean(settings.withLibrary),
            guests: picked.filter((t) => t.guest).length,
            engine: compare ? "compare" : brain ? "super" : "classic",
            likes: taste?.likes.length || 0,
            reacts: taste?.reacts.length || 0,
        };
        if (!picked.length) throw new Error("Под такие фильтры ничего не нашлось. Ослабь «Тонкую настройку».");
        const lastUri = (opts.recentUris || []).slice(-1)[0];
        const batch = orderBatch(picked, settings, waveState.expTrackInfo?.get(lastUri) || null);
        let tailTrack = batch[batch.length - 1]; // следующая порция продолжает с того же звучания
        if (quickCount && desiredCount > picked.length) {
            const stats = waveState.expStats;
            let rest = ordered;
            let left = desiredCount - picked.length;
            // Убираем взятое, забракованное и артистов, у которых лимит уже выбран
            const shrink = (taken, rejected) => {
                const gone = new Set(taken.map((t) => t.uri));
                rest = rest.filter((t) => !gone.has(t.uri) && !rejected.has(t.uri) && !artistKeys(t).some((a) => (artistCount.get(a) || 0) >= maxPerArtist));
            };
            const take = (from, count, mark) => {
                const free = new Set(rest); // пока шла проверка, часть мог забрать запас
                const only = (list) => list.filter((t) => free.has(t));
                const part = pickVerified({ accepted: only(from.accepted), near: only(from.near), unchecked: only(from.unchecked) }, count, maxPerArtist, artistCount, guests);
                left -= part.length;
                shrink(part, from.rejectedUris);
                rememberPicked(part, tg);
                logPicked(log, part, mark);
                stats.picked += part.length;
                stats.near += countNear(part);
                stats.newArtists += part.filter(isNewArtist).length;
                stats.guests += part.filter((t) => t.guest).length;
                stats.analysed += from.checked;
                stats.analysisRejected += from.rejected;
                const next = orderBatch(part, settings, tailTrack);
                tailTrack = next[next.length - 1] || tailTrack;
                return next;
            };
            const none = { near: [], unchecked: [], checked: 0, rejected: 0, rejectedUris: new Set() };
            shrink(picked, verified.rejectedUris);
            // deliver(треки) вызывается на каждую порцию; вернёт false — дальше не нужно (волну перезапустили)
            batch.continueInBackground = async (deliver) => {
                // Проверенные, но не вошедшие в быстрый старт — сразу, без единого запроса
                const ready = take({ ...none, accepted: rest.filter(exact) }, left);
                if (ready.length && (await deliver(ready)) === false) return;
                while (left > 0 && rest.length) {
                    const need = Math.min(BACKGROUND_CHUNK, left);
                    const part = take(await verifyByAnalysis(rest, tg, need), need);
                    if (part.length && (await deliver(part)) === false) return;
                }
            };
            // Очередь кончается, а проверка не успела: лучше трек без проверки, чем волна по кругу
            batch.takeSpare = (count) => take({ ...none, accepted: rest.filter(exact).concat(rest.filter((t) => !exact(t))) }, count, "запас:");
        }
        return batch;
    }

    function expStatsText() {
        const s = waveState.expStats;
        if (!s) return "Нажми на сферу — подбор покажет здесь, что нашёл и как отфильтровал";
        const parts = [
            `${s.candidates} кандидатов${s.fromGenre ? ` (${s.fromGenre} из жанровых плейлистов)` : ""}`,
            `темп известен у ${s.bpmKnown}, энергия у ${s.energyKnown}`,
            `прошли фильтр ${s.passed}`,
            ...(s.noTaste ? ["без привязки к твоей библиотеке"] : []),
            ...(s.withLibrary ? ["в плейлистах под этот пресет подходящего мало — искал и от твоих треков"] : []),
            ...(s.preset ? [`пресет отдельно от лайков: радио от удачных треков — ${s.seeds.length}, знакомых артистов — ${s.guests} из ${s.picked}`] : []),
            ...(s.fromLibrary ? [`${s.fromLibrary} из твоих треков`] : []),
            ...(s.fromRelated ? [`${s.fromRelated} от похожих артистов (${s.relatedNames.join(", ")})`] : []),
            ...(s.newArtists ? [`новых артистов: ${s.newArtists} из ${s.picked}`] : []),
            ...(s.heardDropped ? [`уже слышал: ${s.heardDropped}`] : []),
        ];
        if (s.bpm) parts.push(s.bpm[1] >= 200 ? `цель ${Math.round(s.bpm[0])}+ BPM` : `цель ${Math.round(s.bpm[0])}–${Math.round(s.bpm[1])} BPM`);
        if (s.nearest) parts.push("под фильтры не прошёл никто — взяты самые близкие");
        else if (s.level === 1) parts.push("фильтры ослаблены");
        else if (s.level === 2) parts.push("фильтры ослаблены, добавлены треки без данных");
        if (s.reasons && (s.reasons.bpm || s.reasons.energy || s.reasons.valence || s.reasons.genre || s.reasons.vocal)) {
            const r = [];
            if (s.reasons.vocal) r.push(`${s.vocal === "vocal" ? "без слов" : "с вокалом"} ${s.reasons.vocal}`);
            if (s.reasons.genre) r.push(`рэп ${s.reasons.genre}`);
            if (s.reasons.bpm) r.push(`темп ${s.reasons.bpm}`);
            if (s.reasons.energy) r.push(`энергия ${s.reasons.energy}`);
            if (s.reasons.valence) r.push(`настроение ${s.reasons.valence}`);
            parts.push("отсеяно: " + r.join(", "));
        }
        if (s.analysed) parts.push(`проверено аудио-анализом ${s.analysed}, отбраковано ${s.analysisRejected}`);
        if (s.near) parts.push(`чуть мимо цели взято ${s.near}`);
        if (s.medBpm) parts.push(`медиана пула ${s.medBpm} BPM`);
        if (s.energyFromWave) parts.push(`энергия по волновой форме у ${s.energyFromWave}${s.rawWaveMedian !== null ? ` (сырая медиана ${s.rawWaveMedian.toFixed(2)})` : ""}`);
        if (expTuning.liked.length || expTuning.disliked.length) parts.push(`учтено: ${expTuning.liked.length} «больше такого», ${expTuning.disliked.length} «не то»`);
        if (expTuning.bpmShift || expTuning.energyShift || expTuning.valenceShift) {
            const sh = [];
            if (expTuning.bpmShift) sh.push(`темп ${expTuning.bpmShift > 0 ? "+" : ""}${Math.round(expTuning.bpmShift)}`);
            if (expTuning.energyShift) sh.push(`энергия ${expTuning.energyShift > 0 ? "+" : ""}${Math.round(expTuning.energyShift * 100)}%`);
            if (expTuning.valenceShift) sh.push(`позитив ${expTuning.valenceShift > 0 ? "+" : ""}${Math.round(expTuning.valenceShift * 100)}%`);
            parts.push("подстройка: " + sh.join(", "));
        }
        if (s.engine === "super") {
            parts.push(`карта ${s.preset ? "пресета" : "вкуса"}: ${s.likes} ${s.preset ? "удачных" : "любимых"} треков, ${s.reacts} реакций`);
            const brain = superWave();
            const learned = (brain?.insights(tasteKey(waveState.settings)) || []).slice(0, 3).map((f) => `${f.change > 0 ? "+" : "−"} ${f.label}`);
            if (brain?.seen) parts.push(`учёл реакций: ${brain.seen}${learned.length ? ` (${learned.join(", ")})` : ""}`);
        }
        if (s.engine === "compare") {
            const duel = superWave()?.duel || { super: [0, 0], classic: [0, 0] };
            const total = (e) => duel[e][0] + duel[e][1];
            const score = (e) => `${Math.round((100 * duel[e][0]) / total(e))}% из ${total(e)}`;
            parts.unshift(Math.min(total("super"), total("classic")) >= COMPARE_MIN
                ? `понравилось: Супер-волна ${score("super")}, Обычный ${score("classic")}`
                : `сравниваю вслепую: реакций ${total("super")} и ${total("classic")}, счёт покажу после ${COMPARE_MIN} на каждый`);
        }
        return (s.engine === "super" ? "Супер-волна · " : "Подбор · ") + parts.join(" · ");
    }

    // Аудио-данные трека: из кэша волны или запросом (для треков, включённых вручную)
    async function expTrackFeatures(uri) {
        if (!waveState.expTrackInfo) waveState.expTrackInfo = new Map();
        const cached = waveState.expTrackInfo.get(uri);
        if (cached && (cached.bpm > 0 || cached.energy !== null)) return cached;
        const tr = cached || { uri, artists: [], bpm: 0, energy: null, valence: null, danceability: null, acousticness: null, isInstrumental: null, vocalShare: null };
        try { await expEnrichTracks([tr]); } catch (_) {}
        waveState.expTrackInfo.set(uri, tr);
        return tr;
    }

    // «Больше такого» / «Не то»: сдвигаем цели к треку или от него
    async function expRecordFeedback(uri, isPositive) {
        const tr = await expTrackFeatures(uri);
        const tg = expTargets(waveState.settings);
        const eb = effectiveBpm(tr, tg.bpm);
        const snap = { bpm: eb > 0 ? eb : 0, energy: tr.energy, valence: tr.valence ?? null };
        const list = isPositive ? expTuning.liked : expTuning.disliked;
        list.push(snap);
        if (list.length > 6) list.shift();
        const sign = isPositive ? 1 : -1;
        const clamp = (x, m) => Math.max(-m, Math.min(m, x));
        if (tg.bpm && snap.bpm > 0) {
            const [slow, fast] = tempoSpan(tg.bpm);
            const mid = (slow + fast) / 2;
            expTuning.bpmShift = clamp(expTuning.bpmShift + sign * clamp((snap.bpm - mid) * 0.3, 8), tempoDrift(waveState.settings, 30));
        }
        if (tg.energy && snap.energy !== null) {
            const mid = (tg.energy[0] + tg.energy[1]) / 2;
            expTuning.energyShift = clamp(expTuning.energyShift + sign * clamp((snap.energy - mid) * 0.3, 0.06), 0.25);
        }
        if (tg.valence && snap.valence !== null) {
            const mid = (tg.valence[0] + tg.valence[1]) / 2;
            expTuning.valenceShift = clamp(expTuning.valenceShift + sign * clamp((snap.valence - mid) * 0.3, 0.06), 0.25);
        }
        scheduleTasteSave();
        return snap;
    }

    // Ранний пропуск: два из трёх последних в одну сторону (медленные, быстрые, тихие, громкие) — сдвигаем пороги
    // в обратную. Возвращает true, если пороги сдвинулись и волну впереди пора перестроить.
    async function expRecordSkip(uri) {
        const tg = expTargets(waveState.settings);
        const tr = await expTrackFeatures(uri);
        if (!tr) return false;
        const eb = effectiveBpm(tr, tg.bpm);
        // «Край» диапазона — его треть; треки из середины ни о чём не говорят
        const [slow, fast] = tg.bpm ? tempoSpan(tg.bpm) : [0, 0];
        const bpmEdge = Math.min(20, (fast - slow) / 3);
        const [quietBelow, loudAbove] = tg.energy
            ? [tg.energy[0] + (tg.energy[1] - tg.energy[0]) / 3, tg.energy[1] - (tg.energy[1] - tg.energy[0]) / 3]
            : [0.4, 0.7];
        expTuning.skips.push({
            tempo: tg.bpm && eb > 0 ? (eb < slow + bpmEdge ? 1 : eb > fast - bpmEdge ? -1 : 0) : 0,
            energy: tr.energy !== null && tr.energy !== undefined ? (tr.energy < quietBelow ? 1 : tr.energy > loudAbove ? -1 : 0) : 0,
        });
        if (expTuning.skips.length > 3) expTuning.skips.shift();
        // Куда просит сдвинуть большинство: +1 — быстрее/громче, −1 — медленнее/тише
        const vote = (key) => [1, -1].find((dir) => expTuning.skips.filter((x) => x[key] === dir).length >= 2) || 0;
        const tempo = vote("tempo");
        const energy = vote("energy");
        if (!tempo && !energy) return false;
        const clamp = (x, m) => Math.max(-m, Math.min(m, x));
        if (tempo) expTuning.bpmShift = clamp(expTuning.bpmShift + tempo * 6, tempoDrift(waveState.settings, 25));
        if (energy) expTuning.energyShift = clamp(expTuning.energyShift + energy * 0.05, 0.2);
        expTuning.skips = [];
        return true;
    }

    // ---- Сигналы без кнопок: дослушал, пропустил, добавил, лайкнул ----
    const SIGNAL_FINISHED = 4;      // дослушал почти до конца
    const SIGNAL_SKIP_EARLY = -8;   // пропустил в первые секунды
    const SKIP_MIN_MS = 5000;       // переключил быстрее — просто листаешь, это не оценка (в «Моей статистике» порог тот же)
    const SIGNAL_SKIP_MID = -3;     // не дослушал и до половины
    const SIGNAL_PLAYLIST = 6;      // добавил в плейлист (F7, ⚡, «В плейлист») — «на потом», а не «люблю»
    const SIGNAL_SAVED = 20;        // то же для пресета «Супер-волны»: сохраняешь то, что в нём понравилось
    const SIGNAL_LIKED = 25;        // лайкнул в Spotify (♥)
    const SIGNAL_MORE = 35;         // «Больше такого»
    const DISLIKE_STEPS = [-20, -30, -50]; // «Не то»: первый раз — про трек, а не про артиста; повторы бьют сильнее
    const SIGNAL_DISLIKE_GUEST = -8; // гостю на чужом треке
    const IMPLICIT_LIMIT = [-40, 30]; // косвенные сигналы не должны перевешивать кнопки
    // Артист, который не подошёл «Чиллу», в «Рейве» может быть к месту. Поэтому минус в основном остаётся в том
    // пресете, где ты его поставил. Общим он становится, если это «Микс» (там настроения нет) или артист заметно
    // не подошёл уже в другом пресете: значит, дело не в настроении.
    const MOOD_SHARE = 0.75;
    const MOOD_CONFIRMED = -10;
    function dependsOnMood(key) {
        const mood = tasteKey(waveState.settings);
        return mood !== "mix" && !Object.entries(tasteByMood).some(([m, t]) => m !== mood && (t.artists.get(key) || 0) <= MOOD_CONFIRMED);
    }
    // saved — сохранил в плейлист трек из этого настроения (пусто — трек не из волны)
    function nudgeArtists(artists, delta, implicit, { saved } = {}) {
        const local = moodTaste().artists;
        const mood = saved ?? tasteKey(waveState.settings);
        const loved = superWave() && mood && mood !== "mix" && mood !== "here" ? moodTaste(mood).loved : null;
        // Дослушал в пресете — это в основном про пресет, как и пропуск. В «Микс» его находки приходят через плейлист
        const mostlyHere = delta > 0 && implicit && saved === undefined && loved && presetWave(waveState.settings);
        for (const a of artists || []) {
            const key = String(a).toLowerCase();
            if (loved) {
                const next = Math.min(100, (loved.get(key) || 0) + (saved ? SIGNAL_SAVED : delta));
                if (next > 0) loved.set(key, next); else loved.delete(key);
            }
            const general = waveState.artistScores.get(key) || 0;
            const here = local.get(key) || 0;
            if (delta > 0) {
                const next = Math.min(100, general + delta * (mostlyHere ? 1 - MOOD_SHARE : 1));
                waveState.artistScores.set(key, implicit ? Math.min(next, Math.max(general, IMPLICIT_LIMIT[1])) : next);
                if (here + delta < 0) local.set(key, here + delta); else local.delete(key);
                continue;
            }
            const cur = general + here;
            let next = Math.max(-100, cur + delta);
            if (implicit) next = Math.max(next, Math.min(cur, IMPLICIT_LIMIT[0]));
            const change = Math.min(0, next - cur);
            const share = dependsOnMood(key) ? MOOD_SHARE : 0;
            waveState.artistScores.set(key, general + change * (1 - share));
            if (share && change) local.set(key, here + change * share);
        }
        scheduleTasteSave();
    }
    // «Не то»: главному артисту — по нарастающей, гостям — чуть-чуть. Возвращает, сколько раз он уже не подошёл.
    function dislikeArtists([main, ...guests]) {
        if (!main) return 0;
        const key = String(main).toLowerCase();
        const times = (waveState.dislikes.get(key) || 0) + 1;
        waveState.dislikes.set(key, times);
        nudgeArtists([main], DISLIKE_STEPS[Math.min(times, DISLIKE_STEPS.length) - 1], false);
        nudgeArtists(guests, SIGNAL_DISLIKE_GUEST, true);
        return times;
    }
    function forgiveArtists(artists) {
        for (const a of artists || []) waveState.dislikes.delete(String(a).toLowerCase());
    }
    // Собственная оценка артиста: кнопки и сигналы волны + «Моя статистика»
    function ownTaste(name) {
        const key = String(name).toLowerCase();
        return (waveState.artistScores.get(key) || 0) + (moodTaste().artists.get(key) || 0) + (heard.artists.get(key) || 0);
    }
    // ♥, «Больше такого» и повторное «Не то» тому же артисту немного сдвигают и похожих на него. Поправка слабая:
    // она никого не убирает, а твоя собственная оценка артиста всегда важнее.
    const NEAR_STEP = 8;
    const NEAR_LIMIT = 20;
    const NEAR_WAIT_MS = 1200; // дольше перестройку волны не держим — поправка подействует со следующей пачки
    const nearGiven = new Map(); // трек -> знак: повторное нажатие на том же треке соседей не двигает
    let tasteEpoch = 0;          // «Забыть всё», пока ждали ответ Spotify, — поправку уже не записываем
    function nearTaste(artists) {
        let sum = 0;
        for (const a of artists || []) {
            const near = waveState.nearScores.get(String(a).toLowerCase()) || 0;
            if (near && ownTaste(a) * near >= 0) sum += near;
        }
        return Math.max(-NEAR_LIMIT, Math.min(NEAR_LIMIT, sum));
    }
    function spreadTaste(uri, sign) {
        const cur = Spicetify.Player.data?.item;
        if (cur?.uri === uri) rememberArtist(cur);
        const artist = artistByTrack.get(uri);
        if (!artist || nearGiven.get(uri) === sign) return Promise.resolve();
        nearGiven.set(uri, sign);
        const epoch = tasteEpoch;
        const done = Core.gql.relatedArtists(artist.uri).then(({ artists }) => {
            if (epoch !== tasteEpoch) return;
            for (const a of artists) {
                const key = a.name.toLowerCase();
                const next = (waveState.nearScores.get(key) || 0) + NEAR_STEP * sign;
                waveState.nearScores.set(key, Math.max(-NEAR_LIMIT, Math.min(NEAR_LIMIT, next)));
            }
            scheduleTasteSave();
        }).catch((err) => console.warn("[MyWave] near taste failed:", err));
        return Promise.race([done, new Promise((r) => setTimeout(r, NEAR_WAIT_MS))]);
    }
    function trackArtists(uri) {
        const names = (item) => (Array.isArray(item?.artists) ? item.artists : []).map((a) => (typeof a === "string" ? a : a?.name)).filter(Boolean);
        const cur = Spicetify.Player.data?.item;
        for (const src of [cur?.uri === uri ? cur : null, waveState.lastTrackItem?.uri === uri ? waveState.lastTrackItem : null, waveState.expTrackInfo?.get(uri)]) {
            const list = names(src);
            if (list.length) return list;
        }
        return [];
    }
    // Лайкнул: плюс артисту, а если играла волна — ещё и новая отправная точка для неё
    function recordTrackLiked(uri) {
        if (!uri || waveState.explicitUris.has(uri)) return;
        waveState.explicitUris.add(uri);
        waveState.blockedUris.delete(uri);
        brainLearn(uri, "like");
        nudgeArtists(trackArtists(uri), SIGNAL_LIKED, false);
        forgiveArtists(trackArtists(uri));
        spreadTaste(uri, 1);
        if (waveState.active && (waveState.contextUris.includes(uri) || waveState.queuedUris.includes(uri))) {
            if (!waveState.boostedSeeds.includes(uri)) waveState.boostedSeeds.push(uri);
            expRecordFeedback(uri, true).catch(() => {});
        }
    }
    // Добавил в плейлист: лёгкий плюс артисту для следующих подборок. Отправную точку, темп и энергию не меняем,
    // треки впереди не трогаем
    function recordTrackInPlaylist(uri) {
        if (!uri || waveState.playlistUris.has(uri)) return;
        waveState.playlistUris.add(uri);
        waveState.blockedUris.delete(uri);
        if (waveState.explicitUris.has(uri)) return;
        const mood = waveMoodOf(uri);
        nudgeArtists(trackArtists(uri), SIGNAL_PLAYLIST, true, { saved: mood });
        if (mood) brainLearn(uri, "save"); // «Супер-волна»: сильный плюс тому пресету, где трек играл
    }
    // Трек волны закончился или его переключили
    function recordTrackLeft(uri, listenedMs) {
        const durationMs = (waveState.lastTrackItem?.uri === uri && waveState.lastTrackItem.durationMs) || waveState.expTrackInfo?.get(uri)?.durationMs || 0;
        const early = listenedMs >= SKIP_MIN_MS && listenedMs < 24000 && !(durationMs > 0 && listenedMs >= durationMs * 0.8);
        if (early) waveState.playedUris.add(uri);
        if (waveState.explicitUris.has(uri) || waveState.playlistUris.has(uri)) return; // уже лайкнул/добавил — пропуск ничего не отменяет
        if (early) {
            nudgeArtists(trackArtists(uri), SIGNAL_SKIP_EARLY, true);
            const turned = brainLearn(uri, "skip");
            expRecordSkip(uri).then((retuned) => {
                // Пороги сдвинулись — меняем треки впереди, а не дописываем новые в конец
                if ((retuned || turned) && waveState.active) softReloadWave(Spicetify.Player.data?.item?.uri || "");
            }).catch((err) => console.warn("[MyWave] skip signal failed:", err));
        } else if (durationMs > 0 && listenedMs >= durationMs * 0.8) {
            nudgeArtists(trackArtists(uri), SIGNAL_FINISHED, true);
            brainLearn(uri, "finish");
        } else if (durationMs > 0 && listenedMs >= 24000 && listenedMs < durationMs * 0.5) {
            nudgeArtists(trackArtists(uri), SIGNAL_SKIP_MID, true);
            brainLearn(uri, "middle");
        }
    }
    // Обычный лайк (♥ в плеере Spotify): сравниваем «в Любимых» в начале и в конце трека
    async function isLikedInSpotify(uri) {
        try {
            const res = await Spicetify.Platform.LibraryAPI.contains(uri);
            if (Array.isArray(res)) return Boolean(res[0]);
            if (typeof res === "boolean") return res;
        } catch (_) {}
        return null; // узнать нельзя — сигнала не будет
    }
    async function checkLikedDuringTrack(uri, likedAtStart) {
        if (likedAtStart !== false || waveState.explicitUris.has(uri)) return;
        if (await isLikedInSpotify(uri) !== true) return;
        waveState.knownLibraryUris.add(uri);
        recordTrackLiked(uri);
    }
    // Новый трек пошёл: запоминаем его и обнуляем счётчик пауз
    function startTrackClock(uri, now = Date.now()) {
        const item = Spicetify.Player.data?.item;
        const same = item?.uri === uri;
        waveState.lastTrackUri = uri;
        waveState.lastTrackStartMs = now;
        waveState.pausedMs = 0;
        waveState.pausedSince = 0;
        waveState.likedAtStart = null;
        if (same) rememberArtist(item);
        waveState.lastTrackItem = !same ? null : {
            uri,
            artists: (Array.isArray(item.artists) ? item.artists : []).map((a) => a?.name).filter(Boolean),
            durationMs: Number(item.duration?.milliseconds ?? item.duration ?? item.metadata?.duration) || 0,
        };
        if (!waveState.active || !uri.startsWith("spotify:track:")) return;
        isLikedInSpotify(uri).then((liked) => {
            if (waveState.lastTrackUri === uri) waveState.likedAtStart = liked;
        });
    }

    // Волна — один контекст воспроизведения. Новые треки не кладём в очередь Spotify
    // (из очереди «назад» возвращает к началу волны), а пересобираем контекст:
    // [история…, текущий, впереди…, новые], стартуя с текущего трека.
    function saveWaveSession() {
        try {
            if (!waveState.active || !waveState.contextUris.length) {
                Spicetify.LocalStorage.set(SESSION_KEY, "");
                return;
            }
            const curUri = Spicetify.Player.data?.item?.uri || "";
            const idx = Math.max(0, waveState.contextUris.lastIndexOf(curUri));
            const start = Math.max(0, idx - 40);
            Spicetify.LocalStorage.set(SESSION_KEY, JSON.stringify({
                v: 1,
                savedAt: Date.now(),
                contextUris: waveState.contextUris.slice(start, start + 160),
                pendingUris: waveState.pendingUris.slice(0, 80),
                playedUris: Array.from(waveState.playedUris).slice(-400),
                bpm: Array.from(waveState.bpmByUri.entries()).slice(-200),
            }));
        } catch (_) {}
    }

    function clearWaveSession() {
        try { Spicetify.LocalStorage.set(SESSION_KEY, ""); } catch (_) {}
    }

    // После перезапуска: если играет трек из сохранённой волны — восстанавливаем её
    function tryRestoreWaveSession() {
        if (waveState.active) return true;
        let sess = null;
        try { sess = JSON.parse(Spicetify.LocalStorage.get(SESSION_KEY) || "null"); } catch (_) {}
        if (!sess || !Array.isArray(sess.contextUris) || !sess.contextUris.length) return true;
        if (Date.now() - (sess.savedAt || 0) > 7 * 24 * 3600 * 1000) { clearWaveSession(); return true; }
        const curUri = Spicetify.Player.data?.item?.uri || "";
        if (!curUri) return false; // плеер ещё не готов — попробуем позже
        if (!sess.contextUris.includes(curUri)) return true; // уже слушаешь что-то другое
        // Тот же трек, но в твоём плейлисте/альбоме (волна берёт треки и из библиотеки) — это не волна
        if (isUserContext()) { clearWaveSession(); return true; }
        waveState.active = true;
        waveState.dirty = false;
        waveState.contextUris = sess.contextUris.slice();
        waveState.pendingUris = Array.isArray(sess.pendingUris) ? sess.pendingUris.slice() : [];
        waveState.queuedUris = waveState.contextUris.concat(waveState.pendingUris);
        for (const u of sess.playedUris || []) waveState.playedUris.add(u);
        for (const [u, b] of sess.bpm || []) waveState.bpmByUri.set(u, b);
        startTrackClock(curUri);
        waveState.needsReattach = true; // список треков в Spotify после перезапуска потерян — вернём при первом play/next/back
        waveState.statusText = "Волна восстановлена после перезапуска — продолжаем с того же места";
        refreshWindow();
        return true;
    }

    // Вернуть Spotify наш контекст: с текущего трека (или соседнего) и с той же позиции
    async function reattachWave(offset = 0, seekMs = 0) {
        if (!waveState.needsReattach || waveState.contextRebuilding) return false;
        const curUri = Spicetify.Player.data?.item?.uri || "";
        let idx = waveState.contextUris.lastIndexOf(curUri);
        if (idx < 0) idx = waveState.contextUris.lastIndexOf(waveState.lastTrackUri);
        if (idx < 0) return false;
        let list = waveState.contextUris.slice();
        if (waveState.pendingUris.length) {
            const have = new Set(list);
            list = list.concat(waveState.pendingUris.filter((u) => !have.has(u)));
            waveState.pendingUris = [];
        }
        const target = Math.max(0, Math.min(list.length - 1, idx + offset));
        waveState.contextRebuilding = true;
        try {
            return await playWaveContext(list, target, offset === 0 ? seekMs : 0);
        } finally {
            setTimeout(() => { waveState.contextRebuilding = false; }, 800);
        }
    }

    // Пока Spotify принимает новую очередь, «Далее» и «Назад» ждут: иначе очередь ложится поверх нажатия
    // и возвращает на трек, с которого только что ушли
    let queueSwap = null; // { uri, done, release }, пока идёт замена
    const SWAP_WAIT_MS = 1500; // Spotify не ответил — нажатие всё равно выполняем
    // Новая очередь уже играет — ждать нечего, даже если Spotify ещё не ответил на сам запрос
    function queueSwapping() {
        if (queueSwap && currentContextUri() === queueSwap.uri) queueSwap.release();
        return !!queueSwap;
    }
    function beginQueueSwap(uri) {
        const swap = { uri };
        swap.done = new Promise((r) => {
            swap.release = () => { if (queueSwap === swap) queueSwap = null; r(); };
        });
        queueSwap = swap;
        return swap;
    }
    function afterQueueSwap(run) {
        const limit = new Promise((r) => setTimeout(r, SWAP_WAIT_MS));
        return Promise.race([queueSwap.done, limit]).then(run);
    }

    async function playWaveContext(uris, index, seekMs) {
        const playerApi = Spicetify.Platform.PlayerAPI;
        if (!playerApi || typeof playerApi.play !== "function") return false;
        const opts = { skipTo: { index }, shuffle: false };
        if (seekMs > 1500) opts.seekTo = Math.round(seekMs);
        const uri = `spotify:internal:spotifeatures-wave:${Date.now()}`;
        const swap = beginQueueSwap(uri);
        try {
            await playerApi.play(
                {
                    uri,
                    pages: [{ items: uris.map((uri) => ({ uri })) }],
                },
                { featureIdentifier: "spotifeatures-my-wave" },
                opts
            );
            waveState.contextUris = uris.slice();
            waveState.needsReattach = false;
            saveWaveSession();
            return true;
        } catch (err) {
            console.warn("[MyWave] ContextPlayer play failed:", err);
            return false;
        } finally {
            swap.release();
        }
    }

    // Пользователь сам включил плейлист/альбом/артиста/«Любимые» — это уже не волна
    const USER_CONTEXT_RE = /^spotify:(playlist|album|artist|collection|show|station|genre|user|local-files|search|internal:(?!spotifeatures-wave))/;
    function currentContextUri() {
        const data = Spicetify.Player.data;
        return String(data?.context?.uri || data?.context_uri || "");
    }
    function isUserContext(ctxUri = currentContextUri()) {
        return USER_CONTEXT_RE.test(ctxUri) && !ctxUri.startsWith("spotify:internal:lost");
    }

    // Волна больше не играет: не трогаем ни очередь, ни кнопки, ни сессию
    function detachWave(reason) {
        if (!waveState.active) return;
        waveState.active = false;
        waveState.needsReattach = false;
        waveState.pendingUris = [];
        waveState.pendingReplace = null;
        waveState.reloadToken++;
        waveState.dirty = false;
        clearWaveSession();
        endHereWave();
        waveState.statusText = reason || "Волна на паузе — ты включил другую музыку. Жми на сферу, чтобы вернуться";
        refreshWindow();
    }

    function isWaveContextActive() {
        const data = Spicetify.Player.data;
        const ctxUri = data?.context?.uri || data?.context_uri || "";
        if (ctxUri) return ctxUri.startsWith("spotify:internal:spotifeatures-wave");
        return waveState.contextUris.includes(data?.item?.uri || "");
    }

    // Применить подкачанные треки: дописываем их в конец контекста волны
    async function applyPendingWaveTracks(seekMs) {
        if (!waveState.pendingUris.length || waveState.contextRebuilding) return false;
        const curUri = Spicetify.Player.data?.item?.uri || "";
        const idx = waveState.contextUris.lastIndexOf(curUri);
        if (idx < 0 || !isWaveContextActive()) return false;
        const start = Math.max(0, idx - 40); // храним до 40 треков истории для «назад»
        const ahead = new Set(waveState.contextUris.slice(start));
        const fresh = waveState.pendingUris.filter((u) => !ahead.has(u));
        const list = waveState.contextUris.slice(start).concat(fresh);
        waveState.contextRebuilding = true;
        try {
            const ok = await playWaveContext(list, idx - start, seekMs);
            if (ok) waveState.pendingUris = [];
            return ok;
        } finally {
            setTimeout(() => { waveState.contextRebuilding = false; }, 800);
        }
    }

    async function playEphemeralTracks(tracks, seekMs = 0) {
        const uris = tracks.map((t) => t.uri);
        const playerApi = Spicetify.Platform.PlayerAPI;
        waveState.pendingUris = [];
        const started = await playWaveContext(uris, 0, seekMs);

        // Проверяем, реально ли пошло воспроизведение (до ~1.5 с); если нет — запускаем напрямую через playUri + addToQueue
        if (started) {
            for (let i = 0; i < 6; i++) {
                await new Promise((r) => setTimeout(r, 250));
                const cur = Spicetify.Player.data?.item?.uri || "";
                // Не первый, но из нашей очереди — его уже успели перелистнуть
                const ours = currentContextUri().startsWith("spotify:internal:spotifeatures-wave");
                if (cur === uris[0] || (ours && uris.includes(cur))) return;
            }
        }

        await Spicetify.Player.playUri(uris[0]);
        const addQueue = Spicetify.addToQueue || playerApi?.addToQueue?.bind(playerApi);
        if (typeof addQueue === "function" && uris.length > 1) {
            try {
                await addQueue(uris.slice(1, 25).map((uri) => ({ uri })));
            } catch (_) {}
        }
    }

    // ---- «Моя волна отсюда» (меню трека и артиста) ----
    // Временная волна: фильтры сбрасываются, чтобы «Рейв» не мешал волне от спокойного трека, а когда она
    // заканчивается (включил своё, убрал ×, перезапустил Spotify с другой музыкой) — всё возвращается как было.
    const HERE_FILTERS = { mood: "mix", tempo: "any", duration: "any", sound: "any", vibe: "any", vocal: "any" };
    function beginHereWave(uri, label) {
        endHereWave();
        const st = waveState.settings;
        const before = { expRef: st.expRef || null };
        for (const k of Object.keys(HERE_FILTERS)) before[k] = st[k];
        Object.assign(st, HERE_FILTERS, { expRef: { uri, label, here: true, before } });
        delete tasteByMood.here;
        expTuning.skips = [];
        saveSettings(st);
    }
    function endHereWave() {
        const st = waveState.settings;
        const ref = st.expRef;
        if (!ref?.here) return;
        // Поменял фильтры уже во время этой волны — оставляем их, старые не возвращаем
        const untouched = Object.keys(HERE_FILTERS).every((k) => st[k] === HERE_FILTERS[k]);
        const { expRef = null, ...filters } = ref.before || {};
        if (untouched) Object.assign(st, filters);
        st.expRef = expRef;
        expTuning.skips = [];
        saveSettings(st);
    }
    async function startWaveFrom(uri) {
        const isTrack = uri.startsWith("spotify:track:");
        if (waveState.loading) {
            Spicetify.showNotification?.("Волна уже запускается — подожди пару секунд");
            return false;
        }
        const cur = Spicetify.Player.data?.item;
        const known = isTrack ? (cur?.uri === uri && cur.name) || waveState.expTrackInfo?.get(uri)?.name || "" : "";
        beginHereWave(uri, known || (isTrack ? "выбранный трек" : "выбранный артист"));
        const mine = waveState.settings.expRef;
        const naming = known ? null : (isTrack ? Core.gql.trackName(uri) : Core.gql.relatedArtists(uri).then((r) => r.name)).then((name) => {
            if (!name || waveState.settings.expRef !== mine) return;
            mine.label = name;
            saveSettings(waveState.settings);
            refreshWindow();
        }).catch(() => {});
        const ok = await startOrRefreshWave({ here: true, first: isTrack ? uri : "", naming });
        if (!ok && waveState.settings.expRef === mine) {
            endHereWave();
            refreshWindow();
        }
        return ok;
    }

    function plural(n, one, few, many) {
        const m10 = n % 10, m100 = n % 100;
        if (m10 === 1 && m100 !== 11) return one;
        return m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
    }

    async function startOrRefreshWave(opts = {}) {
        if (waveState.loading) return false;
        if (!opts.here && !waveState.active) endHereWave();
        waveState.loading = true;
        waveState.statusText = "Подбираю твою волну…";
        refreshWindow();

        try {
            const batchSize = Math.min(60, Math.max(10, parseInt(waveState.settings.batchSize, 10) || 32));
            const startToken = ++waveState.startToken;
            waveState.pendingReplace = null;
            waveState.reloadToken++;
            waveState.refillInFlight = false; // фоновая дочистка прошлого запуска больше не держит подгрузку
            const first = opts.first || "";
            if (first) waveState.playedUris.add(first); // сам трек поставим первым, в подборе он не нужен
            // Быстрый старт: играем, как только проверены первые треки; остальные дочищаем в фоне
            const batch = await buildWaveBatch(waveState.settings, batchSize, { quickCount: QUICK_START_COUNT, why: "запуск" });
            if (first) batch.unshift({ uri: first, bpm: 0 });
            // Волна от трека, который сейчас играет: он не начинается заново, а просто продолжается
            const keepPlaying = Boolean(first) && Spicetify.Player.data?.item?.uri === first;
            if (opts.naming) await Promise.race([opts.naming, new Promise((r) => setTimeout(r, 300))]);
            waveState.active = true;
            waveState.dirty = false;
            waveState.queuedUris = batch.map((t) => t.uri);
            for (const t of batch) if (t.bpm > 0) waveState.bpmByUri.set(t.uri, t.bpm);
            const pausedMs = waveState.pausedMs;
            const sameClock = keepPlaying && waveState.lastTrackUri === first;
            startTrackClock(batch[0].uri, sameClock ? waveState.lastTrackStartMs : Date.now());
            if (sameClock) waveState.pausedMs = pausedMs;
            waveState.playedUris.add(batch[0].uri);

            await playEphemeralTracks(batch, keepPlaying ? Number(Spicetify.Player.getProgress?.()) || 0 : 0);

            const hereRef = waveState.settings.expRef?.here ? waveState.settings.expRef : null;
            const moodObj = hereRef ? { label: `от «${hereRef.label}»` } : MOODS.find((m) => m.id === waveState.settings.mood) || MOODS[0];
            waveState.takeSpare = batch.takeSpare || null;
            statusLive = true;
            if (typeof batch.continueInBackground === "function") {
                const mine = () => startToken === waveState.startToken && waveState.active;
                waveState.refillInFlight = true; // обычная подгрузка подождёт, пока дочищаем первую пачку
                batch.continueInBackground(async (more) => {
                    if (!mine()) return false;
                    await addWaveTracks(more);
                    return true;
                })
                    .catch((err) => console.warn("[MyWave] background batch failed:", err))
                    .finally(() => {
                        if (startToken !== waveState.startToken) return;
                        waveState.refillInFlight = false;
                        refreshWindow();
                    });
            }
            Spicetify.showNotification?.(`Моя волна: ${moodObj.label}`);
            return true;
        } catch (err) {
            waveState.statusText = err?.message || "Не удалось запустить волну";
            Spicetify.showNotification?.(`${waveState.statusText}`, true);
            return false;
        } finally {
            waveState.loading = false;
            refreshWindow();
        }
    }

    // Дописываем треки в контекст волны на следующей смене трека (без паузы посреди песни)
    async function appendWaveBatch(batch) {
        const have = new Set(waveState.queuedUris);
        const fresh = batch.filter((t) => !have.has(t.uri));
        if (!fresh.length) return;
        waveState.pendingUris.push(...fresh.map((t) => t.uri));
        waveState.queuedUris.push(...fresh.map((t) => t.uri));
        for (const t of fresh) if (t.bpm > 0) waveState.bpmByUri.set(t.uri, t.bpm);
        saveWaveSession(); // Spotify могут закрыть до смены трека — подобранное не должно пропасть
        refreshWindow(); // счётчик под сферой
        // Если впереди почти ничего не осталось — применяем сразу, чтобы волна не оборвалась
        const curUri = Spicetify.Player.data?.item?.uri || "";
        const idx = waveState.contextUris.lastIndexOf(curUri);
        if (idx >= 0 && waveState.contextUris.length - 1 - idx <= 1) {
            await applyPendingWaveTracks(Number(Spicetify.Player.getProgress?.()) || 0);
        }
    }

    async function addWaveTracks(batch) {
        if (!batch.length) return;
        if (isWaveContextActive()) {
            await appendWaveBatch(batch);
        } else if (waveState.active && !isUserContext() && waveState.queuedUris.includes(Spicetify.Player.data?.item?.uri || "") && typeof Spicetify.Platform.PlayerAPI?.addToQueue === "function") {
            // Запасной режим (волна запущена через playUri + очередь): докидываем в очередь, только если играет волна
            await Spicetify.Platform.PlayerAPI.addToQueue(batch.map((t) => ({ uri: t.uri })));
            waveState.queuedUris.push(...batch.map((t) => t.uri));
            for (const t of batch) if (t.bpm > 0) waveState.bpmByUri.set(t.uri, t.bpm);
            refreshWindow();
        }
    }

    async function refillWaveInBackground() {
        if (!waveState.active || waveState.refillInFlight) return;
        const startToken = waveState.startToken;
        const mine = () => startToken === waveState.startToken && waveState.active;
        waveState.refillInFlight = true;
        try {
            const refillSize = Math.max(12, Math.round((parseInt(waveState.settings.batchSize, 10) || 32) * 0.6));
            const batch = await buildWaveBatch(waveState.settings, refillSize, { why: "докачка", quickCount: QUICK_START_COUNT, patient: tracksAhead() > 2, recentUris: recentWaveUris(true) });
            if (!mine()) return;
            waveState.takeSpare = batch.takeSpare || null;
            await addWaveTracks(batch);
            if (batch.continueInBackground) {
                await batch.continueInBackground(async (more) => {
                    if (!mine()) return false;
                    await addWaveTracks(more);
                    return true;
                });
            }
        } catch (_) {
        } finally {
            if (startToken === waveState.startToken) waveState.refillInFlight = false;
            refreshWindow();
        }
    }

    // Сколько треков волны осталось после текущего
    function tracksAhead() {
        const idx = waveState.contextUris.lastIndexOf(Spicetify.Player.data?.item?.uri || "");
        return idx < 0 ? 0 : waveState.contextUris.length - 1 - idx;
    }
    // Дошли до последнего-предпоследнего трека, а подобранного ещё нет (быстро листаешь, медленная сеть):
    // берём запас без проверки. Иначе Spotify пустит волну по кругу
    async function keepWaveGoing(retry = true) {
        if (!waveState.active || waveState.needsReattach || waveState.pendingReplace || !isWaveContextActive() || tracksAhead() > 1) return;
        if (waveState.contextRebuilding) {
            if (retry) setTimeout(() => keepWaveGoing(false), 900);
            return;
        }
        if (waveState.pendingUris.length) await applyPendingWaveTracks(Number(Spicetify.Player.getProgress?.()) || 0);
        else if (waveState.takeSpare) await appendWaveBatch(waveState.takeSpare(SPARE_COUNT));
    }

    // Мягкая перестройка после «Больше такого» / «Не то»: текущий трек доигрывает, история для «назад»
    // остаётся, а треки впереди (подобранные до отзыва) заменяются свежей подборкой с учётом отзыва.
    // Начавшийся трек не обрываем никогда, даже если он из старой подборки: он доигрывает, свежие идут за ним.
    // После «Не то» очередь меняем, пока новый трек в самом начале; иначе — на следующей смене трека,
    // чтобы не дёргать песню посреди.
    const SOFT_RELOAD_EARLY_MS = 15000;
    async function softReloadWave(anchorUri, reason = "Волна перестроена под отзыв") {
        if (!waveState.active || !anchorUri) return false;
        if (!isWaveContextActive()) {
            // Волна идёт запасным путём (playUri + очередь) — заменить очередь нельзя, просто подкачиваем
            refillWaveInBackground();
            return false;
        }
        const token = ++waveState.reloadToken;
        const startToken = waveState.startToken;
        const stale = () => token !== waveState.reloadToken || startToken !== waveState.startToken || !waveState.active;
        try {
            const size = Math.max(12, Math.round((parseInt(waveState.settings.batchSize, 10) || 32) * 0.6));
            const batch = await buildWaveBatch(waveState.settings, size, { why: `перестройка (${reason})`, quickCount: QUICK_START_COUNT, recentUris: recentWaveUris(false) });
            if (stale() || !batch.length) return false;
            for (const t of batch) if (t.bpm > 0) waveState.bpmByUri.set(t.uri, t.bpm);
            waveState.pendingReplace = { anchorUri, uris: batch.map((t) => t.uri).filter((u) => u !== anchorUri) };
            waveState.takeSpare = batch.takeSpare || null;
            const curUri = Spicetify.Player.data?.item?.uri || "";
            if (curUri !== anchorUri && Date.now() - waveState.lastTrackStartMs < SOFT_RELOAD_EARLY_MS) {
                await applyWaveReplacement(Number(Spicetify.Player.getProgress?.()) || 0);
            }
            waveState.statusText = waveState.pendingReplace
                ? `${reason} — свежие треки через один`
                : `${reason} — свежие треки со следующего`;
            if (typeof batch.continueInBackground === "function") {
                batch.continueInBackground(async (more) => {
                    if (stale()) return false;
                    for (const t of more) if (t.bpm > 0) waveState.bpmByUri.set(t.uri, t.bpm);
                    if (waveState.pendingReplace) {
                        const have = new Set(waveState.pendingReplace.uris);
                        waveState.pendingReplace.uris.push(...more.map((t) => t.uri).filter((u) => !have.has(u)));
                    } else if (isWaveContextActive()) {
                        await appendWaveBatch(more);
                    }
                    return true;
                })
                    .catch((err) => console.warn("[MyWave] soft reload background failed:", err));
            }
            return true;
        } catch (err) {
            console.warn("[MyWave] soft reload failed:", err);
            return false;
        } finally {
            refreshWindow();
        }
    }

    // Кнопка «Супер-волна». Если волна играет, треки впереди сразу подбираются заново, а текущий доигрывает
    let engineToken = 0;
    async function setWaveEngine(engine) {
        const s = waveState.settings;
        if (s.engine === engine) return;
        const token = ++engineToken; // нажали ещё раз — прежняя перестройка уже не важна
        s.engine = engine;
        saveSettings(s);
        // Есть неприменённые фильтры или подборка уже собирается — включится вместе с «Применить»
        const wait = waveState.active && (waveState.dirty || waveState.loading);
        if (wait) waveState.dirty = true;
        refreshWindow();
        if (!waveState.active || wait) return;
        const name = engine === "super" ? "Супер-волна включена" : engine === "compare" ? "Сравниваю вслепую" : "Обычный подбор";
        waveState.statusText = `${name}: подбираю треки…`;
        refreshWindow();
        await new Promise((r) => setTimeout(r, 250)); // щёлкают туда-сюда — подбираем один раз, для последнего
        if (token !== engineToken || !waveState.active) return;
        // Не вышло перестроить на ходу — остаётся «Применить»
        if (!(await softReloadWave(Spicetify.Player.data?.item?.uri || "", name)) && waveState.active && token === engineToken) {
            waveState.dirty = true;
            refreshWindow();
        }
    }

    // Заменить всё, что впереди, свежей подборкой. То, что играет сейчас, остаётся играть с позиции seekMs
    async function applyWaveReplacement(seekMs = 0) {
        const rep = waveState.pendingReplace;
        if (!rep || waveState.contextRebuilding) return false;
        if (!isWaveContextActive()) { waveState.pendingReplace = null; return false; }
        const ctx = waveState.contextUris;
        const curUri = Spicetify.Player.data?.item?.uri || "";
        const anchorIdx = ctx.lastIndexOf(rep.anchorUri);
        const curIdx = ctx.lastIndexOf(curUri);
        if (anchorIdx < 0 || curIdx < 0) { waveState.pendingReplace = null; return false; }
        const start = Math.max(0, Math.min(anchorIdx, curIdx) - 40); // до 40 треков истории для «назад»
        const kept = ctx.slice(start, Math.max(anchorIdx, curIdx) + 1);
        const keptSet = new Set(kept);
        const fresh = rep.uris.filter((u) => !keptSet.has(u));
        if (!fresh.length) { waveState.pendingReplace = null; return false; }
        const list = kept.concat(fresh);
        waveState.contextRebuilding = true;
        waveState.pendingReplace = null; // смена трека от нашего же переключения не должна применять её второй раз
        try {
            const ok = await playWaveContext(list, curIdx - start, seekMs);
            if (ok) {
                waveState.pendingUris = [];
                waveState.queuedUris = list.slice();
            } else if (!waveState.pendingReplace) {
                waveState.pendingReplace = rep;
            }
            return ok;
        } finally {
            setTimeout(() => { waveState.contextRebuilding = false; }, 800);
        }
    }

    // ---- После «Не то» следующий трек нельзя пропустить первые секунды ----
    // Второе нажатие подряд попадало уже по новому треку: он пропускался, а от «Не то» ещё и блокировался на полгода.
    // «Назад», выбор другой музыки и «Больше такого» работают как обычно.
    const SKIP_GUARD_MS = 5000;
    function armSkipGuard(from) {
        const guard = { from, uri: from, until: Date.now() + SKIP_GUARD_MS, told: false };
        waveState.skipGuard = guard;
        refreshAfterGuard(guard);
    }
    function refreshAfterGuard(guard) {
        setTimeout(() => { if (waveState.skipGuard === guard) refreshWindow(); }, Math.max(0, guard.until - Date.now()) + 30);
    }
    // Сколько ещё миллисекунд держим трек (0 — пропускать можно)
    function skipGuardLeft() {
        const guard = waveState.skipGuard;
        if (!guard || !waveState.active || (Spicetify.Player.data?.item?.uri || "") !== guard.uri) return 0;
        return Math.max(0, guard.until - Date.now());
    }
    function refuseSkip() {
        const left = skipGuardLeft();
        if (!left) return false;
        if (!waveState.skipGuard.told) {
            waveState.skipGuard.told = true; // одно сообщение, сколько бы раз ни нажал
            Spicetify.showNotification?.(`Волна: дай треку поиграть — пропустить можно через ${Math.ceil(left / 1000)} с`);
        }
        return true;
    }
    function followSkipGuard(prevUri, curUri, now) {
        const guard = waveState.skipGuard;
        if (!guard || curUri === guard.uri) return;
        if (prevUri === guard.from && guard.uri === guard.from) {
            guard.uri = curUri; // отсчёт — с начала нового трека
            guard.until = now + SKIP_GUARD_MS;
            refreshAfterGuard(guard);
        } else waveState.skipGuard = null; // ушёл на другой трек сам
    }

    function recordWaveFeedback(isPositive) {
        const item = Spicetify.Player.data?.item;
        if (!item?.uri) return;
        if (!isPositive && refuseSkip()) return;
        const artists = Array.isArray(item.artists) ? item.artists.map((a) => a?.name).filter(Boolean) : [];
        let dislikedTimes = 0;
        if (isPositive) {
            nudgeArtists(artists, SIGNAL_MORE, false);
            forgiveArtists(artists);
        } else dislikedTimes = dislikeArtists(artists);
        brainLearn(item.uri, isPositive ? "more" : "dislike");
        waveState.explicitUris.add(item.uri);
        if (isPositive) waveState.blockedUris.delete(item.uri);
        else waveState.blockedUris.set(item.uri, Date.now());

        const exp = Boolean(waveState.settings.experimental);
        const describe = (snap) => {
            const bits = [];
            if (snap?.bpm > 0) bits.push(`~${Math.round(snap.bpm)} BPM`);
            if (snap?.energy !== null && snap?.energy !== undefined) bits.push(`энергия ${Math.round(snap.energy * 100)}%`);
            return bits.length ? ` (${bits.join(", ")})` : "";
        };
        if (isPositive) {
            if (!waveState.boostedSeeds.includes(item.uri)) {
                waveState.boostedSeeds.push(item.uri);
            }
            waveState.statusText = `Запомнил! Будет больше похожего на «${item.name || "трек"}»`;
            Spicetify.showNotification?.("Волна: будет больше такого!");
            if (exp) {
                Promise.all([expRecordFeedback(item.uri, true), spreadTaste(item.uri, 1)]).then(([snap]) => {
                    waveState.statusText = `Запомнил! Больше похожего на «${item.name || "трек"}»${describe(snap)}`;
                    refreshWindow();
                    softReloadWave(item.uri);
                });
            } else softReloadWave(item.uri);
        } else {
            waveState.statusText = `Пропущено — подстраиваю волну дальше`;
            Spicetify.showNotification?.("Волна: учту, меньше такого");
            waveState.playedUris.add(item.uri);
            if (exp) {
                // «Не то» всегда считается скипом, сколько бы трек ни играл
                waveState.dislikeHandledUri = item.uri;
                Promise.all([expRecordFeedback(item.uri, false), expRecordSkip(item.uri), dislikedTimes >= 2 ? spreadTaste(item.uri, -1) : null]).then(([snap]) => {
                    waveState.statusText = `Меньше такого${describe(snap)} — перестраиваю волну`;
                    refreshWindow();
                    softReloadWave(item.uri);
                });
            }
            waveState.skipGuard = null;
            Spicetify.Player.next();
            if (waveState.active) {
                armSkipGuard(item.uri);
                // Spotify мог переключить трек сразу же, ещё до этой строки
                followSkipGuard(item.uri, Spicetify.Player.data?.item?.uri || item.uri, Date.now());
            }
            if (!exp) softReloadWave(item.uri);
        }
        refreshWindow();
    }

    async function addCurrentTrackToTargetPlaylist() {
        const item = Spicetify.Player.data?.item;
        if (!item?.uri || !item.uri.startsWith("spotify:track:")) {
            Spicetify.showNotification?.("Сейчас нет трека для добавления", true);
            return;
        }
        const targetUri = Spicetify.LocalStorage.get("sqa:targetPlaylistUri") || "";
        const targetName = Spicetify.LocalStorage.get("sqa:targetPlaylistName") || "Любимые треки";
        if (waveState.addBusy) return;
        waveState.addBusy = true;
        refreshWindow();

        try {
            if (targetUri && targetUri.includes(":playlist:")) {
                const playlistApi = Spicetify.Platform.PlaylistAPI;
                try {
                    if (await Core.playlist.has(targetUri, item.uri)) {
                        waveState.inTargetUris.add(item.uri);
                        Spicetify.showNotification?.(`Уже есть в «${targetName}»`);
                        return;
                    }
                } catch (_) {}

                if (typeof playlistApi.add === "function") {
                    try {
                        await playlistApi.add(targetUri, [item.uri], { after: "end" }, { silent: true }); // сообщение показываем сами
                    } catch (_) {
                        await playlistApi.add(targetUri, [item.uri], {}, { silent: true });
                    }
                }
                targetPlaylistChanged();
                Spicetify.showNotification?.(`Добавлено в «${targetName}»: ${item.name || ""}`);
            } else {
                if (Spicetify.Platform.LibraryAPI?.add) {
                    await Spicetify.Platform.LibraryAPI.add({ uris: [item.uri], silent: true });
                } else {
                    Spicetify.Player.toggleHeart();
                }
                Spicetify.showNotification?.(`Добавлено в Любимые треки`);
            }
            waveState.knownLibraryUris.add(item.uri);
            waveState.addedUris.add(item.uri);
            if (targetPlaylistUri()) recordTrackInPlaylist(item.uri);
            else recordTrackLiked(item.uri); // цель — «Любимые треки»
        } catch (err) {
            console.warn("[MyWave] Add to playlist failed:", err);
            Spicetify.showNotification?.("Не удалось добавить трек в плейлист", true);
        } finally {
            waveState.addBusy = false;
            refreshWindow();
        }
    }

    // Один раз за открытие пульта читаем целевой плейлист, чтобы кнопка сразу знала «Уже в плейлисте»
    async function loadTargetPlaylistUris() {
        const targetUri = Spicetify.LocalStorage.get("sqa:targetPlaylistUri") || "";
        if (!targetUri.includes(":playlist:") || waveState.targetCheckedFor === targetUri) return;
        waveState.targetCheckedFor = targetUri;
        try {
            targetPlaylistChanged(); // плейлист могли поменять вручную — читаем заново
            await fetchTargetPlaylistTracks();
            refreshWindow();
        } catch (_) {
            waveState.targetCheckedFor = "";
        }
    }

    // F7 из игры / кнопка ⚡ в плеере (quickAddPlaylist.js): кнопка «В плейлист» в пульте зеленеет
    window.addEventListener("sf:quickadd", (e) => {
        const d = e?.detail || {};
        if (!d.trackUri) return;
        if (d.status === "added") {
            if (String(d.targetUri || "").includes(":playlist:")) recordTrackInPlaylist(d.trackUri);
            else recordTrackLiked(d.trackUri);
        }
        const target = Spicetify.LocalStorage.get("sqa:targetPlaylistUri") || "";
        if (d.targetUri && target && d.targetUri !== target) return;
        if (d.status === "added") {
            waveState.addedUris.add(d.trackUri);
            targetPlaylistChanged();
        }
        if (d.status === "added" || d.status === "duplicate") waveState.inTargetUris.add(d.trackUri);
        refreshWindow();
    });

    // Автоматическая адаптация при ранних скипах и бесконечная подгрузка очереди
    Spicetify.Player.addEventListener("onplaypause", (e) => {
        const paused = typeof e?.data?.isPaused === "boolean" ? e.data.isPaused : Spicetify.Player.isPlaying?.() === false;
        if (paused) waveState.pausedSince = waveState.pausedSince || Date.now();
        else if (waveState.pausedSince) {
            waveState.pausedMs += Date.now() - waveState.pausedSince;
            waveState.pausedSince = 0;
        }
        refreshWindow();
    });
    Spicetify.Player.addEventListener("songchange", () => {
        const now = Date.now();
        const prevUri = waveState.lastTrackUri;
        const pausedMs = waveState.pausedMs + (waveState.pausedSince ? now - waveState.pausedSince : 0);
        const listenedMs = Math.max(0, now - waveState.lastTrackStartMs - pausedMs);
        const curUri = Spicetify.Player.data?.item?.uri || "";
        followSkipGuard(prevUri, curUri, now);

        // Включил свой плейлист/альбом — волна отходит в сторону и больше ничего не перехватывает
        // (пока волна запускается, Spotify ещё может прислать событие от старого плейлиста — его не считаем)
        if (waveState.active && !waveState.contextRebuilding && !waveState.loading && isUserContext()) {
            detachWave();
            startTrackClock(curUri, now);
            return;
        }
        if (waveState.active && waveState.needsReattach && prevUri && prevUri !== curUri && !waveState.contextUris.includes(curUri)) {
            // Восстановленная волна: Spotify переключил на трек не из волны — возвращаем следующий трек волны
            reattachWave(1, 0);
            return;
        }
        if (waveState.active && prevUri && prevUri !== curUri) {
            const prevIdx = waveState.contextUris.lastIndexOf(prevUri);
            const curIdx = waveState.contextUris.lastIndexOf(curUri);
            if (waveState.dislikeHandledUri === prevUri) {
                waveState.dislikeHandledUri = "";
            } else if (!(curIdx >= 0 && curIdx < prevIdx)) { // «назад» — не пропуск
                recordTrackLeft(prevUri, listenedMs);
                checkLikedDuringTrack(prevUri, waveState.likedAtStart);
            }
            const idx = waveState.queuedUris.indexOf(curUri);
            if (idx >= 0) {
                const remaining = waveState.queuedUris.length - 1 - idx;
                if (remaining <= 5) {
                    refillWaveInBackground();
                }
            }
        }

        if (curUri) {
            // Spotify может прислать событие о том же треке ещё раз (пересборка очереди) — счёт не сбрасываем
            const item = waveState.lastTrackItem;
            const sameRun = prevUri === curUri && item?.uri === curUri && !(item.durationMs > 0 && listenedMs >= item.durationMs * 0.8);
            if (!sameRun) startTrackClock(curUri, now);
            waveState.playedUris.add(curUri);
        }
        if (waveState.active && waveState.pendingReplace && prevUri !== curUri && !waveState.needsReattach) {
            const switchedTo = curUri;
            applyWaveReplacement().then((ok) => {
                if (ok) return;
                if (waveState.pendingReplace && waveState.contextRebuilding) {
                    // Очередь только что пересобиралась — пробуем ещё раз, если трек тот же и только начался
                    setTimeout(() => {
                        const still = (Spicetify.Player.data?.item?.uri || "") === switchedTo;
                        if (still && Date.now() - waveState.lastTrackStartMs < SOFT_RELOAD_EARLY_MS) applyWaveReplacement(Number(Spicetify.Player.getProgress?.()) || 0);
                    }, 900);
                } else if (waveState.pendingUris.length) applyPendingWaveTracks(0);
            });
        } else if (waveState.active && waveState.pendingUris.length && prevUri !== curUri && !waveState.needsReattach) {
            applyPendingWaveTracks(0).then((ok) => { if (!ok) keepWaveGoing(); });
        } else if (waveState.active && prevUri !== curUri) keepWaveGoing();
        if (waveState.active && prevUri !== curUri) {
            saveWaveSession();
            if (Date.now() - statusAt > STATUS_HOLD_MS) statusLive = true;
        }
        refreshWindow();
    });

    Spicetify.Player.addEventListener("onplaypause", () => {
        if (!waveState.active || !waveState.needsReattach) return;
        if (isUserContext()) return detachWave();
        if (Spicetify.Player.isPlaying?.() === false) return;
        reattachWave(0, Number(Spicetify.Player.getProgress?.()) || 0);
    });

    // Горячие клавиши трея и другие расширения листают через Spicetify.Player.next/back:
    // для восстановленной волны направляем их в наш контекст (точное направление)
    try {
        const origNext = Spicetify.Player.next;
        const origBack = Spicetify.Player.back;
        if (typeof origNext === "function" && typeof origBack === "function" && !origNext.__sfWave) {
            const wrappedNext = function (...args) {
                if (refuseSkip()) return undefined;
                if (waveState.active && waveState.needsReattach && isUserContext()) detachWave();
                if (waveState.active && waveState.needsReattach) return reattachWave(1, 0);
                if (queueSwapping()) return void afterQueueSwap(() => origNext.apply(this, args));
                return origNext.apply(this, args);
            };
            const wrappedBack = function (...args) {
                if (waveState.active && waveState.needsReattach && isUserContext()) detachWave();
                if (waveState.active && waveState.needsReattach) return reattachWave(-1, 0);
                if (queueSwapping()) return void afterQueueSwap(() => origBack.apply(this, args));
                return origBack.apply(this, args);
            };
            wrappedNext.__sfWave = wrappedBack.__sfWave = true;
            Spicetify.Player.next = wrappedNext;
            Spicetify.Player.back = wrappedBack;
        }
    } catch (_) {}
    // Кнопка «Далее» самого Spotify идёт мимо Spicetify.Player.next — прямо в PlayerAPI.
    // С аргументом — это выбор конкретного трека из очереди, его не трогаем.
    try {
        const api = Spicetify.Platform?.PlayerAPI;
        const origSkip = api?.skipToNext;
        if (typeof origSkip === "function" && !origSkip.__sfWave) {
            const guardedSkip = function (...args) {
                if (!args[0] && refuseSkip()) return Promise.resolve();
                if (!args[0] && queueSwapping()) return afterQueueSwap(() => origSkip.apply(this, args));
                return origSkip.apply(this, args);
            };
            guardedSkip.__sfWave = true;
            api.skipToNext = guardedSkip;
        }
        const origPrev = api?.skipToPrevious;
        if (typeof origPrev === "function" && !origPrev.__sfWave) {
            const patientPrev = function (...args) {
                if (queueSwapping()) return afterQueueSwap(() => origPrev.apply(this, args));
                return origPrev.apply(this, args);
            };
            patientPrev.__sfWave = true;
            api.skipToPrevious = patientPrev;
        }
    } catch (_) {}

    (function restoreLoop(attempt) {
        if (tryRestoreWaveSession() || attempt > 20) {
            if (!waveState.active && !waveState.loading) endHereWave(); // «Волна отсюда» не пережила перезапуск
            return;
        }
        setTimeout(() => restoreLoop(attempt + 1), 500);
    })(0);

    // Играет ли сейчас трек именно из «Моей волны»
    function isWaveTrackPlaying() {
        if (!waveState.active) return false;
        const data = Spicetify.Player.data;
        const ctxUri = data?.context?.uri || data?.context_uri || "";
        if (ctxUri.startsWith("spotify:internal:spotifeatures-wave")) return true;
        const cur = data?.item?.uri || "";
        return Boolean(cur) && waveState.queuedUris.includes(cur);
    }

    // Поставить на паузу то, что играет: Spicetify.Player, при сбое — PlayerAPI напрямую
    function pausePlayback() {
        try {
            if (typeof Spicetify.Player.pause === "function") {
                Spicetify.Player.pause();
                return;
            }
        } catch (_) {}
        try { Spicetify.Platform?.PlayerAPI?.pause?.(); } catch (_) {}
    }

    // «⏹ Выключить волну»: трек волны встаёт на паузу, чужую музыку не трогаем
    function stopWave() {
        const wasPlayingWave = isWaveTrackPlaying();
        const wasActive = waveState.active;
        if (wasPlayingWave) pausePlayback();
        if (wasActive || wasPlayingWave) {
            waveState.active = false;
            waveState.dirty = false;
            waveState.needsReattach = false;
            waveState.pendingUris = [];
            clearWaveSession();
            endHereWave();
            waveState.statusText = "Волна выключена — жми на сферу, чтобы включить снова";
            Spicetify.showNotification?.(wasPlayingWave ? "Моя волна выключена, музыка на паузе" : "Моя волна выключена");
        }
    }
    // «Память вкуса»: «Помнить» или «Только эта сессия»
    function setTasteMemory(on) {
        waveState.settings.tasteMemory = on ? "on" : "off";
        saveSettings(waveState.settings);
        if (on) {
            saveTaste();
            saveBrain();
            return;
        }
        resetHistory();
        clearTimeout(brainSaveTimer);
        try { Spicetify.LocalStorage.set(TASTE_KEY, ""); Spicetify.LocalStorage.set(BRAIN_KEY, ""); } catch (_) {}
    }

    // ------------------------------------------------------------------
    // 2. Окно волны (myWaveUi.js): всё, что ему нужно от волны, перечислено здесь
    // ------------------------------------------------------------------
    function openOverlay() {
        if (!waveWindow && window.SFWaveUi) {
            waveWindow = window.SFWaveUi({
                waveState, MOODS, MOOD_PRESETS, MOOD_PROFILES, ICON_WAVE_SVG,
                saveSettings, presetWave, searchWaveReference, expStatsText,
                startOrRefreshWave, reattachWave, stopWave, endHereWave, setWaveEngine, isWaveTrackPlaying,
                recordWaveFeedback, skipGuardLeft, addCurrentTrackToTargetPlaylist, loadTargetPlaylistUris,
                tasteSummary, forgetTaste, setTasteMemory,
            });
        }
        if (waveWindow) waveWindow.open();
        else Spicetify.showNotification?.("Окно волны не загрузилось: переустанови SpotiFeatures (install.bat)", true);
    }

    // ------------------------------------------------------------------
    // 3. Регистрация кнопки в верхней панели и в меню профиля
    // ------------------------------------------------------------------
    try {
        if (Spicetify.Topbar?.Button) {
            const btn = new Spicetify.Topbar.Button(
                "Моя волна (бесконечный поток под твой вкус)",
                ICON_WAVE_SVG,
                openOverlay,
                false
            );
            // Группа кнопок SpotiFeatures (buttonHub.js) соберёт её в общее меню
            (window.__sfHub = window.__sfHub || []).push({ id: "wave", title: "Моя волна", desc: "Бесконечный поток под твой вкус", group: "music", order: 1, icon: ICON_WAVE_SVG, open: openOverlay, button: btn });
        }
    } catch (_) {}

    try {
        new Spicetify.Menu.Item("Моя волна", false, openOverlay).register();
    } catch (_) {}

    try {
        new Spicetify.ContextMenu.Item(
            "Моя волна отсюда",
            (uris) => { startWaveFrom(uris[0]); },
            (uris) => Array.isArray(uris) && uris.length === 1 && /^spotify:(track|artist):/.test(uris[0]),
            ICON_WAVE_SVG
        ).register();
    } catch (_) {}

    // Сигнал волне из трея (хоткеи «Больше такого» / «Не то»): true — если играет волна и сигнал учтён
    function feedbackFromOutside(isPositive) {
        if (!waveState.active || !isWaveContextActive()) return false;
        recordWaveFeedback(Boolean(isPositive));
        return true;
    }

    // Для «Моей статистики»: из какого пресета и от какого подбора трек. Не из волны — null
    function trackTag(uri) {
        const preset = waveMoodOf(uri);
        return preset ? { preset, engine: waveState.expTrackInfo?.get(uri)?.engine || (superWave() ? waveState.settings.engine : "classic") } : null;
    }

    window.__sfMyWave = { open: openOverlay, start: () => startOrRefreshWave(), startFrom: startWaveFrom, state: waveState, feedback: feedbackFromOutside, trackTag, batchLog: batchLogText, skipGuardLeft, releaseSkipGuard: () => { waveState.skipGuard = null; }, _debug: { brain: superWave, featureCache, build: buildWaveBatch, trackLeft: recordTrackLeft, saveTaste, tasteSummary, nudgeArtists, expTuning, nearTaste, artistTaste, dislikeArtists, statsText: expStatsText, feedback: recordWaveFeedback } };
})();

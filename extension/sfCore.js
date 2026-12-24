// NAME: SpotiFeatures Core
// AUTHOR: Antigravity
// DESCRIPTION: Общий модуль SpotiFeatures: поиск Spotify (Pathfinder GraphQL с живыми хэшами), аудио-данные треков (MetadataExtensionsAPI), аудио-анализ с кэшем и самопроверка совместимости после обновлений Spotify. Остальные расширения берут всё это отсюда (window.SFCore).

(function SpotiFeaturesCore() {
    if (!window.Spicetify) {
        setTimeout(SpotiFeaturesCore, 200);
        return;
    }
    if (window.SFCore) return;

    // ------------------------------------------------------------------
    // Утилиты
    // ------------------------------------------------------------------
    function shuffle(arr) {
        const a = arr.slice();
        for (let i = a.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            const tmp = a[i];
            a[i] = a[j];
            a[j] = tmp;
        }
        return a;
    }

    // Среднее модулей (на длинных массивах — с шагом, до ~60 точек)
    // Ключи песни «артист|название» — одинаковые у сингла, альбомной версии и ремастера; ремиксы и live остаются разными
    const RELEASE_NOISE = /(?:[([{]|-\s*)(?:\d{4}\s*)?(?:remaster(?:ed)?|single\s*version|album\s*version|deluxe(?:\s*edition)?|bonus\s*track|explicit|clean|original\s*version|mono|stereo)(?:\s*\d{4})?(?:\s*version)?[)\]}]?/gi;
    function songKeys(track) {
        const norm = (v) => String(v || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
        const title = norm(String(track?.name || "").toLowerCase()
            .replace(/[([{]\s*(?:feat\.?|ft\.?|featuring|with)\s+[^)\]}]*[)\]}]/g, " ")
            .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/g, " ")
            .replace(RELEASE_NOISE, " "));
        if (!title) return [];
        return (track.artists || []).map((a) => norm(typeof a === "string" ? a : a?.name)).filter(Boolean).map((a) => `${a}|${title}`);
    }

    function mean(arr) {
        if (!Array.isArray(arr) || arr.length === 0) return 0;
        let sum = 0;
        let count = 0;
        const step = Math.max(1, Math.floor(arr.length / 60));
        for (let i = 0; i < arr.length; i += step) {
            const v = Number(arr[i]);
            if (Number.isFinite(v)) {
                sum += Math.abs(v);
                count++;
            }
        }
        return count > 0 ? sum / count : 0;
    }

    // Все короткие строки из вложенного объекта (теги/дескрипторы трека)
    function collectStrings(obj, out = [], depth = 0) {
        if (!obj || depth > 4) return out;
        if (typeof obj === "string") {
            const s = obj.trim().toLowerCase();
            if (s.length >= 2 && s.length <= 45 && !s.startsWith("spotify:") && !s.startsWith("http")) out.push(s);
            return out;
        }
        if (Array.isArray(obj)) {
            for (let i = 0; i < Math.min(obj.length, 30); i++) collectStrings(obj[i], out, depth + 1);
            return out;
        }
        if (typeof obj === "object") {
            for (const val of Object.values(obj).slice(0, 30)) collectStrings(val, out, depth + 1);
        }
        return out;
    }

    // ------------------------------------------------------------------
    // Поиск: Pathfinder GraphQL. Хэши запросов берутся из текущей сборки Spotify
    // (/xpui-routes-search.js), а если не нашлись — из резервного списка для 1.3.14.
    // ------------------------------------------------------------------
    const GQL_OPS = ["searchDesktop", "searchTracks", "searchArtists", "searchAlbums", "searchPlaylists"];
    const FALLBACK_HASHES = {
        searchDesktop: "dd4baf2c2759133c5422531bda654eadd8363589991778e0496abb8b9d9a40bc",
        searchTracks: "220d098228a4eaf216b39e8c147865244959c4cc6fd82d394d88afda0b710929",
        searchArtists: "7bf95d754fdbe32c8b161fbbe54d1ae50974900df4dce4c8f1afcbcad153224d",
        searchAlbums: "202cb3305e31e5a0767ba7925f28bd728cf8f8b0217e6da43909056071cd70e9",
        searchPlaylists: "fc3a690182167dbad20ac7a03f842b97be4e9737710600874cb903f30112ad58",
    };
    const liveFound = new Set(); // какие хэши нашлись в живой сборке
    let hashesPromise = null;

    function hashes() {
        if (hashesPromise) return hashesPromise;
        hashesPromise = (async () => {
            const h = { ...FALLBACK_HASHES };
            try {
                const resp = await fetch("/xpui-routes-search.js");
                if (resp.ok) {
                    const code = await resp.text();
                    const re = new RegExp(`"(${GQL_OPS.join("|")})","query","([a-f0-9]{64})"`, "g");
                    let m;
                    while ((m = re.exec(code)) !== null) {
                        h[m[1]] = m[2];
                        liveFound.add(m[1]);
                    }
                }
            } catch (_) {}
            return h;
        })();
        return hashesPromise;
    }

    // Определение запроса: родное из Spicetify, иначе собираем по хэшу
    function defFrom(opName, h) {
        if (Spicetify.GraphQL?.Definitions?.[opName]) return Spicetify.GraphQL.Definitions[opName];
        return { name: opName, operation: "query", sha256Hash: h[opName] || FALLBACK_HASHES[opName], value: null };
    }
    async function def(opName) {
        return defFrom(opName, await hashes());
    }

    const SEARCH_DEFAULTS = {
        offset: 0,
        limit: 10,
        numberOfTopResults: 5,
        includeAudiobooks: false,
        includePreReleases: false,
        includeAlbumPreReleases: false,
        includeAuthors: false,
        includeEpisodeContentRatingsV2: false,
    };

    // Сырой ответ поиска: search("searchTracks", "phonk", { limit: 5 })
    async function search(opName, term, vars = {}) {
        if (!Spicetify.GraphQL?.Request) throw new Error("GraphQL недоступен");
        return Spicetify.GraphQL.Request(await def(opName), { ...SEARCH_DEFAULTS, ...vars, searchTerm: term });
    }

    // Сущность из элемента выдачи (разные обёртки в разных версиях)
    function entity(entry) {
        return entry?.item?.data || entry?.data || entry || null;
    }

    // Плейлисты по запросу: массив данных плейлистов (uri, name, ownerV2, images…)
    async function searchPlaylists(term, limit = 10, offset = 0) {
        const resp = await search("searchPlaylists", term, { limit, offset });
        return (resp?.data?.searchV2?.playlists?.items || [])
            .map(entity)
            .filter((d) => typeof d?.uri === "string" && d.uri.includes(":playlist:"));
    }

    // Похожие артисты («Поклонникам также нравится»). Запрос живёт в файле страницы артиста, который Spotify
    // грузит только при её открытии, поэтому хэш читаем оттуда сами, а если не вышло — берём резервный (1.3.14).
    const RELATED_OP = "queryArtistRelated";
    const RELATED_HASH = "3d031d6cb22a2aa7c8d203d49b49df731f58b1e2799cc38d9876d58771aa66f3";
    const RELATED_TTL_MS = 12 * 3600 * 1000;
    const RELATED_RETRY_MS = 5 * 60 * 1000; // после ошибки не долбим Spotify запросами
    let relatedHashPromise = null;
    const relatedCache = new Map(); // uri артиста -> { until, value: Promise }

    async function relatedDef() {
        const native = Spicetify.GraphQL?.Definitions?.[RELATED_OP];
        if (native) return native;
        if (!relatedHashPromise) {
            relatedHashPromise = fetch("/xpui-routes-artist.js")
                .then((r) => (r.ok ? r.text() : ""))
                .then((code) => code.match(new RegExp(`"${RELATED_OP}","query","([a-f0-9]{64})"`))?.[1] || RELATED_HASH)
                .catch(() => RELATED_HASH);
        }
        return { name: RELATED_OP, operation: "query", sha256Hash: await relatedHashPromise, value: null };
    }
    // Без кэша и с ошибкой наружу — для самопроверки
    async function fetchRelatedArtists(artistUri) {
        if (!Spicetify.GraphQL?.Request) throw new Error("GraphQL недоступен");
        const resp = await Spicetify.GraphQL.Request(await relatedDef(), { uri: artistUri });
        const items = resp?.data?.artistUnion?.relatedContent?.relatedArtists?.items;
        if (!Array.isArray(items)) throw new Error("Spotify не вернул похожих артистов");
        return {
            name: String(resp.data.artistUnion.profile?.name || ""),
            artists: items
                .map((a) => ({ uri: a?.uri || "", name: String(a?.profile?.name || "") }))
                .filter((a) => a.uri.startsWith("spotify:artist:") && a.name),
        };
    }
    // { name, artists: [{ uri, name }] }; при ошибке — пустой список
    function relatedArtists(artistUri) {
        const hit = relatedCache.get(artistUri);
        if (hit && Date.now() < hit.until) return hit.value;
        const entry = { until: Date.now() + RELATED_TTL_MS, value: null };
        entry.value = fetchRelatedArtists(artistUri).catch((err) => {
            entry.until = Date.now() + RELATED_RETRY_MS;
            console.warn("[SFCore] related artists failed:", err);
            return { name: "", artists: [] };
        });
        relatedCache.set(artistUri, entry);
        if (relatedCache.size > 300) relatedCache.delete(relatedCache.keys().next().value);
        return entry.value;
    }

    async function trackName(uri) {
        try {
            const native = Spicetify.GraphQL?.Definitions?.getTrackName;
            const resp = await Spicetify.GraphQL.Request(native || {
                name: "getTrackName", operation: "query", value: null,
                sha256Hash: "3dee761788854e8dd9239e13ce0d712da031fb8c2036f096a1c765062b410660",
            }, { uri });
            return String(resp?.data?.trackUnion?.name || "");
        } catch (_) {
            return "";
        }
    }

    // ------------------------------------------------------------------
    // Аудио-данные треков: MetadataExtensionsAPI.
    // Рабочий формат: fetch([uri, ...ext], [uri, ...ext], …) → { uri: { ext: data } }
    // ------------------------------------------------------------------
    const EXT = {
        TRACK_DESCRIPTOR: 6,
        TRACK_EXTRA_DESCRIPTORS: 94,
        TRACK_EXTRA_AUDIO_ATTRIBUTES: 95,
        VOCAL_ACTIVITY: 218,
        AUDIO_ATTRIBUTES_V2: 222,
        THREEBAND_WAVEFORMS: 237,
    };

    function metaApi() {
        const api = Spicetify.Platform?.MetadataExtensionsAPI || Spicetify.Platform?.PlaylistAPI?._metadataExtensionsAPI;
        return api && typeof api.fetch === "function" ? api : null;
    }

    async function fetchExtensions(uris, exts, onProgress) {
        const api = metaApi();
        const out = {};
        if (!api || !uris.length) return out;
        const unique = Array.from(new Set(uris));
        for (let i = 0; i < unique.length; i += 75) {
            const slice = unique.slice(i, i + 75);
            if (onProgress) onProgress(Math.min(i + slice.length, unique.length), unique.length);
            let resp = null;
            try {
                resp = await api.fetch(...slice.map((u) => [u, ...exts]));
            } catch (_) {
                // часть расширений может быть недоступна — повторяем с гарантированными
                try {
                    resp = await api.fetch(...slice.map((u) => [u, EXT.AUDIO_ATTRIBUTES_V2, EXT.THREEBAND_WAVEFORMS]));
                } catch (err) {
                    console.warn(`[SFCore] нет данных о ${slice.length} треках:`, err); // видно в отчёте
                }
            }
            if (!resp || typeof resp !== "object") continue;
            for (const uri of slice) if (resp[uri]) out[uri] = resp[uri];
        }
        return out;
    }

    // Громкость/спектр по трёхполосной волновой форме. energy — в своей шкале (не 0..1 Spotify)
    function waveformMetrics(wf) {
        if (!wf || (!wf.lows?.length && !wf.mids?.length && !wf.highs?.length)) return null;
        const low = mean(wf.lows);
        const mid = mean(wf.mids);
        const high = mean(wf.highs);
        const total = low + mid + high;
        if (total <= 0) return null;
        const scale = total > 3 ? 255 * 3 : 3; // значения бывают 0..1 или 0..255
        return { energy: Math.min(1, total / scale), bassRatio: low / total, highRatio: high / total };
    }

    // Часть данных о треке Spotify сам не расшифровывает и отдаёт байты protobuf { typeUrl, value }.
    // onField(номер, тип, начало, конец) — для каждого поля с содержимым (тип 2 — строка/байты, 5 — float)
    function protoBytes(raw) {
        const bytes = raw?.value;
        if (!bytes || typeof bytes !== "object" || !(bytes.length > 0)) return null;
        return bytes.buffer && bytes.subarray ? bytes : Uint8Array.from(bytes);
    }
    function protoFields(view, p, end, onField) {
        const varint = () => {
            let v = 0, shift = 1;
            for (;;) {
                if (p >= end) throw new Error("обрыв");
                const b = view[p++];
                v += (b & 127) * shift;
                if (b < 128) return v;
                shift *= 128;
            }
        };
        while (p < end) {
            const key = varint();
            const type = key & 7;
            if (type === 0) { varint(); continue; }
            if (type !== 1 && type !== 2 && type !== 5) throw new Error("неизвестное поле");
            const len = type === 2 ? varint() : type === 5 ? 4 : 8;
            if (p + len > end) throw new Error("обрыв");
            onField(Math.floor(key / 8), type, p, p + len);
            p += len;
        }
    }

    // Жанры и настроения трека (TRACK_DESCRIPTOR): список меток { 1: название, 2: вес 0..1, … } → [{ text, weight }]
    function descriptors(raw) {
        try {
            const tag = (text, weight) => ({ text: String(text || "").trim().toLowerCase(), weight: Number(weight) || 0 });
            if (Array.isArray(raw?.descriptors)) return raw.descriptors.map((d) => tag(d?.text, d?.weight)).filter((d) => d.text);
            const view = protoBytes(raw);
            if (!view) return [];
            const out = [];
            protoFields(view, 0, view.length, (no, type, from, to) => {
                if (no !== 1 || type !== 2) return;
                let text = "", weight = 0;
                protoFields(view, from, to, (n, t, a, b) => {
                    if (n === 1 && t === 2) text = String.fromCharCode(...view.subarray(a, b)); // названия — латиницей
                    else if (n === 2 && t === 5) weight = new DataView(Uint8Array.from(view.subarray(a, b)).buffer).getFloat32(0, true);
                });
                if (text) out.push(tag(text, weight));
            });
            return out;
        } catch (_) {
            return []; // формат поменялся — жанров просто нет
        }
    }

    // Сколько в треке вокала (VOCAL_ACTIVITY): 0..1 — доля времени, где слышен голос; null — данных нет.
    // Внутри — кривая ~70 точек в секунду (поле 5): 13–14 — голоса нет, 64 и выше — есть
    const VOICE_LEVEL = 64;
    function vocalShare(raw) {
        try {
            const view = protoBytes(raw);
            if (!view) return null;
            let share = null;
            protoFields(view, 0, view.length, (no, type, from, to) => {
                if (no !== 5 || type !== 2 || to === from) return;
                let voiced = 0;
                for (let i = from; i < to; i++) if (view[i] >= VOICE_LEVEL) voiced++;
                share = voiced / (to - from);
            });
            return share;
        } catch (_) {
            return null;
        }
    }

    // ------------------------------------------------------------------
    // Аудио-анализ (доли, такты, сегменты, темп, громкость) — общий кэш для всех расширений
    // ------------------------------------------------------------------
    const analysisCache = new Map();
    function analysis(uri) {
        if (!uri || !uri.startsWith("spotify:track:")) return Promise.resolve(null);
        if (analysisCache.has(uri)) return analysisCache.get(uri);
        const id = uri.split(":").pop();
        // синхронная ошибка API не должна вылетать наружу — всё через промис
        const pr = new Promise((resolve) =>
            resolve(
                typeof Spicetify.getAudioData === "function"
                    ? Spicetify.getAudioData(uri)
                    : Spicetify.CosmosAsync?.get?.(`https://spclient.wg.spotify.com/audio-attributes/v1/audio-analysis/${id}?format=json`)
            )
        )
            .then((a) => (a && typeof a === "object" && (a.track || a.beats || a.segments) ? a : null))
            .catch(() => null);
        analysisCache.set(uri, pr);
        pr.then((a) => { if (!a) setTimeout(() => analysisCache.delete(uri), 60000); }); // неудачу пробуем позже
        // полный анализ трека весит сотни КБ — держим немного, расширения кэшируют свои выжимки сами
        if (analysisCache.size > 40) analysisCache.delete(analysisCache.keys().next().value);
        return pr;
    }

    // ------------------------------------------------------------------
    // Неполный запуск. Spicetify (2.46.7) забирает внутренние API Spotify одним проходом при старте, и что в этот
    // момент ещё не готово, остаётся пустым до перезапуска. Без PlayerAPI нет ни данных о треке, ни CosmosAsync:
    // F7 и статистика не видят музыку, «Моя волна» и плагины вроде Split Zen Mode не стартуют. Забираем недостающее
    // ещё раз — остальное Spicetify и расширения дождутся сами.
    // ------------------------------------------------------------------
    const HEAL_EVERY_MS = 500;
    const HEAL_FOR_MS = 120000;
    const NEEDED_APIS = ["PlayerAPI", "PlaylistAPI", "RootlistAPI", "LibraryAPI", "PlaybackAPI", "MetadataExtensionsAPI"];

    function healPlatform(startedAt) {
        const platform = Spicetify.Platform;
        const missing = NEEDED_APIS.filter((name) => !platform?.[name]);
        if (!missing.length) return;
        const registry = platform?.Registry;
        const keys = typeof registry?._map?.keys === "function" ? Array.from(registry._map.keys()) : [];
        for (const name of missing) {
            const key = keys.find((k) => k?.description === name);
            if (!key) continue;
            try {
                const api = registry.resolve(key);
                if (!api) continue;
                platform[name] = api;
            } catch (_) {
                continue; // ещё не готово
            }
            console.warn(`[SFCore] При запуске Spicetify остался без ${name} — подключил повторно.`);
            if (name === "PlayerAPI") announceTrack();
        }
        if (Date.now() - startedAt < HEAL_FOR_MS) setTimeout(() => healPlatform(startedAt), HEAL_EVERY_MS);
    }

    // О треке, который уже играет, Spicetify после этого сам не сообщит — расширения узнали бы только о следующем
    function announceTrack(attempt = 0) {
        const data = Spicetify.Player?.data;
        if (!data?.item) {
            if (attempt < 12) setTimeout(() => announceTrack(attempt + 1), 250);
            return;
        }
        const event = new Event("songchange");
        event.data = data;
        Spicetify.Player.dispatchEvent?.(event);
    }
    setTimeout(() => healPlatform(Date.now()), 1000); // сначала даём сделать это самому Spicetify

    // ------------------------------------------------------------------
    // Выключение звука. Spicetify (2.46.7) делает setMute/toggleMute кликом по .volume-bar__icon-button,
    // а в Spotify 1.3.14 такого элемента нет: вызов молча ничего не делал (Ctrl+Alt+End, кнопка звука
    // в Моей волне, mute в Volume Saver). Кликаем по нынешней кнопке, а без неё — через MuteHelper самого Spotify
    // (он помнит громкость до выключения) или, если нет и его, через громкость.
    // ------------------------------------------------------------------
    (function fixMute() {
        const P = Spicetify.Player;
        if (!P || typeof P.setMute !== "function" || typeof P.getMute !== "function") return;
        const nativeSetMute = P.setMute;
        let volumeBeforeMute = 0;
        P.setMute = function (on) {
            const want = Boolean(on);
            if (want === Boolean(P.getMute())) return;
            if (document.querySelector(".volume-bar__icon-button")) return nativeSetMute.call(P, want);
            const btn = document.querySelector('button[data-testid="volume-bar-toggle-mute-button"]');
            if (btn && !btn.disabled) return btn.click();
            const helper = Spicetify.Platform?.PlaybackAPI?.getMuteHelper?.();
            if (typeof helper?.mute === "function" && typeof helper.unmute === "function") {
                if (want) helper.mute(); else helper.unmute();
                return;
            }
            if (want) {
                volumeBeforeMute = Number(P.getVolume()) || 0;
                P.setVolume(0);
            } else {
                P.setVolume(volumeBeforeMute || window.__sfVolumeSaver?.getSaved?.()?.volume || 0.5);
            }
        };
    })();

    // ------------------------------------------------------------------
    // Самопроверка совместимости. После обновления Spotify внутренние API, хэши поиска
    // и вёрстка могут поменяться — вместо тихой поломки показываем, что именно отвалилось.
    // ------------------------------------------------------------------
    const HEALTH_KEY = "sf:healthLast_v1";
    const results = new Map(); // id -> { id, label, status: ok|warn|fail|skip, detail, features }
    const listeners = new Set();
    let running = null;

    function spotifyVersion() {
        const p = Spicetify.Platform || {};
        return String(
            p.version || p.PlatformData?.client_version_triple || p.PlatformData?.event_sender_context_information?.client_version_string || "?"
        );
    }

    function setResult(id, label, status, detail, features) {
        results.set(id, { id, label, status, detail: detail || "", features: features || "" });
        listeners.forEach((fn) => { try { fn(list()); } catch (_) {} });
    }
    function list() {
        return Array.from(results.values());
    }

    const has = (obj, ...names) => names.every((n) => obj && typeof obj[n] === "function");

    const CHECKS = [
        {
            id: "search",
            label: "Поиск Spotify",
            features: "выпадающий поиск, карта жанров, Моя волна, Focus DJ",
            run: async () => {
                if (!Spicetify.GraphQL?.Request) return ["fail", "нет Spicetify.GraphQL"];
                await hashes();
                const missing = GQL_OPS.filter((op) => !liveFound.has(op) && !Spicetify.GraphQL?.Definitions?.[op]);
                let items = [];
                try {
                    items = await searchPlaylists("lofi", 2);
                } catch (e) {
                    return ["fail", "запрос поиска не прошёл" + (missing.length ? ` (не найдены ключи: ${missing.join(", ")})` : "")];
                }
                if (!items.length) return ["fail", "поиск вернул пустой ответ"];
                if (missing.length) return ["warn", `работает на запасных ключах: ${missing.join(", ")}`];
                return ["ok", ""];
            },
        },
        {
            id: "meta",
            label: "Аудио-данные треков",
            features: "Моя волна, Smart Splitter",
            run: async () => {
                if (!metaApi()) return ["fail", "нет MetadataExtensionsAPI"];
                const uri = Spicetify.Player?.data?.item?.uri || "";
                if (!uri.startsWith("spotify:track:")) return ["skip", "включи любой трек, чтобы проверить"];
                const resp = await fetchExtensions([uri], [EXT.AUDIO_ATTRIBUTES_V2, EXT.THREEBAND_WAVEFORMS, EXT.TRACK_DESCRIPTOR, EXT.VOCAL_ACTIVITY]);
                const d = resp[uri];
                if (!d) return ["fail", "Spotify не вернул данные о треке"];
                if (!d[EXT.AUDIO_ATTRIBUTES_V2] && !d[EXT.THREEBAND_WAVEFORMS]) return ["warn", "данные пришли в незнакомом виде"];
                // Расшифровываем сами: если формат сменится, фильтры волны молча перестанут работать — лучше сказать
                const unread = [];
                if (protoBytes(d[EXT.TRACK_DESCRIPTOR]) && !descriptors(d[EXT.TRACK_DESCRIPTOR]).length) unread.push("жанры и настроение");
                if (protoBytes(d[EXT.VOCAL_ACTIVITY]) && vocalShare(d[EXT.VOCAL_ACTIVITY]) === null) unread.push("вокал");
                if (unread.length) return ["warn", `не читаются: ${unread.join(", ")} — фильтры Моей волны неточны`];
                return ["ok", ""];
            },
        },
        {
            id: "related",
            label: "Похожие артисты",
            features: "Моя волна: новые артисты и вкус шире одного артиста",
            run: async () => {
                const uri = Spicetify.Player?.data?.item?.artists?.[0]?.uri || "";
                if (!uri.startsWith("spotify:artist:")) return ["skip", "включи любой трек, чтобы проверить"];
                try {
                    await fetchRelatedArtists(uri); // пустой список — не ошибка: у малоизвестных артистов похожих нет
                    return ["ok", ""];
                } catch (e) {
                    return ["warn", `${e?.message || e} — волна работает, но подбирает из более узкого круга`];
                }
            },
        },
        {
            id: "analysis",
            label: "Аудио-анализ",
            features: "визуалайзер в такт, проверка треков в Моей волне",
            run: async () => {
                const uri = Spicetify.Player?.data?.item?.uri || "";
                if (!uri.startsWith("spotify:track:")) return ["skip", "включи любой трек, чтобы проверить"];
                const a = await analysis(uri);
                if (!a) return ["fail", "анализ трека недоступен"];
                if (!(Number(a.track?.tempo) > 0) || !Array.isArray(a.beats)) return ["warn", "анализ без темпа или долей"];
                return ["ok", ""];
            },
        },
        {
            id: "player",
            label: "Управление плеером",
            features: "Моя волна, Focus DJ, Quick Add, горячие клавиши трея",
            run: async () => {
                const P = Spicetify.Player;
                const api = Spicetify.Platform?.PlayerAPI;
                const miss = [];
                if (!has(P, "next", "back", "togglePlay", "seek", "getProgress", "setVolume", "getVolume")) miss.push("Spicetify.Player");
                if (!has(api, "play")) miss.push("PlayerAPI.play");
                if (!has(api, "addToQueue")) miss.push("PlayerAPI.addToQueue");
                return miss.length ? ["fail", "нет: " + miss.join(", ")] : ["ok", ""];
            },
        },
        {
            id: "library",
            label: "Плейлисты и библиотека",
            features: "Quick Add, Deduplicator, Splitter, Моя волна",
            run: async () => {
                const pl = Spicetify.Platform?.PlaylistAPI;
                const miss = [];
                if (!has(pl, "getContents", "add", "remove")) miss.push("PlaylistAPI");
                if (!has(Spicetify.Platform?.LibraryAPI, "getTracks")) miss.push("LibraryAPI.getTracks");
                if (!Spicetify.Platform?.RootlistAPI) miss.push("RootlistAPI");
                return miss.length ? ["fail", "нет: " + miss.join(", ")] : ["ok", ""];
            },
        },
        {
            id: "window",
            label: "Кнопки окна",
            features: "прозрачные кнопки окна в Theme Studio",
            run: async () => {
                const native = Spicetify.Platform?.NativeAPI;
                const ws = Spicetify.Platform?.FocusMainWindowAPI?._windowStateClient;
                if (!has(native, "setWindowButtonsVisibility")) return ["warn", "нет NativeAPI.setWindowButtonsVisibility"];
                if (!has(ws, "setWindowState", "closeWindow")) return ["warn", "нет управления окном (свернуть/развернуть/закрыть)"];
                return ["ok", ""];
            },
        },
        {
            id: "layout",
            label: "Вёрстка Spotify",
            features: "Theme Studio (прозрачные панели, обои), выпадающий поиск",
            run: async () => {
                const parts = [
                    [".Root__main-view", "основная область"],
                    [".Root__nav-bar, [data-testid='left-sidebar-container']", "левая панель"],
                    [".Root__now-playing-bar", "нижний плеер"],
                    [".Root__top-container", "корневой контейнер"],
                    ["input[data-top-bar-search='true'], #global-nav-bar [role='combobox']", "строка поиска"],
                ];
                const miss = parts.filter(([sel]) => !document.querySelector(sel)).map(([, name]) => name);
                if (miss.length >= 3) return ["fail", "не найдено: " + miss.join(", ")];
                if (miss.length) return ["warn", "не найдено: " + miss.join(", ")];
                return ["ok", ""];
            },
        },
        {
            id: "ui",
            label: "Кнопки и меню Spotify",
            features: "кнопки в верхней панели, меню профиля, контекстные меню",
            run: async () => {
                const miss = [];
                if (!Spicetify.Topbar?.Button) miss.push("Topbar");
                if (!Spicetify.Menu?.Item) miss.push("Menu");
                if (!Spicetify.ContextMenu?.Item) miss.push("ContextMenu");
                if (!Spicetify.PopupModal?.display) miss.push("PopupModal");
                if (!Spicetify.Playbar?.Button) miss.push("Playbar");
                return miss.length ? ["fail", "нет: " + miss.join(", ")] : ["ok", ""];
            },
        },
    ];

    // Все CSS-классы Spotify. Стили страниц грузятся лениво (стили плейлиста — только когда открыт плейлист),
    // поэтому читаем не document.styleSheets, а все CSS-файлы из карты webpack в /xpui-snapshot.js (miniCssF).
    // Обфусцированные имена (venMPE3Qit…) меняются при обновлениях — так расширения узнают, что их правила
    // больше ни к чему не цепляются. Результат кэшируется до перезапуска.
    let cssClassesPromise = null;
    const classesIn = (cssText, set) => {
        const re = /\.(-?[A-Za-z_][\w-]*)/g;
        let m;
        while ((m = re.exec(cssText))) set.add(m[1]);
        return set;
    };
    async function loadSpotifyCssClasses() {
        const snap = await fetch("/xpui-snapshot.js").then((r) => (r.ok ? r.text() : ""));
        // n.f.miniCss: какие чанки имеют CSS ({1328:1,1942:1,…}); n.miniCssF: имя файла чанка ({1328:"xpui-pip-…"}),
        // чанк без имени лежит как <номер>.css
        const withCss = snap.match(/f\.miniCss=[\s\S]{0,200}?\(\{([\d:,]+)\}\)\[/);
        const named = snap.match(/miniCssF=\w+=>""\+\(\(\{([^}]*)\}\)/);
        const nameOf = new Map();
        if (named) (named[1].match(/\d+:"[\w-]+"/g) || []).forEach((x) => { const [id, n] = x.split(":"); nameOf.set(id, n.slice(1, -1)); });
        const names = new Set(["xpui-snapshot"]);
        if (withCss) withCss[1].split(",").forEach((x) => { const id = x.split(":")[0]; if (id) names.add(nameOf.get(id) || id); });
        else nameOf.forEach((n) => names.add(n));
        const set = new Set();
        const files = Array.from(names);
        let read = 0;
        for (let i = 0; i < files.length; i += 12) {
            const chunk = await Promise.all(
                files.slice(i, i + 12).map((f) => fetch(`/${f}.css`).then((r) => (r.ok ? r.text() : "")).catch(() => ""))
            );
            chunk.forEach((t) => { if (t) { read++; classesIn(t, set); } });
        }
        if (read < 3 || set.size < 200) throw new Error(`прочитано CSS-файлов: ${read}`);
        return set;
    }
    function spotifyCssClasses() {
        if (!cssClassesPromise) {
            cssClassesPromise = loadSpotifyCssClasses().catch((e) => {
                cssClassesPromise = null; // в следующий раз попробуем снова
                throw e;
            });
        }
        return cssClassesPromise;
    }
    // Какие классы из селекторов нашего CSS-текста отсутствуют в стилях Spotify.
    // scope — учитывать только селекторы, содержащие эту строку; свои sf-* классы игнорируются.
    async function missingCssClasses(cssText, opts) {
        const scope = opts?.scope || "";
        const ignore = opts?.ignore || /^sf-/;
        const wanted = new Set();
        const re = /([^{}]+)\{/g;
        const text = String(cssText || "").replace(/\/\*[\s\S]*?\*\//g, " "); // комментарии — не селекторы
        let m;
        while ((m = re.exec(text))) {
            const sel = m[1];
            if (scope && !sel.includes(scope)) continue;
            (sel.match(/\.[A-Za-z_][\w-]*/g) || []).forEach((c) => { if (!ignore.test(c.slice(1))) wanted.add(c.slice(1)); });
        }
        let have;
        try { have = await spotifyCssClasses(); } catch (_) { return null; } // не смогли прочитать стили — без выводов
        return { total: wanted.size, missing: Array.from(wanted).filter((c) => !have.has(c)) };
    }

    // Расширения могут добавить свою проверку: SFCore.health.register({ id, label, features, run })
    function registerCheck(check) {
        if (!check || !check.id || typeof check.run !== "function") return;
        const i = CHECKS.findIndex((c) => c.id === check.id);
        if (i >= 0) CHECKS[i] = check; else CHECKS.push(check);
    }

    async function runChecks() {
        if (running) return running;
        running = (async () => {
            for (const c of CHECKS) {
                let res;
                try {
                    res = await Promise.race([c.run(), new Promise((r) => setTimeout(() => r(["warn", "проверка не ответила за 8 с"]), 8000))]);
                } catch (e) {
                    res = ["fail", String(e?.message || e)];
                }
                setResult(c.id, c.label, res[0], res[1], c.features);
            }
            return list();
        })();
        try {
            return await running;
        } finally {
            running = null;
        }
    }

    // Расширения сообщают о проблемах, которые видны только во время работы (например, вёрстка текста песни)
    function report(id, label, status, detail, features) {
        const prev = results.get(id);
        if (prev && prev.status === status && prev.detail === (detail || "")) return;
        setResult(id, label, status, detail, features);
        if (status === "fail" || status === "warn") notifyIfNeeded();
    }

    // Уведомляем один раз на набор проблем и версию Spotify, без спама при каждом запуске
    function notifyIfNeeded() {
        const bad = list().filter((r) => r.status === "fail" || r.status === "warn");
        const version = spotifyVersion();
        let last = null;
        try { last = JSON.parse(Spicetify.LocalStorage.get(HEALTH_KEY) || "null"); } catch (_) {}
        const sig = bad.map((r) => r.id + ":" + r.status).sort().join(",");
        const state = { version, sig, at: Date.now(), results: list() };
        try { Spicetify.LocalStorage.set(HEALTH_KEY, JSON.stringify(state)); } catch (_) {}
        if (!bad.length) return;
        if (last && last.version === version && last.sig === sig) return;
        const fails = bad.filter((r) => r.status === "fail");
        const names = (fails.length ? fails : bad).map((r) => r.label).join(", ");
        const updated = last && last.version && last.version !== version ? `после обновления Spotify до ${version} ` : "";
        Spicetify.showNotification?.(
            fails.length
                ? `SpotiFeatures: ${updated}не работает — ${names}. Подробности в «Центре управления»`
                : `SpotiFeatures: ${updated}есть предупреждения — ${names}. Подробности в «Центре управления»`,
            Boolean(fails.length),
            9000
        );
    }

    // Первая проверка — когда Spotify прогрузился
    (function scheduleFirstRun(attempt) {
        if (!Spicetify.Platform || !Spicetify.Player || !Spicetify.LocalStorage) {
            if (attempt < 60) setTimeout(() => scheduleFirstRun(attempt + 1), 500);
            return;
        }
        setTimeout(() => runChecks().then(notifyIfNeeded).catch(() => {}), 8000);
    })(0);

    // Журнал последних ошибок и предупреждений — для «Собрать отчёт» в Центре управления.
    // Только в памяти, до перезапуска; длинные сообщения обрезаются.
    const LOG_MAX = 80;
    const logBuf = [];
    function logPush(level, parts) {
        let msg = "";
        try {
            msg = parts.map((p) => (p instanceof Error ? `${p.name}: ${p.message}` : typeof p === "string" ? p : JSON.stringify(p))).join(" ");
        } catch (_) {
            msg = String(parts[0]);
        }
        logBuf.push({ t: new Date().toISOString().slice(11, 19), level, msg: msg.slice(0, 400) });
        if (logBuf.length > LOG_MAX) logBuf.shift();
    }
    if (!window.__sfLogHooked) {
        window.__sfLogHooked = true;
        for (const level of ["error", "warn"]) {
            const orig = console[level];
            if (typeof orig !== "function") continue;
            console[level] = function (...args) {
                try { logPush(level, args); } catch (_) {}
                return orig.apply(this, args);
            };
        }
        window.addEventListener("error", (e) => {
            const where = e.filename ? ` (${String(e.filename).split("/").pop()}:${e.lineno})` : "";
            logPush("error", [String(e.message || e.error || "error") + where]);
        });
        window.addEventListener("unhandledrejection", (e) => logPush("error", ["unhandled promise: ", e.reason instanceof Error ? e.reason : String(e.reason)]));
    }

    // «Есть ли трек в плейлисте» — точечным запросом PlaylistAPI.getItem. getContents ради одного ответа грузит
    // весь плейлист с названиями и альбомами: на большом плейлисте и занятом компьютере это секунды.
    // Запросу верим только после проверки: он должен найти трек, который в плейлисте точно есть.
    const lookupChecks = new Map(); // playlistUri -> Promise<boolean>
    function playlistLookupWorks(playlistUri) {
        const api = Spicetify.Platform?.PlaylistAPI;
        if (typeof api?.getItem !== "function") return Promise.resolve(false);
        let check = lookupChecks.get(playlistUri);
        if (!check) {
            check = (async () => {
                const page = await api.getContents(playlistUri, { offset: 0, limit: 5 });
                const known = (page?.items || []).find((r) => String(r?.uri || "").startsWith("spotify:track:"));
                if (!known) { lookupChecks.delete(playlistUri); return false; } // пустой: проверим, когда что-то появится
                return Boolean(await api.getItem(playlistUri, known.uri));
            })().catch(() => { lookupChecks.delete(playlistUri); return false; });
            lookupChecks.set(playlistUri, check);
        }
        return check;
    }
    async function playlistHas(playlistUri, trackUri) {
        const api = Spicetify.Platform.PlaylistAPI;
        if (await playlistLookupWorks(playlistUri)) {
            try {
                return Boolean(await api.getItem(playlistUri, trackUri));
            } catch (_) {
                lookupChecks.delete(playlistUri);
            }
        }
        const items = (await api.getContents(playlistUri))?.items;
        return Array.isArray(items) && items.some((r) => r?.uri === trackUri || r?.track?.uri === trackUri);
    }

    window.SFCore = {
        version: 1, // версия API ядра для расширений
        release: "1.10.0", // версия SpotiFeatures — совпадает с package.json (проверяет tests/check-syntax.js)
        utils: { shuffle, mean, collectStrings, songKeys },
        gql: { hashes, def, defFrom, search, searchPlaylists, entity, relatedArtists, trackName, FALLBACK_HASHES },
        css: { spotifyClasses: spotifyCssClasses, missingClasses: missingCssClasses },
        log: { recent: () => logBuf.slice(), push: (level, ...parts) => logPush(level, parts) },
        meta: { EXT, api: metaApi, fetch: fetchExtensions, waveformMetrics, descriptors, vocalShare },
        audio: { analysis },
        playlist: { has: playlistHas, warm: playlistLookupWorks },
        health: {
            run: runChecks,
            list,
            report,
            register: registerCheck,
            spotifyVersion,
            onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
            last: () => { try { return JSON.parse(Spicetify.LocalStorage.get(HEALTH_KEY) || "null"); } catch (_) { return null; } },
        },
    };
    window.dispatchEvent(new Event("sfcore-ready"));
})();

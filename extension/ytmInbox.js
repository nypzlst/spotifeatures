// NAME: YouTube Music Inbox (С телефона)
// AUTHOR: Antigravity
// DESCRIPTION: «📱 С телефона»: подтягивает треки из твоего плейлиста YouTube Music (доступ по ссылке) через официальный YouTube Data API, находит их в Spotify и складывает в пул. В пуле сам решаешь по каждому треку: добавить в выбранный плейлист Spotify или пропустить.

(function YtmInboxExtension() {
    if (
        !window.Spicetify ||
        !Spicetify.Player ||
        !Spicetify.Platform ||
        !Spicetify.Platform.PlaylistAPI ||
        !Spicetify.Platform.RootlistAPI ||
        !Spicetify.LocalStorage ||
        !Spicetify.PopupModal ||
        !window.SFCore
    ) {
        setTimeout(YtmInboxExtension, 400);
        return;
    }
    if (window.__sfYtmInbox) return;

    const SETTINGS_KEY = "sf:ytmInbox_v1";       // плейлист YouTube, куда добавлять, автообновление
    const API_KEY_KEY = "sf:ytmInboxApiKey_v1";  // ключ Google — отдельно: не попадает в бэкап и отчёт
    const POOL_KEY = "sf:ytmInboxPool_v1";       // пул треков со статусами
    const LIKED_SONGS_URI = "spotify:collection:tracks";
    const STYLE_ID = "sf-ytm-inbox-css";
    const POOL_LIMIT = 800;
    const MAX_PAGES = 20;                        // 20 × 50 = 1000 треков; YouTube отдаёт их с начала плейлиста
    const ALTS_KEEP = 200;                       // варианты замены храним у новых и у 200 последних решённых
    const RETRY_EMPTY_MS = 24 * 60 * 60 * 1000;  // поиск не дал ни одного варианта — повторим через сутки
    const TARGET_TTL_MS = 60 * 1000;
    const SAME_SONG_MS = 8000;                   // издания одной песни (ремастер, сингл) почти одной длины; дальше — скорее другая песня
    const LIKED_PAGE = 500;
    const LIKED_MAX = 10000;
    const LIKED_TTL_MS = 10 * 60 * 1000;         // всю медиатеку (для поиска других изданий) перечитываем не чаще
    const SYNC_EVERY_MS = 30 * 60 * 1000;
    const FIRST_SYNC_MS = 20 * 1000;
    const ICON_PHONE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M4.5 0A1.5 1.5 0 0 0 3 1.5v13A1.5 1.5 0 0 0 4.5 16h7a1.5 1.5 0 0 0 1.5-1.5v-13A1.5 1.5 0 0 0 11.5 0h-7zM4 2h8v10.5H4V2zm4 11.2a.9.9 0 1 1 0 1.8.9.9 0 0 1 0-1.8z"/><path d="M9.6 4.1v3.7a1.3 1.3 0 1 1-.8-1.2V4.6L7 5v3.6a1.3 1.3 0 1 1-.8-1.2V4.5l3.4-.6v.2z"/></svg>`;

    // ------------------------------------------------------------------
    // Хранилище
    // ------------------------------------------------------------------
    function readJson(key, fallback) {
        try {
            const v = JSON.parse(Spicetify.LocalStorage.get(key) || "null");
            return v && typeof v === "object" ? v : fallback;
        } catch (_) {
            return fallback;
        }
    }

    function loadSettings() {
        const s = readJson(SETTINGS_KEY, {});
        return {
            playlistId: typeof s.playlistId === "string" ? s.playlistId : "",
            targetUri: typeof s.targetUri === "string" ? s.targetUri : "",
            targetName: typeof s.targetName === "string" ? s.targetName : "",
            autoSync: s.autoSync !== false,
            notify: s.notify !== false,
        };
    }
    let settings = loadSettings();
    const saveSettings = () => Spicetify.LocalStorage.set(SETTINGS_KEY, JSON.stringify(settings));
    const apiKey = () => String(Spicetify.LocalStorage.get(API_KEY_KEY) || "").trim();

    function loadPool() {
        const p = readJson(POOL_KEY, {});
        return {
            items: Array.isArray(p.items) ? p.items.filter((x) => x && typeof x.videoId === "string") : [],
            lastSync: Number(p.lastSync) || 0,
            lastError: typeof p.lastError === "string" ? p.lastError : "",
            truncated: p.truncated === true,
        };
    }
    let pool = loadPool();

    function savePool() {
        const decided = pool.items
            .filter((x) => x.status !== "new")
            .sort((a, b) => (a.decidedAt || a.firstSeen || 0) - (b.decidedAt || b.firstSeen || 0));
        // Уходят старые решённые, которых уже нет в плейлисте YouTube: остальные вернулись бы как «новые»
        if (pool.items.length > POOL_LIMIT) {
            const drop = new Set(decided.filter((x) => x.gone).slice(0, pool.items.length - POOL_LIMIT).map((x) => x.videoId));
            if (drop.size) pool.items = pool.items.filter((x) => !drop.has(x.videoId));
        }
        for (const x of decided.slice(0, Math.max(0, decided.length - ALTS_KEEP))) x.alts = [];
        try {
            Spicetify.LocalStorage.set(POOL_KEY, JSON.stringify(pool));
        } catch (_) {
            // Хранилище Spotify переполнено: варианты можно найти заново, а решения по трекам терять нельзя
            for (const x of pool.items) if (x.match) x.alts = [];
            try {
                Spicetify.LocalStorage.set(POOL_KEY, JSON.stringify(pool));
            } catch (err) {
                console.warn("[YtmInbox] pool save failed:", err);
            }
        }
    }

    // Куда добавлять: свой выбор, иначе целевой плейлист Quick Add, иначе Любимые
    function target() {
        if (settings.targetUri) return { uri: settings.targetUri, name: settings.targetName || "Плейлист" };
        const qa = Spicetify.LocalStorage.get("sqa:targetPlaylistUri") || "";
        if (qa) return { uri: qa, name: Spicetify.LocalStorage.get("sqa:targetPlaylistName") || "Плейлист Quick Add" };
        return { uri: LIKED_SONGS_URI, name: "Любимые треки" };
    }

    // ------------------------------------------------------------------
    // YouTube: ссылка → id плейлиста, название ролика → артист + трек
    // ------------------------------------------------------------------
    function parsePlaylistId(input) {
        const s = String(input || "").trim();
        const m = s.match(/[?&]list=([\w-]+)/);
        if (m) return m[1];
        return /^[\w-]{12,}$/.test(s) ? s : "";
    }

    const JUNK_IN_BRACKETS = /official|video|audio|lyric|visuali[sz]er|\bmv\b|m\/v|\bhd\b|\bhq\b|\b4k\b|clip|клип|премьера|премьера клипа|music|текст|караоке/i;

    function cleanTitle(title) {
        let t = String(title || "");
        // (Official Video), [Lyrics], 【MV】 — только скобки с мусорными словами
        t = t.replace(/[([【]([^)\]】]*)[)\]】]/g, (all, inner) => (JUNK_IN_BRACKETS.test(inner) ? " " : all));
        t = t.split(/\s[|｜]\s/)[0];
        t = t.replace(/#\S+/g, " ");
        return t.replace(/\s{2,}/g, " ").trim();
    }

    // ytmusic «Artist - Topic» — название уже чистое; у клипов артист обычно в названии «Артист - Трек»
    function parseYt(rawTitle, rawChannel) {
        let channel = String(rawChannel || "").trim();
        const isTopic = / - Topic$/i.test(channel);
        channel = channel.replace(/ - Topic$/i, "").replace(/\s*VEVO$/i, "").replace(/\s*(Official|Официальный канал)$/i, "").trim();
        let title = cleanTitle(rawTitle);
        let artist = channel;
        if (!isTopic) {
            const parts = title.split(/\s+[-–—]\s+/);
            if (parts.length >= 2 && parts[0] && parts[1]) {
                artist = parts[0].trim();
                title = parts.slice(1).join(" - ").trim();
            }
        }
        return { title: title || String(rawTitle || "").trim(), artist };
    }

    // ------------------------------------------------------------------
    // Сопоставление со Spotify
    // ------------------------------------------------------------------
    function norm(s) {
        return String(s || "")
            .toLowerCase()
            .normalize("NFKD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/ё/g, "е")
            .replace(/\b(feat|ft|featuring|prod)\b\.?/g, " ")
            .replace(/[^\p{L}\p{N}]+/gu, " ")
            .trim();
    }
    const tokens = (s) => norm(s).split(" ").filter(Boolean);

    // Доля общих слов (Dice), 0..1
    function sim(a, b) {
        const ta = tokens(a);
        const tb = tokens(b);
        if (!ta.length || !tb.length) return 0;
        const sb = new Set(tb);
        const common = new Set(ta.filter((t) => sb.has(t))).size;
        return (2 * common) / (new Set(ta).size + sb.size);
    }

    const VERSION_WORDS = /\b(sped ?up|speed ?up|slowed|nightcore|remix|live|karaoke|instrumental|acoustic|cover|reverb|8d|ремикс)\b/i;

    function scoreCandidate(src, cand) {
        const titleScore = Math.max(sim(src.title, cand.name), sim(cleanTitle(src.title), cleanTitle(cand.name)));
        const artistScore = cand.artists.length
            ? Math.max(...cand.artists.map((a) => sim(src.artist, a)), sim(src.artist, cand.artists.join(" ")))
            : 0;
        // артист мог оказаться в названии (клипы без « - ») — тогда сверяем «артист + трек» целиком
        const joined = sim(`${src.artist} ${src.title}`, `${cand.artists.join(" ")} ${cand.name}`);
        let score = Math.max(0.6 * titleScore + 0.4 * artistScore, joined * 0.9);
        if (VERSION_WORDS.test(cand.name) !== VERSION_WORDS.test(`${src.title} ${src.rawTitle || ""}`)) score -= 0.3;
        return Math.max(0, Math.min(1, score));
    }

    function trackFromSearch(entry) {
        const d = SFCore.gql.entity(entry);
        if (!d || typeof d.uri !== "string" || !d.uri.startsWith("spotify:track:")) return null;
        const sources = d.albumOfTrack?.coverArt?.sources || d.album?.coverArt?.sources || [];
        const cover = (sources.slice().sort((a, b) => (a.width || 0) - (b.width || 0)).find((s) => (s.width || 0) >= 60) || sources[0] || {}).url || "";
        return {
            uri: d.uri,
            name: String(d.name || ""),
            artists: (d.artists?.items || []).map((a) => a?.profile?.name || a?.name).filter(Boolean),
            album: String(d.albumOfTrack?.name || ""),
            cover,
            durationMs: Number(d.duration?.totalMilliseconds) || 0,
        };
    }

    async function searchTracks(query, limit = 6) {
        if (!query.trim()) return [];
        const resp = await SFCore.gql.search("searchTracks", query, { limit });
        if (!resp?.data?.searchV2) throw new Error("Поиск Spotify не ответил");
        const items = resp.data.searchV2.tracksV2?.items || resp.data.searchV2.tracks?.items || [];
        return items.map(trackFromSearch).filter(Boolean);
    }

    // { match, alts, confidence: "ok" | "maybe" | "none" }
    async function findOnSpotify(src, manualQuery) {
        const queries = manualQuery
            ? [manualQuery]
            : [`${src.artist} ${src.title}`, src.title].filter((q, i, a) => q.trim() && a.indexOf(q) === i);
        const seen = new Map();
        let failed = null;
        for (const q of queries) {
            let found = [];
            try {
                found = await searchTracks(q);
            } catch (e) {
                failed = e;
            }
            for (const c of found) if (!seen.has(c.uri)) seen.set(c.uri, { ...c, score: manualQuery ? 1 - seen.size * 0.01 : scoreCandidate(src, c) });
            const best = Math.max(0, ...Array.from(seen.values()).map((c) => c.score));
            if (best >= 0.75) break;
        }
        // Сбой поиска — не «нет в Spotify»: пусть трек останется в очереди до следующей проверки
        if (failed && !seen.size) throw failed;
        const ranked = Array.from(seen.values()).sort((a, b) => b.score - a.score);
        const best = ranked[0] || null;
        const confidence = !best ? "none" : manualQuery || best.score >= 0.75 ? "ok" : best.score >= 0.45 ? "maybe" : "none";
        const strip = (c) => ({ uri: c.uri, name: c.name, artists: c.artists, album: c.album, cover: c.cover, durationMs: c.durationMs });
        return {
            match: best && confidence !== "none" ? strip(best) : null,
            alts: ranked.slice(0, 5).map(strip),
            confidence,
        };
    }

    // ------------------------------------------------------------------
    // Синхронизация с YouTube Data API v3 (playlistItems.list, 1 единица квоты за страницу)
    // ------------------------------------------------------------------
    function ytError(status, body) {
        const reason = body?.error?.errors?.[0]?.reason || body?.error?.status || "";
        if (/keyInvalid|API_KEY_INVALID/i.test(reason) || (status === 400 && /key/i.test(body?.error?.message || ""))) return "Ключ API не подходит — проверь, что скопирован целиком";
        if (/accessNotConfigured|SERVICE_DISABLED/i.test(reason)) return "В проекте Google не включён YouTube Data API v3";
        if (/quota/i.test(reason)) return "Закончилась дневная квота YouTube API — попробуй завтра";
        if (status === 404 || /playlistNotFound/i.test(reason)) return "Плейлист не найден — нужен доступ «По ссылке» или «Открытый»";
        if (status === 403) return "YouTube отказал в доступе (" + (reason || "403") + ")";
        return "YouTube ответил ошибкой " + status + (reason ? " (" + reason + ")" : "");
    }

    async function fetchPlaylistItems(playlistId, key) {
        const out = [];
        let pageToken = "";
        for (let page = 0; page < MAX_PAGES; page++) {
            const url = "https://www.googleapis.com/youtube/v3/playlistItems?part=snippet,contentDetails&maxResults=50"
                + "&playlistId=" + encodeURIComponent(playlistId)
                + "&key=" + encodeURIComponent(key)
                + (pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : "");
            let resp;
            try {
                resp = await fetch(url, { credentials: "omit" });
            } catch (_) {
                throw new Error("Нет связи с YouTube");
            }
            let body = null;
            try {
                body = await resp.json();
            } catch (_) {}
            if (!resp.ok) throw new Error(ytError(resp.status, body));
            for (const it of body?.items || []) {
                const sn = it.snippet || {};
                const videoId = it.contentDetails?.videoId || sn.resourceId?.videoId;
                if (!videoId) continue;
                if (/^(Deleted|Private) video$/i.test(sn.title || "")) continue;
                out.push({
                    videoId,
                    rawTitle: String(sn.title || ""),
                    channel: String(sn.videoOwnerChannelTitle || ""),
                    ytAddedAt: Date.parse(sn.publishedAt || "") || 0,
                    thumb: sn.thumbnails?.default?.url || "",
                });
            }
            pageToken = body?.nextPageToken || "";
            if (!pageToken) break;
        }
        out.truncated = Boolean(pageToken);
        return out;
    }

    let syncing = null;
    const listeners = new Set();
    const emit = () => listeners.forEach((fn) => { try { fn(); } catch (_) {} });

    const needsMatch = (x) => x.status === "new"
        && (!x.matchedAt || (!x.match && !x.alts?.length && Date.now() - x.matchedAt > RETRY_EMPTY_MS));

    // Подбор идёт один за раз: иначе окно и автообновление ищут одно и то же дважды
    let matching = Promise.resolve();
    function matchPending(onProgress) {
        const run = matching.then(() => runMatching(onProgress));
        matching = run.catch(() => {});
        return run;
    }
    async function runMatching(onProgress) {
        const todo = pool.items.filter(needsMatch);
        let done = 0;
        const worker = async () => {
            while (todo.length) {
                const item = todo.shift();
                try {
                    const r = await findOnSpotify({ title: item.title, artist: item.artist, rawTitle: item.rawTitle });
                    item.match = r.match;
                    item.alts = r.alts;
                    item.confidence = r.confidence;
                    item.matchedAt = Date.now();
                } catch (_) {}
                done++;
                if (onProgress) onProgress(done);
            }
        };
        await Promise.all([worker(), worker(), worker()]);
    }

    // { added, total } ; ошибки — в pool.lastError
    function sync({ silent = false } = {}) {
        if (syncing) return syncing;
        syncing = (async () => {
            const key = apiKey();
            if (!key || !settings.playlistId) {
                return { added: 0, total: pool.items.length, error: "Не настроено" };
            }
            const playlistId = settings.playlistId;
            const changed = () => settings.playlistId !== playlistId; // пока ждали YouTube, выбрали другой плейлист
            let fresh;
            try {
                fresh = await fetchPlaylistItems(playlistId, key);
            } catch (e) {
                if (changed()) return { added: 0, total: pool.items.length, error: "" };
                pool.lastError = e.message || String(e);
                savePool();
                emit();
                if (!silent) Spicetify.showNotification?.("📱 С телефона: " + pool.lastError, true);
                return { added: 0, total: pool.items.length, error: pool.lastError };
            }
            if (changed()) return { added: 0, total: pool.items.length, error: "" };
            const inPlaylist = new Set(fresh.map((x) => x.videoId));
            for (const x of pool.items) {
                if (inPlaylist.has(x.videoId)) delete x.gone;
                else x.gone = true;
            }
            const known = new Set(pool.items.map((x) => x.videoId));
            let added = 0;
            const now = Date.now();
            for (const f of fresh) {
                if (known.has(f.videoId)) continue;
                known.add(f.videoId);
                const p = parseYt(f.rawTitle, f.channel);
                pool.items.push({ ...f, title: p.title, artist: p.artist, status: "new", firstSeen: now });
                added++;
            }
            pool.lastSync = now;
            pool.lastError = "";
            pool.truncated = Boolean(fresh.truncated);
            savePool();
            emit();
            await matchPending(() => emit());
            savePool();
            emit();
            if (added && settings.notify && silent) {
                Spicetify.showNotification?.(`📱 С телефона: ${added} ${plural(added, "новый трек", "новых трека", "новых треков")}`);
            }
            return { added, total: pool.items.length, error: "" };
        })().finally(() => {
            syncing = null;
        });
        emit();
        return syncing;
    }

    function plural(n, one, few, many) {
        const m10 = n % 10;
        const m100 = n % 100;
        if (m10 === 1 && m100 !== 11) return one;
        if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
        return many;
    }

    // ------------------------------------------------------------------
    // Плейлисты Spotify
    // ------------------------------------------------------------------
    async function userPlaylists() {
        const out = [];
        const walk = (node, prefix) => {
            for (const it of Array.isArray(node?.items) ? node.items : []) {
                if (!it) continue;
                if (it.type === "folder" || Array.isArray(it.items)) {
                    walk(it, it.name ? (prefix ? prefix + " / " + it.name : it.name) : prefix);
                } else if (typeof it.uri === "string" && it.uri.includes(":playlist:")) {
                    if (it.canAdd === false && it.isOwnedBySelf === false) continue;
                    out.push({ uri: it.uri, name: (prefix ? prefix + " / " : "") + (it.name || "Без названия") });
                }
            }
        };
        try {
            walk(await Spicetify.Platform.RootlistAPI.getContents(), "");
        } catch (_) {}
        return out;
    }

    // Что уже есть в целевом плейлисте: сами треки (uris) и песни (songs) — чтобы узнать ту же песню
    // в другом издании: сингл вместо альбомной, ремастер, explicit
    let targetSet = { uri: "", uris: new Set(), songs: new Map(), at: 0 };

    // Название песни без пометок издания и гостей — как в чистке дубликатов.
    // remix, live, sped up и т. п. остаются в названии: это уже другая запись.
    const RELEASE_NOISE = /(?:[([{]|-\s*)(?:\d{4}\s*)?(?:remaster(?:ed)?|single\s*version|album\s*version|deluxe(?:\s*edition)?|bonus\s*track|explicit|clean|original\s*version|mono|stereo)(?:\s*\d{4})?(?:\s*version)?[)\]}]?/gi;
    function songTitle(name) {
        return norm(String(name || "").toLowerCase()
            .replace(/[([{]\s*(?:feat\.?|ft\.?|featuring|with)\s+[^)\]}]*[)\]}]/g, " ")
            .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/g, " ")
            .replace(RELEASE_NOISE, " "));
    }
    // «артист|песня» для каждого артиста трека: порядок и гости у изданий бывают разными
    function songKeys(track) {
        const title = songTitle(track?.name);
        if (!title) return [];
        return (track.artists || []).map((a) => norm(typeof a === "string" ? a : a?.name)).filter(Boolean).map((a) => a + "|" + title);
    }
    function remember(set, track) {
        if (!track?.uri) return;
        set.uris.add(track.uri);
        for (const k of songKeys(track)) {
            if (!set.songs.has(k)) set.songs.set(k, []);
            set.songs.get(k).push({ name: track.name, durationMs: track.durationMs || 0 });
        }
    }

    // Есть ли совпадение в целевом плейлисте: { same: true } — этот самый трек; { same: false, name } — та же
    // песня в другом издании; null — нет или плейлист ещё не прочитан
    function presence(match, set = targetSet) {
        if (!match?.uri || set.uri !== target().uri) return null;
        if (set.uris.has(match.uri)) return { same: true, name: match.name };
        for (const k of songKeys(match)) {
            const hit = (set.songs.get(k) || []).find((s) => !s.durationMs || !match.durationMs || Math.abs(s.durationMs - match.durationMs) <= SAME_SONG_MS);
            if (hit) return { same: false, name: hit.name };
        }
        return null;
    }

    // Что «Добавить уверенные» правда добавит: новые точные совпадения, которых в плейлисте нет — ни этого
    // трека, ни другого издания той же песни (такие решает человек). Из нескольких роликов одной песни — первый.
    function confident(items, set = targetSet) {
        const taken = { uri: set.uri, uris: new Set(), songs: new Map() };
        return items.filter((x) => {
            if (x.status !== "new" || !x.match || x.confidence !== "ok") return false;
            if (presence(x.match, set) || presence(x.match, taken)) return false;
            remember(taken, x.match);
            return true;
        });
    }

    // Строка плейлиста или медиатеки → { uri, name, artists, durationMs }
    function rowTrack(r) {
        const t = r?.track || r;
        const uri = t?.uri || r?.uri;
        if (typeof uri !== "string" || !uri) return null;
        const artists = (Array.isArray(t?.artists) ? t.artists : []).map((a) => (typeof a === "string" ? a : a?.name)).filter(Boolean);
        const durationMs = typeof t?.duration === "number" ? t.duration : Number(t?.duration?.milliseconds) || 0;
        return { uri, name: String(t?.name || ""), artists, durationMs };
    }

    let likedLib = { at: 0, rows: [] };
    async function likedLibrary() {
        if (likedLib.at && Date.now() - likedLib.at < LIKED_TTL_MS) return likedLib.rows;
        const api = Spicetify.Platform.LibraryAPI;
        if (!api?.getTracks) return [];
        const rows = [];
        for (let offset = 0; offset < LIKED_MAX;) {
            const page = await api.getTracks({ offset, limit: LIKED_PAGE });
            const items = Array.isArray(page?.items) ? page.items : [];
            for (const r of items) {
                const tr = rowTrack(r);
                if (tr) rows.push(tr);
            }
            offset += items.length;
            const total = Number(page?.totalLength ?? page?.unfilteredTotalLength);
            if (!items.length || (Number.isFinite(total) ? offset >= total : items.length < LIKED_PAGE)) break;
        }
        likedLib = { at: Date.now(), rows };
        return rows;
    }

    async function loadTargetSet({ force = false, strict = false } = {}) {
        const t = target();
        if (!force && targetSet.uri === t.uri && Date.now() - targetSet.at < TARGET_TTL_MS) return targetSet;
        const set = { uri: t.uri, uris: new Set(), songs: new Map(), at: 0 };
        try {
            if (t.uri === LIKED_SONGS_URI) {
                // другие издания ищем по всей медиатеке; не прочиталась — остаётся точная проверка ниже
                try {
                    for (const tr of await likedLibrary()) remember(set, tr);
                } catch (_) {}
                const cands = pool.items.map((x) => x.match?.uri).filter(Boolean);
                const api = Spicetify.Platform.LibraryAPI;
                if (cands.length && api?.contains) {
                    const res = await api.contains(...cands);
                    if (Array.isArray(res)) cands.forEach((u, i) => res[i] && set.uris.add(u));
                }
            } else {
                // Spotify отдаёт плейлист одним запросом; если вдруг частями — дочитаем
                for (let offset = 0; ;) {
                    const page = await Spicetify.Platform.PlaylistAPI.getContents(t.uri, { offset, limit: 10000 });
                    const rows = page?.items || [];
                    const before = set.uris.size;
                    for (const r of rows) remember(set, rowTrack(r));
                    offset += rows.length;
                    if (set.uris.size === before || !(offset < Number(page?.totalLength))) break;
                }
            }
        } catch (e) {
            // Не знаем, что в плейлисте, — лучше не добавить, чем добавить второй раз
            if (strict) throw e;
            return targetSet.uri === t.uri ? targetSet : set;
        }
        set.at = Date.now();
        if (target().uri === t.uri) targetSet = set; // пока читали, могли выбрать другой плейлист
        return set;
    }

    // F7 / кнопка Quick Add положили трек в тот же плейлист: отмечаем сразу, не дожидаясь перечитывания
    window.addEventListener("sf:quickadd", (e) => {
        const d = e?.detail || {};
        if (!d.trackUri || (d.status !== "added" && d.status !== "duplicate") || d.targetUri !== targetSet.uri) return;
        const known = pool.items.find((x) => x.match?.uri === d.trackUri)?.match; // название и артисты — для других изданий
        remember(targetSet, known || { uri: d.trackUri });
        emit(); // окно перерисуется, если в нём сейчас ничего не печатают и не выбирают
    });

    async function addToTarget(t, tracks) {
        if (!tracks.length) return;
        const uris = tracks.map((m) => m.uri);
        if (t.uri === LIKED_SONGS_URI) {
            await Spicetify.Platform.LibraryAPI.add({ uris, silent: true }); // сообщение показываем сами
            if (likedLib.at) likedLib.rows.push(...tracks);
        } else {
            const api = Spicetify.Platform.PlaylistAPI;
            try {
                await api.add(t.uri, uris, { after: "end" }, { silent: true });
            } catch (_) {
                await api.add(t.uri, uris, {}, { silent: true });
            }
        }
        if (targetSet.uri === t.uri) tracks.forEach((m) => remember(targetSet, m));
    }

    function setStatus(item, status) {
        item.status = status;
        item.decidedAt = Date.now();
        if (status === "added") item.addedTo = target().name;
        savePool();
        emit();
    }

    // По очереди: два быстрых нажатия не должны добавить один трек дважды.
    // onlyMissing — для «Добавить уверенные»: что уже есть в плейлисте (сам трек или другое издание), не трогаем.
    // Возвращает, сколько треков правда отправлено в плейлист.
    let adding = Promise.resolve();
    function addItems(items, { onlyMissing = false } = {}) {
        const run = adding.then(() => runAdd(items, onlyMissing));
        adding = run.catch(() => {});
        return run;
    }
    async function runAdd(items, onlyMissing) {
        if (!items.some((x) => x.match?.uri)) return 0;
        const t = target();
        // кэш на минуту, а не свежее чтение: в нём то, что мы сами только что добавили, даже если Spotify
        // ещё не успел отдать это в getContents; добавленное через F7 приходит событием sf:quickadd
        const set = await loadTargetSet({ strict: true });
        const list = onlyMissing ? confident(items, set) : items.filter((x) => x.match?.uri);
        const send = [];
        for (const x of list) {
            if (!set.uris.has(x.match.uri) && !send.some((m) => m.uri === x.match.uri)) send.push(x.match);
        }
        await addToTarget(t, send);
        const now = Date.now();
        for (const x of list) {
            x.status = "added";
            x.decidedAt = now;
            x.addedTo = t.name;
        }
        savePool();
        emit();
        return send.length;
    }

    // ------------------------------------------------------------------
    // Окно
    // ------------------------------------------------------------------
    function injectStyles() {
        if (document.getElementById(STYLE_ID)) return;
        const st = document.createElement("style");
        st.id = STYLE_ID;
        st.textContent = `
            .sf-yi { display: flex; flex-direction: column; gap: 12px; color: #fff; font-size: 13px; min-width: 560px; }
            .sf-yi-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
            .sf-yi-bar .sp { flex: 1; }
            .sf-yi-sel { max-width: 260px; background: rgba(255,255,255,0.08); color: #fff; border: 1px solid rgba(255,255,255,0.15); border-radius: 999px; padding: 6px 10px; font: inherit; font-size: 12px; }
            .sf-yi-sel option { background: #222; }
            .sf-yi-btn { border: 0; border-radius: 999px; padding: 6px 14px; font-size: 12px; font-weight: 700; cursor: pointer; background: rgba(255,255,255,0.1); color: #fff; white-space: nowrap; }
            .sf-yi-btn:hover { background: rgba(255,255,255,0.18); }
            .sf-yi-btn.main { background: #1ed760; color: #000; }
            .sf-yi-btn.main:hover { background: #3be477; }
            .sf-yi-btn:disabled { opacity: .45; cursor: default; }
            .sf-yi-tabs { display: flex; gap: 6px; flex-wrap: wrap; }
            .sf-yi-tabs button { border: 1px solid rgba(255,255,255,0.18); background: transparent; color: #fff; border-radius: 999px; padding: 5px 12px; font-size: 12px; cursor: pointer; }
            .sf-yi-tabs button.on { background: #fff; color: #000; border-color: #fff; }
            .sf-yi-status { font-size: 11px; color: rgba(255,255,255,0.5); }
            .sf-yi-status.err { color: #ff8a80; }
            .sf-yi-list { display: flex; flex-direction: column; gap: 4px; max-height: 58vh; overflow-y: auto; padding-right: 4px; }
            .sf-yi-row { display: flex; align-items: center; gap: 10px; padding: 6px 8px; border-radius: 10px; background: rgba(255,255,255,0.04); }
            .sf-yi-row:hover { background: rgba(255,255,255,0.08); }
            .sf-yi-row.dim { opacity: .55; }
            .sf-yi-cover { flex: none; width: 44px; height: 44px; border-radius: 6px; background: rgba(255,255,255,0.08) center/cover no-repeat; }
            .sf-yi-txt { flex: 1; min-width: 0; }
            .sf-yi-head { display: flex; align-items: center; gap: 6px; min-width: 0; }
            .sf-yi-head b, .sf-yi-txt > b, .sf-yi-sub, .sf-yi-txt i { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .sf-yi-txt > b, .sf-yi-sub, .sf-yi-txt i { display: block; }
            .sf-yi-head b, .sf-yi-txt > b { font-size: 13px; }
            .sf-yi-sub { font-size: 12px; color: rgba(255,255,255,0.65); }
            .sf-yi-txt i { font-style: normal; font-size: 11px; color: rgba(255,255,255,0.4); margin-top: 1px; }
            .sf-yi-tag { flex: none; font-size: 10px; font-weight: 700; line-height: 14px; padding: 1px 7px; border-radius: 999px; white-space: nowrap; }
            .sf-yi-tag.maybe { background: rgba(255,193,7,0.18); color: #ffd54f; }
            .sf-yi-tag.none { background: rgba(255,82,82,0.18); color: #ff8a80; }
            .sf-yi-tag.have { background: rgba(30,215,96,0.16); color: #1ed760; }
            .sf-yi-acts { flex: none; display: flex; gap: 4px; }
            .sf-yi-ic { width: 30px; height: 30px; border: 0; border-radius: 50%; cursor: pointer; background: rgba(255,255,255,0.08); color: #fff; font-size: 14px; line-height: 30px; padding: 0; text-align: center; }
            .sf-yi-ic:hover { background: rgba(255,255,255,0.2); }
            .sf-yi-ic.add { background: rgba(30,215,96,0.2); color: #1ed760; }
            .sf-yi-ic.add:hover { background: #1ed760; color: #000; }
            .sf-yi-ic:disabled { opacity: .35; cursor: default; }
            .sf-yi-alts { display: flex; flex-direction: column; gap: 4px; margin: -2px 0 4px 54px; padding: 8px; border-radius: 10px; background: rgba(0,0,0,0.25); }
            .sf-yi-alt { display: flex; align-items: center; gap: 8px; border: 0; background: transparent; color: #fff; text-align: left; padding: 4px 6px; border-radius: 8px; cursor: pointer; font: inherit; font-size: 12px; }
            .sf-yi-alt:hover { background: rgba(255,255,255,0.1); }
            .sf-yi-alt .sf-yi-cover { width: 30px; height: 30px; }
            .sf-yi-in { flex: 1; min-width: 0; background: rgba(0,0,0,0.3); color: #fff; border: 1px solid rgba(255,255,255,0.15); border-radius: 8px; padding: 6px 10px; font: inherit; font-size: 12px; }
            .sf-yi-empty { padding: 26px 10px; text-align: center; color: rgba(255,255,255,0.5); }
            .sf-yi-setup { display: flex; flex-direction: column; gap: 10px; }
            .sf-yi-setup ol { margin: 0; padding-left: 18px; color: rgba(255,255,255,0.75); line-height: 1.6; }
            .sf-yi-setup a { color: #1ed760; }
            .sf-yi-field { display: flex; flex-direction: column; gap: 4px; }
            .sf-yi-field label { font-size: 11px; letter-spacing: .06em; text-transform: uppercase; color: rgba(255,255,255,0.5); }
            .sf-yi-check { display: flex; align-items: center; gap: 8px; font-size: 12px; color: rgba(255,255,255,0.75); cursor: pointer; }
        `;
        document.head.appendChild(st);
    }

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined) e.textContent = text;
        return e;
    }
    function btn(cls, text, title, onClick) {
        const b = el("button", cls, text);
        b.type = "button";
        if (title) b.title = title;
        b.addEventListener("click", onClick);
        return b;
    }
    function cover(url) {
        const c = el("div", "sf-yi-cover");
        if (url && /^https:\/\//.test(url)) c.style.backgroundImage = `url("${url.replace(/"/g, "%22")}")`;
        return c;
    }
    function ago(ts) {
        if (!ts) return "ещё не обновлялось";
        const m = Math.round((Date.now() - ts) / 60000);
        if (m < 1) return "обновлено только что";
        if (m < 60) return `обновлено ${m} мин назад`;
        const h = Math.round(m / 60);
        if (h < 24) return `обновлено ${h} ч назад`;
        return "обновлено " + new Date(ts).toLocaleDateString("ru-RU");
    }

    const TABS = [
        { id: "new", label: "Новые" },
        { id: "added", label: "Добавлены" },
        { id: "skipped", label: "Пропущены" },
        { id: "all", label: "Все" },
    ];
    let view = { tab: "new", expanded: "", setup: false, drafts: new Map() };
    let renderFn = null;
    let renderQueued = false;
    // Перерисовываем только отложенно, никогда внутри обработчика клика. Окно Spicetify (PopupModal)
    // закрывается, когда клик всплывает до оверлея, а его цели нет внутри .GenericModal. Если пересобрать
    // список прямо в обработчике, нажатая кнопка уже выкинута из DOM — и окно считает клик «мимо».
    // Микрозадача (Promise.then) не годится: при настоящем клике она выполняется до проверки оверлея.
    function requestRender() {
        if (!renderFn || renderQueued) return;
        renderQueued = true;
        setTimeout(() => {
            renderQueued = false;
            if (renderFn) renderFn();
        }, 0);
    }
    // Фоновое обновление не должно мешать: настройку не трогаем, ручной поиск — пока поле в фокусе,
    // список плейлистов — пока он открыт (иначе он захлопнется)
    listeners.add(() => {
        const a = document.activeElement;
        if (!renderFn || view.setup || a?.classList?.contains("sf-yi-in") || a?.classList?.contains("sf-yi-sel")) return;
        requestRender();
    });

    function setupView(root, rerender, onReady) {
        const box = el("div", "sf-yi-setup");
        const steps = el("ol");
        [
            "В YouTube Music на телефоне создай плейлист (например «→ Spotify») и выбери доступ «По ссылке». Сохраняй туда треки, которые понравились.",
            "Нажми «Поделиться» → «Копировать ссылку» и вставь её ниже.",
            "Ключ API: console.cloud.google.com → создай проект → «APIs & Services» → «Library» → включи «YouTube Data API v3» → «Credentials» → «Create credentials» → «API key». Это бесплатно, платёжная карта не нужна.",
        ].forEach((t) => steps.append(el("li", null, t)));
        box.append(steps);

        const fPl = el("div", "sf-yi-field");
        fPl.append(el("label", null, "Ссылка на плейлист YouTube Music"));
        const inPl = el("input", "sf-yi-in");
        inPl.placeholder = "https://music.youtube.com/playlist?list=…";
        inPl.value = settings.playlistId ? "https://music.youtube.com/playlist?list=" + settings.playlistId : "";
        fPl.append(inPl);

        const fKey = el("div", "sf-yi-field");
        fKey.append(el("label", null, "Ключ YouTube Data API"));
        const inKey = el("input", "sf-yi-in");
        inKey.placeholder = "AIza…";
        inKey.type = "password";
        inKey.value = apiKey();
        fKey.append(inKey);

        const auto = el("label", "sf-yi-check");
        const autoCb = el("input");
        autoCb.type = "checkbox";
        autoCb.checked = settings.autoSync;
        auto.append(autoCb, el("span", null, "Проверять плейлист сам каждые 30 минут и при запуске Spotify"));
        const note = el("label", "sf-yi-check");
        const noteCb = el("input");
        noteCb.type = "checkbox";
        noteCb.checked = settings.notify;
        note.append(noteCb, el("span", null, "Уведомлять о новых треках"));

        const msg = el("div", "sf-yi-status");
        const bar = el("div", "sf-yi-bar");
        const saveBtn = btn("sf-yi-btn main", "Проверить и сохранить", "", async () => {
            const id = parsePlaylistId(inPl.value);
            const key = inKey.value.trim();
            if (!id) { msg.className = "sf-yi-status err"; msg.textContent = "Не вижу id плейлиста в ссылке (нужен параметр list=…)"; return; }
            if (id === "LM" || id.startsWith("LL")) { msg.className = "sf-yi-status err"; msg.textContent = "«Понравившиеся» закрыты для API — нужен свой плейлист с доступом по ссылке"; return; }
            if (!key) { msg.className = "sf-yi-status err"; msg.textContent = "Вставь ключ API"; return; }
            saveBtn.disabled = true;
            msg.className = "sf-yi-status";
            msg.textContent = "Проверяю плейлист…";
            try {
                await fetchPlaylistItems(id, key);
            } catch (e) {
                saveBtn.disabled = false;
                msg.className = "sf-yi-status err";
                msg.textContent = e.message || String(e);
                return;
            }
            Spicetify.LocalStorage.set(API_KEY_KEY, key);
            if (settings.playlistId !== id) {
                // другой плейлист — старый пул к нему не относится
                pool = { items: [], lastSync: 0, lastError: "" };
                savePool();
            }
            settings.playlistId = id;
            settings.autoSync = autoCb.checked;
            settings.notify = noteCb.checked;
            saveSettings();
            scheduleAuto();
            view.setup = false;
            rerender();
            if (onReady) onReady();
            // Если ещё идёт обновление прежнего плейлиста, новый забираем сразу после него
            Promise.resolve(syncing).catch(() => {}).then(() => sync()).catch(() => {});
        });
        bar.append(saveBtn);
        if (apiKey() && settings.playlistId) bar.append(btn("sf-yi-btn", "Отмена", "", () => { view.setup = false; rerender(); }));
        box.append(fPl, fKey, auto, note, bar, msg);
        root.append(box);
    }

    function itemRow(item, rerender) {
        const frag = document.createDocumentFragment();
        const inTarget = item.status === "new" ? presence(item.match) : null;
        const row = el("div", "sf-yi-row" + (item.status !== "new" && view.tab === "all" ? " dim" : ""));
        row.append(cover(item.match?.cover || item.thumb));

        const txt = el("div", "sf-yi-txt");
        const head = el("div", "sf-yi-head");
        head.append(el("b", null, item.match ? item.match.name : item.title));
        if (item.status === "new") {
            if (!item.matchedAt) head.append(el("span", "sf-yi-tag maybe", "ищу…"));
            else if (!item.match) head.append(el("span", "sf-yi-tag none", "нет в Spotify"));
            else if (item.confidence === "maybe") head.append(el("span", "sf-yi-tag maybe", "проверь"));
        }
        if (inTarget) {
            const tag = el("span", "sf-yi-tag have", inTarget.same ? "уже в плейлисте" : "в плейлисте другая версия");
            tag.title = inTarget.same ? `Этот трек уже есть в «${target().name}»` : `В «${target().name}» уже есть «${inTarget.name}»`;
            head.append(tag);
        }
        if (item.status === "added") head.append(el("span", "sf-yi-tag have", "→ " + (item.addedTo || "добавлен")));
        txt.append(head);
        txt.append(el("span", "sf-yi-sub", item.match ? item.match.artists.join(", ") : item.artist || "—"));
        txt.append(el("i", null, "YouTube: " + item.rawTitle + (item.channel ? " · " + item.channel.replace(/ - Topic$/i, "") : "")));
        row.append(txt);

        const acts = el("div", "sf-yi-acts");
        const play = btn("sf-yi-ic", "▶", "Включить в Spotify", () => {
            if (item.match) Promise.resolve().then(() => Spicetify.Player.playUri(item.match.uri)).catch(() => {});
        });
        play.disabled = !item.match;
        acts.append(play);
        acts.append(btn("sf-yi-ic", "⋯", "Другой вариант / найти вручную", () => {
            view.expanded = view.expanded === item.videoId ? "" : item.videoId;
            rerender();
        }));
        if (item.status !== "added") {
            const addTitle = inTarget?.same ? `Уже есть в «${target().name}» — второй раз не добавлю, только отмечу` : `Добавить в «${target().name}»`;
            const add = btn("sf-yi-ic add", "＋", addTitle, async () => {
                add.disabled = true;
                try {
                    const n = await addItems([item]);
                    rerender();
                    Spicetify.showNotification?.(`${n ? "Добавлено в" : "Уже есть в"} «${target().name}»: ${item.match.name}`);
                } catch (e) {
                    add.disabled = false;
                    Spicetify.showNotification?.("Не удалось добавить трек", true);
                }
            });
            add.disabled = !item.match;
            acts.append(add);
        }
        if (item.status === "new") acts.append(btn("sf-yi-ic", "✕", "Пропустить", () => { setStatus(item, "skipped"); rerender(); }));
        else acts.append(btn("sf-yi-ic", "↺", "Вернуть в новые", () => { setStatus(item, "new"); rerender(); }));
        row.append(acts);
        frag.append(row);

        if (view.expanded === item.videoId) frag.append(altsBox(item, rerender));
        return frag;
    }

    function altsBox(item, rerender) {
        const box = el("div", "sf-yi-alts");
        const choose = (c) => {
            item.match = c;
            item.confidence = "ok";
            view.expanded = "";
            savePool();
            rerender();
        };
        for (const c of item.alts || []) {
            if (item.match && c.uri === item.match.uri) continue;
            const a = btn("sf-yi-alt", "", "Выбрать этот трек", () => choose(c));
            const t = el("div", "sf-yi-txt");
            t.append(el("b", null, c.name), el("span", "sf-yi-sub", c.artists.join(", ") + (c.album ? " · " + c.album : "")));
            a.append(cover(c.cover), t);
            box.append(a);
        }
        const bar = el("div", "sf-yi-bar");
        const q = el("input", "sf-yi-in");
        q.placeholder = "Найти вручную: артист и название";
        q.value = view.drafts.has(item.videoId) ? view.drafts.get(item.videoId) : `${item.artist} ${item.title}`.trim();
        q.addEventListener("input", () => view.drafts.set(item.videoId, q.value));
        const go = btn("sf-yi-btn", "Искать", "", async () => {
            go.disabled = true;
            const r = await findOnSpotify(item, q.value).catch(() => null);
            go.disabled = false;
            if (r && r.alts.length) {
                item.alts = r.alts;
                item.matchedAt = Date.now();
                savePool();
                rerender();
            } else {
                Spicetify.showNotification?.("Ничего не нашлось", true);
            }
        });
        q.addEventListener("keydown", (e) => { if (e.key === "Enter") go.click(); });
        bar.append(q, go);
        box.append(bar);
        return box;
    }

    function listFor(tab) {
        const order = (a, b) => (b.ytAddedAt || b.firstSeen || 0) - (a.ytAddedAt || a.firstSeen || 0);
        const items = tab === "all" ? pool.items.slice() : pool.items.filter((x) => x.status === tab);
        if (tab === "added" || tab === "skipped") return items.sort((a, b) => (b.decidedAt || 0) - (a.decidedAt || 0));
        return items.sort(order);
    }

    async function open() {
        injectStyles();
        settings = loadSettings();
        const root = el("div", "sf-yi");
        view.setup = !apiKey() || !settings.playlistId;
        let playlists = null;
        const loadLists = () => {
            userPlaylists().then((p) => { playlists = p; if (renderFn === render && !view.setup) requestRender(); });
            loadTargetSet({ force: true }).then(() => { if (renderFn === render && !view.setup) requestRender(); });
        };

        const render = () => {
            if (!root.isConnected && renderFn === render && root.dataset.mounted) { renderFn = null; return; } // окно закрыли
            const old = root.querySelector(".sf-yi-list");
            const scroll = old && old.dataset.tab === view.tab ? old.scrollTop : 0;
            root.dataset.mounted = "1";
            root.textContent = "";
            if (view.setup) { setupView(root, requestRender, loadLists); return; }

            const t = target();
            const bar = el("div", "sf-yi-bar");
            const sel = el("select", "sf-yi-sel");
            sel.title = "Куда добавлять";
            const opts = [{ uri: LIKED_SONGS_URI, name: "❤ Любимые треки" }].concat(playlists || []);
            if (!opts.some((o) => o.uri === t.uri)) opts.push({ uri: t.uri, name: t.name });
            for (const o of opts) {
                const op = el("option", null, "→ " + o.name);
                op.value = o.uri;
                if (o.uri === t.uri) op.selected = true;
                sel.append(op);
            }
            sel.addEventListener("change", async () => {
                const o = opts.find((x) => x.uri === sel.value);
                settings.targetUri = sel.value;
                settings.targetName = o ? o.name.replace(/^❤ /, "") : "";
                saveSettings();
                sel.blur(); // выбор сделан — фоновые обновления снова можно показывать
                await loadTargetSet({ force: true });
                requestRender();
            });
            bar.append(sel, el("div", "sp"));
            const newCount = pool.items.filter((x) => x.status === "new").length;
            // плейлист ещё не прочитан — число не показываем (при нажатии всё равно сверимся с ним)
            const known = targetSet.uri === t.uri && targetSet.at > 0;
            const ready = confident(pool.items);
            const all = btn("sf-yi-btn main", "＋ Добавить уверенные" + (known ? ` (${ready.length})` : ""), "Новые треки с точным совпадением, которых ещё нет в плейлисте — ни их самих, ни другой версии", async () => {
                all.disabled = true;
                try {
                    const n = await addItems(ready, { onlyMissing: true });
                    requestRender();
                    Spicetify.showNotification?.(n ? `Добавлено в «${target().name}»: ${n}` : `Всё это уже есть в «${target().name}»`);
                } catch (_) {
                    Spicetify.showNotification?.("Не удалось добавить треки", true);
                    all.disabled = false;
                }
            });
            all.disabled = !ready.length;
            const refresh = btn("sf-yi-btn", syncing ? "Обновляю…" : "⟳ Обновить", "Забрать новые треки из YouTube", () => sync().catch(() => {}));
            refresh.disabled = Boolean(syncing);
            bar.append(all, refresh, btn("sf-yi-btn", "⚙", "Настройки", () => { view.setup = true; requestRender(); }));
            root.append(bar);

            const tabs = el("div", "sf-yi-tabs");
            for (const tb of TABS) {
                const n = tb.id === "all" ? pool.items.length : pool.items.filter((x) => x.status === tb.id).length;
                tabs.append(btn(view.tab === tb.id ? "on" : "", `${tb.label} ${n}`, "", () => { view.tab = tb.id; view.expanded = ""; requestRender(); }));
            }
            root.append(tabs);

            root.append(el("div", "sf-yi-status" + (pool.lastError ? " err" : ""), pool.lastError ? "⚠ " + pool.lastError : ago(pool.lastSync) + (newCount ? ` · новых: ${newCount}` : "")));
            if (pool.truncated) root.append(el("div", "sf-yi-status err", `⚠ В плейлисте больше ${MAX_PAGES * 50} треков, остальные не видно. Заведи новый плейлист и вставь ссылку на него в ⚙`));

            const list = el("div", "sf-yi-list");
            list.dataset.tab = view.tab;
            const items = listFor(view.tab);
            if (!items.length) {
                list.append(el("div", "sf-yi-empty", view.tab === "new"
                    ? "Новых треков нет. Сохрани трек на телефоне в свой плейлист YouTube Music — он появится здесь."
                    : "Здесь пока пусто"));
            }
            for (const it of items.slice(0, 300)) list.append(itemRow(it, requestRender));
            if (items.length > 300) list.append(el("div", "sf-yi-empty", `Показаны первые 300 из ${items.length}`));
            root.append(list);
            list.scrollTop = scroll;
        };
        renderFn = render;
        render(); // первый раз — сразу: окно ещё не показано, клик (по кнопке хаба) идёт не по нему
        Spicetify.PopupModal.display({ title: "📱 С телефона — YouTube Music", content: root, isLarge: true });

        if (!view.setup) {
            loadLists();
            // открыли окно — заберём свежее, если давно не обновлялись
            if (Date.now() - pool.lastSync > 5 * 60 * 1000) sync({ silent: true }).catch(() => {});
            matchPending(() => emit()).then(() => savePool()).catch(() => {});
        }
    }

    // ------------------------------------------------------------------
    // Автообновление
    // ------------------------------------------------------------------
    let autoTimer = null;
    function scheduleAuto() {
        clearInterval(autoTimer);
        autoTimer = null;
        if (!settings.autoSync || !settings.playlistId || !apiKey()) return;
        autoTimer = setInterval(() => sync({ silent: true }).catch(() => {}), SYNC_EVERY_MS);
    }
    setTimeout(() => {
        scheduleAuto();
        if (settings.autoSync && settings.playlistId && apiKey()) sync({ silent: true }).catch(() => {});
    }, FIRST_SYNC_MS);

    window.__sfYtmInbox = {
        open,
        sync,
        list: () => JSON.parse(JSON.stringify(pool.items)),
        newCount: () => pool.items.filter((x) => x.status === "new").length,
        _debug: { parsePlaylistId, parseYt, cleanTitle, scoreCandidate, songTitle, findOnSpotify, addItems, setStatus, matchPending, reload() { settings = loadSettings(); pool = loadPool(); } },
    };

    const button = Spicetify.Topbar?.Button ? new Spicetify.Topbar.Button("📱 С телефона", ICON_PHONE_SVG, () => open(), false) : undefined;
    (window.__sfHub = window.__sfHub || []).push({ id: "ytm-inbox", title: "С телефона", desc: "Треки из YouTube Music → в плейлист", group: "playlists", order: 3, icon: ICON_PHONE_SVG, open: () => open(), button });
})();

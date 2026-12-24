// NAME: Listening Stats (свой Wrapped в любой день)
// AUTHOR: Antigravity
// DESCRIPTION: Локальная статистика прослушиваний SpotiFeatures: считает, что и сколько ты реально слушал (IndexedDB, без серверов), и показывает свой «Wrapped» за сегодня, неделю, месяц, год или всё время — время, топ треков, артистов и альбомов, часы и дни недели, доля скипов, новые находки, плюс топ-50 в плейлист одним кликом.

(function ListeningStatsExtension() {
    if (
        !window.Spicetify ||
        !Spicetify.Player ||
        !Spicetify.Platform ||
        !Spicetify.LocalStorage ||
        !window.indexedDB
    ) {
        setTimeout(ListeningStatsExtension, 400);
        return;
    }

    const DB_NAME = "spotifeatures_stats_db";
    const DB_STORE = "plays";
    const PENDING_KEY = "sf:statsPending_v1"; // текущий трек, чтобы не терять прослушивание при перезапуске
    const REPAIR_KEY = "sf:statsRepair_v1";    // старые ложные пропуски уже исправлены (сколько)
    const REPAIR_NEAR_MS = 10000;
    const REPAIR_PAUSE_MS = 600000;
    const MAX_GAP_MS = 600000;                 // длина трека неизвестна
    const MAX_RECORDS = 60000;
    const MIN_RECORD_MS = 5000;  // короче — не пишем вообще (случайные клики)
    const PLAY_MS = 30000;       // прослушивание засчитывается с 30 с (или с половины короткого трека)
    const ICON_STATS_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M1.5 14.5h13a.5.5 0 0 1 0 1h-13A1.5 1.5 0 0 1 0 14V1.5a.5.5 0 0 1 1 0V14a.5.5 0 0 0 .5.5zM3 12V8.5a.5.5 0 0 1 .5-.5h1.5a.5.5 0 0 1 .5.5V12a.5.5 0 0 1-.5.5H3.5A.5.5 0 0 1 3 12zm4 0V4.5a.5.5 0 0 1 .5-.5H9a.5.5 0 0 1 .5.5V12a.5.5 0 0 1-.5.5H7.5A.5.5 0 0 1 7 12zm4 0V7a.5.5 0 0 1 .5-.5H13a.5.5 0 0 1 .5.5v5a.5.5 0 0 1-.5.5h-1.5a.5.5 0 0 1-.5-.5z"/></svg>`;

    // ------------------------------------------------------------------
    // IndexedDB
    // ------------------------------------------------------------------
    let dbPromise = null;
    function openDb() {
        if (dbPromise) return dbPromise;
        dbPromise = new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, 1);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(DB_STORE)) {
                    const st = db.createObjectStore(DB_STORE, { keyPath: "id", autoIncrement: true });
                    st.createIndex("ts", "ts");
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => {
                dbPromise = null;
                reject(req.error);
            };
        });
        return dbPromise;
    }

    async function addRecord(rec) {
        const db = await openDb();
        await new Promise((resolve, reject) => {
            const tx = db.transaction(DB_STORE, "readwrite");
            tx.objectStore(DB_STORE).add(rec);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
        cache = null;
        if (totals) totals.book.add(rec);
        recordsSinceTrim++;
        if (recordsSinceTrim > 200) {
            recordsSinceTrim = 0;
            trimOld().catch(() => {});
        }
    }
    let recordsSinceTrim = 0;

    async function trimOld() {
        const db = await openDb();
        const count = await new Promise((resolve) => {
            const r = db.transaction(DB_STORE).objectStore(DB_STORE).count();
            r.onsuccess = () => resolve(r.result || 0);
            r.onerror = () => resolve(0);
        });
        let extra = count - MAX_RECORDS;
        if (extra <= 0) return;
        await new Promise((resolve) => {
            const tx = db.transaction(DB_STORE, "readwrite");
            const cur = tx.objectStore(DB_STORE).index("ts").openCursor();
            cur.onsuccess = () => {
                const c = cur.result;
                if (!c || extra <= 0) return;
                c.delete();
                extra--;
                c.continue();
            };
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
        });
        cache = null;
    }

    let cache = null; // все записи в памяти, пока окно открыто
    async function allRecords() {
        if (cache) return cache;
        const db = await openDb();
        cache = await new Promise((resolve) => {
            const r = db.transaction(DB_STORE).objectStore(DB_STORE).getAll();
            r.onsuccess = () => resolve(Array.isArray(r.result) ? r.result : []);
            r.onerror = () => resolve([]);
        });
        cache.sort((a, b) => a.ts - b.ts);
        return cache;
    }

    async function clearAll() {
        const db = await openDb();
        await new Promise((resolve) => {
            const tx = db.transaction(DB_STORE, "readwrite");
            tx.objectStore(DB_STORE).clear();
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
        });
        cache = null;
        dropTotals();
    }

    // Для бэкапа в «Центре управления»
    async function exportAll() {
        return (await allRecords()).map(({ id, ...rest }) => rest);
    }
    async function importAll(list) {
        if (!Array.isArray(list) || !list.length) return 0;
        const existing = new Set((await allRecords()).map((r) => r.uri + "|" + r.ts));
        const db = await openDb();
        let added = 0;
        await new Promise((resolve, reject) => {
            const tx = db.transaction(DB_STORE, "readwrite");
            const st = tx.objectStore(DB_STORE);
            for (const r of list) {
                if (!r || typeof r.uri !== "string" || !Number.isFinite(r.ts) || !Number.isFinite(r.listenedMs)) continue;
                if (existing.has(r.uri + "|" + r.ts)) continue; // повторный импорт не дублирует
                const rec = { ...r };
                delete rec.id;
                st.add(rec);
                added++;
            }
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
        cache = null;
        dropTotals();
        // В старом бэкапе могут быть ложные пропуски: при следующем запуске Spotify проверим записи ещё раз
        if (added) try { Spicetify.LocalStorage.set(REPAIR_KEY, ""); } catch (_) {}
        return added;
    }

    // ------------------------------------------------------------------
    // Учёт: считаем реально проигранное время текущего трека
    // ------------------------------------------------------------------
    function imageUrl(item) {
        let url =
            item?.album?.images?.find?.((i) => (i?.width || 0) >= 64 && (i?.width || 0) <= 320)?.url ||
            item?.album?.images?.[0]?.url ||
            item?.images?.[0]?.url ||
            item?.metadata?.image_url ||
            "";
        if (url.startsWith("spotify:image:")) url = "https://i.scdn.co/image/" + url.slice("spotify:image:".length);
        return /^https:\/\//.test(url) ? url : "";
    }

    // Трек из «Моей волны»: какой пресет и какой подбор его поставил
    function waveTag(uri) {
        if (!String(Spicetify.Player.data?.context?.uri || Spicetify.Player.data?.context_uri || "").includes("spotifeatures-wave")) return {};
        try { return window.__sfMyWave?.trackTag?.(uri) || {}; } catch (_) { return {}; }
    }

    function snapshotItem(item) {
        const uri = item?.uri || "";
        if (!uri.startsWith("spotify:track:")) return null; // подкасты и локальные файлы не считаем
        const artists = Array.isArray(item.artists) ? item.artists.filter((a) => a && a.name) : [];
        const dur = Number(item.duration?.milliseconds ?? item.duration ?? item.metadata?.duration) || 0;
        return {
            uri,
            name: String(item.name || item.metadata?.title || "Без названия"),
            artists: artists.map((a) => String(a.name)),
            artistUris: artists.map((a) => String(a.uri || "")),
            album: String(item.album?.name || item.metadata?.album_title || ""),
            albumUri: String(item.album?.uri || item.metadata?.album_uri || ""),
            image: imageUrl(item),
            durationMs: dur,
            context: String(Spicetify.Player.data?.context?.uri || Spicetify.Player.data?.context_uri || ""),
            ...waveTag(uri),
        };
    }

    let current = null; // { ...snapshot, startedAt, listenedMs, lastTick, playing } — playing: играл ли трек с прошлого замера

    function isPlayingNow() {
        try {
            return Boolean(Spicetify.Player.isPlaying());
        } catch (_) {
            return false;
        }
    }

    function startTrack() {
        const snap = snapshotItem(Spicetify.Player.data?.item);
        current = snap ? { ...snap, startedAt: Date.now(), listenedMs: 0, lastTick: Date.now(), playing: isPlayingNow() } : null;
    }

    // Время считаем между событиями (старт, пауза, смена трека), таймер только подстраховывает: пока Spotify закрыт
    // другим окном, например игрой, его таймеры срабатывают раз в минуту и реже.
    function tick() {
        if (!current) return;
        const now = Date.now();
        const dt = now - current.lastTick;
        const wasPlaying = current.playing;
        current.lastTick = now;
        current.playing = isPlayingNow();
        // Промежуток длиннее самого трека — компьютер спал, а не играл
        if (wasPlaying && dt > 0 && dt <= (current.durationMs || MAX_GAP_MS)) current.listenedMs += dt;
    }

    function finishTrack() {
        tick();
        const c = current;
        current = null;
        try { Spicetify.LocalStorage.set(PENDING_KEY, ""); } catch (_) {}
        if (!c || c.listenedMs < MIN_RECORD_MS) return;
        // В момент старта волна могла ещё не узнать свой трек (первый в очереди, запуск Spotify)
        if (!c.preset && /spotifeatures-wave/.test(c.context)) try { Object.assign(c, window.__sfMyWave?.trackTag?.(c.uri)); } catch (_) {}
        const listened = Math.min(c.listenedMs, c.durationMs > 0 ? c.durationMs * 1.5 : c.listenedMs);
        const threshold = c.durationMs > 0 ? Math.min(PLAY_MS, c.durationMs * 0.5) : PLAY_MS;
        const d = new Date(c.startedAt);
        addRecord({
            uri: c.uri,
            name: c.name,
            artists: c.artists,
            artistUris: c.artistUris,
            album: c.album,
            albumUri: c.albumUri,
            image: c.image,
            durationMs: c.durationMs,
            context: c.context,
            ...(c.preset ? { preset: c.preset, engine: c.engine } : {}),
            ts: c.startedAt,
            hour: d.getHours(),
            weekday: (d.getDay() + 6) % 7, // 0 = понедельник
            listenedMs: Math.round(listened),
            counted: listened >= threshold,
            skipped: c.durationMs > 60000 ? listened < Math.min(PLAY_MS, c.durationMs * 0.5) : false,
        }).catch(() => {});
    }

    // При перезапуске Spotify дописываем то, что успели послушать до него
    function restorePending() {
        let p = null;
        try { p = JSON.parse(Spicetify.LocalStorage.get(PENDING_KEY) || "null"); } catch (_) {}
        try { Spicetify.LocalStorage.set(PENDING_KEY, ""); } catch (_) {}
        if (!p || typeof p.uri !== "string" || !(p.listenedMs > 0)) return;
        if (Date.now() - (p.savedAt || 0) > 6 * 3600 * 1000) return;
        current = { ...p, lastTick: Date.now(), playing: false }; // пока Spotify был закрыт, ничего не играло
        finishTrack();
    }

    function savePending() {
        if (!current) return;
        tick();
        try {
            Spicetify.LocalStorage.set(PENDING_KEY, JSON.stringify({ ...current, savedAt: Date.now() }));
        } catch (_) {}
    }

    // Прежние версии (до 1.8.1 включительно) теряли время, пока Spotify был закрыт другим окном: дослушанный трек попадал в историю как
    // пропуск на 5-й секунде. Один раз исправляем записи, где видно, что трек доиграл: следующий начался ровно через
    // его длину, или «Супер-волна» запомнила его дослушанным. Прежнее время остаётся в записи (was).
    async function repairOldRecords() {
        if (Spicetify.LocalStorage.get(REPAIR_KEY)) return 0;
        const finished = new Map(); // uri -> когда доиграл
        try {
            for (const [uri, liked, , ts] of JSON.parse(Spicetify.LocalStorage.get("sf:myWaveBrain_v1") || "{}").examples || []) if (liked > 0) finished.set(uri, ts);
        } catch (_) {}
        const records = (await allRecords()).slice();
        const played = (r, end) => end - r.ts;
        const wrong = records.filter((r, i) => {
            if (!(r.durationMs > 60000) || r.listenedMs >= r.durationMs * 0.6) return false;
            const next = records[i + 1];
            if (next && Math.abs(played(r, next.ts) - r.durationMs) <= REPAIR_NEAR_MS) return true;
            const end = finished.get(r.uri);
            return end > 0 && played(r, end) >= r.durationMs * 0.8 && played(r, end) <= r.durationMs + REPAIR_PAUSE_MS;
        });
        if (wrong.length) {
            const db = await openDb();
            await new Promise((resolve, reject) => {
                const tx = db.transaction(DB_STORE, "readwrite");
                const st = tx.objectStore(DB_STORE);
                for (const r of wrong) st.put({ ...r, was: r.listenedMs, listenedMs: r.durationMs, counted: true, skipped: false });
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error);
            });
            dropTotals();
        }
        cache = null;
        Spicetify.LocalStorage.set(REPAIR_KEY, String(wrong.length));
        return wrong.length;
    }

    const repaired = repairOldRecords().catch((err) => {
        console.warn("[ListeningStats] repair failed:", err);
        return 0;
    });
    restorePending();
    startTrack();
    setInterval(tick, 1000);
    setInterval(savePending, 15000);
    Spicetify.Player.addEventListener("songchange", () => {
        const nextUri = Spicetify.Player.data?.item?.uri || "";
        tick();
        if (current && current.uri === nextUri) {
            // тот же трек пошёл заново (повтор) — это новое прослушивание, только если старое уже набрало время
            if (current.listenedMs < PLAY_MS) return;
        }
        finishTrack();
        startTrack();
    });
    Spicetify.Player.addEventListener("onplaypause", tick);
    window.addEventListener("beforeunload", () => savePending());

    // ------------------------------------------------------------------
    // Подсчёт статистики
    // ------------------------------------------------------------------
    const DAY = 86400000;
    const PERIODS = [
        { id: "today", label: "Сегодня" },
        { id: "week", label: "7 дней" },
        { id: "month", label: "30 дней" },
        { id: "year", label: "Год" },
        { id: "all", label: "Всё время" },
    ];
    const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
    const MONTHS = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];

    function startOfDay(ts) {
        const d = new Date(ts);
        d.setHours(0, 0, 0, 0);
        return d.getTime();
    }

    function periodRange(id, now = Date.now()) {
        const today = startOfDay(now);
        if (id === "today") return [today, now];
        if (id === "week") return [today - 6 * DAY, now];
        if (id === "month") return [today - 29 * DAY, now];
        if (id === "year") return [today - 364 * DAY, now];
        return [0, now];
    }

    function computeStats(records, periodId, now = Date.now()) {
        const [from, to] = periodRange(periodId, now);
        const inPeriod = records.filter((r) => r.ts >= from && r.ts <= to);
        const firstSeen = new Map(); // uri -> ts первого прослушивания за всю историю
        for (const r of records) if (r.counted && !firstSeen.has(r.uri)) firstSeen.set(r.uri, r.ts);

        const stats = {
            from: inPeriod.length ? Math.max(from, inPeriod[0].ts) : from,
            to,
            totalMs: 0,
            plays: 0,
            events: inPeriod.length,
            skips: 0,
            uniqueTracks: 0,
            uniqueArtists: 0,
            newTracks: 0,
            byHour: new Array(24).fill(0),
            byWeekday: new Array(7).fill(0),
            timeline: [],
            topTracks: [],
            topArtists: [],
            topAlbums: [],
            peakHour: -1,
            streak: 0,
        };
        const tracks = new Map();
        const artists = new Map();
        const albums = new Map();
        for (const r of inPeriod) {
            stats.totalMs += r.listenedMs;
            stats.byHour[r.hour] += r.listenedMs;
            stats.byWeekday[r.weekday] += r.listenedMs;
            if (r.skipped) stats.skips++;
            if (!r.counted) continue;
            stats.plays++;
            const t = tracks.get(r.uri) || { uri: r.uri, name: r.name, artists: r.artists, image: r.image, plays: 0, ms: 0 };
            t.plays++;
            t.ms += r.listenedMs;
            if (r.image) t.image = r.image;
            tracks.set(r.uri, t);
            (r.artists || []).forEach((name, i) => {
                const key = r.artistUris?.[i] || name;
                const a = artists.get(key) || { key, uri: r.artistUris?.[i] || "", name, plays: 0, ms: 0, image: r.image };
                a.plays++;
                a.ms += r.listenedMs;
                artists.set(key, a);
            });
            if (r.album) {
                const key = r.albumUri || r.album;
                const al = albums.get(key) || { key, uri: r.albumUri || "", name: r.album, artist: (r.artists || [])[0] || "", image: r.image, plays: 0, ms: 0 };
                al.plays++;
                al.ms += r.listenedMs;
                albums.set(key, al);
            }
        }
        stats.uniqueTracks = tracks.size;
        stats.uniqueArtists = artists.size;
        for (const [uri, ts] of firstSeen) if (ts >= from && ts <= to) stats.newTracks++;
        const byPlays = (a, b) => b.plays - a.plays || b.ms - a.ms;
        stats.topTracks = Array.from(tracks.values()).sort(byPlays);
        stats.topArtists = Array.from(artists.values()).sort(byPlays);
        stats.topAlbums = Array.from(albums.values()).sort(byPlays);
        const maxHour = Math.max(...stats.byHour);
        stats.peakHour = maxHour > 0 ? stats.byHour.indexOf(maxHour) : -1;

        // Хронология: по часам за сегодня, по дням до 30 дней, дальше по неделям/месяцам
        if (periodId === "today") {
            stats.timeline = stats.byHour.map((ms, h) => ({ label: String(h), ms }));
        } else if (periodId === "week" || periodId === "month") {
            const days = periodId === "week" ? 7 : 30;
            const start = startOfDay(now) - (days - 1) * DAY;
            const buckets = Array.from({ length: days }, (_, i) => {
                const d = new Date(start + i * DAY + DAY / 2);
                return { label: days === 7 ? WEEKDAYS[(d.getDay() + 6) % 7] : String(d.getDate()), ms: 0 };
            });
            for (const r of inPeriod) {
                const i = Math.floor((startOfDay(r.ts) - start) / DAY + 0.5);
                if (i >= 0 && i < days) buckets[i].ms += r.listenedMs;
            }
            stats.timeline = buckets;
        } else {
            const map = new Map();
            for (const r of inPeriod) {
                const d = new Date(r.ts);
                const key = d.getFullYear() * 12 + d.getMonth();
                map.set(key, (map.get(key) || 0) + r.listenedMs);
            }
            const first = inPeriod.length ? new Date(inPeriod[0].ts) : new Date(now);
            const last = new Date(now);
            const k0 = periodId === "year" ? last.getFullYear() * 12 + last.getMonth() - 11 : first.getFullYear() * 12 + first.getMonth();
            const k1 = last.getFullYear() * 12 + last.getMonth();
            for (let k = Math.max(k0, k1 - 59); k <= k1; k++) {
                stats.timeline.push({ label: MONTHS[k % 12], ms: map.get(k) || 0 });
            }
        }

        // Серия дней подряд с музыкой (до сегодняшнего/вчерашнего дня включительно)
        const days = new Set(records.filter((r) => r.counted).map((r) => startOfDay(r.ts)));
        let day = startOfDay(now);
        if (!days.has(day)) day -= DAY;
        while (days.has(day)) {
            stats.streak++;
            day -= DAY;
        }
        return stats;
    }

    // «Забытые любимые»: треки, которые ты часто слушал, но давно не включал
    const FORGOT_DAYS = 30;
    const FORGOT_MIN_PLAYS = 3;
    function computeForgotten(records, now = Date.now()) {
        const byUri = new Map();
        let firstTs = Infinity;
        for (const r of records) {
            if (r.ts < firstTs) firstTs = r.ts;
            if (!r.uri || !r.uri.startsWith("spotify:track:")) continue;
            let t = byUri.get(r.uri);
            if (!t) {
                t = { uri: r.uri, name: r.name, artists: r.artists || [], image: r.image || "", plays: 0, skips: 0, lastTs: 0, ms: 0 };
                byUri.set(r.uri, t);
            }
            if (r.counted) t.plays++;
            if (r.skipped) t.skips++;
            t.ms += r.listenedMs || 0;
            if (r.ts > t.lastTs) {
                t.lastTs = r.ts;
                if (r.image) t.image = r.image;
                if (r.name) t.name = r.name;
            }
        }
        const historyDays = Number.isFinite(firstTs) ? Math.floor((now - firstTs) / DAY) : 0;
        const items = [];
        for (const t of byUri.values()) {
            const daysAgo = Math.floor((now - t.lastTs) / DAY);
            if (t.plays < FORGOT_MIN_PLAYS || daysAgo < FORGOT_DAYS) continue;
            if (t.skips > t.plays) continue; // чаще пропускал, чем слушал — не любимое
            items.push({ ...t, daysAgo, score: t.plays * Math.log(1 + daysAgo / FORGOT_DAYS) });
        }
        items.sort((a, b) => b.score - a.score);
        return { items: items.slice(0, 50), historyDays, readyInDays: Math.max(0, FORGOT_DAYS - historyDays) };
    }

    // Память для «Моей волны»: что слушал, что пропускал и какие артисты нравятся.
    // affinityFrom — «Забыть всё» в волне: вкус (plays/skips/артисты) считаем только после этого момента,
    // а сам факт «уже слышал» (seen/heard/lastTs) остаётся — иначе «Только новое» снова принесёт старое.
    const TASTE_HALF_LIFE_DAYS = 60;
    function tasteBook(affinityFrom = 0, start = Date.now()) {
        const tracks = new Map();
        const sums = new Map(); // артист (строчными) -> { pos, neg } на момент start; затухание применяем при чтении
        function add(r) {
            if (!r.uri || !r.uri.startsWith("spotify:track:")) return;
            let t = tracks.get(r.uri);
            if (!t) {
                t = { uri: r.uri, name: r.name || "", artists: r.artists || [], durationMs: r.durationMs || 0, seen: 0, heard: 0, plays: 0, skips: 0, lastTs: 0, lastSkipTs: 0 };
                tracks.set(r.uri, t);
            }
            t.seen++;
            if (r.counted) t.heard++;
            if (r.ts > t.lastTs) t.lastTs = r.ts;
            if (r.ts < affinityFrom || (!r.counted && !r.skipped)) return;
            if (r.counted) t.plays++;
            else {
                t.skips++;
                if (r.ts > t.lastSkipTs) t.lastSkipTs = r.ts;
            }
            if (r.preset) { // пресет волны -> [послушал, пропустил]
                const m = ((t.moods = t.moods || {})[r.preset] = t.moods[r.preset] || [0, 0]);
                m[r.counted ? 0 : 1]++;
            }
            const w = Math.pow(0.5, (start - r.ts) / DAY / TASTE_HALF_LIFE_DAYS);
            for (const name of r.artists || []) {
                const key = String(name).toLowerCase();
                const s = sums.get(key) || { pos: 0, neg: 0 };
                if (r.counted) s.pos += w;
                else s.neg += w;
                sums.set(key, s);
            }
        }
        // Оценка артиста −25…+20: растёт с прослушиваниями, падает с долей пропусков (один пропуск не в счёт)
        function read(now = Date.now()) {
            const artists = new Map();
            const fade = Math.pow(0.5, (now - start) / DAY / TASTE_HALF_LIFE_DAYS);
            for (const [key, s] of sums) {
                const pos = s.pos * fade, neg = s.neg * fade;
                const ratio = neg / (pos + neg);
                const good = Math.min(20, 6 * Math.log2(1 + pos)) * (1 - ratio);
                const bad = neg >= 1.5 ? Math.min(25, 5 * neg) * ratio : 0;
                const score = good - bad;
                if (Math.abs(score) >= 1) artists.set(key, score);
            }
            return { tracks, artists };
        }
        return { add, read };
    }
    function computeTaste(records, now = Date.now(), affinityFrom = 0) {
        const book = tasteBook(affinityFrom, now);
        for (const r of records) book.add(r);
        return book.read(now);
    }
    // Итоги для волны держим готовыми: всю историю читаем один раз за запуск Spotify, порциями, чтобы интерфейс не
    // замирал, а потом только дописываем новые прослушивания
    const TOTALS_PAGE = 2000;
    let totals = null;        // { from, book }
    let totalsLoad = null;    // { from, promise }
    function dropTotals() { totals = null; totalsLoad = null; }
    async function loadTotals(from) {
        const db = await openDb();
        const book = tasteBook(from);
        const mine = totalsLoad;
        for (let last = 0; ;) {
            const page = await new Promise((resolve, reject) => {
                const r = db.transaction(DB_STORE).objectStore(DB_STORE).getAll(IDBKeyRange.lowerBound(last, true), TOTALS_PAGE);
                r.onsuccess = () => resolve(r.result);
                r.onerror = () => reject(r.error);
            });
            for (const r of page) book.add(r);
            // Последняя порция: итоги готовы в тот же миг, и запись, которая придёт следом, не потеряется и не задвоится
            if (page.length < TOTALS_PAGE) {
                if (totalsLoad === mine) totals = { from, book };
                return book;
            }
            last = page[page.length - 1].id;
            await new Promise((r) => setTimeout(r, 0));
        }
    }
    async function taste({ affinityFrom = 0 } = {}) {
        if (totals && totals.from === affinityFrom) return totals.book.read();
        if (!totalsLoad || totalsLoad.from !== affinityFrom) {
            totals = null;
            const load = (totalsLoad = { from: affinityFrom, promise: null });
            load.promise = loadTotals(affinityFrom).finally(() => { if (totalsLoad === load) totalsLoad = null; });
        }
        return (await totalsLoad.promise).read();
    }

    // Запасной вариант, пока истории мало: давно лайкнутые треки, которые ты ни разу не слушал за время статистики
    function parseAddedAt(v) {
        if (!v) return 0;
        if (typeof v === "number") return v < 1e11 ? v * 1000 : v;
        if (v instanceof Date) return v.getTime();
        if (typeof v === "object" && v.seconds) return Number(v.seconds) * 1000;
        const t = Date.parse(String(v));
        return Number.isFinite(t) ? t : 0;
    }
    async function oldLikedNotPlayed(records, now = Date.now(), limit = 30) {
        const api = Spicetify.Platform?.LibraryAPI;
        if (!api?.getTracks) return [];
        const heard = new Set(records.map((r) => r.uri));
        const out = [];
        for (let offset = 0; offset < 2000; offset += 500) {
            let res;
            try { res = await api.getTracks({ offset, limit: 500 }); } catch (_) { break; }
            const items = Array.isArray(res?.items) ? res.items : [];
            for (const it of items) {
                const uri = it?.uri || "";
                if (!uri.startsWith("spotify:track:") || heard.has(uri)) continue;
                const added = parseAddedAt(it.addedAt);
                if (!added || now - added < 180 * DAY) continue;
                const images = it.album?.images || [];
                const img = images.find((x) => (x.width || 300) <= 300) || images[0];
                out.push({
                    uri,
                    name: it.name || "",
                    artists: (it.artists || []).map((a) => a?.name).filter(Boolean),
                    image: img?.url || "",
                    addedAt: added,
                    daysAgo: Math.floor((now - added) / DAY),
                    plays: 0,
                    liked: true,
                });
            }
            if (items.length < 500) break;
        }
        // случайная выборка — каждый раз немного другие «находки»
        for (let i = out.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [out[i], out[j]] = [out[j], out[i]];
        }
        return out.slice(0, limit);
    }

    // ------------------------------------------------------------------
    // Форматирование
    // ------------------------------------------------------------------
    function fmtDuration(ms) {
        const min = Math.round(ms / 60000);
        if (min < 60) return `${min} мин`;
        const h = Math.floor(min / 60);
        const m = min % 60;
        if (h < 100) return m ? `${h} ч ${m} мин` : `${h} ч`;
        return `${h} ч`;
    }
    function plural(n, one, few, many) {
        const n10 = n % 10, n100 = n % 100;
        if (n10 === 1 && n100 !== 11) return one;
        if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few;
        return many;
    }
    function el(tag, cls, text) {
        const node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text != null) node.textContent = text;
        return node;
    }

    // ------------------------------------------------------------------
    // UI
    // ------------------------------------------------------------------
    function injectStyles() {
        if (document.getElementById("sf-stats-css")) return;
        const style = document.createElement("style");
        style.id = "sf-stats-css";
        style.textContent = `
            .sf-st-overlay {
                position: fixed;
                inset: 0;
                z-index: 9998;
                background: rgba(5, 6, 9, 0.72);
                display: flex;
                align-items: center;
                justify-content: center;
            }
            .sf-st-panel {
                width: min(1080px, calc(100vw - 48px));
                height: min(820px, calc(100vh - 48px));
                background: linear-gradient(160deg, #141820 0%, #0d0f14 60%, #0b0c10 100%);
                border: 1px solid rgba(255, 255, 255, 0.08);
                border-radius: 18px;
                box-shadow: 0 30px 80px rgba(0, 0, 0, 0.55);
                color: #fff;
                display: flex;
                flex-direction: column;
                overflow: hidden;
            }
            .sf-st-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 16px;
                padding: 20px 26px 14px;
                flex-wrap: wrap;
            }
            .sf-st-title { font-size: 22px; font-weight: 800; letter-spacing: -0.01em; }
            .sf-st-sub { font-size: 12.5px; color: rgba(255, 255, 255, 0.55); margin-top: 2px; }
            .sf-st-tabs { display: flex; gap: 6px; flex-wrap: wrap; }
            .sf-st-btn {
                padding: 7px 14px;
                border-radius: 999px;
                border: 1px solid rgba(255, 255, 255, 0.12);
                background: rgba(255, 255, 255, 0.06);
                color: #fff;
                font-size: 12.5px;
                font-weight: 600;
                cursor: pointer;
                transition: background 0.15s ease, border-color 0.15s ease;
            }
            .sf-st-btn:hover { background: rgba(255, 255, 255, 0.13); }
            .sf-st-btn.active { background: #1ed760; border-color: #1ed760; color: #08090c; }
            .sf-st-btn.ghost { background: none; }
            .sf-st-btn:disabled { opacity: 0.5; cursor: default; }
            .sf-st-body {
                flex: 1 1 auto;
                overflow-y: auto;
                padding: 4px 26px 26px;
                display: flex;
                flex-direction: column;
                gap: 18px;
            }
            .sf-st-tiles {
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
                gap: 10px;
            }
            .sf-st-tile {
                background: rgba(255, 255, 255, 0.045);
                border: 1px solid rgba(255, 255, 255, 0.07);
                border-radius: 12px;
                padding: 12px 14px;
            }
            .sf-st-tile b { display: block; font-size: 21px; font-weight: 800; }
            .sf-st-tile span { font-size: 11.5px; color: rgba(255, 255, 255, 0.58); }
            .sf-st-tile.hero { grid-column: span 2; background: linear-gradient(135deg, rgba(30, 215, 96, 0.22), rgba(30, 215, 96, 0.04)); border-color: rgba(30, 215, 96, 0.35); }
            .sf-st-tile.hero b { font-size: 30px; }
            .sf-st-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
            .sf-st-card {
                background: rgba(255, 255, 255, 0.035);
                border: 1px solid rgba(255, 255, 255, 0.07);
                border-radius: 14px;
                padding: 14px 16px;
                display: flex;
                flex-direction: column;
                gap: 10px;
                min-width: 0;
            }
            .sf-st-card-title {
                display: flex;
                align-items: center;
                justify-content: space-between;
                font-size: 12px;
                font-weight: 700;
                text-transform: uppercase;
                letter-spacing: 0.06em;
                color: rgba(255, 255, 255, 0.6);
            }
            .sf-st-bars { display: flex; align-items: flex-end; gap: 3px; height: 120px; }
            .sf-st-bar { flex: 1 1 0; display: flex; flex-direction: column; align-items: center; gap: 4px; min-width: 0; height: 100%; justify-content: flex-end; }
            .sf-st-bar i {
                display: block;
                width: 100%;
                border-radius: 4px 4px 2px 2px;
                background: linear-gradient(180deg, #1ed760, rgba(30, 215, 96, 0.35));
                min-height: 2px;
            }
            .sf-st-bar.peak i { background: linear-gradient(180deg, #7dffaf, #1ed760); }
            .sf-st-bar span { font-size: 9.5px; color: rgba(255, 255, 255, 0.45); white-space: nowrap; }
            .sf-st-list { display: flex; flex-direction: column; gap: 2px; }
            .sf-st-row {
                display: grid;
                grid-template-columns: 22px 40px 1fr auto;
                align-items: center;
                gap: 10px;
                padding: 5px 6px;
                border-radius: 8px;
                cursor: pointer;
            }
            .sf-st-row:hover { background: rgba(255, 255, 255, 0.07); }
            .sf-st-row .n { font-size: 12px; color: rgba(255, 255, 255, 0.45); text-align: right; font-variant-numeric: tabular-nums; }
            .sf-st-row img, .sf-st-row .ph { width: 40px; height: 40px; border-radius: 6px; object-fit: cover; background: rgba(255, 255, 255, 0.08); }
            .sf-st-row.artist img, .sf-st-row.artist .ph { border-radius: 50%; }
            .sf-st-row .t { min-width: 0; }
            .sf-st-row .t b, .sf-st-row .t span { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .sf-st-row .t b { font-size: 13.5px; font-weight: 600; }
            .sf-st-row .t span { font-size: 11.5px; color: rgba(255, 255, 255, 0.55); }
            .sf-st-row .c { font-size: 11.5px; color: rgba(255, 255, 255, 0.6); text-align: right; white-space: nowrap; }
            .sf-st-empty { padding: 60px 20px; text-align: center; color: rgba(255, 255, 255, 0.6); font-size: 14px; line-height: 1.6; }
            .sf-st-foot { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
            .sf-st-note { font-size: 12px; color: rgba(255, 255, 255, 0.55); }
            @media (max-width: 860px) { .sf-st-grid { grid-template-columns: 1fr; } }
        `;
        document.head.appendChild(style);
    }

    function coverEl(url, cls) {
        if (!url) return el("div", "ph");
        const img = document.createElement("img");
        img.src = url;
        img.alt = "";
        img.loading = "lazy";
        if (cls) img.className = cls;
        return img;
    }

    function barsEl(items, peakIndex) {
        const wrap = el("div", "sf-st-bars");
        const max = Math.max(1, ...items.map((x) => x.ms));
        const every = items.length > 24 ? Math.ceil(items.length / 12) : items.length > 12 ? 2 : 1;
        items.forEach((x, i) => {
            const bar = el("div", "sf-st-bar" + (i === peakIndex ? " peak" : ""));
            bar.title = `${x.label}: ${fmtDuration(x.ms)}`;
            const fill = el("i");
            fill.style.height = `${Math.max(2, (x.ms / max) * 100)}%`;
            bar.append(fill, el("span", null, i % every === 0 ? x.label : ""));
            wrap.appendChild(bar);
        });
        return wrap;
    }

    function openUri(uri) {
        if (!uri) return;
        const parts = uri.split(":");
        if (parts.length >= 3) {
            close();
            Spicetify.Platform.History.push(`/${parts[1]}/${parts[2]}`);
        }
    }

    function listCard(title, items, kind, limit) {
        const card = el("div", "sf-st-card");
        const head = el("div", "sf-st-card-title");
        head.appendChild(el("span", null, title));
        card.appendChild(head);
        const list = el("div", "sf-st-list");
        let shown = limit;
        const render = () => {
            list.textContent = "";
            items.slice(0, shown).forEach((it, i) => {
                const row = el("div", "sf-st-row" + (kind === "artist" ? " artist" : ""));
                row.appendChild(el("div", "n", String(i + 1)));
                row.appendChild(coverEl(it.image));
                const t = el("div", "t");
                t.appendChild(el("b", null, it.name));
                t.appendChild(el("span", null, kind === "track" ? (it.artists || []).join(", ") : kind === "album" ? it.artist : `${fmtDuration(it.ms)}`));
                row.appendChild(t);
                row.appendChild(el("div", "c", `${it.plays} ${plural(it.plays, "раз", "раза", "раз")}`));
                row.title = kind === "track" ? "Включить" : "Открыть";
                row.addEventListener("click", () => {
                    if (kind === "track") {
                        Promise.resolve().then(() => Spicetify.Player.playUri(it.uri)).catch(() => {});
                    } else {
                        openUri(it.uri);
                    }
                });
                list.appendChild(row);
            });
        };
        render();
        card.appendChild(list);
        if (items.length > limit) {
            const more = el("button", "sf-st-btn ghost", "Показать больше");
            more.type = "button";
            more.addEventListener("click", () => {
                shown = shown === limit ? 50 : limit;
                more.textContent = shown === limit ? "Показать больше" : "Свернуть";
                render();
            });
            card.appendChild(more);
        }
        if (!items.length) card.appendChild(el("div", "sf-st-note", "Пока пусто"));
        return card;
    }

    async function saveTopAsPlaylist(stats, periodLabel, btn, note) {
        const d = new Date();
        const name = `Мой топ · ${periodLabel} · ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
        const uris = stats.topTracks.slice(0, 50).map((t) => t.uri);
        return createPlaylistFrom(uris, name, `Топ-${uris.length} по статистике SpotiFeatures (${periodLabel.toLowerCase()})`, btn, note);
    }

    async function createPlaylistFrom(uris, name, description, btn, note) {
        if (!uris.length) return;
        const rootApi = Spicetify.Platform?.RootlistAPI;
        const playlistApi = Spicetify.Platform?.PlaylistAPI;
        if (!rootApi?.createPlaylist || !playlistApi?.add) {
            note.textContent = "Spotify не дал создать плейлист";
            return;
        }
        btn.disabled = true;
        note.textContent = "Создаю плейлист…";
        try {
            let uri = await rootApi.createPlaylist(name, { before: "start" });
            if (uri && typeof uri === "object") uri = uri.uri;
            if (!uri) throw new Error("no uri");
            await playlistApi.add(uri, uris, { after: "end" }, { silent: true }).catch(() => playlistApi.add(uri, uris, { before: "start" }, { silent: true }));
            if (typeof playlistApi.updateDetails === "function") {
                Promise.resolve()
                    .then(() => playlistApi.updateDetails(uri, { description }))
                    .catch(() => {});
            }
            note.textContent = `Готово: «${name}» в библиотеке`;
            Spicetify.showNotification?.(`Плейлист «${name}» создан`);
        } catch (_) {
            note.textContent = "Не получилось создать плейлист";
        } finally {
            btn.disabled = false;
        }
    }

    // Включить список треков одним временным контекстом (как «Моя волна»), запасной путь — playUri + очередь
    async function playList(uris) {
        if (!uris.length) return;
        const api = Spicetify.Platform?.PlayerAPI;
        try {
            if (typeof api?.play !== "function") throw new Error("no PlayerAPI");
            await api.play(
                { uri: `spotify:internal:spotifeatures-forgotten:${Date.now()}`, pages: [{ items: uris.map((uri) => ({ uri })) }] },
                { featureIdentifier: "spotifeatures-stats" },
                { skipTo: { index: 0 } }
            );
        } catch (_) {
            try {
                await Spicetify.Player.playUri(uris[0]);
                if (typeof api?.addToQueue === "function") await api.addToQueue(uris.slice(1).map((uri) => ({ uri })));
            } catch (_) {}
        }
    }

    function daysText(n) {
        if (n >= 365) {
            const y = Math.floor(n / 365);
            return `${y} ${plural(y, "год", "года", "лет")}`;
        }
        if (n >= 60) {
            const m = Math.floor(n / 30);
            return `${m} ${plural(m, "месяц", "месяца", "месяцев")}`;
        }
        return `${n} ${plural(n, "день", "дня", "дней")}`;
    }

    function forgottenCard(records) {
        const card = el("div", "sf-st-card");
        const head = el("div", "sf-st-card-title");
        head.appendChild(el("span", null, "Забытые любимые"));
        card.appendChild(head);
        const hint = el("div", "sf-st-note", "");
        const list = el("div", "sf-st-list");
        const foot = el("div", "sf-st-foot");
        const playBtn = el("button", "sf-st-btn active", "▶ Слушать");
        const saveBtn = el("button", "sf-st-btn", "Сохранить в плейлист");
        const note = el("span", "sf-st-note", "");
        playBtn.type = saveBtn.type = "button";
        playBtn.disabled = saveBtn.disabled = true;
        foot.append(playBtn, saveBtn, note);
        card.append(hint, list, foot);

        const f = computeForgotten(records);
        let items = f.items.slice();
        const fill = (fromLikes) => {
            list.textContent = "";
            items.slice(0, 12).forEach((it, i) => {
                const row = el("div", "sf-st-row");
                row.appendChild(el("div", "n", String(i + 1)));
                row.appendChild(coverEl(it.image));
                const t = el("div", "t");
                t.appendChild(el("b", null, it.name));
                t.appendChild(el("span", null, (it.artists || []).join(", ")));
                row.appendChild(t);
                row.appendChild(el("div", "c", it.liked ? `в лайках ${daysText(it.daysAgo)}` : `${it.plays} ${plural(it.plays, "раз", "раза", "раз")} · ${daysText(it.daysAgo)} назад`));
                row.title = "Включить";
                row.addEventListener("click", () => {
                    Promise.resolve().then(() => Spicetify.Player.playUri(it.uri)).catch(() => {});
                });
                list.appendChild(row);
            });
            playBtn.disabled = saveBtn.disabled = !items.length;
            if (f.items.length) {
                hint.textContent = `Слушал не меньше ${FORGOT_MIN_PLAYS} раз, но не включал больше ${FORGOT_DAYS} дней` + (fromLikes ? " · ниже — давние лайки, которые ты не слушал" : "");
            } else if (fromLikes && items.length) {
                hint.textContent = `Истории пока мало (${f.historyDays} ${plural(f.historyDays, "день", "дня", "дней")}) — настоящие «забытые» появятся через ${daysText(f.readyInDays || 1)}. А пока: треки, лайкнутые полгода назад и раньше, которые ты не включал за всё время статистики`;
            } else {
                hint.textContent = f.readyInDays > 0
                    ? `Подборка появится через ${daysText(f.readyInDays)}: сюда попадут треки, которые ты часто слушал, а потом забыл`
                    : "Забытых любимых нет — ты всё слушаешь";
            }
        };
        fill(false);
        if (items.length < 10) {
            hint.textContent = "Ищу давние лайки…";
            oldLikedNotPlayed(records).then((liked) => {
                const have = new Set(items.map((x) => x.uri));
                items = items.concat(liked.filter((x) => !have.has(x.uri))).slice(0, 50);
                fill(liked.length > 0);
            }).catch(() => fill(false));
        }
        playBtn.addEventListener("click", () => playList(items.map((x) => x.uri)));
        saveBtn.addEventListener("click", () => {
            const d = new Date();
            createPlaylistFrom(items.map((x) => x.uri), `Забытые любимые · ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`, "Треки, которые ты любил, но давно не слушал — по статистике SpotiFeatures", saveBtn, note);
        });
        return card;
    }

    let overlay = null;
    let periodId = "month";
    let escHandler = null;

    function close() {
        if (overlay) overlay.remove();
        overlay = null;
        if (escHandler) document.removeEventListener("keydown", escHandler, true);
        escHandler = null;
        cache = null;
    }

    async function render(body, sub) {
        tick();
        const records = (await allRecords()).slice();
        // текущий трек тоже учитываем, чтобы цифры не отставали
        if (current && current.listenedMs >= MIN_RECORD_MS) {
            const d = new Date(current.startedAt);
            records.push({ ...current, ts: current.startedAt, hour: d.getHours(), weekday: (d.getDay() + 6) % 7, counted: current.listenedMs >= Math.min(PLAY_MS, current.durationMs * 0.5 || PLAY_MS), skipped: false });
        }
        body.textContent = "";
        if (!records.length) {
            sub.textContent = "Статистика копится локально, прямо на этом компьютере";
            body.appendChild(el("div", "sf-st-empty", "Здесь пока пусто. Включай музыку — каждый трек, который ты слушал дольше 30 секунд, попадёт в статистику. Данные хранятся только у тебя в Spotify и попадают в бэкап «Центра управления»."));
            return;
        }
        const period = PERIODS.find((p) => p.id === periodId);
        const st = computeStats(records, periodId);
        const since = new Date(records[0].ts);
        sub.textContent = `Считаю с ${since.getDate()} ${MONTHS[since.getMonth()]} ${since.getFullYear()} · всё хранится локально`;

        if (!st.events) {
            body.appendChild(el("div", "sf-st-empty", `За период «${period.label.toLowerCase()}» прослушиваний ещё нет.`));
            body.appendChild(forgottenCard(records));
            return;
        }

        const tiles = el("div", "sf-st-tiles");
        const tile = (val, label, hero) => {
            const t = el("div", "sf-st-tile" + (hero ? " hero" : ""));
            t.append(el("b", null, val), el("span", null, label));
            tiles.appendChild(t);
        };
        tile(fmtDuration(st.totalMs), "музыки за период", true);
        tile(String(st.plays), plural(st.plays, "прослушивание", "прослушивания", "прослушиваний"));
        tile(String(st.uniqueTracks), plural(st.uniqueTracks, "трек", "трека", "треков"));
        tile(String(st.uniqueArtists), plural(st.uniqueArtists, "артист", "артиста", "артистов"));
        tile(String(st.newTracks), "новых для тебя треков");
        tile(st.events ? `${Math.round((st.skips / st.events) * 100)}%` : "—", "скипов (меньше 30 с)");
        tile(st.peakHour >= 0 ? `${st.peakHour}:00` : "—", "самый музыкальный час");
        tile(`${st.streak} ${plural(st.streak, "день", "дня", "дней")}`, "подряд с музыкой");
        body.appendChild(tiles);

        const charts = el("div", "sf-st-grid");
        const tl = el("div", "sf-st-card");
        tl.appendChild(el("div", "sf-st-card-title", periodId === "today" ? "По часам" : periodId === "week" || periodId === "month" ? "По дням" : "По месяцам"));
        const tlPeak = st.timeline.reduce((bi, x, i, arr) => (x.ms > arr[bi].ms ? i : bi), 0);
        tl.appendChild(barsEl(st.timeline, st.timeline[tlPeak]?.ms > 0 ? tlPeak : -1));
        const wk = el("div", "sf-st-card");
        if (periodId === "today") {
            wk.appendChild(el("div", "sf-st-card-title", "Сегодня по часам суток"));
            wk.appendChild(barsEl(st.byHour.map((ms, h) => ({ label: h % 3 === 0 ? String(h) : "", ms })), st.peakHour));
        } else {
            wk.appendChild(el("div", "sf-st-card-title", "По дням недели"));
            const wPeak = st.byWeekday.indexOf(Math.max(...st.byWeekday));
            wk.appendChild(barsEl(st.byWeekday.map((ms, i) => ({ label: WEEKDAYS[i], ms })), wPeak));
        }
        charts.append(tl, wk);
        body.appendChild(charts);

        if (periodId !== "today") {
            const hours = el("div", "sf-st-card");
            hours.appendChild(el("div", "sf-st-card-title", "Часы суток"));
            hours.appendChild(barsEl(st.byHour.map((ms, h) => ({ label: String(h), ms })), st.peakHour));
            body.appendChild(hours);
        }

        const lists = el("div", "sf-st-grid");
        lists.append(listCard("Топ треков", st.topTracks, "track", 10), listCard("Топ артистов", st.topArtists, "artist", 10));
        body.appendChild(lists);
        body.appendChild(listCard("Топ альбомов", st.topAlbums, "album", 5));
        body.appendChild(forgottenCard(records));

        const foot = el("div", "sf-st-foot");
        const saveBtn = el("button", "sf-st-btn active", `Сохранить топ-${Math.min(50, st.topTracks.length)} в плейлист`);
        saveBtn.type = "button";
        const note = el("span", "sf-st-note", "");
        saveBtn.disabled = !st.topTracks.length;
        saveBtn.addEventListener("click", () => saveTopAsPlaylist(st, period.label, saveBtn, note));
        const clearBtn = el("button", "sf-st-btn ghost", "Очистить статистику");
        clearBtn.type = "button";
        let armed = false;
        clearBtn.addEventListener("click", async () => {
            if (!armed) {
                armed = true;
                clearBtn.textContent = "Точно удалить всю историю? Нажми ещё раз";
                setTimeout(() => {
                    armed = false;
                    clearBtn.textContent = "Очистить статистику";
                }, 4000);
                return;
            }
            await clearAll();
            current = null;
            startTrack();
            render(body, sub);
        });
        foot.append(saveBtn, note, clearBtn);
        body.appendChild(foot);
    }

    function open() {
        if (overlay) return;
        injectStyles();
        overlay = el("div", "sf-st-overlay");
        const panel = el("div", "sf-st-panel");
        const head = el("div", "sf-st-head");
        const titleBox = el("div");
        const sub = el("div", "sf-st-sub", "");
        titleBox.append(el("div", "sf-st-title", "Моя статистика"), sub);
        const tabs = el("div", "sf-st-tabs");
        const body = el("div", "sf-st-body");
        for (const p of PERIODS) {
            const b = el("button", "sf-st-btn" + (p.id === periodId ? " active" : ""), p.label);
            b.type = "button";
            b.addEventListener("click", () => {
                periodId = p.id;
                tabs.querySelectorAll(".sf-st-btn").forEach((x) => x.classList.toggle("active", x === b));
                render(body, sub);
            });
            tabs.appendChild(b);
        }
        const closeBtn = el("button", "sf-st-btn ghost", "Закрыть");
        closeBtn.type = "button";
        closeBtn.addEventListener("click", close);
        tabs.appendChild(closeBtn);
        head.append(titleBox, tabs);
        panel.append(head, body);
        overlay.appendChild(panel);
        overlay.addEventListener("mousedown", (e) => {
            if (e.target === overlay) close();
        });
        escHandler = (e) => {
            if (e.key === "Escape") {
                e.stopPropagation();
                close();
            }
        };
        document.addEventListener("keydown", escHandler, true);
        document.body.appendChild(overlay);
        render(body, sub);
    }

    try {
        if (Spicetify.Topbar?.Button) {
            const btn = new Spicetify.Topbar.Button("📊 Моя статистика", ICON_STATS_SVG, () => open(), false);
            (window.__sfHub = window.__sfHub || []).push({ id: "stats", title: "Моя статистика", desc: "Время, топы, забытые любимые", group: "look", order: 2, icon: ICON_STATS_SVG, open: () => open(), button: btn });
        }
    } catch (_) {}
    try {
        new Spicetify.Menu.Item("📊 Моя статистика", false, () => open()).register();
    } catch (_) {}

    window.__sfStats = {
        open,
        close,
        exportAll,
        importAll,
        computeStats,
        computeForgotten,
        computeTaste,
        taste,
        _debug: { repaired, allRecords, addRecord, finishTrack, startTrack, tick, current: () => current },
    };
})();

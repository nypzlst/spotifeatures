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
        !Spicetify.LocalStorage
    ) {
        setTimeout(MyWaveExtension, 350);
        return;
    }

    const SETTINGS_KEY = "sf:myWaveSettings_v1";
    const OVERLAY_ID = "sf-mywave-overlay";
    const EXT = {
        TRACK_DESCRIPTOR: 6,
        TRACK_EXTRA_AUDIO_ATTRIBUTES: 95,
        VOCAL_ACTIVITY: 218,
        AUDIO_ATTRIBUTES_V2: 222,
        THREEBAND_WAVEFORMS: 237,
    };

    const ICON_WAVE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M1.2 9.4c1.3 0 1.9-1.6 3.1-1.6 1.2 0 1.8 1.6 3.1 1.6 1.3 0 1.9-1.6 3.1-1.6 1.2 0 1.8 1.6 3.1 1.6.5 0 .9-.2 1.2-.5v1.8c-.4.2-.8.3-1.2.3-1.7 0-2.3-1.6-3.1-1.6-.8 0-1.4 1.6-3.1 1.6-1.7 0-2.3-1.6-3.1-1.6-.8 0-1.4 1.6-3.1 1.6-.4 0-.8-.1-1.2-.3V8.9c.3.3.7.5 1.2.5zm0-4.2c1.3 0 1.9-1.6 3.1-1.6 1.2 0 1.8 1.6 3.1 1.6 1.3 0 1.9-1.6 3.1-1.6 1.2 0 1.8 1.6 3.1 1.6.5 0 .9-.2 1.2-.5v1.8c-.4.2-.8.3-1.2.3-1.7 0-2.3-1.6-3.1-1.6-.8 0-1.4 1.6-3.1 1.6-1.7 0-2.3-1.6-3.1-1.6-.8 0-1.4 1.6-3.1 1.6-.4 0-.8-.1-1.2-.3V4.7c.3.3.7.5 1.2.5z"/></svg>`;

    const MOODS = [
        { id: "mix", label: "🎲 Микс", colors: ["#a855f7", "#38bdf8", "#f472b6"], desc: "Идеальный баланс всех настроений" },
        { id: "energy", label: "⚡ Энергия", colors: ["#fb923c", "#ef4444", "#facc15"], desc: "Бодрые треки и высокий темп" },
        { id: "chill", label: "🌙 Чилл", colors: ["#38bdf8", "#2dd4bf", "#6366f1"], desc: "Спокойный атмосферный поток" },
        { id: "gaming", label: "🔥 Кач / Игры", colors: ["#f43f5e", "#c026d3", "#fb7185"], desc: "Драйв, бас и плотный ритм для каток" },
        { id: "focus", label: "🧠 Фокус", colors: ["#34d399", "#06b6d4", "#60a5fa"], desc: "Ровный темп, минимум отвлекающего вокала" },
        { id: "melancholy", label: "🌧 Меланхолия", colors: ["#818cf8", "#6366f1", "#c084fc"], desc: "Глубокий, грустный и лиричный вайб" },
        { id: "night", label: "🌌 Ночной вайб", colors: ["#6366f1", "#3b82f6", "#ec4899"], desc: "Ночной синт, дрим-поп и атмосферная электроника" },
        { id: "rave", label: "🔊 Рейв / Разнос", colors: ["#ec4899", "#f97316", "#a855f7"], desc: "Максимальная энергия, жёсткий бас и скорость" },
    ];

    const FAMILIARITY = [
        { id: "familiar", label: "❤️ Любимое" },
        { id: "balanced", label: "⚖ Баланс" },
        { id: "discovery", label: "🔭 Незнакомое" },
    ];

    const VOCALS = [
        { id: "any", label: "🌐 Любой" },
        { id: "instrumental", label: "🎹 Без слов" },
        { id: "vocal", label: "🎤 С вокалом" },
    ];

    const SOURCES = [
        { id: "taste", label: "🎧 Мой вкус" },
        { id: "current", label: "🎵 От текущего трека" },
        { id: "target", label: "📋 От целевого плейлиста" },
    ];

    const TEMPOS = [
        { id: "any", label: "🎛 Любой" },
        { id: "slow", label: "🐢 Медленный (< 100)" },
        { id: "mid", label: "🚶 Средний (100–130)" },
        { id: "fast", label: "🏃 Быстрый (130+)" },
    ];

    const TEXTURES = [
        { id: "any", label: "✨ Любой" },
        { id: "short", label: "⚡ Короткие (< 3 мин)" },
        { id: "long", label: "🎧 Длинные (4+ мин)" },
        { id: "bass", label: "🔊 Плотный бас" },
        { id: "soft", label: "🎸 Мягкий звук" },
    ];

    function loadSettings() {
        const defaults = {
            mood: "mix",
            familiarity: "balanced",
            vocal: "any",
            source: "taste",
            tempo: "any",
            texture: "any",
        };
        try {
            const raw = Spicetify.LocalStorage.get(SETTINGS_KEY);
            if (!raw) return defaults;
            return { ...defaults, ...(JSON.parse(raw) || {}) };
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
        artistScores: new Map(), // artistLower -> delta (-100 .. +100)
        boostedSeeds: [],        // URIs лайкнутых треков текущей волны
        lastTrackUri: "",
        lastTrackStartMs: 0,
        refillInFlight: false,
        statusText: "Настрой волну и жми на сферу",
    };

    let overlayRefreshFn = null;
    let orbAnimId = null;
    let escListener = null;

    // ------------------------------------------------------------------
    // 1. Вспомогательные функции работы с треками и API Spotify 1.3.14
    // ------------------------------------------------------------------
    function el(tag, cls, text) {
        const node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text != null) node.textContent = text;
        return node;
    }

    function shuffleArray(arr) {
        const a = arr.slice();
        for (let i = a.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            const tmp = a[i];
            a[i] = a[j];
            a[j] = tmp;
        }
        return a;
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

    function meanArray(arr) {
        if (!Array.isArray(arr) || !arr.length) return 0;
        let sum = 0;
        let count = 0;
        const step = Math.max(1, Math.floor(arr.length / 40));
        for (let i = 0; i < arr.length; i += step) {
            const v = Number(arr[i]);
            if (Number.isFinite(v)) {
                sum += Math.abs(v);
                count++;
            }
        }
        return count > 0 ? sum / count : 0;
    }

    function normalizeTrackRow(row) {
        const t = row?.track || row;
        if (!t?.uri || !t.uri.startsWith("spotify:track:")) return null;
        const artists = Array.isArray(t.artists)
            ? t.artists.map((a) => a?.name).filter(Boolean)
            : [];
        const wf = row?.threeBandWaveform || null;
        let energy = null;
        let bassRatio = null;
        if (wf && (wf.lows?.length || wf.mids?.length || wf.highs?.length)) {
            const low = meanArray(wf.lows);
            const mid = meanArray(wf.mids);
            const high = meanArray(wf.highs);
            const tot = low + mid + high;
            if (tot > 0) {
                const scale = tot > 3 ? 255 * 3 : 3;
                energy = Math.min(1, tot / scale);
                bassRatio = low / tot;
            }
        }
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
            valence: null,
            danceability: null,
            isInstrumental: null,
        };
    }

    async function fetchLibraryTracks(limit = 120) {
        const uris = [];
        try {
            if (Spicetify.Platform.LibraryAPI?.getTracks) {
                const res = await Spicetify.Platform.LibraryAPI.getTracks({ offset: 0, limit });
                const items = Array.isArray(res?.items) ? res.items : [];
                for (const it of items) {
                    const u = it?.uri || it?.track?.uri || "";
                    if (u.startsWith("spotify:track:")) {
                        uris.push(u);
                        waveState.knownLibraryUris.add(u);
                    }
                }
            }
        } catch (_) {}
        return uris;
    }

    async function fetchTargetPlaylistTracks(limit = 150) {
        const targetUri = Spicetify.LocalStorage.get("sqa:targetPlaylistUri") || "";
        if (!targetUri || !targetUri.includes(":playlist:")) return [];
        const uris = [];
        try {
            const res = await Spicetify.Platform.PlaylistAPI.getContents(targetUri, { offset: 0, limit });
            const items = Array.isArray(res?.items) ? res.items : [];
            for (const it of items) {
                const u = it?.uri || it?.track?.uri || "";
                if (u.startsWith("spotify:track:")) {
                    uris.push(u);
                    waveState.knownLibraryUris.add(u);
                }
            }
        } catch (_) {}
        return uris;
    }

    async function pickSeedUris(settings) {
        const seeds = [];
        const currentUri = Spicetify.Player.data?.item?.uri || "";

        // Всегда учитываем свежие лайки текущей сессии волны
        for (const u of waveState.boostedSeeds.slice(-2)) {
            if (!seeds.includes(u)) seeds.push(u);
        }

        if (settings.source === "current" && currentUri.startsWith("spotify:track:")) {
            seeds.unshift(currentUri);
        }

        const [libUris, targetUris] = await Promise.all([
            fetchLibraryTracks(120),
            fetchTargetPlaylistTracks(150),
        ]);

        if (settings.source === "target" && targetUris.length) {
            for (const u of shuffleArray(targetUris).slice(0, 4)) {
                if (!seeds.includes(u)) seeds.push(u);
            }
        } else if (settings.source === "taste") {
            const combined = shuffleArray([...libUris.slice(0, 80), ...targetUris.slice(0, 80)]);
            if (currentUri.startsWith("spotify:track:") && Math.random() < 0.65 && !seeds.includes(currentUri)) {
                seeds.push(currentUri);
            }
            for (const u of combined) {
                if (seeds.length >= 4) break;
                if (!seeds.includes(u)) seeds.push(u);
            }
        }

        if (seeds.length === 0 && currentUri.startsWith("spotify:track:")) {
            seeds.push(currentUri);
        }
        return seeds.slice(0, 4);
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

    async function enrichTracksMeta(tracks) {
        const metaApi =
            Spicetify.Platform?.MetadataExtensionsAPI ||
            Spicetify.Platform?.PlaylistAPI?._metadataExtensionsAPI;
        if (!metaApi || typeof metaApi.fetch !== "function" || !tracks.length) return;

        const byUri = new Map();
        for (const tr of tracks) byUri.set(tr.uri, tr);
        const uris = Array.from(byUri.keys()).slice(0, 120);

        const exts = [EXT.AUDIO_ATTRIBUTES_V2, EXT.VOCAL_ACTIVITY, EXT.TRACK_EXTRA_AUDIO_ATTRIBUTES];
        try {
            const resp = await metaApi.fetch(
                uris.map((entityUri) => ({ entityUri, extensionKinds: exts }))
            );
            const rows = Array.isArray(resp) ? resp : resp?.results || resp?.data || [];
            for (const row of rows) {
                const tr = byUri.get(row?.entityUri || row?.uri);
                if (!tr) continue;
                const d = row?.data || row?.value || row;
                if (!d || typeof d !== "object") continue;

                if (typeof d.tempo === "number" && d.tempo > 0 && !tr.bpm) tr.bpm = Math.round(d.tempo);
                if (typeof d.bpm === "number" && d.bpm > 0 && !tr.bpm) tr.bpm = Math.round(d.bpm);
                if (typeof d.energy === "number") tr.energy = d.energy;
                if (typeof d.valence === "number") tr.valence = d.valence;
                if (typeof d.danceability === "number") tr.danceability = d.danceability;
                if (typeof d.instrumentalness === "number") {
                    tr.isInstrumental = d.instrumentalness >= 0.55;
                }
                if (Array.isArray(d.segments) && row?.extensionKind === EXT.VOCAL_ACTIVITY) {
                    tr.isInstrumental = d.segments.length === 0;
                }
            }
        } catch (_) {}
    }

    function scoreTrackForWave(tr, settings) {
        let score = 50 + Math.random() * 14;
        const isKnown = waveState.knownLibraryUris.has(tr.uri);

        // 1. Знакомое ↔ Незнакомое
        if (settings.familiarity === "discovery") {
            if (isKnown) score -= 90;
            else score += 20;
        } else if (settings.familiarity === "familiar") {
            if (isKnown) score += 28;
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
        } else if (settings.vocal === "vocal") {
            if (tr.isInstrumental === false) score += 25;
            else if (tr.isInstrumental === true) score -= 35;
        }

        // 4. Темп (BPM)
        if (bpm > 0) {
            if (settings.tempo === "slow") score += bpm < 100 ? 28 : -18;
            else if (settings.tempo === "mid") score += bpm >= 100 && bpm <= 130 ? 24 : -14;
            else if (settings.tempo === "fast") score += bpm > 130 ? 28 : -18;
        }

        // 5. Длительность и фактура
        if (settings.texture === "short" && tr.durationMs > 0) {
            score += tr.durationMs <= 185000 ? 26 : -18;
        } else if (settings.texture === "long" && tr.durationMs > 0) {
            score += tr.durationMs >= 240000 ? 26 : -16;
        } else if (settings.texture === "bass" && bass !== null) {
            score += (bass - 0.3) * 70;
        } else if (settings.texture === "soft" && e !== null) {
            score += (0.58 - e) * 42;
        }

        // 6. Живая адаптация по артистам (лайки / скипы в текущей сессии)
        for (const a of tr.artists) {
            const delta = waveState.artistScores.get(a.toLowerCase()) || 0;
            score += delta;
        }

        return score;
    }

    async function buildWaveBatch(settings, desiredCount = 30) {
        const seeds = await pickSeedUris(settings);
        if (!seeds.length) {
            throw new Error("Включи любой трек или добавь треки в библиотеку, чтобы волна узнала твой вкус");
        }

        const radioLists = await Promise.all(seeds.map(fetchRadioPlaylistForSeed));
        const seen = new Set(waveState.playedUris);
        const candidates = [];

        for (const list of radioLists) {
            for (const tr of list) {
                if (seen.has(tr.uri)) continue;
                seen.add(tr.uri);
                candidates.push(tr);
            }
        }

        if (!candidates.length) {
            throw new Error("Spotify не вернул рекомендации для выбранного источника. Попробуй «Мой вкус».");
        }

        await enrichTracksMeta(candidates);

        // Ранжируем и ограничиваем максимум 2 трека одного артиста подряд/в пачке
        const scored = candidates
            .map((tr) => ({ tr, score: scoreTrackForWave(tr, settings) }))
            .sort((a, b) => b.score - a.score);

        const picked = [];
        const artistCount = new Map();
        for (const { tr } of scored) {
            if (picked.length >= desiredCount) break;
            const mainArtist = (tr.artists[0] || "").toLowerCase();
            const c = artistCount.get(mainArtist) || 0;
            if (mainArtist && c >= 2) continue;
            artistCount.set(mainArtist, c + 1);
            picked.push(tr);
        }

        return picked;
    }

    async function playEphemeralTracks(tracks) {
        const uris = tracks.map((t) => t.uri);
        const playerApi = Spicetify.Platform.PlayerAPI;
        let started = false;

        if (playerApi && typeof playerApi.play === "function") {
            try {
                await playerApi.play(
                    {
                        uri: `spotify:internal:spotifeatures-wave:${Date.now()}`,
                        pages: [{ items: uris.map((uri) => ({ uri })) }],
                    },
                    { featureIdentifier: "spotifeatures-my-wave" },
                    { skipTo: { index: 0 }, shuffle: false }
                );
                started = true;
            } catch (err) {
                console.warn("[MyWave] ContextPlayer play failed, using fallback:", err);
            }
        }

        // Проверяем через 350 мс, реально ли пошло воспроизведение; если нет — запускаем напрямую через playUri + addToQueue
        if (started) {
            await new Promise((r) => setTimeout(r, 350));
            const curUri = Spicetify.Player.data?.item?.uri || "";
            if (curUri === uris[0] && Spicetify.Player.isPlaying?.()) {
                return;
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

    async function startOrRefreshWave() {
        if (waveState.loading) return;
        waveState.loading = true;
        waveState.statusText = "Подбираю твою волну…";
        if (overlayRefreshFn) overlayRefreshFn();

        try {
            const batch = await buildWaveBatch(waveState.settings, 32);
            waveState.active = true;
            waveState.dirty = false;
            waveState.queuedUris = batch.map((t) => t.uri);
            waveState.lastTrackUri = batch[0].uri;
            waveState.lastTrackStartMs = Date.now();
            waveState.playedUris.add(batch[0].uri);

            await playEphemeralTracks(batch);

            const moodObj = MOODS.find((m) => m.id === waveState.settings.mood) || MOODS[0];
            waveState.statusText = `Волна запущена • ${moodObj.label} • ${batch.length} треков в потоке`;
            Spicetify.showNotification?.(`🌊 Моя волна: ${moodObj.label}`);
        } catch (err) {
            waveState.statusText = err?.message || "Не удалось запустить волну";
            Spicetify.showNotification?.(`🌊 ${waveState.statusText}`, true);
        } finally {
            waveState.loading = false;
            if (overlayRefreshFn) overlayRefreshFn();
        }
    }

    async function refillWaveInBackground() {
        if (!waveState.active || waveState.refillInFlight) return;
        waveState.refillInFlight = true;
        try {
            const batch = await buildWaveBatch(waveState.settings, 18);
            if (batch.length && typeof Spicetify.Platform.PlayerAPI?.addToQueue === "function") {
                await Spicetify.Platform.PlayerAPI.addToQueue(batch.map((t) => ({ uri: t.uri })));
                waveState.queuedUris.push(...batch.map((t) => t.uri));
            }
        } catch (_) {
        } finally {
            waveState.refillInFlight = false;
            if (overlayRefreshFn) overlayRefreshFn();
        }
    }

    function recordWaveFeedback(isPositive) {
        const item = Spicetify.Player.data?.item;
        if (!item?.uri) return;
        const artists = Array.isArray(item.artists) ? item.artists.map((a) => a?.name).filter(Boolean) : [];
        const delta = isPositive ? 35 : -60;

        for (const a of artists) {
            const key = a.toLowerCase();
            const cur = waveState.artistScores.get(key) || 0;
            waveState.artistScores.set(key, Math.max(-100, Math.min(100, cur + delta)));
        }

        if (isPositive) {
            if (!waveState.boostedSeeds.includes(item.uri)) {
                waveState.boostedSeeds.push(item.uri);
            }
            waveState.statusText = `👍 Запомнил! Будет больше похожего на «${item.name || "трек"}»`;
            Spicetify.showNotification?.("🌊 Волна: будет больше такого!");
            if (waveState.active) refillWaveInBackground();
        } else {
            waveState.statusText = `👎 Пропущено — подстраиваю волну дальше`;
            Spicetify.showNotification?.("🌊 Волна: учту, меньше такого");
            Spicetify.Player.next();
        }
        if (overlayRefreshFn) overlayRefreshFn();
    }

    async function addCurrentTrackToTargetPlaylist() {
        const item = Spicetify.Player.data?.item;
        if (!item?.uri || !item.uri.startsWith("spotify:track:")) {
            Spicetify.showNotification?.("Сейчас нет трека для добавления", true);
            return;
        }
        const targetUri = Spicetify.LocalStorage.get("sqa:targetPlaylistUri") || "";
        const targetName = Spicetify.LocalStorage.get("sqa:targetPlaylistName") || "Любимые треки";

        try {
            if (targetUri && targetUri.includes(":playlist:")) {
                const playlistApi = Spicetify.Platform.PlaylistAPI;
                try {
                    const contents = await playlistApi.getContents(targetUri);
                    const exists = (contents?.items || []).some(
                        (r) => r?.uri === item.uri || r?.track?.uri === item.uri
                    );
                    if (exists) {
                        Spicetify.showNotification?.(`⚡ Уже есть в «${targetName}»`);
                        return;
                    }
                } catch (_) {}

                if (typeof playlistApi.add === "function") {
                    try {
                        await playlistApi.add(targetUri, [item.uri], { after: "end" });
                    } catch (_) {
                        await playlistApi.add(targetUri, [item.uri], {});
                    }
                }
                Spicetify.showNotification?.(`✅ Добавлено в «${targetName}»: ${item.name || ""}`);
            } else {
                if (Spicetify.Platform.LibraryAPI?.add) {
                    await Spicetify.Platform.LibraryAPI.add({ uris: [item.uri] });
                } else {
                    Spicetify.Player.toggleHeart();
                }
                Spicetify.showNotification?.(`❤️ Добавлено в Любимые треки`);
            }
            waveState.knownLibraryUris.add(item.uri);
            if (!waveState.boostedSeeds.includes(item.uri)) {
                waveState.boostedSeeds.push(item.uri);
            }
        } catch (err) {
            console.warn("[MyWave] Add to playlist failed:", err);
            Spicetify.showNotification?.("❌ Не удалось добавить трек в плейлист", true);
        }
    }

    // Автоматическая адаптация при ранних скипах и бесконечная подгрузка очереди
    Spicetify.Player.addEventListener("onplaypause", () => {
        if (overlayRefreshFn) overlayRefreshFn();
    });
    Spicetify.Player.addEventListener("songchange", () => {
        const now = Date.now();
        const prevUri = waveState.lastTrackUri;
        const elapsedMs = now - waveState.lastTrackStartMs;
        const curItem = Spicetify.Player.data?.item;
        const curUri = curItem?.uri || "";

        if (waveState.active && prevUri && prevUri !== curUri) {
            if (elapsedMs > 2500 && elapsedMs < 24000) {
                // Ранний скип — мягко запоминаем
                waveState.playedUris.add(prevUri);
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
            waveState.lastTrackUri = curUri;
            waveState.lastTrackStartMs = now;
            waveState.playedUris.add(curUri);
        }
        if (overlayRefreshFn) overlayRefreshFn();
    });

    // ------------------------------------------------------------------
    // 2. Стили и анимированная живая сфера на Canvas
    // ------------------------------------------------------------------
    function injectStyles() {
        if (document.getElementById("sf-mywave-css")) return;
        const style = document.createElement("style");
        style.id = "sf-mywave-css";
        style.textContent = `
            #${OVERLAY_ID} {
                position: fixed;
                inset: 0;
                z-index: 9998;
                background: radial-gradient(circle at 50% 35%, rgba(22, 24, 34, 0.96) 0%, rgba(10, 11, 16, 0.98) 100%);
                color: #fff;
                display: flex;
                flex-direction: column;
                overflow-y: auto;
                padding: 22px 28px 32px;
                box-sizing: border-box;
                font-family: var(--encore-body-font-stack, sans-serif);
            }
            .sf-mw-top {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                max-width: 980px;
                width: 100%;
                margin: 0 auto 12px;
            }
            .sf-mw-brand {
                display: flex;
                align-items: center;
                gap: 12px;
                font-size: 30px;
                font-weight: 800;
                letter-spacing: -0.02em;
            }
            .sf-mw-close {
                background: rgba(255, 255, 255, 0.12);
                color: #fff;
                border: 0;
                border-radius: 999px;
                padding: 10px 22px;
                font-size: 16px;
                font-weight: 700;
                cursor: pointer;
            }
            .sf-mw-close:hover { background: rgba(255, 255, 255, 0.2); }
            .sf-mw-hero {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 16px;
                margin: 6px auto 22px;
            }
            .sf-mw-orb-wrap {
                position: relative;
                width: 260px;
                height: 260px;
                display: flex;
                align-items: center;
                justify-content: center;
                cursor: pointer;
                transition: transform 0.2s ease;
            }
            .sf-mw-orb-wrap:hover { transform: scale(1.03); }
            .sf-mw-orb-canvas {
                position: absolute;
                inset: 0;
                width: 260px;
                height: 260px;
                pointer-events: none;
            }
            .sf-mw-orb-btn {
                position: relative;
                z-index: 2;
                border: 0;
                border-radius: 999px;
                padding: 16px 32px;
                background: rgba(10, 11, 16, 0.68);
                border: 1.5px solid rgba(255, 255, 255, 0.28);
                color: #fff;
                font-size: 20.5px;
                font-weight: 800;
                cursor: pointer;
                box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
                transition: border-color 0.2s, box-shadow 0.2s;
            }
            .sf-mw-orb-btn.dirty {
                border-color: #1ed760;
                box-shadow: 0 0 24px rgba(30, 215, 96, 0.45);
            }
            .sf-mw-status {
                font-size: 17.5px;
                color: rgba(255, 255, 255, 0.86);
                text-align: center;
            }
            .sf-mw-now {
                display: flex;
                align-items: center;
                gap: 16px;
                flex-wrap: wrap;
                background: rgba(255, 255, 255, 0.07);
                border: 1px solid rgba(255, 255, 255, 0.12);
                border-radius: 16px;
                padding: 14px 18px;
                max-width: 980px;
                width: 100%;
                margin: 0 auto 22px;
            }
            .sf-mw-now img {
                width: 64px;
                height: 64px;
                border-radius: 10px;
                object-fit: cover;
                background: #222;
                flex: 0 0 auto;
            }
            .sf-mw-now-meta {
                flex: 1;
                min-width: 160px;
            }
            .sf-mw-now-title {
                font-weight: 700;
                font-size: 18.5px;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            .sf-mw-now-artist {
                font-size: 16px;
                color: rgba(255, 255, 255, 0.72);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            .sf-mw-controls {
                display: flex;
                align-items: center;
                gap: 8px;
                flex-wrap: wrap;
            }
            .sf-mw-ctl-btn {
                width: 40px;
                height: 40px;
                border-radius: 50%;
                border: 1px solid rgba(255, 255, 255, 0.18);
                background: rgba(255, 255, 255, 0.09);
                color: #fff;
                font-size: 17px;
                cursor: pointer;
                display: flex;
                align-items: center;
                justify-content: center;
                transition: background 0.15s, transform 0.1s;
            }
            .sf-mw-ctl-btn:hover { background: rgba(255, 255, 255, 0.2); transform: scale(1.06); }
            .sf-mw-ctl-btn.play {
                background: #fff;
                color: #090a0d;
                border-color: #fff;
                font-size: 18px;
            }
            .sf-mw-grid {
                display: grid;
                grid-template-columns: repeat(2, minmax(300px, 1fr));
                gap: 16px;
                max-width: 980px;
                width: 100%;
                margin: 0 auto;
            }
            @media (max-width: 720px) {
                .sf-mw-grid { grid-template-columns: 1fr; }
            }
            .sf-mw-card {
                background: rgba(255, 255, 255, 0.055);
                border: 1px solid rgba(255, 255, 255, 0.1);
                border-radius: 16px;
                padding: 18px 20px;
                display: flex;
                flex-direction: column;
                gap: 12px;
            }
            .sf-mw-card-title {
                font-size: 15px;
                font-weight: 700;
                text-transform: uppercase;
                letter-spacing: 0.07em;
                color: rgba(255, 255, 255, 0.66);
            }
            .sf-mw-pills {
                display: flex;
                flex-wrap: wrap;
                gap: 10px;
            }
            .sf-mw-pill {
                padding: 10px 17px;
                border-radius: 999px;
                border: 1px solid rgba(255, 255, 255, 0.16);
                background: rgba(255, 255, 255, 0.07);
                color: rgba(255, 255, 255, 0.94);
                font-size: 16px;
                font-weight: 600;
                cursor: pointer;
                transition: background 0.15s, border-color 0.15s, transform 0.1s;
            }
            .sf-mw-pill:hover {
                background: rgba(255, 255, 255, 0.16);
                transform: translateY(-1px);
            }
            .sf-mw-pill.active {
                background: #fff;
                color: #0b0c10;
                border-color: #fff;
            }
            .sf-mw-fb-btn {
                padding: 9px 15px;
                border-radius: 999px;
                border: 1px solid rgba(255, 255, 255, 0.18);
                background: rgba(255, 255, 255, 0.09);
                color: #fff;
                font-size: 15.5px;
                font-weight: 700;
                cursor: pointer;
                white-space: nowrap;
            }
            .sf-mw-fb-btn.add:hover { background: rgba(56, 189, 248, 0.28); border-color: #38bdf8; }
            .sf-mw-fb-btn:hover { background: rgba(255, 255, 255, 0.18); }
            .sf-mw-fb-btn.like:hover { background: rgba(30, 215, 96, 0.28); border-color: #1ed760; }
            .sf-mw-fb-btn.dislike:hover { background: rgba(244, 63, 94, 0.28); border-color: #f43f5e; }
        `;
        document.head.appendChild(style);
    }

    function startOrbAnimation(canvas) {
        if (orbAnimId) cancelAnimationFrame(orbAnimId);
        const ctx = canvas.getContext("2d");
        const W = canvas.width;
        const H = canvas.height;
        const cx = W / 2;
        const cy = H / 2;
        let t = 0;

        function frame() {
            if (!document.getElementById(OVERLAY_ID)) {
                orbAnimId = null;
                return;
            }
            const mood = MOODS.find((m) => m.id === waveState.settings.mood) || MOODS[0];
            const isPlaying = Boolean(Spicetify.Player.isPlaying?.());
            t += waveState.loading ? 0.08 : isPlaying ? 0.032 : 0.012;

            ctx.clearRect(0, 0, W, H);
            ctx.globalCompositeOperation = "lighter";

            for (let b = 0; b < 3; b++) {
                const angle = t * (0.7 + b * 0.25) + (b * Math.PI * 2) / 3;
                const ox = cx + Math.cos(angle) * (16 + b * 4);
                const oy = cy + Math.sin(angle * 1.15) * (16 + b * 4);
                const r = 74 + Math.sin(t * 1.4 + b) * 10;

                const grad = ctx.createRadialGradient(ox, oy, 8, ox, oy, r);
                grad.addColorStop(0, mood.colors[b] + "cc");
                grad.addColorStop(0.55, mood.colors[b] + "55");
                grad.addColorStop(1, mood.colors[b] + "00");

                ctx.fillStyle = grad;
                ctx.beginPath();
                ctx.arc(ox, oy, r, 0, Math.PI * 2);
                ctx.fill();
            }

            ctx.globalCompositeOperation = "source-over";
            orbAnimId = requestAnimationFrame(frame);
        }

        orbAnimId = requestAnimationFrame(frame);
    }

    function closeOverlay() {
        document.getElementById(OVERLAY_ID)?.remove();
        if (orbAnimId) {
            cancelAnimationFrame(orbAnimId);
            orbAnimId = null;
        }
        if (escListener) {
            document.removeEventListener("keydown", escListener);
            escListener = null;
        }
        overlayRefreshFn = null;
    }

    function openOverlay() {
        closeOverlay();
        injectStyles();

        const root = el("div");
        root.id = OVERLAY_ID;

        const top = el("div", "sf-mw-top");
        top.appendChild(el("div", "sf-mw-brand", "🌊 Моя волна"));
        const closeBtn = el("button", "sf-mw-close", "✕ Закрыть");
        closeBtn.type = "button";
        closeBtn.addEventListener("click", closeOverlay);
        top.appendChild(closeBtn);
        root.appendChild(top);

        const hero = el("div", "sf-mw-hero");
        const orbWrap = el("div", "sf-mw-orb-wrap");
        const canvas = document.createElement("canvas");
        canvas.className = "sf-mw-orb-canvas";
        canvas.width = 260;
        canvas.height = 260;
        const orbBtn = el("button", "sf-mw-orb-btn", "▶ Запустить волну");
        orbBtn.type = "button";
        orbWrap.append(canvas, orbBtn);
        orbWrap.addEventListener("click", () => startOrRefreshWave());

        const statusEl = el("div", "sf-mw-status", waveState.statusText);
        hero.append(orbWrap, statusEl);
        root.appendChild(hero);

        // Текущий трек + управление плеером + добавить в плейлист + адаптация (👍 / 👎)
        const nowBox = el("div", "sf-mw-now");
        const nowImg = el("img");
        const nowMeta = el("div", "sf-mw-now-meta");
        const nowTitle = el("div", "sf-mw-now-title", "Ничего не играет");
        const nowArtist = el("div", "sf-mw-now-artist", "");
        nowMeta.append(nowTitle, nowArtist);

        const controls = el("div", "sf-mw-controls");

        const prevBtn = el("button", "sf-mw-ctl-btn", "⏮");
        prevBtn.type = "button";
        prevBtn.title = "Предыдущий трек";
        prevBtn.addEventListener("click", () => Spicetify.Player.back());

        const playPauseBtn = el("button", "sf-mw-ctl-btn play", "▶");
        playPauseBtn.type = "button";
        playPauseBtn.title = "Пауза / Воспроизведение";
        playPauseBtn.addEventListener("click", () => {
            Spicetify.Player.togglePlay();
            setTimeout(() => overlayRefreshFn && overlayRefreshFn(), 120);
        });

        const nextBtn = el("button", "sf-mw-ctl-btn", "⏭");
        nextBtn.type = "button";
        nextBtn.title = "Следующий трек";
        nextBtn.addEventListener("click", () => Spicetify.Player.next());

        const targetPlaylistLabel = Spicetify.LocalStorage.get("sqa:targetPlaylistName") || "плейлист";
        const addPlBtn = el("button", "sf-mw-fb-btn add", `⚡ В «${targetPlaylistLabel}»`);
        addPlBtn.type = "button";
        addPlBtn.title = "Добавить текущий трек в целевой плейлист";
        addPlBtn.addEventListener("click", () => addCurrentTrackToTargetPlaylist());

        const likeBtn = el("button", "sf-mw-fb-btn like", "👍 Больше такого");
        likeBtn.type = "button";
        likeBtn.addEventListener("click", () => recordWaveFeedback(true));

        const dislikeBtn = el("button", "sf-mw-fb-btn dislike", "👎 Не то");
        dislikeBtn.type = "button";
        dislikeBtn.addEventListener("click", () => recordWaveFeedback(false));

        controls.append(prevBtn, playPauseBtn, nextBtn, addPlBtn, likeBtn, dislikeBtn);
        nowBox.append(nowImg, nowMeta, controls);
        root.appendChild(nowBox);

        // 6 блоков настройки волны (настройки применяются по кнопке на сфере — не сбрасывают трек сразу!)
        const grid = el("div", "sf-mw-grid");

        function buildOptionCard(title, items, settingKey) {
            const card = el("div", "sf-mw-card");
            card.appendChild(el("div", "sf-mw-card-title", title));
            const pills = el("div", "sf-mw-pills");
            const btns = [];
            for (const item of items) {
                const b = el("button", "sf-mw-pill", item.label);
                b.type = "button";
                b.dataset.val = item.id;
                if (waveState.settings[settingKey] === item.id) b.classList.add("active");
                b.addEventListener("click", () => {
                    if (waveState.settings[settingKey] === item.id) return;
                    waveState.settings[settingKey] = item.id;
                    saveSettings(waveState.settings);
                    if (waveState.active) waveState.dirty = true;
                    btns.forEach((x) => x.classList.toggle("active", x.dataset.val === item.id));
                    if (overlayRefreshFn) overlayRefreshFn();
                });
                btns.push(b);
                pills.appendChild(b);
            }
            card.appendChild(pills);
            return card;
        }

        grid.append(
            buildOptionCard("Настроение и занятие", MOODS, "mood"),
            buildOptionCard("Характер потока", FAMILIARITY, "familiarity"),
            buildOptionCard("Темп (BPM)", TEMPOS, "tempo"),
            buildOptionCard("Длительность и звучание", TEXTURES, "texture"),
            buildOptionCard("Вокал", VOCALS, "vocal"),
            buildOptionCard("База твоего вкуса", SOURCES, "source")
        );
        root.appendChild(grid);

        function refreshUi() {
            const mood = MOODS.find((m) => m.id === waveState.settings.mood) || MOODS[0];
            orbBtn.classList.toggle("dirty", Boolean(waveState.dirty && !waveState.loading));
            orbBtn.textContent = waveState.loading
                ? "⏳ Настраиваю…"
                : waveState.dirty
                ? "🌊 Применить настройки"
                : waveState.active
                ? "🌊 Обновить волну"
                : "▶ Моя волна";
            statusEl.textContent = waveState.dirty
                ? "Настройки изменены — нажми на сферу, чтобы обновить волну"
                : waveState.active
                ? waveState.statusText
                : mood.desc;

            playPauseBtn.textContent = Spicetify.Player.isPlaying?.() ? "⏸" : "▶";

            const item = Spicetify.Player.data?.item;
            if (item) {
                const cov = extractCover(item);
                if (cov && nowImg.src !== cov) nowImg.src = cov;
                nowTitle.textContent = item.name || "Без названия";
                nowArtist.textContent = Array.isArray(item.artists)
                    ? item.artists.map((a) => a?.name).filter(Boolean).join(", ")
                    : "";
            }
        }

        overlayRefreshFn = refreshUi;
        escListener = (e) => {
            if (e.key === "Escape") closeOverlay();
        };
        document.addEventListener("keydown", escListener);

        document.body.appendChild(root);
        refreshUi();
        startOrbAnimation(canvas);
    }

    // ------------------------------------------------------------------
    // 3. Регистрация кнопки в верхней панели и в меню профиля
    // ------------------------------------------------------------------
    try {
        if (Spicetify.Topbar?.Button) {
            new Spicetify.Topbar.Button(
                "🌊 Моя волна (бесконечный поток под твой вкус)",
                ICON_WAVE_SVG,
                openOverlay,
                false
            );
        }
    } catch (_) {}

    try {
        new Spicetify.Menu.Item("🌊 Моя волна", false, openOverlay).register();
    } catch (_) {}

    window.__sfMyWave = { open: openOverlay, start: startOrRefreshWave, state: waveState };
})();

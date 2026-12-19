// NAME: Smart Playlist Splitter & Vibe Pool Player
// AUTHOR: Antigravity
// DESCRIPTION: Авто-сортировщик больших плейлистов («Солянки») по вайбу, жанровым дескрипторам, трёхполосному спектру и точному BPM: можно сразу запустить воспроизведение выбранного пула треков без создания лишних плейлистов ИЛИ разложить копии по под-плейлистам.

(function SmartPlaylistSplitterExtension() {
    if (
        !window.Spicetify ||
        !Spicetify.Platform ||
        !Spicetify.Platform.PlaylistAPI ||
        !Spicetify.Platform.RootlistAPI ||
        !Spicetify.PopupModal ||
        !Spicetify.ContextMenu ||
        !Spicetify.URI
    ) {
        setTimeout(SmartPlaylistSplitterExtension, 300);
        return;
    }

    const LIKED_SONGS_URI = "spotify:collection:tracks";

    // Внутренние ID расширений метаданных Spotify 1.3.x (Protobuf ExtensionKind)
    const EXT = {
        TRACK_DESCRIPTOR: 6,
        TRACK_EXTRA_DESCRIPTORS: 94,
        TRACK_EXTRA_AUDIO_ATTRIBUTES: 95,
        VOCAL_ACTIVITY: 218,
        AUDIO_ATTRIBUTES_V2: 222,
        THREEBAND_WAVEFORMS: 237,
    };

    const ICON_SPLIT_PATH =
        '<path d="M2 3.25h3.6c1.1 0 2.1.52 2.75 1.4L10.4 7.4c.42.56 1.08.85 1.78.85H13v-1.7l2.75 2.45L13 11.45v-1.7h-.82c-1.18 0-2.29-.55-3-1.5L7.13 5.5c-.37-.5-.96-.75-1.58-.75H2v-1.5zm0 8h3.55c.62 0 1.21-.25 1.58-.75l.62-.83.94 1.26-.36.47c-.65.88-1.65 1.35-2.78 1.35H2v-1.5zm8.7-5.8l.36-.45c.71-.95 1.82-1.5 3-1.5h.94V1.8l2.75 2.45L15 6.7V5h-.94c-.7 0-1.36.29-1.78.85l-.64.85-.94-1.25z"/>';

    const ICON_SPLIT_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 16" fill="currentColor">${ICON_SPLIT_PATH}</svg>`;

    function isPlaylistUri(uri) {
        if (!uri || typeof uri !== "string") return false;
        if (typeof Spicetify.URI.isPlaylistV1OrV2 === "function") {
            try {
                return Spicetify.URI.isPlaylistV1OrV2(uri);
            } catch (_) {}
        }
        return /^spotify:playlist(-v2)?:/i.test(uri);
    }

    function escapeHtml(str) {
        return String(str || "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    async function fetchUserPlaylistsList() {
        const list = [
            {
                uri: LIKED_SONGS_URI,
                name: "Любимые треки",
                displayName: "💚 Любимые треки (Liked Songs)",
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
                } else if (item.type === "playlist" || isPlaylistUri(item.uri)) {
                    if (!item.uri || seen.has(item.uri)) continue;
                    seen.add(item.uri);
                    list.push({
                        uri: item.uri,
                        name: item.name || "Плейлист",
                        displayName: prefix
                            ? `${prefix} / ${item.name || "Плейлист"}`
                            : item.name || "Плейлист",
                    });
                }
            }
        }

        try {
            const root = await Spicetify.Platform.RootlistAPI.getContents();
            walk(root, "");
        } catch (err) {
            console.warn("[SmartSplitter] Ошибка чтения Rootlist:", err);
        }
        return list;
    }

    async function fetchAllTracksFromSource(sourceUri, onProgress) {
        const tracks = [];

        if (sourceUri === LIKED_SONGS_URI) {
            const libApi = Spicetify.Platform.LibraryAPI;
            if (!libApi?.getTracks) {
                throw new Error("LibraryAPI.getTracks недоступен в этой версии клиента");
            }
            let offset = 0;
            const limit = 500;
            while (true) {
                const page = await libApi.getTracks({ offset, limit });
                const items = Array.isArray(page?.items) ? page.items : [];
                for (const row of items) {
                    if (row?.uri && row.uri.startsWith("spotify:track:")) {
                        tracks.push(normalizeRawTrack(row));
                    }
                }
                const total = page?.totalLength ?? page?.unfilteredTotalLength ?? items.length;
                if (onProgress) onProgress(`Загружено треков: ${tracks.length} из ${total}...`);
                offset += items.length;
                if (items.length === 0 || offset >= total || tracks.length >= 4000) break;
            }
            return tracks;
        }

        const playlistApi = Spicetify.Platform.PlaylistAPI;
        let offset = 0;
        const limit = 400;

        while (true) {
            let page;
            try {
                page = await playlistApi.getContents(sourceUri, {
                    offset,
                    limit,
                    trackExtensions: [EXT.AUDIO_ATTRIBUTES_V2, EXT.THREEBAND_WAVEFORMS],
                });
            } catch (_) {
                page = await playlistApi.getContents(sourceUri);
            }

            const items = Array.isArray(page?.items) ? page.items : [];
            for (const row of items) {
                const uri = row?.uri || row?.track?.uri || "";
                if (uri.startsWith("spotify:track:")) {
                    tracks.push(normalizeRawTrack(row));
                }
            }

            const total = page?.totalLength ?? items.length;
            if (onProgress) onProgress(`Загружено треков: ${tracks.length} из ${total}...`);

            offset += items.length;
            // Если getContents вернул сразу весь плейлист или дошли до конца — выходим
            if (items.length === 0 || offset >= total || page?.limit === undefined) {
                break;
            }
        }

        return tracks;
    }

    function normalizeRawTrack(row) {
        const t = row?.track || row;
        const artists = Array.isArray(t?.artists)
            ? t.artists.map((a) => a?.name).filter(Boolean)
            : Array.isArray(t?.contributors)
            ? t.contributors.map((a) => a?.name).filter(Boolean)
            : [];

        let durationMs = 0;
        if (typeof t?.duration === "number") {
            durationMs = t.duration;
        } else if (typeof t?.duration?.milliseconds === "number") {
            durationMs = t.duration.milliseconds;
        }

        return {
            uri: t.uri,
            name: t.name || "Без названия",
            artists,
            artistLabel: artists.join(", "),
            albumName: t.album?.name || t.parent?.name || "",
            durationMs,
            bpm: typeof row?.bpm === "number" && row.bpm > 0 ? Math.round(row.bpm) : 0,
            waveform: row?.threeBandWaveform || null,
            energy: null,
            bassRatio: null,
            highRatio: null,
            isInstrumental: null,
            tags: [],
        };
    }

    function collectStringsDeep(obj, out, depth = 0) {
        if (!obj || depth > 4) return;
        if (typeof obj === "string") {
            const s = obj.trim().toLowerCase();
            if (s.length >= 2 && s.length <= 45 && !s.startsWith("spotify:") && !s.startsWith("http")) {
                out.push(s);
            }
            return;
        }
        if (Array.isArray(obj)) {
            for (let i = 0; i < Math.min(obj.length, 30); i++) {
                collectStringsDeep(obj[i], out, depth + 1);
            }
            return;
        }
        if (typeof obj === "object") {
            for (const val of Object.values(obj)) {
                collectStringsDeep(val, out, depth + 1);
            }
        }
    }

    function meanArray(arr) {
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

    function applyWaveformMetrics(track, wf) {
        if (!wf || (!wf.lows?.length && !wf.mids?.length && !wf.highs?.length)) return;
        const low = meanArray(wf.lows);
        const mid = meanArray(wf.mids);
        const high = meanArray(wf.highs);
        const total = low + mid + high;
        if (total <= 0) return;

        // Нормализуем масштаб (значения в protobuf могут быть 0..1 или 0..255)
        const scale = total > 3 ? 255 * 3 : 3;
        const rawEnergy = Math.min(1, total / scale);
        if (track.energy === null) {
            track.energy = rawEnergy;
        }
        track.bassRatio = low / total;
        track.highRatio = high / total;
    }

    async function enrichTracksWithExtensions(tracks, onProgress) {
        for (const tr of tracks) {
            if (tr.waveform) {
                applyWaveformMetrics(tr, tr.waveform);
            }
        }

        const metaApi =
            Spicetify.Platform?.MetadataExtensionsAPI ||
            Spicetify.Platform?.PlaylistAPI?._metadataExtensionsAPI;

        if (!metaApi || typeof metaApi.fetch !== "function") {
            return;
        }

        const uniqueUris = Array.from(new Set(tracks.map((t) => t.uri)));
        const byUri = new Map();
        for (const tr of tracks) {
            if (!byUri.has(tr.uri)) byUri.set(tr.uri, []);
            byUri.get(tr.uri).push(tr);
        }

        const batchSize = 75;
        const requestedExts = [
            EXT.AUDIO_ATTRIBUTES_V2,
            EXT.THREEBAND_WAVEFORMS,
            EXT.TRACK_DESCRIPTOR,
            EXT.TRACK_EXTRA_DESCRIPTORS,
            EXT.TRACK_EXTRA_AUDIO_ATTRIBUTES,
            EXT.VOCAL_ACTIVITY,
        ];

        for (let i = 0; i < uniqueUris.length; i += batchSize) {
            const slice = uniqueUris.slice(i, i + batchSize);
            if (onProgress) {
                onProgress(
                    `Анализ BPM, спектра и вайба: ${Math.min(i + slice.length, uniqueUris.length)} из ${uniqueUris.length}...`
                );
            }

            let resp = null;
            try {
                resp = await metaApi.fetch(...slice.map((u) => [u, ...requestedExts]));
            } catch (_) {
                // Фолбэк только на гарантированные AUDIO_ATTRIBUTES_V2 + THREEBAND_WAVEFORMS
                try {
                    resp = await metaApi.fetch(
                        ...slice.map((u) => [u, EXT.AUDIO_ATTRIBUTES_V2, EXT.THREEBAND_WAVEFORMS])
                    );
                } catch (_) {}
            }

            if (!resp || typeof resp !== "object") continue;

            for (const uri of slice) {
                const extData = resp[uri];
                if (!extData) continue;
                const targets = byUri.get(uri) || [];

                const attrV2 = extData[EXT.AUDIO_ATTRIBUTES_V2];
                const wf = extData[EXT.THREEBAND_WAVEFORMS];
                const extraAudio = extData[EXT.TRACK_EXTRA_AUDIO_ATTRIBUTES];
                const vocalAct = extData[EXT.VOCAL_ACTIVITY];
                const desc1 = extData[EXT.TRACK_DESCRIPTOR];
                const desc2 = extData[EXT.TRACK_EXTRA_DESCRIPTORS];

                const extractedTags = [];
                collectStringsDeep(desc1, extractedTags);
                collectStringsDeep(desc2, extractedTags);

                for (const tr of targets) {
                    if (!tr.bpm && attrV2?.bpm) {
                        tr.bpm = Math.round(Number(attrV2.bpm));
                    }
                    if (wf) {
                        applyWaveformMetrics(tr, wf);
                    }
                    if (extraAudio && typeof extraAudio === "object") {
                        if (typeof extraAudio.energy === "number") tr.energy = extraAudio.energy;
                        if (typeof extraAudio.instrumentalness === "number") {
                            tr.isInstrumental = extraAudio.instrumentalness >= 0.52;
                        }
                    }
                    if (vocalAct && typeof vocalAct === "object" && tr.isInstrumental === null) {
                        if (typeof vocalAct.hasVocals === "boolean") {
                            tr.isInstrumental = !vocalAct.hasVocals;
                        } else if (Array.isArray(vocalAct.segments)) {
                            tr.isInstrumental = vocalAct.segments.length === 0;
                        }
                    }
                    if (extractedTags.length > 0) {
                        tr.tags = Array.from(new Set(tr.tags.concat(extractedTags)));
                    }
                }
            }
        }
    }

    // ---------------------------------------------------------
    // Умная классификация треков по корзинам (Vibe / BPM / Vocal)
    // ---------------------------------------------------------
    const KEYWORDS = {
        fastDrive: [
            "breakcore", "jungle", "drum and bass", "dnb", "liquid funk", "neurofunk",
            "hardcore", "gabber", "speedcore", "hardstyle", "hardtekk", "rave",
            "sewerslvt", "cynthoni", "usedcvnt", "machine girl", "goreshit", "venetian snares",
            "pendulum", "prodigy", "hyperflip", "dariacore",
        ],
        bassPhonk: [
            "phonk", "drift", "memphis", "cowbell", "trap", "bass", "dubstep", "brazilian phonk",
            "funk automotivo", "krushclub", "jersey club", "hip hop", "hip-hop", "rap",
            "drill", "rage", "808", "club", "techno", "electro house", "slap house",
            "kordhell", "interworld", "playboi", "yeat", "$uicideboy$", "bones", "lxst cxntury",
        ],
        rockIndie: [
            "rock", "metal", "punk", "grunge", "shoegaze", "alt", "alternative",
            "indie rock", "midwest emo", "emo", "nu metal", "heavy", "guitar",
            "deftones", "radiohead", "boa", "bôa", "nirvana", "bring me the horizon", "linkin park",
        ],
        darkNight: [
            "witch house", "darkwave", "post-punk", "post punk", "coldwave", "synthwave",
            "retrowave", "vaporwave", "dream pop", "sad", "melanchol", "doomer", "dark",
            "molchat doma", "молча", "crystal castles", "mareux", "pastel ghost", "ic3peak",
            "slowed", "reverb", "night",
        ],
        chillAmbient: [
            "ambient", "chill", "lo-fi", "lofi", "downtempo", "idm", "drone", "piano",
            "sleep", "study", "meditation", "soundtrack", "ost", "score", "classical",
            "acoustic", "instrumental", "aphex twin", "boards of canada", "c418", " Brian Eno",
        ],
        instrumentalHints: [
            "instrumental", "ambient", "lo-fi", "lofi", "ost", "soundtrack", "piano solo",
            "beat", "beats", "no vocals", "karaoke", "theme",
        ],
    };

    function matchesAny(haystack, patterns) {
        for (const p of patterns) {
            if (haystack.includes(p.toLowerCase())) return true;
        }
        return false;
    }

    function classifyTrackVibe(track) {
        const hay = `${track.name} ${track.artistLabel} ${track.albumName} ${track.tags.join(" ")}`.toLowerCase();
        const bpm = track.bpm || 0;
        const energy = track.energy ?? 0.55;
        const bass = track.bassRatio ?? 0.34;
        const high = track.highRatio ?? 0.25;

        // 1. Чилл / Эмбиент / Спокойный инструментал
        if (
            matchesAny(hay, KEYWORDS.chillAmbient) ||
            (track.isInstrumental === true && energy < 0.44 && (bpm === 0 || bpm < 118)) ||
            (energy < 0.28 && (bpm > 0 && bpm < 105))
        ) {
            return "vibe_chill";
        }

        // 2. 155+ BPM • Breakcore / DnB / Быстрый драйв
        // (Также ловим dnb/breakcore треки ~85-90 BPM в half-time с высокой плотностью верхних частот)
        if (
            matchesAny(hay, KEYWORDS.fastDrive) ||
            bpm >= 155 ||
            (bpm >= 82 && bpm <= 92 && energy > 0.66 && high > 0.28)
        ) {
            return "vibe_fast";
        }

        // 3. Dark / Post-Punk / Ночной вайб & Меланхолия
        if (matchesAny(hay, KEYWORDS.darkNight)) {
            return "vibe_night";
        }

        // 4. Рок / Метал / Гитарный & Инди-драйв
        if (matchesAny(hay, KEYWORDS.rockIndie)) {
            return "vibe_rock";
        }

        // 5. Бас & Кач (Phonk / Hip-Hop / Trap / Club)
        if (
            matchesAny(hay, KEYWORDS.bassPhonk) ||
            (bpm >= 118 && bpm <= 154 && (bass >= 0.41 || energy >= 0.62))
        ) {
            return "vibe_bass";
        }

        // Распределение оставшихся треков по энергии и темпу
        if (energy < 0.46 || (bpm > 0 && bpm < 104)) {
            return "vibe_night";
        }
        if (bpm >= 124 || energy >= 0.6) {
            return "vibe_pop_electro";
        }
        return "vibe_pop_electro";
    }

    const BUCKET_SCHEMAS = {
        vibe: [
            { id: "vibe_fast", suffix: "⚡ 155+ BPM • Драйв & Breakcore", desc: "Быстрый темп, брейккор, DnB и максимум энергии" },
            { id: "vibe_bass", suffix: "🔥 Бас & Кач • Phonk / Club", desc: "Плотный бас, фонк, трэп, хип-хоп и клубный ритм" },
            { id: "vibe_rock", suffix: "🎸 Рок, Альтернатива & Гитарный вайб", desc: "Рок, метал, шугейз и инди" },
            { id: "vibe_night", suffix: "🌙 Ночной вайб & Меланхолия", desc: "Атмосферный дарк, пост-панк, витч-хаус и ночное настроение" },
            { id: "vibe_pop_electro", suffix: "✨ Вайб • Электроника & Поп", desc: "Мелодичный ритм, синт и повседневный грув" },
            { id: "vibe_chill", suffix: "🌌 Чилл, Эмбиент & Релакс", desc: "Спокойная атмосфера, эмбиент, lo-fi и мягкий звук" },
        ],
        bpm: [
            { id: "bpm_slow", suffix: "🐢 До 100 BPM (Slow)", desc: "Медленный темп до 99 BPM" },
            { id: "bpm_mid", suffix: "🚶 100–124 BPM (Midtempo)", desc: "Средний темп 100–124 BPM" },
            { id: "bpm_up", suffix: "🏃 125–149 BPM (Upbeat)", desc: "Бодрый темп 125–149 BPM" },
            { id: "bpm_fast", suffix: "⚡ 150+ BPM (Fast Drive)", desc: "Высокий темп 150+ BPM" },
            { id: "bpm_unknown", suffix: "🎵 Вне сетки BPM", desc: "Треки без определённого темпа" },
        ],
        vocal: [
            { id: "voc_inst", suffix: "🎹 Инструментал & Фокус", desc: "Треки без вокала или с минимумом слов для концентрации" },
            { id: "voc_sung", suffix: "🎤 С вокалом", desc: "Песни с основным вокалом" },
        ],
    };

    function buildBuckets(tracks, mode, sourceName) {
        const schema = BUCKET_SCHEMAS[mode] || BUCKET_SCHEMAS.vibe;
        const map = new Map();
        for (const def of schema) {
            map.set(def.id, {
                ...def,
                targetName: `${sourceName} • ${def.suffix}`,
                tracks: [],
            });
        }

        for (const tr of tracks) {
            let bucketId;
            if (mode === "bpm") {
                if (!tr.bpm || tr.bpm <= 0) bucketId = "bpm_unknown";
                else if (tr.bpm < 100) bucketId = "bpm_slow";
                else if (tr.bpm < 125) bucketId = "bpm_mid";
                else if (tr.bpm < 150) bucketId = "bpm_up";
                else bucketId = "bpm_fast";
            } else if (mode === "vocal") {
                const hay = `${tr.name} ${tr.artistLabel} ${tr.tags.join(" ")}`.toLowerCase();
                const isInst =
                    tr.isInstrumental === true ||
                    matchesAny(hay, KEYWORDS.instrumentalHints) ||
                    matchesAny(hay, KEYWORDS.chillAmbient);
                bucketId = isInst ? "voc_inst" : "voc_sung";
            } else {
                bucketId = classifyTrackVibe(tr);
            }

            const bucket = map.get(bucketId);
            if (bucket) bucket.tracks.push(tr);
        }

        return Array.from(map.values()).filter((b) => b.tracks.length > 0);
    }

    // Кэш последнего анализа плейлиста в памяти (5 мин), чтобы переключение между пулами было мгновенным
    const analysisCache = new Map(); // uri -> { ts, tracks, sourceName }
    const CACHE_TTL_MS = 5 * 60 * 1000;

    function shuffleArray(arr) {
        const copy = arr.slice();
        for (let i = copy.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            const tmp = copy[i];
            copy[i] = copy[j];
            copy[j] = tmp;
        }
        return copy;
    }

    async function playTrackPoolDirectly(tracks, label, doShuffle = true) {
        let uris = Array.from(new Set(tracks.map((t) => t.uri).filter(Boolean)));
        if (uris.length === 0) {
            Spicetify.showNotification("В выбранном пуле нет треков", true);
            return;
        }
        if (doShuffle) {
            uris = shuffleArray(uris);
        }

        const playerApi = Spicetify.Platform?.PlayerAPI;
        let playedViaContext = false;

        if (playerApi && typeof playerApi.play === "function") {
            try {
                // Отключаем встроенный shuffle контекста, если уже перемешали вручную, чтобы порядок пула был честным
                await playerApi.play(
                    {
                        uri: `spotify:internal:spotifeatures-pool:${Date.now()}`,
                        pages: [
                            {
                                items: uris.map((uri) => ({ uri })),
                            },
                        ],
                    },
                    { featureIdentifier: "spotifeatures-smart-splitter" },
                    {
                        skipTo: { index: 0 },
                        shuffle: false,
                    }
                );
                playedViaContext = true;
            } catch (err) {
                console.warn("[SmartSplitter] ContextPlayer pages fallback:", err);
            }
        }

        if (!playedViaContext) {
            // Надёжный резервный вариант: включаем первый трек и ставим пул в очередь
            await Spicetify.Player.playUri(uris[0]);
            if (uris.length > 1 && typeof Spicetify.addToQueue === "function") {
                try {
                    await Spicetify.addToQueue(uris.slice(1, 60).map((uri) => ({ uri })));
                } catch (_) {}
            }
        }

        Spicetify.showNotification(
            `▶ Играет пул «${label}» (${uris.length} тр.${doShuffle ? ", вперемешку" : ""})`
        );
    }

    async function createSplitPlaylists(bucketsToCreate, createFolderFlag, sourceName, onProgress) {
        const rootApi = Spicetify.Platform.RootlistAPI;
        const playlistApi = Spicetify.Platform.PlaylistAPI;

        let position = { before: "start" };

        if (createFolderFlag && typeof rootApi.createFolder === "function") {
            try {
                const folderName = `🧬 ${sourceName} (Сплит)`;
                const folderRes = await rootApi.createFolder(folderName, { before: "start" });
                const folderUri = typeof folderRes === "string" ? folderRes : folderRes?.uri;
                if (folderUri) {
                    position = { after: { uri: folderUri } };
                }
            } catch (err) {
                console.warn("[SmartSplitter] Не удалось создать папку, создаю в корне:", err);
            }
        }

        let createdCount = 0;

        for (const bucket of bucketsToCreate) {
            if (!bucket.tracks.length) continue;
            const plName = (bucket.customName || bucket.targetName).trim();
            if (onProgress) {
                onProgress(`Создаю «${plName}» (${bucket.tracks.length} тр.)...`);
            }

            let newUri = await rootApi.createPlaylist(plName, position);
            if (newUri && typeof newUri === "object" && newUri.uri) {
                newUri = newUri.uri;
            }
            if (!newUri) {
                // Фолбэк без позиции папки
                newUri = await rootApi.createPlaylist(plName, { before: "start" });
                if (newUri && typeof newUri === "object" && newUri.uri) newUri = newUri.uri;
            }
            if (!newUri) continue;

            // Дедуплицируем URI внутри одной корзины и заливаем батчами по 100
            const uris = Array.from(new Set(bucket.tracks.map((t) => t.uri)));
            for (let i = 0; i < uris.length; i += 100) {
                const chunk = uris.slice(i, i + 100);
                try {
                    await playlistApi.add(newUri, chunk, { after: "end" });
                } catch (_) {
                    await playlistApi.add(newUri, chunk, { before: "start" });
                }
            }

            if (typeof playlistApi.updateDetails === "function") {
                try {
                    await playlistApi.updateDetails(newUri, {
                        description: `${bucket.desc} • Собрано Smart Splitter из «${sourceName}»`,
                    });
                } catch (_) {}
            }

            createdCount++;
        }

        return createdCount;
    }

    // ---------------------------------------------------------
    // UI Модального окна Smart Splitter
    // ---------------------------------------------------------
    function injectStyles() {
        if (document.getElementById("sf-splitter-styles")) return;
        const style = document.createElement("style");
        style.id = "sf-splitter-styles";
        style.textContent = `
            .sf-sp-wrap {
                display: flex;
                flex-direction: column;
                gap: 13px;
                color: var(--spice-text, #fff);
                font-size: 13.5px;
            }
            .sf-sp-top-row {
                display: flex;
                gap: 10px;
                align-items: center;
            }
            .sf-sp-select {
                flex: 1;
                padding: 9px 12px;
                border-radius: 8px;
                border: 1px solid rgba(255, 255, 255, 0.16);
                background: rgba(0, 0, 0, 0.4);
                color: #fff;
                font-size: 13.5px;
                outline: none;
            }
            .sf-sp-select option {
                background: #181818;
                color: #fff;
            }
            .sf-sp-tabs {
                display: flex;
                gap: 8px;
                flex-wrap: wrap;
            }
            .sf-sp-tab {
                padding: 7px 14px;
                border-radius: 500px;
                border: 1px solid rgba(255, 255, 255, 0.14);
                background: rgba(255, 255, 255, 0.06);
                color: rgba(255, 255, 255, 0.85);
                font-size: 12.5px;
                font-weight: 600;
                cursor: pointer;
                transition: all 0.14s ease;
            }
            .sf-sp-tab.active {
                background: #1ed760;
                color: #000;
                border-color: #1ed760;
            }
            .sf-sp-buckets {
                max-height: 290px;
                overflow-y: auto;
                display: flex;
                flex-direction: column;
                gap: 8px;
                padding-right: 4px;
            }
            .sf-sp-card {
                padding: 10px 12px;
                border-radius: 10px;
                background: rgba(255, 255, 255, 0.06);
                border: 1px solid rgba(255, 255, 255, 0.09);
                display: flex;
                flex-direction: column;
                gap: 6px;
            }
            .sf-sp-card-head {
                display: flex;
                align-items: center;
                gap: 10px;
            }
            .sf-sp-name-input {
                flex: 1;
                padding: 6px 10px;
                border-radius: 6px;
                border: 1px solid rgba(255, 255, 255, 0.14);
                background: rgba(0, 0, 0, 0.3);
                color: #fff;
                font-weight: 600;
                font-size: 13px;
            }
            .sf-sp-badge {
                font-size: 12px;
                font-weight: 700;
                color: #1ed760;
                white-space: nowrap;
            }
            .sf-sp-samples {
                font-size: 11.5px;
                color: rgba(255, 255, 255, 0.6);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                padding-left: 26px;
            }
            .sf-sp-footer {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                padding-top: 4px;
            }
            .sf-sp-btn {
                padding: 9px 16px;
                border-radius: 500px;
                border: none;
                background: #1ed760;
                color: #000;
                font-weight: 700;
                font-size: 13px;
                cursor: pointer;
                transition: transform 0.1s ease, filter 0.1s ease;
                white-space: nowrap;
            }
            .sf-sp-btn.secondary {
                background: rgba(255, 255, 255, 0.12);
                color: #fff;
            }
            .sf-sp-btn.mini {
                padding: 5px 12px;
                font-size: 12px;
            }
            .sf-sp-btn:hover:not(:disabled) {
                transform: scale(1.02);
                filter: brightness(1.06);
            }
            .sf-sp-btn:disabled {
                opacity: 0.48;
                cursor: default;
            }
            .sf-sp-footer-actions {
                display: flex;
                align-items: center;
                gap: 8px;
                flex-wrap: wrap;
            }
            .sf-sp-footer-opts {
                display: flex;
                flex-direction: column;
                gap: 6px;
                font-size: 12.5px;
            }
            .sf-sp-status {
                padding: 16px;
                text-align: center;
                color: rgba(255, 255, 255, 0.78);
                background: rgba(0, 0, 0, 0.22);
                border-radius: 10px;
            }
        `;
        document.head.appendChild(style);
    }

    async function openSplitterModal(initialUri = "") {
        injectStyles();

        const container = document.createElement("div");
        container.className = "sf-sp-wrap";

        const playlists = await fetchUserPlaylistsList();
        const defaultTargetUri =
            initialUri ||
            Spicetify.LocalStorage.get("sqa:targetPlaylistUri") ||
            playlists[0]?.uri ||
            LIKED_SONGS_URI;

        // Верхняя строка: выбор исходного плейлиста + кнопка анализа
        const topRow = document.createElement("div");
        topRow.className = "sf-sp-top-row";

        const selectEl = document.createElement("select");
        selectEl.className = "sf-sp-select";
        for (const pl of playlists) {
            const opt = document.createElement("option");
            opt.value = pl.uri;
            opt.textContent = pl.displayName;
            if (pl.uri === defaultTargetUri) opt.selected = true;
            selectEl.appendChild(opt);
        }
        // Если переданный по ПКМ плейлист не в Rootlist, добавим его в список
        if (initialUri && !playlists.some((p) => p.uri === initialUri)) {
            let metaName = "Выбранный плейлист";
            try {
                const m = await Spicetify.Platform.PlaylistAPI.getMetadata(initialUri);
                if (m?.name) metaName = m.name;
            } catch (_) {}
            const opt = document.createElement("option");
            opt.value = initialUri;
            opt.textContent = metaName;
            opt.selected = true;
            selectEl.insertBefore(opt, selectEl.firstChild);
        }

        const scanBtn = document.createElement("button");
        scanBtn.className = "sf-sp-btn";
        scanBtn.textContent = "🔍 Проанализировать";
        topRow.appendChild(selectEl);
        topRow.appendChild(scanBtn);
        container.appendChild(topRow);

        // Вкладки режимов разбиения
        const tabsRow = document.createElement("div");
        tabsRow.className = "sf-sp-tabs";
        const modes = [
            { id: "vibe", label: "🎭 По вайбу, жанрам и энергии" },
            { id: "bpm", label: "🥁 Строго по темпу (BPM)" },
            { id: "vocal", label: "🎹 Инструментал vs Вокал" },
        ];
        let currentMode = "vibe";

        const tabButtons = new Map();
        for (const m of modes) {
            const b = document.createElement("button");
            b.className = "sf-sp-tab" + (m.id === currentMode ? " active" : "");
            b.textContent = m.label;
            b.onclick = () => {
                currentMode = m.id;
                for (const [id, btn] of tabButtons.entries()) {
                    btn.className = "sf-sp-tab" + (id === currentMode ? " active" : "");
                }
                if (analyzedTracks.length > 0) {
                    recomputeAndRenderBuckets();
                }
            };
            tabButtons.set(m.id, b);
            tabsRow.appendChild(b);
        }
        container.appendChild(tabsRow);

        const bodyArea = document.createElement("div");
        container.appendChild(bodyArea);

        const footer = document.createElement("div");
        footer.className = "sf-sp-footer";
        footer.style.flexWrap = "wrap";

        const optsCol = document.createElement("div");
        optsCol.className = "sf-sp-footer-opts";

        const shuffleLabel = document.createElement("label");
        shuffleLabel.style.display = "flex";
        shuffleLabel.style.alignItems = "center";
        shuffleLabel.style.gap = "8px";
        shuffleLabel.style.cursor = "pointer";
        const shuffleCheck = document.createElement("input");
        shuffleCheck.type = "checkbox";
        shuffleCheck.checked = true;
        shuffleCheck.style.accentColor = "#1ed760";
        shuffleCheck.style.width = "15px";
        shuffleCheck.style.height = "15px";
        const shuffleSpan = document.createElement("span");
        shuffleSpan.textContent = "🔀 Перемешать пул при запуске (Shuffle)";
        shuffleLabel.appendChild(shuffleCheck);
        shuffleLabel.appendChild(shuffleSpan);

        const folderLabel = document.createElement("label");
        folderLabel.style.display = "flex";
        folderLabel.style.alignItems = "center";
        folderLabel.style.gap = "8px";
        folderLabel.style.cursor = "pointer";
        const folderCheck = document.createElement("input");
        folderCheck.type = "checkbox";
        folderCheck.checked = true;
        folderCheck.style.accentColor = "#1ed760";
        folderCheck.style.width = "15px";
        folderCheck.style.height = "15px";
        const folderSpan = document.createElement("span");
        folderSpan.textContent = "📁 При сохранении — сложить в папку (оригинал не трогаем)";
        folderLabel.appendChild(folderCheck);
        folderLabel.appendChild(folderSpan);

        optsCol.appendChild(shuffleLabel);
        optsCol.appendChild(folderLabel);

        const actionsCol = document.createElement("div");
        actionsCol.className = "sf-sp-footer-actions";

        const playSelectedBtn = document.createElement("button");
        playSelectedBtn.className = "sf-sp-btn";
        playSelectedBtn.textContent = "▶ Играть выбранный пул";
        playSelectedBtn.disabled = true;

        const createBtn = document.createElement("button");
        createBtn.className = "sf-sp-btn secondary";
        createBtn.textContent = "🧬 Сохранить в плейлисты";
        createBtn.disabled = true;

        actionsCol.appendChild(playSelectedBtn);
        actionsCol.appendChild(createBtn);

        footer.appendChild(optsCol);
        footer.appendChild(actionsCol);
        container.appendChild(footer);

        Spicetify.PopupModal.display({
            title: "🧬 Smart Splitter — Вайб-пулы и авто-сортировка",
            content: container,
            isLarge: true,
        });

        let analyzedTracks = [];
        let analyzedSourceName = "";
        let activeBuckets = [];

        function getSelectedPlaylistName() {
            const uri = selectEl.value;
            const found = playlists.find((p) => p.uri === uri);
            if (found) return found.name;
            return selectEl.options[selectEl.selectedIndex]?.textContent || "Плейлист";
        }

        function recomputeAndRenderBuckets() {
            activeBuckets = buildBuckets(analyzedTracks, currentMode, analyzedSourceName);
            bodyArea.innerHTML = "";

            if (activeBuckets.length === 0) {
                bodyArea.innerHTML = `<div class="sf-sp-status">В выбранном плейлисте нет доступных треков для сортировки.</div>`;
                createBtn.disabled = true;
                return;
            }

            const listWrap = document.createElement("div");
            listWrap.className = "sf-sp-buckets";

            for (const bucket of activeBuckets) {
                bucket.enabled = bucket.tracks.length >= 2 || activeBuckets.length === 1;
                bucket.customName = bucket.targetName;

                const card = document.createElement("div");
                card.className = "sf-sp-card";

                const head = document.createElement("div");
                head.className = "sf-sp-card-head";

                const cb = document.createElement("input");
                cb.type = "checkbox";
                cb.checked = bucket.enabled;
                cb.style.accentColor = "#1ed760";
                cb.style.width = "16px";
                cb.style.height = "16px";
                cb.onchange = () => {
                    bucket.enabled = cb.checked;
                    updateCreateBtnLabel();
                };

                const nameInput = document.createElement("input");
                nameInput.type = "text";
                nameInput.className = "sf-sp-name-input";
                nameInput.value = bucket.customName;
                nameInput.oninput = () => {
                    bucket.customName = nameInput.value;
                };

                const withBpm = bucket.tracks.filter((t) => t.bpm > 0);
                const avgBpm =
                    withBpm.length > 0
                        ? Math.round(withBpm.reduce((s, t) => s + t.bpm, 0) / withBpm.length)
                        : 0;

                const badge = document.createElement("span");
                badge.className = "sf-sp-badge";
                badge.textContent = avgBpm
                    ? `${bucket.tracks.length} тр. • ~${avgBpm} BPM`
                    : `${bucket.tracks.length} тр.`;

                const playOneBtn = document.createElement("button");
                playOneBtn.className = "sf-sp-btn mini";
                playOneBtn.textContent = "▶ Играть";
                playOneBtn.title = `Сразу включить только треки из группы «${bucket.suffix}» без создания плейлиста`;
                playOneBtn.onclick = async () => {
                    await playTrackPoolDirectly(
                        bucket.tracks,
                        `${analyzedSourceName} • ${bucket.suffix}`,
                        shuffleCheck.checked
                    );
                    Spicetify.PopupModal.hide();
                };

                head.appendChild(cb);
                head.appendChild(nameInput);
                head.appendChild(badge);
                head.appendChild(playOneBtn);

                const samples = document.createElement("div");
                samples.className = "sf-sp-samples";
                const sampleNames = bucket.tracks
                    .slice(0, 4)
                    .map((t) => (t.artistLabel ? `${t.artistLabel} — ${t.name}` : t.name))
                    .join("  •  ");
                samples.textContent = `Примеры: ${sampleNames}`;

                card.appendChild(head);
                card.appendChild(samples);
                listWrap.appendChild(card);
            }

            bodyArea.appendChild(listWrap);
            updateCreateBtnLabel();
        }

        function updateCreateBtnLabel() {
            const selected = activeBuckets.filter((b) => b.enabled && b.tracks.length > 0);
            const totalSelectedTracks = selected.reduce((s, b) => s + b.tracks.length, 0);

            playSelectedBtn.disabled = selected.length === 0;
            playSelectedBtn.textContent =
                selected.length > 0
                    ? `▶ Играть выбранное (${totalSelectedTracks} тр.)`
                    : "▶ Выбери пул";

            createBtn.disabled = selected.length === 0;
            createBtn.textContent =
                selected.length > 0
                    ? `🧬 В плейлисты (${selected.length})`
                    : "В плейлисты";
        }

        async function runScan(forceRefresh = false) {
            const uri = selectEl.value;
            analyzedSourceName = getSelectedPlaylistName();

            const cached = analysisCache.get(uri);
            if (!forceRefresh && cached && Date.now() - cached.ts < CACHE_TTL_MS) {
                analyzedTracks = cached.tracks;
                analyzedSourceName = cached.sourceName;
                recomputeAndRenderBuckets();
                return;
            }

            scanBtn.disabled = true;
            playSelectedBtn.disabled = true;
            createBtn.disabled = true;
            bodyArea.innerHTML = `<div class="sf-sp-status">Загрузка треков из «${escapeHtml(analyzedSourceName)}»...</div>`;

            try {
                analyzedTracks = await fetchAllTracksFromSource(uri, (msg) => {
                    bodyArea.innerHTML = `<div class="sf-sp-status">${escapeHtml(msg)}</div>`;
                });

                if (analyzedTracks.length === 0) {
                    bodyArea.innerHTML = `<div class="sf-sp-status">Плейлист пуст (или содержит только локальные файлы).</div>`;
                    return;
                }

                await enrichTracksWithExtensions(analyzedTracks, (msg) => {
                    bodyArea.innerHTML = `<div class="sf-sp-status">${escapeHtml(msg)}</div>`;
                });

                analysisCache.set(uri, {
                    ts: Date.now(),
                    tracks: analyzedTracks,
                    sourceName: analyzedSourceName,
                });

                recomputeAndRenderBuckets();
            } catch (err) {
                console.error("[SmartSplitter] Ошибка анализа:", err);
                bodyArea.innerHTML = `<div class="sf-sp-status">Ошибка анализа: ${escapeHtml(err?.message || err)}</div>`;
            } finally {
                scanBtn.disabled = false;
            }
        }

        scanBtn.onclick = () => runScan(true);
        selectEl.onchange = () => runScan(false);

        playSelectedBtn.onclick = async () => {
            const chosen = activeBuckets.filter((b) => b.enabled && b.tracks.length > 0);
            if (chosen.length === 0) return;
            const mergedTracks = chosen.flatMap((b) => b.tracks);
            const label =
                chosen.length === 1
                    ? `${analyzedSourceName} • ${chosen[0].suffix}`
                    : `${analyzedSourceName} (${chosen.length} пула)`;
            await playTrackPoolDirectly(mergedTracks, label, shuffleCheck.checked);
            Spicetify.PopupModal.hide();
        };

        createBtn.onclick = async () => {
            const chosen = activeBuckets.filter((b) => b.enabled && b.tracks.length > 0);
            if (chosen.length === 0) return;

            createBtn.disabled = true;
            scanBtn.disabled = true;

            try {
                const count = await createSplitPlaylists(
                    chosen,
                    folderCheck.checked,
                    analyzedSourceName,
                    (msg) => {
                        createBtn.textContent = msg;
                    }
                );
                Spicetify.showNotification(`✅ Готово! Создано под-плейлистов: ${count}`);
                Spicetify.PopupModal.hide();
            } catch (err) {
                console.error("[SmartSplitter] Ошибка создания плейлистов:", err);
                Spicetify.showNotification("❌ Ошибка при создании под-плейлистов", true);
                updateCreateBtnLabel();
            } finally {
                scanBtn.disabled = false;
            }
        };

        // Автоматически запускаем анализ при открытии окна
        runScan();
    }

    // Пункт контекстного меню на любом плейлисте (ПКМ)
    new Spicetify.ContextMenu.Item(
        "🧬 Разобрать по вайбу и BPM (Smart Splitter)...",
        (uris) => {
            if (uris?.[0]) openSplitterModal(uris[0]);
        },
        (uris) => Array.isArray(uris) && uris.length === 1 && isPlaylistUri(uris[0]),
        ICON_SPLIT_PATH
    ).register();

    // Кнопка в верхней панели Spotify (Topbar)
    if (Spicetify.Topbar?.Button) {
        new Spicetify.Topbar.Button(
            "🧬 Smart Splitter — Авто-сортировка плейлистов по вайбу и BPM",
            ICON_SPLIT_SVG,
            () => openSplitterModal("")
        );
    }

    console.log("[SmartSplitter] Плагин авто-сортировки плейлистов успешно загружен.");
})();

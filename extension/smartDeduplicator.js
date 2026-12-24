// NAME: Smart Deduplicator (Exact & Hidden Clone Cleaner)
// AUTHOR: Antigravity
// DESCRIPTION: Находит и удаляет как обычные дубликаты, так и скрытые клоны треков (одна и та же песня из сингла, альбома, делюкса или ремастера с разными ID), не задевая ремиксы и slowed/sped-up версии.

(function SmartDeduplicatorExtension() {
    if (
        !window.Spicetify ||
        !Spicetify.Platform ||
        !Spicetify.Platform.PlaylistAPI ||
        !Spicetify.Platform.RootlistAPI ||
        !Spicetify.PopupModal ||
        !Spicetify.ContextMenu ||
        !Spicetify.URI
    ) {
        setTimeout(SmartDeduplicatorExtension, 300);
        return;
    }

    const LIKED_SONGS_URI = "spotify:collection:tracks";

    const ICON_CLEAN_PATH =
        '<path d="M9.75 1a.75.75 0 0 1 .75.75V5h1.75a1.75 1.75 0 0 1 1.75 1.75v1.5H2v-1.5A1.75 1.75 0 0 1 3.75 5H5.5V1.75A.75.75 0 0 1 6.25 1h3.5zM2 9.5h12l-.85 4.25A1.5 1.5 0 0 1 11.68 15H4.32a1.5 1.5 0 0 1-1.47-1.25L2 9.5zm3.25 1.5v2.25h1.5V11h-1.5zm4 0v2.25h1.5V11h-1.5z"/>';

    const ICON_CLEAN_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 16 16" fill="currentColor">${ICON_CLEAN_PATH}</svg>`;

    // Ключевые слова особых версий, которые НЕ должны склеиваться с оригиналом
    const DISTINCT_VARIANT_TOKENS = [
        "slowed",
        "sped up",
        "speed up",
        "nightcore",
        "daycore",
        "reverb",
        "remix",
        "vip",
        "bootleg",
        "flip",
        "mashup",
        "live",
        "acoustic",
        "instrumental",
        "karaoke",
        "demo",
        "cover",
        "8d",
        "bass boosted",
        "acapella",
    ];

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

    function stripDiacritics(str) {
        return String(str || "")
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "");
    }

    function extractVariantSignature(rawTitle) {
        const lower = stripDiacritics(rawTitle).toLowerCase();
        const found = [];
        for (const token of DISTINCT_VARIANT_TOKENS) {
            const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const re = new RegExp(`(^|[^a-zа-яё0-9])${escaped}([^a-zа-яё0-9]|$)`, "i");
            if (re.test(lower)) {
                found.push(token === "speed up" ? "sped up" : token);
            }
        }
        return Array.from(new Set(found)).sort().join("+");
    }

    function canonicalizeTitle(rawTitle) {
        let s = stripDiacritics(rawTitle).toLowerCase();

        // Убираем пометки feat / ft / with в скобках или после дефиса
        s = s.replace(/[\(\[\{]\s*(?:feat\.?|ft\.?|with)\s+[^\)\]\}]*[\)\]\}]/gi, " ");
        s = s.replace(/\s+(?:feat\.?|ft\.?)\s+.+$/gi, " ");

        // Убираем технические пометки ремастеров, синглов, изданий (НЕ трогая remix/slowed и т.д.)
        const releaseNoise =
            /(?:[\(\[\{]|-\s*)(?:\d{4}\s*)?(?:remaster(?:ed)?(?:\s*\d{4})?|single\s*version|album\s*version|deluxe(?:\s*edition)?|bonus\s*track|explicit|clean|original\s*version|mono|stereo)(?:\s*\d{4})?[\)\]\}]?/gi;
        s = s.replace(releaseNoise, " ");

        // Оставляем только буквы и цифры
        s = s.replace(/[^a-zа-яё0-9]+/gi, " ").trim();
        return s || stripDiacritics(rawTitle).toLowerCase().trim();
    }

    function canonicalizePrimaryArtist(artists) {
        if (!Array.isArray(artists) || artists.length === 0) return "";
        const first = artists[0];
        if (first?.uri) return first.uri;
        return stripDiacritics(first?.name || "")
            .toLowerCase()
            .replace(/[^a-zа-яё0-9]+/gi, "")
            .trim();
    }

    function formatDuration(ms) {
        if (!ms || ms <= 0) return "—";
        const totalSec = Math.round(ms / 1000);
        const min = Math.floor(totalSec / 60);
        const sec = String(totalSec % 60).padStart(2, "0");
        return `${min}:${sec}`;
    }

    async function fetchEditablePlaylists() {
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
                    if (item.canRemove === false || (item.canAdd === false && item.isOwnedBySelf === false)) {
                        continue;
                    }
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
        } catch (_) {}
        return list;
    }

    async function loadPlaylistRows(sourceUri, onProgress) {
        const rows = [];

        if (sourceUri === LIKED_SONGS_URI) {
            const libApi = Spicetify.Platform.LibraryAPI;
            if (!libApi?.getTracks) throw new Error("LibraryAPI.getTracks недоступен");
            let offset = 0;
            const limit = 500;
            while (true) {
                const page = await libApi.getTracks({ offset, limit });
                const items = Array.isArray(page?.items) ? page.items : [];
                items.forEach((raw, i) => {
                    const norm = normalizeRow(raw, rows.length + 1);
                    if (norm) rows.push(norm);
                });
                const total = page?.totalLength ?? page?.unfilteredTotalLength ?? items.length;
                if (onProgress) onProgress(`Сканирование: ${rows.length} из ${total}...`);
                offset += items.length;
                if (items.length === 0 || offset >= total || rows.length >= 5000) break;
            }
            return rows;
        }

        const playlistApi = Spicetify.Platform.PlaylistAPI;
        let offset = 0;
        const limit = 400;
        const seenUids = new Set();
        while (true) {
            let page;
            try {
                page = await playlistApi.getContents(sourceUri, { offset, limit });
            } catch (_) {
                page = await playlistApi.getContents(sourceUri);
            }
            const items = Array.isArray(page?.items) ? page.items : [];
            let freshItems = 0;
            for (const raw of items) {
                // Одна и та же строка плейлиста (uid) не должна попасть дважды — иначе трек
                // станет «дубликатом самого себя» и удалится целиком
                const rawUid = raw?.uid || "";
                if (rawUid) {
                    if (seenUids.has(rawUid)) continue;
                    seenUids.add(rawUid);
                }
                freshItems++;
                const norm = normalizeRow(raw, rows.length + 1);
                if (norm) rows.push(norm);
            }
            const total = page?.totalLength ?? items.length;
            if (onProgress) onProgress(`Сканирование: ${rows.length} из ${total}...`);
            offset += items.length;
            // freshItems === 0: API вернул уже виденную страницу (игнорирует offset) — дальше не крутимся
            if (items.length === 0 || freshItems === 0 || offset >= total || page?.limit === undefined) break;
        }
        return rows;
    }

    function normalizeRow(raw, positionIndex) {
        const t = raw?.track || raw;
        const uri = t?.uri || raw?.uri || "";
        if (!uri.startsWith("spotify:track:")) return null;

        const artists = Array.isArray(t?.artists)
            ? t.artists
            : Array.isArray(t?.contributors)
            ? t.contributors
            : [];
        const artistLabel = artists.map((a) => a?.name).filter(Boolean).join(", ");
        const albumName = t?.album?.name || t?.parent?.name || "";

        let durationMs = 0;
        if (typeof t?.duration === "number") durationMs = t.duration;
        else if (typeof t?.duration?.milliseconds === "number") durationMs = t.duration.milliseconds;

        let addedAtMs = 0;
        if (raw?.addedAt instanceof Date) addedAtMs = raw.addedAt.getTime();
        else if (typeof raw?.addedAt === "string") addedAtMs = Date.parse(raw.addedAt) || 0;
        else if (typeof raw?.addedAt?.timestamp === "number") addedAtMs = raw.addedAt.timestamp;

        const name = t?.name || "Без названия";
        return {
            uri,
            uid: raw?.uid || "",
            positionIndex,
            name,
            artists,
            artistLabel,
            albumName,
            durationMs,
            addedAtMs,
            canonTitle: canonicalizeTitle(name),
            canonArtist: canonicalizePrimaryArtist(artists),
            variantSig: extractVariantSignature(name),
        };
    }

    // ---------------------------------------------------------
    // Поиск точных и скрытых дубликатов
    // keepStrategy: "oldest" | "newest" | "album"
    // ---------------------------------------------------------
    function detectDuplicateGroups(rows, toleranceMs, keepStrategy, includeHiddenClones) {
        // Сначала объединяем треки с одинаковым URI или совпадающим каноническим ключом + близкой длительностью
        const clusters = []; // [{ rows: [] }]
        const byUriCluster = new Map();
        const byCanonBuckets = new Map();

        for (const row of rows) {
            let targetCluster = byUriCluster.get(row.uri) || null;

            if (!targetCluster && includeHiddenClones && row.canonTitle && row.canonArtist) {
                const key = `${row.canonArtist}::${row.canonTitle}::${row.variantSig}`;
                const candidates = byCanonBuckets.get(key) || [];
                for (const candCluster of candidates) {
                    const ref = candCluster.rows[0];
                    if (
                        ref.durationMs === 0 ||
                        row.durationMs === 0 ||
                        Math.abs(ref.durationMs - row.durationMs) <= toleranceMs
                    ) {
                        targetCluster = candCluster;
                        break;
                    }
                }
            }

            if (!targetCluster) {
                targetCluster = { rows: [row] };
                clusters.push(targetCluster);
                byUriCluster.set(row.uri, targetCluster);
                if (row.canonTitle && row.canonArtist) {
                    const key = `${row.canonArtist}::${row.canonTitle}::${row.variantSig}`;
                    if (!byCanonBuckets.has(key)) byCanonBuckets.set(key, []);
                    byCanonBuckets.get(key).push(targetCluster);
                }
            } else {
                targetCluster.rows.push(row);
                byUriCluster.set(row.uri, targetCluster);
            }
        }

        const groups = [];
        for (const cl of clusters) {
            if (cl.rows.length < 2) continue;

            const sorted = cl.rows.slice().sort((a, b) => {
                if (keepStrategy === "newest") {
                    return (b.positionIndex || 0) - (a.positionIndex || 0);
                }
                if (keepStrategy === "album") {
                    // Если у одной версии альбом != названию трека (полноценный альбом, а не одноимённый сингл), ставим её выше
                    const aIsAlbum =
                        a.albumName &&
                        canonicalizeTitle(a.albumName) !== a.canonTitle
                            ? 1
                            : 0;
                    const bIsAlbum =
                        b.albumName &&
                        canonicalizeTitle(b.albumName) !== b.canonTitle
                            ? 1
                            : 0;
                    if (bIsAlbum !== aIsAlbum) return bIsAlbum - aIsAlbum;
                }
                return (a.positionIndex || 0) - (b.positionIndex || 0);
            });

            const keeper = sorted[0];
            const duplicates = sorted.slice(1).map((d) => ({
                row: d,
                isExactUri: d.uri === keeper.uri,
                checked: true,
            }));

            groups.push({ keeper, duplicates });
        }

        return groups;
    }

    async function removeSelectedDuplicates(sourceUri, groups, onProgress) {
        const toRemove = [];
        const needReinsertUris = new Set();

        for (const g of groups) {
            for (const d of g.duplicates) {
                if (!d.checked) continue;
                if (sourceUri === LIKED_SONGS_URI && d.row.uri === g.keeper.uri) {
                    // В Любимых треках один URI не может встречаться дважды, но на всякий случай не удаляем keeper
                    continue;
                }
                if (d.row.uid && d.row.uid === g.keeper.uid) {
                    // Это та же самая строка плейлиста, что и оставляемая — не трогаем
                    continue;
                }
                if (sourceUri !== LIKED_SONGS_URI && d.isExactUri && !d.row.uid) {
                    // Страховка для старых клиентов без uid: если удаление пойдёт по URI, вернём 1 копию обратно
                    needReinsertUris.add(g.keeper.uri);
                }
                toRemove.push(d.row);
            }
        }

        if (toRemove.length === 0) return 0;

        if (sourceUri === LIKED_SONGS_URI) {
            const uris = Array.from(new Set(toRemove.map((r) => r.uri)));
            for (let i = 0; i < uris.length; i += 100) {
                const chunk = uris.slice(i, i + 100);
                if (onProgress) onProgress(`Удаление клонов: ${i + chunk.length} из ${uris.length}...`);
                await Spicetify.Platform.LibraryAPI.remove({ uris: chunk });
            }
            return uris.length;
        }

        const playlistApi = Spicetify.Platform.PlaylistAPI;
        try {
            for (let i = 0; i < toRemove.length; i += 100) {
                const chunk = toRemove.slice(i, i + 100).map((r) => ({
                    uri: r.uri,
                    uid: r.uid || "",
                }));
                if (onProgress) {
                    onProgress(`Очистка плейлиста: ${Math.min(i + chunk.length, toRemove.length)} из ${toRemove.length}...`);
                }
                await playlistApi.remove(sourceUri, chunk);
            }
        } finally {
            // Возвращаем страховочную копию даже если удаление оборвалось на середине
            if (needReinsertUris.size > 0) {
                await playlistApi.add(sourceUri, Array.from(needReinsertUris), { after: "end" }, { silent: true });
            }
        }

        return toRemove.length;
    }

    // ---------------------------------------------------------
    // UI Модального окна Smart Deduplicator
    // ---------------------------------------------------------
    function injectStyles() {
        if (document.getElementById("sf-dedup-styles")) return;
        const style = document.createElement("style");
        style.id = "sf-dedup-styles";
        style.textContent = `
            .sf-dd-wrap {
                display: flex;
                flex-direction: column;
                gap: 12px;
                color: var(--spice-text, #fff);
                font-size: 13.5px;
            }
            .sf-dd-bar {
                display: flex;
                gap: 10px;
                align-items: center;
                flex-wrap: wrap;
            }
            .sf-dd-select {
                flex: 1;
                min-width: 180px;
                padding: 8px 12px;
                border-radius: 8px;
                border: 1px solid rgba(255, 255, 255, 0.16);
                background: rgba(0, 0, 0, 0.4);
                color: #fff;
                font-size: 13px;
                outline: none;
            }
            .sf-dd-select option {
                background: #181818;
                color: #fff;
            }
            .sf-dd-summary {
                padding: 10px 14px;
                border-radius: 8px;
                background: rgba(30, 215, 96, 0.11);
                border: 1px solid rgba(30, 215, 96, 0.28);
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                font-size: 13px;
            }
            .sf-dd-list {
                max-height: 295px;
                overflow-y: auto;
                display: flex;
                flex-direction: column;
                gap: 8px;
                padding-right: 4px;
            }
            .sf-dd-group {
                border-radius: 10px;
                background: rgba(255, 255, 255, 0.05);
                border: 1px solid rgba(255, 255, 255, 0.09);
                padding: 9px 12px;
                display: flex;
                flex-direction: column;
                gap: 6px;
            }
            .sf-dd-keep {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                font-size: 12.5px;
                color: rgba(255, 255, 255, 0.9);
            }
            .sf-dd-dup-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                padding: 5px 8px;
                border-radius: 6px;
                background: rgba(233, 20, 41, 0.11);
                border: 1px solid rgba(233, 20, 41, 0.22);
                font-size: 12.5px;
                cursor: pointer;
            }
            .sf-dd-tag {
                font-size: 11px;
                padding: 2px 7px;
                border-radius: 500px;
                font-weight: 700;
                white-space: nowrap;
            }
            .sf-dd-tag.keep {
                background: rgba(30, 215, 96, 0.2);
                color: #1ed760;
            }
            .sf-dd-tag.exact {
                background: rgba(255, 164, 43, 0.22);
                color: #ffb84d;
            }
            .sf-dd-tag.clone {
                background: rgba(160, 110, 255, 0.24);
                color: #cbb2ff;
            }
            .sf-dd-btn {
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
            .sf-dd-btn.danger {
                background: #ff4d5e;
                color: #fff;
            }
            .sf-dd-btn:disabled {
                opacity: 0.48;
                cursor: default;
            }
            .sf-dd-empty {
                padding: 22px 14px;
                text-align: center;
                border-radius: 10px;
                background: rgba(0, 0, 0, 0.22);
                color: rgba(255, 255, 255, 0.78);
            }
        `;
        document.head.appendChild(style);
    }

    async function openDeduplicatorModal(initialUri = "") {
        injectStyles();

        const container = document.createElement("div");
        container.className = "sf-dd-wrap";

        const playlists = await fetchEditablePlaylists();
        const defaultUri =
            initialUri ||
            Spicetify.LocalStorage.get("sqa:targetPlaylistUri") ||
            playlists[0]?.uri ||
            LIKED_SONGS_URI;

        // Строка 1: Выбор плейлиста + Кнопка сканирования
        const topBar = document.createElement("div");
        topBar.className = "sf-dd-bar";

        const plSelect = document.createElement("select");
        plSelect.className = "sf-dd-select";
        for (const pl of playlists) {
            const opt = document.createElement("option");
            opt.value = pl.uri;
            opt.textContent = pl.displayName;
            if (pl.uri === defaultUri) opt.selected = true;
            plSelect.appendChild(opt);
        }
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
            plSelect.insertBefore(opt, plSelect.firstChild);
        }

        const scanBtn = document.createElement("button");
        scanBtn.className = "sf-dd-btn";
        scanBtn.textContent = "🔍 Найти дубликаты";
        topBar.appendChild(plSelect);
        topBar.appendChild(scanBtn);
        container.appendChild(topBar);

        // Строка 2: Настройки поиска клонов и стратегии сохранения
        const optsBar = document.createElement("div");
        optsBar.className = "sf-dd-bar";

        const keepSelect = document.createElement("select");
        keepSelect.className = "sf-dd-select";
        [
            { val: "oldest", label: "Оставлять: первый добавленный в плейлист" },
            { val: "album", label: "Оставлять: альбомную версию вместо сингла" },
            { val: "newest", label: "Оставлять: последний добавленный (свежий)" },
        ].forEach((o) => {
            const opt = document.createElement("option");
            opt.value = o.val;
            opt.textContent = o.label;
            keepSelect.appendChild(opt);
        });

        const tolSelect = document.createElement("select");
        tolSelect.className = "sf-dd-select";
        [
            { val: "3500", label: "Скрытые клоны: строго (±3.5 сек, без ремиксов)" },
            { val: "8000", label: "Скрытые клоны: мягко (±8 сек, радио/альбом)" },
            { val: "0", label: "Искать только 100% одинаковые ID" },
        ].forEach((o) => {
            const opt = document.createElement("option");
            opt.value = o.val;
            opt.textContent = o.label;
            tolSelect.appendChild(opt);
        });

        optsBar.appendChild(keepSelect);
        optsBar.appendChild(tolSelect);
        container.appendChild(optsBar);

        const summaryBox = document.createElement("div");
        summaryBox.className = "sf-dd-summary";
        summaryBox.style.display = "none";
        container.appendChild(summaryBox);

        const bodyArea = document.createElement("div");
        container.appendChild(bodyArea);

        const bottomBar = document.createElement("div");
        bottomBar.className = "sf-dd-bar";
        bottomBar.style.justifyContent = "space-between";

        const hintSpan = document.createElement("span");
        hintSpan.style.fontSize = "12px";
        hintSpan.style.opacity = "0.7";
        hintSpan.textContent = "💡 Ремиксы, Live и Slowed/Sped-up версии автоматически защищены от склейки.";

        const cleanBtn = document.createElement("button");
        cleanBtn.className = "sf-dd-btn danger";
        cleanBtn.textContent = "🧹 Очистить выбранные";
        cleanBtn.disabled = true;

        bottomBar.appendChild(hintSpan);
        bottomBar.appendChild(cleanBtn);
        container.appendChild(bottomBar);

        Spicetify.PopupModal.display({
            title: "🧹 Умный чистильщик скрытых дубликатов",
            content: container,
            isLarge: true,
        });

        let loadedRows = [];
        let activeGroups = [];
        // Плейлист, к которому относятся loadedRows/activeGroups (а не тот, что сейчас выбран в списке)
        let scannedUri = "";
        // Номер последнего запущенного сканирования: результаты устаревших сканирований отбрасываются
        let scanToken = 0;
        let isCleaning = false;

        function updateCleanButtonState() {
            let checkedCount = 0;
            let exactCount = 0;
            let cloneCount = 0;

            for (const g of activeGroups) {
                for (const d of g.duplicates) {
                    if (d.isExactUri) exactCount++;
                    else cloneCount++;
                    if (d.checked) checkedCount++;
                }
            }

            const totalDups = exactCount + cloneCount;
            if (totalDups === 0) {
                summaryBox.style.display = "none";
                cleanBtn.disabled = true;
                cleanBtn.textContent = "Дубликатов нет";
                return;
            }

            summaryBox.style.display = "flex";
            summaryBox.innerHTML = `<span>Найдено повторов: <strong>${totalDups}</strong> (точных: <strong>${exactCount}</strong>, скрытых клонов сингл/альбом: <strong>${cloneCount}</strong>)</span>`;

            cleanBtn.disabled = checkedCount === 0;
            cleanBtn.textContent =
                checkedCount > 0
                    ? `🧹 Удалить дубликаты (${checkedCount} шт.)`
                    : "Ничего не отмечено";
        }

        function recomputeGroupsAndRender() {
            const tolVal = parseInt(tolSelect.value, 10);
            const includeClones = tolVal > 0;
            activeGroups = detectDuplicateGroups(
                loadedRows,
                tolVal || 3500,
                keepSelect.value,
                includeClones
            );

            bodyArea.innerHTML = "";
            if (activeGroups.length === 0) {
                summaryBox.style.display = "none";
                bodyArea.innerHTML = `<div class="sf-dd-empty">✨ Идеально чисто! Среди ${loadedRows.length} треков не найдено ни одного дубликата или скрытого клона.</div>`;
                updateCleanButtonState();
                return;
            }

            const listEl = document.createElement("div");
            listEl.className = "sf-dd-list";

            for (const g of activeGroups) {
                const card = document.createElement("div");
                card.className = "sf-dd-group";

                const keepRow = document.createElement("div");
                keepRow.className = "sf-dd-keep";
                const kLeft = document.createElement("span");
                kLeft.style.overflow = "hidden";
                kLeft.style.textOverflow = "ellipsis";
                kLeft.style.whiteSpace = "nowrap";
                kLeft.innerHTML = `<strong>${escapeHtml(g.keeper.name)}</strong> — ${escapeHtml(g.keeper.artistLabel)} <span style="opacity:0.6">(${escapeHtml(g.keeper.albumName || "релиз")} • ${formatDuration(g.keeper.durationMs)} • #${g.keeper.positionIndex})</span>`;
                const kTag = document.createElement("span");
                kTag.className = "sf-dd-tag keep";
                kTag.textContent = "✓ Оставляем";
                keepRow.appendChild(kLeft);
                keepRow.appendChild(kTag);
                card.appendChild(keepRow);

                for (const dup of g.duplicates) {
                    const dRow = document.createElement("label");
                    dRow.className = "sf-dd-dup-row";

                    const leftWrap = document.createElement("div");
                    leftWrap.style.display = "flex";
                    leftWrap.style.alignItems = "center";
                    leftWrap.style.gap = "8px";
                    leftWrap.style.minWidth = "0";

                    const cb = document.createElement("input");
                    cb.type = "checkbox";
                    cb.checked = dup.checked;
                    cb.style.accentColor = "#ff4d5e";
                    cb.onchange = () => {
                        dup.checked = cb.checked;
                        updateCleanButtonState();
                    };

                    const txt = document.createElement("span");
                    txt.style.overflow = "hidden";
                    txt.style.textOverflow = "ellipsis";
                    txt.style.whiteSpace = "nowrap";
                    txt.textContent = `${dup.row.name} — ${dup.row.artistLabel} (${dup.row.albumName || "релиз"} • ${formatDuration(dup.row.durationMs)} • #${dup.row.positionIndex})`;

                    leftWrap.appendChild(cb);
                    leftWrap.appendChild(txt);

                    const dTag = document.createElement("span");
                    dTag.className = "sf-dd-tag " + (dup.isExactUri ? "exact" : "clone");
                    dTag.textContent = dup.isExactUri ? "Точный повтор" : "Скрытый клон (разные ID)";

                    dRow.appendChild(leftWrap);
                    dRow.appendChild(dTag);
                    card.appendChild(dRow);
                }

                listEl.appendChild(card);
            }

            bodyArea.appendChild(listEl);
            updateCleanButtonState();
        }

        async function runScan() {
            if (isCleaning) return;
            const uri = plSelect.value;
            const myToken = ++scanToken;
            const isCurrent = () => myToken === scanToken;

            // Сразу забываем прошлый результат, чтобы кнопка очистки не сработала по чужим данным
            loadedRows = [];
            activeGroups = [];
            scannedUri = "";
            scanBtn.disabled = true;
            cleanBtn.disabled = true;
            summaryBox.style.display = "none";
            bodyArea.innerHTML = `<div class="sf-dd-empty">Загрузка треков плейлиста...</div>`;

            try {
                const rows = await loadPlaylistRows(uri, (msg) => {
                    if (isCurrent()) bodyArea.innerHTML = `<div class="sf-dd-empty">${escapeHtml(msg)}</div>`;
                });
                if (!isCurrent()) return; // пользователь уже выбрал другой плейлист
                loadedRows = rows;
                scannedUri = uri;
                recomputeGroupsAndRender();
            } catch (err) {
                if (!isCurrent()) return;
                console.error("[SmartDeduplicator] Ошибка сканирования:", err);
                bodyArea.innerHTML = `<div class="sf-dd-empty">Ошибка чтения плейлиста: ${escapeHtml(err?.message || err)}</div>`;
            } finally {
                if (isCurrent()) scanBtn.disabled = false;
            }
        }

        scanBtn.onclick = () => runScan();
        plSelect.onchange = () => runScan();
        keepSelect.onchange = () => {
            if (loadedRows.length > 0) recomputeGroupsAndRender();
        };
        tolSelect.onchange = () => {
            if (loadedRows.length > 0) recomputeGroupsAndRender();
        };

        cleanBtn.onclick = async () => {
            const uri = scannedUri;
            if (!uri || uri !== plSelect.value || isCleaning) {
                // Результат сканирования не соответствует выбранному плейлисту — пересканируем, ничего не удаляя
                runScan();
                return;
            }
            let rescanAfterClean = false;
            isCleaning = true;
            plSelect.disabled = true;
            cleanBtn.disabled = true;
            scanBtn.disabled = true;
            try {
                const removedCount = await removeSelectedDuplicates(uri, activeGroups, (msg) => {
                    cleanBtn.textContent = msg;
                });
                Spicetify.showNotification(`🧹 Очищено дубликатов: ${removedCount} шт.`);
                rescanAfterClean = true;
            } catch (err) {
                console.error("[SmartDeduplicator] Ошибка удаления:", err);
                Spicetify.showNotification("❌ Не удалось удалить дубликаты (проверь права на плейлист)", true);
                updateCleanButtonState();
            } finally {
                isCleaning = false;
                plSelect.disabled = false;
                scanBtn.disabled = false;
            }
            if (rescanAfterClean) await runScan();
        };

        runScan();
    }

    // Пункт контекстного меню на любом плейлисте (ПКМ)
    new Spicetify.ContextMenu.Item(
        "🧹 Найти и очистить дубликаты (включая скрытые)...",
        (uris) => {
            if (uris?.[0]) openDeduplicatorModal(uris[0]);
        },
        (uris) => Array.isArray(uris) && uris.length === 1 && isPlaylistUri(uris[0]),
        ICON_CLEAN_PATH
    ).register();

    // Кнопка в верхней панели Spotify (Topbar)
    if (Spicetify.Topbar?.Button) {
        const btn = new Spicetify.Topbar.Button(
            "🧹 Умный чистильщик скрытых дубликатов",
            ICON_CLEAN_SVG,
            () => openDeduplicatorModal("")
        );
        (window.__sfHub = window.__sfHub || []).push({ id: "dedup", title: "Чистка дубликатов", desc: "Найти скрытые повторы в плейлисте", group: "playlists", order: 2, icon: ICON_CLEAN_SVG, open: () => openDeduplicatorModal(""), button: btn });
    }

    console.log("[SmartDeduplicator] Плагин очистки скрытых дубликатов успешно загружен.");
})();

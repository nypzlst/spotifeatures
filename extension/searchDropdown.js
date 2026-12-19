// NAME: Search Dropdown (MS Store Style Instant List)
// AUTHOR: Antigravity
// DESCRIPTION: Отключает принудительный переход на страницу поиска при вводе каждой буквы и показывает мгновенный выпадающий список результатов прямо под строкой поиска (полный поиск — по нажатию Enter).

(function SearchDropdownExtension() {
    if (
        !window.Spicetify ||
        !Spicetify.Platform ||
        !Spicetify.Platform.History ||
        !Spicetify.GraphQL ||
        !Spicetify.GraphQL.Request ||
        !Spicetify.Player ||
        !Spicetify.LocalStorage
    ) {
        setTimeout(SearchDropdownExtension, 300);
        return;
    }

    const HISTORY_STORAGE_KEY = "spotifeatures:searchDropdownHistory";
    const QUICK_ADD_URI_KEY = "sqa:targetPlaylistUri";
    const QUICK_ADD_NAME_KEY = "sqa:targetPlaylistName";
    const MAX_RECENT = 8;

    let dropdownEl = null;
    let activeInput = null;
    let debounceTimer = null;
    let activeItems = []; // [{ kind, uri, title, subtitle, imageUrl, query }]
    let selectedIndex = -1;
    let isOpen = false;
    let lastRequestId = 0;

    function loadRecentItems() {
        try {
            const raw = Spicetify.LocalStorage.get(HISTORY_STORAGE_KEY);
            const parsed = raw ? JSON.parse(raw) : [];
            return Array.isArray(parsed) ? parsed : [];
        } catch (_) {
            return [];
        }
    }

    function saveRecentItem(entry) {
        if (!entry || (!entry.uri && !entry.query)) return;
        const list = loadRecentItems().filter(
            (x) => (entry.uri ? x.uri !== entry.uri : x.query !== entry.query)
        );
        list.unshift({
            kind: entry.kind || "query",
            uri: entry.uri || "",
            title: entry.title || entry.query || "",
            subtitle: entry.subtitle || "",
            imageUrl: entry.imageUrl || "",
            query: entry.query || "",
        });
        if (list.length > MAX_RECENT) list.length = MAX_RECENT;
        try {
            Spicetify.LocalStorage.set(HISTORY_STORAGE_KEY, JSON.stringify(list));
        } catch (_) {}
    }

    function removeRecentAt(idx) {
        const list = loadRecentItems();
        list.splice(idx, 1);
        try {
            Spicetify.LocalStorage.set(HISTORY_STORAGE_KEY, JSON.stringify(list));
        } catch (_) {}
    }

    function clearAllRecent() {
        try {
            Spicetify.LocalStorage.set(HISTORY_STORAGE_KEY, "[]");
        } catch (_) {}
    }

    function injectStyles() {
        if (document.getElementById("sf-search-dropdown-styles")) return;
        const style = document.createElement("style");
        style.id = "sf-search-dropdown-styles";
        style.textContent = `
            /* Скрываем стандартную пустую плашку недавних запросов, чтобы не дублировалась с нашим списком */
            #global-nav-bar [role="listbox"],
            #global-nav-bar [id*="recent-searches"] {
                display: none !important;
            }
            input[data-top-bar-search="true"]::-webkit-search-cancel-button {
                -webkit-appearance: searchfield-cancel-button !important;
                cursor: pointer;
                opacity: 0.75;
                filter: invert(1);
            }

            .sf-sdd-popup {
                position: fixed;
                z-index: 99999;
                background: var(--spice-card, #181818);
                color: var(--spice-text, #ffffff);
                border: 1px solid rgba(255, 255, 255, 0.11);
                border-radius: 12px;
                box-shadow: 0 16px 40px rgba(0, 0, 0, 0.65);
                overflow: hidden;
                display: none;
                flex-direction: column;
                max-height: min(520px, calc(100vh - 90px));
                backdrop-filter: blur(16px);
            }
            .sf-sdd-popup.open {
                display: flex;
            }
            .sf-sdd-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 10px 14px 6px;
                font-size: 11px;
                font-weight: 700;
                text-transform: uppercase;
                letter-spacing: 0.06em;
                color: rgba(255, 255, 255, 0.55);
            }
            .sf-sdd-clear-btn {
                background: none;
                border: none;
                color: rgba(255, 255, 255, 0.6);
                font-size: 11px;
                cursor: pointer;
                padding: 2px 6px;
                border-radius: 4px;
            }
            .sf-sdd-clear-btn:hover {
                color: #fff;
                background: rgba(255, 255, 255, 0.08);
            }
            .sf-sdd-list {
                overflow-y: auto;
                padding: 4px 6px 6px;
                display: flex;
                flex-direction: column;
                gap: 2px;
            }
            .sf-sdd-row {
                display: flex;
                align-items: center;
                gap: 11px;
                padding: 7px 10px;
                border-radius: 8px;
                cursor: pointer;
                transition: background 0.1s ease;
                min-height: 48px;
            }
            .sf-sdd-row:hover,
            .sf-sdd-row.active {
                background: rgba(255, 255, 255, 0.11);
            }
            .sf-sdd-thumb {
                width: 40px;
                height: 40px;
                border-radius: 5px;
                object-fit: cover;
                background: rgba(255, 255, 255, 0.08);
                flex-shrink: 0;
                display: flex;
                align-items: center;
                justify-content: center;
                font-size: 16px;
                color: rgba(255, 255, 255, 0.7);
            }
            .sf-sdd-thumb.artist {
                border-radius: 50%;
            }
            .sf-sdd-meta {
                flex: 1;
                min-width: 0;
                display: flex;
                flex-direction: column;
                gap: 2px;
            }
            .sf-sdd-title {
                font-size: 14px;
                font-weight: 600;
                color: #fff;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            .sf-sdd-sub {
                font-size: 12px;
                color: rgba(255, 255, 255, 0.62);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            .sf-sdd-actions {
                display: flex;
                align-items: center;
                gap: 4px;
                flex-shrink: 0;
            }
            .sf-sdd-icon-btn {
                width: 28px;
                height: 28px;
                border-radius: 50%;
                border: none;
                background: transparent;
                color: rgba(255, 255, 255, 0.65);
                cursor: pointer;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                font-size: 14px;
                transition: background 0.12s ease, color 0.12s ease, transform 0.12s ease;
            }
            .sf-sdd-icon-btn:hover {
                background: rgba(30, 215, 96, 0.2);
                color: #1ed760;
                transform: scale(1.08);
            }
            .sf-sdd-icon-btn.remove:hover {
                background: rgba(255, 255, 255, 0.15);
                color: #fff;
            }
            .sf-sdd-footer {
                border-top: 1px solid rgba(255, 255, 255, 0.08);
                padding: 9px 14px;
                font-size: 13px;
                font-weight: 600;
                color: #1ed760;
                cursor: pointer;
                display: flex;
                align-items: center;
                justify-content: space-between;
                background: rgba(0, 0, 0, 0.18);
            }
            .sf-sdd-footer:hover,
            .sf-sdd-footer.active {
                background: rgba(30, 215, 96, 0.14);
            }
            .sf-sdd-kbd {
                font-size: 11px;
                padding: 2px 6px;
                border-radius: 4px;
                background: rgba(255, 255, 255, 0.1);
                color: rgba(255, 255, 255, 0.75);
                font-weight: 500;
            }
            .sf-sdd-empty {
                padding: 16px 14px;
                font-size: 13px;
                color: rgba(255, 255, 255, 0.55);
                text-align: center;
            }
        `;
        document.head.appendChild(style);
    }

    function ensureDropdown() {
        injectStyles();
        if (dropdownEl && document.body.contains(dropdownEl)) return dropdownEl;
        dropdownEl = document.createElement("div");
        dropdownEl.className = "sf-sdd-popup";
        dropdownEl.addEventListener("mousedown", (e) => {
            // Не уводим фокус со строки поиска при клике по списку
            e.preventDefault();
        });
        document.body.appendChild(dropdownEl);
        return dropdownEl;
    }

    function positionDropdown(inputEl) {
        if (!dropdownEl || !inputEl) return;
        const container = inputEl.closest("form[role='search']") || inputEl.parentElement || inputEl;
        const rect = container.getBoundingClientRect();
        const width = Math.max(rect.width, 380);
        const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
        dropdownEl.style.top = `${Math.round(rect.bottom + 8)}px`;
        dropdownEl.style.left = `${Math.round(left)}px`;
        dropdownEl.style.width = `${Math.round(width)}px`;
    }

    function openDropdown(inputEl) {
        activeInput = inputEl;
        ensureDropdown();
        positionDropdown(inputEl);
        dropdownEl.classList.add("open");
        isOpen = true;
    }

    function closeDropdown() {
        isOpen = false;
        selectedIndex = -1;
        if (dropdownEl) {
            dropdownEl.classList.remove("open");
        }
    }

    function uriToPath(uri) {
        if (!uri) return "";
        try {
            if (Spicetify.URI?.fromString) {
                const parsed = Spicetify.URI.fromString(uri);
                if (parsed && typeof parsed.toURLPath === "function") {
                    return parsed.toURLPath(true);
                }
            }
        } catch (_) {}
        const parts = uri.split(":");
        if (parts.length >= 3 && parts[0] === "spotify") {
            const type = parts[1] === "playlist-v2" ? "playlist" : parts[1];
            return `/${type}/${parts[2]}`;
        }
        return "";
    }

    function openFullSearchPage(query) {
        const trimmed = (query || "").trim();
        if (!trimmed) return;
        saveRecentItem({
            kind: "query",
            query: trimmed,
            title: trimmed,
            subtitle: "Поисковый запрос",
        });
        closeDropdown();
        Spicetify.Platform.History.push(`/search/${encodeURIComponent(trimmed)}`);
    }

    async function quickAddTrackFromDropdown(item) {
        const targetUri = Spicetify.LocalStorage.get(QUICK_ADD_URI_KEY) || "";
        const targetName = Spicetify.LocalStorage.get(QUICK_ADD_NAME_KEY) || "целевой плейлист";
        if (!targetUri) {
            Spicetify.showNotification("⚡ Сначала выбери целевой плейлист (кнопка ⚡ в плеере)", true);
            return;
        }
        try {
            if (targetUri === "spotify:collection:tracks" && Spicetify.Platform.LibraryAPI?.add) {
                await Spicetify.Platform.LibraryAPI.add({ uris: [item.uri] });
            } else {
                await Spicetify.Platform.PlaylistAPI.add(targetUri, [item.uri], { after: "end" });
            }
            Spicetify.showNotification(`✅ Добавлено в «${targetName}»: ${item.title}`);
        } catch (err) {
            try {
                await Spicetify.Platform.PlaylistAPI.add(targetUri, [item.uri]);
                Spicetify.showNotification(`✅ Добавлено в «${targetName}»: ${item.title}`);
            } catch (e2) {
                Spicetify.showNotification(`❌ Не удалось добавить трек`, true);
            }
        }
    }

    function activateItem(item) {
        if (!item) return;
        if (item.kind === "full_search" || item.kind === "query") {
            const q = item.query || item.title;
            if (activeInput) activeInput.value = q;
            openFullSearchPage(q);
            return;
        }

        saveRecentItem(item);
        closeDropdown();

        if (item.kind === "track") {
            Spicetify.Player.playUri(item.uri);
            return;
        }

        const path = uriToPath(item.uri);
        if (path) {
            Spicetify.Platform.History.push(path);
        }
    }

    function pickSmallestImage(images) {
        if (!Array.isArray(images) || images.length === 0) return "";
        // Берём компактное превью (~64px), чтобы список открывался мгновенно
        const sorted = images
            .filter((img) => img && img.url)
            .slice()
            .sort((a, b) => (a.width || 999) - (b.width || 999));
        return sorted[0]?.url || "";
    }

    // Хэши Pathfinder GraphQL (автоматически подтягиваются из текущего бандла xpui-routes-search.js + резервные для 1.3.14+)
    const FALLBACK_HASHES = {
        searchDesktop: "dd4baf2c2759133c5422531bda654eadd8363589991778e0496abb8b9d9a40bc",
        searchTracks: "220d098228a4eaf216b39e8c147865244959c4cc6fd82d394d88afda0b710929",
        searchArtists: "7bf95d754fdbe32c8b161fbbe54d1ae50974900df4dce4c8f1afcbcad153224d",
        searchAlbums: "202cb3305e31e5a0767ba7925f28bd728cf8f8b0217e6da43909056071cd70e9",
        searchPlaylists: "fc3a690182167dbad20ac7a03f842b97be4e9737710600874cb903f30112ad58",
    };

    let extractedHashesPromise = null;

    function getLiveGraphqlHashes() {
        if (extractedHashesPromise) return extractedHashesPromise;
        extractedHashesPromise = (async () => {
            const hashes = { ...FALLBACK_HASHES };
            try {
                const resp = await fetch("/xpui-routes-search.js");
                if (resp.ok) {
                    const code = await resp.text();
                    const re = /"(searchDesktop|searchTracks|searchArtists|searchAlbums|searchPlaylists)","query","([a-f0-9]{64})"/g;
                    let m;
                    while ((m = re.exec(code)) !== null) {
                        hashes[m[1]] = m[2];
                    }
                }
            } catch (_) {}
            return hashes;
        })();
        return extractedHashesPromise;
    }

    function buildQueryDef(opName, hashes) {
        if (Spicetify.GraphQL?.Definitions?.[opName]) {
            return Spicetify.GraphQL.Definitions[opName];
        }
        return {
            name: opName,
            operation: "query",
            sha256Hash: hashes[opName] || FALLBACK_HASHES[opName],
            value: null,
        };
    }

    function parseGraphqlEntity(wrapper) {
        if (!wrapper) return null;
        const wrapperType = wrapper.__typename || "";
        const d = wrapper.data || wrapper;
        const uri = d?.uri || wrapper?.uri || "";
        if (!d || !uri) return null;

        let type = (d.__typename || wrapperType.replace(/ResponseWrapper$/i, "")).toLowerCase();
        if (!type || type === "unknown") {
            const uriParts = uri.split(":");
            if (uriParts.length >= 2) type = uriParts[1].toLowerCase();
        }

        if (type === "track") {
            const artists = Array.isArray(d.artists?.items)
                ? d.artists.items
                      .map((a) => a?.profile?.name || a?.name)
                      .filter(Boolean)
                      .join(", ")
                : "";
            const sources =
                d.albumOfTrack?.coverArt?.sources ||
                d.album?.coverArt?.sources ||
                d.album?.images ||
                [];
            return {
                kind: "track",
                uri,
                title: d.name || "Трек",
                subtitle: artists ? `Трек • ${artists}` : "Трек",
                imageUrl: pickSmallestImage(sources),
            };
        }

        if (type === "artist") {
            const sources =
                d.visuals?.avatarImage?.sources ||
                d.avatar?.sources ||
                d.coverArt?.sources ||
                [];
            return {
                kind: "artist",
                uri,
                title: d.profile?.name || d.name || "Исполнитель",
                subtitle: "Исполнитель",
                imageUrl: pickSmallestImage(sources),
            };
        }

        if (type === "album") {
            const artists = Array.isArray(d.artists?.items)
                ? d.artists.items
                      .map((a) => a?.profile?.name || a?.name)
                      .filter(Boolean)
                      .join(", ")
                : "";
            const sources = d.coverArt?.sources || d.images || [];
            return {
                kind: "album",
                uri,
                title: d.name || "Альбом",
                subtitle: artists ? `Альбом • ${artists}` : "Альбом",
                imageUrl: pickSmallestImage(sources),
            };
        }

        if (type === "playlist" || type === "playlist-v2") {
            const owner =
                d.ownerV2?.data?.name ||
                d.ownerV2?.data?.username ||
                d.owner?.display_name ||
                "";
            const sources = Array.isArray(d.images?.items)
                ? d.images.items.flatMap((img) => img?.sources || [])
                : d.images || [];
            return {
                kind: "playlist",
                uri,
                title: d.name || "Плейлист",
                subtitle: owner ? `Плейлист • ${owner}` : "Плейлист",
                imageUrl: pickSmallestImage(sources),
            };
        }

        return null;
    }

    function collectFromSearchV2(u) {
        if (!u) return [];
        const items = [];
        const seen = new Set();

        function pushUnique(parsed) {
            if (!parsed || !parsed.uri || seen.has(parsed.uri)) return;
            seen.add(parsed.uri);
            items.push(parsed);
        }

        const topWrappers = Array.isArray(u.topResultsV2?.itemsV2)
            ? u.topResultsV2.itemsV2
            : Array.isArray(u.topResults?.itemsV2)
            ? u.topResults.itemsV2
            : [];
        for (const entry of topWrappers.slice(0, 4)) {
            pushUnique(parseGraphqlEntity(entry?.item || entry));
        }

        const trackWrappers = Array.isArray(u.tracksV2?.items) ? u.tracksV2.items : [];
        for (const entry of trackWrappers.slice(0, 6)) {
            pushUnique(parseGraphqlEntity(entry?.item || entry));
        }

        const artistWrappers = Array.isArray(u.artists?.items) ? u.artists.items : [];
        for (const entry of artistWrappers.slice(0, 2)) {
            pushUnique(parseGraphqlEntity(entry?.item || entry));
        }

        const albumWrappers = Array.isArray(u.albumsV2?.items) ? u.albumsV2.items : [];
        for (const entry of albumWrappers.slice(0, 2)) {
            pushUnique(parseGraphqlEntity(entry?.item || entry));
        }

        const playlistWrappers = Array.isArray(u.playlists?.items) ? u.playlists.items : [];
        for (const entry of playlistWrappers.slice(0, 2)) {
            pushUnique(parseGraphqlEntity(entry?.item || entry));
        }

        return items.slice(0, 9);
    }

    async function fetchSearchSuggestions(query) {
        const hashes = await getLiveGraphqlHashes();

        // Попытка 1: единый запрос searchDesktop (со всеми полями Spotify 1.3.14+ и 1.2.x)
        try {
            const desktopDef = buildQueryDef("searchDesktop", hashes);
            const resp = await Spicetify.GraphQL.Request(desktopDef, {
                searchTerm: query,
                offset: 0,
                limit: 8,
                numberOfTopResults: 5,
                includeAudiobooks: true,
                includeArtistHasConcertsField: false,
                includePreReleases: true,
                includeAlbumPreReleases: false,
                includeAuthors: false,
                includeEpisodeContentRatingsV2: false,
                includeLocalConcertsField: false,
                isPrefix: null,
                sectionFilters: ["GENERIC"],
                clientFeatures: [],
            });
            const collected = collectFromSearchV2(resp?.data?.searchV2);
            if (collected.length > 0) return collected;
        } catch (e1) {
            console.warn("[SearchDropdown] searchDesktop fallback:", e1);
        }

        // Попытка 2: параллельный запрос по категориям (searchTracks + searchArtists + searchAlbums)
        const catVars = {
            searchTerm: query,
            offset: 0,
            limit: 6,
            numberOfTopResults: 5,
            includeAudiobooks: false,
            includePreReleases: false,
            includeAlbumPreReleases: false,
            includeAuthors: false,
            includeEpisodeContentRatingsV2: false,
        };

        const [trResp, arResp, alResp] = await Promise.all([
            Spicetify.GraphQL.Request(buildQueryDef("searchTracks", hashes), catVars).catch(() => null),
            Spicetify.GraphQL.Request(buildQueryDef("searchArtists", hashes), catVars).catch(() => null),
            Spicetify.GraphQL.Request(buildQueryDef("searchAlbums", hashes), catVars).catch(() => null),
        ]);

        return collectFromSearchV2({
            tracksV2: trResp?.data?.searchV2?.tracksV2,
            artists: arResp?.data?.searchV2?.artists,
            albumsV2: alResp?.data?.searchV2?.albumsV2,
        });
    }

    function renderRecentView() {
        ensureDropdown();
        const recents = loadRecentItems();
        activeItems = recents.slice();
        selectedIndex = -1;

        dropdownEl.innerHTML = "";

        const header = document.createElement("div");
        header.className = "sf-sdd-header";
        const hTitle = document.createElement("span");
        hTitle.textContent = "Недавний поиск";
        header.appendChild(hTitle);

        if (recents.length > 0) {
            const clearBtn = document.createElement("button");
            clearBtn.className = "sf-sdd-clear-btn";
            clearBtn.textContent = "Очистить";
            clearBtn.onclick = (e) => {
                e.stopPropagation();
                clearAllRecent();
                renderRecentView();
            };
            header.appendChild(clearBtn);
        }
        dropdownEl.appendChild(header);

        if (recents.length === 0) {
            const empty = document.createElement("div");
            empty.className = "sf-sdd-empty";
            empty.textContent = "Начни вводить название трека, артиста или плейлиста (Enter — полный поиск)";
            dropdownEl.appendChild(empty);
            return;
        }

        const listEl = document.createElement("div");
        listEl.className = "sf-sdd-list";
        recents.forEach((item, idx) => {
            const row = buildRowElement(item, idx, true);
            listEl.appendChild(row);
        });
        dropdownEl.appendChild(listEl);
    }

    function renderSuggestionsView(query, items, isLoading = false) {
        ensureDropdown();
        activeItems = items.concat([
            {
                kind: "full_search",
                query,
                title: `Показать все результаты для «${query}»`,
            },
        ]);
        selectedIndex = -1;

        dropdownEl.innerHTML = "";

        if (isLoading && items.length === 0) {
            const loading = document.createElement("div");
            loading.className = "sf-sdd-empty";
            loading.textContent = "Поиск...";
            dropdownEl.appendChild(loading);
        } else if (items.length === 0) {
            const empty = document.createElement("div");
            empty.className = "sf-sdd-empty";
            empty.textContent = "Быстрых совпадений нет — нажми Enter для полного поиска";
            dropdownEl.appendChild(empty);
        } else {
            const listEl = document.createElement("div");
            listEl.className = "sf-sdd-list";
            items.forEach((item, idx) => {
                listEl.appendChild(buildRowElement(item, idx, false));
            });
            dropdownEl.appendChild(listEl);
        }

        const footer = document.createElement("div");
        footer.className = "sf-sdd-footer";
        footer.dataset.idx = String(activeItems.length - 1);
        const fText = document.createElement("span");
        fText.textContent = `🔍 Все результаты по запросу «${query}»`;
        const fKbd = document.createElement("span");
        fKbd.className = "sf-sdd-kbd";
        fKbd.textContent = "Enter ↵";
        footer.appendChild(fText);
        footer.appendChild(fKbd);
        footer.onclick = () => openFullSearchPage(query);
        dropdownEl.appendChild(footer);
    }

    function buildRowElement(item, idx, isRecent) {
        const row = document.createElement("div");
        row.className = "sf-sdd-row";
        row.dataset.idx = String(idx);

        if (item.imageUrl) {
            const img = document.createElement("img");
            img.className = "sf-sdd-thumb" + (item.kind === "artist" ? " artist" : "");
            img.src = item.imageUrl;
            img.alt = "";
            row.appendChild(img);
        } else {
            const placeholder = document.createElement("div");
            placeholder.className = "sf-sdd-thumb" + (item.kind === "artist" ? " artist" : "");
            placeholder.textContent = item.kind === "query" ? "🔍" : "🎵";
            row.appendChild(placeholder);
        }

        const meta = document.createElement("div");
        meta.className = "sf-sdd-meta";
        const title = document.createElement("div");
        title.className = "sf-sdd-title";
        title.textContent = item.title;
        const sub = document.createElement("div");
        sub.className = "sf-sdd-sub";
        sub.textContent = item.subtitle || "";
        meta.appendChild(title);
        if (item.subtitle) meta.appendChild(sub);
        row.appendChild(meta);

        const actions = document.createElement("div");
        actions.className = "sf-sdd-actions";

        if (item.kind === "track" && item.uri) {
            const qaName = Spicetify.LocalStorage.get(QUICK_ADD_NAME_KEY);
            const boltBtn = document.createElement("button");
            boltBtn.className = "sf-sdd-icon-btn";
            boltBtn.title = qaName
                ? `⚡ Быстро добавить в «${qaName}»`
                : "⚡ Быстро добавить в выбранный плейлист";
            boltBtn.textContent = "⚡";
            boltBtn.onclick = (e) => {
                e.stopPropagation();
                quickAddTrackFromDropdown(item);
            };
            actions.appendChild(boltBtn);
        }

        if (isRecent) {
            const delBtn = document.createElement("button");
            delBtn.className = "sf-sdd-icon-btn remove";
            delBtn.title = "Убрать из истории";
            delBtn.textContent = "✕";
            delBtn.onclick = (e) => {
                e.stopPropagation();
                removeRecentAt(idx);
                renderRecentView();
            };
            actions.appendChild(delBtn);
        }

        row.appendChild(actions);
        row.onclick = () => activateItem(item);
        return row;
    }

    function updateHighlight() {
        if (!dropdownEl) return;
        const selectable = dropdownEl.querySelectorAll("[data-idx]");
        selectable.forEach((el) => {
            const idx = parseInt(el.dataset.idx, 10);
            if (idx === selectedIndex) {
                el.classList.add("active");
                el.scrollIntoView({ block: "nearest" });
            } else {
                el.classList.remove("active");
            }
        });
    }

    function handleQueryTyped(inputEl) {
        openDropdown(inputEl);
        const query = (inputEl.value || "").trim();

        if (debounceTimer) {
            clearTimeout(debounceTimer);
            debounceTimer = null;
        }

        if (!query) {
            lastRequestId++;
            renderRecentView();
            return;
        }

        const reqId = ++lastRequestId;
        debounceTimer = setTimeout(async () => {
            try {
                const results = await fetchSearchSuggestions(query);
                if (reqId !== lastRequestId || !isOpen) return;
                renderSuggestionsView(query, results, false);
            } catch (err) {
                console.warn("[SearchDropdown] Ошибка получения подсказок:", err);
                if (reqId !== lastRequestId || !isOpen) return;
                renderSuggestionsView(query, [], false);
            }
        }, 140);
    }

    function isTopSearchBarInput(el) {
        if (!el || el.tagName !== "INPUT") return false;
        return (
            el.getAttribute("data-top-bar-search") === "true" ||
            Boolean(el.closest("#global-nav-bar") && el.getAttribute("role") === "combobox")
        );
    }

    // ---------------------------------------------------------
    // Перехват событий в фазе capture (ДО React-обработчиков Spotify)
    // ---------------------------------------------------------

    // 1. Блокируем авто-редирект на /search при клике в строку поиска (когда relatedTarget === null)
    window.addEventListener(
        "focusin",
        (e) => {
            const target = e.target;
            if (!isTopSearchBarInput(target)) return;
            if (e.relatedTarget === null) {
                try {
                    Object.defineProperty(e, "relatedTarget", {
                        value: document.body,
                        configurable: true,
                    });
                } catch (_) {}
            }
            openDropdown(target);
            if ((target.value || "").trim() === "") {
                renderRecentView();
            } else {
                handleQueryTyped(target);
            }
        },
        true
    );

    // 2. Блокируем "инста-поиск" (автопереход страницы на каждую введённую букву)
    function interceptInputEvent(e) {
        const target = e.target;
        if (!isTopSearchBarInput(target)) return;
        e.stopImmediatePropagation();
        handleQueryTyped(target);
    }

    window.addEventListener("input", interceptInputEvent, true);
    window.addEventListener("change", interceptInputEvent, true);

    // 3. Клавиатурная навигация по выпадающему списку (↑, ↓, Enter, Escape)
    window.addEventListener(
        "keydown",
        (e) => {
            const target = e.target;
            if (!isTopSearchBarInput(target)) return;

            if (e.key === "ArrowDown") {
                if (!isOpen) handleQueryTyped(target);
                if (activeItems.length > 0) {
                    e.preventDefault();
                    e.stopImmediatePropagation();
                    selectedIndex = (selectedIndex + 1) % activeItems.length;
                    updateHighlight();
                }
                return;
            }

            if (e.key === "ArrowUp") {
                if (!isOpen) handleQueryTyped(target);
                if (activeItems.length > 0) {
                    e.preventDefault();
                    e.stopImmediatePropagation();
                    selectedIndex =
                        selectedIndex <= 0 ? activeItems.length - 1 : selectedIndex - 1;
                    updateHighlight();
                }
                return;
            }

            if (e.key === "Enter") {
                e.preventDefault();
                e.stopImmediatePropagation();
                if (isOpen && selectedIndex >= 0 && activeItems[selectedIndex]) {
                    activateItem(activeItems[selectedIndex]);
                } else {
                    openFullSearchPage(target.value);
                }
                return;
            }

            if (e.key === "Escape") {
                if (isOpen) {
                    e.preventDefault();
                    e.stopImmediatePropagation();
                    closeDropdown();
                    target.blur();
                }
            }
        },
        true
    );

    // Закрытие при клике вне строки поиска и списка
    document.addEventListener("mousedown", (e) => {
        const t = e.target;
        if (activeInput && activeInput.closest("form[role='search']")?.contains(t) && t !== activeInput) {
            setTimeout(() => {
                if (activeInput && document.activeElement === activeInput) {
                    handleQueryTyped(activeInput);
                }
            }, 20);
        }
        if (!isOpen) return;
        if (dropdownEl && dropdownEl.contains(t)) return;
        if (activeInput && (t === activeInput || activeInput.closest("form[role='search']")?.contains(t))) {
            return;
        }
        closeDropdown();
    });

    window.addEventListener("resize", () => {
        if (isOpen && activeInput) positionDropdown(activeInput);
    });

    Spicetify.Platform.History.listen(() => {
        closeDropdown();
    });

    console.log("[SearchDropdown] Плагин выпадающего списка поиска успешно загружен.");
})();

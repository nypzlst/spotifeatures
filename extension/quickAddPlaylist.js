// NAME: Quick Add to Playlist (In-Game Hotkey)
// AUTHOR: Antigravity
// DESCRIPTION: Мгновенное добавление текущего трека в заранее выбранный плейлист (из Spotify или по глобальному хоткею прямо во время игры, например в Dota 2).

(function QuickAddPlaylistExtension() {
    if (
        !window.Spicetify ||
        !Spicetify.Player ||
        !Spicetify.Platform ||
        !Spicetify.Platform.PlaylistAPI ||
        !Spicetify.Platform.RootlistAPI ||
        !Spicetify.PopupModal ||
        !Spicetify.Playbar ||
        !Spicetify.Playbar.Button ||
        !Spicetify.ContextMenu ||
        !Spicetify.LocalStorage ||
        !Spicetify.URI
    ) {
        setTimeout(QuickAddPlaylistExtension, 300);
        return;
    }

    const STORAGE_KEYS = {
        TARGET_URI: "sqa:targetPlaylistUri",
        TARGET_NAME: "sqa:targetPlaylistName",
        NO_DUPLICATES: "sqa:preventDuplicates",
        PORT: "sqa:bridgePort",
    };

    const LIKED_SONGS_URI = "spotify:collection:tracks";
    const DEFAULT_PORT = 29741;

    // SVG-иконка молнии с плюсом (явно белая 16x16, чтобы отлично читалась на любой теме)
    const ICON_BOLT_PLUS =
        '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="#ffffff"><path fill="#ffffff" d="M8.6 1L2.2 8.5h4.3L5.5 15l6.5-7.5H7.8L8.6 1zm3.9 8.5v2h-2V13h2v2H14v-2h2v-1.5h-2v-2h-1.5z"/></svg>';

    // Кэш недавно добавленных треков (защита от двойного нажатия в замесе)
    const recentSessionAdds = new Map(); // playlistUri -> Set<trackUri>
    let isAddingNow = false;

    // Состояние подключения к фоновому трей-агенту Windows
    let ws = null;
    let wsConnected = false;
    let reconnectTimer = null;
    let pollAbortController = null;
    let httpBridgeConnected = false;
    let lastHandledSeq = 0;
    let statusListeners = new Set();

    function getTargetUri() {
        return Spicetify.LocalStorage.get(STORAGE_KEYS.TARGET_URI) || "";
    }

    function getTargetName() {
        return Spicetify.LocalStorage.get(STORAGE_KEYS.TARGET_NAME) || "";
    }

    function getPreventDuplicates() {
        const raw = Spicetify.LocalStorage.get(STORAGE_KEYS.NO_DUPLICATES);
        return raw === null ? true : raw === "true";
    }

    function getBridgePort() {
        const raw = parseInt(Spicetify.LocalStorage.get(STORAGE_KEYS.PORT) || "", 10);
        return Number.isFinite(raw) && raw > 1024 && raw < 65535 ? raw : DEFAULT_PORT;
    }

    function setTargetPlaylist(uri, name) {
        Spicetify.LocalStorage.set(STORAGE_KEYS.TARGET_URI, uri);
        Spicetify.LocalStorage.set(STORAGE_KEYS.TARGET_NAME, name);
        updatePlaybarButtonState();
        broadcastStateToHelper();
        warmTarget();
    }

    function isBridgeActive() {
        return wsConnected || httpBridgeConnected;
    }

    function notifyStatusListeners() {
        for (const fn of statusListeners) {
            try {
                fn(isBridgeActive());
            } catch (_) {}
        }
    }

    function isPlaylistUri(uri) {
        if (!uri || typeof uri !== "string") return false;
        if (typeof Spicetify.URI.isPlaylistV1OrV2 === "function") {
            try {
                return Spicetify.URI.isPlaylistV1OrV2(uri);
            } catch (_) {}
        }
        return /^spotify:playlist(-v2)?:/i.test(uri);
    }

    function normalizePlaylistInput(rawInput) {
        if (!rawInput) return "";
        const trimmed = rawInput.trim();
        if (isPlaylistUri(trimmed)) return trimmed;

        // Поддержка ссылок вида https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=...
        const match = trimmed.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?playlist\/([a-zA-Z0-9]+)/i);
        if (match && match[1]) {
            return `spotify:playlist:${match[1]}`;
        }
        return "";
    }

    function extractCoverUrlFromItem(item) {
        if (!item) return "";
        let cover = "";
        if (Array.isArray(item.images) && item.images.length > 0) {
            // HUD трея рисует обложку 100×100: берём самую лёгкую не меньше 96 px (обычно 300×300, ~25 КБ)
            const sorted = item.images
                .filter((img) => img && img.url)
                .slice()
                .sort((a, b) => (a.width || 9999) - (b.width || 9999));
            cover = (sorted.find((img) => (img.width || 0) >= 96) || sorted[sorted.length - 1])?.url || "";
        }
        if (!cover) {
            cover =
                item.metadata?.image_url ||
                item.metadata?.image_small_url ||
                item.album?.images?.[item.album.images.length - 1]?.url ||
                "";
        }
        if (cover.startsWith("spotify:image:")) {
            cover = "https://i.scdn.co/image/" + cover.slice("spotify:image:".length);
        }
        return cover;
    }

    function getUpcomingCoverUrls(limit = 3) {
        const urls = [];
        const seen = new Set();
        const nextItems =
            Spicetify.Player.data?.nextItems ||
            Spicetify.Queue?.nextTracks?.map((t) => t?.contextTrack) ||
            [];
        if (!Array.isArray(nextItems)) return urls;
        for (const it of nextItems) {
            if (urls.length >= limit) break;
            const u = extractCoverUrlFromItem(it);
            if (u && !seen.has(u)) {
                seen.add(u);
                urls.push(u);
            }
        }
        return urls;
    }

    function getCurrentTrackInfo() {
        const data = Spicetify.Player.data;
        const item = data?.item || data?.track;
        if (!item || !item.uri) return null;

        const uri = item.uri;
        if (
            data?.isAd ||
            item.type === "ad" ||
            uri.startsWith("spotify:ad:") ||
            uri.startsWith("spotify:local:")
        ) {
            return {
                uri,
                isUnsupported: true,
                reason: uri.startsWith("spotify:local:")
                    ? "Локальные файлы нельзя добавить через API плейлиста"
                    : "Сейчас воспроизводится реклама",
            };
        }

        const title = item.name || item.metadata?.title || "Без названия";
        let artist = "";
        if (Array.isArray(item.artists) && item.artists.length > 0) {
            artist = item.artists
                .map((a) => a?.name)
                .filter(Boolean)
                .join(", ");
        } else if (item.metadata?.artist_name) {
            artist = item.metadata.artist_name;
        }

        const cover = extractCoverUrlFromItem(item);

        const album = item.album?.name || item.metadata?.album_title || "";
        const durationMs = Number(item.duration?.milliseconds ?? item.duration ?? item.metadata?.duration) || 0;

        return {
            uri,
            title,
            artist,
            album,
            durationMs,
            cover,
            label: artist ? `${artist} — ${title}` : title,
            isUnsupported: false,
        };
    }

    async function resolvePlaylistName(uri) {
        if (uri === LIKED_SONGS_URI) return "Любимые треки";
        try {
            if (typeof Spicetify.Platform.PlaylistAPI.getMetadata === "function") {
                const meta = await Spicetify.Platform.PlaylistAPI.getMetadata(uri);
                if (meta?.name) return meta.name;
            }
        } catch (_) {}

        try {
            const playlists = await fetchAllUserPlaylists();
            const found = playlists.find((p) => p.uri === uri);
            if (found?.name) return found.name;
        } catch (_) {}

        return "Выбранный плейлист";
    }

    async function fetchAllUserPlaylists() {
        const results = [];
        const seen = new Set();

        function walk(node, folderPrefix) {
            if (!node) return;
            const items = Array.isArray(node.items) ? node.items : [];
            for (const item of items) {
                if (!item) continue;
                if (item.type === "folder" || Array.isArray(item.items)) {
                    const nextPrefix = item.name
                        ? folderPrefix
                            ? `${folderPrefix} / ${item.name}`
                            : item.name
                        : folderPrefix;
                    walk(item, nextPrefix);
                } else if (item.type === "playlist" || isPlaylistUri(item.uri)) {
                    if (!item.uri || seen.has(item.uri)) continue;
                    // Оставляем плейлисты, куда можно добавлять треки (свои и совместные)
                    if (item.canAdd === false && item.isOwnedBySelf === false) continue;
                    seen.add(item.uri);
                    results.push({
                        uri: item.uri,
                        name: item.name || "Без названия",
                        displayName: folderPrefix
                            ? `${folderPrefix} / ${item.name || "Без названия"}`
                            : item.name || "Без названия",
                        canAdd: item.canAdd !== false,
                    });
                }
            }
        }

        const root = await Spicetify.Platform.RootlistAPI.getContents();
        walk(root, "");
        return results;
    }

    async function isTrackAlreadyInPlaylist(playlistUri, trackUri) {
        const sessionSet = recentSessionAdds.get(playlistUri);
        if (sessionSet && sessionSet.has(trackUri)) {
            return true;
        }

        if (playlistUri === LIKED_SONGS_URI) {
            try {
                if (Spicetify.Platform.LibraryAPI?.contains) {
                    const res = await Spicetify.Platform.LibraryAPI.contains(trackUri);
                    if (Array.isArray(res)) return Boolean(res[0]);
                    if (typeof res === "boolean") return res;
                }
            } catch (_) {}
            return false;
        }

        try {
            if (window.SFCore?.playlist) return await window.SFCore.playlist.has(playlistUri, trackUri);
            if (typeof Spicetify.Platform.PlaylistAPI.getContents === "function") {
                const contents = await Spicetify.Platform.PlaylistAPI.getContents(playlistUri);
                const items = contents?.items;
                if (Array.isArray(items)) {
                    return items.some(
                        (row) => row?.uri === trackUri || row?.track?.uri === trackUri
                    );
                }
            }
        } catch (err) {
            console.warn("[QuickAdd] Не удалось проверить дубликаты:", err);
        }
        return false;
    }

    async function insertTrackIntoTarget(targetUri, trackUri) {
        if (targetUri === LIKED_SONGS_URI) {
            if (Spicetify.Platform.LibraryAPI?.add) {
                await Spicetify.Platform.LibraryAPI.add({ uris: [trackUri], silent: true });
                return;
            }
            Spicetify.Player.toggleHeart();
            return;
        }

        const playlistApi = Spicetify.Platform.PlaylistAPI;
        const errors = [];

        // Способ 1: актуальная сигнатура Spicetify PlaylistAPI.add(uri, tracks, options, { silent }).
        // silent — Spotify не показывает своё «Добавлено сюда», иначе сообщений два: его и наше
        try {
            await playlistApi.add(targetUri, [trackUri], { after: "end" }, { silent: true });
            return;
        } catch (e1) {
            errors.push(e1);
        }

        // Способ 2: пустой объект опций
        try {
            await playlistApi.add(targetUri, [trackUri], {}, { silent: true });
            return;
        } catch (e2) {
            errors.push(e2);
        }

        // Способ 3: двухпараметрический вызов
        try {
            await playlistApi.add(targetUri, [trackUri]);
            return;
        } catch (e3) {
            errors.push(e3);
        }

        // Способ 4: резервный вызов через CosmosAsync
        if (Spicetify.CosmosAsync?.post) {
            const playlistId = targetUri.split(":").pop();
            await Spicetify.CosmosAsync.post(
                `sp://core-playlist/v1/playlist/${playlistId}/rows`,
                { items: [{ uri: trackUri }] }
            );
            return;
        }

        throw errors[0] || new Error("Не удалось вызвать PlaylistAPI.add");
    }

    // Сообщаем другим расширениям (пульт «Моей волны»), что трек добавлен или уже был в плейлисте —
    // так кнопка «В плейлист» зеленеет и после F7 из игры
    function announceQuickAdd(status, trackUri, targetUri) {
        try {
            window.dispatchEvent(new CustomEvent("sf:quickadd", { detail: { status, trackUri, targetUri } }));
        } catch (_) {}
    }

    async function quickAddCurrentTrack(triggerSource = "ui") {
        if (isAddingNow) {
            return {
                status: "busy",
                message: "Добавление уже выполняется...",
            };
        }

        const targetUri = getTargetUri();
        const targetName = getTargetName() || "Выбранный плейлист";

        if (!targetUri) {
            const msg = "Сначала выбери целевой плейлист в Spotify (кнопка ⚡)";
            Spicetify.showNotification(`⚡ ${msg}`, true);
            if (triggerSource === "ui") {
                openSettingsModal();
            }
            return {
                status: "no_playlist",
                message: msg,
            };
        }

        const track = getCurrentTrackInfo();
        if (!track) {
            const msg = "Сейчас в Spotify ничего не играет";
            Spicetify.showNotification(`⚡ ${msg}`, true);
            return {
                status: "no_track",
                message: msg,
                playlist: targetName,
            };
        }

        if (track.isUnsupported) {
            Spicetify.showNotification(`⚡ ${track.reason}`, true);
            return {
                status: "error",
                message: track.reason,
                playlist: targetName,
            };
        }

        isAddingNow = true;
        // Сколько заняли проверка и запись — в журнал трея: иначе по «F7 тормозит» не понять, на каком шаге
        const startedAt = Date.now();
        let checkedAt = startedAt;
        const timing = () => ({ checkMs: checkedAt - startedAt, addMs: Date.now() - checkedAt });
        try {
            if (getPreventDuplicates()) {
                const exists = await isTrackAlreadyInPlaylist(targetUri, track.uri);
                checkedAt = Date.now();
                if (exists) {
                    const msg = `Уже есть в «${targetName}»: ${track.label}`;
                    Spicetify.showNotification(`⚡ ${msg}`);
                    flashPlaybarButton();
                    announceQuickAdd("duplicate", track.uri, targetUri);
                    return {
                        status: "duplicate",
                        track: track.label,
                        title: track.title,
                        artist: track.artist,
                        cover: track.cover,
                        playlist: targetName,
                        message: msg,
                        checkMs: checkedAt - startedAt,
                    };
                }
            }

            await insertTrackIntoTarget(targetUri, track.uri);
            const spent = timing();

            if (!recentSessionAdds.has(targetUri)) {
                recentSessionAdds.set(targetUri, new Set());
            }
            recentSessionAdds.get(targetUri).add(track.uri);

            const msg = `Добавлено в «${targetName}»: ${track.label}`;
            Spicetify.showNotification(`✅ ${msg}`);
            flashPlaybarButton();
            announceQuickAdd("added", track.uri, targetUri);

            return {
                status: "added",
                track: track.label,
                title: track.title,
                artist: track.artist,
                cover: track.cover,
                playlist: targetName,
                message: msg,
                ...spent,
            };
        } catch (err) {
            console.error("[QuickAdd] Ошибка добавления трека:", err);
            const msg = `Ошибка добавления в «${targetName}»`;
            Spicetify.showNotification(`❌ ${msg}`, true);
            return {
                status: "error",
                track: track.label,
                playlist: targetName,
                message: `${msg}: ${err?.message || err}`,
                ...timing(),
            };
        } finally {
            isAddingNow = false;
        }
    }

    // ---------------------------------------------------------
    // UI: Кнопка в нижней панели плеера (Playbar)
    // ЛКМ — мгновенно добавить трек (или открыть выбор, если не задан)
    // ПКМ или Shift+ЛКМ — открыть окно настроек и выбора плейлиста
    // ---------------------------------------------------------
    const playbarButton = new Spicetify.Playbar.Button(
        "Quick Add: выбери плейлист (ПКМ — настройки)",
        ICON_BOLT_PLUS,
        async (_self, event) => {
            if (event?.shiftKey || !getTargetUri()) {
                openSettingsModal();
                return;
            }
            const result = await quickAddCurrentTrack("ui");
            sendResultToHelper(result);
        },
        false,
        Boolean(getTargetUri())
    );
    playbarButton.register();

    function bindPlaybarContextMenu() {
        const el = playbarButton.element;
        if (!el) {
            setTimeout(bindPlaybarContextMenu, 500);
            return;
        }
        el.style.color = "#ffffff";
        const svg = el.querySelector("svg");
        if (svg) {
            svg.style.width = "16px";
            svg.style.height = "16px";
            svg.style.fill = "#ffffff";
            svg.style.color = "#ffffff";
            svg.style.display = "block";
        }
        el.addEventListener("contextmenu", (e) => {
            e.preventDefault();
            e.stopPropagation();
            openSettingsModal();
        });
    }
    bindPlaybarContextMenu();

    function updatePlaybarButtonState() {
        const name = getTargetName();
        const uri = getTargetUri();
        if (uri && name) {
            playbarButton.label = `⚡ В «${name}» (ЛКМ — добавить трек, ПКМ — сменить плейлист)`;
            playbarButton.active = true;
        } else {
            playbarButton.label = "⚡ Quick Add: нажми, чтобы выбрать целевой плейлист";
            playbarButton.active = false;
        }
    }
    updatePlaybarButtonState();

    function flashPlaybarButton() {
        const el = playbarButton.element;
        if (!el) return;
        el.style.transition = "transform 0.16s ease, color 0.16s ease";
        el.style.transform = "scale(1.28)";
        el.style.color = "#1ed760";
        setTimeout(() => {
            el.style.transform = "";
            el.style.color = "";
        }, 260);
    }

    // ---------------------------------------------------------
    // UI: Пункт контекстного меню на любом плейлисте (ПКМ по плейлисту)
    // ---------------------------------------------------------
    const contextMenuItem = new Spicetify.ContextMenu.Item(
        "⚡ Сделать плейлистом для быстрого добавления (In-Game)",
        async (uris) => {
            const uri = uris?.[0];
            if (!uri) return;
            const name = await resolvePlaylistName(uri);
            setTargetPlaylist(uri, name);
            Spicetify.showNotification(`⚡ Целевой плейлист: «${name}»`);
        },
        (uris) => Array.isArray(uris) && uris.length === 1 && isPlaylistUri(uris[0]),
        ICON_BOLT_PLUS
    );
    contextMenuItem.register();
    // В группе кнопок SpotiFeatures: выбор целевого плейлиста (своей кнопки в верхней панели нет)
    (window.__sfHub = window.__sfHub || []).push({ id: "quickadd", title: "Quick Add", desc: "Целевой плейлист для F7", group: "settings", order: 3, icon: ICON_BOLT_PLUS, open: () => openSettingsModal() });

    // Горячая клавиша внутри самого окна Spotify (Ctrl+Shift+Q — настройки)
    if (Spicetify.Keyboard?.registerShortcut) {
        try {
            Spicetify.Keyboard.registerShortcut(
                { key: "q", ctrl: true, shift: true },
                () => openSettingsModal()
            );
        } catch (_) {}
    }

    // ---------------------------------------------------------
    // UI: Модальное окно выбора плейлиста и настроек
    // ---------------------------------------------------------
    function injectModalStyles() {
        if (document.getElementById("sqa-modal-styles")) return;
        const style = document.createElement("style");
        style.id = "sqa-modal-styles";
        style.textContent = `
            .sqa-wrap {
                display: flex;
                flex-direction: column;
                gap: 14px;
                color: var(--spice-text, #fff);
                font-size: 14px;
            }
            .sqa-status-bar {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 10px 14px;
                border-radius: 8px;
                background: rgba(255, 255, 255, 0.06);
                border: 1px solid rgba(255, 255, 255, 0.08);
            }
            .sqa-badge {
                display: inline-flex;
                align-items: center;
                gap: 8px;
                font-weight: 600;
                font-size: 13px;
            }
            .sqa-dot {
                width: 9px;
                height: 9px;
                border-radius: 50%;
                background: #888;
            }
            .sqa-dot.online {
                background: #1ed760;
                box-shadow: 0 0 8px #1ed760;
            }
            .sqa-current-box {
                padding: 12px 14px;
                border-radius: 8px;
                background: rgba(30, 215, 96, 0.1);
                border: 1px solid rgba(30, 215, 96, 0.3);
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
            }
            .sqa-input {
                width: 100%;
                padding: 9px 12px;
                border-radius: 6px;
                border: 1px solid rgba(255, 255, 255, 0.16);
                background: rgba(0, 0, 0, 0.35);
                color: var(--spice-text, #fff);
                font-size: 13px;
                outline: none;
            }
            .sqa-input:focus {
                border-color: #1ed760;
            }
            .sqa-list {
                max-height: 240px;
                overflow-y: auto;
                border-radius: 8px;
                border: 1px solid rgba(255, 255, 255, 0.1);
                background: rgba(0, 0, 0, 0.22);
                display: flex;
                flex-direction: column;
            }
            .sqa-item {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 9px 12px;
                cursor: pointer;
                border-bottom: 1px solid rgba(255, 255, 255, 0.05);
                transition: background 0.12s ease;
            }
            .sqa-item:last-child {
                border-bottom: none;
            }
            .sqa-item:hover {
                background: rgba(255, 255, 255, 0.08);
            }
            .sqa-item.selected {
                background: rgba(30, 215, 96, 0.18);
                color: #1ed760;
                font-weight: 600;
            }
            .sqa-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
            }
            .sqa-btn {
                padding: 8px 16px;
                border-radius: 500px;
                border: none;
                font-weight: 700;
                font-size: 13px;
                cursor: pointer;
                background: #1ed760;
                color: #000;
                transition: transform 0.1s ease, filter 0.1s ease;
            }
            .sqa-btn:hover {
                filter: brightness(1.07);
                transform: scale(1.02);
            }
            .sqa-btn.secondary {
                background: rgba(255, 255, 255, 0.12);
                color: var(--spice-text, #fff);
                font-weight: 600;
            }
            .sqa-hint {
                font-size: 12px;
                opacity: 0.72;
                line-height: 1.45;
            }
        `;
        document.head.appendChild(style);
    }

    async function openSettingsModal() {
        injectModalStyles();

        const container = document.createElement("div");
        container.className = "sqa-wrap";

        // 1. Статус связи с фоновым агентом глобальных хоткеев
        const statusBar = document.createElement("div");
        statusBar.className = "sqa-status-bar";
        const badge = document.createElement("div");
        badge.className = "sqa-badge";
        const dot = document.createElement("span");
        const statusText = document.createElement("span");

        function renderConnectionStatus(online) {
            dot.className = online ? "sqa-dot online" : "sqa-dot";
            statusText.textContent = online
                ? "Фоновый хоткей-агент подключён (работает поверх Dota 2 и других игр)"
                : "Фоновый хоткей-агент не запущен (запусти SpotifyQuickAddTray.exe)";
        }
        renderConnectionStatus(isBridgeActive());
        badge.appendChild(dot);
        badge.appendChild(statusText);
        statusBar.appendChild(badge);
        container.appendChild(statusBar);

        statusListeners.clear();
        statusListeners.add(renderConnectionStatus);

        // 2. Текущий выбранный плейлист + кнопка теста
        const currentBox = document.createElement("div");
        currentBox.className = "sqa-current-box";
        const currentLabel = document.createElement("div");

        function renderCurrentTarget() {
            const name = getTargetName();
            currentLabel.innerHTML = name
                ? `Куда добавляем: <strong>«${escapeHtml(name)}»</strong>`
                : `Плейлист пока не выбран — кликни на нужный в списке ниже`;
        }
        renderCurrentTarget();

        const testBtn = document.createElement("button");
        testBtn.className = "sqa-btn";
        testBtn.textContent = "+ Добавить текущий трек";
        testBtn.onclick = async () => {
            const res = await quickAddCurrentTrack("modal");
            sendResultToHelper(res);
        };

        currentBox.appendChild(currentLabel);
        currentBox.appendChild(testBtn);
        container.appendChild(currentBox);

        // 3. Поиск и список плейлистов пользователя
        const searchInput = document.createElement("input");
        searchInput.type = "text";
        searchInput.className = "sqa-input";
        searchInput.placeholder = "Поиск по твоим плейлистам...";
        container.appendChild(searchInput);

        const listEl = document.createElement("div");
        listEl.className = "sqa-list";
        listEl.innerHTML = `<div style="padding: 14px; opacity: 0.7;">Загрузка твоих плейлистов...</div>`;
        container.appendChild(listEl);

        // 4. Вставка ссылки / URI вручную (на случай чужого коллаб-плейлиста не в медиатеке)
        const manualRow = document.createElement("div");
        manualRow.className = "sqa-row";
        const manualInput = document.createElement("input");
        manualInput.type = "text";
        manualInput.className = "sqa-input";
        manualInput.placeholder = "Или вставь ссылку / URI плейлиста (https://open.spotify.com/playlist/...)";
        const manualBtn = document.createElement("button");
        manualBtn.className = "sqa-btn secondary";
        manualBtn.style.whiteSpace = "nowrap";
        manualBtn.textContent = "Применить";
        manualBtn.onclick = async () => {
            const parsedUri = normalizePlaylistInput(manualInput.value);
            if (!parsedUri) {
                Spicetify.showNotification("Неверная ссылка или URI плейлиста", true);
                return;
            }
            const resolvedName = await resolvePlaylistName(parsedUri);
            setTargetPlaylist(parsedUri, resolvedName);
            renderCurrentTarget();
            renderPlaylistItems(searchInput.value);
            manualInput.value = "";
            Spicetify.showNotification(`⚡ Целевой плейлист: «${resolvedName}»`);
        };
        manualRow.appendChild(manualInput);
        manualRow.appendChild(manualBtn);
        container.appendChild(manualRow);

        // 5. Переключатель защиты от дубликатов
        const dupRow = document.createElement("label");
        dupRow.className = "sqa-row";
        dupRow.style.cursor = "pointer";
        dupRow.style.padding = "4px 2px";
        const dupText = document.createElement("span");
        dupText.textContent = "Не добавлять дубликаты (проверять, есть ли уже этот трек в плейлисте)";
        const dupCheckbox = document.createElement("input");
        dupCheckbox.type = "checkbox";
        dupCheckbox.checked = getPreventDuplicates();
        dupCheckbox.style.width = "18px";
        dupCheckbox.style.height = "18px";
        dupCheckbox.style.accentColor = "#1ed760";
        dupCheckbox.onchange = () => {
            Spicetify.LocalStorage.set(
                STORAGE_KEYS.NO_DUPLICATES,
                dupCheckbox.checked ? "true" : "false"
            );
        };
        dupRow.appendChild(dupText);
        dupRow.appendChild(dupCheckbox);
        container.appendChild(dupRow);

        // 6. Подсказка
        const hint = document.createElement("div");
        hint.className = "sqa-hint";
        hint.innerHTML =
            "💡 <strong>Совет:</strong> менять целевой плейлист можно также в один клик — просто нажми <strong>ПКМ по любому плейлисту</strong> в Spotify и выбери <em>«⚡ Сделать плейлистом для быстрого добавления»</em>.";
        container.appendChild(hint);

        Spicetify.PopupModal.display({
            title: "⚡ Quick Add — Быстрое добавление трека из игры",
            content: container,
            isLarge: true,
        });

        let allPlaylists = [
            {
                uri: LIKED_SONGS_URI,
                name: "Любимые треки",
                displayName: "💚 Любимые треки (Liked Songs)",
            },
        ];

        try {
            const loaded = await fetchAllUserPlaylists();
            allPlaylists = allPlaylists.concat(loaded);
        } catch (err) {
            console.error("[QuickAdd] Ошибка загрузки списка плейлистов:", err);
        }

        function renderPlaylistItems(filterQuery = "") {
            const q = filterQuery.trim().toLowerCase();
            const currentUri = getTargetUri();
            const filtered = q
                ? allPlaylists.filter((p) => p.displayName.toLowerCase().includes(q))
                : allPlaylists;

            listEl.innerHTML = "";
            if (filtered.length === 0) {
                listEl.innerHTML = `<div style="padding: 14px; opacity: 0.7;">Плейлисты не найдены. Можно вставить ссылку ниже или нажать ПКМ по плейлисту в медиатеке.</div>`;
                return;
            }

            for (const pl of filtered) {
                const row = document.createElement("div");
                row.className = "sqa-item" + (pl.uri === currentUri ? " selected" : "");

                const titleSpan = document.createElement("span");
                titleSpan.textContent = pl.displayName;

                const statusSpan = document.createElement("span");
                statusSpan.style.fontSize = "12px";
                statusSpan.textContent = pl.uri === currentUri ? "✓ Выбран" : "Выбрать";

                row.appendChild(titleSpan);
                row.appendChild(statusSpan);

                row.onclick = () => {
                    setTargetPlaylist(pl.uri, pl.name);
                    renderCurrentTarget();
                    // Список перерисовываем после клика: иначе кликнутая строка пропала бы из окна раньше,
                    // чем клик дойдёт до оверлея Spicetify.PopupModal, а тот закрывает окно, если цель
                    // клика уже не внутри него.
                    setTimeout(() => renderPlaylistItems(searchInput.value), 0);
                    Spicetify.showNotification(`⚡ Целевой плейлист: «${pl.name}»`);
                };
                listEl.appendChild(row);
            }
        }

        renderPlaylistItems("");
        searchInput.oninput = () => renderPlaylistItems(searchInput.value);
    }

    function escapeHtml(str) {
        return String(str)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    // ---------------------------------------------------------
    // Локальный мост с Windows Tray Helper (WebSocket + HTTP Fallback)
    // Позволяет ловить глобальный хоткей прямо в Dota 2 без потери фокуса
    // ---------------------------------------------------------
    function buildStatePayload() {
        const track = getCurrentTrackInfo();
        return {
            type: "state",
            playlist: getTargetName() || "",
            playlistUri: getTargetUri() || "",
            currentTrack: track && !track.isUnsupported ? track.label : "",
            title: track && !track.isUnsupported ? track.title : "",
            artist: track && !track.isUnsupported ? track.artist : "",
            album: track && !track.isUnsupported ? track.album : "",
            cover: track && !track.isUnsupported ? track.cover : "",
            prefetchCovers: getUpcomingCoverUrls(4),
        };
    }

    function broadcastStateToHelper() {
        const payload = JSON.stringify(buildStatePayload());
        if (ws && wsConnected && ws.readyState === WebSocket.OPEN) {
            try {
                ws.send(payload);
            } catch (_) {}
        } else if (httpBridgeConnected) {
            const port = getBridgePort();
            fetch(`http://127.0.0.1:${port}/state`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: payload,
            }).catch(() => {});
        }
    }

    function sendResultToHelper(result) {
        if (!result) return;
        const payload = JSON.stringify({ type: "result", ...result });
        if (ws && wsConnected && ws.readyState === WebSocket.OPEN) {
            try {
                ws.send(payload);
            } catch (_) {}
        } else if (httpBridgeConnected) {
            const port = getBridgePort();
            fetch(`http://127.0.0.1:${port}/result`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: payload,
            }).catch(() => {});
        }
    }

    function waitForTrackChange(prevUri, timeoutMs = 650) {
        return new Promise((resolve) => {
            const finish = () => {
                const info = getCurrentTrackInfo();
                resolve(info && !info.isUnsupported ? info : null);
            };
            const timer = setTimeout(() => {
                Spicetify.Player.removeEventListener("songchange", onChanged);
                finish();
            }, timeoutMs);
            function onChanged() {
                const cur = getCurrentTrackInfo();
                if (cur && cur.uri && cur.uri !== prevUri) {
                    clearTimeout(timer);
                    Spicetify.Player.removeEventListener("songchange", onChanged);
                    finish();
                }
            }
            Spicetify.Player.addEventListener("songchange", onChanged);
        });
    }

    // Полные данные трека для HUD трей-агента (обложка, название, артист, альбом, позиция)
    // freshTrack: трек только что сменился — плеер может ещё отдавать позицию прошлого трека
    function hudTrackPayload(info, freshTrack = false) {
        if (!info || info.isUnsupported) return { track: "", cover: "" };
        let positionMs = -1;
        try {
            positionMs = Math.max(0, Math.round(Spicetify.Player.getProgress()));
        } catch (_) {}
        if (freshTrack && positionMs > 3000) positionMs = 0;
        return {
            track: info.label,
            title: info.title,
            artist: info.artist,
            album: info.album || "",
            cover: info.cover,
            durationMs: info.durationMs || 0,
            positionMs,
            playing: Boolean(Spicetify.Player.isPlaying?.()),
        };
    }

    // Команды из трея гасят ближайшее авто-уведомление о смене трека — HUD уже показан
    let suppressNowPlayingUntil = 0;

    async function handleIncomingCommand(msg) {
        if (!msg || typeof msg !== "object") return;
        const action = msg.action;
        if (["next_track", "prev_track", "wave_dislike"].includes(action)) suppressNowPlayingUntil = Date.now() + 2500;
        if (action === "quick_add") {
            // Сколько нажатие шло от трея (часы одни и те же): окно Spotify за игрой могло спать
            const waitMs = Number(msg.sentAt) > 0 ? Math.max(0, Date.now() - Number(msg.sentAt)) : -1;
            const result = { ...(await quickAddCurrentTrack("hotkey")), waitMs };
            if (result && (result.status === "added" || result.status === "duplicate")) {
                const p = hudTrackPayload(getCurrentTrackInfo());
                sendResultToHelper({ ...p, ...result, kind: result.status === "added" ? "add" : "dup" });
            } else {
                sendResultToHelper(result);
            }
        } else if (["next_track", "wave_dislike"].includes(action) && Number(window.__sfMyWave?.skipGuardLeft?.()) > 0) {
            // Сразу после «Не то» волна даёт новому треку поиграть
            const left = Math.ceil(window.__sfMyWave.skipGuardLeft() / 1000);
            sendResultToHelper({ status: "playback", kind: "next", header: `Дай треку поиграть · ещё ${left} с`, ...hudTrackPayload(getCurrentTrackInfo()) });
        } else if (action === "next_track") {
            const prevUri = getCurrentTrackInfo()?.uri || "";
            Spicetify.Player.next();
            const info = await waitForTrackChange(prevUri);
            sendResultToHelper({ status: "playback", kind: "next", header: "Следующий трек", ...hudTrackPayload(info, true) });
        } else if (action === "prev_track") {
            const prevUri = getCurrentTrackInfo()?.uri || "";
            Spicetify.Player.back();
            const info = await waitForTrackChange(prevUri);
            sendResultToHelper({ status: "playback", kind: "prev", header: "Предыдущий трек", ...hudTrackPayload(info, true) });
        } else if (action === "toggle_play") {
            const wasPlaying = Boolean(Spicetify.Player.isPlaying?.());
            Spicetify.Player.togglePlay();
            const p = hudTrackPayload(getCurrentTrackInfo());
            p.playing = !wasPlaying;
            sendResultToHelper({ status: "playback", kind: wasPlaying ? "pause" : "play", header: wasPlaying ? "Пауза" : "Воспроизведение", ...p });
        } else if (action === "wave_like") {
            await handleLikeCommand();
        } else if (action === "wave_dislike") {
            await handleDislikeCommand();
        } else if (action === "volume_up" || action === "volume_down" || action === "toggle_mute") {
            await handleVolumeCommand(action);
        } else if (action === "open_settings") {
            openSettingsModal();
        } else if (action === "get_state") {
            broadcastStateToHelper();
        }
    }

    // «Больше такого»: в «Моей волне» — сигнал волне, иначе — в «Любимые треки»
    async function handleLikeCommand() {
        const info = getCurrentTrackInfo();
        if (!info || info.isUnsupported) {
            sendResultToHelper({ status: "error", message: info?.reason || "Сейчас нет трека" });
            return;
        }
        const wave = window.__sfMyWave;
        if (wave && typeof wave.feedback === "function" && wave.feedback(true)) {
            sendResultToHelper({ status: "feedback", kind: "like", header: "Больше такого · Моя волна", ...hudTrackPayload(info) });
            return;
        }
        let header = "Добавлено в «Любимые треки»";
        try {
            const liked = typeof Spicetify.Player.getHeart === "function" ? Spicetify.Player.getHeart() : false;
            if (liked) header = "Уже в «Любимых треках»";
            else if (typeof Spicetify.Player.setHeart === "function") Spicetify.Player.setHeart(true);
            else Spicetify.Player.toggleHeart();
        } catch (_) {
            sendResultToHelper({ status: "error", message: "Не удалось поставить лайк" });
            return;
        }
        sendResultToHelper({ status: "feedback", kind: "like", header, ...hudTrackPayload(info) });
    }

    // «Не то»: в «Моей волне» — минус волне и следующий трек, иначе просто следующий трек
    async function handleDislikeCommand() {
        const prev = getCurrentTrackInfo();
        const prevUri = prev?.uri || "";
        const wave = window.__sfMyWave;
        const inWave = Boolean(wave && typeof wave.feedback === "function" && wave.feedback(false)); // волна сама переключит трек
        if (!inWave) Spicetify.Player.next();
        const info = await waitForTrackChange(prevUri);
        sendResultToHelper({
            status: "feedback",
            kind: "dislike",
            header: inWave ? "Не то · волна учтёт" : "Пропущено",
            ...hudTrackPayload(info, true),
        });
    }

    // Spicetify считает «звук выключен» громкость 0, а Spotify применяет изменения с задержкой (~0,1–0,3 с):
    // сразу после команды getVolume/getMute ещё отдают старое, и HUD показывал бы неправду.
    async function handleVolumeCommand(action) {
        const P = Spicetify.Player;
        let vol = 0;
        try {
            vol = Number(P.getVolume()) || 0;
        } catch (_) {}
        const isMuted = () => {
            try {
                return typeof P.getMute === "function" ? Boolean(P.getMute()) : (Number(P.getVolume()) || 0) === 0;
            } catch (_) {
                return false;
            }
        };
        let muted;
        if (action === "toggle_mute") {
            const before = isMuted();
            try {
                P.toggleMute();
            } catch (_) {}
            for (let i = 0; i < 14 && isMuted() === before; i++) await new Promise((r) => setTimeout(r, 50));
            muted = isMuted();
            if (!muted) vol = Number(P.getVolume()) || vol; // включили обратно — показываем вернувшуюся громкость
        } else {
            // во время плавного перехода Focus DJ громкость не трогаем
            if (!window.__sfVolumeCrossfading) {
                const step = 0.05;
                vol = Math.max(0, Math.min(1, Math.round((vol + (action === "volume_up" ? step : -step)) * 100) / 100));
                try {
                    P.setVolume(vol); // громкость больше нуля сама включает звук; toggleMute здесь вернул бы прежнюю, громкую
                } catch (_) {}
            }
            muted = vol === 0;
        }
        sendResultToHelper({
            status: "volume",
            kind: "volume",
            header: muted ? "Звук выключен" : "Громкость",
            volume: Math.round(vol * 100),
            muted,
            ...hudTrackPayload(getCurrentTrackInfo()),
        });
    }

    function connectWebSocketBridge() {
        if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
            return;
        }

        const port = getBridgePort();
        try {
            const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
            ws = socket;

            socket.onopen = () => {
                wsConnected = true;
                stopHttpFallbackLoop();
                notifyStatusListeners();
                broadcastStateToHelper();
                console.log("[QuickAdd] Подключено к фоновому хоткей-агенту по WebSocket.");
            };

            socket.onmessage = (event) => {
                try {
                    const data = JSON.parse(event.data);
                    handleIncomingCommand(data);
                } catch (_) {}
            };

            socket.onclose = () => {
                const wasConnected = wsConnected;
                wsConnected = false;
                ws = null;
                if (wasConnected) notifyStatusListeners();
                scheduleReconnect();
            };

            socket.onerror = () => {
                // Если WebSocket заблокирован политикой, проверим HTTP long-polling fallback
                tryStartHttpFallback();
            };
        } catch (_) {
            tryStartHttpFallback();
            scheduleReconnect();
        }
    }

    function scheduleReconnect() {
        if (reconnectTimer) return;
        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            if (!wsConnected) {
                connectWebSocketBridge();
            }
        }, 3500);
    }

    function stopHttpFallbackLoop() {
        httpBridgeConnected = false;
        if (pollAbortController) {
            try {
                pollAbortController.abort();
            } catch (_) {}
            pollAbortController = null;
        }
    }

    async function tryStartHttpFallback() {
        if (wsConnected || pollAbortController) return;
        const port = getBridgePort();
        try {
            const pingResp = await fetch(`http://127.0.0.1:${port}/ping`, { method: "GET" });
            if (!pingResp.ok) return;
        } catch (_) {
            return;
        }

        httpBridgeConnected = true;
        notifyStatusListeners();
        broadcastStateToHelper();

        pollAbortController = new AbortController();
        const signal = pollAbortController.signal;

        while (!signal.aborted && !wsConnected) {
            try {
                const resp = await fetch(
                    `http://127.0.0.1:${port}/poll?after=${lastHandledSeq}`,
                    { method: "GET", signal }
                );
                if (!resp.ok) throw new Error("HTTP " + resp.status);
                const cmd = await resp.json();
                if (cmd && typeof cmd.seq === "number" && lastHandledSeq === 0) {
                    // Первый ответ после загрузки Spotify: только запоминаем текущий номер,
                    // не выполняя старую команду (иначе повторился бы последний хоткей)
                    lastHandledSeq = cmd.seq;
                    continue;
                }
                if (cmd && typeof cmd.seq === "number" && cmd.seq < lastHandledSeq) {
                    // Агент перезапустился и начал нумерацию заново — синхронизируемся с ним,
                    // иначе все новые команды будут игнорироваться
                    lastHandledSeq = cmd.seq;
                    continue;
                }
                if (cmd && typeof cmd.seq === "number" && cmd.seq > lastHandledSeq) {
                    lastHandledSeq = cmd.seq;
                    await handleIncomingCommand(cmd);
                }
            } catch (err) {
                if (signal.aborted) break;
                httpBridgeConnected = false;
                notifyStatusListeners();
                pollAbortController = null;
                break;
            }
        }
    }

    // Авто-HUD «Сейчас играет» при смене трека (трей сам решает, показывать ли: настройка и фокус Spotify)
    const loadedAt = Date.now();
    let lastNowPlayingUri = "";
    Spicetify.Player.addEventListener("songchange", () => {
        broadcastStateToHelper();
        const info = getCurrentTrackInfo();
        if (!info || info.isUnsupported || !info.uri) return;
        if (info.uri === lastNowPlayingUri) return;
        lastNowPlayingUri = info.uri;
        if (Date.now() - loadedAt < 4000) return; // запуск Spotify — не шумим
        if (Date.now() < suppressNowPlayingUntil) return;
        // данные трека иногда приходят на долю секунды позже события
        setTimeout(async () => {
            if (await window.__sfRofls?.showsTrackCard()) return; // карточку уже показывает Track Overlay (Spotify Rofls)
            const cur = getCurrentTrackInfo();
            if (!cur || cur.uri !== info.uri) return;
            if (window.__sfAutoSkip?.willSkip?.(cur.uri)) return; // авто-скип сейчас его пропустит
            sendResultToHelper({ status: "nowplaying", kind: "music", header: "Сейчас играет", ...hudTrackPayload(cur, true) });
        }, 250);
    });

    // Для отчёта в Центре управления: связь с трей-агентом
    window.__sfQuickAdd = {
        bridge: () => ({ websocket: wsConnected, http: httpBridgeConnected, active: isBridgeActive() }),
        target: () => ({ uri: Spicetify.LocalStorage.get(STORAGE_KEYS.TARGET_URI) || "", name: Spicetify.LocalStorage.get(STORAGE_KEYS.TARGET_NAME) || "" }),
    };

    // Первое F7 после запуска Spotify не должно ждать: проверяем быстрый запрос к плейлисту заранее
    function warmTarget() {
        const uri = getTargetUri();
        if (uri && uri !== LIKED_SONGS_URI) window.SFCore?.playlist?.warm(uri);
    }
    setTimeout(warmTarget, 6000);

    connectWebSocketBridge();
    console.log("[QuickAdd] Расширение Quick Add to Playlist успешно загружено.");
})();

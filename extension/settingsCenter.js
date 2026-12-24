// NAME: SpotiFeatures Settings Center & Backup
// AUTHOR: Antigravity
// DESCRIPTION: Единый центр управления SpotiFeatures в меню профиля: быстрые переключатели режима текста, жанров, громкости и Quick Add, плюс экспорт и импорт всех настроек в один JSON-файл.

(function SettingsCenterExtension() {
    if (
        !window.Spicetify ||
        !Spicetify.PopupModal ||
        !Spicetify.LocalStorage ||
        !Spicetify.Menu ||
        !Spicetify.Platform
    ) {
        setTimeout(SettingsCenterExtension, 350);
        return;
    }

    const BACKUP_SCHEMA = "spotifeatures-backup-v2";
    const ACCEPTED_SCHEMAS = ["spotifeatures-backup-v1", BACKUP_SCHEMA];
    // Галерея обоев Theme Studio живёт в IndexedDB — её сохраняем отдельно (картинки в base64)
    const WALLPAPER_DB = "spotifeatures_theme_studio_db";
    const WALLPAPER_STORE = "wallpapers";
    const ALLOWED_KEYS = [
        "sf:themeStudioSettings_v1",
        "sf:focusDjSettings_v1",
        "sf:savedVolume_v1",
        "sf:lyricsVisualMode",
        "sqa:targetPlaylistUri",
        "sqa:targetPlaylistName",
        "sqa:preventDuplicates",
        "sqa:bridgePort",
        "ge:currentGenre_v1",
        "ge:rowEnabled_v2",
        "sf:myWaveSettings_v1",
        "sf:myWaveTaste_v1",
        "sf:myWaveBrain_v1",
        "sf:myWavePresets_v1",
        "spotifeatures:searchDropdownHistory",
        "sf:autoSkip_v1",
        "sf:buttonHub_v1",
        "sf:ytmInbox_v1", // без ключа API: он хранится отдельно и в бэкап/отчёт не попадает
        "sf:ytmInboxPool_v1",
    ];
    // Плюс настройки плагинов Spotify Rofls (roflsSupport.js)
    const settingsKeys = () => ALLOWED_KEYS.concat(window.__sfRofls?.settingsKeys || []);
    // Личный ключ Gemini и адрес, на который он отправляется, живут только на этом компьютере:
    // в бэкап и отчёт не попадают, а чужой бэкап не может их подменить
    const ZEN_KEY = "spicetify-split-zen:settings:v1";
    const ZEN_PRIVATE = ["geminiApiKey", "geminiBaseUrl"];
    function zenWithPrivateFrom(raw, source) {
        try {
            const zen = JSON.parse(raw);
            const from = JSON.parse(source || "null") || {};
            for (const f of ZEN_PRIVATE) {
                if (from[f]) zen[f] = from[f];
                else delete zen[f];
            }
            return JSON.stringify(zen);
        } catch (_) {
            return "";
        }
    }

    function injectStyles() {
        if (document.getElementById("sf-settings-center-css")) return;
        const style = document.createElement("style");
        style.id = "sf-settings-center-css";
        style.textContent = `
            .sf-sc-wrap {
                display: flex;
                flex-direction: column;
                gap: 14px;
                color: #fff;
                font-size: 13px;
                min-width: 420px;
            }
            .sf-sc-card {
                background: rgba(255, 255, 255, 0.05);
                border: 1px solid rgba(255, 255, 255, 0.09);
                border-radius: 10px;
                padding: 12px 14px;
                display: flex;
                flex-direction: column;
                gap: 10px;
            }
            .sf-sc-card-title {
                font-size: 12px;
                font-weight: 700;
                text-transform: uppercase;
                letter-spacing: 0.06em;
                color: rgba(255, 255, 255, 0.58);
            }
            .sf-sc-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                flex-wrap: wrap;
            }
            .sf-sc-label {
                display: flex;
                flex-direction: column;
                gap: 2px;
            }
            .sf-sc-label b {
                font-size: 13.5px;
                color: #fff;
            }
            .sf-sc-label span {
                font-size: 11.5px;
                color: rgba(255, 255, 255, 0.62);
            }
            .sf-sc-pills {
                display: flex;
                gap: 6px;
                flex-wrap: wrap;
            }
            .sf-sc-btn {
                padding: 6px 12px;
                border-radius: 999px;
                border: 1px solid rgba(255, 255, 255, 0.14);
                background: rgba(255, 255, 255, 0.08);
                color: #fff;
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
                transition: background 0.15s ease, border-color 0.15s ease, transform 0.1s ease;
            }
            .sf-sc-btn:hover {
                background: rgba(255, 255, 255, 0.16);
                transform: translateY(-1px);
            }
            .sf-sc-btn.active {
                background: #1ed760;
                color: #090a0d;
                border-color: #1ed760;
            }
            .sf-sc-btn.primary {
                background: #1ed760;
                color: #090a0d;
                border-color: #1ed760;
            }
            .sf-sc-btn.primary:hover {
                filter: brightness(1.08);
            }
            .sf-sc-health-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                font-size: 12px;
                color: rgba(255, 255, 255, 0.62);
            }
            .sf-sc-health-row {
                display: flex;
                align-items: flex-start;
                gap: 10px;
            }
            .sf-sc-dot {
                flex: 0 0 auto;
                width: 9px;
                height: 9px;
                margin-top: 5px;
                border-radius: 50%;
                background: rgba(255, 255, 255, 0.3);
            }
            .sf-sc-dot.ok { background: #1ed760; }
            .sf-sc-dot.warn { background: #f5c242; }
            .sf-sc-dot.fail { background: #f15e6c; }
            .sf-sc-health-row .sf-sc-label span.detail {
                color: rgba(255, 255, 255, 0.82);
            }
            .sf-sc-check {
                display: flex;
                align-items: center;
                gap: 8px;
                font-size: 12px;
                color: rgba(255, 255, 255, 0.72);
                cursor: pointer;
            }
            .sf-sc-check input {
                accent-color: #1ed760;
            }
            .sf-sc-status {
                font-size: 12px;
                color: #1ed760;
                min-height: 16px;
            }
        `;
        document.head.appendChild(style);
    }

    function el(tag, cls, text) {
        const node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text != null) node.textContent = text;
        return node;
    }

    // --- IndexedDB обоев Theme Studio ---
    function openWallpaperDb() {
        return new Promise((resolve, reject) => {
            const req = indexedDB.open(WALLPAPER_DB, 1);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(WALLPAPER_STORE)) {
                    db.createObjectStore(WALLPAPER_STORE, { keyPath: "id" });
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }

    function blobToDataUrl(blob) {
        return new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(String(fr.result || ""));
            fr.onerror = () => reject(fr.error);
            fr.readAsDataURL(blob);
        });
    }

    function dataUrlToBlob(dataUrl) {
        const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(String(dataUrl || ""));
        if (!m) return null;
        const type = m[1] || "application/octet-stream";
        if (!m[2]) return new Blob([decodeURIComponent(m[3])], { type });
        const bin = atob(m[3]);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new Blob([bytes], { type });
    }

    async function readWallpapers() {
        let db;
        try {
            db = await openWallpaperDb();
        } catch (_) {
            return [];
        }
        const items = await new Promise((resolve) => {
            const req = db.transaction(WALLPAPER_STORE, "readonly").objectStore(WALLPAPER_STORE).getAll();
            req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
            req.onerror = () => resolve([]);
        });
        db.close();
        const out = [];
        for (const it of items) {
            if (!it || typeof it.id !== "string") continue;
            const copy = {};
            for (const [k, v] of Object.entries(it)) {
                if (v instanceof Blob) copy[k] = { __sfBlob: await blobToDataUrl(v) };
                else copy[k] = v;
            }
            out.push(copy);
        }
        return out;
    }

    async function writeWallpapers(list) {
        if (!Array.isArray(list) || !list.length) return 0;
        const db = await openWallpaperDb();
        let count = 0;
        await new Promise((resolve, reject) => {
            const tx = db.transaction(WALLPAPER_STORE, "readwrite");
            const store = tx.objectStore(WALLPAPER_STORE);
            for (const it of list) {
                if (!it || typeof it.id !== "string" || !/^[\w-]{1,80}$/.test(it.id)) continue;
                const entry = {};
                for (const [k, v] of Object.entries(it)) {
                    if (v && typeof v === "object" && typeof v.__sfBlob === "string") {
                        const blob = dataUrlToBlob(v.__sfBlob);
                        if (blob) entry[k] = blob;
                    } else {
                        entry[k] = v;
                    }
                }
                store.put(entry); // тот же id перезаписывается, чужие обои не трогаем
                count++;
            }
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
        db.close();
        return count;
    }

    async function exportBackup(includeWallpapers = true) {
        const data = {};
        for (const key of settingsKeys()) {
            let val = Spicetify.LocalStorage.get(key);
            if (val && key === ZEN_KEY) val = zenWithPrivateFrom(val);
            if (val !== null && val !== undefined && val !== "") {
                data[key] = val;
            }
        }

        const payload = {
            schema: BACKUP_SCHEMA,
            exportedAt: new Date().toISOString(),
            data,
        };
        if (includeWallpapers) {
            try {
                payload.wallpapers = await readWallpapers();
            } catch (_) {
                payload.wallpapers = [];
            }
        }
        // История прослушиваний «Моей статистики» (listeningStats.js)
        if (window.__sfStats?.exportAll) {
            try {
                payload.listeningStats = await window.__sfStats.exportAll();
            } catch (_) {}
        }

        const blob = new Blob([JSON.stringify(payload, null, 2)], {
            type: "application/json",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        const dateTag = new Date().toISOString().slice(0, 10);
        a.href = url;
        a.download = `spotifeatures-backup-${dateTag}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        Spicetify.showNotification?.("Бэкап настроек SpotiFeatures сохранён");
        return {
            keys: Object.keys(data).length,
            plays: payload.listeningStats ? payload.listeningStats.length : 0,
            wallpapers: payload.wallpapers ? payload.wallpapers.length : 0,
            sizeMb: blob.size / 1048576,
        };
    }

    async function applyBackup(parsed) {
        if (
            !parsed ||
            !ACCEPTED_SCHEMAS.includes(parsed.schema) ||
            !parsed.data ||
            typeof parsed.data !== "object"
        ) {
            throw new Error("format");
        }
        let restoredCount = 0;
        for (const key of settingsKeys()) {
            if (Object.prototype.hasOwnProperty.call(parsed.data, key)) {
                let val = parsed.data[key];
                if (key === ZEN_KEY && typeof val === "string") val = zenWithPrivateFrom(val, Spicetify.LocalStorage.get(key)) || null;
                if (typeof val === "string") {
                    Spicetify.LocalStorage.set(key, val);
                    try {
                        window.localStorage.setItem(key, val);
                    } catch (_) {}
                    restoredCount++;
                }
            }
        }
        let wallpapers = 0;
        if (Array.isArray(parsed.wallpapers)) {
            try {
                wallpapers = await writeWallpapers(parsed.wallpapers);
            } catch (_) {}
        }
        let plays = 0;
        if (Array.isArray(parsed.listeningStats) && window.__sfStats?.importAll) {
            try {
                plays = await window.__sfStats.importAll(parsed.listeningStats);
            } catch (_) {}
        }
        return { keys: restoredCount, wallpapers, plays };
    }

    function importBackup(onDone) {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = ".json,application/json";
        input.addEventListener("change", () => {
            const file = input.files?.[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = async () => {
                let parsed;
                try {
                    parsed = JSON.parse(String(reader.result || ""));
                } catch (_) {
                    Spicetify.showNotification?.("Не удалось прочитать JSON-файл", true);
                    return;
                }
                try {
                    const res = await applyBackup(parsed);
                    if (onDone) onDone(res);
                } catch (_) {
                    Spicetify.showNotification?.("Неверный формат файла бэкапа", true);
                }
            };
            reader.readAsText(file);
        });
        input.click();
    }

    // --- Самопроверка совместимости (sfCore.js) ---
    const HEALTH_TEXT = { ok: "работает", warn: "предупреждение", fail: "не работает", skip: "не проверено" };

    // --- Отчёт для разбора проблем: версии, самопроверка, связь с треем, настройки, последние ошибки ---
    async function buildReport() {
        const core = window.SFCore;
        const lines = [];
        const add = (s = "") => lines.push(s);
        const cfg = Spicetify.Config || {};
        add("SpotiFeatures — отчёт");
        add(`Создан: ${new Date().toISOString()}`);
        add(`SpotiFeatures: ${core?.release || "?"} (ядро API v${core?.version || "?"})`);
        add(`Spotify: ${core?.health?.spotifyVersion?.() || Spicetify.Platform?.version || "?"}`);
        add(`Spicetify: ${cfg.version || "?"} · тема: ${cfg.current_theme || "—"}`);
        add(`Окно: ${window.innerWidth}×${window.innerHeight} @${window.devicePixelRatio || 1}x · ${navigator.userAgent}`);
        add(`Расширения в config: ${(cfg.extensions || []).join(", ") || "?"}`);
        const globals = ["SFCore", "__sfQuickAdd", "__sfMyWave", "__sfAutoSkip", "__sfStats", "__sfButtonHub", "__sfWindowControls", "__sfVolumeSaver"];
        add(`Загружены: ${globals.map((g) => `${g}${window[g] ? "✓" : "✗"}`).join(" ")}`);
        const rofls = window.__sfRofls?.status() || [];
        if (rofls.length) add(`Плагины Spotify Rofls: ${rofls.map((p) => `${p.title}${p.loaded ? "✓" : "✗"}`).join(" ")}`);
        try {
            const b = window.__sfQuickAdd?.bridge?.();
            add(`Трей-агент: ${b ? (b.active ? `подключён (${b.websocket ? "WebSocket" : "HTTP"})` : "не подключён") : "нет данных"}`);
        } catch (_) {}
        add();
        add("── Самопроверка ──");
        try {
            const items = core?.health ? await core.health.run() : [];
            for (const r of items) add(`[${r.status}] ${r.label}${r.detail ? " — " + r.detail : ""}`);
            if (!items.length) add("нет данных");
        } catch (e) {
            add("не удалось: " + (e?.message || e));
        }
        add();
        add("── Настройки ──");
        for (const key of settingsKeys()) {
            let v = Spicetify.LocalStorage.get(key);
            if (v && key === ZEN_KEY) v = zenWithPrivateFrom(v);
            if (v === null || v === undefined || v === "") continue;
            // Плейлист YouTube открыт всем, у кого есть ссылка, а отчёт отправляют другим
            if (key === "sf:ytmInbox_v1") v = String(v).replace(/("playlistId":")[^"]+/, "$1скрыт");
            if (key === "sf:ytmInboxPool_v1") v = `(список треков скрыт, ${String(v).length} симв.)`;
            add(`${key} = ${String(v).length > 600 ? String(v).slice(0, 600) + "… (" + String(v).length + " симв.)" : v}`);
        }
        add();
        add("── Подборки «Моей волны» (местное время) ──");
        let batches = [];
        try { batches = window.__sfMyWave?.batchLog?.() || []; } catch (_) {}
        if (batches.length) add("взято: С — из лайков или целевого плейлиста, н — новый артист, точка — остальные; | — следующая порция");
        else add("нет");
        for (const line of batches) add(line);
        add();
        add("── Последние ошибки и предупреждения (UTC) ──");
        const log = core?.log?.recent?.() || [];
        if (!log.length) add("нет");
        for (const e of log) add(`${e.t} ${e.level === "error" ? "E" : "W"} ${e.msg}`);
        return lines.join("\n");
    }

    async function downloadReport() {
        const text = await buildReport();
        const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `spotifeatures-report-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, "-")}.txt`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return text;
    }

    function buildHealthCard() {
        const card = el("div", "sf-sc-card");
        card.appendChild(el("div", "sf-sc-card-title", "Совместимость со Spotify"));
        const core = window.SFCore;
        if (!core) {
            card.appendChild(el("div", "sf-sc-label", "Общий модуль sfCore.js не загружен — переустанови SpotiFeatures (install.bat)."));
            return card;
        }
        const head = el("div", "sf-sc-health-head");
        const info = el("span", null, "");
        const recheck = el("button", "sf-sc-btn", "Проверить снова");
        recheck.type = "button";
        const reportBtn = el("button", "sf-sc-btn", "🧾 Собрать отчёт");
        reportBtn.type = "button";
        reportBtn.title = "Версии, самопроверка, настройки и последние ошибки — одним файлом, чтобы прислать при проблеме";
        reportBtn.addEventListener("click", async () => {
            reportBtn.disabled = true;
            reportBtn.textContent = "Собираю…";
            try {
                await downloadReport();
                Spicetify.showNotification?.("Отчёт SpotiFeatures сохранён в «Загрузки»");
            } catch (_) {
                Spicetify.showNotification?.("Не удалось собрать отчёт", true);
            } finally {
                reportBtn.disabled = false;
                reportBtn.textContent = "🧾 Собрать отчёт";
            }
        });
        const btns = el("span", null, "");
        btns.style.cssText = "display:flex;gap:8px;flex-wrap:wrap";
        btns.append(recheck, reportBtn);
        head.append(info, btns);
        const listEl = el("div", "sf-sc-card");
        listEl.style.cssText = "background:none;border:none;padding:0;gap:8px";
        card.append(head, listEl);

        const render = (items) => {
            listEl.textContent = "";
            const bad = items.filter((r) => r.status === "fail" || r.status === "warn").length;
            info.textContent = `Spotify ${core.health.spotifyVersion()} · ` + (items.length ? (bad ? `проблем: ${bad}` : "всё работает") : "проверяю…");
            for (const r of items) {
                const row = el("div", "sf-sc-health-row");
                row.appendChild(el("span", "sf-sc-dot " + r.status));
                const lab = el("div", "sf-sc-label");
                lab.appendChild(el("b", null, `${r.label} — ${HEALTH_TEXT[r.status] || r.status}`));
                if (r.detail) lab.appendChild(el("span", "detail", r.detail));
                if (r.features && r.status !== "ok") lab.appendChild(el("span", null, "Затрагивает: " + r.features));
                row.appendChild(lab);
                listEl.appendChild(row);
            }
        };
        render(core.health.list());
        const off = core.health.onChange((items) => {
            if (!card.isConnected) {
                off();
                return;
            }
            render(items);
        });
        recheck.addEventListener("click", async () => {
            recheck.disabled = true;
            recheck.textContent = "Проверяю…";
            try {
                await core.health.run();
            } finally {
                recheck.disabled = false;
                recheck.textContent = "Проверить снова";
            }
        });
        if (!core.health.list().length) core.health.run();
        return card;
    }

    function openSettingsModal() {
        injectStyles();

        const wrap = el("div", "sf-sc-wrap");
        const statusEl = el("div", "sf-sc-status", "");

        // --- Блок 1: Интерфейс и текст ---
        const cardUi = el("div", "sf-sc-card");
        cardUi.appendChild(el("div", "sf-sc-card-title", "Визуал и интерфейс"));

        // Режим текста
        const lyricsRow = el("div", "sf-sc-row");
        const lyricsLabel = el("div", "sf-sc-label");
        // При Split Zen Mode оформление текста не запускается (lyricsVisual.js) — выбирать нечего. Если плагин не
        // запустился, работает наше: стили снова на месте
        const zenInstead = !window.__sfLyricsVisual?.ownView() && Boolean(window.__sfRofls?.status().some((p) => p.file === "split-zen-mode.js"));
        lyricsLabel.append(
            el("b", null, "Режим текста (Cinema / Lyrics)"),
            el("span", null, zenInstead ? "Кнопка «Текст» открывает Split Zen Mode, пока он установлен" : "Живой фон из обложки и карточка трека")
        );
        const lyricsPills = el("div", "sf-sc-pills");
        const lyricsModes = [
            { id: "cinema", label: "✨ Кино + Обложка" },
            { id: "ambient", label: "🌌 Живой фон" },
            { id: "classic", label: "🎨 Классика" },
        ];
        const currentMode = Spicetify.LocalStorage.get("sf:lyricsVisualMode") || "cinema";
        const modeButtons = [];
        for (const m of lyricsModes) {
            const btn = el("button", "sf-sc-btn" + (m.id === currentMode ? " active" : ""), m.label);
            btn.type = "button";
            btn.addEventListener("click", () => {
                Spicetify.LocalStorage.set("sf:lyricsVisualMode", m.id);
                document.documentElement.setAttribute("data-sf-lyrics-mode", m.id);
                modeButtons.forEach((b) => b.classList.remove("active"));
                btn.classList.add("active");
                statusEl.textContent = `Режим текста: ${m.label}`;
            });
            modeButtons.push(btn);
            lyricsPills.appendChild(btn);
        }
        lyricsRow.append(lyricsLabel);
        if (!zenInstead) lyricsRow.append(lyricsPills);
        cardUi.appendChild(lyricsRow);

        // Строка нишевых жанров
        const genreRow = el("div", "sf-sc-row");
        const genreLabel = el("div", "sf-sc-label");
        genreLabel.append(
            el("b", null, "Нишевые жанры на главной"),
            el("span", null, "По умолчанию выключено — открывается кнопкой компаса в шапке")
        );
        const isGenreEnabled = Spicetify.LocalStorage.get("ge:rowEnabled_v2") === "1";
        const genreToggle = el(
            "button",
            "sf-sc-btn" + (isGenreEnabled ? " active" : ""),
            isGenreEnabled ? "Включено" : "Скрыто"
        );
        genreToggle.type = "button";
        genreToggle.addEventListener("click", () => {
            const enabledNow = Spicetify.LocalStorage.get("ge:rowEnabled_v2") === "1";
            const nextEnabled = !enabledNow;
            Spicetify.LocalStorage.set("ge:rowEnabled_v2", nextEnabled ? "1" : "0");
            genreToggle.classList.toggle("active", nextEnabled);
            genreToggle.textContent = nextEnabled ? "Включено" : "Скрыто";
            if (!nextEnabled) {
                document.getElementById("ge-genre-row")?.remove();
            }
            statusEl.textContent = nextEnabled
                ? "Строка жанров включена (появится на главной)"
                : "Строка жанров скрыта";
        });
        genreRow.append(genreLabel, genreToggle);
        cardUi.appendChild(genreRow);
        wrap.appendChild(cardUi);

        // --- Блок 2: Quick Add и Громкость ---
        const cardPlayer = el("div", "sf-sc-card");
        cardPlayer.appendChild(el("div", "sf-sc-card-title", "Плеер и Quick Add (в игре)"));

        // Целевой плейлист
        const targetName = Spicetify.LocalStorage.get("sqa:targetPlaylistName") || "не выбран";
        const dupRow = el("div", "sf-sc-row");
        const dupLabel = el("div", "sf-sc-label");
        dupLabel.append(
            el("b", null, `Quick Add (F7): «${targetName}»`),
            el("span", null, "Не добавлять трек, если он уже есть в плейлисте")
        );
        const noDup = Spicetify.LocalStorage.get("sqa:preventDuplicates") !== "false";
        const dupBtn = el(
            "button",
            "sf-sc-btn" + (noDup ? " active" : ""),
            noDup ? "Защита от дублей: ВКЛ" : "Защита от дублей: ВЫКЛ"
        );
        dupBtn.type = "button";
        dupBtn.addEventListener("click", () => {
            const cur = Spicetify.LocalStorage.get("sqa:preventDuplicates") !== "false";
            const next = !cur;
            Spicetify.LocalStorage.set("sqa:preventDuplicates", next ? "true" : "false");
            dupBtn.classList.toggle("active", next);
            dupBtn.textContent = next ? "Защита от дублей: ВКЛ" : "Защита от дублей: ВЫКЛ";
        });
        dupRow.append(dupLabel, dupBtn);
        cardPlayer.appendChild(dupRow);

        // Volume Saver
        const volRow = el("div", "sf-sc-row");
        const savedVol = window.__sfVolumeSaver?.getSaved?.();
        const volText = savedVol
            ? `${Math.round(savedVol.volume * 100)}%${savedVol.muted ? " (mute)" : ""}`
            : "ещё не сохранена";
        const volLabel = el("div", "sf-sc-label");
        const volSub = el("span", null, `Сохранённая громкость: ${volText}`);
        volLabel.append(el("b", null, "Volume Saver"), volSub);
        const saveVolBtn = el("button", "sf-sc-btn", "💾 Запомнить текущую");
        saveVolBtn.type = "button";
        saveVolBtn.addEventListener("click", () => {
            const next = window.__sfVolumeSaver?.saveNow?.();
            if (next) {
                volSub.textContent = `Сохранённая громкость: ${Math.round(next.volume * 100)}%${next.muted ? " (mute)" : ""}`;
                statusEl.textContent = "Громкость сохранена";
            }
        });
        volRow.append(volLabel, saveVolBtn);
        cardPlayer.appendChild(volRow);

        // Авто-скип мусора
        const asRow = el("div", "sf-sc-row");
        const asLabel = el("div", "sf-sc-label");
        const asOn = window.__sfAutoSkip ? window.__sfAutoSkip.settings.enabled : false;
        asLabel.append(
            el("b", null, "Авто-скип"),
            el("span", null, window.__sfAutoSkip
                ? (asOn ? "Пропускает sped up, караоке, скиты и чёрный список" : "Выключен")
                : "Расширение autoSkip.js не загружено")
        );
        const asBtn = el("button", "sf-sc-btn" + (asOn ? " active" : ""), "⏭ Настроить");
        asBtn.type = "button";
        asBtn.disabled = !window.__sfAutoSkip;
        asBtn.addEventListener("click", () => {
            Spicetify.PopupModal.hide();
            setTimeout(() => window.__sfAutoSkip?.open(), 120);
        });
        asRow.append(asLabel, asBtn);
        cardPlayer.appendChild(asRow);
        wrap.appendChild(cardPlayer);

        // --- Блок 3: Быстрые действия + Бэкап JSON ---
        const cardTools = el("div", "sf-sc-card");
        cardTools.appendChild(el("div", "sf-sc-card-title", "Инструменты и резервная копия"));

        const quickBtns = el("div", "sf-sc-pills");
        const waveBtn = el("button", "sf-sc-btn", "🌊 Моя волна");
        waveBtn.type = "button";
        waveBtn.addEventListener("click", () => {
            Spicetify.PopupModal.hide();
            window.__sfMyWave?.open?.();
        });

        const mapBtn = el("button", "sf-sc-btn", "🗺 Карта жанров");
        mapBtn.type = "button";
        mapBtn.addEventListener("click", () => {
            Spicetify.PopupModal.hide();
            window.__genreExplorer?.openMap?.();
        });

        const statsBtn = el("button", "sf-sc-btn", "📊 Моя статистика");
        statsBtn.type = "button";
        statsBtn.addEventListener("click", () => {
            Spicetify.PopupModal.hide();
            window.__sfStats?.open?.();
        });

        const recentsBtn = el("button", "sf-sc-btn", "📜 История (/recents)");
        recentsBtn.type = "button";
        recentsBtn.addEventListener("click", () => {
            Spicetify.PopupModal.hide();
            Spicetify.Platform.History.push("/recents");
        });

        const exportBtn = el("button", "sf-sc-btn primary", "⬇ Экспорт JSON");
        exportBtn.type = "button";
        const wpCheck = el("label", "sf-sc-check");
        const wpInput = document.createElement("input");
        wpInput.type = "checkbox";
        wpInput.checked = true;
        wpCheck.append(wpInput, document.createTextNode("Включить в бэкап галерею обоев (файл будет больше)"));
        exportBtn.addEventListener("click", async () => {
            exportBtn.disabled = true;
            statusEl.textContent = "Собираю бэкап…";
            try {
                const r = await exportBackup(wpInput.checked);
                statusEl.textContent =
                    `Файл бэкапа скачан: настроек ${r.keys}` +
                    (r.plays ? `, прослушиваний ${r.plays}` : "") +
                    (wpInput.checked ? `, обоев ${r.wallpapers}` : "") +
                    ` · ${r.sizeMb < 0.1 ? "<0.1" : r.sizeMb.toFixed(1)} МБ`;
            } catch (_) {
                statusEl.textContent = "Не удалось собрать бэкап";
            } finally {
                exportBtn.disabled = false;
            }
        });

        const importBtn = el("button", "sf-sc-btn", "⬆ Импорт JSON");
        importBtn.type = "button";
        importBtn.addEventListener("click", () => {
            importBackup(({ keys, wallpapers, plays }) => {
                const what = `настроек ${keys}` + (wallpapers ? `, обоев ${wallpapers}` : "") + (plays ? `, прослушиваний ${plays}` : "");
                statusEl.textContent = `Восстановлено: ${what}. Перезагрузка…`;
                Spicetify.showNotification?.(`Импортировано: ${what}`);
                setTimeout(() => location.reload(), 900);
            });
        });

        quickBtns.append(waveBtn, mapBtn, statsBtn, recentsBtn, exportBtn, importBtn);
        cardTools.appendChild(quickBtns);
        cardTools.appendChild(wpCheck);
        wrap.appendChild(cardTools);
        wrap.appendChild(buildHealthCard());
        wrap.appendChild(statusEl);

        Spicetify.PopupModal.display({
            title: "⚙️ Центр управления SpotiFeatures",
            content: wrap,
            isLarge: true,
        });
    }

    try {
        new Spicetify.Menu.Item("⚙️ Центр управления SpotiFeatures", false, openSettingsModal).register();
    } catch (_) {}
    (window.__sfHub = window.__sfHub || []).push({ id: "settings", title: "Центр управления", desc: "Настройки, совместимость, бэкап", group: "settings", order: 9, icon: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zm6.2 3.6-.9-.5a5.3 5.3 0 0 0 0-1.2l.9-.5a.6.6 0 0 0 .2-.8l-1.1-1.9a.6.6 0 0 0-.8-.2l-.9.5a5 5 0 0 0-1-.6V2.9a.6.6 0 0 0-.6-.6H7.8a.6.6 0 0 0-.6.6v1a5 5 0 0 0-1 .6l-.9-.5a.6.6 0 0 0-.8.2L3.4 6.1a.6.6 0 0 0 .2.8l.9.5a5.3 5.3 0 0 0 0 1.2l-.9.5a.6.6 0 0 0-.2.8l1.1 1.9c.2.3.5.4.8.2l.9-.5c.3.2.6.4 1 .6v1c0 .3.3.6.6.6h2.2c.3 0 .6-.3.6-.6v-1c.4-.2.7-.4 1-.6l.9.5c.3.2.6.1.8-.2l1.1-1.9a.6.6 0 0 0-.2-.8z"/></svg>', open: openSettingsModal });

    window.__sfSettingsCenter = { open: openSettingsModal, exportBackup, applyBackup, buildReport, downloadReport };
})();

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

    const BACKUP_SCHEMA = "spotifeatures-backup-v1";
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
    ];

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

    function exportBackup() {
        const data = {};
        for (const key of ALLOWED_KEYS) {
            const val = Spicetify.LocalStorage.get(key);
            if (val !== null && val !== undefined) {
                data[key] = val;
            }
        }

        const payload = {
            schema: BACKUP_SCHEMA,
            exportedAt: new Date().toISOString(),
            data,
        };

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
    }

    function importBackup(onDone) {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = ".json,application/json";
        input.addEventListener("change", () => {
            const file = input.files?.[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
                try {
                    const parsed = JSON.parse(String(reader.result || ""));
                    if (
                        !parsed ||
                        parsed.schema !== BACKUP_SCHEMA ||
                        !parsed.data ||
                        typeof parsed.data !== "object"
                    ) {
                        Spicetify.showNotification?.("Неверный формат файла бэкапа", true);
                        return;
                    }

                    let restoredCount = 0;
                    for (const key of ALLOWED_KEYS) {
                        if (Object.prototype.hasOwnProperty.call(parsed.data, key)) {
                            const val = parsed.data[key];
                            if (typeof val === "string") {
                                Spicetify.LocalStorage.set(key, val);
                                try {
                                    window.localStorage.setItem(key, val);
                                } catch (_) {}
                                restoredCount++;
                            }
                        }
                    }

                    if (onDone) onDone(restoredCount);
                } catch (_) {
                    Spicetify.showNotification?.("Не удалось прочитать JSON-файл", true);
                }
            };
            reader.readAsText(file);
        });
        input.click();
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
        lyricsLabel.append(
            el("b", null, "Режим текста (Cinema / Lyrics)"),
            el("span", null, "Живой фон из обложки и карточка трека")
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
        lyricsRow.append(lyricsLabel, lyricsPills);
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

        const recentsBtn = el("button", "sf-sc-btn", "📜 История (/recents)");
        recentsBtn.type = "button";
        recentsBtn.addEventListener("click", () => {
            Spicetify.PopupModal.hide();
            Spicetify.Platform.History.push("/recents");
        });

        const exportBtn = el("button", "sf-sc-btn primary", "⬇ Экспорт JSON");
        exportBtn.type = "button";
        exportBtn.addEventListener("click", () => {
            exportBackup();
            statusEl.textContent = "Файл бэкапа скачан";
        });

        const importBtn = el("button", "sf-sc-btn", "⬆ Импорт JSON");
        importBtn.type = "button";
        importBtn.addEventListener("click", () => {
            importBackup((count) => {
                statusEl.textContent = `Восстановлено параметров: ${count}. Перезагрузка…`;
                Spicetify.showNotification?.(`Импортировано настроек: ${count}`);
                setTimeout(() => location.reload(), 900);
            });
        });

        quickBtns.append(waveBtn, mapBtn, recentsBtn, exportBtn, importBtn);
        cardTools.appendChild(quickBtns);
        wrap.appendChild(cardTools);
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

    window.__sfSettingsCenter = { open: openSettingsModal, exportBackup };
})();

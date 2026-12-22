// NAME: Volume Saver (Persistent Volume Across Reloads & Updates)
// AUTHOR: Antigravity
// DESCRIPTION: Запоминает положение ползунка громкости (и mute) в localStorage + IndexedDB и автоматически восстанавливает его после перезапуска, обновления Spotify или spicetify apply.

(function VolumeSaverExtension() {
    if (
        !window.Spicetify ||
        !Spicetify.Player ||
        typeof Spicetify.Player.getVolume !== "function" ||
        typeof Spicetify.Player.setVolume !== "function" ||
        !Spicetify.LocalStorage
    ) {
        setTimeout(VolumeSaverExtension, 250);
        return;
    }

    const STORAGE_KEY = "sf:savedVolume_v1";
    const IDB_NAME = "sf_volume_saver_db";
    const IDB_STORE = "state";
    const IDB_KEY = "volume";
    const EPSILON = 0.005;

    let restoring = false;
    let userTouched = false;
    let readyToRecord = false;
    let lastSaved = null; // { volume: number, muted: boolean, ts: number }
    let saveDebounceTimer = null;
    let restoreTimers = [];

    function clampVolume(v) {
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) return null;
        return Math.min(1, Math.max(0, Math.round(n * 1000) / 1000));
    }

    function readFromLocalStorage() {
        try {
            const raw =
                Spicetify.LocalStorage.get(STORAGE_KEY) ||
                window.localStorage.getItem(STORAGE_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            const vol = clampVolume(parsed?.volume);
            if (vol === null) return null;
            return {
                volume: vol,
                muted: Boolean(parsed?.muted),
                ts: Number(parsed?.ts) || 0,
            };
        } catch (_) {
            return null;
        }
    }

    function writeToLocalStorage(state) {
        try {
            const payload = JSON.stringify(state);
            Spicetify.LocalStorage.set(STORAGE_KEY, payload);
            window.localStorage.setItem(STORAGE_KEY, payload);
        } catch (_) {}
    }

    function openIdb() {
        return new Promise((resolve) => {
            if (!window.indexedDB) return resolve(null);
            try {
                const req = window.indexedDB.open(IDB_NAME, 1);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(IDB_STORE)) {
                        db.createObjectStore(IDB_STORE);
                    }
                };
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => resolve(null);
            } catch (_) {
                resolve(null);
            }
        });
    }

    async function readFromIdb() {
        const db = await openIdb();
        if (!db) return null;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(IDB_STORE, "readonly");
                const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
                req.onsuccess = () => {
                    const parsed = req.result;
                    const vol = clampVolume(parsed?.volume);
                    if (vol === null) return resolve(null);
                    resolve({
                        volume: vol,
                        muted: Boolean(parsed?.muted),
                        ts: Number(parsed?.ts) || 0,
                    });
                };
                req.onerror = () => resolve(null);
            } catch (_) {
                resolve(null);
            }
        });
    }

    async function writeToIdb(state) {
        const db = await openIdb();
        if (!db) return;
        try {
            const tx = db.transaction(IDB_STORE, "readwrite");
            tx.objectStore(IDB_STORE).put(state, IDB_KEY);
        } catch (_) {}
    }

    function getCurrentPlayerState() {
        let vol = null;
        try {
            vol = clampVolume(Spicetify.Player.getVolume());
        } catch (_) {}

        let muted = false;
        try {
            if (typeof Spicetify.Player.getMute === "function") {
                muted = Boolean(Spicetify.Player.getMute());
            }
        } catch (_) {}

        return { volume: vol, muted };
    }

    // Spotify запустился уже без звука: прежней громкости он не помнит и при включении дал бы свои 35%.
    // Подсказываем ему нашу — только запись в памяти Spotify, сам звук не включается.
    function rememberVolumeBehindMute(volume) {
        const helper = Spicetify.Platform?.PlaybackAPI?.getMuteHelper?.();
        if (!(volume > 0) || typeof helper?.onVolumeChange !== "function") return;
        helper.onVolumeChange(volume);
        helper.onVolumeChange(0);
    }

    function applyVolumeState(target) {
        if (!target || typeof target.volume !== "number") return;
        try {
            const cur = getCurrentPlayerState();
            if (target.muted) {
                if (!cur.muted && typeof Spicetify.Player.setMute === "function") {
                    // Сначала громкость, потом mute: Spotify вернёт её, когда звук включат обратно
                    if (cur.volume === null || Math.abs(cur.volume - target.volume) > EPSILON) {
                        Spicetify.Player.setVolume(target.volume);
                    }
                    Spicetify.Player.setMute(true);
                } else if (cur.muted) {
                    rememberVolumeBehindMute(target.volume);
                }
                return;
            }
            // Громкость больше нуля сама включает звук; setMute(false) вернул бы прежнюю громкость Spotify поверх нашей
            if (cur.muted && target.volume === 0 && typeof Spicetify.Player.setMute === "function") {
                Spicetify.Player.setMute(false);
            }
            if (cur.volume === null || Math.abs(cur.volume - target.volume) > EPSILON) {
                Spicetify.Player.setVolume(target.volume);
                if (Spicetify.Platform?.PlaybackAPI?.setVolume) {
                    try {
                        Spicetify.Platform.PlaybackAPI.setVolume(target.volume);
                    } catch (_) {}
                }
            }
        } catch (err) {
            console.warn("[VolumeSaver] Failed to apply volume:", err);
        }
    }

    function persistCurrentState(immediate = false) {
        if (!readyToRecord || restoring || window.__sfVolumeCrossfading) return;

        const doSave = () => {
            if (restoring || window.__sfVolumeCrossfading) return;
            const cur = getCurrentPlayerState();
            if (cur.volume === null) return;

            // Если включён mute и Spotify отдал 0, сохраняем предыдущую ненулевую громкость
            const effectiveVolume =
                cur.muted && cur.volume === 0 && lastSaved && lastSaved.volume > 0
                    ? lastSaved.volume
                    : cur.volume;

            if (
                lastSaved &&
                Math.abs(lastSaved.volume - effectiveVolume) <= EPSILON &&
                lastSaved.muted === cur.muted
            ) {
                return;
            }

            const next = {
                volume: effectiveVolume,
                muted: cur.muted,
                ts: Date.now(),
            };
            lastSaved = next;
            writeToLocalStorage(next);
            writeToIdb(next);
        };

        if (immediate) {
            if (saveDebounceTimer) {
                clearTimeout(saveDebounceTimer);
                saveDebounceTimer = null;
            }
            doSave();
            return;
        }

        if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
        saveDebounceTimer = setTimeout(() => {
            saveDebounceTimer = null;
            doSave();
        }, 250);
    }

    function cancelPendingRestores() {
        for (const t of restoreTimers) clearTimeout(t);
        restoreTimers = [];
        restoring = false;
        readyToRecord = true;
    }

    function isVolumeControlTarget(target) {
        if (!target || typeof target.closest !== "function") return false;
        return Boolean(
            target.closest(
                '[data-testid="volume-bar"], .volume-bar, [data-testid="volume-bar-toggle-mute-button"], [aria-label*="Volume"], [aria-label*="Громкость"]'
            )
        );
    }

    function onUserVolumeInteraction() {
        userTouched = true;
        if (restoring) cancelPendingRestores();
        setTimeout(() => persistCurrentState(false), 120);
    }

    function attachListeners() {
        document.addEventListener(
            "pointerdown",
            (e) => {
                if (isVolumeControlTarget(e.target)) onUserVolumeInteraction();
            },
            true
        );
        document.addEventListener(
            "pointerup",
            (e) => {
                if (isVolumeControlTarget(e.target)) {
                    setTimeout(() => persistCurrentState(true), 120);
                }
            },
            true
        );
        document.addEventListener(
            "wheel",
            (e) => {
                if (isVolumeControlTarget(e.target)) onUserVolumeInteraction();
            },
            { capture: true, passive: true }
        );
        document.addEventListener(
            "keydown",
            (e) => {
                if (e.ctrlKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
                    onUserVolumeInteraction();
                }
            },
            true
        );

        // Нативный эвент PlaybackAPI (если доступен в текущей версии XPUI)
        try {
            const events = Spicetify.Platform?.PlaybackAPI?._events;
            if (events && typeof events.addListener === "function") {
                events.addListener("volume", () => {
                    if (readyToRecord && !restoring) {
                        persistCurrentState(false);
                    }
                });
            }
        } catch (_) {}

        // Редкий фолбэк раз в 2 секунды — ловит хоткеи ОС, Connect и скролл
        setInterval(() => {
            if (readyToRecord && !restoring) {
                persistCurrentState(false);
            }
        }, 2000);

        // Синхронное сохранение прямо перед перезагрузкой / обновлением
        const saveBeforeExit = () => persistCurrentState(true);
        window.addEventListener("beforeunload", saveBeforeExit);
        window.addEventListener("pagehide", saveBeforeExit);
    }

    function runStartupRestore(saved) {
        if (!saved) {
            readyToRecord = true;
            persistCurrentState(true);
            return;
        }

        lastSaved = saved;
        restoring = true;

        // Spotify/Connect может сбросить громкость в первые ~3 сек после старта —
        // мягко удерживаем сохранённое значение, пока пользователь сам не тронет ползунок
        const checkpoints = [0, 350, 1000, 2000, 3200];
        for (const delay of checkpoints) {
            const id = setTimeout(() => {
                if (userTouched) return;
                applyVolumeState(saved);
            }, delay);
            restoreTimers.push(id);
        }

        const finishId = setTimeout(() => {
            restoring = false;
            readyToRecord = true;
            restoreTimers = [];
            console.info(
                `[VolumeSaver] Restored volume: ${Math.round(saved.volume * 100)}%${saved.muted ? " (muted)" : ""}`
            );
        }, 3500);
        restoreTimers.push(finishId);
    }

    async function init() {
        attachListeners();

        let saved = readFromLocalStorage();
        if (!saved) {
            saved = await readFromIdb();
            if (saved) writeToLocalStorage(saved);
        }
        runStartupRestore(saved);
    }

    init();

    window.__sfVolumeSaver = {
        getSaved: () => lastSaved || readFromLocalStorage(),
        saveNow: () => {
            readyToRecord = true;
            persistCurrentState(true);
            return lastSaved;
        },
        restoreNow: () => {
            const s = lastSaved || readFromLocalStorage();
            if (s) applyVolumeState(s);
            return s;
        },
    };
})();

// NAME: UI Tweaks (Hide Onboarding Tips & Enable Listening Activity)
// AUTHOR: Antigravity
// DESCRIPTION: Убирает назойливые подсказки онбординга («2 из 5» / «С чего начать») из верхней панели и главной страницы, а также включает «Историю прослушивания» (кнопка справа сверху + страница /recents).

(function UiTweaksExtension() {
    if (
        !window.Spicetify ||
        !Spicetify.LocalStorage ||
        !Spicetify.Platform
    ) {
        setTimeout(UiTweaksExtension, 300);
        return;
    }

    const FLAGS_INIT_KEY = "sf:uiTweaksFlags_v1";
    const ACTIVITY_INIT_KEY = "sf:listeningActivityEnabled_v1";

    // 1. Помечаем чеклист онбординга («2 из 5» / «С чего начать») как давно завершённый
    function dismissOnboardingChecklist() {
        try {
            const pastTs = String(Date.now() - 24 * 60 * 60 * 1000);
            Spicetify.LocalStorage.set("onboarding-checklist-completed-at", pastTs);
            window.localStorage.setItem("onboarding-checklist-completed-at", pastTs);
        } catch (_) {}
    }

    // 2. Лёгкий CSS-фолбэк на случай если кнопка или блок онбординга успеют отрендериться
    function injectCleanupCss() {
        if (document.getElementById("sf-ui-tweaks-css")) return;
        const style = document.createElement("style");
        style.id = "sf-ui-tweaks-css";
        style.textContent = `
            [data-testid="onboarding-checklist-button"],
            [data-testid*="onboarding-checklist"],
            [data-testid="home-onboarding-shelf"] {
                display: none !important;
            }
        `;
        document.head.appendChild(style);
    }

    // 3. Включаем настройку «История прослушивания» (Listening Activity) один раз
    async function ensureListeningActivityEnabled() {
        if (localStorage.getItem(ACTIVITY_INIT_KEY) === "1") return;
        try {
            const settings = Spicetify.Platform?.SettingsAPI;
            if (settings?.social?.shareListeningActivityInChats?.set) {
                await settings.social.shareListeningActivityInChats.set(true);
            }
            if (settings?.social?.publishActivity?.set) {
                await settings.social.publishActivity.set(true);
            }
            localStorage.setItem(ACTIVITY_INIT_KEY, "1");
        } catch (_) {}
    }

    // 4. Применяем нативные флаги Spotify (выключаем онбординг, включаем историю прослушивания и /recents)
    function ensureSpotifyFlags() {
        if (localStorage.getItem(FLAGS_INIT_KEY) === "1") return false;

        let expOverrides = {};
        try {
            const parsed = JSON.parse(localStorage.getItem("spicetify-exp-features") || "{}");
            if (parsed && typeof parsed === "object") expOverrides = parsed;
        } catch (_) {}

        const desired = {
            enableDesktopOnboardingChecklist: {
                description: "Disable Desktop onboarding checklist (2 of 5)",
                value: "control",
                values: {
                    CONTROL: "control",
                    NAV_ONLY: "nav-only",
                    NAV_AND_HOME: "nav-and-home",
                    NAV_HOME_AND_SPOTLIGHT: "nav-home-and-spotlight",
                },
            },
            enableSpotifyOnboardingChecklist: {
                description: "Disable Spotify onboarding checklist",
                value: "control",
                values: {
                    CONTROL: "control",
                    NAV_ONLY: "nav-only",
                    NAV_AND_HOME: "nav-and-home",
                    NAV_HOME_AND_SPOTLIGHT: "nav-home-and-spotlight",
                },
            },
            enableNewRecentsPage: {
                description: "Enables the new Recents page (/recents)",
                value: true,
            },
            enableNewListeningActivity: {
                description: "Enable the new Listening Activity experience in the right sidebar",
                value: "context",
                values: {
                    CONTROL: "control",
                    CONTEXT: "context",
                    NO_CONTEXT: "no_context",
                },
            },
        };

        for (const [key, cfg] of Object.entries(desired)) {
            expOverrides[key] = { ...(expOverrides[key] || {}), ...cfg };
        }

        try {
            localStorage.setItem("spicetify-exp-features", JSON.stringify(expOverrides));
            localStorage.setItem(FLAGS_INIT_KEY, "1");
        } catch (_) {
            return false;
        }

        (async () => {
            try {
                const debugApi = Spicetify.Platform?.RemoteConfigDebugAPI;
                if (debugApi?.setOverride) {
                    await debugApi.setOverride(
                        { source: "web", type: "enum", name: "enableDesktopOnboardingChecklist" },
                        "control"
                    );
                    await debugApi.setOverride(
                        { source: "web", type: "enum", name: "enableSpotifyOnboardingChecklist" },
                        "control"
                    );
                    await debugApi.setOverride(
                        { source: "web", type: "boolean", name: "enableNewRecentsPage" },
                        true
                    );
                    await debugApi.setOverride(
                        { source: "web", type: "enum", name: "enableNewListeningActivity" },
                        "context"
                    );
                }
            } catch (_) {}
            await ensureListeningActivityEnabled();
            setTimeout(() => location.reload(), 200);
        })();

        return true;
    }

    dismissOnboardingChecklist();
    injectCleanupCss();

    if (ensureSpotifyFlags()) {
        return;
    }

    ensureListeningActivityEnabled();
})();

// NAME: Auto Skip (SpotiFeatures)
// AUTHOR: SpotiFeatures
// DESCRIPTION: Авто-скип мусора по правилам: sped up / slowed / nightcore, караоке и «в стиле», live-версии, короткие скиты и интро, чёрный список артистов и слов. Не трогает альбомы (по желанию), не зацикливается, «назад» на пропущенный трек оставляет его играть. Те же правила убирают такие треки из «Моей волны».

(function AutoSkipExtension() {
    if (!window.Spicetify || !Spicetify.Player || !Spicetify.Player.addEventListener || !Spicetify.LocalStorage || !Spicetify.PopupModal) {
        setTimeout(AutoSkipExtension, 300);
        return;
    }

    const STORAGE_KEY = "sf:autoSkip_v1";
    const STYLE_ID = "sf-autoskip-css";
    const B = "(^|[^a-zа-яё0-9])";
    const E = "([^a-zа-яё0-9]|$)";
    const RULES = [
        { id: "speed", label: "Sped up / slowed / nightcore", hint: "sped up, slowed, nightcore, daycore, reverb", re: new RegExp(`${B}(sped\\s*up|speed\\s*up|slowed|nightcore|daycore|reverb(ed)?|super\\s*slowed|ultra\\s*slowed)${E}`, "i") },
        { id: "karaoke", label: "Караоке и каверы «в стиле»", hint: "karaoke, originally performed by, in the style of, tribute", re: new RegExp(`${B}(karaoke|караоке|originally\\s+performed|in\\s+the\\s+style\\s+of|made\\s+famous\\s+by|tribute\\s+to|backing\\s+track|минусовка)${E}`, "i") },
        { id: "live", label: "Live-версии", hint: "«- Live», «(Live)», live at…, unplugged, концертная запись", re: /([(\[\-–—]\s*live\b)|(\blive\s+(at|from|in|on|@)\s)|(\bunplugged\b)|(концертн(ая|ый)\s+(запись|версия|альбом))/i },
        { id: "remix", label: "Ремиксы", hint: "remix, rmx, bootleg, mashup", re: new RegExp(`${B}(remix|rmx|bootleg|mash\\s*-?up|ремикс)${E}`, "i") },
        { id: "short", label: "Скиты и интро короче 45 с", hint: "треки короче 45 секунд" },
    ];
    const DEFAULTS = {
        enabled: true,
        rules: { speed: true, karaoke: true, live: false, remix: false, short: true },
        scope: "noAlbums", // all | noAlbums | recsOnly
        artists: [],
        words: [],
        notify: true,
    };
    const SCOPES = [
        { id: "all", label: "Везде" },
        { id: "noAlbums", label: "Везде, кроме альбомов" },
        { id: "recsOnly", label: "Только волна, радио и автоплей" },
    ];

    let settings = loadSettings();
    const recentSkips = []; // время скипов — защита от зацикливания
    let pausedUntil = 0;
    const lastSkipped = new Map(); // uri → когда пропустили (для «назад»)
    const allowedUris = new Set(); // пользователь сам вернулся к треку — пусть играет
    let pendingSkipUri = "";

    function loadSettings() {
        let raw = null;
        try { raw = JSON.parse(Spicetify.LocalStorage.get(STORAGE_KEY) || "null"); } catch (_) {}
        const s = Object.assign({}, DEFAULTS, raw && typeof raw === "object" ? raw : {});
        s.rules = Object.assign({}, DEFAULTS.rules, raw && raw.rules ? raw.rules : {});
        s.artists = Array.isArray(s.artists) ? s.artists.map(String).filter(Boolean).slice(0, 200) : [];
        s.words = Array.isArray(s.words) ? s.words.map(String).filter(Boolean).slice(0, 200) : [];
        if (!SCOPES.some((x) => x.id === s.scope)) s.scope = DEFAULTS.scope;
        return s;
    }
    function saveSettings() {
        try { Spicetify.LocalStorage.set(STORAGE_KEY, JSON.stringify(settings)); } catch (_) {}
    }

    // Трек из любого источника: Player.data.item, «Моя волна», метаданные
    function normalize(tr) {
        if (!tr) return null;
        const artists = (Array.isArray(tr.artists) ? tr.artists : [])
            .map((a) => (typeof a === "string" ? a : a && a.name) || "")
            .filter(Boolean);
        let durationMs = 0;
        if (typeof tr.durationMs === "number") durationMs = tr.durationMs;
        else if (typeof tr.duration === "number") durationMs = tr.duration;
        else if (tr.duration && typeof tr.duration.milliseconds === "number") durationMs = tr.duration.milliseconds;
        else if (tr.metadata && tr.metadata.duration) durationMs = Number(tr.metadata.duration) || 0;
        const album = (tr.album && (tr.album.name || tr.album.title)) || (tr.metadata && tr.metadata.album_title) || "";
        const isLocal = String(tr.uri || "").startsWith("spotify:local:");
        return { uri: String(tr.uri || ""), name: String(tr.name || (tr.metadata && tr.metadata.title) || ""), artists, album: String(album), durationMs, isLocal };
    }

    // Причина скипа или "" — только по правилам трека (без учёта источника)
    function reasonFor(track) {
        const t = normalize(track);
        if (!t || !t.uri || t.isLocal) return "";
        const text = `${t.name} ${t.album}`;
        for (const r of RULES) {
            if (!settings.rules[r.id] || !r.re) continue;
            if (r.re.test(text)) return r.label;
        }
        if (settings.rules.short && t.durationMs > 0 && t.durationMs < 45000) return "короче 45 с";
        const low = t.artists.map((a) => a.toLowerCase());
        for (const a of settings.artists) {
            if (low.includes(a.toLowerCase())) return `артист «${a}» в чёрном списке`;
        }
        const name = t.name.toLowerCase();
        for (const w of settings.words) {
            if (w && name.includes(w.toLowerCase())) return `слово «${w}» в чёрном списке`;
        }
        return "";
    }

    function contextKind() {
        const data = Spicetify.Player.data || {};
        const ctx = String((data.context && data.context.uri) || data.context_uri || "");
        const provider = String((data.item && data.item.provider) || "");
        if (provider === "autoplay") return "recs";
        if (/^spotify:album:/.test(ctx)) return "album";
        if (/^spotify:(playlist|collection|user|local-files|show)/.test(ctx)) return "mine";
        return "recs"; // волна, радио, станции, артист, поиск
    }

    function scopeAllows(kind) {
        if (settings.scope === "all") return true;
        if (settings.scope === "noAlbums") return kind !== "album";
        return kind === "recs";
    }

    // Пропустит ли авто-скип текущий трек (для HUD: не показывать то, что сейчас пролетит)
    function willSkip(uri) {
        return Boolean(uri) && uri === pendingSkipUri;
    }

    function onSongChange() {
        pendingSkipUri = "";
        if (!settings.enabled) return;
        const item = Spicetify.Player.data && Spicetify.Player.data.item;
        if (!item || !item.uri) return;
        const now = Date.now();
        // «Назад» на только что пропущенный трек — значит, хочешь его послушать
        const skippedAt = lastSkipped.get(item.uri);
        if (skippedAt && now - skippedAt < 30000) allowedUris.add(item.uri);
        if (allowedUris.has(item.uri)) return;
        if (now < pausedUntil) return;
        if (!scopeAllows(contextKind())) return;
        const reason = reasonFor(item);
        if (!reason) return;

        while (recentSkips.length && now - recentSkips[0] > 15000) recentSkips.shift();
        if (recentSkips.length >= 6) {
            pausedUntil = now + 60000;
            Spicetify.showNotification?.("Авто-скип: слишком много пропусков подряд — пауза на минуту", true);
            return;
        }
        recentSkips.push(now);
        lastSkipped.set(item.uri, now);
        if (lastSkipped.size > 200) lastSkipped.delete(lastSkipped.keys().next().value);
        pendingSkipUri = item.uri;
        const label = `${item.name || "трек"}`;
        setTimeout(() => {
            const cur = Spicetify.Player.data && Spicetify.Player.data.item;
            if (!cur || cur.uri !== item.uri) return;
            skipNow();
            if (settings.notify) Spicetify.showNotification?.(`⏭ Пропущено: ${label} — ${reason}`);
        }, 150);
    }

    // Пропуск по правилу важнее защиты «Моей волны» от случайного пропуска после «Не то»
    function skipNow() {
        try { window.__sfMyWave?.releaseSkipGuard?.(); } catch (_) {}
        try { Spicetify.Player.next(); } catch (_) {}
    }

    Spicetify.Player.addEventListener("songchange", onSongChange);

    // ---------- Настройки ----------
    function injectStyles() {
        if (document.getElementById(STYLE_ID)) return;
        const st = document.createElement("style");
        st.id = STYLE_ID;
        st.textContent = `
            .sf-as-wrap { display: flex; flex-direction: column; gap: 12px; color: #fff; font-size: 13px; min-width: 420px; }
            .sf-as-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 10px; border-radius: 10px; background: rgba(255,255,255,0.05); }
            .sf-as-row b { display: block; font-size: 13px; }
            .sf-as-row span { display: block; font-size: 11px; color: rgba(255,255,255,0.55); margin-top: 2px; }
            .sf-as-sw { appearance: none; width: 38px; height: 22px; border-radius: 11px; background: rgba(255,255,255,0.18); position: relative; cursor: pointer; flex: none; transition: background .15s; }
            .sf-as-sw::after { content: ""; position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%; background: #fff; transition: transform .15s; }
            .sf-as-sw:checked { background: #1ed760; }
            .sf-as-sw:checked::after { transform: translateX(16px); }
            .sf-as-title { font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: rgba(255,255,255,0.5); margin-top: 4px; }
            .sf-as-seg { display: flex; gap: 6px; flex-wrap: wrap; }
            .sf-as-seg button { border: 1px solid rgba(255,255,255,0.18); background: transparent; color: #fff; border-radius: 999px; padding: 5px 12px; font-size: 12px; cursor: pointer; }
            .sf-as-seg button.on { background: #fff; color: #000; border-color: #fff; }
            .sf-as-area { width: 100%; box-sizing: border-box; min-height: 54px; resize: vertical; border-radius: 10px; border: 1px solid rgba(255,255,255,0.15); background: rgba(0,0,0,0.25); color: #fff; padding: 8px 10px; font: inherit; }
            .sf-as-hint { font-size: 11px; color: rgba(255,255,255,0.5); }
            .sf-as-btn { border: 0; border-radius: 999px; padding: 6px 14px; font-size: 12px; font-weight: 700; cursor: pointer; background: rgba(255,255,255,0.1); color: #fff; }
        `;
        document.head.appendChild(st);
    }

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined) e.textContent = text;
        return e;
    }

    function switchRow(title, sub, checked, onChange) {
        const row = el("label", "sf-as-row");
        const txt = el("div");
        txt.append(el("b", null, title));
        if (sub) txt.append(el("span", null, sub));
        const sw = el("input", "sf-as-sw");
        sw.type = "checkbox";
        sw.checked = checked;
        sw.addEventListener("change", () => onChange(sw.checked));
        row.append(txt, sw);
        return row;
    }

    function listArea(values, placeholder, onChange) {
        const area = el("textarea", "sf-as-area");
        area.placeholder = placeholder;
        area.value = values.join("\n");
        area.addEventListener("change", () => {
            onChange(area.value.split(/[\n,]/).map((s) => s.trim()).filter(Boolean).slice(0, 200));
        });
        return area;
    }

    function open() {
        injectStyles();
        settings = loadSettings();
        const wrap = el("div", "sf-as-wrap");
        const commit = () => saveSettings();

        wrap.append(switchRow("Авто-скип включён", "Сразу пропускает треки, которые подходят под правила ниже", settings.enabled, (v) => { settings.enabled = v; commit(); }));

        wrap.append(el("div", "sf-as-title", "Что пропускать"));
        for (const r of RULES) {
            wrap.append(switchRow(r.label, r.hint, Boolean(settings.rules[r.id]), (v) => { settings.rules[r.id] = v; commit(); }));
        }

        wrap.append(el("div", "sf-as-title", "Где работает"));
        const seg = el("div", "sf-as-seg");
        for (const s of SCOPES) {
            const b = el("button", settings.scope === s.id ? "on" : "", s.label);
            b.type = "button";
            b.addEventListener("click", () => {
                settings.scope = s.id;
                commit();
                seg.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
            });
            seg.append(b);
        }
        wrap.append(seg);

        wrap.append(el("div", "sf-as-title", "Чёрный список артистов"));
        wrap.append(listArea(settings.artists, "По одному в строке", (v) => { settings.artists = v; commit(); }));
        wrap.append(el("div", "sf-as-title", "Слова в названии"));
        wrap.append(listArea(settings.words, "Например: phonk remix, 8d audio", (v) => { settings.words = v; commit(); }));

        const cur = Spicetify.Player.data && Spicetify.Player.data.item;
        if (cur && cur.artists && cur.artists[0] && cur.artists[0].name) {
            const name = cur.artists[0].name;
            const banBtn = el("button", "sf-as-btn", `🚫 Не включать «${name}»`);
            banBtn.type = "button";
            banBtn.addEventListener("click", () => {
                if (!settings.artists.some((a) => a.toLowerCase() === name.toLowerCase())) settings.artists.push(name);
                commit();
                Spicetify.PopupModal.hide();
                Spicetify.showNotification?.(`«${name}» больше не будет играть`);
                skipNow();
            });
            wrap.append(banBtn);
        }

        wrap.append(switchRow("Показывать уведомление", "«⏭ Пропущено: … — причина»", settings.notify, (v) => { settings.notify = v; commit(); }));
        wrap.append(el("div", "sf-as-hint", "Если сам вернёшься «назад» к пропущенному треку — он доиграет. Эти же правила убирают такие треки из «Моей волны»."));

        Spicetify.PopupModal.display({ title: "⏭ Авто-скип", content: wrap, isLarge: false });
    }

    window.__sfAutoSkip = {
        open,
        reasonFor,
        // Для «Моей волны»: отсеять трек заранее (источник волны — «рекомендации»)
        shouldExclude(track) { return settings.enabled && scopeAllows("recs") && Boolean(reasonFor(track)); },
        willSkip,
        get settings() { return JSON.parse(JSON.stringify(settings)); },
        _debug: { onSongChange, contextKind, reload() { settings = loadSettings(); } },
    };

    try {
        if (Spicetify.Menu && Spicetify.Menu.Item) new Spicetify.Menu.Item("⏭ Авто-скип", false, open).register();
    } catch (_) {}
    (window.__sfHub = window.__sfHub || []).push({ id: "autoskip", title: "Авто-скип", desc: "Sped up, караоке, скиты, чёрный список", group: "settings", order: 1, icon: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M2 3.2v9.6a.7.7 0 0 0 1.1.6L9 9v3.8a.7.7 0 0 0 1.1.6l5.6-4.8a.7.7 0 0 0 0-1.1L10.1 2.7A.7.7 0 0 0 9 3.2V7L3.1 2.6A.7.7 0 0 0 2 3.2z"/></svg>', open });
})();

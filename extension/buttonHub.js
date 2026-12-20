// NAME: Button Hub (SpotiFeatures, эксперимент)
// AUTHOR: SpotiFeatures
// DESCRIPTION: Экспериментальная группа кнопок: все кнопки SpotiFeatures из верхней панели (волна, карта жанров, Фокус-диджей, Splitter, чистка дублей, тема, статистика) и настройки (авто-скип, Quick Add, Центр управления) собраны в одно меню. Нужные можно закрепить 📌 отдельной кнопкой. Выключается в «Центре управления» — тогда всё как раньше.

(function ButtonHubExtension() {
    if (!window.Spicetify || !Spicetify.Topbar || !Spicetify.Topbar.Button || !Spicetify.LocalStorage || !document.body) {
        setTimeout(ButtonHubExtension, 300);
        return;
    }
    if (window.__sfButtonHub) return;

    const STORAGE_KEY = "sf:buttonHub_v1";
    const STYLE_ID = "sf-hub-css";
    const POP_WIDTH = 470;
    const GROUPS = [
        { id: "music", title: "Музыка" },
        { id: "playlists", title: "Плейлисты" },
        { id: "look", title: "Оформление и статистика" },
        { id: "settings", title: "Настройки" },
    ];
    const ICON_GRID = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><rect x="1.5" y="1.5" width="5.5" height="5.5" rx="1.6"/><rect x="9" y="1.5" width="5.5" height="5.5" rx="1.6"/><rect x="1.5" y="9" width="5.5" height="5.5" rx="1.6"/><rect x="9" y="9" width="5.5" height="5.5" rx="2.75"/></svg>`;
    const ICON_PIN = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M10.2 1.3a.8.8 0 0 1 1.1 0l3.4 3.4a.8.8 0 0 1 0 1.1l-1.2 1.2a.8.8 0 0 1-.8.2l-2.2 2.2.3 2.6a.8.8 0 0 1-.2.6l-.7.7a.8.8 0 0 1-1.1 0L6.4 10.9l-3.7 3.7a.6.6 0 0 1-.9-.9l3.7-3.7L3.1 7.6a.8.8 0 0 1 0-1.1l.7-.7a.8.8 0 0 1 .6-.2l2.6.3 2.2-2.2a.8.8 0 0 1 .2-.8z"/></svg>`;

    let settings = loadSettings();
    const items = new Map(); // id → { id, title, desc, group, order, icon, open, button }
    let pop = null;
    let outsideHandler = null;
    let keyHandler = null;

    function loadSettings() {
        let raw = null;
        try { raw = JSON.parse(Spicetify.LocalStorage.get(STORAGE_KEY) || "null"); } catch (_) {}
        const s = { enabled: true, pinned: [] };
        if (raw && typeof raw === "object") {
            if (typeof raw.enabled === "boolean") s.enabled = raw.enabled;
            if (Array.isArray(raw.pinned)) s.pinned = raw.pinned.map(String).filter((x) => /^[\w-]{1,40}$/.test(x)).slice(0, 30);
        }
        return s;
    }
    function saveSettings() {
        try { Spicetify.LocalStorage.set(STORAGE_KEY, JSON.stringify(settings)); } catch (_) {}
    }

    // Собственная кнопка группы в верхней панели
    const hubButton = new Spicetify.Topbar.Button("SpotiFeatures — все функции", ICON_GRID, () => toggle(), false);

    function isPinned(id) {
        return settings.pinned.includes(id);
    }

    function applyVisibility(item) {
        const elmt = item.button && item.button.element;
        if (!elmt) return;
        elmt.style.display = settings.enabled && !isPinned(item.id) ? "none" : "";
    }

    function applyAll() {
        if (hubButton.element) hubButton.element.style.display = settings.enabled ? "" : "none";
        for (const item of items.values()) applyVisibility(item);
        if (!settings.enabled) close();
    }

    function add(item) {
        if (!item || typeof item.open !== "function" || !/^[\w-]{1,40}$/.test(String(item.id || ""))) return;
        const it = {
            id: String(item.id),
            title: String(item.title || item.id),
            desc: String(item.desc || ""),
            group: GROUPS.some((g) => g.id === item.group) ? item.group : "settings",
            order: Number(item.order) || 50,
            icon: typeof item.icon === "string" ? item.icon : "",
            open: item.open,
            button: item.button || null,
        };
        items.set(it.id, it);
        applyVisibility(it);
        if (pop) render();
    }

    // Расширения могли загрузиться раньше — забираем их очередь и дальше принимаем напрямую
    const queued = Array.isArray(window.__sfHub) ? window.__sfHub.slice() : [];
    window.__sfHub = {
        push(...list) {
            list.forEach(add);
            return items.size;
        },
    };
    queued.forEach(add);

    function injectStyles() {
        if (document.getElementById(STYLE_ID)) return;
        const st = document.createElement("style");
        st.id = STYLE_ID;
        st.textContent = `
            .sf-hub-pop {
                position: fixed; z-index: 9999; width: ${POP_WIDTH}px; max-height: calc(100vh - 90px); overflow-x: hidden; overflow-y: auto;
                padding: 14px; border-radius: 16px; box-sizing: border-box;
                background: rgba(24, 24, 28, 0.98); border: 1px solid rgba(255, 255, 255, 0.08);
                box-shadow: 0 18px 50px rgba(0, 0, 0, 0.55); color: #fff; font-size: 13px;
                opacity: 0; transform: translateY(-6px) scale(0.98); transform-origin: top center;
                transition: opacity .14s ease, transform .14s ease;
            }
            .sf-hub-pop.open { opacity: 1; transform: none; }
            .sf-hub-head { display: flex; align-items: baseline; justify-content: space-between; margin: 2px 4px 10px; }
            .sf-hub-head b { font-size: 15px; }
            .sf-hub-tag { font-size: 10px; letter-spacing: .08em; text-transform: uppercase; color: #1ed760; border: 1px solid rgba(30, 215, 96, .4); border-radius: 999px; padding: 2px 8px; }
            .sf-hub-group { font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: rgba(255, 255, 255, .45); margin: 12px 4px 6px; }
            .sf-hub-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
            .sf-hub-tile {
                position: relative; display: flex; align-items: center; gap: 10px; text-align: left; width: 100%; min-width: 0; box-sizing: border-box; font: inherit;
                padding: 9px 24px 9px 9px; border: 0; border-radius: 12px; cursor: pointer; color: #fff;
                background: rgba(255, 255, 255, 0.04); transition: background .12s ease;
            }
            .sf-hub-tile:hover, .sf-hub-tile:focus-visible { background: rgba(255, 255, 255, 0.1); outline: none; }
            .sf-hub-ico { flex: none; width: 34px; height: 34px; border-radius: 10px; display: flex; align-items: center; justify-content: center; background: rgba(30, 215, 96, 0.14); color: #1ed760; }
            .sf-hub-ico svg { width: 18px; height: 18px; }
            .sf-hub-txt { min-width: 0; }
            .sf-hub-txt b { display: block; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .sf-hub-txt span { display: block; font-size: 11px; color: rgba(255, 255, 255, .5); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 1px; }
            .sf-hub-pin {
                position: absolute; top: 5px; right: 5px; width: 20px; height: 20px; border: 0; border-radius: 6px; padding: 0;
                display: flex; align-items: center; justify-content: center; cursor: pointer;
                background: transparent; color: rgba(255, 255, 255, .25); opacity: 0; transition: opacity .12s ease, color .12s ease;
            }
            .sf-hub-tile:hover .sf-hub-pin, .sf-hub-pin.on { opacity: 1; }
            .sf-hub-pin:hover { color: #fff; background: rgba(255, 255, 255, .1); }
            .sf-hub-pin.on { color: #1ed760; }
            .sf-hub-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 14px 4px 0; font-size: 11px; color: rgba(255, 255, 255, .45); }
            .sf-hub-off { border: 0; background: none; color: rgba(255, 255, 255, .6); font-size: 11px; cursor: pointer; padding: 4px 0; text-decoration: underline; }
            .sf-hub-off:hover { color: #fff; }
        `;
        document.head.appendChild(st);
    }

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined) e.textContent = text;
        return e;
    }

    function setIcon(box, svg) {
        // иконки — наши собственные SVG-строки из расширений
        if (/^\s*<svg[\s>]/i.test(svg)) box.innerHTML = svg;
    }

    function render() {
        if (!pop) return;
        pop.textContent = "";
        const head = el("div", "sf-hub-head");
        head.append(el("b", null, "SpotiFeatures"), el("span", "sf-hub-tag", "эксперимент"));
        pop.appendChild(head);

        for (const g of GROUPS) {
            const list = Array.from(items.values()).filter((x) => x.group === g.id).sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
            if (!list.length) continue;
            pop.appendChild(el("div", "sf-hub-group", g.title));
            const grid = el("div", "sf-hub-grid");
            for (const it of list) {
                const tile = el("button", "sf-hub-tile");
                tile.type = "button";
                tile.dataset.id = it.id;
                tile.title = it.desc ? `${it.title} — ${it.desc}` : it.title;
                const ico = el("div", "sf-hub-ico");
                setIcon(ico, it.icon);
                const txt = el("div", "sf-hub-txt");
                txt.append(el("b", null, it.title));
                if (it.desc) txt.append(el("span", null, it.desc));
                tile.append(ico, txt);
                if (it.button) {
                    const pin = el("span", "sf-hub-pin" + (isPinned(it.id) ? " on" : ""));
                    pin.setAttribute("role", "button");
                    pin.title = isPinned(it.id) ? "Убрать отдельную кнопку из верхней панели" : "Закрепить отдельной кнопкой в верхней панели";
                    setIcon(pin, ICON_PIN);
                    pin.addEventListener("click", (e) => {
                        e.stopPropagation();
                        togglePin(it.id);
                    });
                    tile.appendChild(pin);
                }
                tile.addEventListener("click", () => {
                    close();
                    try { it.open(); } catch (err) { console.warn("[ButtonHub] open failed:", it.id, err); }
                });
                grid.appendChild(tile);
            }
            pop.appendChild(grid);
        }

        const foot = el("div", "sf-hub-foot");
        foot.appendChild(el("span", null, "📌 — оставить отдельной кнопкой"));
        const off = el("button", "sf-hub-off", "Вернуть все кнопки");
        off.type = "button";
        off.addEventListener("click", () => {
            setEnabled(false);
            Spicetify.showNotification?.("Группа кнопок выключена — включить снова можно в «Центре управления»");
        });
        foot.appendChild(off);
        pop.appendChild(foot);
    }

    function position() {
        if (!pop) return;
        const anchor = hubButton.button || hubButton.element;
        const r = anchor ? anchor.getBoundingClientRect() : { left: 80, bottom: 56, width: 32 };
        const w = Math.min(POP_WIDTH, window.innerWidth - 16);
        pop.style.width = `${w}px`;
        const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
        pop.style.left = `${Math.round(left)}px`;
        pop.style.top = `${Math.round(r.bottom + 8)}px`;
    }

    function open() {
        if (!settings.enabled) return;
        if (pop) return;
        injectStyles();
        pop = el("div", "sf-hub-pop");
        pop.setAttribute("role", "menu");
        render();
        document.body.appendChild(pop);
        position();
        requestAnimationFrame(() => { if (pop) pop.classList.add("open"); });
        outsideHandler = (e) => {
            const anchor = hubButton.element;
            if (pop && !pop.contains(e.target) && !(anchor && anchor.contains(e.target))) close();
        };
        keyHandler = (e) => {
            if (e.key === "Escape") {
                e.stopPropagation();
                close();
            }
        };
        document.addEventListener("mousedown", outsideHandler, true);
        document.addEventListener("keydown", keyHandler, true);
        window.addEventListener("resize", close);
        window.addEventListener("blur", close);
        const first = pop.querySelector(".sf-hub-tile");
        if (first) first.focus({ preventScroll: true });
    }

    function close() {
        if (!pop) return;
        pop.remove();
        pop = null;
        document.removeEventListener("mousedown", outsideHandler, true);
        document.removeEventListener("keydown", keyHandler, true);
        window.removeEventListener("resize", close);
        window.removeEventListener("blur", close);
        outsideHandler = keyHandler = null;
    }

    function toggle() {
        if (pop) close();
        else open();
    }

    function togglePin(id) {
        settings.pinned = isPinned(id) ? settings.pinned.filter((x) => x !== id) : settings.pinned.concat(id);
        saveSettings();
        const it = items.get(id);
        if (it) applyVisibility(it);
        render();
    }

    function setEnabled(v) {
        settings.enabled = Boolean(v);
        saveSettings();
        applyAll();
    }

    applyAll();

    window.__sfButtonHub = {
        open,
        close,
        toggle,
        isEnabled: () => settings.enabled,
        setEnabled,
        togglePin,
        isPinned,
        list: () => Array.from(items.values()).map((x) => ({ id: x.id, title: x.title, group: x.group, hasButton: Boolean(x.button), hidden: Boolean(x.button && x.button.element && x.button.element.style.display === "none") })),
    };
})();

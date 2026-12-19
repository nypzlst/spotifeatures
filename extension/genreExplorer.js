// NAME: Genre Explorer (Random Niche Genre Row + Genre Map)
// AUTHOR: Antigravity
// DESCRIPTION: На главной появляется строка «Нишевый жанр дня» со случайным редким жанром и найденными по нему плейлистами (🎲 — перекинуть). Кнопка «Карта жанров» открывает интерактивную карту: похожие жанры стоят рядом, клик — плейлисты по жанру. Работает только через встроенный поиск клиента, без внешних серверов и ключей.

(function GenreExplorerExtension() {
    if (
        !window.Spicetify ||
        !Spicetify.Platform ||
        !Spicetify.Platform.History ||
        !Spicetify.GraphQL ||
        !Spicetify.GraphQL.Request ||
        !Spicetify.LocalStorage ||
        !Spicetify.Player
    ) {
        setTimeout(GenreExplorerExtension, 300);
        return;
    }

    const STORAGE_GENRE = "ge:currentGenre_v1";
    const STORAGE_ROW_ENABLED = "ge:rowEnabled_v2"; // "1" = показывать строку на главной, по умолчанию выключена (открывается кнопкой в шапке)
    const ROW_ID = "ge-genre-row";
    const MAP_ID = "ge-genre-map";
    const ICON_MAP_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zm0 1.4a5.6 5.6 0 1 1 0 11.2A5.6 5.6 0 0 1 8 2.4zm3.2 2.4-4.3 1.9-1.9 4.3 4.3-1.9 1.9-4.3zM8 7.2a.8.8 0 1 1 0 1.6.8.8 0 0 1 0-1.6z"/></svg>`;
    const FALLBACK_SEARCH_PLAYLISTS_HASH =
        "fc3a690182167dbad20ac7a03f842b97be4e9737710600874cb903f30112ad58";

    // ------------------------------------------------------------------
    // Данные: семейства жанров. cx/cy — центр кластера на карте (0..1).
    // Ось X: органика/акустика (слева) → электроника (справа).
    // Ось Y: спокойное/атмосферное (сверху) → энергичное/жёсткое (снизу).
    // ------------------------------------------------------------------
    const FAMILIES = [
        { id: "ambient", name: "Ambient / Drone", color: "#6fa8dc", cx: 0.62, cy: 0.1,
          genres: ["dark ambient", "drone", "space ambient", "lowercase", "isolationism", "new age", "ambient dub", "field recording", "tape music", "berlin school"] },
        { id: "chill", name: "Chill / Downtempo", color: "#76c7c0", cx: 0.78, cy: 0.28,
          genres: ["chillwave", "vaporwave", "future funk", "lo-fi house", "trip hop", "downtempo", "plunderphonics", "mallsoft", "dreampunk", "glo-fi"] },
        { id: "electronic", name: "Electronic / Club", color: "#b48cf2", cx: 0.9, cy: 0.55,
          genres: ["uk garage", "footwork", "breakcore", "liquid funk", "jungle", "gqom", "amapiano", "hardgroove", "minimal techno", "dub techno", "idm", "glitch", "wonky", "bass house", "hyperpop", "witch house", "jersey club", "baile funk"] },
        { id: "hard", name: "Hard / Extreme", color: "#e06666", cx: 0.55, cy: 0.92,
          genres: ["blackgaze", "mathcore", "sludge metal", "powerviolence", "grindcore", "post-metal", "atmospheric black metal", "doom metal", "noise rock", "industrial", "ebm", "digital hardcore", "drill and bass"] },
        { id: "rock", name: "Indie / Alt Rock", color: "#f6b26b", cx: 0.32, cy: 0.66,
          genres: ["shoegaze", "dream pop", "slowcore", "midwest emo", "math rock", "post-punk revival", "krautrock", "noise pop", "jangle pop", "sadcore", "garage rock revival", "space rock", "coldwave", "darkwave"] },
        { id: "folk", name: "Folk / Acoustic", color: "#93c47d", cx: 0.1, cy: 0.38,
          genres: ["freak folk", "american primitivism", "chamber folk", "dark folk", "anti-folk", "appalachian folk", "nordic folk", "psych folk", "sea shanty", "neofolk"] },
        { id: "jazz", name: "Jazz / Soul", color: "#ffd966", cx: 0.2, cy: 0.18,
          genres: ["spiritual jazz", "nu jazz", "jazz fusion", "ethio-jazz", "bossa nova", "northern soul", "city pop", "acid jazz", "modal jazz", "free jazz", "lounge", "exotica"] },
        { id: "world", name: "World / Regional", color: "#c27ba0", cx: 0.12, cy: 0.78,
          genres: ["zamrock", "tuareg rock", "afrobeat", "highlife", "cumbia villera", "anatolian rock", "mongolian throat singing", "gamelan", "fado", "rebetiko", "kuduro", "dangdut", "chicha", "enka"] },
        { id: "hiphop", name: "Hip-Hop / Beats", color: "#8e7cc3", cx: 0.72, cy: 0.76,
          genres: ["phonk", "drumless", "abstract hip hop", "cloud rap", "memphis rap", "jazz rap", "boom bap", "horrorcore", "trap metal", "lo-fi beats", "grime", "uk drill"] },
        { id: "experimental", name: "Experimental", color: "#a2c4c9", cx: 0.45, cy: 0.38,
          genres: ["musique concrète", "sound collage", "hauntology", "minimalism", "post-rock", "avant-garde", "microsound", "noise", "outsider music", "lowercase", "sound art", "electroacoustic"] },
    ];

    // Детерминированный «шум», чтобы карта всегда выглядела одинаково
    function hash01(str, salt) {
        let h = 2166136261 ^ salt;
        for (let i = 0; i < str.length; i++) {
            h ^= str.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        return ((h >>> 0) % 10000) / 10000;
    }

    const GENRES = [];
    const seen = new Set();
    for (const fam of FAMILIES) {
        fam.genres.forEach((g, i) => {
            if (seen.has(g)) return;
            seen.add(g);
            const angle = (i / fam.genres.length) * Math.PI * 2 + hash01(g, 1) * 0.8;
            const radius = 0.035 + hash01(g, 2) * 0.075;
            GENRES.push({
                name: g,
                family: fam,
                x: Math.min(0.97, Math.max(0.03, fam.cx + Math.cos(angle) * radius * 1.4)),
                y: Math.min(0.96, Math.max(0.04, fam.cy + Math.sin(angle) * radius)),
            });
        });
    }

    // ------------------------------------------------------------------
    // Поиск плейлистов (тот же механизм, что в focusDj.js)
    // ------------------------------------------------------------------
    let liveSearchPlaylistsHash = null;
    const searchCache = new Map();

    async function getSearchPlaylistsDef() {
        if (Spicetify.GraphQL?.Definitions?.searchPlaylists) {
            return Spicetify.GraphQL.Definitions.searchPlaylists;
        }
        if (!liveSearchPlaylistsHash) {
            try {
                const resp = await fetch("/xpui-routes-search.js");
                if (resp.ok) {
                    const txt = await resp.text();
                    const m = txt.match(/"searchPlaylists","query","([a-f0-9]{64})"/);
                    if (m?.[1]) liveSearchPlaylistsHash = m[1];
                }
            } catch (_) {}
        }
        return {
            name: "searchPlaylists",
            operation: "query",
            sha256Hash: liveSearchPlaylistsHash || FALLBACK_SEARCH_PLAYLISTS_HASH,
            value: null,
        };
    }

    function pickImage(d) {
        const sources =
            d?.images?.items?.[0]?.sources ||
            d?.imagesV2?.items?.[0]?.data?.sources ||
            [];
        const best = sources.find((s) => (s.width || 0) >= 200) || sources[0];
        const url = best?.url || "";
        return /^https:\/\//.test(url) ? url : "";
    }

    async function searchGenrePlaylists(genre, limit = 10) {
        const key = genre + "|" + limit;
        if (searchCache.has(key)) return searchCache.get(key);
        const def = await getSearchPlaylistsDef();
        const resp = await Spicetify.GraphQL.Request(def, {
            searchTerm: genre,
            offset: 0,
            limit,
            numberOfTopResults: 5,
            includeAudiobooks: false,
            includePreReleases: false,
            includeAlbumPreReleases: false,
            includeAuthors: false,
            includeEpisodeContentRatingsV2: false,
        });
        const items = resp?.data?.searchV2?.playlists?.items || [];
        const out = [];
        for (const entry of items) {
            const d = entry?.data || entry?.item?.data || entry;
            if (!d?.uri || !d.uri.includes(":playlist:")) continue;
            out.push({
                uri: d.uri,
                name: String(d.name || "Без названия"),
                owner: String(d.ownerV2?.data?.name || d.owner?.name || ""),
                image: pickImage(d),
            });
        }
        searchCache.set(key, out);
        return out;
    }

    function openPlaylist(uri) {
        const id = uri.split(":").pop();
        Spicetify.Platform.History.push(`/playlist/${id}`);
    }

    function playPlaylist(uri) {
        try {
            Spicetify.Player.playUri(uri);
        } catch (err) {
            console.warn("[GenreExplorer] playUri failed:", err);
        }
    }

    function randomGenre(exclude) {
        let g;
        do {
            g = GENRES[Math.floor(Math.random() * GENRES.length)];
        } while (GENRES.length > 1 && g.name === exclude);
        return g;
    }

    function findGenre(name) {
        return GENRES.find((g) => g.name === name) || null;
    }

    // ------------------------------------------------------------------
    // Стили
    // ------------------------------------------------------------------
    const style = document.createElement("style");
    style.id = "ge-styles";
    style.textContent = `
#${ROW_ID}{margin:16px 0 28px;padding:0 4px;contain:layout paint;}
#${ROW_ID} .ge-head{display:flex;align-items:center;gap:10px;margin-bottom:12px;flex-wrap:wrap;}
#${ROW_ID} .ge-title{font-size:24px;font-weight:700;color:var(--spice-text,#fff);margin:0;}
#${ROW_ID} .ge-genre{padding:3px 12px;border-radius:999px;font-weight:700;font-size:14px;color:#111;cursor:pointer;}
#${ROW_ID} .ge-fam{font-size:12px;color:var(--spice-subtext,#b3b3b3);}
#${ROW_ID} .ge-spacer{flex:1;}
.ge-btn{background:rgba(255,255,255,.08);color:var(--spice-text,#fff);border:0;border-radius:999px;padding:6px 14px;font-size:13px;font-weight:600;cursor:pointer;}
.ge-btn:hover{background:rgba(255,255,255,.16);}
#${ROW_ID} .ge-cards{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(150px,180px);gap:16px;overflow-x:auto;padding-bottom:6px;scrollbar-width:thin;}
.ge-card{background:rgba(255,255,255,.04);border-radius:8px;padding:12px;cursor:pointer;position:relative;transition:background .15s;}
.ge-card:hover{background:rgba(255,255,255,.1);}
.ge-card img,.ge-card .ge-noimg{width:100%;aspect-ratio:1;border-radius:6px;object-fit:cover;display:block;background:#282828;}
.ge-card .ge-name{margin-top:8px;font-weight:700;font-size:14px;color:var(--spice-text,#fff);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.ge-card .ge-owner{font-size:12px;color:var(--spice-subtext,#b3b3b3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.ge-card .ge-play{position:absolute;right:18px;top:calc(100% - 92px);width:40px;height:40px;border-radius:50%;border:0;background:#1ed760;color:#000;font-size:16px;cursor:pointer;opacity:0;transform:translateY(6px);transition:opacity .15s,transform .15s;}
.ge-card:hover .ge-play{opacity:1;transform:none;}
.ge-msg{color:var(--spice-subtext,#b3b3b3);font-size:14px;padding:12px 0;}
#${MAP_ID}{position:fixed;inset:0;z-index:9999;background:rgb(12,12,16);display:flex;flex-direction:column;}
#${MAP_ID} .ge-map-top{display:flex;align-items:center;gap:10px;padding:14px 160px 14px 20px;}
#${MAP_ID} .ge-map-top h2{margin:0;font-size:22px;color:#fff;flex:0 0 auto;}
#${MAP_ID} input{flex:1;max-width:320px;background:rgba(255,255,255,.08);border:0;border-radius:999px;padding:8px 14px;color:#fff;font-size:14px;outline:none;}
#${MAP_ID} .ge-map-body{flex:1;display:flex;min-height:0;}
#${MAP_ID} .ge-canvas{flex:1;position:relative;overflow:hidden;cursor:grab;}
#${MAP_ID} .ge-canvas.ge-drag{cursor:grabbing;}
#${MAP_ID} .ge-layer{position:absolute;inset:0;transform-origin:0 0;will-change:transform;}
#${MAP_ID} .ge-hint{position:absolute;left:12px;bottom:10px;font-size:11px;color:#555;pointer-events:none;}
#${MAP_ID} .ge-dot{position:absolute;transform:translate(-50%,-50%);font-size:12px;font-weight:600;white-space:nowrap;cursor:pointer;padding:2px 6px;border-radius:6px;transition:transform .12s,background .12s;user-select:none;}
#${MAP_ID} .ge-dot:hover,#${MAP_ID} .ge-dot.ge-active{transform:translate(-50%,-50%) scale(1.25);background:rgba(255,255,255,.12);z-index:2;}
#${MAP_ID} .ge-dot.ge-dim{opacity:.15;}
#${MAP_ID} .ge-famlabel{position:absolute;transform:translate(-50%,-50%);font-size:20px;font-weight:800;opacity:.13;pointer-events:none;white-space:nowrap;}
#${MAP_ID} .ge-axis{position:absolute;font-size:11px;color:#666;}
#${MAP_ID} .ge-side{width:clamp(200px,24vw,360px);flex:0 0 auto;border-left:1px solid rgba(255,255,255,.08);padding:16px;overflow-y:auto;overflow-x:hidden;}
#${MAP_ID} .ge-side h3{margin:0 0 4px;color:#fff;font-size:20px;}
#${MAP_ID} .ge-side .ge-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:12px;margin-top:12px;}
#${MAP_ID} .ge-side .ge-card{min-width:0;}
#${MAP_ID} .ge-side .ge-play{top:auto;bottom:56px;}
`;
    document.head.appendChild(style);

    // ------------------------------------------------------------------
    // Карточки
    // ------------------------------------------------------------------
    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text != null) e.textContent = text;
        return e;
    }

    function buildCard(p) {
        const card = el("div", "ge-card");
        card.title = p.name;
        if (p.image) {
            const img = el("img");
            img.loading = "lazy";
            img.src = p.image;
            img.alt = "";
            card.appendChild(img);
        } else {
            card.appendChild(el("div", "ge-noimg"));
        }
        card.appendChild(el("div", "ge-name", p.name));
        card.appendChild(el("div", "ge-owner", p.owner ? "от " + p.owner : ""));
        const play = el("button", "ge-play", "▶");
        play.title = "Включить";
        play.addEventListener("click", (e) => {
            e.stopPropagation();
            playPlaylist(p.uri);
        });
        card.appendChild(play);
        card.addEventListener("click", () => {
            closeMap();
            openPlaylist(p.uri);
        });
        return card;
    }

    const fillSeq = new WeakMap();

    async function fillCards(container, genreName, limit) {
        const seq = (fillSeq.get(container) || 0) + 1;
        fillSeq.set(container, seq);
        container.replaceChildren(el("div", "ge-msg", "Ищу плейлисты…"));
        try {
            const list = await searchGenrePlaylists(genreName, limit);
            if (fillSeq.get(container) !== seq) return;
            if (!list.length) {
                container.replaceChildren(el("div", "ge-msg", "Ничего не нашлось — жми 🎲"));
                return;
            }
            container.replaceChildren(...list.map(buildCard));
        } catch (err) {
            if (fillSeq.get(container) !== seq) return;
            console.warn("[GenreExplorer] search failed:", err);
            container.replaceChildren(el("div", "ge-msg", "Поиск не ответил. Попробуй ещё раз."));
        }
    }

    // ------------------------------------------------------------------
    // Строка на главной
    // ------------------------------------------------------------------
    function getCurrentGenre() {
        const saved = findGenre(Spicetify.LocalStorage.get(STORAGE_GENRE) || "");
        if (saved) return saved;
        const g = randomGenre();
        Spicetify.LocalStorage.set(STORAGE_GENRE, g.name);
        return g;
    }

    function setCurrentGenre(g) {
        Spicetify.LocalStorage.set(STORAGE_GENRE, g.name);
        const row = document.getElementById(ROW_ID);
        if (row) renderRow(row);
    }

    function renderRow(row) {
        const g = getCurrentGenre();
        const head = el("div", "ge-head");
        head.appendChild(el("h2", "ge-title", "Нишевый жанр:"));
        const chip = el("span", "ge-genre", g.name);
        chip.style.background = g.family.color;
        chip.title = "Показать на карте";
        chip.addEventListener("click", () => openMap(g.name));
        head.appendChild(chip);
        head.appendChild(el("span", "ge-fam", g.family.name));
        head.appendChild(el("span", "ge-spacer"));

        const dice = el("button", "ge-btn", "🎲 Другой");
        dice.addEventListener("click", () => setCurrentGenre(randomGenre(g.name)));
        const map = el("button", "ge-btn", "🗺 Карта жанров");
        map.addEventListener("click", () => openMap(g.name));
        const hide = el("button", "ge-btn", "✕");
        hide.title = "Скрыть строку (вернуть — в меню профиля)";
        hide.addEventListener("click", () => {
            Spicetify.LocalStorage.set(STORAGE_ROW_ENABLED, "0");
            row.remove();
        });
        head.append(dice, map, hide);

        const cards = el("div", "ge-cards");
        row.replaceChildren(head, cards);
        fillCards(cards, g.name, 12);
    }

    function findHomeContainer() {
        return (
            document.querySelector('[data-testid="home-page"] section') ||
            document.querySelector('[data-testid="home-page"]') ||
            document.querySelector(".main-home-content") ||
            null
        );
    }

    function isHome() {
        const p = Spicetify.Platform.History.location?.pathname || "/";
        return p === "/" || p === "/home" || p.startsWith("/home");
    }

    function isRowEnabled() {
        return Spicetify.LocalStorage.get(STORAGE_ROW_ENABLED) === "1";
    }

    function removeRowIfPresent() {
        document.getElementById(ROW_ID)?.remove();
    }

    function ensureRow() {
        if (!isRowEnabled() || !isHome()) {
            removeRowIfPresent();
            return;
        }
        const existing = document.getElementById(ROW_ID);
        const home = findHomeContainer();
        if (!home) {
            if (existing) existing.remove();
            return;
        }
        if (existing) {
            if (!home.contains(existing)) existing.remove();
            else return;
        }
        const row = el("div");
        row.id = ROW_ID;
        // Вставляем строго внутрь контейнера главной страницы
        const anchor = home.querySelector(":scope > section, :scope > div");
        if (anchor && anchor.nextSibling) home.insertBefore(row, anchor.nextSibling);
        else home.prepend(row);
        renderRow(row);
    }

    // Лёгкое наблюдение: проверка максимум раз в 700 мс, и мгновенная очистка при уходе с главной
    let pending = false;
    function scheduleEnsure() {
        if (!isRowEnabled() || !isHome()) {
            removeRowIfPresent();
            return;
        }
        if (pending) return;
        pending = true;
        setTimeout(() => {
            pending = false;
            ensureRow();
        }, 700);
    }
    const mainRoot = document.querySelector(".Root__main-view") || document.body;
    let rowObserver = null;
    function syncRowObserver() {
        if (isRowEnabled()) {
            if (!rowObserver) {
                rowObserver = new MutationObserver(() => {
                    if (isHome() && !document.getElementById(ROW_ID)) scheduleEnsure();
                });
                rowObserver.observe(mainRoot, { childList: true, subtree: true });
            }
        } else if (rowObserver) {
            rowObserver.disconnect();
            rowObserver = null;
        }
    }
    Spicetify.Platform.History.listen(() => {
        syncRowObserver();
        if (!isHome()) removeRowIfPresent();
        else scheduleEnsure();
    });
    syncRowObserver();
    scheduleEnsure();

    // ------------------------------------------------------------------
    // Карта жанров (полноэкранный оверлей)
    // ------------------------------------------------------------------
    let escHandler = null;
    let mapCleanup = null;

    function closeMap() {
        const m = document.getElementById(MAP_ID);
        if (m) m.remove();
        if (escHandler) document.removeEventListener("keydown", escHandler);
        escHandler = null;
        if (mapCleanup) mapCleanup();
        mapCleanup = null;
    }

    function openMap(focusGenre) {
        closeMap();
        const root = el("div");
        root.id = MAP_ID;

        const top = el("div", "ge-map-top");
        top.appendChild(el("h2", null, "🗺 Карта жанров"));
        const search = el("input");
        search.placeholder = "Найти жанр…";
        const rnd = el("button", "ge-btn", "🎲 Случайный");
        const close = el("button", "ge-btn", "✕ Закрыть");
        top.append(search, rnd, el("span", "ge-spacer"), close);
        top.querySelector(".ge-spacer").style.flex = "1";

        const body = el("div", "ge-map-body");
        const canvas = el("div", "ge-canvas");
        const layer = el("div", "ge-layer");
        canvas.appendChild(layer);
        canvas.appendChild(el("div", "ge-hint", "колесо — зум · перетаскивание — сдвиг · двойной клик — сброс"));
        const side = el("div", "ge-side");
        body.append(canvas, side);
        root.append(top, body);

        const axes = [
            ["← акустика / органика", { left: "12px", top: "50%" }],
            ["электроника →", { right: "12px", top: "50%" }],
            ["↑ спокойное", { left: "50%", top: "6px" }],
            ["↓ энергичное", { left: "50%", bottom: "6px" }],
        ];
        for (const [t, pos] of axes) {
            const a = el("div", "ge-axis", t);
            Object.assign(a.style, pos);
            canvas.appendChild(a);
        }
        for (const fam of FAMILIES) {
            const l = el("div", "ge-famlabel", fam.name);
            l.style.left = fam.cx * 100 + "%";
            l.style.top = fam.cy * 100 + "%";
            l.style.color = fam.color;
            canvas.appendChild(l);
        }

        const dots = new Map();
        for (const g of GENRES) {
            const d = el("div", "ge-dot", g.name);
            d.style.color = g.family.color;
            d.addEventListener("click", () => {
                if (!dragMoved) select(g);
            });
            layer.appendChild(d);
            dots.set(g.name, d);
        }
        canvas.querySelectorAll(".ge-famlabel").forEach((l) => layer.appendChild(l));

        // Раскладка без наложений: метки в пикселях, пересекающиеся расталкиваем
        function layoutDots() {
            const W = canvas.clientWidth || 1000;
            const H = canvas.clientHeight || 700;
            const nodes = GENRES.map((g) => {
                const d = dots.get(g.name);
                return { d, x: g.x * W, y: g.y * H, w: d.offsetWidth + 6, h: d.offsetHeight + 4 };
            });
            for (let it = 0; it < 80; it++) {
                let moved = false;
                for (let i = 0; i < nodes.length; i++) {
                    for (let j = i + 1; j < nodes.length; j++) {
                        const a = nodes[i], b = nodes[j];
                        const ox = (a.w + b.w) / 2 - Math.abs(a.x - b.x);
                        const oy = (a.h + b.h) / 2 - Math.abs(a.y - b.y);
                        if (ox <= 0 || oy <= 0) continue;
                        moved = true;
                        if (oy < ox) {
                            const s = (a.y <= b.y ? -1 : 1) * (oy / 2 + 0.5);
                            a.y += s; b.y -= s;
                        } else {
                            const s = (a.x <= b.x ? -1 : 1) * (ox / 2 + 0.5);
                            a.x += s; b.x -= s;
                        }
                    }
                }
                for (const n of nodes) {
                    n.x = Math.min(W - n.w / 2, Math.max(n.w / 2, n.x));
                    n.y = Math.min(H - n.h / 2, Math.max(n.h / 2, n.y));
                }
                if (!moved) break;
            }
            for (const n of nodes) {
                n.d.style.left = n.x + "px";
                n.d.style.top = n.y + "px";
            }
        }

        // Зум колесом и сдвиг перетаскиванием
        let scale = 1, tx = 0, ty = 0, dragging = false, dragMoved = false, sx = 0, sy = 0;
        function applyView() {
            layer.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
        }
        canvas.addEventListener("wheel", (e) => {
            e.preventDefault();
            const r = canvas.getBoundingClientRect();
            const mx = e.clientX - r.left, my = e.clientY - r.top;
            const next = Math.min(5, Math.max(0.6, scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
            tx = mx - ((mx - tx) * next) / scale;
            ty = my - ((my - ty) * next) / scale;
            scale = next;
            applyView();
        }, { passive: false });
        canvas.addEventListener("mousedown", (e) => {
            if (e.button !== 0) return;
            dragging = true; dragMoved = false;
            sx = e.clientX - tx; sy = e.clientY - ty;
        });
        const onMove = (e) => {
            if (!dragging) return;
            const nx = e.clientX - sx, ny = e.clientY - sy;
            if (Math.abs(nx - tx) + Math.abs(ny - ty) > 2) {
                dragMoved = true;
                canvas.classList.add("ge-drag");
            }
            tx = nx; ty = ny;
            applyView();
        };
        const onUp = () => {
            dragging = false;
            canvas.classList.remove("ge-drag");
            setTimeout(() => (dragMoved = false), 0);
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
        canvas.addEventListener("dblclick", () => {
            scale = 1; tx = 0; ty = 0;
            applyView();
        });
        mapCleanup = () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
        };


        function select(g) {
            dots.forEach((d) => d.classList.remove("ge-active"));
            dots.get(g.name)?.classList.add("ge-active");
            const h = el("h3", null, g.name);
            h.style.color = g.family.color;
            const fam = el("div", "ge-fam", g.family.name);
            fam.style.color = "#aaa";
            const actions = el("div");
            actions.style.cssText = "display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;";
            const pin = el("button", "ge-btn", "📌 На главную");
            pin.addEventListener("click", () => {
                Spicetify.LocalStorage.set(STORAGE_ROW_ENABLED, "1");
                setCurrentGenre(g);
                scheduleEnsure();
                Spicetify.showNotification?.(`«${g.name}» закреплён на главной`);
            });
            const srch = el("button", "ge-btn", "🔎 Поиск Spotify");
            srch.addEventListener("click", () => {
                closeMap();
                Spicetify.Platform.History.push(`/search/${encodeURIComponent(g.name)}/playlists`);
            });
            actions.append(pin, srch);
            const list = el("div", "ge-list");
            side.replaceChildren(h, fam, actions, list);
            fillCards(list, g.name, 10);
        }

        search.addEventListener("input", () => {
            const q = search.value.trim().toLowerCase();
            dots.forEach((d, name) => d.classList.toggle("ge-dim", !!q && !name.includes(q)));
        });
        search.addEventListener("keydown", (e) => {
            if (e.key !== "Enter") return;
            const q = search.value.trim().toLowerCase();
            const g = GENRES.find((x) => x.name.includes(q));
            if (g) select(g);
        });
        rnd.addEventListener("click", () => select(randomGenre()));
        close.addEventListener("click", closeMap);
        escHandler = (e) => {
            if (e.key === "Escape") closeMap();
        };
        document.addEventListener("keydown", escHandler);

        document.body.appendChild(root);
        layoutDots();
        select(findGenre(focusGenre) || randomGenre());
        search.focus();
    }

    // Отдельная кнопка в верхней панели Spotify (как отдельная вкладка — не перекрывает вёрстку)
    try {
        if (Spicetify.Topbar?.Button) {
            new Spicetify.Topbar.Button(
                "🗺 Карта жанров и нишевые жанры",
                ICON_MAP_SVG,
                () => openMap(getCurrentGenre().name),
                false
            );
        }
    } catch (_) {}

    // Пункт в меню профиля: открыть карту и при желании включить строку на главной
    try {
        new Spicetify.Menu.Item("🗺 Карта жанров", false, () => openMap()).register();
        new Spicetify.Menu.Item("🎲 Вкл/выкл строку жанров на главной", false, () => {
            const next = isRowEnabled() ? "0" : "1";
            Spicetify.LocalStorage.set(STORAGE_ROW_ENABLED, next);
            if (next === "1") {
                scheduleEnsure();
                Spicetify.showNotification?.("Строка нишевых жанров включена на главной");
            } else {
                removeRowIfPresent();
                Spicetify.showNotification?.("Строка нишевых жанров скрыта");
            }
        }).register();
    } catch (_) {}

    window.__genreExplorer = { openMap, genres: GENRES.length };
})();

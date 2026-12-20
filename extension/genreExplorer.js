// NAME: Genre Explorer (Genre Clouds Map + Niche Genre Row)
// AUTHOR: Antigravity
// DESCRIPTION: Карта жанров в стиле Every Noise: крупные облака семейств при отдалении, при приближении они раскрываются в поджанры, а затем в отдельные жанры (~450). Клик — плейлисты по жанру с бесконечной подгрузкой, похожие жанры, «📌 На главную». Строка «Нишевый жанр» на главной (по умолчанию выключена). Работает только через встроенный поиск клиента, без внешних серверов и ключей.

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
    // Данные: семейства → поджанры (облака) → жанры. cx/cy — центр семейства (0..1).
    // Ось X: органика/акустика (слева) → электроника (справа).
    // Ось Y: спокойное/атмосферное (сверху) → энергичное/жёсткое (снизу).
    // ------------------------------------------------------------------
    const FAMILIES = [
        { id: "classical", name: "Classical & Score", ru: "Классика и саундтреки", color: "#d5a6bd", cx: 0.36, cy: 0.08, subs: [
            ["Neoclassical", "neoclassical|modern classical|contemporary classical|minimalism|post-minimalism|neoclassical piano|ambient classical"],
            ["Soundtrack & Epic", "epic orchestral|trailer music|cinematic|soundtrack|video game music|anime score|film score"],
            ["Early Music", "baroque|renaissance|gregorian chant|medieval|early music|harpsichord"],
            ["Romantic & Chamber", "romantic era|impressionism|chamber music|string quartet|classical piano|violin concerto"],
            ["Choral & Opera", "opera|choral|sacred music|art song|cantata"],
        ] },
        { id: "ambient", name: "Ambient & New Age", ru: "Эмбиент и нью-эйдж", color: "#6fa8dc", cx: 0.6, cy: 0.08, subs: [
            ["Dark Ambient & Drone", "dark ambient|drone|isolationism|ritual ambient|black ambient|deep drone"],
            ["Space & Cosmic", "space ambient|berlin school|cosmic synth|kosmische|progressive electronic|space music"],
            ["New Age & Healing", "new age|meditation|sound bath|healing|kankyo ongaku|environmental music|nature sounds"],
            ["Ambient Electronic", "ambient techno|ambient dub|ambient house|lowercase|microsound|glitch ambient|ambient pop"],
        ] },
        { id: "jazz", name: "Jazz", ru: "Джаз", color: "#ffd966", cx: 0.14, cy: 0.22, subs: [
            ["Classic Jazz", "swing|bebop|hard bop|cool jazz|big band|dixieland|gypsy jazz"],
            ["Spiritual & Free", "spiritual jazz|modal jazz|free jazz|avant-garde jazz|post-bop|nordic jazz"],
            ["Fusion & Nu Jazz", "jazz fusion|nu jazz|acid jazz|jazz funk|broken beat|uk jazz"],
            ["Brazil & Latin Jazz", "bossa nova|samba|mpb|latin jazz|afro-cuban jazz|tropicalia|samba jazz"],
            ["Lounge & Vocal", "lounge|exotica|vocal jazz|smooth jazz|crooner|jazz noir|cocktail jazz"],
        ] },
        { id: "chill", name: "Chill & Downtempo", ru: "Чилл и даунтемпо", color: "#76c7c0", cx: 0.82, cy: 0.25, subs: [
            ["Trip-Hop & Downtempo", "trip hop|downtempo|chill out|balearic|chillstep|electronica"],
            ["Vaporwave & Retro", "chillwave|vaporwave|future funk|mallsoft|dreampunk|glo-fi|hypnagogic pop"],
            ["Lo-Fi", "lo-fi beats|lofi hip hop|study beats|jazzhop|chillhop|lo-fi jazz"],
            ["IDM & Glitch", "idm|glitch|wonky|folktronica|indietronica|braindance"],
        ] },
        { id: "experimental", name: "Experimental", ru: "Эксперимент", color: "#a2c4c9", cx: 0.46, cy: 0.3, subs: [
            ["Sound Art", "musique concrète|sound collage|field recording|tape music|electroacoustic|sound art|plunderphonics"],
            ["Noise", "noise|harsh noise|harsh noise wall|power electronics|japanoise|noise ambient"],
            ["Industrial", "industrial|ebm|aggrotech|dark electro|power noise|martial industrial|industrial rock"],
            ["Avant-Garde", "avant-garde|outsider music|hauntology|free improvisation|zeuhl|minimal synth|deconstructed club"],
        ] },
        { id: "soul", name: "Soul, R&B & Funk", ru: "Соул, R&B и фанк", color: "#e69138", cx: 0.27, cy: 0.44, subs: [
            ["Classic Soul", "motown|northern soul|southern soul|deep soul|philly soul|chicago soul"],
            ["Funk & Disco", "funk|p-funk|boogie|disco|italo disco|nu-disco|city pop"],
            ["Modern R&B", "contemporary r&b|alternative r&b|neo soul|quiet storm|new jack swing|bedroom r&b"],
            ["Blues & Gospel", "blues|delta blues|chicago blues|electric blues|gospel|blues rock"],
        ] },
        { id: "folk", name: "Folk & Country", ru: "Фолк и кантри", color: "#93c47d", cx: 0.06, cy: 0.47, subs: [
            ["Indie Folk", "indie folk|freak folk|chamber folk|psych folk|anti-folk|singer-songwriter|stomp and holler"],
            ["Traditional", "appalachian folk|bluegrass|old-time|celtic|irish folk|sea shanty|nordic folk"],
            ["Neofolk & Dark Folk", "neofolk|dark folk|pagan folk|medieval folk|apocalyptic folk|dungeon synth"],
            ["Country", "country|outlaw country|alt-country|americana|honky tonk|country pop|red dirt"],
            ["Acoustic Guitar", "american primitivism|fingerstyle|acoustic guitar|flamenco guitar|slack key guitar"],
        ] },
        { id: "pop", name: "Pop & Synth", ru: "Поп и синты", color: "#ff7eb6", cx: 0.62, cy: 0.48, subs: [
            ["Pop", "dance pop|electropop|art pop|indie pop|k-pop|j-pop|bubblegum pop"],
            ["Synthpop & 80s", "synthpop|new romantic|eurodance|hi-nrg|sophisti-pop|eurobeat"],
            ["Hyperpop", "hyperpop|digicore|glitchcore|bubblegum bass|nightcore|pc music"],
            ["Synthwave", "synthwave|outrun|darksynth|retrowave|sovietwave|cyberpunk"],
        ] },
        { id: "club", name: "House & Techno", ru: "Хаус и техно", color: "#b48cf2", cx: 0.91, cy: 0.5, subs: [
            ["House", "deep house|tech house|chicago house|acid house|french house|lo-fi house|afro house|amapiano"],
            ["Techno", "minimal techno|dub techno|detroit techno|hard techno|industrial techno|hardgroove|acid techno"],
            ["UK Garage", "uk garage|2-step|speed garage|bassline|uk funky|future garage"],
            ["Trance", "trance|psytrance|goa trance|progressive house|hard trance|uplifting trance"],
        ] },
        { id: "bass", name: "Bass & Breaks", ru: "Басс и брейки", color: "#56c2e6", cx: 0.86, cy: 0.77, subs: [
            ["Drum & Bass", "jungle|drum and bass|liquid funk|neurofunk|jump up|atmospheric drum and bass"],
            ["Breaks", "breakcore|footwork|breakbeat|big beat|nu skool breaks|drill and bass"],
            ["Dubstep & Bass", "dubstep|brostep|riddim|future bass|wave|bass house|trap edm"],
            ["Global Club", "baile funk|gqom|jersey club|kuduro|baltimore club|ghettotech|singeli"],
            ["Hardcore & Hardstyle", "gabber|happy hardcore|hardstyle|speedcore|digital hardcore|frenchcore"],
        ] },
        { id: "indie", name: "Indie & Alternative", ru: "Инди и альтернатива", color: "#f6b26b", cx: 0.33, cy: 0.65, subs: [
            ["Shoegaze & Dream Pop", "shoegaze|dream pop|nugaze|slowcore|sadcore|ethereal wave"],
            ["Indie Rock", "indie rock|lo-fi indie|bedroom pop|jangle pop|noise pop|garage rock revival|surf rock"],
            ["Emo & Math", "midwest emo|math rock|emo|post-hardcore|screamo|emo revival"],
            ["Post-Punk & Wave", "post-punk|post-punk revival|coldwave|darkwave|new wave|gothic rock|minimal wave"],
            ["Psych & Prog", "psychedelic rock|krautrock|space rock|progressive rock|neo-psychedelia|stoner rock"],
        ] },
        { id: "rock", name: "Rock & Punk", ru: "Рок и панк", color: "#e8875f", cx: 0.44, cy: 0.85, subs: [
            ["Classic Rock", "classic rock|hard rock|glam rock|southern rock|rockabilly|british invasion"],
            ["Punk", "punk|hardcore punk|pop punk|skate punk|street punk|crust punk|oi"],
            ["Alternative", "grunge|alternative rock|britpop|nu metal|rap rock|post-grunge"],
            ["Art & Noise Rock", "noise rock|no wave|art rock|post-rock|experimental rock|dance-punk"],
        ] },
        { id: "metal", name: "Metal", ru: "Метал", color: "#e06666", cx: 0.62, cy: 0.95, subs: [
            ["Extreme Metal", "black metal|death metal|grindcore|powerviolence|war metal|brutal death metal"],
            ["Doom & Post-Metal", "atmospheric black metal|blackgaze|post-metal|doom metal|funeral doom|sludge metal|drone metal"],
            ["Heavy & Thrash", "heavy metal|thrash metal|speed metal|power metal|nwobhm|folk metal|symphonic metal"],
            ["Metalcore & Prog", "metalcore|deathcore|djent|mathcore|progressive metal|trap metal"],
        ] },
        { id: "hiphop", name: "Hip-Hop", ru: "Хип-хоп", color: "#8e7cc3", cx: 0.68, cy: 0.74, subs: [
            ["Golden Age", "boom bap|golden age hip hop|east coast hip hop|west coast hip hop|g-funk|jazz rap"],
            ["Trap & South", "trap|memphis rap|crunk|southern hip hop|drill|rage"],
            ["Underground", "abstract hip hop|drumless|experimental hip hop|horrorcore|conscious hip hop|cloud rap"],
            ["Global Rap", "grime|uk drill|uk hip hop|french rap|russian rap|german rap|brazilian trap"],
            ["Beats & Phonk", "instrumental hip hop|phonk|drift phonk|beat scene|turntablism|chopped and screwed"],
        ] },
        { id: "world", name: "World", ru: "Музыка мира", color: "#c27ba0", cx: 0.13, cy: 0.81, subs: [
            ["Africa", "afrobeat|afrobeats|highlife|zamrock|tuareg rock|ethio-jazz|soukous|gnawa"],
            ["Latin America", "cumbia|cumbia villera|chicha|salsa|reggaeton|bachata|tango|son cubano"],
            ["Asia", "enka|gamelan|dangdut|bollywood|carnatic|hindustani classical|mongolian throat singing|luk thung"],
            ["Europe & Middle East", "fado|rebetiko|anatolian rock|flamenco|klezmer|balkan brass|arabesque|chanson"],
            ["Caribbean", "reggae|dub|dancehall|ska|rocksteady|calypso|soca|roots reggae"],
        ] },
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

    // Мир карты в условных единицах; раскладка считается один раз при первом открытии.
    const WORLD_W = 2400;
    const WORLD_H = 1500;
    const GENRES = [];
    const SUBS = [];
    {
        const seen = new Set();
        for (const fam of FAMILIES) {
            fam.x = fam.cx * WORLD_W;
            fam.y = fam.cy * WORLD_H;
            fam.subGroups = [];
            fam.genres = [];
            fam.subs.forEach(([subName, list], k) => {
                const sub = { name: subName, family: fam, genres: [], x: 0, y: 0, r: 0 };
                for (const name of list.split("|")) {
                    if (seen.has(name)) continue;
                    seen.add(name);
                    const g = { name, family: fam, sub, x: 0, y: 0, w: 0 };
                    sub.genres.push(g);
                    fam.genres.push(g);
                    GENRES.push(g);
                }
                fam.subGroups.push(sub);
                SUBS.push(sub);
            });
        }
    }

    let layoutDone = false;
    function computeLayout(measure) {
        if (layoutDone) return;
        layoutDone = true;
        // 1) Поджанры — по кольцу вокруг центра семейства, жанры — подсолнухом вокруг поджанра
        for (const fam of FAMILIES) {
            const n = fam.subGroups.length;
            const ring = 70 + Math.sqrt(fam.genres.length) * 13;
            fam.subGroups.forEach((sub, k) => {
                const a = (k / n) * Math.PI * 2 + hash01(fam.id, 3) * Math.PI;
                sub.x = fam.x + Math.cos(a) * ring * 1.25;
                sub.y = fam.y + Math.sin(a) * ring;
                sub.genres.forEach((g, i) => {
                    const r = 15 * Math.sqrt(i + 0.6);
                    const ang = i * 2.39996 + hash01(g.name, 1);
                    g.x = sub.x + Math.cos(ang) * r * 1.6;
                    g.y = sub.y + Math.sin(ang) * r;
                });
            });
        }
        // 2) Расталкиваем подписи жанров (ширина в мировых единицах при масштабе ~1.15 px/ед.)
        const PX = 1.15;
        const nodes = GENRES.map((g) => {
            g.w = measure(g.name);
            return { g, w: (g.w + 14) / PX, h: 22 / PX };
        });
        for (let it = 0; it < 140; it++) {
            let moved = false;
            for (let i = 0; i < nodes.length; i++) {
                const a = nodes[i];
                for (let j = i + 1; j < nodes.length; j++) {
                    const b = nodes[j];
                    const ox = (a.w + b.w) / 2 - Math.abs(a.g.x - b.g.x);
                    if (ox <= 0) continue;
                    const oy = (a.h + b.h) / 2 - Math.abs(a.g.y - b.g.y);
                    if (oy <= 0) continue;
                    moved = true;
                    if (oy < ox) {
                        const s = (a.g.y <= b.g.y ? -1 : 1) * (oy / 2 + 0.3);
                        a.g.y += s;
                        b.g.y -= s;
                    } else {
                        const s = (a.g.x <= b.g.x ? -1 : 1) * (ox / 2 + 0.3);
                        a.g.x += s;
                        b.g.x -= s;
                    }
                }
            }
            // лёгкое притяжение к своему поджанру, чтобы облака не расползались
            for (const n of nodes) {
                n.g.x += (n.g.sub.x - n.g.x) * 0.012;
                n.g.y += (n.g.sub.y - n.g.y) * 0.012;
                n.g.x = Math.min(WORLD_W - 30, Math.max(30, n.g.x));
                n.g.y = Math.min(WORLD_H - 12, Math.max(12, n.g.y));
            }
            if (!moved) break;
        }
        // 3) Итоговые центры и радиусы облаков
        for (const sub of SUBS) {
            let sx = 0, sy = 0;
            for (const g of sub.genres) { sx += g.x; sy += g.y; }
            sub.x = sx / sub.genres.length;
            sub.y = sy / sub.genres.length;
            let r = 0;
            for (const g of sub.genres) r = Math.max(r, Math.hypot(g.x - sub.x, (g.y - sub.y) * 1.4));
            sub.r = r + 28;
        }
        for (const fam of FAMILIES) {
            let sx = 0, sy = 0;
            for (const g of fam.genres) { sx += g.x; sy += g.y; }
            fam.x = sx / fam.genres.length;
            fam.y = sy / fam.genres.length;
            let r = 0;
            for (const g of fam.genres) r = Math.max(r, Math.hypot(g.x - fam.x, g.y - fam.y));
            fam.r = r + 40;
        }
    }

    function similarGenres(g, n = 8) {
        return GENRES.filter((x) => x !== g)
            .map((x) => ({ x, d: Math.hypot(x.x - g.x, x.y - g.y) * (x.sub === g.sub ? 0.7 : x.family === g.family ? 1 : 1.8) }))
            .sort((a, b) => a.d - b.d)
            .slice(0, n)
            .map((o) => o.x);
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

    async function searchGenrePlaylists(term, limit = 10, offset = 0) {
        const key = term + "|" + limit + "|" + offset;
        if (searchCache.has(key)) return searchCache.get(key);
        const def = await getSearchPlaylistsDef();
        const resp = await Spicetify.GraphQL.Request(def, {
            searchTerm: term,
            offset,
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
        if (searchCache.size > 400) searchCache.clear();
        searchCache.set(key, out);
        return out;
    }

    // Бесконечная лента плейлистов: листаем основной запрос, затем «… mix», «best …» и т.д.
    const PAGE = 30;
    function makePager(term) {
        const queries = [term, term + " mix", "best " + term, term + " essentials", term + " radio", term + " playlist"];
        let qi = 0;
        let offset = 0;
        let done = false;
        const seen = new Set();
        return {
            get done() { return done; },
            get count() { return seen.size; },
            async next(want = 18) {
                const out = [];
                let guard = 0;
                while (!done && out.length < want && guard++ < 8) {
                    const page = await searchGenrePlaylists(queries[qi], PAGE, offset);
                    offset += PAGE;
                    let fresh = 0;
                    for (const p of page) {
                        if (seen.has(p.uri)) continue;
                        seen.add(p.uri);
                        out.push(p);
                        fresh++;
                    }
                    if (page.length < PAGE || fresh === 0 || offset >= 150) {
                        qi++;
                        offset = 0;
                        if (qi >= queries.length) done = true;
                    }
                }
                return out;
            },
        };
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
.ge-btn{background:rgba(255,255,255,.08);color:var(--spice-text,#fff);border:0;border-radius:999px;padding:6px 14px;font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap;}
.ge-btn:hover{background:rgba(255,255,255,.16);}
.ge-btn.ge-primary{background:#1ed760;color:#000;}
.ge-btn.ge-primary:hover{background:#3be477;}
#${ROW_ID} .ge-cards{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(150px,180px);gap:16px;overflow-x:auto;padding-bottom:6px;scrollbar-width:thin;}
.ge-card{background:rgba(255,255,255,.04);border-radius:8px;padding:12px;cursor:pointer;position:relative;transition:background .15s;}
.ge-card:hover{background:rgba(255,255,255,.1);}
.ge-card img,.ge-card .ge-noimg{width:100%;aspect-ratio:1;border-radius:6px;object-fit:cover;display:block;background:#282828;}
.ge-card .ge-name{margin-top:8px;font-weight:700;font-size:14px;color:var(--spice-text,#fff);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.ge-card .ge-owner{font-size:12px;color:var(--spice-subtext,#b3b3b3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.ge-card .ge-play{position:absolute;right:18px;top:calc(100% - 92px);width:40px;height:40px;border-radius:50%;border:0;background:#1ed760;color:#000;font-size:16px;cursor:pointer;opacity:0;transform:translateY(6px);transition:opacity .15s,transform .15s;}
.ge-card:hover .ge-play{opacity:1;transform:none;}
.ge-msg{color:var(--spice-subtext,#b3b3b3);font-size:14px;padding:12px 0;}
#${MAP_ID}{position:fixed;inset:0;z-index:9999;background:radial-gradient(1200px 800px at 30% 20%,#16161f,#0b0b10);display:flex;flex-direction:column;-webkit-app-region:no-drag;color:#fff;}
#${MAP_ID} button,#${MAP_ID} input{-webkit-app-region:no-drag;}
#${MAP_ID} .ge-map-top{display:flex;align-items:center;gap:10px;padding:0 160px 0 20px;min-height:56px;box-sizing:border-box;-webkit-app-region:drag;}
#${MAP_ID} .ge-map-top > *{-webkit-app-region:no-drag;}
#${MAP_ID} .ge-map-top h2{margin:0;font-size:22px;color:#fff;flex:0 0 auto;}
#${MAP_ID} .ge-search{position:relative;flex:1;max-width:340px;}
#${MAP_ID} .ge-search input{width:100%;box-sizing:border-box;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.08);border-radius:999px;padding:8px 14px;color:#fff;font-size:14px;outline:none;}
#${MAP_ID} .ge-search input:focus{border-color:rgba(255,255,255,.3);}
#${MAP_ID} .ge-sugg{position:absolute;left:0;right:0;top:calc(100% + 6px);background:#1b1c24;border:1px solid rgba(255,255,255,.1);border-radius:12px;padding:6px;z-index:5;display:none;box-shadow:0 12px 30px rgba(0,0,0,.5);}
#${MAP_ID} .ge-sugg.show{display:block;}
#${MAP_ID} .ge-sugg div{padding:7px 10px;border-radius:8px;cursor:pointer;font-size:13px;display:flex;gap:8px;align-items:center;}
#${MAP_ID} .ge-sugg div:hover,#${MAP_ID} .ge-sugg div.ge-hl{background:rgba(255,255,255,.08);}
#${MAP_ID} .ge-sugg small{color:#888;margin-left:auto;}
#${MAP_ID} .ge-dotc{width:8px;height:8px;border-radius:50%;flex:0 0 auto;}
#${MAP_ID} .ge-legend{display:flex;gap:6px;padding:4px 20px 10px;overflow-x:auto;scrollbar-width:none;}
#${MAP_ID} .ge-legend button{display:flex;align-items:center;gap:6px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.07);color:#ddd;border-radius:999px;padding:4px 11px;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;}
#${MAP_ID} .ge-legend button:hover{background:rgba(255,255,255,.12);color:#fff;}
#${MAP_ID} .ge-map-body{flex:1;display:flex;min-height:0;}
#${MAP_ID} .ge-canvas{flex:1;position:relative;overflow:hidden;cursor:grab;}
#${MAP_ID} .ge-canvas canvas{position:absolute;inset:0;width:100%;height:100%;display:block;}
#${MAP_ID} .ge-canvas.ge-drag{cursor:grabbing;}
#${MAP_ID} .ge-canvas.ge-pointer{cursor:pointer;}
#${MAP_ID} .ge-hint{position:absolute;left:12px;bottom:10px;font-size:11px;color:#666;pointer-events:none;}
#${MAP_ID} .ge-zoom{position:absolute;right:12px;bottom:12px;display:flex;flex-direction:column;gap:6px;}
#${MAP_ID} .ge-zoom button{width:34px;height:34px;border-radius:10px;border:1px solid rgba(255,255,255,.1);background:rgba(20,21,28,.85);color:#fff;font-size:16px;cursor:pointer;}
#${MAP_ID} .ge-zoom button:hover{background:rgba(40,42,54,.95);}
#${MAP_ID} .ge-level{position:absolute;left:12px;top:10px;font-size:11px;color:#777;letter-spacing:.08em;text-transform:uppercase;pointer-events:none;}
#${MAP_ID} .ge-side{width:clamp(280px,28vw,420px);flex:0 0 auto;border-left:1px solid rgba(255,255,255,.08);padding:16px 16px 24px;overflow-y:auto;overflow-x:hidden;background:rgba(10,10,14,.55);}
#${MAP_ID} .ge-crumbs{display:flex;flex-wrap:wrap;gap:4px;align-items:center;font-size:12px;color:#888;margin-bottom:8px;}
#${MAP_ID} .ge-crumbs span.ge-link{cursor:pointer;color:#bbb;}
#${MAP_ID} .ge-crumbs span.ge-link:hover{color:#fff;text-decoration:underline;}
#${MAP_ID} .ge-side h3{margin:0 0 2px;color:#fff;font-size:22px;line-height:1.2;}
#${MAP_ID} .ge-sub{font-size:12.5px;color:#999;}
#${MAP_ID} .ge-sec{margin:16px 0 8px;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#888;}
#${MAP_ID} .ge-chips{display:flex;flex-wrap:wrap;gap:6px;}
#${MAP_ID} .ge-chip{border:1px solid rgba(255,255,255,.1);background:rgba(255,255,255,.05);color:#eee;border-radius:999px;padding:4px 10px;font-size:12px;font-weight:600;cursor:pointer;}
#${MAP_ID} .ge-chip:hover{background:rgba(255,255,255,.14);}
#${MAP_ID} .ge-famcard{display:flex;align-items:center;gap:10px;padding:9px 10px;border-radius:10px;cursor:pointer;}
#${MAP_ID} .ge-famcard:hover{background:rgba(255,255,255,.06);}
#${MAP_ID} .ge-famcard b{font-size:14px;}
#${MAP_ID} .ge-famcard small{color:#888;font-size:12px;margin-left:auto;white-space:nowrap;}
#${MAP_ID} .ge-actions{display:flex;gap:8px;margin-top:12px;flex-wrap:wrap;}
#${MAP_ID} .ge-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:12px;}
#${MAP_ID} .ge-side .ge-card{min-width:0;}
#${MAP_ID} .ge-side .ge-play{top:auto;bottom:56px;}
#${MAP_ID} .ge-more{display:block;margin:14px auto 0;}
#${MAP_ID} .ge-count{font-weight:600;color:#666;margin-left:6px;letter-spacing:0;}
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
    // Карта жанров (полноэкранный оверлей, canvas)
    // ------------------------------------------------------------------
    let mapCleanup = null;

    function closeMap() {
        const m = document.getElementById(MAP_ID);
        if (m) m.remove();
        window.__sfWindowControls?.release("genremap");
        if (mapCleanup) mapCleanup();
        mapCleanup = null;
    }

    function ramp(v, a, b) {
        return Math.max(0, Math.min(1, (v - a) / (b - a)));
    }
    function hexA(hex, a) {
        const h = hex.replace("#", "");
        const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
        return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
    }

    function openMap(focusGenre) {
        closeMap();
        const fontFamily = getComputedStyle(document.body).fontFamily || "sans-serif";
        const FONT_G = `600 12px ${fontFamily}`;
        const FONT_S = `700 14px ${fontFamily}`;
        const FONT_F = `800 22px ${fontFamily}`;
        {
            const mctx = document.createElement("canvas").getContext("2d");
            mctx.font = FONT_G;
            computeLayout((t) => mctx.measureText(t).width || t.length * 6.6);
        }

        const root = el("div");
        root.id = MAP_ID;

        // --- верхняя панель
        const top = el("div", "ge-map-top");
        top.appendChild(el("h2", null, "🗺 Карта жанров"));
        const searchWrap = el("div", "ge-search");
        const search = el("input");
        search.placeholder = `Найти жанр из ${GENRES.length}…`;
        const sugg = el("div", "ge-sugg");
        searchWrap.append(search, sugg);
        const rnd = el("button", "ge-btn", "🎲 Случайный");
        const overviewBtn = el("button", "ge-btn", "🌌 Обзор");
        const close = el("button", "ge-btn", "✕ Закрыть");
        const spacer = el("span");
        spacer.style.flex = "1";
        top.append(searchWrap, rnd, overviewBtn, spacer, close);

        const legend = el("div", "ge-legend");
        for (const fam of FAMILIES) {
            const b = el("button");
            const dot = el("span", "ge-dotc");
            dot.style.background = fam.color;
            b.append(dot, document.createTextNode(fam.name));
            b.title = fam.ru;
            b.addEventListener("click", () => focusFamily(fam));
            legend.appendChild(b);
        }

        // --- холст + боковая панель
        const body = el("div", "ge-map-body");
        const wrap = el("div", "ge-canvas");
        const canvas = el("canvas");
        const levelEl = el("div", "ge-level");
        const hint = el("div", "ge-hint", "колесо — зум · перетаскивание — сдвиг · клик по облаку — приблизить · двойной клик — ближе");
        const zoomBox = el("div", "ge-zoom");
        const zin = el("button", null, "+");
        const zout = el("button", null, "−");
        const zfit = el("button", null, "⤢");
        zin.title = "Приблизить";
        zout.title = "Отдалить";
        zfit.title = "Вся карта";
        zoomBox.append(zin, zout, zfit);
        wrap.append(canvas, levelEl, hint, zoomBox);
        const side = el("div", "ge-side");
        body.append(wrap, side);
        root.append(top, legend, body);
        document.body.appendChild(root);
        window.__sfWindowControls?.acquire("genremap"); // прозрачные кнопки окна поверх карты

        const ctx = canvas.getContext("2d");
        let W = 0, H = 0, dpr = 1;
        const view = { x: WORLD_W / 2, y: WORLD_H / 2, s: 0.4 };
        let fit = 0.4;
        let selected = null;      // жанр
        let focusSub = null;      // поджанр, выбранный в панели
        let focusFam = null;      // семейство, выбранное в панели
        let hover = null;         // { kind, item }
        let query = "";
        let matches = null;       // Set жанров по поиску
        let similar = [];
        let anim = null;
        let drawQueued = false;
        let rafId = 0;
        let alive = true;

        function thresholds() {
            const G0 = Math.max(1.1, fit * 2.6);
            return {
                famOut: [fit * 1.5, fit * 2.1],
                subIn: [fit * 1.25, fit * 1.7],
                subOut: [G0 * 1.05, G0 * 1.4],
                genIn: [G0, G0 * 1.25],
                G0,
                max: Math.max(4, G0 * 3.2),
                min: fit * 0.8,
            };
        }

        function resize() {
            const r = wrap.getBoundingClientRect();
            W = Math.max(200, r.width);
            H = Math.max(200, r.height);
            dpr = Math.min(2, window.devicePixelRatio || 1);
            canvas.width = Math.round(W * dpr);
            canvas.height = Math.round(H * dpr);
            const prevFit = fit;
            fit = Math.min(W / WORLD_W, H / WORLD_H) * 0.96;
            if (view.s === prevFit || view.s < fit * 0.8) view.s = fit;
            requestDraw();
        }

        const toScreen = (x, y) => [(x - view.x) * view.s + W / 2, (y - view.y) * view.s + H / 2];
        const toWorld = (sx, sy) => [(sx - W / 2) / view.s + view.x, (sy - H / 2) / view.s + view.y];

        function clampView() {
            const T = thresholds();
            view.s = Math.min(T.max, Math.max(T.min, view.s));
            view.x = Math.min(WORLD_W + 100, Math.max(-100, view.x));
            view.y = Math.min(WORLD_H + 100, Math.max(-100, view.y));
        }

        function requestDraw() {
            if (drawQueued || !alive) return;
            drawQueued = true;
            rafId = requestAnimationFrame(() => {
                drawQueued = false;
                if (anim) stepAnim();
                draw();
                if (anim) requestDraw();
            });
        }

        function flyTo(x, y, s, ms = 650) {
            const T = thresholds();
            s = Math.min(T.max, Math.max(T.min, s));
            anim = { from: { x: view.x, y: view.y, s: view.s }, to: { x, y, s }, t0: performance.now(), ms };
            requestDraw();
        }
        function stepAnim() {
            const k = Math.min(1, (performance.now() - anim.t0) / anim.ms);
            const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
            const { from, to } = anim;
            view.s = Math.exp(Math.log(from.s) + (Math.log(to.s) - Math.log(from.s)) * e);
            view.x = from.x + (to.x - from.x) * e;
            view.y = from.y + (to.y - from.y) * e;
            if (k >= 1) anim = null;
        }

        function draw() {
            const T = thresholds();
            const s = view.s;
            const famA = 1 - ramp(s, T.famOut[0], T.famOut[1]);
            const subA = ramp(s, T.subIn[0], T.subIn[1]) * (1 - ramp(s, T.subOut[0], T.subOut[1]));
            const genA = ramp(s, T.genIn[0], T.genIn[1]);
            levelEl.textContent = genA > 0.5 ? "Жанры" : subA > 0.5 ? "Поджанры" : "Семейства жанров";

            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.clearRect(0, 0, W, H);
            const dimOthers = !!matches;

            // Облака семейств
            for (const fam of FAMILIES) {
                const [x, y] = toScreen(fam.x, fam.y);
                const r = fam.r * s * 1.15;
                if (x + r < 0 || x - r > W || y + r < 0 || y - r > H) continue;
                const a = (0.34 - 0.2 * ramp(s, T.famOut[0], T.G0 * 1.4)) * (dimOthers ? 0.5 : 1) *
                    (hover?.item === fam || focusFam === fam ? 1.5 : 1);
                const grad = ctx.createRadialGradient(x, y, r * 0.1, x, y, r);
                grad.addColorStop(0, hexA(fam.color, a));
                grad.addColorStop(0.6, hexA(fam.color, a * 0.45));
                grad.addColorStop(1, hexA(fam.color, 0));
                ctx.fillStyle = grad;
                ctx.beginPath();
                ctx.arc(x, y, r, 0, Math.PI * 2);
                ctx.fill();
            }
            // Облака поджанров
            const subCloudA = ramp(s, T.subIn[0] * 0.85, T.subIn[1]) * (1 - 0.55 * ramp(s, T.genIn[0], T.genIn[1] * 1.6));
            if (subCloudA > 0.01) {
                for (const sub of SUBS) {
                    const [x, y] = toScreen(sub.x, sub.y);
                    const r = sub.r * s;
                    if (x + r < 0 || x - r > W || y + r < 0 || y - r > H) continue;
                    const a = 0.28 * subCloudA * (hover?.item === sub || focusSub === sub ? 1.7 : 1) * (dimOthers ? 0.5 : 1);
                    const grad = ctx.createRadialGradient(x, y, r * 0.05, x, y, r);
                    grad.addColorStop(0, hexA(sub.family.color, a));
                    grad.addColorStop(1, hexA(sub.family.color, 0));
                    ctx.fillStyle = grad;
                    ctx.beginPath();
                    ctx.arc(x, y, r, 0, Math.PI * 2);
                    ctx.fill();
                }
            }

            // Связи выбранного жанра с похожими
            if (selected && similar.length) {
                const [x0, y0] = toScreen(selected.x, selected.y);
                ctx.lineWidth = 1;
                for (const g of similar) {
                    const [x1, y1] = toScreen(g.x, g.y);
                    ctx.strokeStyle = hexA(selected.family.color, 0.35);
                    ctx.beginPath();
                    ctx.moveTo(x0, y0);
                    ctx.lineTo(x1, y1);
                    ctx.stroke();
                }
            }

            // Жанры: точки на дальних уровнях, подписи вблизи
            const dotA = 1 - genA;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.font = FONT_G;
            ctx.lineJoin = "round";
            for (const g of GENRES) {
                const [x, y] = toScreen(g.x, g.y);
                if (x < -80 || x > W + 80 || y < -20 || y > H + 20) continue;
                const isMatch = matches?.has(g);
                const dim = dimOthers && !isMatch ? 0.18 : 1;
                if (dotA > 0.02 && !isMatch) {
                    ctx.fillStyle = hexA(g.family.color, (0.25 + 0.55 * dotA) * dim);
                    ctx.beginPath();
                    ctx.arc(x, y, 1.6 + s * 0.6, 0, Math.PI * 2);
                    ctx.fill();
                }
                const la = Math.max(genA, isMatch ? 1 : 0) * dim;
                if (la < 0.03) continue;
                const isSel = g === selected;
                const isHov = hover?.item === g;
                if (isSel || isHov) {
                    const w = g.w + 16;
                    ctx.fillStyle = isSel ? hexA(g.family.color, 0.95) : "rgba(255,255,255,0.12)";
                    roundRect(x - w / 2, y - 11, w, 22, 11);
                    ctx.fill();
                }
                ctx.globalAlpha = la;
                if (!isSel) {
                    ctx.lineWidth = 3;
                    ctx.strokeStyle = "rgba(10,10,14,0.85)";
                    ctx.strokeText(g.name, x, y);
                }
                ctx.fillStyle = isSel ? "#0b0b10" : isMatch ? "#ffffff" : g.family.color;
                ctx.fillText(g.name, x, y);
                ctx.globalAlpha = 1;
            }

            // Подписи поджанров
            if (subA > 0.02) {
                ctx.font = FONT_S;
                for (const sub of SUBS) {
                    const [x, y] = toScreen(sub.x, sub.y);
                    if (x < -150 || x > W + 150 || y < -30 || y > H + 30) continue;
                    const a = subA * (dimOthers ? 0.35 : 1) * (hover?.item === sub ? 1 : 0.9);
                    ctx.globalAlpha = a;
                    ctx.lineWidth = 4;
                    ctx.strokeStyle = "rgba(10,10,14,0.8)";
                    ctx.strokeText(sub.name, x, y);
                    ctx.fillStyle = hover?.item === sub ? "#fff" : sub.family.color;
                    ctx.fillText(sub.name, x, y);
                }
                ctx.globalAlpha = 1;
            }

            // Подписи семейств
            if (famA > 0.02) {
                for (const fam of FAMILIES) {
                    const [x, y] = toScreen(fam.x, fam.y);
                    if (x < -200 || x > W + 200 || y < -40 || y > H + 40) continue;
                    const a = famA * (dimOthers ? 0.35 : 1);
                    ctx.globalAlpha = a;
                    ctx.font = FONT_F;
                    ctx.lineWidth = 5;
                    ctx.strokeStyle = "rgba(10,10,14,0.75)";
                    ctx.strokeText(fam.name, x, y - 7);
                    ctx.fillStyle = hover?.item === fam ? "#fff" : fam.color;
                    ctx.fillText(fam.name, x, y - 7);
                    ctx.font = `600 12px ${fontFamily}`;
                    ctx.fillStyle = "rgba(255,255,255,0.6)";
                    ctx.fillText(`${fam.ru} · ${fam.genres.length}`, x, y + 14);
                }
                ctx.globalAlpha = 1;
            }

            // Оси
            ctx.font = `500 11px ${fontFamily}`;
            ctx.fillStyle = "rgba(255,255,255,0.28)";
            ctx.textAlign = "left";
            ctx.fillText("← акустика / органика", 12, H / 2);
            ctx.textAlign = "right";
            ctx.fillText("электроника →", W - 56, H / 2);
            ctx.textAlign = "center";
            ctx.fillText("↑ спокойное", W / 2, 34);
            ctx.fillText("↓ энергичное", W / 2, H - 12);
        }

        function roundRect(x, y, w, h, r) {
            ctx.beginPath();
            ctx.moveTo(x + r, y);
            ctx.arcTo(x + w, y, x + w, y + h, r);
            ctx.arcTo(x + w, y + h, x, y + h, r);
            ctx.arcTo(x, y + h, x, y, r);
            ctx.arcTo(x, y, x + w, y, r);
            ctx.closePath();
        }

        // Что под курсором: на ближнем уровне — жанр, на среднем — поджанр, на дальнем — семейство
        function hitTest(sx, sy) {
            const T = thresholds();
            const s = view.s;
            const genA = ramp(s, T.genIn[0], T.genIn[1]);
            const subA = ramp(s, T.subIn[0], T.subIn[1]) * (1 - ramp(s, T.subOut[0], T.subOut[1]));
            if (genA > 0.4 || matches) {
                for (const g of GENRES) {
                    if (genA <= 0.4 && !matches.has(g)) continue;
                    const [x, y] = toScreen(g.x, g.y);
                    if (Math.abs(sx - x) <= g.w / 2 + 8 && Math.abs(sy - y) <= 11) return { kind: "genre", item: g };
                }
                if (genA > 0.4) return null;
            }
            const [wx, wy] = toWorld(sx, sy);
            if (subA > 0.4) {
                let best = null, bd = Infinity;
                for (const sub of SUBS) {
                    const d = Math.hypot(wx - sub.x, wy - sub.y);
                    if (d < sub.r * 0.9 && d < bd) { bd = d; best = sub; }
                }
                return best ? { kind: "sub", item: best } : null;
            }
            let best = null, bd = Infinity;
            for (const fam of FAMILIES) {
                const d = Math.hypot(wx - fam.x, wy - fam.y);
                if (d < fam.r && d < bd) { bd = d; best = fam; }
            }
            return best ? { kind: "family", item: best } : null;
        }

        // --- боковая панель
        let feedObserver = null;
        function crumbs(parts) {
            const c = el("div", "ge-crumbs");
            parts.forEach(([label, fn], i) => {
                if (i) c.appendChild(el("span", null, "›"));
                const sp = el("span", fn ? "ge-link" : null, label);
                if (fn) sp.addEventListener("click", fn);
                c.appendChild(sp);
            });
            return c;
        }
        function chip(label, color, fn) {
            const c = el("button", "ge-chip", label);
            if (color) c.style.borderColor = hexA(color, 0.55);
            c.addEventListener("click", fn);
            return c;
        }
        function feed(term, title) {
            const box = el("div");
            const head = el("div", "ge-sec", title);
            const count = el("span", "ge-count");
            head.appendChild(count);
            const list = el("div", "ge-list");
            const more = el("button", "ge-btn ge-more", "Показать ещё");
            const status = el("div", "ge-msg", "Ищу плейлисты…");
            const sentinel = el("div");
            sentinel.style.height = "1px";
            box.append(head, list, status, more, sentinel);
            more.style.display = "none";
            const pager = makePager(term);
            let busy = false;
            let firstUri = null;
            async function load() {
                if (busy || pager.done || !box.isConnected) return;
                busy = true;
                more.disabled = true;
                status.style.display = "";
                status.textContent = "Ищу плейлисты…";
                try {
                    const items = await pager.next(list.childElementCount ? 18 : 24);
                    if (!box.isConnected) return;
                    if (!firstUri && items[0]) firstUri = items[0].uri;
                    items.forEach((p) => list.appendChild(buildCard(p)));
                    count.textContent = list.childElementCount ? `· ${list.childElementCount}` : "";
                    if (!list.childElementCount) status.textContent = "Ничего не нашлось — попробуй соседний жанр";
                    else status.style.display = "none";
                } catch (err) {
                    console.warn("[GenreExplorer] search failed:", err);
                    status.textContent = "Поиск не ответил. Попробуй ещё раз.";
                } finally {
                    busy = false;
                    more.disabled = false;
                    more.style.display = pager.done || !box.isConnected ? "none" : "";
                }
            }
            more.addEventListener("click", load);
            if (feedObserver) feedObserver.disconnect();
            if (typeof IntersectionObserver === "function") {
                feedObserver = new IntersectionObserver((entries) => {
                    if (entries.some((e) => e.isIntersecting)) load();
                }, { root: side, rootMargin: "300px" });
                feedObserver.observe(sentinel);
            }
            setTimeout(load, 0); // панель вставляется в DOM после возврата из feed()
            return { box, play: () => (firstUri ? playPlaylist(firstUri) : Spicetify.showNotification?.("Плейлисты ещё грузятся…")) };
        }

        function showOverview() {
            selected = null; focusSub = null; focusFam = null; similar = [];
            const h = el("h3", null, "Все жанры");
            const info = el("div", "ge-sub", `${FAMILIES.length} семейств · ${SUBS.length} поджанров · ${GENRES.length} жанров. Приближай карту — облака раскрываются в поджанры, а затем в отдельные жанры.`);
            const list = el("div");
            list.style.marginTop = "12px";
            for (const fam of FAMILIES) {
                const c = el("div", "ge-famcard");
                const dot = el("span", "ge-dotc");
                dot.style.background = fam.color;
                const t = el("div");
                const b = el("b", null, fam.name);
                b.style.color = fam.color;
                t.append(b, el("div", "ge-sub", fam.ru));
                c.append(dot, t, el("small", null, `${fam.subGroups.length} · ${fam.genres.length}`));
                c.addEventListener("click", () => focusFamily(fam));
                list.appendChild(c);
            }
            side.replaceChildren(h, info, list);
            side.scrollTop = 0;
            requestDraw();
        }

        function focusFamily(fam, fly = true) {
            selected = null; focusSub = null; focusFam = fam; similar = [];
            const T = thresholds();
            if (fly) flyTo(fam.x, fam.y, Math.min(T.G0 * 0.85, Math.max(fit * 1.9, Math.min(W, H) / (fam.r * 2.3))));
            const h = el("h3", null, fam.name);
            h.style.color = fam.color;
            const chips = el("div", "ge-chips");
            fam.subGroups.forEach((sub) => chips.appendChild(chip(sub.name, fam.color, () => focusSubgroup(sub))));
            const f = feed(fam.name, "Плейлисты семейства");
            const actions = el("div", "ge-actions");
            const play = el("button", "ge-btn ge-primary", "▶ Слушать");
            play.addEventListener("click", f.play);
            actions.append(play);
            side.replaceChildren(
                crumbs([["Все жанры", showOverviewFly], [fam.name]]),
                h, el("div", "ge-sub", `${fam.ru} · ${fam.subGroups.length} поджанров · ${fam.genres.length} жанров`),
                actions, el("div", "ge-sec", "Поджанры"), chips, f.box
            );
            side.scrollTop = 0;
            requestDraw();
        }

        function focusSubgroup(sub, fly = true) {
            const fam = sub.family;
            selected = null; focusSub = sub; focusFam = null; similar = [];
            const T = thresholds();
            if (fly) flyTo(sub.x, sub.y, Math.max(T.G0 * 1.35, Math.min(W, H) / (sub.r * 2.6)));
            const h = el("h3", null, sub.name);
            h.style.color = fam.color;
            const chips = el("div", "ge-chips");
            sub.genres.forEach((g) => chips.appendChild(chip(g.name, fam.color, () => selectGenre(g))));
            const f = feed(sub.name, "Плейлисты поджанра");
            const actions = el("div", "ge-actions");
            const play = el("button", "ge-btn ge-primary", "▶ Слушать");
            play.addEventListener("click", f.play);
            actions.append(play);
            side.replaceChildren(
                crumbs([["Все жанры", showOverviewFly], [fam.name, () => focusFamily(fam)], [sub.name]]),
                h, el("div", "ge-sub", `${fam.name} · ${sub.genres.length} жанров`),
                actions, el("div", "ge-sec", "Жанры"), chips, f.box
            );
            side.scrollTop = 0;
            requestDraw();
        }

        function selectGenre(g, fly = true) {
            const fam = g.family;
            selected = g; focusSub = null; focusFam = null;
            similar = similarGenres(g);
            const T = thresholds();
            if (fly) flyTo(g.x, g.y, Math.max(view.s, T.G0 * 1.6));
            const h = el("h3", null, g.name);
            h.style.color = fam.color;
            const actions = el("div", "ge-actions");
            const f = feed(g.name, "Плейлисты");
            const play = el("button", "ge-btn ge-primary", "▶ Слушать");
            play.addEventListener("click", f.play);
            const pin = el("button", "ge-btn", "📌 На главную");
            pin.addEventListener("click", () => {
                Spicetify.LocalStorage.set(STORAGE_ROW_ENABLED, "1");
                setCurrentGenre(g);
                syncRowObserver();
                scheduleEnsure();
                Spicetify.showNotification?.(`«${g.name}» закреплён на главной`);
            });
            const srch = el("button", "ge-btn", "🔎 Поиск Spotify");
            srch.addEventListener("click", () => {
                closeMap();
                Spicetify.Platform.History.push(`/search/${encodeURIComponent(g.name)}/playlists`);
            });
            actions.append(play, pin, srch);
            const sim = el("div", "ge-chips");
            similar.forEach((x) => sim.appendChild(chip(x.name, x.family.color, () => selectGenre(x))));
            side.replaceChildren(
                crumbs([["Все жанры", showOverviewFly], [fam.name, () => focusFamily(fam)], [g.sub.name, () => focusSubgroup(g.sub)], [g.name]]),
                h, el("div", "ge-sub", `${fam.ru} · ${g.sub.name}`),
                actions, el("div", "ge-sec", "Похожие жанры"), sim, f.box
            );
            side.scrollTop = 0;
            requestDraw();
        }

        function showOverviewFly() {
            flyTo(WORLD_W / 2, WORLD_H / 2, fit);
            showOverview();
        }

        // --- поиск с подсказками
        let suggItems = [];
        let suggIdx = 0;
        function updateSearch() {
            query = search.value.trim().toLowerCase();
            if (!query) {
                matches = null;
                sugg.classList.remove("show");
                requestDraw();
                return;
            }
            const found = GENRES.filter((g) => g.name.includes(query));
            const subFound = SUBS.filter((s) => s.name.toLowerCase().includes(query));
            matches = new Set(found);
            suggItems = [
                ...found.sort((a, b) => a.name.indexOf(query) - b.name.indexOf(query) || a.name.length - b.name.length).slice(0, 8).map((g) => ({ g })),
                ...subFound.slice(0, 3).map((s) => ({ s })),
            ];
            suggIdx = 0;
            sugg.replaceChildren(
                ...(suggItems.length
                    ? suggItems.map((it, i) => {
                          const row = el("div", i === 0 ? "ge-hl" : null);
                          const fam = it.g ? it.g.family : it.s.family;
                          const dot = el("span", "ge-dotc");
                          dot.style.background = fam.color;
                          row.append(dot, document.createTextNode(it.g ? it.g.name : "☁ " + it.s.name), el("small", null, fam.name));
                          row.addEventListener("mousedown", (e) => {
                              e.preventDefault();
                              pickSugg(it);
                          });
                          return row;
                      })
                    : [el("small", null, "Ничего не нашлось")])
            );
            sugg.classList.add("show");
            requestDraw();
        }
        function pickSugg(it) {
            search.value = "";
            updateSearch();
            search.blur();
            if (it.g) selectGenre(it.g);
            else focusSubgroup(it.s);
        }
        search.addEventListener("input", updateSearch);
        search.addEventListener("blur", () => setTimeout(() => sugg.classList.remove("show"), 120));
        search.addEventListener("focus", () => query && sugg.classList.add("show"));
        search.addEventListener("keydown", (e) => {
            if (e.key === "Enter" && suggItems[suggIdx]) pickSugg(suggItems[suggIdx]);
            else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                suggIdx = (suggIdx + (e.key === "ArrowDown" ? 1 : -1) + suggItems.length) % Math.max(1, suggItems.length);
                Array.from(sugg.children).forEach((c, i) => c.classList.toggle("ge-hl", i === suggIdx));
            }
        });

        // --- мышь
        let dragging = false, dragMoved = false, lastX = 0, lastY = 0;
        canvas.addEventListener("wheel", (e) => {
            e.preventDefault();
            anim = null;
            const r = canvas.getBoundingClientRect();
            const mx = e.clientX - r.left, my = e.clientY - r.top;
            const [wx, wy] = toWorld(mx, my);
            const T = thresholds();
            const next = Math.min(T.max, Math.max(T.min, view.s * Math.exp(-e.deltaY * 0.0016)));
            view.s = next;
            view.x = wx - (mx - W / 2) / next;
            view.y = wy - (my - H / 2) / next;
            clampView();
            requestDraw();
        }, { passive: false });
        canvas.addEventListener("mousedown", (e) => {
            if (e.button !== 0) return;
            dragging = true;
            dragMoved = false;
            lastX = e.clientX;
            lastY = e.clientY;
            anim = null;
        });
        const onMove = (e) => {
            if (dragging) {
                const dx = e.clientX - lastX, dy = e.clientY - lastY;
                if (Math.abs(dx) + Math.abs(dy) > 0) {
                    if (!dragMoved && Math.abs(dx) + Math.abs(dy) < 3) return;
                    dragMoved = true;
                    wrap.classList.add("ge-drag");
                    view.x -= dx / view.s;
                    view.y -= dy / view.s;
                    lastX = e.clientX;
                    lastY = e.clientY;
                    clampView();
                    requestDraw();
                }
                return;
            }
            if (e.target !== canvas) {
                if (hover) { hover = null; requestDraw(); }
                return;
            }
            const r = canvas.getBoundingClientRect();
            const h = hitTest(e.clientX - r.left, e.clientY - r.top);
            if ((h?.item || null) !== (hover?.item || null)) {
                hover = h;
                wrap.classList.toggle("ge-pointer", !!h);
                canvas.title = h ? (h.kind === "family" ? `${h.item.name} — ${h.item.ru}` : h.item.name) : "";
                requestDraw();
            }
        };
        const onUp = (e) => {
            if (!dragging) return;
            dragging = false;
            wrap.classList.remove("ge-drag");
            if (dragMoved || e.target !== canvas) return;
            const r = canvas.getBoundingClientRect();
            const h = hitTest(e.clientX - r.left, e.clientY - r.top);
            if (!h) return;
            if (h.kind === "family") focusFamily(h.item);
            else if (h.kind === "sub") focusSubgroup(h.item);
            else selectGenre(h.item, view.s < thresholds().G0 * 1.2);
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
        canvas.addEventListener("dblclick", (e) => {
            const r = canvas.getBoundingClientRect();
            const [wx, wy] = toWorld(e.clientX - r.left, e.clientY - r.top);
            flyTo(wx, wy, view.s * 2, 400);
        });
        zin.addEventListener("click", () => flyTo(view.x, view.y, view.s * 1.6, 300));
        zout.addEventListener("click", () => flyTo(view.x, view.y, view.s / 1.6, 300));
        zfit.addEventListener("click", showOverviewFly);
        overviewBtn.addEventListener("click", showOverviewFly);
        rnd.addEventListener("click", () => selectGenre(randomGenre(selected?.name)));
        close.addEventListener("click", closeMap);
        const escHandler = (e) => {
            if (e.key !== "Escape") return;
            if (document.activeElement === search && search.value) {
                search.value = "";
                updateSearch();
                return;
            }
            closeMap();
        };
        document.addEventListener("keydown", escHandler);

        const ro = typeof ResizeObserver === "function" ? new ResizeObserver(resize) : null;
        if (ro) ro.observe(wrap);
        else window.addEventListener("resize", resize);

        mapCleanup = () => {
            alive = false;
            cancelAnimationFrame(rafId);
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            window.removeEventListener("resize", resize);
            document.removeEventListener("keydown", escHandler);
            if (ro) ro.disconnect();
            if (feedObserver) feedObserver.disconnect();
        };

        resize();
        view.s = fit;
        const g0 = findGenre(focusGenre || "");
        if (g0) {
            showOverview();
            selectGenre(g0, false);
            setTimeout(() => alive && flyTo(g0.x, g0.y, thresholds().G0 * 1.6, 900), 250);
        } else {
            showOverview();
        }
        requestDraw();
        search.focus();
        window.__genreExplorer._map = { view, thresholds, selectGenre, focusFamily, focusSubgroup, hitTest, toScreen };
    }

    // Отдельная кнопка в верхней панели Spotify — открывает обзор облаков
    try {
        if (Spicetify.Topbar?.Button) {
            new Spicetify.Topbar.Button(
                "🗺 Карта жанров",
                ICON_MAP_SVG,
                () => openMap(),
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
            syncRowObserver();
            if (next === "1") {
                scheduleEnsure();
                Spicetify.showNotification?.("Строка нишевых жанров включена на главной");
            } else {
                removeRowIfPresent();
                Spicetify.showNotification?.("Строка нишевых жанров скрыта");
            }
        }).register();
    } catch (_) {}

    window.__genreExplorer = { openMap, closeMap, genres: GENRES.length, families: FAMILIES.length, subgenres: SUBS.length };
})();

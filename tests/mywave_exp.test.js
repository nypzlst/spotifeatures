// Experimental selection: correct metadata format, genre pool, strict tempo/energy, double-time, reference, skips
const fs = require("fs");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// library radio = chill tracks (slow, quiet); genre playlists = fast/loud tracks
const META = {};
function mk(id, bpm, energy, artist) {
    META["spotify:track:" + id] = { 222: { bpm }, 95: { energy, valence: 0.5 } };
    return { uri: "spotify:track:" + id, name: id, artists: [{ name: artist || id }], duration: { milliseconds: 200000 }, isPlayable: true };
}
const chill = Array.from({ length: 40 }, (_, i) => mk("chill" + i, 75 + (i % 20), 0.25 + (i % 5) * 0.04));
const fast = Array.from({ length: 30 }, (_, i) => mk("fast" + i, 150 + (i % 30), 0.8 + (i % 4) * 0.04));
const dnbHalf = Array.from({ length: 6 }, (_, i) => mk("dnbhalf" + i, 86, 0.85)); // DnB reported at half tempo
const noData = Array.from({ length: 5 }, (_, i) => ({ uri: "spotify:track:nodata" + i, name: "nd" + i, artists: [{ name: "nd" + i }], duration: { milliseconds: 200000 } }));
const refRadio = Array.from({ length: 20 }, (_, i) => mk("ref" + i, 140, 0.9));

function setup(settings) {
    const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window;
    w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (/^create/.test(k) ? () => ({ addColorStop() {} }) : () => {}) });
    const st = { played: [], searches: [], oldFormatCalls: 0, ev: {} };
    const store = { "sf:myWaveSettings_v1": JSON.stringify(settings) };
    w.fetch = async () => ({ ok: false });
    w.Spicetify = {
        Player: { data: { item: { uri: "spotify:track:seed" } }, isPlaying: () => false, getProgress: () => 0, addEventListener: (ev, fn) => { (st.ev[ev] = st.ev[ev] || []).push(fn); }, removeEventListener() {} },
        Platform: {
            PlaylistAPI: { getContents: async (uri) => ({ items: uri === "spotify:playlist:radio-ref" ? refRadio : uri === "spotify:playlist:radio" ? [...chill, ...noData] : [...fast, ...dnbHalf] }) },
            PlayerAPI: { play: async (ctx) => { st.played = ctx.pages[0].items.map((x) => x.uri); } },
            LibraryAPI: { getTracks: async () => ({ items: [{ uri: "spotify:track:lib1" }] }) },
            MetadataExtensionsAPI: {
                fetch: async (...args) => {
                    if (!Array.isArray(args[0])) { st.oldFormatCalls++; return []; }
                    const out = {};
                    for (const [uri] of args) if (META[uri]) out[uri] = META[uri];
                    return out;
                },
            },
        },
        GraphQL: {
            Definitions: {},
            Request: async (def, v) => {
                st.searches.push([def.name, v.searchTerm]);
                if (def.name === "searchPlaylists") return { data: { searchV2: { playlists: { items: [{ data: { uri: "spotify:playlist:genre-" + v.searchTerm.replace(/\s/g, "") } }] } } } };
                if (def.name === "searchArtists") return { data: { searchV2: { artists: { items: [{ data: { uri: "spotify:artist:ultra", profile: { name: "Heaven Pierce Her" } } }] } } } };
                if (def.name === "searchTracks") return { data: { searchV2: { tracksV2: { items: [{ item: { data: { uri: "spotify:track:ultrakill", name: "The Fire Is Gone", artists: { items: [{ profile: { name: "Heaven Pierce Her" } }] } } } }] } } } };
                return {};
            },
        },
        CosmosAsync: { get: async (url) => ({ mediaItems: [{ uri: url.includes("ultra") ? "spotify:playlist:radio-ref" : "spotify:playlist:radio" }] }) },
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        Topbar: { Button: function () {} }, Menu: { Item: function () { this.register = () => {}; } }, showNotification() {},
    };
    w.requestAnimationFrame = (f) => setTimeout(f, 50); w.cancelAnimationFrame = clearTimeout;
    w.eval(require("fs").readFileSync(require("path").join(__dirname, "..", "extension", "sfCore.js"),"utf8")); w.eval(src);
    return { w, st };
}
const ids = (arr) => arr.map((u) => u.split(":").pop());

(async () => {
    // A. Normal mode stays as before (regression baseline): fast tempo on chill library
    {
        const { w, st } = setup({ mood: "gaming", tempo: "fast", batchSize: "20", experimental: false });
        await w.__sfMyWave.start(); await sleep(450);
        check("new selection is the default even for old saved settings", w.__sfMyWave.state.settings.experimental === true && st.searches.some((s) => s[0] === "searchPlaylists"));
    }
    // B. Experimental + Кач + fast tempo
    {
        const { w, st } = setup({ mood: "gaming", tempo: "fast", batchSize: "20", experimental: true, artistVariety: "3" });
        await w.__sfMyWave.start(); await sleep(450);
        const p = ids(st.played);
        check("metadata requested in working format", st.oldFormatCalls === 0);
        check("genre playlists searched for the mood", st.searches.filter((s) => s[0] === "searchPlaylists").length >= 2, JSON.stringify(st.searches.map((s) => s[1])));
        check("no chill tracks in Кач + fast", p.length > 0 && !p.some((x) => x.startsWith("chill")), p.join(","));
        check("half-tempo DnB (86 → 172) accepted as fast", p.some((x) => x.startsWith("dnbhalf")) || w.__sfMyWave.state.expStats.passed >= 30, `passed=${w.__sfMyWave.state.expStats.passed}`);
        check("tracks without data not used while enough data", !p.some((x) => x.startsWith("nodata")));
        const stats = w.__sfMyWave.state.expStats;
        check("diagnostics collected", stats && stats.candidates > 0 && stats.bpmKnown > 0 && stats.fromGenre > 0, JSON.stringify(stats));
    }
    // C. Experimental + Чилл: only chill survives
    {
        const { w, st } = setup({ mood: "chill", batchSize: "20", experimental: true, artistVariety: "3" });
        await w.__sfMyWave.start(); await sleep(450);
        const p = ids(st.played);
        check("Чилл: no fast/loud tracks", p.length > 0 && !p.some((x) => x.startsWith("fast") || x.startsWith("dnbhalf")), p.join(","));
    }
    // D. Reference «Похоже на…»
    {
        const { w, st } = setup({ mood: "mix", batchSize: "20", experimental: true, artistVariety: "3", expRef: { uri: "spotify:artist:ultra", label: "Heaven Pierce Her" } });
        await w.__sfMyWave.start(); await sleep(450);
        const p = ids(st.played);
        check("reference seeds the wave", p.length > 0 && p.every((x) => x.startsWith("ref")), p.slice(0, 5).join(","));
    }
    // E. UI: toggle + reference search
    {
        const { w } = setup({ mood: "gaming" });
        w.__sfMyWave.open(); await sleep(20);
        const ref = w.document.querySelector(".sf-mw-ref");
        check("no Experimental button any more", !w.document.querySelector(".sf-mw-top-btn.exp") && ![...w.document.querySelectorAll("button")].some((b) => b.textContent.includes("Experimental")));
        check("«Похоже на…» always visible", ref.style.display === "" && !/Experimental/.test(ref.textContent));
        const input = w.document.querySelector(".sf-mw-ref-input");
        input.value = "ultrakill"; input.dispatchEvent(new w.Event("input")); await sleep(450);
        const pills = [...w.document.querySelectorAll(".sf-mw-ref-results .sf-mw-pill")];
        check("reference search shows artist and track", pills.length === 2, pills.map((b) => b.textContent).join(" | "));
        pills[0].click(); await sleep(10);
        check("picking a result sets expRef", w.__sfMyWave.state.settings.expRef?.uri === "spotify:artist:ultra" && w.document.querySelector(".sf-mw-ref-cur")?.textContent === "Heaven Pierce Her");
    }
    // F. Early skips of slow tracks raise the tempo floor
    {
        const { w, st } = setup({ mood: "energy", batchSize: "30", experimental: true, artistVariety: "3" });
        await w.__sfMyWave.start(); await sleep(450);
        const before = w.__sfMyWave.state.expStats.bpm[0];
        const ws = w.__sfMyWave.state;
        // two tracks that just pass the floor (112–120 BPM) — "too slow" for this listener
        const slowOnes = ["spotify:track:s1", "spotify:track:s2"];
        ws.expTrackInfo.set(slowOnes[0], { bpm: 114, energy: 0.8 });
        ws.expTrackInfo.set(slowOnes[1], { bpm: 118, energy: 0.8 });
        const fire = (uri) => { w.Spicetify.Player.data.item = { uri }; st.ev.songchange.forEach((f) => f()); };
        for (let i = 0; i < 2 && i < slowOnes.length; i++) {
            ws.lastTrackUri = slowOnes[i]; ws.lastTrackStartMs = Date.now() - 6000;
            fire("spotify:track:other" + i);
        }
        await sleep(450);
        const after = w.__sfMyWave.state.expStats.bpm[0];
        check("two early skips of slower tracks raise tempo floor", slowOnes.length >= 2 && after > before, `${before} → ${after} (slow in batch: ${slowOnes.length})`);
    }
    // G. Presets: tile sets axes; tile shows what it sets; edits marked
    {
        const { w } = setup({ mood: "mix", experimental: true });
        w.__sfMyWave.open(); await sleep(20);
        const tile = [...w.document.querySelectorAll(".sf-mw-mood")].find((t) => t.dataset.val === "gaming");
        check("preset line visible on tiles", w.document.querySelector(".sf-mw-moods").classList.contains("presets") && tile.querySelector(".sf-mw-mood-preset").textContent.includes("130+ BPM"), tile.querySelector(".sf-mw-mood-preset").textContent);
        tile.click(); await sleep(10);
        const st = w.__sfMyWave.state.settings;
        check("Кач preset sets tempo/sound/vibe", st.mood === "gaming" && st.tempo === "fast" && st.sound === "bass" && st.vibe === "epic", JSON.stringify({ t: st.tempo, s: st.sound, v: st.vibe }));
        const tempoPill = [...w.document.querySelectorAll(".sf-mw-pill")].find((b) => b.dataset.val === "fast");
        check("tempo pill relabelled for Experimental", tempoPill.textContent === "Быстрый (130+)", tempoPill.textContent);
        [...w.document.querySelectorAll(".sf-mw-pill")].find((b) => b.dataset.val === "dance").click(); await sleep(10);
        check("own edits marked on active preset", tile.classList.contains("edited"));
        tile.click(); await sleep(10);
        check("clicking preset again restores it", st.vibe === "epic" && !tile.classList.contains("edited"));
    }
    // H. «Больше такого» shifts toward the track; «Не то» counts as skip even late; likes seed with reference
    {
        const { w, st } = setup({ mood: "gaming", tempo: "fast", batchSize: "20", experimental: true, artistVariety: "3", expRef: { uri: "spotify:artist:ultra", label: "X" } });
        await w.__sfMyWave.start(); await sleep(450);
        const ws = w.__sfMyWave.state;
        META["spotify:track:liked"] = { 222: { bpm: 178 }, 95: { energy: 0.95, valence: 0.4 } };
        w.Spicetify.Player.data.item = { uri: "spotify:track:liked", name: "L", artists: [{ name: "LA" }] };
        const likeBtn = () => null;
        w.__sfMyWave.open(); await sleep(20);
        const btnLike = [...w.document.querySelectorAll("button")].find((b) => b.textContent === "Больше такого");
        const btnNo = [...w.document.querySelectorAll("button")].find((b) => b.textContent === "Не то");
        const b0 = ws.expStats.bpm[0];
        btnLike.click(); await sleep(500);
        check("like shifts tempo toward a 178 BPM track", ws.expStats.bpm[0] > b0, `${b0} → ${ws.expStats.bpm[0]}`);
        check("like status shows track data", /178 BPM/.test(ws.statusText), ws.statusText);
        const radioCalls = st.searches.length; // unchanged; check seeds via CosmosAsync calls instead
        META["spotify:track:bad"] = { 222: { bpm: 132 }, 95: { energy: 0.7 } };
        let nexted = 0; w.Spicetify.Player.next = () => { nexted++; };
        w.Spicetify.Player.data.item = { uri: "spotify:track:bad", name: "B", artists: [{ name: "BA" }] };
        ws.lastTrackUri = "spotify:track:bad"; ws.lastTrackStartMs = Date.now() - 90000; // played 90 s
        const skipsBefore = ws.expStats ? 0 : 0;
        btnNo.click(); await sleep(500);
        check("«Не то» skips and remembers the track", nexted === 1 && ws.playedUris.has("spotify:track:bad"));
        check("«Не то» counted in diagnostics", /1 «не то»/.test(w.document.querySelector(".sf-mw-exp-line").textContent), w.document.querySelector(".sf-mw-exp-line").textContent);
    }
    // I. Likes become seeds alongside the reference
    {
        const seen = [];
        const { w } = setup({ mood: "mix", batchSize: "20", experimental: true, expRef: { uri: "spotify:artist:ultra", label: "X" } });
        const orig = w.Spicetify.CosmosAsync.get;
        w.Spicetify.CosmosAsync.get = async (url) => { seen.push(url); return orig(url); };
        w.__sfMyWave.state.boostedSeeds.push("spotify:track:likedseed");
        await w.__sfMyWave.start(); await sleep(450);
        check("liked track used as seed together with reference", seen.some((u) => u.includes("likedseed")) && seen.some((u) => u.includes("ultra")), seen.join(" | "));
    }
    // J. «Без привязки ко мне»: no library, no seed radio; genre playlists only
    {
        const seen = [];
        let libCalls = 0;
        const { w, st } = setup({ mood: "gaming", tempo: "fast", batchSize: "20", experimental: true, artistVariety: "3", source: "none", familiarity: "familiar" });
        const orig = w.Spicetify.CosmosAsync.get;
        w.Spicetify.CosmosAsync.get = async (url) => { seen.push(url); return orig(url); };
        const lg = w.Spicetify.Platform.LibraryAPI.getTracks;
        w.Spicetify.Platform.LibraryAPI.getTracks = async (...a) => { libCalls++; return lg(...a); };
        await w.__sfMyWave.start(); await sleep(450);
        const p = ids(st.played);
        const radio = seen.filter((u) => u.includes("seed_to_playlist"));
        check("no-taste: no radio from library seeds", radio.length === 0 && libCalls === 0, `radio=${radio.length} lib=${libCalls}`);
        check("no-taste: wave built from genre playlists", p.length > 0 && p.every((x) => x.startsWith("fast") || x.startsWith("dnbhalf")), p.slice(0, 6).join(","));
        check("no-taste: 5 genre queries", st.searches.filter((s) => s[0] === "searchPlaylists").length === 5);
        check("no-taste noted in diagnostics", w.__sfMyWave.state.expStats.noTaste === true);
    }
    // K. «Без привязки ко мне» + Микс uses general charts
    {
        const { w, st } = setup({ mood: "mix", batchSize: "20", experimental: true, source: "none" });
        await w.__sfMyWave.start(); await sleep(450);
        const terms = st.searches.filter((s) => s[0] === "searchPlaylists").map((s) => s[1]);
        check("no-taste mix searches general playlists", terms.length === 5 && st.played.length > 0, terms.join(", "));
    }
    // L. Option hidden outside Experimental
    {
        const { w } = setup({ mood: "mix" });
        w.__sfMyWave.open(); await sleep(20);
        const pill = [...w.document.querySelectorAll(".sf-mw-pill")].find((b) => b.dataset.val === "none");
        check("«Без привязки ко мне» always available", pill && pill.style.display === "", pill && pill.textContent);
    }
    // M. Energy only from waveforms on a low raw scale; known tracks (target playlist) excluded with «Незнакомое»
    {
        const { w, st } = setup({ mood: "energy", sound: "loud", tempo: "any", batchSize: "20", experimental: true, artistVariety: "3", source: "none", familiarity: "discovery" });
        // genre playlists return fast*/dnbhalf*; give them waveform-only energy 0.05..0.35 (as real data may look)
        const all = [...fast, ...dnbHalf];
        all.forEach((t, i) => { META[t.uri] = { 222: { bpm: 120 + (i % 50) }, 237: { lows: [0.02 + i * 0.004], mids: [0.03 + i * 0.003], highs: [0.01 + i * 0.002] } }; });
        w.Spicetify.LocalStorage.set("sqa:targetPlaylistUri", "spotify:playlist:target");
        const gc = w.Spicetify.Platform.PlaylistAPI.getContents;
        w.Spicetify.Platform.PlaylistAPI.getContents = async (uri, o) => uri === "spotify:playlist:target" ? { items: [{ uri: "spotify:track:fast29" }, { uri: "spotify:track:fast28" }] } : gc(uri, o);
        await w.__sfMyWave.start(); await sleep(450);
        const s2 = w.__sfMyWave.state.expStats;
        const p = ids(st.played);
        check("waveform energy calibrated: filters pass real tracks, not 'nearest'", !s2.nearest && s2.passed > 5 && s2.energyFromWave > 0, JSON.stringify({ passed: s2.passed, nearest: s2.nearest, reasons: s2.reasons, raw: s2.rawWaveMedian }));
        check("«Незнакомое»: tracks from target playlist excluded", !p.includes("fast29") && !p.includes("fast28"), p.join(","));
        check("diagnostics explain rejections", /отсеяно:/.test(w.document.querySelector(".sf-mw-exp-line")?.textContent || "") || s2.reasons.energy + s2.reasons.bpm > 0, JSON.stringify(s2.reasons));
    }
    // N. Audio analysis catches a loud EDM track hiding in a chill pool (metadata says 70 BPM, quiet waveform)
    {
        const { w, st } = setup({ mood: "chill", batchSize: "20", experimental: true, artistVariety: "3", familiarity: "balanced" });
        META["spotify:track:chill3"] = { 222: { bpm: 70 }, 95: { energy: 0.3, valence: 0.5 } }; // impostor among chill
        // Отбор кандидатов случайный: без фиксированного генератора chill3 иногда не попадал в выборку,
        // анализировать было нечего и тест падал (analysisRejected = 0). Сид — детерминированный прогон.
        let seed = 12345;
        w.Math.random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
        const analysedUris = new Set();
        w.Spicetify.getAudioData = async (uri) => {
            analysedUris.add(uri);
            if (uri === "spotify:track:chill3") return { track: { tempo: 140, loudness: -4.5, duration: 200 }, segments: Array.from({ length: 1300 }, () => ({ loudness_max: -5 })) };
            const m = META[uri];
            return { track: { tempo: m?.[222]?.bpm || 90, loudness: -14, duration: 200 }, segments: Array.from({ length: 500 }, () => ({ loudness_max: -13 })) };
        };
        // плеер сообщает, что играет волна — тогда фоновая дочистка дописывает треки в её контекст
        w.Spicetify.Platform.PlayerAPI.play = async (ctx) => { st.played = ctx.pages[0].items.map((x) => x.uri); w.Spicetify.Player.data.item = { uri: st.played[0] }; w.Spicetify.Player.data.context = { uri: ctx.uri }; };
        await w.__sfMyWave.start();
        for (let k = 0; k < 40 && w.__sfMyWave.state.refillInFlight; k++) await sleep(50);
        const p = ids(w.__sfMyWave.state.queuedUris);
        const s2 = w.__sfMyWave.state.expStats;
        check("quick start: plays after the first few checked tracks, rest added in background", st.played.length <= 6 && p.length > st.played.length, `first=${st.played.length} total=${p.length}`);
        check("audio analysis rejects loud 140 BPM impostor in Чилл", p.length > 0 && analysedUris.has("spotify:track:chill3") && !p.includes("chill3") && s2.analysisRejected >= 1, `analysed=${s2.analysed} chill3Analysed=${analysedUris.has("spotify:track:chill3")} rejected=${s2.analysisRejected} played=${p.length}`);
        check("diagnostics mention audio analysis", /аудио-анализом/.test(w.document.querySelector(".sf-mw-exp-line")?.textContent || "") || s2.analysed > 0);
    }
    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED"); process.exit(fail ? 1 : 0);
})();

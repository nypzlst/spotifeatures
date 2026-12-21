// «Только оригиналы» отсеивает хардтек и жанровые пересборки; «1 трек артиста» держится между подкачками и с фитами
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function world(makeRound) {
    const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window;
    w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (/^create/.test(k) ? () => ({ addColorStop() {} }) : () => {}) });
    const P = { ctx: [], idx: 0, ctxUri: "", plays: 0, listeners: [] };
    const artistsOf = new Map();
    let round = 0;
    const setCur = (uri) => { w.Spicetify.Player.data.item = { uri, name: uri, artists: [{ name: uri }] }; w.Spicetify.Player.data.context = { uri: P.ctxUri }; P.listeners.forEach((f) => f()); };
    const store = {};
    w.Spicetify = {
        Player: {
            data: { item: null, context: { uri: "" } }, isPlaying: () => true, getProgress: () => 1000, getDuration: () => 200000,
            addEventListener: (ev, f) => { if (ev === "songchange") P.listeners.push(f); }, removeEventListener() {},
            next: () => { P.idx++; setCur(P.ctx[P.idx]); }, back: () => { P.idx = Math.max(0, P.idx - 1); setCur(P.ctx[P.idx]); },
            playUri: async () => {},
        },
        Platform: {
            PlaylistAPI: { getContents: async () => { const items = makeRound(round++); for (const t of items) artistsOf.set(t.uri, t.artists.map((a) => a.name)); return { items }; } },
            PlayerAPI: { play: async (ctx, _o, opts) => { P.plays++; P.ctx = ctx.pages[0].items.map((x) => x.uri); P.idx = opts.skipTo.index; P.ctxUri = ctx.uri; setCur(P.ctx[P.idx]); } },
            LibraryAPI: { getTracks: async () => ({ items: [{ uri: "spotify:track:lib1" }] }) },
        },
        CosmosAsync: { get: async () => ({ mediaItems: [{ uri: "spotify:playlist:radio" }] }) },
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        Topbar: { Button: function () {} }, Menu: { Item: function () { this.register = () => {}; } }, showNotification() {},
    };
    w.requestAnimationFrame = (f) => setTimeout(f, 50); w.cancelAnimationFrame = clearTimeout;
    w.eval(fs.readFileSync(path.join(__dirname, "..", "extension", "sfCore.js"), "utf8")); w.eval(src);
    return { w, P, store, artistsOf };
}
const mk = (uri, name, artists) => ({ uri: "spotify:track:" + uri, name, artists: artists.map((name) => ({ name })), duration: { milliseconds: 200000 }, isPlayable: true });

(async () => {
    // 1. «Только оригиналы»
    {
        const bad = [
            mk("b1", "Numb (Hardtek)", ["Linkin Park"]), mk("b2", "Numb - Hardtekk Remix", ["DJ X"]), mk("b3", "Faded (Hardstyle)", ["Alan Walker"]),
            mk("b4", "Believer - Techno Version", ["Imagine Dragons"]), mk("b5", "Sweater Weather [Phonk]", ["The Neighbourhood"]),
            mk("b6", "Toxic", ["HARDTEK SQUAD"]), mk("b7", "Wake Me Up (Tekk Edit)", ["Avicii fan"]), mk("b8", "Gangsta's Paradise (VIP)", ["Coolio"]),
            mk("b9", "Song (Sped Up)", ["S"]), mk("b10", "Song - Live", ["L"]),
        ];
        const good = [
            mk("g1", "Flip the Switch", ["Artist G1"]), mk("g2", "House of Memories", ["Panic! At The Disco"]), mk("g3", "Levels - Radio Edit", ["Avicii"]),
            mk("g4", "Hardcore Romance", ["Artist G4"]), mk("g5", "Techno Is My Life", ["Artist G5"]), mk("g6", "Drill Sergeant", ["Artist G6"]),
            mk("g7", "Strobe (Original Mix)", ["deadmau5"]), mk("g8", "Plain Song", ["Artist G8"]),
        ];
        const { w, store } = world(() => bad.concat(good));
        Object.assign(w.__sfMyWave.state.settings, { batchSize: "20", artistVariety: "3", versions: "original" });
        await w.__sfMyWave.start(); await sleep(400);
        for (let k = 0; k < 40 && w.__sfMyWave.state.refillInFlight; k++) await sleep(50);
        const q = new Set(w.__sfMyWave.state.queuedUris);
        const leaked = bad.filter((t) => q.has(t.uri)).map((t) => t.name);
        check("originals only: hardtek / hardstyle / techno / phonk / tekk / VIP versions dropped", leaked.length === 0, leaked.join(" · "));
        const lost = good.filter((t) => !q.has(t.uri)).map((t) => t.name);
        check("originals only: ordinary titles kept (Flip, House of…, Radio Edit, Original Mix…)", lost.length === 0, lost.join(" · "));
    }
    // 2. «1 трек артиста» — между подкачками и с фитами
    {
        const ARTISTS = 60;
        const { w, P, store, artistsOf } = world((r) => Array.from({ length: 30 }, (_, i) => {
            const a = `Artist ${(i + r * 20) % ARTISTS}`;
            // каждый пятый — фит с артистом, который уже был в прошлом раунде
            const feat = i % 5 === 0 ? [`Artist ${(i + r * 20 + 45) % ARTISTS}`] : [];
            return mk(`r${r}_${i}`, `Song ${r}_${i}`, [a, ...feat]);
        }));
        Object.assign(w.__sfMyWave.state.settings, { batchSize: "20", artistVariety: "1" });
        await w.__sfMyWave.start(); await sleep(400);
        const ws = w.__sfMyWave.state;
        for (let k = 0; k < 40 && ws.refillInFlight; k++) await sleep(50);
        const firstLen = P.ctx.length;
        // доигрываем почти до конца — волна подкачивает новые треки
        while (P.idx < P.ctx.length - 4) { w.Spicetify.Player.next(); await sleep(5); }
        for (let k = 0; k < 40 && ws.refillInFlight; k++) await sleep(50);
        w.Spicetify.Player.next(); await sleep(1000);
        check("refill appended new tracks", P.ctx.length > firstLen || ws.pendingUris.length > 0, `ctx ${firstLen}→${P.ctx.length}, pending ${ws.pendingUris.length}`);
        const all = P.ctx.concat(ws.pendingUris);
        const window = all.slice(Math.max(0, P.idx - 15));
        const counts = new Map();
        for (const u of window) for (const a of artistsOf.get(u) || []) counts.set(a, (counts.get(a) || 0) + 1);
        const dup = [...counts].filter(([, c]) => c > 1).map(([a, c]) => `${a}×${c}`);
        check("artist variety 1: no artist twice around the current track (incl. features, across refills)", dup.length === 0, dup.join(", "));
        // «Больше такого» — свежая подборка не повторяет артистов из недавней истории
        w.__sfMyWave.open(); await sleep(20);
        const hist = P.ctx.slice(Math.max(0, P.idx - 15), P.idx + 1);
        [...w.document.querySelectorAll("button")].find((b) => b.textContent === "Больше такого").click();
        await sleep(500);
        const fresh = ws.pendingReplace ? ws.pendingReplace.uris : [];
        const histArtists = new Set(hist.flatMap((u) => artistsOf.get(u) || []));
        const rep = fresh.filter((u) => (artistsOf.get(u) || []).some((a) => histArtists.has(a)));
        check("soft reload: fresh pick skips artists just played", fresh.length > 0 && rep.length === 0, `fresh=${fresh.length} repeats=${rep.length}`);
    }
    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED"); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

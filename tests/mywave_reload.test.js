// «Больше такого» / «Не то»: мягкая перестройка волны — треки впереди заменяются свежей подборкой
const fs = require("fs");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mkTracks(prefix, n) {
    return Array.from({ length: n }, (_, i) => ({ uri: `spotify:track:${prefix}${i}`, name: prefix + i, artists: [{ name: prefix + i }], duration: { milliseconds: 200000 }, isPlayable: true }));
}
let radioRound = 0;
const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", pretendToBeVisual: true });
const w = dom.window;
w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (/^create/.test(k) ? () => ({ addColorStop() {} }) : () => {}) });
// Mock player: a context list + index, Spotify-like queue (queued items are not in "back" history)
const P = { ctx: [], idx: 0, ctxUri: "", queue: [], playing: null, plays: [], listeners: [] };
const emit = () => P.listeners.forEach((f) => f());
const setCur = (uri) => { w.Spicetify.Player.data.item = { uri, name: uri, artists: [{ name: uri }] }; w.Spicetify.Player.data.context = { uri: P.ctxUri }; emit(); };
const store = {};
w.Spicetify = {
    Player: {
        data: { item: null, context: { uri: "" } }, isPlaying: () => true, getProgress: () => 1000, getDuration: () => 200000,
        addEventListener: (ev, f) => { if (ev === "songchange") P.listeners.push(f); }, removeEventListener() {},
        next: () => { if (P.queue.length) { P.playing = "queue"; setCur(P.queue.shift()); } else { P.playing = "ctx"; P.idx++; setCur(P.ctx[P.idx]); } },
        back: () => { if (P.playing === "queue") { P.playing = "ctx"; setCur(P.ctx[P.idx]); } else { P.idx = Math.max(0, P.idx - 1); setCur(P.ctx[P.idx]); } },
        playUri: async () => {},
    },
    Platform: {
        PlaylistAPI: { getContents: async () => ({ items: mkTracks("r" + radioRound++ + "_", 40) }) },
        PlayerAPI: {
            play: async (ctx, _o, opts) => { P.plays.push(opts); P.ctx = ctx.pages[0].items.map((x) => x.uri); P.idx = opts.skipTo.index; P.ctxUri = ctx.uri; P.playing = "ctx"; setCur(P.ctx[P.idx]); },
            addToQueue: async (items) => { P.queue.push(...items.map((x) => x.uri)); },
        },
        LibraryAPI: { getTracks: async () => ({ items: [{ uri: "spotify:track:lib1" }] }) },
    },
    CosmosAsync: { get: async () => ({ mediaItems: [{ uri: "spotify:playlist:radio" }] }) },
    LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
    Topbar: { Button: function () {} }, Menu: { Item: function () { this.register = () => {}; } }, showNotification() {},
};
w.requestAnimationFrame = (f) => setTimeout(f, 50); w.cancelAnimationFrame = clearTimeout;
w.eval(require("fs").readFileSync(require("path").join(__dirname, "..", "extension", "sfCore.js"),"utf8")); w.eval(src);
const cur = () => w.Spicetify.Player.data.item.uri.split(":").pop();
const uri = () => w.Spicetify.Player.data.item.uri;

(async () => {
    store["sf:myWaveSettings_v1"] = JSON.stringify({ batchSize: "10", artistVariety: "3" });
    await w.__sfMyWave.start(); await sleep(1000);
    const ws = w.__sfMyWave.state;
    w.Spicetify.Player.next(); w.Spicetify.Player.next(); await sleep(1000);
    w.__sfMyWave.open(); await sleep(20);
    const btn = (t) => [...w.document.querySelectorAll("button")].find((b) => b.textContent === t);

    // --- «Больше такого»: песня не обрывается, со следующего трека — свежая подборка
    const liked = uri();
    const oldAhead = new Set(P.ctx.slice(P.ctx.indexOf(liked) + 1));
    let plays = P.plays.length;
    btn("Больше такого").click();
    await sleep(400);
    check("like: song keeps playing (no context restart mid-song)", P.plays.length === plays && uri() === liked, `plays ${plays}→${P.plays.length}`);
    check("like: fresh tracks prepared", ws.pendingReplace && ws.pendingReplace.uris.length > 0, JSON.stringify(ws.pendingReplace && ws.pendingReplace.uris.length));
    const nextOld = P.ctx[P.idx + 1];
    w.Spicetify.Player.next(); await sleep(100);
    const started = uri();
    check("like: the track that has started is not cut off", P.plays.length === plays + 1 && oldAhead.has(started) && started === nextOld, `cur=${cur()} plays=${P.plays.length}`);
    const ahead = P.ctx.slice(P.idx + 1);
    check("like: everything after it is fresh", ahead.length > 0 && ahead.every((u) => !oldAhead.has(u)), ahead.filter((u) => oldAhead.has(u)).join(","));
    check("like: liked track stays right behind (history kept)", P.ctx[P.idx - 1] === liked && P.ctx.indexOf(liked) > 0);
    w.Spicetify.Player.back(); await sleep(50);
    check("like: back returns to the liked track", uri() === liked, cur());
    w.Spicetify.Player.next(); await sleep(1000);

    // --- «Не то»: сразу следующий трек; он начался — значит, доиграет, а за ним уже свежая подборка
    const disliked = uri();
    const oldAhead2 = new Set(P.ctx.slice(P.ctx.indexOf(disliked) + 1));
    plays = P.plays.length;
    btn("Не то").click();
    const afterDislike = uri();
    check("dislike: skips at once", afterDislike !== disliked);
    w.Spicetify.Player.getProgress = () => 4000;
    await sleep(500);
    check("dislike: the track that has started keeps playing", P.plays.length === plays + 1 && uri() === afterDislike, `cur=${cur()} plays ${plays}→${P.plays.length}`);
    check("dislike: it continues from the same position", P.plays[P.plays.length - 1].seekTo === 4000, String(P.plays[P.plays.length - 1].seekTo));
    const ahead2 = P.ctx.slice(P.idx + 1);
    check("dislike: everything after it is fresh", ahead2.length > 0 && ahead2.every((u) => !oldAhead2.has(u)), ahead2.filter((u) => oldAhead2.has(u)).join(","));
    check("dislike: no minus to the artist of the kept track", !(ws.artistScores.get(afterDislike) < 0));
    check("dislike: disliked track kept in history", P.ctx[P.idx - 1] === disliked);
    // Случай из жизни: после «Не то» трек сменился ещё раз (медиаклавиша) — начавшийся трек всё равно не обрывается
    await sleep(1000);
    w.__sfMyWave.releaseSkipGuard();
    btn("Не то").click();
    w.__sfMyWave.releaseSkipGuard();
    w.Spicetify.Player.next();
    const second = uri();
    await sleep(500);
    check("dislike + quick next: the second track isn't cut off either", uri() === second, cur());
    await sleep(1000);

    // --- свой плейлист: отложенная перестройка отменяется
    btn("Больше такого").click();
    await sleep(400);
    check("pending replacement before switching away", Boolean(ws.pendingReplace));
    P.ctxUri = "spotify:playlist:mine";
    setCur("spotify:track:mine1");
    await sleep(50);
    check("own playlist: wave detached, replacement dropped", !ws.active && !ws.pendingReplace);
    check("own playlist: wave didn't take over playback", uri() === "spotify:track:mine1" && P.ctxUri === "spotify:playlist:mine");
    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED"); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

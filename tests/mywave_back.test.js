// "Back" after a refill must go to the previous track, not to the wave's first track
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

(async () => {
    store["sf:myWaveSettings_v1"] = JSON.stringify({ batchSize: "10", artistVariety: "3" });
    await w.__sfMyWave.start(); await sleep(300);
    const first = cur();
    const ws = w.__sfMyWave.state;
    // play 3 tracks forward
    w.Spicetify.Player.next(); w.Spicetify.Player.next(); w.Spicetify.Player.next();
    const before = cur();
    const prevOfBefore = ws.contextUris[ws.contextUris.indexOf(w.Spicetify.Player.data.item.uri) - 1].split(":").pop();
    // «Больше такого» → refill
    w.__sfMyWave.open(); await sleep(20);
    const playsBeforeRefill = P.plays.length; // фоновая дочистка первой пачки уже применилась на смене трека
    [...w.document.querySelectorAll("button")].find((b) => b.textContent === "Больше такого").click();
    await sleep(300);
    check("refill not pushed into Spotify queue", P.queue.length === 0, `queue=${P.queue.length}`);
    check("refill waits for next track (no restart mid-song)", P.plays.length === playsBeforeRefill, `plays ${playsBeforeRefill}→${P.plays.length}`);
    w.Spicetify.Player.next(); await sleep(50);
    const afterNext = cur();
    check("context rebuilt at track change, same track keeps playing", P.plays.length === 2 && afterNext === ws.contextUris[P.idx].split(":").pop(), `plays=${P.plays.length} cur=${afterNext}`);
    check("new tracks appended to the wave context", P.ctx.length > 10, `ctx=${P.ctx.length}`);
    w.Spicetify.Player.back(); await sleep(50);
    check("back goes to the previous track, not the first", cur() === before && cur() !== first, `back → ${cur()} (expected ${before}, first ${first})`);
    w.Spicetify.Player.back(); await sleep(50);
    check("back again → one more step back", cur() === prevOfBefore, `${cur()} vs ${prevOfBefore}`);
    // run deep into the refill tracks and go back
    for (let i = 0; i < 12; i++) w.Spicetify.Player.next();
    await sleep(50);
    const deep = cur();
    w.Spicetify.Player.next(); await sleep(50);
    w.Spicetify.Player.back(); await sleep(50);
    check("back works inside refilled part too", cur() === deep, `${cur()} vs ${deep}`);
    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED"); process.exit(fail ? 1 : 0);
})();

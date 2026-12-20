// My Wave: shuffle in a user playlist must not be hijacked by the wave
const fs = require("fs");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const store = {};
const mkTracks = (p, n) => Array.from({ length: n }, (_, i) => ({ uri: `spotify:track:${p}${i}`, name: p + i, artists: [{ name: p + i }], duration: { milliseconds: 200000 }, isPlayable: true }));

function boot(initial) {
    const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window;
    w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (/^create/.test(k) ? () => ({ addColorStop() {} }) : () => {}) });
    const P = { ctx: initial ? initial.ctx : [], idx: initial ? initial.idx : 0, ctxUri: initial ? initial.ctxUri : "", plays: [], ls: { songchange: [], onplaypause: [] }, playing: false, progress: initial ? 42000 : 0 };
    const emit = (ev) => P.ls[ev].forEach((f) => f());
    const setCur = (uri) => { w.Spicetify.Player.data.item = uri ? { uri, name: uri, artists: [{ name: uri }] } : null; w.Spicetify.Player.data.context = { uri: P.ctxUri }; emit("songchange"); };
    w.Spicetify = {
        Player: {
            data: { item: initial ? { uri: initial.ctx[initial.idx], name: "x", artists: [] } : null, context: { uri: P.ctxUri } },
            isPlaying: () => P.playing, getProgress: () => P.progress, getDuration: () => 200000,
            addEventListener: (ev, f) => { if (P.ls[ev]) P.ls[ev].push(f); }, removeEventListener() {},
            next: () => { P.idx++; setCur(P.ctx[P.idx]); }, back: () => { P.idx = Math.max(0, P.idx - 1); setCur(P.ctx[P.idx]); },
            togglePlay: () => { P.playing = !P.playing; emit("onplaypause"); }, pause: () => { P.playing = false; emit("onplaypause"); },
            playUri: async () => {},
        },
        Platform: {
            PlaylistAPI: { getContents: async () => ({ items: mkTracks("w", 40) }) },
            PlayerAPI: { play: async (ctx, _o, opts) => { P.plays.push(opts); P.ctx = ctx.pages[0].items.map((x) => x.uri); P.idx = opts.skipTo.index; P.ctxUri = ctx.uri; P.playing = true; P.progress = opts.seekTo || 0; setCur(P.ctx[P.idx]); }, addToQueue: async () => {} },
            LibraryAPI: { getTracks: async () => ({ items: [{ uri: "spotify:track:lib1" }] }) },
        },
        CosmosAsync: { get: async () => ({ mediaItems: [{ uri: "spotify:playlist:radio" }] }) },
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        Topbar: { Button: function () {} }, Menu: { Item: function () { this.register = () => {}; } }, showNotification() {},
    };
    w.requestAnimationFrame = (f) => setTimeout(f, 50); w.cancelAnimationFrame = clearTimeout;
    w.eval(require("fs").readFileSync(require("path").join(__dirname, "..", "extension", "sfCore.js"),"utf8")); w.eval(src);
    return { w, P };
}
const last = (u) => (u || "").split(":").pop();

(async () => {
    store["sf:myWaveSettings_v1"] = JSON.stringify({ batchSize: "20", artistVariety: "3" });
    // 1) Волна играла, Spotify перезапустили, а сейчас играет обычный плейлист (shuffle), где есть трек из старой волны
    const A = boot(null);
    await A.w.__sfMyWave.start(); await sleep(300);
    A.w.Spicetify.Player.next();
    const waveList = A.P.ctx.slice();
    const shared = waveList[A.P.idx];
    const savedSession = store["sf:myWaveSession_v1"];
    const playlist = ["spotify:track:p1", shared, "spotify:track:p2", "spotify:track:p3"];
    const B = boot({ ctx: playlist, idx: 1, ctxUri: "spotify:playlist:solyanka" });
    await sleep(200);
    const ws = B.w.__sfMyWave.state;
    check("normal playlist after restart: wave NOT restored", !ws.active && !ws.needsReattach, JSON.stringify({ a: ws.active, n: ws.needsReattach }));
    B.w.Spicetify.Player.next(); await sleep(50);
    check("next stays in the playlist", B.w.Spicetify.Player.data.item.uri === "spotify:track:p2" && B.P.plays.length === 0, last(B.w.Spicetify.Player.data.item.uri) + " plays=" + B.P.plays.length);
    B.w.Spicetify.Player.togglePlay(); await sleep(50);
    check("play/pause doesn't hijack", B.P.plays.length === 0);

    // 2) Волна восстановлена (контекст потерян), потом пользователь сам включил плейлист
    store["sf:myWaveSession_v1"] = savedSession; // сессия волны снова на месте
    const C = boot({ ctx: ["spotify:track:x", shared, "spotify:track:y"], idx: 1, ctxUri: "spotify:internal:lost" });
    await sleep(200);
    check("lost context: wave restored", C.w.__sfMyWave.state.active && C.w.__sfMyWave.state.needsReattach);
    C.P.ctx = playlist; C.P.ctxUri = "spotify:playlist:solyanka"; C.P.idx = 0;
    C.w.Spicetify.Player.data.context = { uri: C.P.ctxUri };
    C.w.Spicetify.Player.data.item = { uri: "spotify:track:p1", name: "p1", artists: [] };
    C.P.ls.songchange.forEach((f) => f());
    await sleep(50);
    check("user picked a playlist: no reattach", C.P.plays.length === 0 && C.w.Spicetify.Player.data.item.uri === "spotify:track:p1", "plays=" + C.P.plays.length + " cur=" + last(C.w.Spicetify.Player.data.item.uri));
    C.w.Spicetify.Player.next(); await sleep(50);
    check("then next stays in the playlist", C.P.ctxUri === "spotify:playlist:solyanka" && C.w.Spicetify.Player.data.item.uri === playlist[1] && C.P.plays.length === 0, last(C.w.Spicetify.Player.data.item.uri) + " idx=" + C.P.idx + " ctx=" + C.P.ctxUri + " plays=" + JSON.stringify(C.P.plays));
    check("wave switched off + session cleared", !C.w.__sfMyWave.state.active && !store["sf:myWaveSession_v1"]);

    // 3) Волна активна (без перезапуска), пользователь включил плейлист — волна не лезет в очередь
    const D = boot(null);
    let queued = 0;
    D.w.Spicetify.Platform.PlayerAPI.addToQueue = async () => { queued++; };
    await D.w.__sfMyWave.start(); await sleep(300);
    D.P.ctx = playlist; D.P.ctxUri = "spotify:playlist:solyanka"; D.P.idx = 0;
    D.w.Spicetify.Player.data.context = { uri: D.P.ctxUri };
    D.w.Spicetify.Player.data.item = { uri: "spotify:track:p1", name: "p1", artists: [] };
    D.P.ls.songchange.forEach((f) => f());
    await sleep(400);
    const plays = D.P.plays.length;
    for (let i = 0; i < 3; i++) { D.w.Spicetify.Player.next(); await sleep(60); }
    check("active wave + user playlist: nothing queued or replayed", queued === 0 && D.P.plays.length === plays && D.w.Spicetify.Player.data.item.uri === "spotify:track:p3", "queued=" + queued + " plays=" + (D.P.plays.length - plays) + " cur=" + last(D.w.Spicetify.Player.data.item.uri));
    check("wave marked as not playing", !D.w.__sfMyWave.state.active);

    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
    process.exit(fail ? 1 : 0);
})();

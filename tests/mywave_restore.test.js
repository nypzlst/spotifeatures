// The wave pool survives a Spotify restart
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
    // Session 1: start wave, play 3 tracks
    const A = boot(null);
    await A.w.__sfMyWave.start(); await sleep(300);
    A.w.Spicetify.Player.next(); A.w.Spicetify.Player.next(); A.w.Spicetify.Player.next();
    const waveList = A.P.ctx.slice();
    const curIdx = A.P.idx;
    const cur = waveList[curIdx];
    check("session saved", !!store["sf:myWaveSession_v1"]);

    // Restart: Spotify restores only the current track; its "context" is now something else
    const foreign = ["spotify:track:autoplayA", cur, "spotify:track:autoplayB"];
    const B = boot({ ctx: foreign, idx: 1, ctxUri: "spotify:internal:lost" });
    await sleep(200);
    const ws = B.w.__sfMyWave.state;
    check("wave restored as active after restart", ws.active && ws.needsReattach, ws.statusText);
    B.w.__sfMyWave.open(); await sleep(20);
    check("panel says the wave is playing", /волн/i.test(B.w.document.querySelector(".sf-mw-now-tag")?.textContent || ""), B.w.document.querySelector(".sf-mw-now-tag")?.textContent);
    // Press play → our context comes back, same track, same position
    B.w.Spicetify.Player.togglePlay(); await sleep(50);
    check("play re-attaches the wave at the same track and position", B.P.plays.length === 1 && B.w.Spicetify.Player.data.item.uri === cur && B.P.plays[0].seekTo === 42000, JSON.stringify(B.P.plays[0]));
    B.w.Spicetify.Player.next(); await sleep(30);
    check("next → next wave track", B.w.Spicetify.Player.data.item.uri === waveList[curIdx + 1], last(B.w.Spicetify.Player.data.item.uri));
    B.w.Spicetify.Player.back(); B.w.Spicetify.Player.back(); await sleep(30);
    check("back ×2 → the wave track before the restored one", B.w.Spicetify.Player.data.item.uri === waveList[curIdx - 1], last(B.w.Spicetify.Player.data.item.uri));

    // Restart again, this time the user presses "back" via hotkey/panel before play
    const C = boot({ ctx: ["spotify:track:x", B.w.Spicetify.Player.data.item.uri, "spotify:track:y"], idx: 1, ctxUri: "" });
    await sleep(200);
    const before = C.w.Spicetify.Player.data.item.uri;
    C.w.Spicetify.Player.back(); await sleep(30);
    const exp = C.w.__sfMyWave.state.contextUris[C.w.__sfMyWave.state.contextUris.lastIndexOf(before) - 1];
    check("back (hotkey) after restart → previous wave track, not a random one", C.w.Spicetify.Player.data.item.uri === exp && C.w.Spicetify.Player.data.item.uri !== "spotify:track:x", last(C.w.Spicetify.Player.data.item.uri));

    // Native Spotify next button after restart (not interceptable) → we pull it back into the wave
    const D = boot({ ctx: ["spotify:track:x", C.w.Spicetify.Player.data.item.uri, "spotify:track:y"], idx: 1, ctxUri: "" });
    await sleep(200);
    const dCur = D.w.Spicetify.Player.data.item.uri;
    D.P.idx = 2; D.w.Spicetify.Player.data.item = { uri: "spotify:track:y" }; D.P.ls.songchange.forEach((f) => f()); await sleep(30);
    const dl = D.w.__sfMyWave.state.contextUris;
    check("native next to a foreign track → back into the wave (next wave track)", D.w.Spicetify.Player.data.item.uri === dl[dl.lastIndexOf(dCur) + 1], last(D.w.Spicetify.Player.data.item.uri));

    // «Выключить волну» clears the session; a restart then does not restore
    D.w.__sfMyWave.open(); await sleep(20);
    [...D.w.document.querySelectorAll("button")].find((b) => b.textContent.includes("Выключить волну")).click();
    const E = boot({ ctx: [D.w.Spicetify.Player.data.item.uri], idx: 0, ctxUri: "" });
    await sleep(200);
    check("after «Выключить волну» a restart does not resurrect the wave", !E.w.__sfMyWave.state.active);
    // A restart while listening to something else does not hijack playback
    store["sf:myWaveSession_v1"] = JSON.stringify({ v: 1, savedAt: Date.now(), contextUris: ["spotify:track:a", "spotify:track:b"] });
    const F = boot({ ctx: ["spotify:track:other"], idx: 0, ctxUri: "spotify:playlist:p" });
    await sleep(200);
    F.w.Spicetify.Player.togglePlay(); await sleep(30);
    check("other music after restart is left alone", !F.w.__sfMyWave.state.active && F.P.plays.length === 0);
    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED"); process.exit(fail ? 1 : 0);
})();

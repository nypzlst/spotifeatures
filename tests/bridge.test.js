// Harness: runs quickAddPlaylist.js in jsdom with WebSocket failing -> HTTP long-poll fallback.
// Usage: node bridge.test.js <path-to-quickAddPlaylist.js>
const fs = require("fs");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Scripted /poll responses: stale cmd on first poll, then a real one, then agent restart (seq drops), then a new one
const script = [
    { seq: 500, action: "prev_track" }, // stale command already handled before reload
    { seq: 501, action: "next_track" }, // new hotkey
    { seq: 10, action: "none" },        // agent restarted, numbering dropped
    { seq: 11, action: "next_track" },  // hotkey after restart
];

const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", { runScripts: "outside-only" });
const w = dom.window;
let nextCalls = 0; let backCalls = 0;
const store = {};
w.WebSocket = function () {
    const s = this;
    s.readyState = 3;
    setTimeout(() => { s.onerror && s.onerror(); s.onclose && s.onclose(); }, 5);
};
w.WebSocket.OPEN = 1; w.WebSocket.CONNECTING = 0;
let pollIdx = 0;
w.fetch = async (url, opts) => {
    const ok = (obj) => ({ ok: true, status: 200, json: async () => obj });
    if (url.includes("/ping")) return ok({ ok: true });
    if (url.includes("/state") || url.includes("/result")) return ok({ ok: true });
    if (url.includes("/poll")) {
        if (pollIdx < script.length) { await sleep(10); return ok(script[pollIdx++]); }
        return new Promise((_, rej) => opts?.signal?.addEventListener("abort", () => rej(new Error("aborted")))); // hang
    }
    throw new Error("unexpected " + url);
};
w.AbortController = AbortController;
w.Spicetify = {
    Player: {
        data: { item: { uri: "spotify:track:a", name: "A", artists: [{ name: "X" }] } },
        addEventListener: () => {}, removeEventListener: () => {},
        next: () => { nextCalls++; }, back: () => { backCalls++; }, togglePlay: () => {}, isPlaying: () => true,
    },
    Platform: { PlaylistAPI: {}, RootlistAPI: { getContents: async () => ({ items: [] }) }, LibraryAPI: {} },
    PopupModal: { display: () => {} },
    Playbar: { Button: function () { this.register = () => {}; } },
    ContextMenu: { Item: function () { this.register = () => {}; } },
    LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
    URI: { isPlaylistV1OrV2: () => false },
    Queue: { nextTracks: [] },
    Keyboard: { registerShortcut: () => {} },
    showNotification: () => {},
};
w.eval(src);

(async () => {
    await sleep(3500); // ws fails, fallback runs through the scripted polls (waitForTrackChange ~650ms each)
    const expected = 2; // 501 and 11 — not the stale 500
    const pass = nextCalls === expected && backCalls === 0;
    console.log(`${pass ? "PASS" : "FAIL"}  HTTP fallback: skips stale cmd on first poll, resyncs after agent restart  — next() ${nextCalls}x (expected ${expected}), stale back() ${backCalls}x (expected 0)`);
    process.exit(pass ? 0 : 1);
})();

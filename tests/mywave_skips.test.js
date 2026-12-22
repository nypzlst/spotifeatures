// Листаем сразу после запуска волны: ни одно «Далее» не должно пропасть, а трек — вернуться сам.
// Плеер отвечает с задержкой, как настоящий.   node mywave_skips.test.js <myWave.js>
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
const core = fs.readFileSync(path.join(__dirname, "..", "extension", "sfCore.js"), "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, extra = "") => {
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
    if (!ok) failures++;
};
const until = async (cond, ms = 8000) => { const end = Date.now() + ms; while (!cond() && Date.now() < end) await sleep(5); return cond(); };

const song = (k) => ({ uri: "spotify:track:t" + k, name: "n" + k, artists: [{ name: "a" + k, uri: "spotify:artist:a" + k }], duration: { milliseconds: 200000 }, isPlayable: true });
const PLAY_LAG = 200; // Spotify принимает новую очередь
const NEXT_LAG = 20;

async function boot() {
    const w = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", pretendToBeVisual: true }).window;
    w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (/^create/.test(k) ? () => ({ addColorStop() {} }) : () => {}) });
    const store = { "sf:myWaveSettings_v1": JSON.stringify({ mood: "mix", familiarity: "balanced", source: "taste", artistVariety: "1", order: "smart", batchSize: "32", versions: "all" }) };
    const p = { list: [], i: 0, uri: "", log: [], fallback: false, playLag: PLAY_LAG, plays: 0 };
    const listeners = [];
    let seq = 0;
    const show = () => {
        w.Spicetify.Player.data = { item: song(Number(p.list[p.i].split(":t").pop())), context: { uri: p.uri } };
        if (p.log[p.log.length - 1] !== p.list[p.i]) p.log.push(p.list[p.i]);
        listeners.forEach((f) => f());
    };
    const move = (d) => setTimeout(() => { if (p.list[p.i + d]) { p.i += d; show(); } }, NEXT_LAG);
    w.fetch = async () => ({ ok: false });
    w.Spicetify = {
        getAudioData: async () => ({ track: { tempo: 110, loudness: -9, duration: 200 }, segments: Array.from({ length: 700 }, (_, i) => ({ start: i / 4, loudness_max: -8 })) }),
        Player: {
            data: { item: null, context: { uri: "" } }, isPlaying: () => true, getProgress: () => 1000, getDuration: () => 200000,
            playUri: async (u) => { p.fallback = true; p.list = [u]; p.i = 0; p.uri = "x"; show(); },
            pause() {}, removeEventListener() {}, addEventListener: (e, f) => { if (e === "songchange") listeners.push(f); },
            next: () => { move(1); }, back: () => { move(-1); },
        },
        Platform: {
            PlaylistAPI: { getContents: async () => ({ items: Array.from({ length: 50 }, () => song(seq++)) }) },
            PlayerAPI: {
                skipToNext: async () => { move(1); },
                skipToPrevious: async () => { move(-1); },
                play: async (c, _, o) => {
                    p.plays++;
                    await sleep(p.playLag);
                    p.list = c.pages[0].items.map((x) => x.uri);
                    p.i = o.skipTo.index;
                    p.uri = c.uri;
                    show();
                },
            },
            LibraryAPI: { getTracks: async () => ({ items: Array.from({ length: 60 }, (_, i) => song(9000 + i)), totalLength: 60 }), contains: async () => [false] },
            MetadataExtensionsAPI: { fetch: async (...a) => Object.fromEntries(a.map(([u]) => [u, { 222: { bpm: 110 }, 237: { lows: [90], mids: [80], highs: [60] } }])) },
        },
        GraphQL: { Definitions: {}, Request: async () => ({ data: {} }) },
        CosmosAsync: { get: async (u) => ({ mediaItems: [{ uri: "spotify:playlist:" + encodeURIComponent(u) }] }) },
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        Topbar: { Button: function () {} }, Menu: { Item: function () { this.register = () => {}; } }, ContextMenu: { Item: function () { this.register = () => {}; } },
        showNotification() {},
    };
    w.requestAnimationFrame = (f) => setTimeout(f, 200);
    w.cancelAnimationFrame = clearTimeout;
    w.console.warn = () => {};
    w.eval(core);
    w.eval(src);
    p.started = w.__sfMyWave.start();
    await until(() => p.log.length);
    const order = p.list.slice();
    return { w, p, seen: () => p.log.map((u) => order.indexOf(u)).join("→"), quiet: async () => { await p.started.catch(() => {}); await sleep(PLAY_LAG * 2 + 500); } };
}

async function skipping({ at, gap, n, press }) {
    const t = await boot();
    await sleep(at);
    for (let k = 0; k < n; k++) {
        press(t.w);
        if (k < n - 1) await sleep(gap);
    }
    await t.quiet();
    return t;
}
const hotkey = (w) => w.Spicetify.Player.next();
const button = (w) => w.Spicetify.Platform.PlayerAPI.skipToNext();

(async () => {
    const early = await skipping({ at: 0, gap: 0, n: 1, press: hotkey });
    check("skip in the first moment: stays on the second track", early.seen() === "0→1", early.seen());
    check("…and the wave keeps its queue", !early.p.fallback && early.p.list.length > 1, String(early.p.list.length));

    const [fast, ui, slow, three] = await Promise.all([
        skipping({ at: 1200, gap: 60, n: 2, press: hotkey }),
        skipping({ at: 1200, gap: 100, n: 2, press: button }),
        skipping({ at: 1200, gap: 450, n: 2, press: hotkey }),
        skipping({ at: 300, gap: 40, n: 3, press: hotkey }),
    ]);
    check("two quick skips while the queue is being extended", fast.seen() === "0→1→2", fast.seen());
    check("same with the Spotify button", ui.seen() === "0→1→2", ui.seen());
    check("two unhurried skips", slow.seen() === "0→1→2", slow.seen());
    check("three skips in a row", three.p.log.length === 4 && three.seen() === "0→1→2→3", three.seen());

    // «Назад» сразу после «Далее»
    await Promise.all([["hotkey", (w) => w.Spicetify.Player.back()], ["Spotify button", (w) => w.Spicetify.Platform.PlayerAPI.skipToPrevious()]].map(async ([name, back]) => {
        const t = await boot();
        await sleep(1200);
        hotkey(t.w);
        await sleep(80);
        back(t.w);
        await t.quiet();
        check(`back right after next returns to the first track (${name})`, t.seen() === "0→1→0", t.seen());
    }));
    // Spotify не отвечает на новую очередь: нажатие всё равно срабатывает
    {
        const t = await boot();
        await sleep(1200);
        t.p.playLag = 60000;
        hotkey(t.w);
        await until(() => t.p.log.length === 2);
        const plays = t.p.plays;
        await until(() => t.p.plays > plays, 300);
        const from = Date.now();
        hotkey(t.w);
        const moved = await until(() => t.p.log.length === 3, 4000);
        check("Spotify hangs on the new queue: the press still works", moved && Date.now() - from < 3000, `${Date.now() - from} ms, ${t.seen()}`);
    }
    console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
    process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

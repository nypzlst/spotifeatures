// roflsSupport.js: SpotiFeatures living together with the Spotify Rofls plugins (stubs of their globals)
const fs = require("fs");
const { JSDOM } = require("jsdom");
const [support, hub, center] = process.argv.slice(2, 5).map((f) => fs.readFileSync(f, "utf8"));
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) if (fn()) return true;
    return false;
}

const WAVE = "spotify:internal:spotifeatures-wave:1";
const uri = (n) => `spotify:track:${n}`;
const queued = (n) => ({ contextTrack: { uri: uri(n), uid: `u${n}`, metadata: {} } });
const ZEN = "spicetify-split-zen:settings:v1";

function world({ store = {}, extensions = [] } = {}) {
    const dom = new JSDOM("<!doctype html><head></head><body></body>", { runScripts: "outside-only", pretendToBeVisual: true, url: "https://xpui.app.spotify.com/" });
    const w = dom.window;
    const log = { play: [], next: [], seek: [], windows: [], health: [], fetch: [] };
    class TopBtn { constructor() { this.element = w.document.createElement("div"); w.document.body.appendChild(this.element); } }
    const api = {
        play: async (...a) => { log.play.push(a); },
        skipToNext: async (t) => { log.next.push(t); },
    };
    w.Spicetify = {
        Topbar: { Button: TopBtn },
        Menu: { Item: class { register() {} } },
        PopupModal: { display() {}, hide() {} },
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        Player: { data: null, seek: (ms) => log.seek.push(ms) },
        Platform: { PlayerAPI: api },
        Config: { extensions },
        showNotification() {},
    };
    w.SFCore = { release: "0", version: 1, health: { register: (c) => log.health.push(c), run: async () => [], list: () => [], spotifyVersion: () => "0", onChange: () => () => {} } };
    w.__sfWindowControls = { acquire: (r) => log.windows.push("+" + r), release: (r) => log.windows.push("-" + r) };
    w.overlayAlive = true;
    w.fetch = async (u) => { log.fetch.push(String(u)); if (!w.overlayAlive) throw new Error("refused"); return { ok: true }; };
    return { w, api, log, store };
}

(async () => {
    // --- без плагинов SpotiFeatures ведёт себя как раньше ---
    {
        const { w, api, log } = world();
        w.eval(hub); w.eval(support);
        check("no plugins: no tiles, no health row", w.__sfButtonHub.list().length === 0 && log.health.length === 0);
        check("no plugins: our own track card stays", (await w.__sfRofls.showsTrackCard()) === false && log.fetch.length === 0);
        await api.play({ uri: "spotify:playlist:a" }, { x: 1 }, { skipTo: { index: 3 } });
        check("no plugins: ordinary play passes through unchanged", JSON.stringify(log.play) === JSON.stringify([[{ uri: "spotify:playlist:a" }, { x: 1 }, { skipTo: { index: 3 } }]]));
    }

    // --- меню и самопроверка ---
    {
        const { w, log } = world({ extensions: ["split-zen-mode.js", "track-overlay.js", "zen-atmosphere.js", "myWave.js"] });
        const opened = [];
        w.__spicetifySplitZen = { open: () => opened.push("zen") };
        w.__spicetifyAtmosphereOpenSettings = () => {};
        w.eval(hub); w.eval(support);
        check("a loaded plugin gets a tile at once, addons don't", w.__sfButtonHub.list().map((x) => x.id).join() === "rofls-zen");
        w.__spicetifyListeningTracker = { open: () => opened.push("tracker") };
        check("a plugin that starts later gets its tile too", await until(() => w.__sfButtonHub.list().length === 2));
        w.__sfButtonHub.open();
        const pop = w.document.querySelector(".sf-hub-pop");
        check("tiles are in their own group", pop.querySelector(".sf-hub-group").textContent === "Плагины Spotify Rofls");
        pop.querySelector('[data-id="rofls-tracker"]').click();
        check("a tile opens the plugin", opened.join() === "tracker");
        const [row] = log.health;
        const res = await row.run();
        check("health: enabled but not started plugin is named", res[0] === "warn" && res[1].includes("Track Overlay") && !res[1].includes("Split Zen"), res.join(" "));
        w.__spicetifyTrackOverlay = {};
        check("health: ok when all have started", (await row.run())[0] === "ok");
        delete w.__spicetifySplitZen;
        w.Spicetify.Config.extensions = ["zen-atmosphere.js"];
        check("health: an addon without Zen Mode is explained", /без Split Zen Mode/.test((await row.run())[1]));
    }

    // --- клик по треку временной подборки в списке Zen Mode ---
    {
        const { w, api, log } = world();
        w.eval(support);
        const items = ["1", "2", "3", "4", "5"].map((n) => ({ uri: uri(n) }));
        await api.play({ uri: WAVE, pages: [{ items }] }, { featureIdentifier: "wave" }, { skipTo: { index: 2 } });
        check("starting the wave itself passes through", log.play.length === 1 && log.play[0][0].pages[0].items === items);
        w.Spicetify.Player.data = { context: { uri: WAVE } };
        w.Spicetify.Queue = { prevTracks: [queued(1), queued(2)], track: queued(3), nextTracks: [queued(4), queued(5)] };

        await api.play({ uri: WAVE }, {}, { skipTo: { uid: "u5" } });
        check("track ahead: jump inside the queue, like Spotify does", log.play.length === 1 && log.next.length === 1 && log.next[0].uri === uri(5) && log.next[0].uid === "u5");
        await api.play({ uri: WAVE }, {}, { skipTo: { uid: "u3" } });
        check("current track: from the beginning", log.seek.join() === "0" && log.play.length === 1 && log.next.length === 1);
        await api.play({ uri: WAVE }, {}, { skipTo: { uid: "u1" } });
        const [ctx, origin, opts] = log.play[1] || [];
        check("played track: the same list from that place", ctx?.pages[0].items.length === 5 && opts.skipTo.index === 0 && origin.featureIdentifier === "wave");
        check("played track: still our wave for My Wave", /^spotify:internal:spotifeatures-wave:\d+$/.test(ctx?.uri || "") && ctx.uri !== WAVE, ctx?.uri);
        // после этого список известен и под новым адресом
        w.Spicetify.Player.data = { context: { uri: ctx.uri } };
        w.Spicetify.Queue = { prevTracks: [], track: queued(1), nextTracks: [queued(2)] };
        await api.play({ uri: ctx.uri }, {}, { skipTo: { uri: uri(4) } });
        check("track outside the visible queue is found in the list", log.play.length === 3 && log.play[2][2].skipTo.index === 3);
        await api.play({ uri: "spotify:internal:spotifeatures-pool:9" }, {}, { skipTo: { uid: "u2" } });
        check("a context that isn't playing is left to Spotify", log.play.length === 4 && !log.play[3][0].pages);
    }

    // --- режим текста: при Split Zen Mode нашего оформления нет, выбирать стиль незачем ---
    {
        const lyricsRow = (extensions, ownView) => {
            const { w } = world({ extensions });
            w.__sfLyricsVisual = { ownView: () => ownView };
            let content = null;
            w.Spicetify.PopupModal.display = (o) => { content = o.content; };
            w.eval(support); w.eval(center);
            w.__sfSettingsCenter.open();
            return [...content.querySelectorAll(".sf-sc-row")].find((r) => r.textContent.includes("Режим текста"));
        };
        const zen = lyricsRow(["split-zen-mode.js"], false), alone = lyricsRow([], true), failed = lyricsRow(["split-zen-mode.js"], true);
        check("Settings Center: with Split Zen Mode a note instead of lyrics styles", zen.querySelectorAll("button").length === 0 && zen.textContent.includes("Split Zen Mode"), zen.textContent);
        check("Settings Center: without it the styles are there", alone.querySelectorAll("button").length === 3);
        check("Settings Center: Zen Mode didn't start, our view works: the styles are back", failed.querySelectorAll("button").length === 3);
    }

    // --- кнопки окна ---
    {
        const { w, log } = world();
        w.eval(support);
        const fire = (name, active) => w.dispatchEvent(new w.CustomEvent(name, { detail: { active } }));
        const stage = () => w.document.documentElement.hasAttribute("data-sf-rofls-stage");
        fire("split-zen:toggle", true);
        fire("zen-stage-screensaver:toggle", true);
        check("screensaver hides the window buttons", stage());
        fire("zen-stage-screensaver:toggle", false);
        check("and brings them back", !stage());
        fire("zen-stage-screensaver:toggle", true);
        fire("split-zen:toggle", false);
        check("closing Zen Mode returns everything", !stage() && log.windows.join() === "+rofls-zen,-rofls-zen", log.windows.join());
    }

    // --- одна карточка трека ---
    {
        const { w, store, log } = world();
        w.eval(support);
        w.__spicetifyTrackOverlay = {};
        check("Track Overlay is running: it shows the card", (await w.__sfRofls.showsTrackCard()) === true && log.fetch[0] === "http://127.0.0.1:29715/status");
        store["spicetify-track-overlay:settings:v2"] = JSON.stringify({ enabled: true, port: 30000 });
        await w.__sfRofls.showsTrackCard();
        check("its own port is respected", log.fetch[1] === "http://127.0.0.1:30000/status");
        w.overlayAlive = false;
        check("its app is not running: we show the card", (await w.__sfRofls.showsTrackCard()) === false);
        w.overlayAlive = true;
        store["spicetify-track-overlay:settings:v2"] = JSON.stringify({ enabled: false });
        check("switched off in its settings: we show the card", (await w.__sfRofls.showsTrackCard()) === false);
    }

    // --- бэкап и отчёт: настройки есть, ключа Gemini нет ---
    {
        const zen = { lyricsFontSize: 30, geminiApiKey: "AIzaMINE", geminiBaseUrl: "https://my-worker.example" };
        const store = { [ZEN]: JSON.stringify(zen), "spicetify-zen-atmosphere:settings:v1": '{"grainIntensity":10}' };
        const { w } = world({ store });
        w.eval(support); w.eval(center);
        let file = null;
        w.Blob = Blob;
        w.URL.createObjectURL = (b) => { file = b; return "blob:x"; };
        w.URL.revokeObjectURL = () => {};
        w.HTMLAnchorElement.prototype.click = function () {};
        await w.__sfSettingsCenter.exportBackup(false);
        const text = await file.text();
        const data = JSON.parse(text).data;
        check("backup has the plugins' settings", JSON.parse(data[ZEN]).lyricsFontSize === 30 && data["spicetify-zen-atmosphere:settings:v1"] === '{"grainIntensity":10}');
        check("backup has no Gemini key", !/AIzaMINE|my-worker/.test(text));
        const rep = await w.__sfSettingsCenter.buildReport();
        check("report has the settings, but no Gemini key", rep.includes("lyricsFontSize") && !/AIzaMINE|my-worker/.test(rep));

        const foreign = JSON.stringify({ lyricsFontSize: 18, geminiApiKey: "THEIRS", geminiBaseUrl: "https://evil.example" });
        await w.__sfSettingsCenter.applyBackup({ schema: "spotifeatures-backup-v2", data: { [ZEN]: foreign } });
        const now = JSON.parse(store[ZEN]);
        check("import keeps this computer's key and address", now.lyricsFontSize === 18 && now.geminiApiKey === "AIzaMINE" && now.geminiBaseUrl === "https://my-worker.example", store[ZEN]);
        delete store[ZEN];
        await w.__sfSettingsCenter.applyBackup({ schema: "spotifeatures-backup-v2", data: { [ZEN]: foreign } });
        check("import never brings someone else's key or address", !/THEIRS|evil/.test(store[ZEN]) && JSON.parse(store[ZEN]).lyricsFontSize === 18);
        store[ZEN] = JSON.stringify(zen);
        await w.__sfSettingsCenter.applyBackup({ schema: "spotifeatures-backup-v2", data: { [ZEN]: "{broken" } });
        check("broken settings in a backup don't erase the current ones", store[ZEN] === JSON.stringify(zen));
    }
    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

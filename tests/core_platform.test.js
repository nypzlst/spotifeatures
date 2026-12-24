// sfCore.js: Spicetify collects Spotify's APIs once at startup; what wasn't ready then must be picked up later
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) if (fn()) return true;
    return false;
}

// What Spicetify's wrapper does with the registry, the player and CosmosAsync, in short
const MODEL = `
    (function pass() {
        for (const key of Spicetify.Platform.Registry._map.keys()) {
            try { Spicetify.Platform[key.description] = Spicetify.Platform.Registry.resolve(key); } catch (_) {}
        }
    })();
    (function player() {
        if (!Spicetify.Player.origin?._state) return void setTimeout(player, 10);
        Spicetify.Player.data = Spicetify.Player.origin._state;
        Object.defineProperty(Spicetify, "CosmosAsync", { get: () => ({}) });
    })();`;
// The same pieces of the wrapper installed on this computer
function installed() {
    const file = process.env.APPDATA ? path.join(process.env.APPDATA, "Spotify", "Apps", "xpui", "helper", "spicetifyWrapper.js") : "";
    if (!file || !fs.existsSync(file)) return null;
    const s = fs.readFileSync(file, "utf8");
    const cut = (a, b) => { const i = s.indexOf(a), j = i < 0 ? -1 : s.indexOf(b, i); return j < 0 ? null : s.slice(i, j); };
    const parts = [
        cut("function ut(e){return new Promise(", "function q(){if(!Spicetify.Platform?.version)"),
        cut("(async function e(){if(!Spicetify.Player.origin?._cosmos&&!Spicetify.Platform?.Registry)", "Spicetify.SVGIcons="),
        cut("(function e(){if(!Spicetify?.Player?.origin?._state)", ",(function n(){if(!Spicetify.Platform?.UserAPI)"),
    ];
    return parts.every(Boolean) ? parts.slice(0, 2).join(";\n") + ";\n" + parts[2] + "})();" : null;
}

function world(wrapper, readyAfter) {
    const dom = new JSDOM("<!doctype html><head></head><body></body>", { runScripts: "outside-only", url: "https://xpui.app.spotify.com/" });
    const w = dom.window;
    const t0 = Date.now();
    const st = { songs: [], resolves: 0 };
    const player = { _state: { item: { uri: "spotify:track:1", name: "Runaway" } }, _events: { addListener() {} }, play() {} };
    const apis = ["PlaylistAPI", "RootlistAPI", "LibraryAPI", "PlaybackAPI", "MetadataExtensionsAPI", "PlayerAPI", "Cosmos"].map((d) => Symbol(d));
    const Registry = {
        _map: new Map(apis.map((k) => [k, {}])),
        resolve(key) {
            if (key.description !== "PlayerAPI") return { name: key.description };
            st.resolves++;
            if (Date.now() - t0 < readyAfter) throw new Error("not ready");
            return player;
        },
    };
    const platform = { version: "1.3.14", operatingSystem: "Windows", Registry };
    w.Spicetify = {
        Platform: { ...platform }, _platform: platform,
        Player: { data: null, get origin() { return w.Spicetify.Platform.PlayerAPI; }, setMute() {}, getMute: () => false, dispatchEvent: (e) => st.songs.push([e.type, e.data?.item?.name]), addEventListener() {} },
        LocalStorage: { get: () => null, set() {} },
        showNotification() {},
    };
    w.console.warn = (m) => { if (/PlayerAPI/.test(String(m))) st.warned = (st.warned || 0) + 1; };
    w.console.error = () => {};
    w.console.debug = () => {};
    w.fetch = async () => ({ ok: false });
    w.eval(wrapper);
    w.eval(src);
    return { w, st };
}

(async () => {
    const real = installed();
    if (!real) console.log("SKIP  Spicetify на этом компьютере не найден или устроен иначе");
    for (const [name, wrapper] of [["model", MODEL], ["installed Spicetify", real]]) {
        if (!wrapper) continue;
        const ok = world(wrapper, 0);
        await sleep(1700);
        check(`${name}: a normal start is left alone`, ok.w.Spicetify.Player.data?.item?.name === "Runaway" && ok.st.resolves === 1 && !ok.st.songs.length && !ok.st.warned, JSON.stringify(ok.st));
        const late = world(wrapper, 1800);
        await sleep(900);
        check(`${name}: PlayerAPI wasn't ready — no track and no CosmosAsync`, !late.w.Spicetify.Player.data && !late.w.Spicetify.CosmosAsync && Boolean(late.w.Spicetify.Platform.PlaylistAPI));
        check(`${name}: it is picked up later and everything comes alive`, await until(() => late.w.Spicetify.Player.data?.item && late.w.Spicetify.CosmosAsync && late.st.songs.length));
        await sleep(1200);
        check(`${name}: extensions hear about the playing track once`, JSON.stringify(late.st.songs) === '[["songchange","Runaway"]]' && late.st.warned === 1, JSON.stringify(late.st));
    }
    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

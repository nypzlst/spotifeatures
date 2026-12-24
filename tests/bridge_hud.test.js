// Harness: quickAddPlaylist.js bridge — new tray commands (like/dislike/volume) and auto "now playing" HUD.
// Usage: node bridge_hud.test.js <path-to-quickAddPlaylist.js>
const fs = require("fs");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
const coreSrc = fs.readFileSync(require("path").join(__dirname, "..", "extension", "sfCore.js"), "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const check = (name, cond, extra = "") => {
    console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
    if (!cond) failures++;
};

function world(opts = {}) {
    const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", { runScripts: "outside-only" });
    const w = dom.window;
    const sent = [];
    let sock = null;
    w.WebSocket = function () {
        sock = this;
        this.readyState = 1;
        this.send = (p) => sent.push(JSON.parse(p));
        setTimeout(() => this.onopen && this.onopen(), 1);
    };
    w.WebSocket.OPEN = 1;
    w.WebSocket.CONNECTING = 0;
    w.fetch = async () => ({ ok: false });
    const listeners = {};
    let heart = Boolean(opts.hearted);
    let vol = opts.volume ?? 0.5;
    // Как в Spicetify/Spotify: «звук выключен» — это громкость 0, а изменения применяются не сразу
    let beforeMute = vol;
    const later = (fn) => (opts.volumeLag ? setTimeout(fn, opts.volumeLag) : fn());
    const track = (id) => ({
        uri: "spotify:track:" + id,
        name: "Song " + id,
        artists: [{ name: "Artist" }],
        album: { name: "Album " + id },
        duration: { milliseconds: 200000 },
        images: [{ url: "https://i.scdn.co/image/s" + id, width: 64 }, { url: "https://i.scdn.co/image/m" + id, width: 300 }, { url: "https://i.scdn.co/image/l" + id, width: 640 }],
    });
    const calls = { next: 0, heart: 0, wave: [] };
    const fire = (ev) => (listeners[ev] || []).slice().forEach((f) => f());
    w.Spicetify = {
        Player: {
            data: { item: track("1") },
            addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
            removeEventListener: (ev, fn) => { listeners[ev] = (listeners[ev] || []).filter((f) => f !== fn); },
            next: () => { calls.next++; setTimeout(() => { w.Spicetify.Player.data.item = track(String(10 + calls.next)); fire("songchange"); }, 20); },
            back() {}, togglePlay() {}, isPlaying: () => true,
            getProgress: () => 42000,
            getHeart: () => heart,
            setHeart: (v) => { heart = v; calls.heart++; },
            toggleHeart: () => { heart = !heart; calls.heart++; },
            getVolume: () => vol,
            setVolume: (v) => { later(() => { vol = v; }); },
            getMute: () => vol === 0,
            toggleMute: () => {
                calls.mute = (calls.mute || 0) + 1;
                if (vol > 0) { beforeMute = vol; later(() => { vol = 0; }); } else later(() => { vol = beforeMute; });
            },
        },
        Platform: { PlaylistAPI: opts.playlistApi || {}, RootlistAPI: { getContents: async () => ({ items: [] }) }, LibraryAPI: {} },
        PopupModal: { display() {} },
        Playbar: { Button: function () { this.register = () => {}; } },
        ContextMenu: { Item: function () { this.register = () => {}; } },
        LocalStorage: { get: (k) => (opts.store || {})[k] ?? null, set() {} },
        URI: { isPlaylistV1OrV2: () => false },
        Queue: { nextTracks: [] },
        Keyboard: { registerShortcut() {} },
        showNotification() {},
    };
    if (opts.wave) {
        w.__sfMyWave = {
            feedback: (pos) => {
                calls.wave.push(pos);
                if (opts.wave === "active") {
                    if (!pos) w.Spicetify.Player.next();
                    return true;
                }
                return false;
            },
            skipGuardLeft: () => opts.guardLeft || 0,
        };
    }
    if (opts.core) w.eval(coreSrc);
    w.eval(src);
    const cmd = async (action, wait = 60, extra = {}) => {
        sock.onmessage({ data: JSON.stringify({ seq: 1, action, ...extra }) });
        await sleep(wait);
    };
    const results = () => sent.filter((m) => m.type === "result");
    return { w, sent, calls, cmd, results, fire, track, setVol: (v) => { vol = v; }, get vol() { return vol; }, get muted() { return vol === 0; }, get heart() { return heart; } };
}

(async () => {
    // --- лайк/дизлайк вне волны
    {
        const t = world({ wave: "idle" });
        await sleep(20);
        await t.cmd("wave_like");
        let r = t.results().pop();
        check("like outside wave -> Liked Songs", t.heart && r.status === "feedback" && r.kind === "like" && r.header.includes("Любимые"), JSON.stringify(r));
        check("payload has full track data", r.title === "Song 1" && r.artist === "Artist" && r.album === "Album 1" && r.durationMs === 200000 && r.positionMs === 42000 && r.playing === true);
        check("cover is the ≥96px image (300)", r.cover === "https://i.scdn.co/image/m1", r.cover);
        check("wave asked first", t.calls.wave[0] === true);
        await t.cmd("wave_like");
        r = t.results().pop();
        check("like again -> already liked, no toggle-off", t.heart && t.calls.heart === 1 && r.header.includes("Уже"));
        await t.cmd("wave_dislike", 750);
        r = t.results().pop();
        check("dislike outside wave -> next track", t.calls.next === 1 && r.kind === "dislike" && r.header === "Пропущено" && r.title === "Song 11" && r.positionMs === 0, JSON.stringify(r));
        const np = t.results().filter((m) => m.status === "nowplaying");
        check("no duplicate now-playing after hotkey skip", np.length === 0, String(np.length));
    }
    // --- в волне
    {
        const t = world({ wave: "active" });
        await sleep(20);
        await t.cmd("wave_like");
        let r = t.results().pop();
        check("like in wave -> wave feedback, not heart", !t.heart && r.header.includes("Моя волна") && t.calls.wave[0] === true);
        await t.cmd("wave_dislike", 750);
        r = t.results().pop();
        check("dislike in wave -> wave switches track once", t.calls.next === 1 && r.header.includes("волна") && r.title === "Song 11" && r.positionMs === 0, JSON.stringify(r));
    }
    // --- сразу после «Не то»: новый трек не пропускается, всплывашка объясняет почему
    {
        const t = world({ wave: "active", guardLeft: 3400 });
        await sleep(20);
        await t.cmd("next_track");
        let r = t.results().pop();
        check("held track: next does nothing, HUD says how long", t.calls.next === 0 && r.header === "Дай треку поиграть · ещё 4 с" && r.title === "Song 1", JSON.stringify(r));
        await t.cmd("wave_dislike");
        r = t.results().pop();
        check("held track: second dislike is ignored", t.calls.next === 0 && t.calls.wave.length === 0 && r.header.includes("Дай треку поиграть"));
        await t.cmd("wave_like");
        check("held track: like still works", t.calls.wave[0] === true);
    }
    // --- громкость
    {
        const t = world({ volume: 0.5 });
        await sleep(20);
        await t.cmd("volume_up");
        let r = t.results().pop();
        check("volume up +5%", Math.abs(t.vol - 0.55) < 1e-9 && r.status === "volume" && r.volume === 55 && r.muted === false, JSON.stringify(r));
        t.setVol(0.98);
        await t.cmd("volume_up");
        check("volume clamps at 100", t.vol === 1 && t.results().pop().volume === 100);
        t.setVol(0.02);
        await t.cmd("volume_down");
        check("volume clamps at 0", t.vol === 0);
        t.setVol(0.3);
        await t.cmd("toggle_mute");
        r = t.results().pop();
        check("mute toggles + header", t.muted && r.muted === true && r.header === "Звук выключен");
        await t.cmd("toggle_mute");
        r = t.results().pop();
        check("unmute returns the volume and shows it", t.vol === 0.3 && r.muted === false && r.volume === 30, JSON.stringify(r));
        t.w.__sfVolumeCrossfading = true;
        const before = t.vol;
        await t.cmd("volume_down");
        check("crossfade lock respected", t.vol === before);
    }
    {
        // Настоящий Spotify применяет громкость с задержкой: HUD ждёт, а не показывает старое
        const t = world({ volume: 0.8, volumeLag: 120 });
        await sleep(20);
        await t.cmd("toggle_mute", 300);
        let r = t.results().pop();
        check("slow Spotify: HUD says muted", t.muted && r.muted === true && r.header === "Звук выключен", JSON.stringify(r));
        const clicks = t.calls.mute;
        await t.cmd("volume_up", 300);
        r = t.results().pop();
        check("volume up while muted: 5%, not a jump back to 80%", Math.abs(t.vol - 0.05) < 1e-9 && r.volume === 5 && r.muted === false && t.calls.mute === clicks, `${t.vol} ${JSON.stringify(r)}`);
    }
    // --- авто-HUD при смене трека
    {
        const t = world();
        await sleep(20);
        t.w.Spicetify.Player.data.item = t.track("2");
        t.fire("songchange");
        await sleep(350);
        check("no now-playing in first 4s after load", !t.results().some((m) => m.status === "nowplaying"));
        // имитируем, что расширение загружено давно
        const realNow = Date.now;
        t.w.Date.now = () => realNow() + 10000;
        global.Date.now = t.w.Date.now;
        t.w.Spicetify.Player.data.item = t.track("3");
        t.fire("songchange");
        await sleep(350);
        let np = t.results().filter((m) => m.status === "nowplaying");
        check("now-playing sent on track change", np.length === 1 && np[0].title === "Song 3" && np[0].kind === "music" && np[0].header === "Сейчас играет" && np[0].cover.includes("/m3"), JSON.stringify(np[0]));
        t.fire("songchange");
        await sleep(350);
        check("same uri twice -> one HUD", t.results().filter((m) => m.status === "nowplaying").length === 1);
        await t.cmd("next_track", 750);
        np = t.results().filter((m) => m.status === "nowplaying");
        const pb = t.results().filter((m) => m.status === "playback");
        check("hotkey next: playback HUD only, auto suppressed", np.length === 1 && pb.length === 1 && pb[0].kind === "next" && pb[0].header === "Следующий трек", JSON.stringify(pb));
        global.Date.now = realNow;
    }
    // --- F7 (quick_add): сообщает пульту волны, чтобы кнопка «В плейлист» позеленела
    {
        const silent = [];
        const playlist = ["spotify:track:old"];
        const t = world({
            store: { "sqa:targetPlaylistUri": "spotify:playlist:target", "sqa:targetPlaylistName": "Солянка" },
            playlistApi: { getContents: async () => ({ items: playlist.map((uri) => ({ uri })) }), add: async (pl, uris, _, opts) => { playlist.push(...uris); silent.push(opts?.silent); } },
        });
        const events = [];
        t.w.addEventListener("sf:quickadd", (e) => events.push(e.detail));
        await sleep(20);
        await t.cmd("quick_add");
        check("F7 adds the track", playlist.includes("spotify:track:1"), playlist.join(","));
        check("F7 asks Spotify not to show its own «added» on top of ours", silent.length === 1 && silent[0] === true, JSON.stringify(silent));
        check("F7 announces sf:quickadd «added» with track and playlist", events.length === 1 && events[0].status === "added" && events[0].trackUri === "spotify:track:1" && events[0].targetUri === "spotify:playlist:target", JSON.stringify(events));
        await t.cmd("quick_add");
        check("F7 on a track already there announces «duplicate»", events.length === 2 && events[1].status === "duplicate" && events[1].trackUri === "spotify:track:1", JSON.stringify(events[1]));
    }
    // --- F7 на большом плейлисте под нагрузкой: полное чтение длится секунды, точечный запрос — нет
    {
        const playlist = Array.from({ length: 3000 }, (_, i) => "spotify:track:old" + i);
        let full = 0;
        const t = world({
            core: true,
            store: { "sqa:targetPlaylistUri": "spotify:playlist:target", "sqa:targetPlaylistName": "Солянка" },
            playlistApi: {
                getContents: async (_, o) => { if (!o?.limit) { full++; await sleep(3000); } return { items: playlist.slice(0, o?.limit || playlist.length).map((uri) => ({ uri })) }; },
                getItem: async (_, u) => (playlist.includes(u) ? { uri: u } : null),
                add: async (pl, uris) => { await sleep(60); playlist.push(...uris); },
            },
        });
        await sleep(20);
        const state = t.sent.filter((m) => m.type === "state").pop();
        check("state tells the tray what is playing", state.title === "Song 1" && state.artist === "Artist" && state.album === "Album 1", JSON.stringify(state));
        t.cmd("quick_add", 0, { sentAt: Date.now() - 500 });
        await sleep(10);
        await t.cmd("quick_add", 250);
        const r = t.results();
        const added = r.find((m) => m.status === "added");
        check("F7 doesn't wait for the whole playlist", Boolean(added) && full === 0, JSON.stringify(r.map((m) => m.status)) + " full " + full);
        check("a second press meanwhile is «busy», not a second copy", r.some((m) => m.status === "busy") && playlist.filter((u) => u === "spotify:track:1").length === 1);
        check("the log gets the time of every step", added?.waitMs >= 500 && added.waitMs < 1500 && added.checkMs >= 0 && added.addMs >= 50, JSON.stringify([added?.waitMs, added?.checkMs, added?.addMs]));
        t.w.Spicetify.Player.data.item = t.track("old2500");
        await t.cmd("quick_add");
        check("a duplicate in the middle of the playlist is found", t.results().pop().status === "duplicate" && full === 0, JSON.stringify(t.results().pop()));
    }
    console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
    process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

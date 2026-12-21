const fs = require("fs");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function boot(saved) {
    const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window;
    const store = saved ? { "sf:autoSkip_v1": JSON.stringify(saved) } : {};
    const st = { nexts: 0, notes: [], ls: [], ctx: "spotify:playlist:mix", provider: "context" };
    w.Spicetify = {
        Player: {
            data: { item: null, context: { uri: "" } },
            addEventListener: (ev, f) => { if (ev === "songchange") st.ls.push(f); },
            next: () => { st.nexts++; },
        },
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        PopupModal: { display() {}, hide() {} },
        Menu: { Item: function () { this.register = () => {}; } },
        showNotification: (t) => st.notes.push(t),
    };
    w.eval(src);
    const play = async (name, opts = {}) => {
        w.Spicetify.Player.data.item = { uri: opts.uri || "spotify:track:" + name.replace(/\W/g, ""), name, artists: [{ name: opts.artist || "Someone" }], album: { name: opts.album || "Album" }, duration: { milliseconds: opts.ms || 200000 }, provider: opts.provider || st.provider };
        w.Spicetify.Player.data.context = { uri: opts.ctx || st.ctx };
        st.ls.forEach((f) => f());
        await sleep(200);
    };
    return { w, st, store, play };
}

(async () => {
    const A = boot(null);
    const R = (name, extra = {}) => A.w.__sfAutoSkip.reasonFor({ uri: "spotify:track:x", name, artists: [{ name: extra.artist || "a" }], album: { name: extra.album || "" }, duration: { milliseconds: extra.ms || 200000 } });
    check("sped up skipped", !!R("Song (Sped Up)"));
    check("nightcore skipped", !!R("Nightcore - Song"));
    check("slowed + reverb skipped", !!R("Song - slowed + reverb"));
    check("karaoke skipped", !!R("Song (Karaoke Version)"));
    check("'in the style of' skipped", !!R("Song (In the Style of Adele)"));
    check("normal song kept", !R("Speed of Sound") && !R("Upspeed") && !R("Reverberation Theme"), [R("Speed of Sound"), R("Upspeed"), R("Reverberation Theme")].join("|"));
    check("live off by default", !R("Song - Live at Wembley"));
    check("short skit skipped (<45 s)", !!R("Intro", { ms: 30000 }));
    check("normal-length kept", !R("Intro", { ms: 120000 }));

    // Live rule: real live versions only
    const L = boot({ rules: { live: true } });
    const RL = (name, album = "") => L.w.__sfAutoSkip.reasonFor({ uri: "spotify:track:x", name, artists: [], album: { name: album }, duration: { milliseconds: 200000 } });
    check("live: '- Live' and '(Live)' skipped", !!RL("Song - Live") && !!RL("Song (Live)") && !!RL("Song", "Live at Red Rocks"));
    check("live: studio titles kept", !RL("Live Forever") && !RL("I Live") && !RL("Live and Let Die"), [RL("Live Forever"), RL("I Live"), RL("Live and Let Die")].join("|"));

    // Real skipping
    await A.play("Song (Sped Up)");
    check("plays: sped up → next()", A.st.nexts === 1 && /Пропущено/.test(A.st.notes[0] || ""), A.st.notes.join(" / "));
    // Защита «Моей волны» после «Не то» правилам авто-скипа не мешает
    const H = boot(null);
    let heldTrack = true;
    H.w.__sfMyWave = { releaseSkipGuard: () => { heldTrack = false; } };
    const plainNext = H.w.Spicetify.Player.next;
    H.w.Spicetify.Player.next = () => { if (!heldTrack) plainNext(); };
    await H.play("Held (Sped Up)");
    check("a rule skips even a track held by the wave", H.st.nexts === 1);
    await A.play("Good Song");
    check("normal track not skipped", A.st.nexts === 1);
    // back to the skipped one → it stays
    await A.play("Song (Sped Up)");
    check("back to a skipped track lets it play", A.st.nexts === 1);
    // albums are left alone by default
    await A.play("Interlude", { ms: 20000, ctx: "spotify:album:1" });
    check("album: skit not skipped (scope noAlbums)", A.st.nexts === 1);
    await A.play("Interlude 2", { ms: 20000, ctx: "spotify:album:1", provider: "autoplay" });
    check("autoplay after album counts as recs → skipped", A.st.nexts === 2);

    // Loop guard
    const G = boot(null);
    for (let i = 0; i < 9; i++) await G.play("Nightcore " + i);
    check("loop guard: stops after 6 skips in 15 s", G.st.nexts === 6 && G.st.notes.some((t) => /пауза/.test(t)), `nexts=${G.st.nexts}`);

    // Blacklists + scope recsOnly
    const K = boot({ artists: ["Bad Artist"], words: ["8d audio"], scope: "recsOnly" });
    await K.play("Fine", { artist: "bad artist" });
    check("recsOnly: own playlist untouched", K.st.nexts === 0);
    await K.play("Fine", { artist: "bad artist", ctx: "spotify:internal:spotifeatures-wave:1", uri: "spotify:track:fine2" });
    check("recsOnly: blacklisted artist skipped in wave (case-insensitive)", K.st.nexts === 1, K.st.notes.join(" / "));
    await K.play("Song 8D Audio", { ctx: "spotify:station:x" });
    check("word blacklist", K.st.nexts === 2);

    // Disabled + HUD hint + wave exclusion
    const D = boot({ enabled: false });
    await D.play("Song (Sped Up)");
    check("disabled → nothing skipped", D.st.nexts === 0);
    check("wave exclusion uses same rules", A.w.__sfAutoSkip.shouldExclude({ uri: "spotify:track:q", name: "X (Nightcore)", artists: ["a"], durationMs: 200000 }) && !D.w.__sfAutoSkip.shouldExclude({ uri: "spotify:track:q", name: "X (Nightcore)", artists: ["a"], durationMs: 200000 }));
    A.w.Spicetify.Player.data.item = { uri: "spotify:track:zz", name: "Y (Sped Up)", artists: [], duration: { milliseconds: 200000 } };
    A.w.Spicetify.Player.data.context = { uri: "spotify:playlist:p" };
    A.st.ls.forEach((f) => f());
    check("willSkip true right after songchange (HUD stays quiet)", A.w.__sfAutoSkip.willSkip("spotify:track:zz"));
    check("local files never skipped", !A.w.__sfAutoSkip.reasonFor({ uri: "spotify:local:a:b:Song+Sped+Up:100", name: "Song (Sped Up)", artists: [] }));

    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
    process.exit(fail ? 1 : 0);
})();

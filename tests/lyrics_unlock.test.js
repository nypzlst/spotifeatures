// lyricsVisual.js: «Текст» button for tracks without lyrics opens the cover cinema view
const fs = require("fs");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function world({ npvOpen, hasLyrics, extensions, hurry }) {
    const dom = new JSDOM(`<!doctype html><body><div class="Root__top-container">
        <div class="Root__main-view"></div>
        ${npvOpen ? '<aside class="Root__right-sidebar"><button aria-label="Развернуть" id="exp"></button></aside>' : ""}
        <footer class="Root__now-playing-bar"><button data-testid="control-button-npv" id="npv"></button><button data-testid="lyrics-button" id="ly"></button></footer>
    </div></body>`, { runScripts: "outside-only", pretendToBeVisual: true, url: "https://xpui.app.spotify.com/" });
    const w = dom.window;
    const st = { pushed: [], songListeners: [], expandClicks: 0, npvClicks: 0 };
    w.Spicetify = {
        Player: { data: { item: { uri: "spotify:track:a", name: "Alpha", artists: [{ name: "C418" }], metadata: hasLyrics === undefined ? {} : { has_lyrics: String(hasLyrics) } } }, addEventListener: (ev, f) => { if (ev === "songchange") st.songListeners.push(f); } },
        LocalStorage: { get: () => null, set() {} },
        Platform: { History: { location: { pathname: "/" }, push: (p) => st.pushed.push(p), listen() {} } },
        Config: extensions && { extensions },
        showNotification() {},
    };
    w.HTMLCanvasElement.prototype.getContext = () => null;
    w.localStorage.setItem("sf:lyricsModernFlagsInit_v2", "1");
    const d = w.document;
    d.getElementById("npv").addEventListener("click", () => {
        st.npvClicks++;
        // Spotify opens the right panel a moment later
        setTimeout(() => {
            if (d.querySelector(".Root__right-sidebar")) return;
            const aside = d.createElement("aside");
            aside.className = "Root__right-sidebar";
            aside.innerHTML = '<button aria-label="Развернуть" id="exp"></button>';
            d.querySelector(".Root__top-container").appendChild(aside);
            aside.querySelector("#exp").addEventListener("click", () => st.expandClicks++);
        }, 200);
    });
    const exp = d.getElementById("exp");
    if (exp) exp.addEventListener("click", () => st.expandClicks++);
    if (hurry) { // the wait for Zen Mode passes 40 times faster
        const real = w.setTimeout.bind(w), t0 = w.Date.now(), now = w.Date.now.bind(w.Date);
        w.setTimeout = (f, ms, ...a) => real(f, ms / 40, ...a);
        w.Date.now = () => t0 + (now() - t0) * 40;
    }
    w.eval(src);
    return { w, d, st };
}

(async () => {
    // Spotify greys the button out later, while the user is on Home
    const A = world({ npvOpen: true, hasLyrics: undefined });
    await sleep(50);
    const ly = A.d.getElementById("ly");
    ly.setAttribute("disabled", ""); ly.disabled = true;
    await sleep(80);
    check("late-disabled button gets unlocked (player bar observer)", !ly.disabled && !ly.hasAttribute("disabled") && ly.dataset.sfWasDisabled === "1");
    ly.click();
    check("click with panel open → cinema (expand)", A.st.expandClicks === 1 && A.st.pushed.length === 0, JSON.stringify(A.st));

    // Right panel closed: open it, then expand
    const B = world({ npvOpen: false, hasLyrics: false });
    await sleep(50);
    B.d.getElementById("ly").click();
    await sleep(700);
    check("panel closed → opens «Сейчас играет» then cinema", B.st.npvClicks === 1 && B.st.expandClicks === 1 && B.st.pushed.length === 0, JSON.stringify(B.st));

    // Second no-lyrics track in a row: button never re-disabled, metadata says no lyrics
    const C = world({ npvOpen: true, hasLyrics: false });
    await sleep(50);
    C.st.songListeners.forEach((f) => f());
    C.d.getElementById("ly").click();
    check("no-lyrics by metadata even when button stays enabled", C.st.expandClicks === 1);

    // Track WITH lyrics: we don't intercept
    const D = world({ npvOpen: true, hasLyrics: true });
    await sleep(50);
    let reached = false;
    D.d.addEventListener("click", () => { reached = true; });
    D.d.getElementById("ly").click();
    check("track with lyrics: native button untouched", D.st.expandClicks === 0 && reached);

    // The lyrics are on screen before Spicetify knows the track: the card fills in as soon as it does
    const I = world({ npvOpen: true, hasLyrics: true });
    const playing = I.w.Spicetify.Player.data;
    I.w.Spicetify.Player.data = null;
    const cinema = I.d.createElement("div");
    cinema.className = "Root__cinema-view";
    cinema.innerHTML = '<div><p class="J4_kkGYm5hjbZlztykxr"><span class="lyrics-lyricsContent-text">la</span></p></div>';
    I.d.querySelector(".Root__top-container").appendChild(cinema);
    await sleep(600);
    const cardTitle = () => cinema.querySelector(".sf-lyrics-track-title")?.textContent;
    check("no track data yet: the card is there, but empty", cardTitle() === "", String(cardTitle()));
    I.w.Spicetify.Player.data = playing;
    cinema.appendChild(I.d.createElement("i"));
    await sleep(600);
    check("track data arrived: the card shows the track", cardTitle() === "Alpha", String(cardTitle()));

    // Split Zen Mode (Spotify Rofls) is enabled: our lyrics view stays out of the way completely
    const styled = (x) => x.d.documentElement.hasAttribute("data-sf-lyrics-mode") && x.d.head.querySelector("style") !== null;
    const E = world({ npvOpen: true, hasLyrics: false, extensions: ["myWave.js", "split-zen-mode.js"] });
    await sleep(50);
    let native = 0;
    E.d.addEventListener("click", (e) => { if (!e.target.closest("[data-tab]")) native++; });
    E.d.getElementById("ly").click();
    check("with Split Zen Mode: none of our lyrics view", !styled(E) && E.d.head.querySelector("style") === null && E.st.expandClicks === 0);
    check("Zen Mode hasn't started yet: the click is Spotify's", native === 1);
    // its globals appear later; it opens on the playlist by default
    const zen = { opened: 0 };
    const overlay = E.d.createElement("div");
    overlay.innerHTML = '<button data-tab="playlist" class="active"></button><button data-tab="lyrics"></button>';
    const [listTab, lyrTab] = overlay.children;
    lyrTab.addEventListener("click", () => { zen.tab = (zen.tab || 0) + 1; listTab.className = ""; lyrTab.className = "active"; });
    E.d.body.appendChild(overlay);
    E.w.__spicetifySplitZen = { open: () => zen.opened++, getOverlay: () => overlay };
    const lyE = E.d.getElementById("ly");
    lyE.disabled = true;
    await sleep(700);
    check("the button works for tracks without Spotify lyrics too", !lyE.disabled && /Zen/.test(lyE.title), lyE.title);
    native = 0;
    lyE.click();
    check("lyrics button opens Zen Mode on its lyrics tab, not Spotify's lyrics", zen.opened === 1 && zen.tab === 1 && native === 0 && E.st.expandClicks === 0);
    lyE.click();
    check("the lyrics tab isn't clicked again when it is already there", zen.opened === 2 && zen.tab === 1);
    lyE.dataset.active = "true";
    lyE.click();
    check("Spotify's lyrics are open: the same click closes them under Zen Mode", zen.opened === 3 && native === 1);
    E.w.Spicetify.Locale = { _dictionary: { "web-player.now-playing-view.lyrics.cinema-mode": "Кинотеатр!" } };
    const card = E.d.createElement("section");
    card.dataset.testid = "lyrics-npv-section";
    card.innerHTML = '<button aria-label="Кинотеатр!"></button><button aria-label="Подробнее"></button>';
    E.d.body.appendChild(card);
    native = 0;
    card.children[0].click(); card.children[1].click();
    check("the right panel's lyrics card opens Zen Mode, its other buttons stay", zen.opened === 4 && native === 1);
    lyE.dataset.active = "false"; lyE.disabled = true;
    E.st.songListeners.forEach((f) => f());
    check("next track: the button is unlocked again", E.st.songListeners.length === 1 && !lyE.disabled);

    // the plugin is enabled but never starts: our view comes back by itself
    const zenOn = ["myWave.js", "split-zen-mode.js"];
    const G = world({ npvOpen: true, hasLyrics: false, extensions: zenOn, hurry: true });
    await sleep(100);
    check("while Zen Mode may still start, our view waits", !styled(G) && G.w.__sfLyricsVisual.ownView() === false);
    await sleep(900);
    check("Zen Mode didn't start: our lyrics view is on", styled(G) && G.w.__sfLyricsVisual.ownView() === true);
    G.d.getElementById("ly").click();
    check("and handles the lyrics button as without the plugin", G.st.expandClicks === 1);
    let late = 0;
    G.w.__spicetifySplitZen = { open: () => late++, isOpen: () => true };
    G.d.getElementById("ly").click();
    check("Zen Mode started late: the button opens it, and only it", late === 1 && G.st.expandClicks === 1, JSON.stringify([late, G.st.expandClicks]));

    // it started, but breaks when opened
    const broken = { "throws": { open: () => { throw new Error("boom"); } }, "stays closed": { open() {}, isOpen: () => false } };
    for (const [how, api] of Object.entries(broken)) {
        const H = world({ npvOpen: true, hasLyrics: true, extensions: zenOn });
        let closed = 0, spotify = 0;
        H.w.__spicetifySplitZen = { ...api, close: () => closed++ };
        H.w.console.warn = () => {};
        H.d.addEventListener("click", () => spotify++);
        await sleep(50);
        check(`Zen Mode ${how}: not styled before the click`, !styled(H));
        H.d.getElementById("ly").click();
        check(`Zen Mode ${how}: Spotify's lyrics open with our view`, styled(H) && spotify === 1 && closed === 1, JSON.stringify([styled(H), spotify, closed]));
    }

    const F = world({ npvOpen: true, hasLyrics: true, extensions: ["myWave.js", "zen-atmosphere.js"] });
    check("other plugins don't switch it off", styled(F));

    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
    process.exit(fail ? 1 : 0);
})();

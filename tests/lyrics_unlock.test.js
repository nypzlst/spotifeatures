// lyricsVisual.js: «Текст» button for tracks without lyrics opens the cover cinema view
const fs = require("fs");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function world({ npvOpen, hasLyrics, extensions }) {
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

    // Split Zen Mode (Spotify Rofls) is enabled: our lyrics view stays out of the way completely
    const styled = (x) => x.d.documentElement.hasAttribute("data-sf-lyrics-mode") && x.d.head.querySelector("style") !== null;
    const E = world({ npvOpen: true, hasLyrics: false, extensions: ["myWave.js", "split-zen-mode.js"] });
    await sleep(50);
    E.d.getElementById("ly").click();
    check("with Split Zen Mode: no styles, no attributes, no click handling", !styled(E) && E.d.head.querySelector("style") === null && E.st.expandClicks === 0 && E.st.songListeners.length === 0);
    const F = world({ npvOpen: true, hasLyrics: true, extensions: ["myWave.js", "zen-atmosphere.js"] });
    check("other plugins don't switch it off", styled(F));

    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
    process.exit(fail ? 1 : 0);
})();

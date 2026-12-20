// Harness: extracts fadeVolumeTo + switchMusicForPhase from focusDj.js and runs them with stubs.
// Usage: node focusdj.test.js <path-to-focusDj.js>
const fs = require("fs");
const src = fs.readFileSync(process.argv[2], "utf8");
const start = src.indexOf("    async function fadeVolumeTo(");
const end = src.indexOf("    function startPomodoroSession(");
if (start < 0 || end < 0) throw new Error("functions not found");
const body = src.slice(start, end);

let failures = 0;
const check = (name, cond, extra = "") => {
    console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
    if (!cond) failures++;
};

async function scenario(userVolume, source) {
    const log = [];
    let vol = userVolume;
    let playing = true;
    const Spicetify = {
        Player: {
            getVolume: () => vol,
            setVolume: (v) => { vol = v; log.push(v); },
            isPlaying: () => playing,
            pause: () => { playing = false; },
            playUri: async () => {},
            setShuffle: () => {},
            data: {},
            getProgress: () => 0,
        },
        Platform: {},
    };
    const factory = new Function(
        "Spicetify", "window",
        `let isCrossfading = false; let baselineVolume = 0.75; const phaseResumeMemory = {};
         const PAUSE_ON_BREAK = "__pause__";
         const sleep = () => Promise.resolve();
         const loadSettings = () => ({ smoothFade: true, soundChime: false, enableShuffle: false, focusSource: ${JSON.stringify(source)}, breakSource: ${JSON.stringify(source)} });
         const playGentlePhaseChime = () => {};
         const saveCurrentPlaybackToPhaseMemory = () => {};
         const resolveSourceToPlaylistUri = async (s) => "spotify:playlist:X";
         ${body}
         return switchMusicForPhase;`
    );
    const switchMusicForPhase = factory(Spicetify, {});
    await switchMusicForPhase("break", "focus");
    return { max: Math.max(...log), final: vol };
}

(async () => {
    for (const v of [0.05, 0.02, 0.0, 0.3]) {
        const r = await scenario(v, "spotify:playlist:X");
        check(`switch playlist @ ${v * 100}%: never louder than user, ends at user volume`, r.max <= v + 1e-9 && Math.abs(r.final - v) < 1e-9, `max=${r.max.toFixed(3)} final=${r.final.toFixed(3)}`);
        const p = await scenario(v, "__pause__");
        check(`pause-on-break @ ${v * 100}%: never louder than user, ends at user volume`, p.max <= v + 1e-9 && Math.abs(p.final - v) < 1e-9, `max=${p.max.toFixed(3)} final=${p.final.toFixed(3)}`);
    }
    console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
    process.exit(failures ? 1 : 0);
})();

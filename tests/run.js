// Запуск всех тестов SpotiFeatures: node tests/run.js [фильтр...]
// Каждый тест — отдельный процесс (jsdom + мок Spicetify), код выхода 0 = прошёл.
// Параллельно не больше 4: под большой нагрузкой анализ в mywave_exp упирается в таймауты.
"use strict";
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const os = require("os");

const root = path.join(__dirname, "..");
const ext = (f) => path.join(root, "extension", f);
const extDir = path.join(root, "extension");

// тест -> аргументы (какой файл расширения он проверяет)
const TESTS = {
    "autoskip": [ext("autoSkip.js")],
    "bridge": [ext("quickAddPlaylist.js")],
    "bridge_hud": [ext("quickAddPlaylist.js")],
    "core": [extDir],
    "core_mute": [ext("sfCore.js")],
    "dedup": [ext("smartDeduplicator.js")],
    "focusdj": [ext("focusDj.js")],
    "genre_explorer": [ext("genreExplorer.js")],
    "hub": [ext("buttonHub.js")],
    "lyrics_health": [ext("lyricsVisual.js"), ext("sfCore.js")],
    "lyrics_unlock": [ext("lyricsVisual.js")],
    "mywave": [ext("myWave.js")],
    "mywave_add": [ext("myWave.js")],
    "mywave_card": [ext("myWave.js")],
    "mywave_queue": [ext("myWave.js")],
    "mywave_precision": [ext("myWave.js")],
    "mywave_reload": [ext("myWave.js")],
    "mywave_versions": [ext("myWave.js")],
    "mywave_axes": [ext("myWave.js")],
    "mywave_back": [ext("myWave.js")],
    "mywave_beat": [ext("myWave.js")],
    "mywave_exp": [ext("myWave.js")],
    "mywave_learning": [ext("myWave.js"), ext("listeningStats.js")],
    "mywave_restore": [ext("myWave.js")],
    "mywave_shuffle": [ext("myWave.js")],
    "mywave_skips": [ext("myWave.js")],
    "mywave_three": [ext("myWave.js")],
    "mywave_transport": [ext("myWave.js")],
    "mywave_wider": [ext("myWave.js")],
    "popup_modal": [],
    "quickadd_modal": [ext("quickAddPlaylist.js")],
    "search_dropdown": [ext("searchDropdown.js")],
    "splitter_core": [extDir],
    "stats": [ext("listeningStats.js")],
    "theme_layers": [ext("themeStudio.js"), ext("sfCore.js")],
    "theme_modal": [ext("themeStudio.js")],
    "ui_tweaks": [ext("uiTweaks.js")],
    "volume_saver": [ext("volumeSaver.js")],
    "wincontrols": [ext("themeStudio.js"), ext("myWave.js")],
    "wincontrols_startup": [ext("themeStudio.js")],
    "ytm_inbox": [ext("ytmInbox.js")],
};

// У волны два подбора, обычный и «Супер-волна»: все обещания волны (очередь, фильтры, вокал, новые артисты…)
// проверяем и с ней. Тест получает один файл, где ядро waveBrain.js стоит перед myWave.js
const superDir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-super-"));
const superWave = path.join(superDir, "myWave.js");
// «Супер-волна» включается кнопкой, а здесь она включена сразу
const superSource = fs.readFileSync(ext("myWave.js"), "utf8").replace('engine: "classic",', 'engine: "super",');
if (!superSource.includes('engine: "super",')) throw new Error("run.js: в myWave.js не нашёлся engine по умолчанию");
fs.writeFileSync(superWave, fs.readFileSync(ext("waveBrain.js"), "utf8") + "\n" + superSource);
process.on("exit", () => { try { fs.unlinkSync(superWave); fs.rmdirSync(superDir); } catch (_) {} });
for (const [n, args] of Object.entries(TESTS)) if (n === "mywave" || n.startsWith("mywave_")) TESTS[`super:${n}`] = [superWave, ...args.slice(1)];
TESTS["wave_brain"] = [ext("waveBrain.js"), superWave];
TESTS["mywave_presets"] = [superWave, ext("listeningStats.js")]; // только «Супер-волна»: у обычной пресеты прежние
const fileOf = (n) => path.join(__dirname, `${n.replace("super:", "")}.test.js`);

// --changed a.js b.js … : только тесты, которые читают эти файлы (для pre-commit).
// sfCore.js грузят почти все тесты, поэтому его изменение запускает всё.
const DIR_READS = { core: ["sfCore.js", "settingsCenter.js"], splitter_core: ["smartSplitter.js", "sfCore.js"] };
function testsForChanged(files) {
    const base = files.map((f) => path.basename(f));
    if (base.includes("sfCore.js") || base.includes("run.js") || base.includes("package.json")) return Object.keys(TESTS);
    // Общие моки тестов (tests/*_mock.js): запускаем тесты, которые их подключают
    const mocks = base.filter((b) => b.endsWith("_mock.js")).map((b) => `./${b.slice(0, -3)}"`);
    const usesMock = (n) => mocks.length > 0 && mocks.some((m) => fs.readFileSync(fileOf(n), "utf8").includes(m));
    return Object.keys(TESTS).filter((n) => {
        if (base.includes(path.basename(fileOf(n))) || usesMock(n)) return true;
        if (base.includes("waveBrain.js") && TESTS[n].includes(superWave)) return true;
        const reads = DIR_READS[n] || TESTS[n].map((a) => path.basename(a));
        return reads.some((r) => base.includes(r));
    });
}
const argv = process.argv.slice(2);
const names = argv[0] === "--changed"
    ? testsForChanged(argv.slice(1))
    : Object.keys(TESTS).filter((n) => !argv.length || argv.some((f) => n.includes(f)));
if (!names.length) { console.log("тестов для этих файлов нет"); process.exit(0); }
const PARALLEL = Number(process.env.SF_TEST_PARALLEL) || 4;
// Тесты с реальными таймаутами анализа: под параллельной нагрузкой анализ не успевает, и тест флакает —
// запускаем их по одному, после остальных
const SERIAL = new Set(["mywave_exp", "super:mywave_exp"]);
const TIMEOUT_MS = 120000;

function runOne(name) {
    return new Promise((resolve) => {
        const t0 = Date.now();
        let out = "";
        const child = spawn(process.execPath, [fileOf(name), ...TESTS[name]], { cwd: root });
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", (d) => (out += d));
        const timer = setTimeout(() => { out += "\n[таймаут]"; child.kill(); }, TIMEOUT_MS);
        child.on("close", (code) => {
            clearTimeout(timer);
            resolve({ name, ok: code === 0, ms: Date.now() - t0, out });
        });
    });
}

(async () => {
    const results = [];
    const report = (r) => {
        results.push(r);
        console.log(`${r.ok ? "ok  " : "FAIL"}  ${r.name.padEnd(24)} ${(r.ms / 1000).toFixed(1)}s`);
    };
    const queue = names.filter((n) => !SERIAL.has(n));
    const workers = Array.from({ length: Math.min(PARALLEL, queue.length) }, async () => {
        while (queue.length) report(await runOne(queue.shift()));
    });
    await Promise.all(workers);
    for (const n of names.filter((x) => SERIAL.has(x))) report(await runOne(n));
    const failed = results.filter((r) => !r.ok);
    for (const r of failed) {
        console.log(`\n──── ${r.name} ────`);
        console.log(r.out.split("\n").filter((l) => !/^PASS\b/.test(l)).slice(-25).join("\n"));
    }
    console.log(`\n${results.length - failed.length}/${results.length} тестов прошли`);
    process.exit(failed.length ? 1 : 0);
})();

// Выпуск версии: node tools/release.js 1.6.0
// 1) проверяет, что рабочая копия чистая и мы на main; 2) прописывает версию в package.json, sfCore.js и трей-агент;
// 3) переносит «[Unreleased]» в CHANGELOG.md под новую версию; 4) коммит + тег vX.Y.Z (без push).
"use strict";
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const root = path.join(__dirname, "..");
const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" }).trim();
const die = (m) => { console.error("✗ " + m); process.exit(1); };

const v = (process.argv[2] || "").replace(/^v/, "");
if (!/^\d+\.\d+\.\d+$/.test(v)) die("укажи версию: node tools/release.js 1.6.0");
if (git("status", "--porcelain")) die("есть незакоммиченные изменения");
if (git("rev-parse", "--abbrev-ref", "HEAD") !== "main") die("выпускать версию нужно из main");
if (git("tag", "--list", `v${v}`)) die(`тег v${v} уже есть`);

const pkgPath = path.join(root, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
pkg.version = v;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");

const corePath = path.join(root, "extension", "sfCore.js");
const core = fs.readFileSync(corePath, "utf8");
if (!/release: "[^"]+"/.test(core)) die("в sfCore.js нет поля release");
fs.writeFileSync(corePath, core.replace(/release: "[^"]+"/, `release: "${v}"`));

const trayPath = path.join(root, "tray-helper", "SpotifyQuickAddTray.cs");
const tray = fs.readFileSync(trayPath, "utf8");
if (!/BuiltVersion = "[^"]+"/.test(tray)) die("в SpotifyQuickAddTray.cs нет BuiltVersion");
fs.writeFileSync(trayPath, tray.replace(/BuiltVersion = "[^"]+"/, `BuiltVersion = "${v}"`));

const clPath = path.join(root, "CHANGELOG.md");
const cl = fs.readFileSync(clPath, "utf8");
const m = cl.match(/## \[Unreleased\]\r?\n([\s\S]*?)(?=\r?\n## \[)/);
if (!m || !m[1].trim()) die("в CHANGELOG.md пустой раздел [Unreleased] — опиши изменения");
const today = new Date().toISOString().slice(0, 10);
fs.writeFileSync(clPath, cl.replace(m[0], `## [Unreleased]\n\n## [${v}] — ${today}\n${m[1].trim()}\n`));

git("add", "package.json", "extension/sfCore.js", "tray-helper/SpotifyQuickAddTray.cs", "CHANGELOG.md");
git("commit", "-m", `release: v${v}`);
git("tag", "-a", `v${v}`, "-m", `SpotiFeatures v${v}`);
console.log(`✓ v${v}: коммит и тег созданы. Отправить: git push origin main --follow-tags`);

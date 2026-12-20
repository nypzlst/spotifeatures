// node --check для всех расширений + обязательная шапка "// NAME:" и запрет eval/new Function
"use strict";
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const dir = path.join(__dirname, "..", "extension");
let fail = 0;
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".js"))) {
    const p = path.join(dir, f);
    const src = fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "");
    const errs = [];
    if (!src.startsWith("// NAME:")) errs.push("нет шапки // NAME:");
    if (/\beval\(|new Function\(/.test(src)) errs.push("eval/new Function");
    try { execFileSync(process.execPath, ["--check", p], { stdio: "pipe" }); }
    catch (e) { errs.push("синтаксис: " + String(e.stderr).split("\n").slice(0, 4).join(" ")); }
    console.log(`${errs.length ? "FAIL" : "ok  "}  ${f}${errs.length ? "  — " + errs.join("; ") : ""}`);
    if (errs.length) fail++;
}
// Версия в ядре совпадает с package.json (её показывает Центр управления и отчёт)
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")).version;
const rel = (fs.readFileSync(path.join(dir, "sfCore.js"), "utf8").match(/release: "([^"]+)"/) || [])[1];
console.log(`${rel === pkg ? "ok  " : "FAIL"}  версия: package.json ${pkg}, sfCore.js ${rel || "нет"}`);
if (rel !== pkg) fail++;
const trayVer = (fs.readFileSync(path.join(__dirname, "..", "tray-helper", "SpotifyQuickAddTray.cs"), "utf8").match(/BuiltVersion = "([^"]+)"/) || [])[1];
console.log(`${trayVer === pkg ? "ok  " : "FAIL"}  версия трей-агента: ${trayVer || "нет"}`);
if (trayVer !== pkg) fail++;
// Каждое расширение есть в списках install.ps1 и uninstall.ps1
for (const script of ["install.ps1", "uninstall.ps1"]) {
    const txt = fs.readFileSync(path.join(__dirname, "..", script), "utf8");
    const list = (txt.match(/\$allExtensionFiles\s*=\s*@\(([\s\S]*?)\)/) || [])[1] || "";
    const missing = fs.readdirSync(dir).filter((f) => f.endsWith(".js") && !list.includes(`"${f}"`));
    console.log(`${missing.length ? "FAIL" : "ok  "}  ${script}: список расширений${missing.length ? "  — нет " + missing.join(", ") : ""}`);
    if (missing.length) fail++;
}
process.exit(fail ? 1 : 0);

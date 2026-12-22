// uiTweaks.js: онбординг спрятан, флаги ставятся один раз, выбор пользователя потом не перетирается
const fs = require("fs");
const { JSDOM, VirtualConsole } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Ждём состояние, а не фиксированное время: под нагрузкой (4 теста сразу, CI) паузы «впритык» флакают
const until = async (fn, ms = 8000) => { const t0 = Date.now(); while (!fn() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 10)); return Boolean(fn()); };
const FLAGS = "spicetify-exp-features";

function world({ local = {}, apiBroken = false } = {}) {
    const vc = new VirtualConsole();
    const st = { reloads: 0, overrides: [], activity: [] };
    vc.on("jsdomError", (e) => { if (/navigation/i.test(e.message)) st.reloads++; }); // location.reload() в jsdom
    const dom = new JSDOM("<!doctype html><head></head><body></body>", { runScripts: "outside-only", url: "https://xpui.app.spotify.com/", virtualConsole: vc });
    const w = dom.window;
    for (const [k, v] of Object.entries(local)) w.localStorage.setItem(k, v);
    const store = {};
    const setting = (name) => ({ set: async (v) => { if (apiBroken) throw new Error("no"); st.activity.push(`${name}=${v}`); } });
    w.Spicetify = {
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        Platform: {
            SettingsAPI: { social: { shareListeningActivityInChats: setting("chats"), publishActivity: setting("publish") } },
            RemoteConfigDebugAPI: { setOverride: async (d, v) => { if (apiBroken) throw new Error("no"); st.overrides.push(`${d.name}=${v}`); } },
        },
    };
    w.eval(src);
    const snapshot = () => Object.fromEntries(Array.from({ length: w.localStorage.length }, (_, i) => w.localStorage.key(i)).map((k) => [k, w.localStorage.getItem(k)]));
    return { w, st, store, snapshot, flags: () => JSON.parse(w.localStorage.getItem(FLAGS)) };
}

(async () => {
    // 1. Первый запуск; у пользователя уже есть свои экспериментальные флаги
    const mine = { myFlag: { value: true }, enableNewRecentsPage: { value: false, extra: "keep" } };
    const a = world({ local: { [FLAGS]: JSON.stringify(mine) } });
    await until(() => a.st.reloads);
    const f = a.flags();
    check("онбординг выключен флагами", f.enableDesktopOnboardingChecklist.value === "control" && f.enableSpotifyOnboardingChecklist.value === "control");
    check("история прослушивания и /recents включены", f.enableNewRecentsPage.value === true && f.enableNewListeningActivity.value === "context");
    check("чужие флаги и поля не потеряны", f.myFlag.value === true && f.enableNewRecentsPage.extra === "keep", JSON.stringify(f.myFlag));
    check("те же флаги переданы самому Spotify", a.st.overrides.length === 4, a.st.overrides.join(", "));
    check("один перезапуск страницы", a.st.reloads === 1, String(a.st.reloads));
    check("CSS-запаска вставлена", /onboarding-checklist/.test(a.w.document.getElementById("sf-ui-tweaks-css")?.textContent || ""));
    const done = Number(a.store["onboarding-checklist-completed-at"]);
    check("чек-лист помечен завершённым в прошлом", done > 0 && done < Date.now(), String(done));

    // 2. Второй запуск: ни перезапуска, ни повторного включения того, что пользователь мог выключить
    const b = world({ local: a.snapshot() });
    await sleep(350);
    check("второй запуск не перезагружает Spotify", b.st.reloads === 0 && b.st.overrides.length === 0, JSON.stringify(b.st));
    check("историю прослушивания заново не включает", b.st.activity.length === 0, b.st.activity.join(", "));

    // 3. Битые данные и недоступные API не ломают запуск и не зацикливают перезагрузку
    const c = world({ local: { [FLAGS]: "{broken" } });
    await until(() => c.st.reloads);
    check("битый JSON флагов заменяется рабочим", c.flags().enableNewRecentsPage.value === true && c.st.reloads === 1);
    const d = world({ apiBroken: true });
    await until(() => d.st.reloads);
    const e = world({ local: d.snapshot(), apiBroken: true });
    await sleep(350);
    check("API недоступны → без бесконечной перезагрузки", d.st.reloads === 1 && e.st.reloads === 0, `${d.st.reloads}/${e.st.reloads}`);

    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
    process.exit(fail ? 1 : 0);
})();

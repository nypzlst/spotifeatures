// volumeSaver.js: громкость переживает перезапуск, сброс Spotify, mute и плавные переходы Focus DJ.
// Время в тесте виртуальное: 3,5 с восстановления проходят мгновенно.
const fs = require("fs");
const { JSDOM } = require("jsdom");
const { IDBFactory } = require("fake-indexeddb");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
// Ждём состояние, а не фиксированное время: под нагрузкой (4 теста сразу, CI) паузы «впритык» флакают
const until = async (fn, ms = 8000) => { const t0 = Date.now(); while (!fn() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 10)); return Boolean(fn()); };
const KEY = "sf:savedVolume_v1";

function world({ saved = null, raw = null, volume = 1, before = volume || 1, idb = new IDBFactory(), helper = false } = {}) {
    const dom = new JSDOM('<!doctype html><body><div data-testid="volume-bar"><button id="v"></button></div><button id="other"></button></body>',
        { runScripts: "outside-only", url: "https://xpui.app.spotify.com/" });
    const w = dom.window;
    // виртуальные таймеры
    const clock = { now: 0, seq: 0, jobs: new Map() };
    w.setTimeout = (fn, ms = 0) => { clock.jobs.set(++clock.seq, { at: clock.now + Number(ms), fn }); return clock.seq; };
    w.setInterval = (fn, ms) => { clock.jobs.set(++clock.seq, { at: clock.now + ms, fn, every: ms }); return clock.seq; };
    w.clearTimeout = w.clearInterval = (id) => clock.jobs.delete(id);
    const advance = (ms) => {
        const end = clock.now + ms;
        for (;;) {
            const next = Array.from(clock.jobs).filter(([, j]) => j.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
            if (!next) break;
            const [id, j] = next;
            clock.now = j.at;
            if (j.every) j.at += j.every; else clock.jobs.delete(id);
            j.fn();
        }
        clock.now = end;
    };
    const store = {};
    if (saved) store[KEY] = JSON.stringify(saved);
    if (raw) store[KEY] = raw;
    w.__idbWrites = 0;
    w.indexedDB = {
        open: (...a) => {
            const req = idb.open(...a);
            req.addEventListener("success", () => {
                const db = req.result, tx = db.transaction.bind(db);
                db.transaction = (st, mode) => { const x = tx(st, mode); if (mode === "readwrite") x.addEventListener("complete", () => w.__idbWrites++); return x; };
            });
            return req;
        },
    };
    // Как в Spotify: mute = громкость 0, а «включить звук» возвращает ту, что была перед выключением
    const p = { volume, before };
    const later = (fn) => w.setTimeout(fn, 100); // Spotify применяет команду не мгновенно
    w.Spicetify = {
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        Player: {
            getVolume: () => p.volume,
            setVolume: (v) => { later(() => { p.volume = v; }); },
            getMute: () => p.volume === 0,
            setMute: (on) => { if (on !== (p.volume === 0)) later(() => { if (p.volume) { p.before = p.volume; p.volume = 0; } else p.volume = p.before; }); },
        },
    };
    // MuteHelper из xpui-modules.js: помнит последнюю громкость больше нуля, а без неё — 35%
    const heard = [];
    if (helper) {
        p.before = 0.35;
        const mh = { onVolumeChange: (v) => { heard.push(p.volume); if (v !== 0) p.before = v; } };
        w.Spicetify.Platform = { PlaybackAPI: { getMuteHelper: () => mh } };
    }
    w.console.info = () => {};
    w.eval(src);
    const stored = () => { try { return JSON.parse(store[KEY] || "null"); } catch (_) { return null; } };
    const slide = (v) => {
        w.document.getElementById("v").dispatchEvent(new w.Event("pointerdown", { bubbles: true }));
        p.volume = v;
        w.document.getElementById("v").dispatchEvent(new w.Event("pointerup", { bubbles: true }));
    };
    return { w, p, store, stored, advance, slide, idb, heard };
}

(async () => {
    // 1. Первый запуск: сохранять нечего — запоминаем текущую
    let t = world({ volume: 0.42 });
    await until(() => { t.advance(300); return t.stored(); }); // сначала читает IndexedDB
    check("первый запуск запоминает текущую громкость", t.stored()?.volume === 0.42, t.store[KEY]);

    // 2. Spotify сбрасывает громкость в первые секунды — держим сохранённую и не портим запись
    t = world({ saved: { volume: 0.3, muted: false, ts: 1 }, volume: 1 });
    t.advance(120);
    check("после запуска громкость восстановлена", t.p.volume === 0.3, String(t.p.volume));
    t.advance(500);
    t.p.volume = 1; // Spotify Connect прислал своё
    t.advance(200);
    check("пока держим — чужая громкость не сохраняется", t.stored().volume === 0.3, t.store[KEY]);
    t.advance(500);
    check("сброс от Spotify отменён", t.p.volume === 0.3, String(t.p.volume));

    // 3. Пользователь сам тронул ползунок — больше не вмешиваемся
    t = world({ saved: { volume: 0.3, muted: false, ts: 1 }, volume: 1 });
    t.advance(600);
    t.slide(0.7);
    t.advance(5000);
    check("ползунок пользователя важнее восстановления", t.p.volume === 0.7 && t.stored().volume === 0.7, `${t.p.volume} ${t.store[KEY]}`);
    t.p.volume = 0.55; // горячая клавиша или телефон: событий мыши не было
    t.advance(2600);
    check("изменение без мыши ловится за пару секунд", t.stored().volume === 0.55, t.store[KEY]);

    // 4. localStorage стёрт или испорчен — берём из IndexedDB
    const idb = t.idb;
    await until(() => t.w.__idbWrites >= 2);
    for (const [name, raw] of [["стёрт", null], ["испорчен", "{oops"], ["с мусором", '{"volume":"abc"}'], ["с отрицательной громкостью", '{"volume":-1}']]) {
        const x = world({ raw, volume: 1, idb });
        await until(() => { x.advance(50); return x.stored()?.volume === 0.55 && x.p.volume === 0.55; }, 4000);
        check(`localStorage ${name} → громкость из IndexedDB`, x.p.volume === 0.55 && x.stored()?.volume === 0.55, `${x.p.volume} ${x.store[KEY]}`);
    }
    t = world({ saved: { volume: 7, muted: false }, volume: 0.2 });
    t.advance(120);
    check("громкость больше 100% обрезается", t.p.volume === 1, String(t.p.volume));

    // 5. Плавный переход Focus DJ — не громкость пользователя
    t = world({ saved: { volume: 0.6, muted: false, ts: 1 }, volume: 0.6 });
    t.advance(4000);
    t.w.__sfVolumeCrossfading = true;
    t.p.volume = 0.05;
    t.advance(6000);
    t.w.dispatchEvent(new t.w.Event("beforeunload"));
    check("во время перехода Focus DJ ничего не сохраняется", t.stored().volume === 0.6, t.store[KEY]);
    t.w.__sfVolumeCrossfading = false;
    t.p.volume = 0.6;
    t.advance(3000);
    check("после перехода запись прежняя", t.stored().volume === 0.6, t.store[KEY]);

    // 6. Mute: помним и сам факт, и громкость, к которой возвращаться
    t.w.Spicetify.Player.setMute(true);
    t.advance(3000);
    check("mute не затирает громкость нулём", t.stored().volume === 0.6 && t.stored().muted === true, t.store[KEY]);

    // 7. Закрыли с выключенным звуком, а Spotify запустился на 100%
    t = world({ saved: { volume: 0.4, muted: true, ts: 1 }, volume: 1 });
    t.advance(4000);
    check("звук после перезапуска остаётся выключенным", t.p.volume === 0, String(t.p.volume));
    check("запись о громкости цела", t.stored().volume === 0.4 && t.stored().muted === true, t.store[KEY]);
    t.w.Spicetify.Player.setMute(false);
    t.advance(120);
    check("включил звук → прежние 40%, а не 100%", t.p.volume === 0.4, String(t.p.volume));

    // Spotify сам запустился без звука и прежней громкости не помнит
    t = world({ saved: { volume: 0.8, muted: true, ts: 1 }, volume: 0, helper: true });
    let loud = 0;
    for (let i = 0; i < 80; i++) { t.advance(50); loud = Math.max(loud, t.p.volume); }
    check("запуск уже без звука → звук ни на миг не включился", loud === 0 && t.heard.length > 0 && t.heard.every((v) => v === 0), String(loud));
    t.w.Spicetify.Player.setMute(false);
    t.advance(120);
    check("включил звук → сохранённые 80%, а не 35% от Spotify", t.p.volume === 0.8, String(t.p.volume));
    t = world({ saved: { volume: 0.8, muted: true, ts: 1 }, volume: 0 });
    t.advance(4000);
    check("в Spotify нет MuteHelper → без ошибок, звук выключен", t.p.volume === 0 && t.stored().volume === 0.8, String(t.p.volume));

    // Наоборот: у нас 30% со звуком, а Spotify запустился с выключенным и помнит 100%
    t = world({ saved: { volume: 0.3, muted: false, ts: 1 }, volume: 0, before: 1 });
    let peak = 0;
    for (let i = 0; i < 80; i++) { t.advance(50); peak = Math.max(peak, t.p.volume); }
    check("запуск без звука → наши 30% без скачка до 100%", t.p.volume === 0.3 && peak === 0.3, `сейчас ${t.p.volume}, пик ${peak}`);

    // 8. Перед закрытием сохраняем сразу, без задержки
    t = world({ saved: { volume: 0.5, muted: false, ts: 1 }, volume: 0.5 });
    t.advance(4000);
    t.p.volume = 0.8;
    t.w.dispatchEvent(new t.w.Event("beforeunload"));
    check("beforeunload сохраняет мгновенно", t.stored().volume === 0.8, t.store[KEY]);

    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
    process.exit(fail ? 1 : 0);
})();

// Quick Add: выбор целевого плейлиста кликом по строке списка не закрывает окно (Spicetify.PopupModal).
// Мок окна ведёт себя как настоящий: см. popup_modal_mock.js.
// Usage: node quickadd_modal.test.js <path-to-quickAddPlaylist.js>
const fs = require("fs");
const { JSDOM } = require("jsdom");
const { createPopupModal } = require("./popup_modal_mock");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
    const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", { runScripts: "outside-only" });
    const w = dom.window;
    // трей-агента нет: WebSocket и HTTP-мост сразу недоступны
    w.WebSocket = function () {
        const s = this;
        s.readyState = 3;
        setTimeout(() => { s.onerror && s.onerror(); s.onclose && s.onclose(); }, 5);
    };
    w.WebSocket.OPEN = 1; w.WebSocket.CONNECTING = 0;
    w.fetch = async () => { throw new Error("offline"); };
    w.AbortController = AbortController;
    const modal = createPopupModal(w);
    const store = { "sqa:targetPlaylistUri": "spotify:playlist:A", "sqa:targetPlaylistName": "Альфа" };
    w.Spicetify = {
        Player: { data: {}, addEventListener() {}, removeEventListener() {}, isPlaying: () => false },
        Platform: {
            PlaylistAPI: {},
            RootlistAPI: { getContents: async () => ({ items: [
                { type: "playlist", uri: "spotify:playlist:A", name: "Альфа" },
                { type: "folder", name: "Папка", items: [{ type: "playlist", uri: "spotify:playlist:B", name: "Бета" }] },
            ] }) },
            LibraryAPI: {},
        },
        PopupModal: modal.api,
        Playbar: { Button: function () { this.register = () => {}; } },
        ContextMenu: { Item: function () { this.register = () => {}; } },
        LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
        URI: { isPlaylistV1OrV2: (u) => /^spotify:playlist:/.test(u) },
        Queue: { nextTracks: [] },
        Keyboard: { registerShortcut() {} },
        showNotification() {},
    };
    w.eval(src);
    await (w.__sfHub || []).find((x) => x.id === "quickadd").open();
    await sleep(20);
    const root = modal.main(); // ищем внутри окна, даже если оно уже закрылось
    const rows = () => [...root.querySelectorAll(".sqa-list .sqa-item")];
    const row = (name) => rows().find((r) => r.textContent.includes(name));
    const selected = () => rows().filter((r) => r.classList.contains("selected")).map((r) => r.firstChild.textContent);
    check("окно Quick Add открыто, список плейлистов загружен", modal.isOpen() && rows().length === 3, `строк ${rows().length}`);
    check("выбран текущий целевой плейлист", selected().join() === "Альфа", selected().join());

    row("Бета").firstChild.click(); // клик по названию — как мышью по строке
    await modal.settle();
    check("клик по плейлисту в списке не закрывает окно", modal.isOpen() && modal.hidden === 0, `hidden=${modal.hidden}`);
    check("плейлист стал целевым и отмечен в списке", store["sqa:targetPlaylistUri"] === "spotify:playlist:B" && selected().join() === "Папка / Бета" && row("Бета").lastChild.textContent === "✓ Выбран", `${store["sqa:targetPlaylistUri"]} · ${selected().join()}`);
    check("«Куда добавляем» показывает новый плейлист", root.querySelector(".sqa-current-box").textContent.includes("«Бета»"));

    row("Любимые").click();
    await modal.settle();
    check("второй выбор подряд тоже не закрывает окно", modal.isOpen() && modal.hidden === 0 && store["sqa:targetPlaylistUri"] === "spotify:collection:tracks" && selected().length === 1, `hidden=${modal.hidden} · ${selected().join()}`);

    const search = root.querySelector("input.sqa-input");
    search.value = "бет";
    search.dispatchEvent(new w.Event("input"));
    row("Бета").click();
    await modal.settle();
    check("выбор из отфильтрованного списка: окно открыто, фильтр сохранён", modal.isOpen() && modal.hidden === 0 && rows().length === 1 && selected().join() === "Папка / Бета", `hidden=${modal.hidden} · строк ${rows().length}`);

    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.log("FAIL  исключение: " + (e && e.stack || e)); process.exit(1); });

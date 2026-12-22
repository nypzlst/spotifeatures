// Мок Spicetify.PopupModal (popup_modal_mock.js) закрывается так же, как настоящий: от клика, после которого
// кликнутый элемент уже не в окне — сразу или после await готового промиса, но не после setTimeout.
// На этом моке держатся тесты окон (theme_modal, focusdj, quickadd_modal, dedup).
// Usage: node popup_modal.test.js
const { JSDOM } = require("jsdom");
const { createPopupModal } = require("./popup_modal_mock");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };

// Окно с одной кнопкой; onClick получает кнопку и её контейнер
async function clickIn(onClick) {
    const w = new JSDOM("<!doctype html><body></body>").window;
    const modal = createPopupModal(w);
    const box = w.document.createElement("div");
    const btn = w.document.createElement("button");
    btn.textContent = "кнопка";
    btn.onclick = () => onClick(btn, box);
    box.append(btn);
    modal.api.display({ title: "Окно", content: box, isLarge: true });
    btn.click();
    await modal.settle();
    return { w, modal, box, btn };
}

(async () => {
    {
        const { w, modal } = await clickIn(() => {});
        check("окно: overlay > .GenericModal > main > контент", !!w.document.querySelector("body > generic-modal > .GenericModal__overlay > .GenericModal main > div > button"));
        check("клик без перерисовки окно не закрывает", modal.isOpen() && modal.hidden === 0);
    }
    {
        const { modal } = await clickIn((b) => { b.textContent = "новая подпись"; b.classList.add("active"); });
        check("правка кнопки на месте окно не закрывает", modal.isOpen() && modal.hidden === 0);
    }
    {
        const { modal } = await clickIn((b, box) => { box.innerHTML = ""; box.append(b.cloneNode(true)); });
        check("синхронная перерисовка без кликнутой кнопки закрывает окно", !modal.isOpen() && modal.hidden === 1);
    }
    {
        const { modal } = await clickIn(async (b, box) => { await Promise.resolve(); box.textContent = ""; });
        check("перерисовка после await готового промиса тоже закрывает (как настоящий клик мышью)", !modal.isOpen() && modal.hidden === 1);
    }
    {
        const { modal, box } = await clickIn((b, bx) => { setTimeout(() => { bx.textContent = "перерисовано"; }, 0); });
        check("перерисовка через setTimeout окно не закрывает", modal.isOpen() && modal.hidden === 0 && box.textContent === "перерисовано");
    }
    {
        const w = new JSDOM("<!doctype html><body></body>").window;
        const modal = createPopupModal(w);
        modal.api.display({ title: "Окно", content: "<p>текст</p>" });
        w.document.querySelector(".GenericModal__overlay").click();
        await modal.settle();
        check("клик мимо окна (по оверлею) закрывает", !modal.isOpen() && modal.hidden === 1);
        modal.api.display({ title: "Снова", content: "<p>раз</p>" });
        modal.api.display({ title: "Другое", content: "<p>два</p>" });
        check("display поверх открытого заменяет окно", w.document.querySelectorAll(".GenericModal__overlay").length === 1 && modal.main().textContent === "два" && modal.title === "Другое");
        w.document.querySelector(".spicetify-popup-closeBtn").click();
        await modal.settle();
        check("крестик закрывает один раз", !modal.isOpen() && modal.hidden === 2);
    }
    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
    process.exit(fail ? 1 : 0);
})();

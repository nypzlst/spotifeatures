// Мок Spicetify.PopupModal, устроенный как настоящий (spicetifyWrapper.js, элемент <generic-modal>):
//   <generic-modal> > .GenericModal__overlay > .GenericModal > … > main > content
// На оверлей там вешается клик: если цель клика не внутри .GenericModal — hide(). Значит, если обработчик
// клика в окне перерисует его часть и уберёт элемент, по которому кликнули, клик дойдёт до оверлея с уже
// оторванной целью — и окно закроется. Починка: перерисовать после клика (setTimeout) или обновить на месте.
//
// Когда проверяется цель. Настоящий клик мышью браузер разбирает с проверкой микрозадач после каждого
// обработчика, то есть ещё до обработчика оверлея успевает всё, что кнопка сделала после await готового
// промиса. el.click() из теста так не делает (микрозадачи — после всего клика), поэтому мок проверяет цель,
// когда очередь микрозадач опустела (process.nextTick из микрозадачи), но раньше любого таймера: перерисовка
// через Promise.then / queueMicrotask закрывает окно, как в Spotify, а через setTimeout(…, 0) — нет.
//
//   const modal = createPopupModal(w);          // w — окно jsdom
//   w.Spicetify = { PopupModal: modal.api, … };
//   modal.isOpen(), modal.hidden (сколько раз вызвали hide), modal.title, modal.main()
// После клика дать проверке пройти: await sleep(…) или await modal.settle().
"use strict";

function afterMicrotasks(fn) {
    queueMicrotask(() => process.nextTick(fn));
}

function createPopupModal(w) {
    const doc = w.document;
    const host = doc.createElement("generic-modal");
    const state = { shown: 0, hidden: 0, title: "" };
    const api = {
        display({ title = "", content, isLarge = false } = {}) {
            host.innerHTML =
                '<div class="GenericModal__overlay" style="z-index: 100;">' +
                '<div class="GenericModal spicetify-popup" tabindex="-1" role="dialog" aria-modal="true">' +
                `<div class="spicetify-popup-container${isLarge ? " spicetify-popup-container-large" : ""}">` +
                '<div class="spicetify-popup-header"><h1 class="spicetify-popup-title"></h1>' +
                '<button aria-label="Close" class="spicetify-popup-closeBtn"></button></div>' +
                '<div class="spicetify-popup-content"><main></main></div>' +
                "</div></div></div>";
            host.querySelector("h1").textContent = title;
            host.querySelector("button").onclick = () => api.hide();
            host.querySelector(".GenericModal__overlay").addEventListener("click", (e) => {
                const target = e.target;
                afterMicrotasks(() => {
                    if (!host.querySelector(".GenericModal").contains(target)) api.hide();
                });
            });
            const main = host.querySelector("main");
            if (typeof content === "string") main.innerHTML = content;
            else if (content) main.append(content);
            doc.body.append(host);
            state.shown++;
            state.title = title;
        },
        hide() {
            state.hidden++;
            host.remove();
        },
    };
    return {
        api,
        isOpen: () => host.isConnected,
        main: () => host.querySelector("main"),
        // проверка цели клика уже прошла, перерисовки через setTimeout(…, 0) — тоже
        settle: () => new Promise((r) => setTimeout(r, 5)),
        get shown() { return state.shown; },
        get hidden() { return state.hidden; },
        get title() { return state.title; },
    };
}

module.exports = { createPopupModal };

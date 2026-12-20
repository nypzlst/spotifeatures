// buttonHub.js: collects topbar buttons into one menu
const fs = require("fs");
const { JSDOM } = require("jsdom");
const src = fs.readFileSync(process.argv[2], "utf8");
let fail = 0;
const check = (n, c, x = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function world(saved) {
    const dom = new JSDOM("<!doctype html><head></head><body><div id='topbar'></div></body>", { runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window;
    const store = saved ? { "sf:buttonHub_v1": JSON.stringify(saved) } : {};
    const bar = w.document.getElementById("topbar");
    class TopBtn {
        constructor(label, icon, onClick) {
            this.element = w.document.createElement("div");
            this.button = w.document.createElement("button");
            this.button.setAttribute("aria-label", label);
            this.button.innerHTML = icon;
            this.button.onclick = () => onClick(this);
            this.element.appendChild(this.button);
            bar.appendChild(this.element);
        }
    }
    const opened = [];
    w.Spicetify = { Topbar: { Button: TopBtn }, LocalStorage: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } }, showNotification() {} };
    const mk = (id, group, withBtn = true) => {
        const btn = withBtn ? new TopBtn(id, "<svg></svg>", () => opened.push(id + ":own")) : null;
        return { id, title: id.toUpperCase(), desc: "d " + id, group, icon: "<svg width='16'></svg>", open: () => opened.push(id), button: btn };
    };
    return { w, store, opened, mk, bar };
}
const visible = (it) => it.button.element.style.display !== "none";

(async () => {
    const A = world(null);
    // 1) extension loaded before the hub → goes through the queue
    const wave = A.mk("wave", "music");
    (A.w.__sfHub = A.w.__sfHub || []).push(wave);
    A.w.eval(src);
    // 2) loaded after the hub → direct push
    const stats = A.mk("stats", "look");
    const auto = A.mk("autoskip", "settings", false);
    A.w.__sfHub.push(stats);
    A.w.__sfHub.push(auto);
    const H = A.w.__sfButtonHub;
    check("own hub button added", A.bar.children.length === 3, "children=" + A.bar.children.length);
    check("queued + later buttons are hidden", !visible(wave) && !visible(stats));
    check("list has all three (menu-only too)", H.list().map((x) => x.id).sort().join() === "autoskip,stats,wave");
    // open via hub button click
    const hubBtn = Array.from(A.bar.querySelectorAll("button")).find((b) => b.getAttribute("aria-label").startsWith("SpotiFeatures"));
    hubBtn.click();
    const pop = A.w.document.querySelector(".sf-hub-pop");
    check("popup opens with groups in order", pop && Array.from(pop.querySelectorAll(".sf-hub-group")).map((g) => g.textContent).join("|") === "Музыка|Оформление и статистика|Настройки", pop && pop.textContent.slice(0, 120));
    check("menu-only item has no pin", !pop.querySelector('[data-id="autoskip"] .sf-hub-pin') && !!pop.querySelector('[data-id="wave"] .sf-hub-pin'));
    // pin wave → its own button returns, persists
    pop.querySelector('[data-id="wave"] .sf-hub-pin').click();
    check("pin shows the own button, popup stays open", visible(wave) && A.w.document.querySelector(".sf-hub-pop") && JSON.parse(A.store["sf:buttonHub_v1"]).pinned.includes("wave"));
    // tile click opens feature and closes popup
    A.w.document.querySelector('.sf-hub-pop [data-id="stats"]').click();
    check("tile opens the feature and closes", A.opened.includes("stats") && !A.w.document.querySelector(".sf-hub-pop"), A.opened.join());
    // Esc + outside click
    hubBtn.click();
    A.w.document.dispatchEvent(new A.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    check("Esc closes", !A.w.document.querySelector(".sf-hub-pop"));
    hubBtn.click();
    A.w.document.body.dispatchEvent(new A.w.MouseEvent("mousedown", { bubbles: true }));
    check("outside click closes", !A.w.document.querySelector(".sf-hub-pop"));
    hubBtn.click(); hubBtn.click();
    check("hub button toggles", !A.w.document.querySelector(".sf-hub-pop"));
    // no way to spread all buttons back
    hubBtn.click();
    check("no «return all buttons» link and no off switch", !A.w.document.querySelector(".sf-hub-off") && !/Вернуть все кнопки/.test(A.w.document.querySelector(".sf-hub-pop").textContent) && typeof H.setEnabled === "undefined");
    H.close();

    // old saved «off» from the previous version → group is on again, pins kept
    const B = world({ enabled: false, pinned: ["wave"] });
    const w2 = B.mk("wave", "music");
    const s2 = B.mk("stats", "look");
    B.w.__sfHub = [w2, s2, { id: "bad id!", open() {} }, { id: "noopen" }];
    B.w.eval(src);
    check("old 'off' flag ignored: others hidden, pinned kept", visible(w2) && !visible(s2) && B.w.__sfButtonHub.list().length === 2);
    check("old flag removed from storage", !("enabled" in JSON.parse(B.store["sf:buttonHub_v1"])));
    check("no global :has / * / backdrop-filter in CSS", !/:has\(|(^|[\s,{])\*\s*[{,]|backdrop-filter/.test(src));

    console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
    process.exit(fail ? 1 : 0);
})();

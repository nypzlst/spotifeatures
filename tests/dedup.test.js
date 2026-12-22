// Harness: runs smartDeduplicator.js in jsdom with a mocked Spicetify API.
// Usage: node dedup.test.js <path-to-smartDeduplicator.js>
const fs = require("fs");
const { JSDOM } = require("jsdom");
const { createPopupModal } = require("./popup_modal_mock");

const src = fs.readFileSync(process.argv[2], "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, cond, extra = "") => {
    console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
    if (!cond) failures++;
};

function track(id, name, dur, uid) {
    return { uid, uri: `spotify:track:${id}`, name, artists: [{ name: "Art", uri: "spotify:artist:1" }], album: { name: "Alb" }, duration: { milliseconds: dur } };
}

function setup({ playlists, getContents, remove, add }) {
    const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", { runScripts: "outside-only" });
    const w = dom.window;
    const ctx = { menuCb: null, removeCalls: [], addCalls: [], modal: createPopupModal(w) };
    w.Spicetify = {
        Platform: {
            PlaylistAPI: {
                getContents,
                remove: async (uri, chunk) => { ctx.removeCalls.push({ uri, chunk }); if (remove) return remove(uri, chunk); },
                add: async (uri, uris, opts) => { ctx.addCalls.push({ uri, uris }); if (add) return add(uri, uris); },
            },
            RootlistAPI: { getContents: async () => ({ items: playlists.map((p) => ({ type: "playlist", uri: p.uri, name: p.name })) }) },
            LibraryAPI: { getTracks: async () => ({ items: [], totalLength: 0 }), remove: async (o) => ctx.removeCalls.push({ uri: "liked", chunk: o.uris }) },
        },
        PopupModal: ctx.modal.api, // как настоящий: закрывается, если кликнутое пропало из окна
        ContextMenu: { Item: function (n, cb) { ctx.menuCb = cb; this.register = () => {}; } },
        Topbar: { Button: function () {} },
        URI: { isPlaylistV1OrV2: (u) => /^spotify:playlist:/.test(u) },
        showNotification: () => {},
    };
    w.eval(src);
    return { w, ctx };
}

async function waitFor(fn, ms = 3000) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(10); }
    return false;
}

(async () => {
    // ---- Test 1: race between scans (slow A, fast B) ----
    {
        const A = "spotify:playlist:A", B = "spotify:playlist:B";
        const data = {
            [A]: [track("x", "Song X", 200000, "a1"), track("x", "Song X", 200000, "a2")],
            [B]: [track("y", "Song Y", 180000, "b1"), track("y", "Song Y", 180000, "b2")],
        };
        const { w, ctx } = setup({
            playlists: [{ uri: A, name: "A" }, { uri: B, name: "B" }],
            getContents: async (uri) => { await sleep(uri === A ? 400 : 30); return { items: data[uri], totalLength: data[uri].length, limit: 400 }; },
        });
        await waitFor(() => ctx.menuCb);
        ctx.menuCb([A]);
        await waitFor(() => w.document.querySelector("select"));
        await sleep(80); // A scan in flight
        const sel = w.document.querySelector("select");
        sel.value = B;
        sel.dispatchEvent(new w.Event("change"));
        await sleep(700); // both scans finished, A last
        const buttons = Array.from(w.document.querySelectorAll("button"));
        const clean = buttons[buttons.length - 1];
        const bodyText = w.document.body.textContent;
        check("race: UI shows B's duplicates, not stale A", bodyText.includes("Song Y") && !bodyText.includes("Song X"));
        if (!clean.disabled) clean.click();
        await sleep(300);
        const removedFromB = ctx.removeCalls.filter((c) => c.uri === B).flatMap((c) => c.chunk.map((r) => r.uid));
        const wrong = ctx.removeCalls.some((c) => c.chunk.some((r) => (r.uid || "").startsWith("a")));
        check("race: clean removes only B's own duplicate row", removedFromB.join() === "b2" && !wrong, JSON.stringify(ctx.removeCalls));
        check("race: window stays open through scan, playlist switch and clean", ctx.modal.isOpen() && ctx.modal.hidden === 0, `hidden=${ctx.modal.hidden}`);
    }

    // ---- Test 2: API ignores offset (returns same page forever) ----
    {
        const P = "spotify:playlist:P";
        const page = [track("x", "Song X", 200000, "p1"), track("z", "Song Z", 150000, "p2")];
        let calls = 0;
        const { w, ctx } = setup({
            playlists: [{ uri: P, name: "P" }],
            getContents: async () => { calls++; await sleep(5); return { items: page, totalLength: 6, limit: 2 }; },
        });
        await waitFor(() => ctx.menuCb);
        ctx.menuCb([P]);
        await sleep(400);
        const buttons = Array.from(w.document.querySelectorAll("button"));
        const clean = buttons[buttons.length - 1];
        if (!clean.disabled) clean.click();
        await sleep(300);
        check("repeated page: no track flagged as duplicate of itself", ctx.removeCalls.length === 0, `getContents calls=${calls}, remove=${JSON.stringify(ctx.removeCalls)}`);
    }

    // ---- Test 3: safety copy is re-added even if remove fails (rows without uid) ----
    {
        const Q = "spotify:playlist:Q";
        const rows = [track("x", "Song X", 200000, ""), track("x", "Song X", 200000, "")];
        const { w, ctx } = setup({
            playlists: [{ uri: Q, name: "Q" }],
            getContents: async () => ({ items: rows, totalLength: 2, limit: 400 }),
            remove: async () => { throw new Error("network"); },
        });
        await waitFor(() => ctx.menuCb);
        ctx.menuCb([Q]);
        await sleep(200);
        const buttons = Array.from(w.document.querySelectorAll("button"));
        buttons[buttons.length - 1].click();
        await sleep(300);
        check("failed remove: safety copy still re-added", ctx.addCalls.length === 1, JSON.stringify(ctx.addCalls));
    }

    console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
    process.exit(failures ? 1 : 0);
})();

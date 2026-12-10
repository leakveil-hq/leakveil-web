/**
 * LeakVeil Web - popup behavior tests.
 * Loads the REAL popup.html into jsdom, evaluates the REAL popup.js with a
 * stubbed chrome API (storage + tabs + commands), and drives the controls.
 *
 * Needs the dev-only dependency jsdom:  npm install jsdom
 * Run:  node tests/popup.test.mjs
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { JSDOM, VirtualConsole } from "jsdom";

const POPUP_JS_PATH = path.resolve(fileURLToPath(new URL("../popup.js", import.meta.url)));
const html = readFileSync(new URL("../popup.html", import.meta.url), "utf8");
const src = readFileSync(POPUP_JS_PATH, "utf8");
const popupScript = new vm.Script(src, { filename: POPUP_JS_PATH });
const SETTINGS_KEY = "leakveil:settings";

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond) {
    if (cond) { passed++; }
    else { failed++; failures.push(name); console.error(`FAIL: ${name}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function relLuminance(hex) {
    const clean = hex.replace("#", "");
    const [r, g, b] = [0, 2, 4].map((i) => {
        const c = parseInt(clean.slice(i, i + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrastRatio(hexA, hexB) {
    const a = relLuminance(hexA);
    const b = relLuminance(hexB);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function makeSettings() {
    return {
        version: 1,
        activeProfileId: "default",
        pausedHosts: [],
        profiles: {
            default: { name: "Default", enabled: true, mode: "blur",
                patterns: { apiKey: true, email: true, phone: true, ip: true, card: true }, customWords: [] },
            work: { name: "Work", enabled: false, mode: "solid",
                patterns: { apiKey: true, email: true, phone: true, ip: true, card: true }, customWords: [] },
        },
    };
}

function makePopup({
    settings = makeSettings(),
    tabId = 7,
    pageState = { ok: true, masked: 3, appliedRevision: 99, hostname: "example.test", sitePaused: false, enabled: true },
    tabBadgeCount = null,
    badgeAppliedRevision = 99,
    sendThrows = false,
    commands = null,
    navigatorPlatform = "Win32",
    openOptionsImpl = null,
    getOverride = null,
    setOverride = null,
    getStateOverride = null,
} = {}) {
    const vc = new VirtualConsole();
    const vcErrors = [];
    vc.on("error", (err) => vcErrors.push(String(err)));
    vc.on("jsdomError", (err) => vcErrors.push(String(err)));
    const dom = new JSDOM(html, {
        url: "chrome-extension://test/popup.html",
        runScripts: "outside-only",
        pretendToBeVisual: true,
        virtualConsole: vc,
    });
    const { window } = dom;
    window.structuredClone = structuredClone;
    if (navigatorPlatform) {
        Object.defineProperty(window.navigator, "platform", { value: navigatorPlatform, configurable: true });
    }
    const store = settings == null ? {} : { [SETTINGS_KEY]: structuredClone(settings) };
    const sent = [];
    const msgListeners = [];
    const storageListeners = [];
    let setCalls = 0;
    window.close = () => { window.__closed = true; };
    window.chrome = {
        runtime: {
            lastError: null,
            onMessage: { addListener: (fn) => msgListeners.push(fn) },
            sendMessage: async (msg) => {
                if (msg?.type === "leakveil:getTabBadgeCount" && tabBadgeCount !== null) {
                    const total = typeof tabBadgeCount === "function" ? tabBadgeCount() : tabBadgeCount;
                    const appRev = typeof badgeAppliedRevision === "function" ? badgeAppliedRevision() : badgeAppliedRevision;
                    return { ok: true, hasEntry: true, total, paused: false, appliedRevision: appRev };
                }
                return {};
            },
            openOptionsPage: () => {
                if (openOptionsImpl) return openOptionsImpl();
                window.__optionsOpened = true;
            },
        },
        commands: commands !== null ? { getAll: async () => commands } : undefined,
        storage: {
            local: {
                get: async (k) => {
                    if (getOverride) return getOverride(k, store);
                    return Object.prototype.hasOwnProperty.call(store, k) ? { [k]: structuredClone(store[k]) } : {};
                },
                set: async (obj) => {
                    setCalls++;
                    if (setOverride) return setOverride(obj, store);
                    Object.assign(store, structuredClone(obj));
                },
            },
            onChanged: {
                addListener: (fn) => storageListeners.push(fn),
            },
        },
        tabs: {
            query: async () => (tabId === null ? [] : [{ id: tabId }]),
            sendMessage: async (id, msg) => {
                sent.push({ id, msg });
                if (msg.type === "leakveil:getState") {
                    if (getStateOverride) return getStateOverride(id, msg);
                    if (typeof sendThrows === "function" ? sendThrows() : sendThrows) {
                        throw new Error("no receiver");
                    }
                    return typeof pageState === "function" ? pageState() : pageState;
                }
                return {};
            },
        },
    };
    popupScript.runInContext(dom.getInternalVMContext());
    return {
        dom,
        window,
        store,
        sent,
        msgListeners,
        storageListeners,
        vcErrors,
        getSetCalls: () => setCalls,
    };
}

async function ready(window) {
    for (let i = 0; i < 60 && !window.document.querySelector("#profile option"); i++)
        await sleep(20);
    await sleep(50);
}

// --- 1. initial render, pre-load safety, semantics & stats -------------------
{
    const { dom, window, sent, vcErrors } = makePopup();
    try {
        await ready(window);
        const d = window.document;
        check("profiles rendered into select", d.querySelectorAll("#profile option").length === 2);
        check("active profile enabled state rendered", d.getElementById("enabled").checked === true);
        check("visual switch wrapper is <span class='switch'> with role=switch & aria-hidden slider",
            d.querySelector(".switch")?.tagName === "SPAN" &&
            !d.querySelector("label.switch") &&
            d.getElementById("enabled").getAttribute("role") === "switch" &&
            d.getElementById("pauseSite").getAttribute("role") === "switch" &&
            d.querySelectorAll(".slider[aria-hidden='true']").length === 2);
        check("each switch has single label, all buttons have type=button, header img has width/height",
            d.querySelectorAll('label[for="enabled"]').length === 1 &&
            d.querySelectorAll('label[for="pauseSite"]').length === 1 &&
            Array.from(d.querySelectorAll("button")).every((b) => b.getAttribute("type") === "button") &&
            d.querySelector("header img")?.getAttribute("width") === "20" &&
            d.querySelector("header img")?.getAttribute("height") === "20");
        check("#stats has role=status, aria-live=polite, aria-atomic=true",
            d.getElementById("stats").getAttribute("role") === "status" &&
            d.getElementById("stats").getAttribute("aria-live") === "polite" &&
            d.getElementById("stats").getAttribute("aria-atomic") === "true");
        check("stats show page masked count", d.getElementById("stats").textContent.includes("3"));
        check("getState queried the active tab", sent.some((m) => m.id === 7 && m.msg.type === "leakveil:getState"));
        check("popup.html semantic landmarks: <main> and <h1 class='brand'> wrap all visible body regions",
            !!d.querySelector("main") &&
            d.querySelector("header h1.brand")?.textContent.trim() === "LeakVeil Web" &&
            Array.from(d.body.children).every((el) => ["HEADER", "MAIN", "SCRIPT"].includes(el.tagName)));
        check("no VirtualConsole errors (test 1)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 2. Pre-load initial HTML disabled state & missing ok:true ---------------
{
    check("popup.html starts with disabled controls and 'Checking page…'",
        html.includes('id="stats" role="status" aria-live="polite" aria-atomic="true">Checking page…</div>') &&
        html.includes('id="enabled" role="switch" disabled') &&
        html.includes('id="profile" disabled') &&
        html.includes('id="pick" class="primary" type="button" disabled'));

    const { dom, window, vcErrors } = makePopup({
        pageState: { masked: 3, appliedRevision: 99, hostname: "a.test", sitePaused: false }, // missing ok: true
    });
    try {
        await ready(window);
        const d = window.document;
        check("missing ok:true keeps #pick and #resetOverrides disabled",
            d.getElementById("pick").disabled === true &&
            d.getElementById("resetOverrides").disabled === true &&
            d.getElementById("stats").textContent.includes("Unavailable on this page"));
        check("no VirtualConsole errors (test 2)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 3. Master enable toggle & mode persistence + revision bump --------------
{
    const { dom, window, store, vcErrors } = makePopup();
    try {
        await ready(window);
        const d = window.document;
        d.getElementById("enabled").checked = false;
        d.getElementById("enabled").dispatchEvent(new window.Event("change"));
        await sleep(120);
        const saved = store[SETTINGS_KEY];
        check("disable persisted to storage", saved.profiles.default.enabled === false);
        check("revision bumped on save", (saved.revision || 0) === 1);
        check("other profile untouched", saved.profiles.work.enabled === false && saved.profiles.work.mode === "solid");
        check("no VirtualConsole errors (test 3)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 4. Profile switch persists + re-renders controls ------------------------
{
    const { dom, window, store, vcErrors } = makePopup();
    try {
        await ready(window);
        const d = window.document;
        d.getElementById("profile").value = "work";
        d.getElementById("profile").dispatchEvent(new window.Event("change"));
        await sleep(120);
        check("activeProfileId persisted", store[SETTINGS_KEY].activeProfileId === "work");
        check("controls re-render from the newly active profile",
            d.getElementById("enabled").checked === false && d.getElementById("mode").value === "solid");
        check("no VirtualConsole errors (test 4)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 5. #pick routes pickStart & flushes saveQueue before window.close() -----
{
    let releaseSet;
    let setFinished = false;
    const { dom, window, sent, vcErrors } = makePopup({
        setOverride: async (obj, store) => {
            await new Promise((r) => { releaseSet = r; });
            Object.assign(store, structuredClone(obj));
            setFinished = true;
        },
    });
    try {
        await ready(window);
        const d = window.document;
        d.getElementById("mode").value = "solid";
        d.getElementById("mode").dispatchEvent(new window.Event("change"));
        await sleep(15);
        d.getElementById("pick").click();
        await sleep(25);
        check("#pick waits for pending saveQueue before sending pickStart/closing",
            window.__closed !== true && !sent.some((m) => m.msg.type === "leakveil:pickStart"));
        releaseSet();
        await sleep(60);
        check("pickStart sent and window closed AFTER saveQueue flushed",
            setFinished && window.__closed === true && sent.some((m) => m.id === 7 && m.msg.type === "leakveil:pickStart"));
        check("no VirtualConsole errors (test 5)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 6. #options flushes saveQueue before openOptionsPage & catches rejection -
{
    let releaseSet;
    let setFinished = false;
    let rejectedHandled = false;
    const { dom, window, vcErrors } = makePopup({
        setOverride: async (obj, store) => {
            await new Promise((r) => { releaseSet = r; });
            Object.assign(store, structuredClone(obj));
            setFinished = true;
        },
        openOptionsImpl: () => {
            window.__optionsOpened = setFinished;
            return Promise.reject(new Error("no options")).catch((e) => { rejectedHandled = true; return Promise.reject(e); });
        },
    });
    try {
        await ready(window);
        const d = window.document;
        d.getElementById("enabled").checked = false;
        d.getElementById("enabled").dispatchEvent(new window.Event("change"));
        await sleep(15);
        d.getElementById("options").click();
        await sleep(25);
        check("#options waits for pending saveQueue before opening options", window.__optionsOpened === undefined);
        releaseSet();
        await sleep(60);
        check("#options opens options AFTER saveQueue flushed and handles rejection safely",
            setFinished && window.__optionsOpened === true && rejectedHandled);
        check("no VirtualConsole errors (test 6)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 7. Transient get() error during save does NOT wipe settings with defaults -
{
    let failGet = false;
    const initial = makeSettings();
    initial.profiles.default.customWords = ["PreserveMe"];
    const { dom, window, store, getSetCalls, vcErrors } = makePopup({
        settings: initial,
        getOverride: async (k, s) => {
            if (failGet) throw new Error("transient storage error");
            return { [k]: structuredClone(s[k]) };
        },
    });
    try {
        await ready(window);
        failGet = true;
        const d = window.document;
        d.getElementById("enabled").checked = false;
        d.getElementById("enabled").dispatchEvent(new window.Event("change"));
        await sleep(80);
        check("transient get() failure aborts write (0 set() calls) and preserves storage",
            getSetCalls() === 0 &&
            store[SETTINGS_KEY].profiles.default.customWords[0] === "PreserveMe" &&
            store[SETTINGS_KEY].profiles.default.enabled === true);
        check("transient get() failure rolls back UI control and shows error in #stats",
            d.getElementById("enabled").checked === true &&
            d.getElementById("stats").textContent.includes("Could not save"));
        check("no VirtualConsole errors (test 7)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 8. set() failure rolls back UI and reports error ----------------------
{
    const { dom, window, store, vcErrors } = makePopup({
        setOverride: async () => { throw new Error("quota exceeded"); },
    });
    try {
        await ready(window);
        const d = window.document;
        d.getElementById("mode").value = "fake";
        d.getElementById("mode").dispatchEvent(new window.Event("change"));
        await sleep(80);
        check("set() failure rolls back #mode and displays error in #stats",
            d.getElementById("mode").value === "blur" &&
            store[SETTINGS_KEY].profiles.default.mode === "blur" &&
            d.getElementById("stats").textContent.includes("reverted"));
        check("no VirtualConsole errors (test 8)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 9. No active tab, restricted tab, #pick on paused site, mask off stats ---
{
    const { dom, window, vcErrors } = makePopup({ tabId: null });
    try {
        await ready(window);
        const d = window.document;
        check("no active tab handled and disables #pick / #resetOverrides",
            d.getElementById("stats").textContent.includes("No active tab") &&
            d.getElementById("pick").disabled === true &&
            d.getElementById("resetOverrides").disabled === true);
        check("no VirtualConsole errors (test 9a)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}
{
    const { dom, window, vcErrors } = makePopup({ sendThrows: true });
    try {
        await ready(window);
        const d = window.document;
        check("restricted/non-maskable tab shows unavailable copy and disables page controls",
            d.getElementById("stats").textContent.includes("Unavailable on this page") &&
            d.getElementById("pick").disabled === true &&
            d.getElementById("resetOverrides").disabled === true &&
            d.getElementById("pauseSite").disabled === true);
        check("no VirtualConsole errors (test 9b)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}
{
    let pausedState = true;
    const { dom, window, msgListeners, vcErrors } = makePopup({
        pageState: () => ({ ok: true, masked: 0, appliedRevision: 99, hostname: "paused.test", sitePaused: pausedState, enabled: true }),
    });
    try {
        await ready(window);
        const d = window.document;
        const pick = d.getElementById("pick");
        check("#pick disabled with title when sitePaused is true",
            pick.disabled === true &&
            pick.title === "Unpause this site to use Click-to-blur" &&
            d.getElementById("resetOverrides").disabled === false);
        pick.textContent = "Not available on this page";
        pausedState = false;
        for (const fn of msgListeners) fn({ type: "leakveil:pickDone" }, { tab: { id: 7 } });
        await sleep(60);
        check("#pick re-enabled and text reset to default when unpaused",
            pick.disabled === false &&
            !pick.hasAttribute("title") &&
            pick.textContent === "Click-to-blur an element");
        check("no VirtualConsole errors (test 9c)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}
{
    const { dom, window, vcErrors } = makePopup({
        pageState: { ok: true, masked: 0, appliedRevision: 99, hostname: "off.test", sitePaused: false, enabled: false },
    });
    try {
        await ready(window);
        check("stats displays 'Masking off on this profile' when disabled with 0 manual",
            window.document.getElementById("stats").textContent === "Masking off on this profile");
        check("no VirtualConsole errors (test 9d)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}
{
    const { dom, window, vcErrors } = makePopup({
        pageState: { ok: true, masked: 2, appliedRevision: 99, hostname: "off.test", sitePaused: false, enabled: false },
    });
    try {
        await ready(window);
        check("stats displays 'Masking off on this profile (manual: 2)' when disabled with manual blurs",
            window.document.getElementById("stats").textContent === "Masking off on this profile (manual: 2)");
        check("no VirtualConsole errors (test 9e)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 10. Pause on site, trailing-dot normalization & concurrent refreshStats ---
{
    const settings = makeSettings();
    settings.pausedHosts = ["  App.Example.Test. ", "app.example.test"];
    let releaseSet;
    const { dom, window, store, sent, msgListeners, vcErrors } = makePopup({
        settings,
        pageState: { ok: true, masked: 2, appliedRevision: 99, hostname: "App.Example.Test.", sitePaused: true, enabled: true },
        setOverride: async (obj, s) => {
            if (releaseSet) await new Promise((r) => { releaseSet = r; });
            Object.assign(s, structuredClone(obj));
        },
    });
    try {
        await ready(window);
        const d = window.document;
        const pauseEl = d.getElementById("pauseSite");
        check("trailing-dot hostname normalized in pause label and checked state",
            d.getElementById("pauseSiteLabel").textContent === "Pause on app.example.test" &&
            pauseEl.checked === true);
        let resolvePauseSet;
        releaseSet = true;
        const origSet = window.chrome.storage.local.set;
        window.chrome.storage.local.set = (obj) => new Promise((r) => {
            resolvePauseSet = () => { Object.assign(store, structuredClone(obj)); r(); };
        });
        pauseEl.checked = false;
        pauseEl.dispatchEvent(new window.Event("change"));
        await sleep(10);
        // Trigger overlapping refreshStats via pickDone while pause save is in flight
        for (const fn of msgListeners) fn({ type: "leakveil:pickDone" }, { tab: { id: 7 } });
        await sleep(20);
        check("overlapping refreshStats does not snap #pauseSite.checked back mid-save", pauseEl.checked === false);
        resolvePauseSet();
        await sleep(80);
        window.chrome.storage.local.set = origSet;
        check("pause toggle removes normalized hostname from pausedHosts",
            store[SETTINGS_KEY].pausedHosts.length === 0);

        d.getElementById("resetOverrides").click();
        await sleep(60);
        check("resetOverrides sends leakveil:resetOverrides to active tab",
            sent.some((m) => m.id === 7 && m.msg.type === "leakveil:resetOverrides"));
        check("no VirtualConsole errors (test 10)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 11. Stale bg.total ignored via appliedRevision + pickDone tab filter ---
{
    let currentTabRev = 0;
    let bgCount = 99;
    let bgRev = 0;
    const { dom, window, sent, msgListeners, vcErrors } = makePopup({
        pageState: () => ({ ok: true, masked: 5, appliedRevision: currentTabRev, hostname: "a.test", sitePaused: false, enabled: true }),
        tabBadgeCount: () => bgCount,
        badgeAppliedRevision: () => bgRev,
    });
    try {
        await ready(window);
        const d = window.document;
        d.getElementById("mode").value = "solid";
        d.getElementById("mode").dispatchEvent(new window.Event("change"));
        await sleep(20);
        currentTabRev = 1; // page reached rev 1, but background still reports rev 0 (stale 99)
        // Also fire resetOverrides which calls refreshStats() without revision arg
        d.getElementById("resetOverrides").click();
        await sleep(80);
        check("stale bg.total (appliedRevision < awaitRevision) is ignored even after resetOverrides",
            d.getElementById("stats").textContent === "Masked on this page: 5");
        bgRev = 1;
        bgCount = 8;
        // Message from another tab must be ignored
        const beforeCount = sent.length;
        const ret = msgListeners[0]({ type: "leakveil:pickDone" }, { tab: { id: 999 } });
        await sleep(30);
        check("onMessage returns undefined and ignores pickDone from non-active tab",
            ret === undefined && sent.length === beforeCount);
        // Message from active tab refreshes and now trusts bgRev === 1
        msgListeners[0]({ type: "leakveil:pickDone" }, { tab: { id: 7 } });
        await sleep(60);
        check("fresh bg.total accepted once bg.appliedRevision catches up",
            d.getElementById("stats").textContent === "Masked on this page: 8");
        check("no VirtualConsole errors (test 11)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 12. Corrupted/prototype settings + storage.onChanged + deleted profile ---
{
    const weird = JSON.parse(`{
      "version": 1,
      "revision": "bad",
      "activeProfileId": "toString",
      "pausedHosts": ["  Bad.Test. ", "", 5],
      "profiles": {
        "__proto__": { "name": "Polluted" },
        "alpha": { "name": "  Alpha ", "mode": "solid", "enabled": "nope", "patterns": { "email": "no" }, "customWords": [" x ", 9] },
        "beta": { "name": "Beta", "mode": "fake", "enabled": false }
      }
    }`);
    const { dom, window, store, storageListeners, getSetCalls, vcErrors } = makePopup({ settings: weird });
    try {
        await ready(window);
        const d = window.document;
        check("corrupted settings normalized cleanly in popup",
            d.getElementById("profile").value === "alpha" &&
            d.getElementById("enabled").checked === true &&
            d.getElementById("mode").value === "solid");

        // Remote change via storage.onChanged updates UI cleanly
        store[SETTINGS_KEY] = {
            ...structuredClone(store[SETTINGS_KEY]),
            activeProfileId: "beta",
            revision: 4,
            profiles: { beta: { name: "Beta", enabled: false, mode: "fake", patterns: { apiKey: true, email: true, phone: true, ip: true, card: true }, customWords: [] } },
        };
        for (const fn of storageListeners) {
            fn({ [SETTINGS_KEY]: { newValue: structuredClone(store[SETTINGS_KEY]) } }, "local");
        }
        await sleep(30);
        check("storage.onChanged re-syncs deleted/switched profile cleanly",
            d.querySelectorAll("#profile option").length === 1 &&
            d.getElementById("profile").value === "beta" &&
            d.getElementById("enabled").checked === false &&
            d.getElementById("mode").value === "fake");

        // Deleted target profile during save: inject deleted id into select and trigger change
        const opt = d.createElement("option");
        opt.value = "alpha";
        opt.textContent = "Alpha";
        d.getElementById("profile").appendChild(opt);
        d.getElementById("profile").value = "alpha";
        const prevCalls = getSetCalls();
        d.getElementById("profile").dispatchEvent(new window.Event("change"));
        await sleep(80);
        check("deleted profile save aborts without bumping revision or writing fallback profile",
            getSetCalls() === prevCalls &&
            store[SETTINGS_KEY].revision === 4 &&
            d.getElementById("profile").value === "beta");
        check("no VirtualConsole errors (test 12)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 13. Dynamic chrome.commands.getAll() shortcut rendering ----------------
{
    const { dom, window, vcErrors } = makePopup({
        commands: [{ name: "panic-blur", shortcut: "Ctrl+Alt+P" }],
        navigatorPlatform: "MacIntel",
    });
    try {
        await ready(window);
        const d = window.document;
        const kbds = Array.from(d.querySelectorAll("#panicShortcut kbd")).map((k) => k.textContent);
        check("dynamic shortcut renders <kbd> elements and maps Alt -> Option on macOS",
            JSON.stringify(kbds) === JSON.stringify(["Ctrl", "Option", "P"]) &&
            d.getElementById("peekKey").textContent === "Option");
        check("no VirtualConsole errors (test 13a)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}
{
    const { dom, window, vcErrors } = makePopup({
        commands: [{ name: "panic-blur", shortcut: "" }],
    });
    try {
        await ready(window);
        check("empty shortcut renders 'Unassigned'",
            window.document.getElementById("panicShortcut").textContent === "Unassigned");
        check("no VirtualConsole errors (test 13b)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 14. WCAG 2.1 AA contrast, layout width & zero legacy blue ---------------
{
    check("popup.html widens body to 316px and constrains select max-width",
        html.includes("width: 316px") && html.includes("max-width: 188px"));
    check("a11y: popup.html defines #14b8a6 :focus-visible styles and forced-colors / reduced-motion",
        html.includes(".switch input:focus-visible + .slider") &&
        html.includes("select:focus-visible") &&
        html.includes("button:focus-visible") &&
        html.includes("outline: 2px solid #14b8a6") &&
        html.includes("prefers-reduced-motion: reduce") &&
        html.includes("forced-colors: active"));
    check("a11y: zero #6e7681 or legacy blue in popup.html",
        !html.includes("#6e7681") &&
        !/#(?:1f6feb|58a6ff|2b7fff|1a60cc)\b/i.test(html) &&
        /\.hint\s*\{[^}]*color:\s*#9da7b3/.test(html) &&
        /kbd\s*\{[^}]*color:\s*#9da7b3/.test(html));
    check("WCAG 1.4.11 non-text contrast >= 3.0:1 for popup borders and switch knob/track",
        contrastRatio("#636c76", "#0d1117") >= 3.0 &&
        contrastRatio("#636c76", "#161b22") >= 3.0 &&
        contrastRatio("#f0f4f8", "#636c76") >= 3.0 &&
        contrastRatio("#f0f4f8", "#0f766e") >= 3.0);
}

// --- 15. Fresh install defaults to solid mode & Batch 3 polish/RTL --------
{
    const { dom, window, vcErrors } = makePopup({ settings: null });
    try {
        await ready(window);
        const d = window.document;
        const modeOpts = Array.from(d.querySelectorAll("#mode option")).map((o) => ({ value: o.value, text: o.textContent }));
        check("fresh install: popup #mode defaults to 'solid'",
            d.getElementById("mode").value === "solid");
        check("Batch 3 mode labels: Solid cover first without (recommended), other labels intact",
            JSON.stringify(modeOpts) === JSON.stringify([
                { value: "solid", text: "Solid cover" },
                { value: "blur", text: "Blur (visual)" },
                { value: "pixelate", text: "Pixelate (visual)" },
                { value: "fake", text: "Fake text" },
            ]) && !html.includes("(recommended)"));
        check("Batch 3 RTL switch CSS: uses inset-inline-start and RTL translateX(-16px)",
            html.includes("inset-inline-start: 3px;") &&
            !/\.slider::before\s*\{[^}]*\bleft:\s*3px/.test(html) &&
            html.includes('[dir="rtl"] .switch input:checked + .slider::before') &&
            html.includes(":dir(rtl) .switch input:checked + .slider::before") &&
            html.includes("transform: translateX(-16px);"));
        check("no VirtualConsole errors (test 15)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

console.log(`popup.test.mjs: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.join("\n")); process.exit(1); }

/**
 * LeakVeil Web - background service worker behavior tests (no dependencies).
 * Evaluates the real ../background.js with a stubbed `chrome` global and
 * drives the registered listeners, so the tested wiring is the shipped code.
 *
 * Run: node tests/background.test.mjs
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const BACKGROUND_JS_PATH = path.resolve(fileURLToPath(new URL("../background.js", import.meta.url)));
const src = readFileSync(BACKGROUND_JS_PATH, "utf8");
const bgScript = new vm.Script(src, { filename: BACKGROUND_JS_PATH });

let passed = 0, failed = 0;
const failures = [];
function check(name, cond) {
    if (cond) passed++;
    else { failed++; failures.push(name); console.error(`FAIL: ${name}`); }
}
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

function pickKeys(store, keys) {
    if (typeof keys === "string") {
        return Object.prototype.hasOwnProperty.call(store, keys)
            ? { [keys]: structuredClone(store[keys]) }
            : {};
    }
    if (Array.isArray(keys)) {
        const out = {};
        for (const k of keys) {
            if (Object.prototype.hasOwnProperty.call(store, k))
                out[k] = structuredClone(store[k]);
        }
        return out;
    }
    return structuredClone(store);
}

function makeChrome(overrides = {}) {
    const calls = {
        sent: [],
        stored: null,
        localSets: 0,
        queried: 0,
        menusCreated: [],
        menusRemoved: 0,
        badgeTexts: [],
        badgeColors: [],
    };
    const listeners = {};
    const localStore = structuredClone(overrides.existing ?? {});
    const chrome = {
        action: {
            setBadgeText: async (arg) => { calls.badgeTexts.push(arg); },
            setBadgeBackgroundColor: async (arg) => { calls.badgeColors.push(arg); },
        },
        commands: { onCommand: { addListener: (fn) => (listeners.command = fn) } },
        runtime: {
            id: overrides.runtimeId ?? "ext-test-id",
            lastError: null,
            getURL: (p = "") => `chrome-extension://${overrides.runtimeId ?? "ext-test-id"}/${String(p).replace(/^\/+/, "")}`,
            onInstalled: { addListener: (fn) => (listeners.installed = fn) },
            onStartup: { addListener: (fn) => (listeners.startup = fn) },
            onMessage: { addListener: (fn) => (listeners.message = fn) },
        },
        contextMenus: {
            removeAll: (cb) => { calls.menusRemoved++; cb?.(); },
            create: (item, cb) => { calls.menusCreated.push(item); cb?.(); },
            onClicked: { addListener: (fn) => (listeners.menuClicked = fn) },
        },
        tabs: {
            onRemoved: { addListener: (fn) => (listeners.tabRemoved = fn) },
            onUpdated: { addListener: (fn) => (listeners.tabUpdated = fn) },
            onReplaced: { addListener: (fn) => (listeners.tabReplaced = fn) },
            query: async (q) => { calls.queried++; calls.lastQuery = q; return overrides.tabs ?? [{ id: 42 }]; },
            sendMessage: async (id, msg, opts) => {
                if (overrides.sendImpl) return overrides.sendImpl(id, msg, opts);
                if (overrides.sendThrows) throw new Error("no receiver");
                calls.sent.push({ id, msg, opts });
                if (msg?.type === "leakveil:getState") return { ok: true, panicOn: !!overrides.topPanicOn };
            },
        },
        storage: {
            local: {
                get: async (k) => pickKeys(localStore, k),
                set: async (v) => {
                    if (overrides.setThrows) throw new Error("disk full");
                    calls.localSets++;
                    calls.stored = v;
                    Object.assign(localStore, structuredClone(v));
                },
            },
        },
    };
    return { chrome, calls, listeners, localStore };
}

function makeSessionChrome({
    sessionStore = {},
    localStore = {},
    tabs = [{ id: 77 }],
    sessionGetImpl,
    sessionSetImpl,
    runtimeId = "ext-test-id",
} = {}) {
    const badgeTexts = [];
    const badgeColors = [];
    const listeners = {};
    const menusCreated = [];
    const sent = [];
    const calls = { sessionGets: 0, sessionSets: 0, localGets: 0, localSets: 0 };
    const chrome = {
        action: {
            setBadgeText: async (arg) => { badgeTexts.push(arg); },
            setBadgeBackgroundColor: async (arg) => { badgeColors.push(arg); },
        },
        commands: { onCommand: { addListener: (fn) => (listeners.command = fn) } },
        runtime: {
            id: runtimeId,
            lastError: null,
            getURL: (p = "") => `chrome-extension://${runtimeId}/${String(p).replace(/^\/+/, "")}`,
            onInstalled: { addListener: (fn) => (listeners.installed = fn) },
            onStartup: { addListener: (fn) => (listeners.startup = fn) },
            onMessage: { addListener: (fn) => (listeners.message = fn) },
        },
        contextMenus: {
            removeAll: (cb) => { cb?.(); },
            create: (item, cb) => { menusCreated.push(item); cb?.(); },
            onClicked: { addListener: (fn) => (listeners.menuClicked = fn) },
        },
        tabs: {
            onRemoved: { addListener: (fn) => (listeners.tabRemoved = fn) },
            onUpdated: { addListener: (fn) => (listeners.tabUpdated = fn) },
            onReplaced: { addListener: (fn) => (listeners.tabReplaced = fn) },
            query: async () => tabs,
            sendMessage: async (id, msg, opts) => { sent.push({ id, msg, opts }); },
        },
        storage: {
            session: {
                get: async (k) => {
                    calls.sessionGets++;
                    if (sessionGetImpl) return sessionGetImpl(k, calls.sessionGets);
                    return pickKeys(sessionStore, k);
                },
                set: async (obj) => {
                    calls.sessionSets++;
                    if (sessionSetImpl) return sessionSetImpl(obj, calls.sessionSets);
                    Object.assign(sessionStore, structuredClone(obj));
                },
            },
            local: {
                get: async (k) => {
                    calls.localGets++;
                    return pickKeys(localStore, k);
                },
                set: async (obj) => {
                    calls.localSets++;
                    Object.assign(localStore, structuredClone(obj));
                },
            },
        },
    };
    return { chrome, badgeTexts, badgeColors, listeners, menusCreated, sent, calls };
}

function load(chrome) {
    const context = vm.createContext({
        chrome,
        URL,
        URLSearchParams,
        console,
        setTimeout,
        clearTimeout,
        queueMicrotask,
        structuredClone,
    });
    bgScript.runInContext(context);
}

// --- panic hotkey & fallback ------------------------------------------------
{
    const { chrome, calls, listeners } = makeChrome({ topPanicOn: false });
    load(chrome);
    await listeners.command("panic-blur");
    check("panic: queries top frame (frameId: 0) then broadcasts explicit state=true to all frames",
        calls.sent.length === 2 &&
        calls.sent[0].id === 42 && calls.sent[0].msg.type === "leakveil:getState" && calls.sent[0].opts?.frameId === 0 &&
        calls.sent[1].id === 42 && calls.sent[1].msg.type === "leakveil:panic" && calls.sent[1].msg.state === true &&
        calls.sent[1].opts === undefined);
    check("panic: queries active tab in the last focused window only",
        calls.lastQuery.active === true && calls.lastQuery.lastFocusedWindow === true
        && !("currentWindow" in calls.lastQuery));
}
{
    const { chrome, calls, listeners } = makeChrome({ topPanicOn: true });
    load(chrome);
    await listeners.command("panic-blur");
    check("panic: when top frame panicOn=true, broadcasts explicit state=false to all frames",
        calls.sent.length === 2 &&
        calls.sent[1].msg.type === "leakveil:panic" && calls.sent[1].msg.state === false);
}
{
    const callsMade = [];
    const { chrome, listeners } = makeChrome({
        sendImpl: async (id, msg, opts) => {
            callsMade.push({ id, msg, opts });
            if (msg?.type === "leakveil:getState" && opts?.frameId === 0)
                throw new Error("top frame missing");
            if (msg?.type === "leakveil:getState")
                return { ok: true, panicOn: true };
        },
    });
    load(chrome);
    await listeners.command("panic-blur");
    check("panic fallback: when frameId 0 rejects, queries subframe and toggles off panicOn=true",
        callsMade.length === 3 &&
        callsMade[0].opts?.frameId === 0 &&
        callsMade[1].msg.type === "leakveil:getState" && callsMade[1].opts === undefined &&
        callsMade[2].msg.type === "leakveil:panic" && callsMade[2].msg.state === false);
}
{
    const callsMade = [];
    const { chrome, listeners } = makeChrome({
        sendImpl: async (id, msg, opts) => {
            callsMade.push({ id, msg, opts });
            if (msg?.type === "leakveil:getState")
                throw new Error("no getState receiver");
        },
    });
    load(chrome);
    await listeners.command("panic-blur");
    check("panic fail-closed: when both getState calls reject, defaults to state=true",
        callsMade.length === 3 &&
        callsMade[2].msg.type === "leakveil:panic" && callsMade[2].msg.state === true);
}
{
    const { chrome, calls, listeners } = makeChrome();
    load(chrome);
    const r1 = listeners.message({ type: "leakveil:panic-dismiss" }, { tab: { id: 42 }, frameId: 0 });
    await Promise.resolve();
    check("panic-dismiss: relays state=false to all frames of sender tab and returns false",
        r1 === false &&
        calls.sent.length === 1 && calls.sent[0].id === 42 &&
        calls.sent[0].msg.type === "leakveil:panic" && calls.sent[0].msg.state === false);
}
{
    const { chrome, calls, listeners } = makeChrome();
    load(chrome);
    const r = listeners.message({ type: "leakveil:panic-dismiss" }, { tab: { id: 42 }, frameId: 5 });
    await Promise.resolve();
    check("panic-dismiss: ignores non-top-frame (frameId !== 0) dismiss messages and returns false",
        r === false && calls.sent.length === 0);
}
{
    const { chrome, calls, listeners } = makeChrome();
    load(chrome);
    const r1 = listeners.message({ type: "leakveil:panic-dismiss" }, {});
    const r2 = listeners.message({ type: "other" }, { tab: { id: 42 } });
    await Promise.resolve();
    check("panic-dismiss: ignores messages without sender.tab or unrelated types and returns false",
        r1 === false && r2 === false && calls.sent.length === 0);
}
{
    const { chrome, calls, listeners } = makeChrome();
    load(chrome);
    const r1 = listeners.message({ type: "leakveil:pickDone" }, { tab: { id: 42 }, frameId: 2 });
    const r2 = listeners.message({ type: "leakveil:pickCancel" }, { tab: { id: 42 }, frameId: 0 });
    const r3 = listeners.message({ type: "leakveil:pickDone" }, {});
    await Promise.resolve();
    check("pickDone / pickCancel: relays leakveil:pickStop to all frames and returns false",
        r1 === false && r2 === false && r3 === false &&
        calls.sent.length === 2 &&
        calls.sent[0].id === 42 && calls.sent[0].msg.type === "leakveil:pickStop" && calls.sent[0].opts === undefined &&
        calls.sent[1].id === 42 && calls.sent[1].msg.type === "leakveil:pickStop" && calls.sent[1].opts === undefined);
}
{
    // Sync throw in chrome.tabs.sendMessage is swallowed safely
    const { chrome, listeners } = makeChrome({
        sendImpl: () => { throw new Error("sync boom"); },
    });
    load(chrome);
    let threw = false;
    let r1, r2;
    try {
        r1 = listeners.message({ type: "leakveil:panic-dismiss" }, { tab: { id: 42 }, frameId: 0 });
        r2 = listeners.message({ type: "leakveil:pickDone" }, { tab: { id: 42 }, frameId: 0 });
    }
    catch {
        threw = true;
    }
    check("sync sendMessage throw in panic-dismiss / pickDone is swallowed and returns false",
        !threw && r1 === false && r2 === false);
}
{
    const { chrome, calls, listeners } = makeChrome();
    load(chrome);
    await listeners.command("some-other-command");
    check("panic: unrelated commands ignored (no query, no message)",
        calls.sent.length === 0 && calls.queried === 0);
}
{
    const { chrome, calls, listeners } = makeChrome({ tabs: [] });
    load(chrome);
    await listeners.command("panic-blur");
    check("panic: no active tab -> no message, no throw", calls.sent.length === 0);
}
{
    const { chrome, listeners } = makeChrome({ sendThrows: true });
    load(chrome);
    let threw = false;
    try { await listeners.command("panic-blur"); } catch { threw = true; }
    check("panic: content-script-less tab (chrome://) error is swallowed", !threw);
}

// --- first-install seeding ---------------------------------------------------
{
    const { chrome, calls, listeners } = makeChrome();
    load(chrome);
    await listeners.installed({ reason: "install" });
    const s = calls.stored?.["leakveil:settings"];
    check("install: seeds default settings", !!s && s.version === 1 && s.activeProfileId === "default");
    check("install: default profile starts enabled in solid mode with all detectors on",
        s?.profiles?.default?.enabled === true && s.profiles.default.mode === "solid"
        && Object.values(s.profiles.default.patterns).every(Boolean));
}
{
    const existing = { "leakveil:settings": { version: 1, activeProfileId: "mine", profiles: {} } };
    const { chrome, calls, listeners } = makeChrome({ existing });
    load(chrome);
    await listeners.installed({ reason: "install" });
    check("install: never overwrites existing settings", calls.stored === null);
}
{
    const { chrome, calls, listeners } = makeChrome();
    load(chrome);
    await listeners.installed({ reason: "update" });
    check("update: no seeding on update", calls.stored === null);
}
{
    const { chrome, listeners } = makeChrome({ setThrows: true });
    load(chrome);
    let threw = false;
    try { await listeners.installed({ reason: "install" }); } catch { threw = true; }
    check("install: storage failure is swallowed (content script has defaults)", !threw);
}

// --- contextMenus registration & frame-targeted click routing ----------------
{
    const { chrome, calls, listeners } = makeChrome();
    load(chrome);
    await listeners.installed({ reason: "update" });
    check("contextMenus: removeAll + both items created with http/https documentUrlPatterns",
        calls.menusRemoved === 1 &&
        calls.menusCreated.length === 2 &&
        calls.menusCreated.some((m) => m.id === "leakveil-blur-element") &&
        calls.menusCreated.some((m) => m.id === "leakveil-unblur-element") &&
        calls.menusCreated.every((m) =>
            JSON.stringify(m.documentUrlPatterns) === JSON.stringify(["http://*/*", "https://*/*"])));
    await listeners.menuClicked({ menuItemId: "leakveil-blur-element", frameId: 9 }, { id: 42 });
    await listeners.menuClicked({ menuItemId: "leakveil-unblur-element", frameId: 3 }, { id: 42 });
    await listeners.menuClicked({ menuItemId: "leakveil-blur-element" }, { id: 42 });
    check("contextMenus: routes blur/unblur to exact info.frameId and defaults missing frameId to 0",
        calls.sent.length === 3 &&
        calls.sent[0].id === 42 && calls.sent[0].msg.type === "leakveil:contextBlur" && calls.sent[0].opts?.frameId === 9 &&
        calls.sent[1].id === 42 && calls.sent[1].msg.type === "leakveil:contextUnblur" && calls.sent[1].opts?.frameId === 3 &&
        calls.sent[2].id === 42 && calls.sent[2].msg.type === "leakveil:contextBlur" && calls.sent[2].opts?.frameId === 0);
}

// --- live extension icon badge (no session storage) --------------------------
{
    const { chrome, calls, listeners } = makeChrome();
    load(chrome);

    const rBadge = listeners.message(
        { type: "leakveil:badgeUpdate", count: 3, sitePaused: false, enabled: true, initial: true },
        { tab: { id: 10 }, frameId: 0 },
    );
    check("badgeUpdate: returns false synchronously", rBadge === false);
    check("badge: positive count renders '3' with #0f766e",
        calls.badgeTexts.at(-1)?.tabId === 10 &&
        calls.badgeTexts.at(-1)?.text === "3" &&
        calls.badgeColors.at(-1)?.color === "#0f766e");

    listeners.message({ type: "leakveil:badgeUpdate", count: 4, sitePaused: false, enabled: true, initial: true }, { tab: { id: 10 }, frameId: 5 });
    check("badge: multi-frame aggregation sums frame 0 + frame 5 -> '7'",
        calls.badgeTexts.at(-1)?.text === "7");

    listeners.message({ type: "leakveil:badgeUpdate", count: 99, sitePaused: false, enabled: true }, { tab: { id: 10 }, frameId: 0 });
    check("badge: count > 99 renders '99+'",
        calls.badgeTexts.at(-1)?.text === "99+");

    listeners.message({ type: "leakveil:badgeUpdate", count: 1, sitePaused: false, enabled: true, initial: true }, { tab: { id: 10 }, frameId: 0 });
    check("badge: fast subframe (4) preserved when top frame (1) sends initial=true later -> '5'",
        calls.badgeTexts.at(-1)?.text === "5");

    listeners.tabUpdated(10, { status: "loading" });
    let afterLoadResp;
    listeners.message({ type: "leakveil:getTabBadgeCount", tabId: 10 }, { id: "ext-test-id", url: "chrome-extension://ext-test-id/popup.html" }, (r) => { afterLoadResp = r; });
    check("badge: tabs.onUpdated status=loading deletes entry (hasEntry=false)",
        afterLoadResp?.ok === true && afterLoadResp.hasEntry === false && afterLoadResp.total === 0);

    listeners.message({ type: "leakveil:badgeUpdate", count: 1, sitePaused: false, enabled: true, initial: true }, { tab: { id: 10 }, frameId: 0 });
    check("badge: new load after status=loading renders '1'",
        calls.badgeTexts.at(-1)?.text === "1");

    // Non-active prerendered document must be ignored
    const prevCount = calls.badgeTexts.length;
    listeners.message(
        { type: "leakveil:badgeUpdate", count: 55, sitePaused: false },
        { tab: { id: 10 }, frameId: 0, documentLifecycle: "prerender" },
    );
    check("badge: ignores non-active documentLifecycle='prerender'",
        calls.badgeTexts.length === prevCount);

    // Count clamping (1e308 -> 1_000_000) & NaN -> 0
    listeners.message({ type: "leakveil:badgeUpdate", count: 1e308, sitePaused: false, appliedRevision: 7 }, { tab: { id: 10 }, frameId: 0 });
    let clampResp;
    listeners.message({ type: "leakveil:getTabBadgeCount", tabId: 10 }, { id: "ext-test-id", url: "chrome-extension://ext-test-id/popup.html" }, (r) => { clampResp = r; });
    check("badge: clamps 1e308 to 1_000_000 and tracks appliedRevision=7",
        clampResp?.ok === true && clampResp.total === 1_000_000 && clampResp.appliedRevision === 7);

    listeners.message({ type: "leakveil:badgeUpdate", count: 0, sitePaused: true, enabled: false }, { tab: { id: 10 }, frameId: 0 });
    check("badge: paused top frame renders 'OFF' with #6e7681",
        calls.badgeTexts.at(-1)?.text === "OFF" &&
        calls.badgeColors.at(-1)?.color === "#6e7681");

    listeners.message({ type: "leakveil:badgeUpdate", count: 0, sitePaused: false, enabled: true }, { tab: { id: 10 }, frameId: 0 });
    check("badge: zero count when not paused clears badge text ''",
        calls.badgeTexts.at(-1)?.text === "");

    listeners.tabRemoved(10);
    listeners.message({ type: "leakveil:badgeUpdate", count: 2, sitePaused: false, enabled: true }, { tab: { id: 10 }, frameId: 0 });
    check("badge: tabs.onRemoved cleans up cleanly and subsequent updates still work",
        calls.badgeTexts.at(-1)?.text === "2");
}

// --- SW restart badge persistence, pruning, dirty checks & clickblur IPC -----
{
    const sessionStore = {};
    const localStore = {
        "leakveil:clickblur": {
            "https://one.example": ["#a"],
            "https://two.example": ["#b"],
        },
    };

    const sw1 = makeSessionChrome({ sessionStore, localStore, tabs: [{ id: 77 }] });
    load(sw1.chrome);
    sw1.listeners.startup();
    check("onStartup: registers contextMenus", sw1.menusCreated.length === 2);

    sw1.listeners.message({ type: "leakveil:badgeUpdate", count: 3, sitePaused: false, appliedRevision: 4 }, { tab: { id: 77 }, frameId: 0, documentId: "doc1" });
    await tick();
    check("session badge: top frame sets '3'", sw1.badgeTexts.at(-1)?.text === "3");

    // Simulate MV3 SW termination and restart with fresh module memory
    const sw2 = makeSessionChrome({ sessionStore, localStore, tabs: [{ id: 77 }] });
    load(sw2.chrome);
    sw2.listeners.message({ type: "leakveil:badgeUpdate", count: 4, sitePaused: false }, { tab: { id: 77 }, frameId: 5 });
    await tick();
    check("session badge: after SW restart, subframe update preserves top frame -> '7'",
        sw2.badgeTexts.at(-1)?.text === "7");

    let tabCountResp;
    const ret = sw2.listeners.message({ type: "leakveil:getTabBadgeCount", tabId: 77 }, { id: "ext-test-id", url: "chrome-extension://ext-test-id/popup.html" }, (r) => { tabCountResp = r; });
    await tick();
    check("getTabBadgeCount: returns aggregated count=7, hasEntry=true, appliedRevision=4",
        ret === true && tabCountResp?.ok === true && tabCountResp.total === 7 &&
        tabCountResp.hasEntry === true && tabCountResp.appliedRevision === 4);

    let csTabCountResp, badTabIdResp, foreignExtResp;
    const csRet = sw2.listeners.message({ type: "leakveil:getTabBadgeCount", tabId: 77 }, { tab: { id: 77 }, frameId: 0, url: "https://evil.example/page" }, (r) => { csTabCountResp = r; });
    const badRet = sw2.listeners.message({ type: "leakveil:getTabBadgeCount", tabId: -1 }, { id: "ext-test-id", url: "chrome-extension://ext-test-id/popup.html" }, (r) => { badTabIdResp = r; });
    const fRet = sw2.listeners.message({ type: "leakveil:getTabBadgeCount", tabId: 77 }, { id: "other-ext", url: "chrome-extension://other-ext/popup.html" }, (r) => { foreignExtResp = r; });
    check("getTabBadgeCount: rejects content scripts, negative tabIds, and foreign extension ids",
        csRet === false && csTabCountResp?.ok === false &&
        badRet === false && badTabIdResp?.ok === false &&
        fRet === false && foreignExtResp?.ok === false);

    // documentId change on frame 0 clears stale subframe 5
    sw2.listeners.message({ type: "leakveil:badgeUpdate", count: 1, sitePaused: false, appliedRevision: 5 }, { tab: { id: 77 }, frameId: 0, documentId: "doc2" });
    await tick();
    check("badge: new documentId on frame 0 clears stale subframe 5 -> '1'",
        sw2.badgeTexts.at(-1)?.text === "1");

    // Subframe count: 0 deletes frame entry instead of storing 0 forever
    sw2.listeners.message({ type: "leakveil:badgeUpdate", count: 5, sitePaused: false }, { tab: { id: 77 }, frameId: 8 });
    await tick();
    check("badge: subframe 8 adds 5 -> '6'", sw2.badgeTexts.at(-1)?.text === "6");
    sw2.listeners.message({ type: "leakveil:badgeUpdate", count: 0, sitePaused: false }, { tab: { id: 77 }, frameId: 8 });
    await tick();
    check("badge: subframe count=0 deletes frame 8 from storage.session",
        !Object.prototype.hasOwnProperty.call(sessionStore["leakveil:tabBadgeState"]["77"].frames, "8") &&
        sw2.badgeTexts.at(-1)?.text === "1");

    // Pause top frame -> "OFF", restart SW, update subframe -> remains "OFF"
    sw2.listeners.message({ type: "leakveil:badgeUpdate", count: 0, sitePaused: true }, { tab: { id: 77 }, frameId: 0 });
    await tick();
    const sw3 = makeSessionChrome({ sessionStore, localStore, tabs: [{ id: 77 }] });
    load(sw3.chrome);
    sw3.listeners.message({ type: "leakveil:badgeUpdate", count: 5, sitePaused: false }, { tab: { id: 77 }, frameId: 5 });
    await tick();
    check("session badge: after SW restart, paused 'OFF' is preserved on subframe update",
        sw3.badgeTexts.at(-1)?.text === "OFF");

    // Dirty check on tabs.onUpdated & tabs.onRemoved for unknown tabId (no redundant session.set)
    const setsBeforeNoop = sw3.calls.sessionSets;
    sw3.listeners.tabUpdated(9999, { status: "loading" });
    sw3.listeners.tabRemoved(9999);
    await tick();
    check("dirty check: tabs.onUpdated/onRemoved for unknown tab skips redundant session.set",
        sw3.calls.sessionSets === setsBeforeNoop);

    // tabs.onReplaced deletes removedTabId
    sw3.listeners.tabReplaced(200, 77);
    await tick();
    check("tabs.onReplaced: deletes removedTabId from sessionStore",
        !Object.prototype.hasOwnProperty.call(sessionStore["leakveil:tabBadgeState"], "77"));

    // Concurrent clearOriginClickblur across two origins serializes cleanly using sender.origin
    const p1 = new Promise((res) => sw3.listeners.message({ type: "leakveil:clearOriginClickblur", origin: "https://one.example" }, { tab: { id: 77 }, frameId: 0, origin: "https://one.example" }, res));
    const p2 = new Promise((res) => sw3.listeners.message({ type: "leakveil:clearOriginClickblur", origin: "https://two.example" }, { tab: { id: 77 }, frameId: 2, origin: "https://two.example" }, res));
    await Promise.all([p1, p2]);
    check("serialized clearOriginClickblur: both concurrent origins deleted cleanly",
        Object.keys(localStore["leakveil:clickblur"]).length === 0);

    await new Promise((res) => sw3.listeners.message({ type: "leakveil:rememberClickblur", origin: "https://one.example", selector: "#new" }, { tab: { id: 77 }, frameId: 0, origin: "https://one.example" }, res));
    check("serialized rememberClickblur: persists selector",
        JSON.stringify(localStore["leakveil:clickblur"]["https://one.example"]) === JSON.stringify(["#new"]));

    // Duplicate selector returns { ok: true, duplicate: true } without extra storage.local.set
    const setsBeforeDup = sw3.calls.localSets;
    const dupResp = await new Promise((res) => sw3.listeners.message(
        { type: "leakveil:rememberClickblur", selector: "#new" },
        { tab: { id: 77 }, frameId: 0, origin: "https://one.example" },
        res,
    ));
    check("rememberClickblur duplicate: returns { ok: true, duplicate: true } without redundant write",
        dupResp?.ok === true && dupResp.duplicate === true && sw3.calls.localSets === setsBeforeDup);

    // Forged msg.origin from evil.example cannot clear or poison one.example
    const forgedClear = await new Promise((res) => sw3.listeners.message(
        { type: "leakveil:clearOriginClickblur", origin: "https://one.example" },
        { tab: { id: 77 }, frameId: 5, origin: "https://evil.example", url: "https://evil.example/frame" },
        res,
    ));
    const forgedRem = await new Promise((res) => sw3.listeners.message(
        { type: "leakveil:rememberClickblur", origin: "https://one.example", selector: "#evil" },
        { tab: { id: 77 }, frameId: 5, origin: "https://evil.example", url: "https://evil.example/frame" },
        res,
    ));
    check("IPC origin binding: forged msg.origin cannot clear or poison another origin",
        forgedClear?.ok === true && forgedRem?.ok === true &&
        JSON.stringify(localStore["leakveil:clickblur"]["https://one.example"]) === JSON.stringify(["#new"]) &&
        JSON.stringify(localStore["leakveil:clickblur"]["https://evil.example"]) === JSON.stringify(["#evil"]));

    // Reject "null", "__proto__", non-HTTP origins, and overlong selectors
    let nullResp, protoResp, longResp;
    const rNull = sw3.listeners.message({ type: "leakveil:clearOriginClickblur", origin: "https://one.example" }, { tab: { id: 77 }, frameId: 5, origin: "null" }, (r) => { nullResp = r; });
    const rProto = sw3.listeners.message({ type: "leakveil:rememberClickblur", origin: "__proto__", selector: "#x" }, { tab: { id: 77 }, frameId: 5, origin: "__proto__" }, (r) => { protoResp = r; });
    const rLong = sw3.listeners.message({ type: "leakveil:rememberClickblur", selector: "a".repeat(600) }, { tab: { id: 77 }, frameId: 0, origin: "https://one.example" }, (r) => { longResp = r; });
    check("IPC validation: rejects null origin, __proto__ origin, and >512-char selector",
        rNull === false && nullResp?.ok === false &&
        rProto === false && protoResp?.ok === false &&
        rLong === false && longResp?.ok === false &&
        !Object.prototype.hasOwnProperty.call(Object.prototype, "0"));
}

// --- Cold-start session.get failure must NOT wipe persisted tabs and must retry ---
{
    const sessionStore = {
        "leakveil:tabBadgeState": {
            "99": { paused: false, frames: { "0": 4 }, topRevision: 2 },
        },
    };
    let failFirst = true;
    const sw = makeSessionChrome({
        sessionStore,
        tabs: [{ id: 10 }, { id: 99 }],
        sessionGetImpl: async (k) => {
            if (failFirst) {
                failFirst = false;
                throw new Error("transient session failure");
            }
            return pickKeys(sessionStore, k);
        },
    });
    load(sw.chrome);

    sw.listeners.message({ type: "leakveil:badgeUpdate", count: 2, sitePaused: false }, { tab: { id: 10 }, frameId: 0 });
    await tick();
    check("hydration error latch: failed session.get skips session.set (tab 99 not wiped)",
        sw.calls.sessionSets === 0 && sessionStore["leakveil:tabBadgeState"]["99"]?.frames?.["0"] === 4);

    let r99, r10;
    sw.listeners.message({ type: "leakveil:getTabBadgeCount", tabId: 99 }, { id: "ext-test-id", url: "chrome-extension://ext-test-id/popup.html" }, (r) => { r99 = r; });
    sw.listeners.message({ type: "leakveil:getTabBadgeCount", tabId: 10 }, { id: "ext-test-id", url: "chrome-extension://ext-test-id/popup.html" }, (r) => { r10 = r; });
    await tick();
    check("hydration retry: subsequent call retries session.get and preserves both tab 99 and in-memory tab 10",
        sw.calls.sessionGets === 2 &&
        r99?.ok === true && r99.total === 4 &&
        r10?.ok === true && r10.total === 2);
}

// --- Live-tab pruning + strict hydrateFromObject validation on SW restart ---
{
    const sessionStore = {
        "leakveil:tabBadgeState": {
            "77": { paused: false, enabled: true, frames: { "0": 3, "5": 0, "-1": 9, "bad": 4 } },
            "88": { paused: false, frames: { "0": 6 } }, // closed tab
            "__proto__": { paused: true, frames: { "0": 9 } },
            "-5": { paused: false, frames: { "0": 2 } },
            "1.5": { paused: false, frames: { "0": 2 } },
            "90": ["not-an-object"],
        },
    };
    const sw = makeSessionChrome({ sessionStore, tabs: [{ id: 77 }] });
    load(sw.chrome);

    let r77, r88;
    sw.listeners.message({ type: "leakveil:getTabBadgeCount", tabId: 77 }, { id: "ext-test-id", url: "chrome-extension://ext-test-id/popup.html" }, (r) => { r77 = r; });
    sw.listeners.message({ type: "leakveil:getTabBadgeCount", tabId: 88 }, { id: "ext-test-id", url: "chrome-extension://ext-test-id/popup.html" }, (r) => { r88 = r; });
    await tick();
    check("hydration prune & validation: closed tab 88 pruned, invalid keys rejected, live tab 77 kept with enabled dropped",
        r77?.ok === true && r77.total === 3 &&
        r88?.ok === true && r88.hasEntry === false &&
        !Object.prototype.hasOwnProperty.call(sessionStore["leakveil:tabBadgeState"], "88") &&
        !Object.prototype.hasOwnProperty.call(sessionStore["leakveil:tabBadgeState"]["77"], "enabled") &&
        !Object.prototype.hasOwnProperty.call(sessionStore["leakveil:tabBadgeState"]["77"].frames, "5") &&
        !Object.prototype.hasOwnProperty.call(Object.prototype, "paused"));
}

// --- MAX_SELECTORS_PER_ORIGIN (200), MAX_ORIGINS (500) & extension-page clickblur IPC ---
{
    const localStore = {
        "leakveil:clickblur": {
            "https://full.example": Array.from({ length: 200 }, (_, i) => `#sel-${i}`),
        },
    };
    const sw = makeSessionChrome({ localStore });
    load(sw.chrome);

    const setsBeforeLimit = sw.calls.localSets;
    const limitResp = await new Promise((res) => sw.listeners.message(
        { type: "leakveil:rememberClickblur", selector: "#sel-200" },
        { tab: { id: 1 }, frameId: 0, origin: "https://full.example" },
        res,
    ));
    check("clickblur limit: >=200 selectors returns { ok: false, reason: 'limit' } without writing",
        limitResp?.ok === false && limitResp.reason === "limit" && sw.calls.localSets === setsBeforeLimit);

    // Extension-page IPC: removeClickblurSelector, clearClickblurOrigin, clearAllClickblur
    let csRmResp, protoRmResp;
    const csRmRet = sw.listeners.message(
        { type: "leakveil:removeClickblurSelector", origin: "https://full.example", selector: "#sel-0" },
        { id: "ext-test-id", tab: { id: 1 }, frameId: 0, url: "https://full.example/app" },
        (r) => { csRmResp = r; },
    );
    const protoRmRet = sw.listeners.message(
        { type: "leakveil:clearClickblurOrigin", origin: "__proto__" },
        { id: "ext-test-id", url: "chrome-extension://ext-test-id/options.html" },
        (r) => { protoRmResp = r; },
    );
    check("extension-page clickblur IPC: rejects web-origin tab senders and __proto__ origin",
        csRmRet === false && csRmResp?.ok === false &&
        protoRmRet === false && protoRmResp?.ok === false);

    // Reject missing url, about/data/blob/file schemes, and foreign extension id even if tab is undefined
    const badSenders = [
        { id: "ext-test-id" },
        { id: "ext-test-id", tab: { id: 9 }, url: "http://example.test/options.html" },
        { id: "ext-test-id", tab: { id: 9 }, url: "about:blank" },
        { id: "ext-test-id", url: "data:text/html,hi" },
        { id: "ext-test-id", url: "blob:https://example.test/123" },
        { id: "ext-test-id", url: "file:///tmp/options.html" },
        { id: "foreign-ext", url: "chrome-extension://ext-test-id/options.html" },
    ];
    check("isExtensionPageSender: strictly rejects missing url, non-extension schemes, web pages, and foreign sender.id",
        badSenders.every((s) => {
            let resp;
            const r = sw.listeners.message(
                { type: "leakveil:clearAllClickblur" },
                s,
                (res) => { resp = res; },
            );
            return r === false && resp?.ok === false;
        }));

    // options.html opened inside an extension tab (sender.tab defined) MUST succeed!
    const optionsTabSender = {
        id: "ext-test-id",
        tab: { id: 99, url: "chrome-extension://ext-test-id/options.html" },
        frameId: 0,
        url: "chrome-extension://ext-test-id/options.html",
    };
    const rmOneResp = await new Promise((res) => sw.listeners.message(
        { type: "leakveil:removeClickblurSelector", origin: "https://full.example", selector: "#sel-0" },
        optionsTabSender,
        res,
    ));
    check("removeClickblurSelector: options.html tab sender succeeds and removes single selector",
        rmOneResp?.ok === true &&
        localStore["leakveil:clickblur"]["https://full.example"].length === 199 &&
        !localStore["leakveil:clickblur"]["https://full.example"].includes("#sel-0"));

    // Fill to 500 origins and test MAX_ORIGINS cap
    for (let i = 1; i < 500; i++) {
        localStore["leakveil:clickblur"][`https://o${i}.example`] = ["#x"];
    }
    const setsBeforeOriginCap = sw.calls.localSets;
    const capResp = await new Promise((res) => sw.listeners.message(
        { type: "leakveil:rememberClickblur", selector: "#overflow" },
        { tab: { id: 1 }, frameId: 0, origin: "https://o500.example" },
        res,
    ));
    check("clickblur MAX_ORIGINS: >=500 origins returns { ok: false, reason: 'origin_limit' } without writing",
        capResp?.ok === false && capResp.reason === "origin_limit" && sw.calls.localSets === setsBeforeOriginCap);

    const clrOriginResp = await new Promise((res) => sw.listeners.message(
        { type: "leakveil:clearClickblurOrigin", origin: "https://full.example" },
        optionsTabSender,
        res,
    ));
    check("clearClickblurOrigin: options.html tab sender deletes single origin cleanly",
        clrOriginResp?.ok === true &&
        !Object.prototype.hasOwnProperty.call(localStore["leakveil:clickblur"], "https://full.example") &&
        Object.keys(localStore["leakveil:clickblur"]).length === 499);

    const clrAllResp = await new Promise((res) => sw.listeners.message(
        { type: "leakveil:clearAllClickblur" },
        optionsTabSender,
        res,
    ));
    check("clearAllClickblur: options.html tab sender empties all origins",
        clrAllResp?.ok === true && Object.keys(localStore["leakveil:clickblur"]).length === 0);

    // Serialized JSON byte cap (2 MiB) enforcement
    const longSel = "#x" + "a".repeat(500);
    for (let i = 0; i < 30; i++) {
        localStore["leakveil:clickblur"][`https://big${i}.example`] = Array.from({ length: 140 }, (_, j) => `${longSel}-${j}`);
    }
    const setsBeforeQuota = sw.calls.localSets;
    const quotaResp = await new Promise((res) => sw.listeners.message(
        { type: "leakveil:rememberClickblur", selector: `${longSel}-overflow` },
        { tab: { id: 1 }, frameId: 0, origin: "https://big30.example" },
        res,
    ));
    check("clickblur byte cap: >2 MiB payload returns { ok: false, reason: 'quota_limit' } without writing",
        quotaResp?.ok === false && quotaResp.reason === "quota_limit" && sw.calls.localSets === setsBeforeQuota);
    const shrinkResp = await new Promise((res) => sw.listeners.message(
        { type: "leakveil:clearClickblurOrigin", origin: "https://big0.example" },
        optionsTabSender,
        res,
    ));
    check("clickblur byte cap: clearClickblurOrigin still succeeds when payload exceeds cap",
        shrinkResp?.ok === true && !Object.prototype.hasOwnProperty.call(localStore["leakveil:clickblur"], "https://big0.example"));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) { console.error("Failures:", failures.join(" | ")); process.exit(1); }

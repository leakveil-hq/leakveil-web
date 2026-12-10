/**
 * LeakVeil Web - background service worker (MV3)
 * Handles the global panic hotkey and relays it to the active tab.
 * No network access of any kind.
 */
const BADGE_STATE_KEY = "leakveil:tabBadgeState";
const CLICKBLUR_KEY = "leakveil:clickblur";
const SETTINGS_KEY = "leakveil:settings";
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_SELECTOR_LEN = 512;
const MAX_SELECTORS_PER_ORIGIN = 200;
const MAX_ORIGINS = 500;
const MAX_CLICKBLUR_BYTES = 2 * 1024 * 1024;
const MAX_CUSTOM_WORD_LEN = 128;
const MAX_BADGE_COUNT = 1_000_000;
const HTTP_URL_PATTERNS = ["http", "https"].map((scheme) => `${scheme}://*/*`);

function isValidTabId(id) {
    return Number.isInteger(id) && id >= 0;
}
function isValidFrameId(id) {
    return Number.isInteger(id) && id >= 0;
}
function isExtensionPageSender(sender) {
    if (!sender || !chrome.runtime?.id || sender.id !== chrome.runtime.id)
        return false;
    if (typeof chrome.runtime.getURL !== "function")
        return false;
    const rawBase = chrome.runtime.getURL("");
    if (typeof rawBase !== "string" || !rawBase || typeof sender.url !== "string" || !sender.url)
        return false;
    const base = rawBase.endsWith("/") ? rawBase : `${rawBase}/`;
    if (!sender.url.startsWith(base))
        return false;
    try {
        const baseUrl = new URL(base);
        const senderUrl = new URL(sender.url);
        if (!baseUrl.protocol.endsWith("-extension:"))
            return false;
        return senderUrl.protocol === baseUrl.protocol && senderUrl.origin === baseUrl.origin;
    }
    catch {
        return false;
    }
}
function utf8ByteLength(str) {
    return typeof TextEncoder === "function" ? new TextEncoder().encode(str).length : str.length * 2;
}
function clampCount(raw) {
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0)
        return 0;
    return Math.min(Math.floor(raw), MAX_BADGE_COUNT);
}
async function toggleTabPanic(tabId) {
    if (!isValidTabId(tabId))
        return;
    let top = null;
    try {
        top = await chrome.tabs.sendMessage(tabId, { type: "leakveil:getState" }, { frameId: 0 });
    }
    catch {
        try {
            top = await chrome.tabs.sendMessage(tabId, { type: "leakveil:getState" });
        }
        catch {
            top = null;
        }
    }
    const nextState = typeof top?.panicOn === "boolean" ? !top.panicOn : true;
    try {
        await chrome.tabs.sendMessage(tabId, { type: "leakveil:panic", state: nextState });
    }
    catch {
        /* tab has no content script - nothing to blur */
    }
}
chrome.commands.onCommand.addListener(async (command) => {
    if (command !== "panic-blur")
        return;
    try {
        const [tab] = await chrome.tabs.query({
            active: true,
            lastFocusedWindow: true,
        });
        if (isValidTabId(tab?.id)) {
            await toggleTabPanic(tab.id);
        }
    }
    catch {
        /* tab query failed - nothing to blur */
    }
});
function getTrustedSenderOrigin(sender) {
    const raw = typeof sender?.origin === "string"
        ? sender.origin
        : (typeof sender?.url === "string" ? sender.url : "");
    if (!raw || raw === "null" || FORBIDDEN_KEYS.has(raw))
        return "";
    try {
        const u = new URL(raw);
        if ((u.protocol !== "http:" && u.protocol !== "https:") ||
            !u.origin ||
            u.origin === "null" ||
            FORBIDDEN_KEYS.has(u.origin)) {
            return "";
        }
        return u.origin;
    }
    catch {
        return "";
    }
}
const tabBadgeState = new Map();
let badgeHydrated = false;
let badgeHydratePromise = null;
let badgeNeedsPersist = false;
let badgeQueue = Promise.resolve();
function hasSessionStorage() {
    return typeof chrome.storage?.session?.get === "function" && typeof chrome.storage?.session?.set === "function";
}
function serializeBadgeState() {
    const out = {};
    for (const [tabId, entry] of tabBadgeState.entries()) {
        const item = {
            paused: Boolean(entry.paused),
            frames: Object.fromEntries(entry.frames.entries()),
        };
        if (entry.topDocId)
            item.topDocId = entry.topDocId;
        if (typeof entry.topRevision === "number" && Number.isFinite(entry.topRevision) && entry.topRevision > 0)
            item.topRevision = Math.floor(entry.topRevision);
        out[String(tabId)] = item;
    }
    return out;
}
function hydrateFromObject(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
        return;
    for (const [tabKey, val] of Object.entries(raw)) {
        if (!/^\d+$/.test(tabKey))
            continue;
        const tabId = Number(tabKey);
        if (!Number.isSafeInteger(tabId) || tabId < 0 || !val || typeof val !== "object" || Array.isArray(val))
            continue;
        if (tabBadgeState.has(tabId))
            continue;
        const frames = new Map();
        if (val.frames && typeof val.frames === "object" && !Array.isArray(val.frames)) {
            for (const [fKey, fVal] of Object.entries(val.frames)) {
                if (!/^\d+$/.test(fKey))
                    continue;
                const fId = Number(fKey);
                if (!Number.isSafeInteger(fId) || fId < 0)
                    continue;
                if (typeof fVal === "number" && Number.isFinite(fVal) && fVal >= 0) {
                    const clamped = clampCount(fVal);
                    if (fId !== 0 && clamped === 0)
                        continue;
                    frames.set(fId, clamped);
                }
            }
        }
        const topDocId = typeof val.topDocId === "string" && val.topDocId ? val.topDocId : null;
        const topRevision = typeof val.topRevision === "number" && Number.isFinite(val.topRevision) && val.topRevision >= 0
            ? Math.floor(val.topRevision)
            : 0;
        tabBadgeState.set(tabId, {
            paused: Boolean(val.paused),
            frames,
            topDocId,
            topRevision,
        });
    }
}
async function ensureBadgeHydrated() {
    if (badgeHydrated)
        return;
    if (!hasSessionStorage()) {
        badgeHydrated = true;
        return;
    }
    if (!badgeHydratePromise) {
        badgeHydratePromise = (async () => {
            try {
                const res = await chrome.storage.session.get(BADGE_STATE_KEY);
                hydrateFromObject(res?.[BADGE_STATE_KEY]);
                badgeHydrated = true;
                if (typeof chrome.tabs?.query === "function" && tabBadgeState.size > 0) {
                    try {
                        const liveTabs = await chrome.tabs.query({});
                        if (Array.isArray(liveTabs)) {
                            const liveIds = new Set();
                            for (const t of liveTabs) {
                                if (isValidTabId(t?.id))
                                    liveIds.add(t.id);
                            }
                            let pruned = false;
                            for (const tid of Array.from(tabBadgeState.keys())) {
                                if (!liveIds.has(tid)) {
                                    tabBadgeState.delete(tid);
                                    pruned = true;
                                }
                            }
                            if (pruned) {
                                badgeNeedsPersist = true;
                                try {
                                    await chrome.storage.session.set({ [BADGE_STATE_KEY]: serializeBadgeState() });
                                    badgeNeedsPersist = false;
                                }
                                catch {
                                    /* will persist on next successful badge op */
                                }
                            }
                        }
                    }
                    catch {
                        /* tabs.query unavailable or failed */
                    }
                }
            }
            catch {
                badgeHydratePromise = null;
            }
        })();
    }
    await badgeHydratePromise;
}
function enqueueBadgeOp(fn, persist = true) {
    if (!hasSessionStorage())
        return fn();
    const next = badgeQueue.then(async () => {
        await ensureBadgeHydrated();
        const before = JSON.stringify(serializeBadgeState());
        const result = await fn();
        const serialized = serializeBadgeState();
        const after = JSON.stringify(serialized);
        if (after !== before)
            badgeNeedsPersist = true;
        if (persist && badgeHydrated && badgeNeedsPersist) {
            try {
                await chrome.storage.session.set({ [BADGE_STATE_KEY]: serialized });
                badgeNeedsPersist = false;
            }
            catch {
                /* session storage unavailable */
            }
        }
        return result;
    });
    badgeQueue = next.catch(() => { });
    return next;
}
let clickblurQueue = Promise.resolve();
function enqueueClickblurWrite(mutator, { enforceByteCap = false } = {}) {
    const run = clickblurQueue.then(async () => {
        const res = await chrome.storage.local.get(CLICKBLUR_KEY);
        const raw = res?.[CLICKBLUR_KEY];
        const all = Object.create(null);
        if (raw && typeof raw === "object" && !Array.isArray(raw)) {
            for (const [k, v] of Object.entries(raw)) {
                if (!FORBIDDEN_KEYS.has(k))
                    all[k] = v;
            }
        }
        const outcome = mutator(all);
        if (outcome?.changed) {
            const out = {};
            for (const [k, v] of Object.entries(all)) {
                if (!FORBIDDEN_KEYS.has(k))
                    out[k] = v;
            }
            if (enforceByteCap && utf8ByteLength(JSON.stringify({ [CLICKBLUR_KEY]: out })) > MAX_CLICKBLUR_BYTES) {
                return { ok: false, reason: "quota_limit" };
            }
            await chrome.storage.local.set({ [CLICKBLUR_KEY]: out });
        }
        return outcome?.response ?? { ok: true };
    });
    clickblurQueue = run.catch(() => { });
    return run;
}
function renderTabBadge(tabId) {
    if (!chrome.action?.setBadgeText)
        return;
    const entry = tabBadgeState.get(tabId);
    let text = "";
    let color = "";
    if (entry?.paused) {
        text = "OFF";
        color = "#6e7681";
    }
    else if (entry) {
        let total = 0;
        for (const n of entry.frames.values()) {
            if (typeof n === "number" && n > 0)
                total += n;
        }
        if (total > 0) {
            text = total > 99 ? "99+" : String(total);
            color = "#0f766e";
        }
    }
    try {
        Promise.resolve(chrome.action.setBadgeText({ tabId, text })).catch(() => { });
        if (text && chrome.action.setBadgeBackgroundColor) {
            Promise.resolve(chrome.action.setBadgeBackgroundColor({ tabId, color })).catch(() => { });
        }
    }
    catch {
        /* action API unavailable */
    }
}
chrome.tabs?.onRemoved?.addListener?.((tabId) => {
    if (!isValidTabId(tabId))
        return;
    void enqueueBadgeOp(() => {
        tabBadgeState.delete(tabId);
    }, true);
});
chrome.tabs?.onUpdated?.addListener?.((tabId, changeInfo) => {
    if (changeInfo?.status !== "loading" || !isValidTabId(tabId))
        return;
    void enqueueBadgeOp(() => {
        const existed = tabBadgeState.delete(tabId);
        if (existed)
            renderTabBadge(tabId);
    }, true);
});
chrome.tabs?.onReplaced?.addListener?.((_addedTabId, removedTabId) => {
    if (!isValidTabId(removedTabId))
        return;
    void enqueueBadgeOp(() => {
        tabBadgeState.delete(removedTabId);
    }, true);
});
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (sender?.id && chrome.runtime?.id && sender.id !== chrome.runtime.id) {
        if (msg?.type === "leakveil:getTabBadgeCount" ||
            msg?.type === "leakveil:removeClickblurSelector" ||
            msg?.type === "leakveil:clearClickblurOrigin" ||
            msg?.type === "leakveil:clearAllClickblur" ||
            msg?.type === "leakveil:clearOriginClickblur" ||
            msg?.type === "leakveil:rememberClickblur") {
            sendResponse({ ok: false });
        }
        return false;
    }
    if (msg?.type === "leakveil:getTabBadgeCount") {
        if (!isExtensionPageSender(sender) || !isValidTabId(msg.tabId)) {
            sendResponse({ ok: false });
            return false;
        }
        const tabId = msg.tabId;
        const compute = () => {
            const entry = tabBadgeState.get(tabId);
            let total = 0;
            if (entry) {
                for (const n of entry.frames.values()) {
                    if (typeof n === "number" && n > 0)
                        total += n;
                }
            }
            return {
                ok: true,
                total,
                paused: Boolean(entry?.paused),
                hasEntry: Boolean(entry && entry.frames.size > 0),
                appliedRevision: entry?.topRevision ?? 0,
            };
        };
        if (!hasSessionStorage()) {
            sendResponse(compute());
            return false;
        }
        void enqueueBadgeOp(compute, false).then(
            (res) => sendResponse(res),
            () => sendResponse({ ok: false }),
        );
        return true;
    }
    if (msg?.type === "leakveil:removeClickblurSelector") {
        if (!isExtensionPageSender(sender)) {
            sendResponse({ ok: false });
            return false;
        }
        const origin = typeof msg.origin === "string" ? msg.origin.trim() : "";
        const selector = typeof msg.selector === "string" ? msg.selector.trim() : "";
        if (!origin || FORBIDDEN_KEYS.has(origin) || !selector) {
            sendResponse({ ok: false });
            return false;
        }
        void enqueueClickblurWrite((all) => {
            const list = Array.isArray(all[origin]) ? all[origin] : null;
            if (!list)
                return { changed: false, response: { ok: true } };
            const next = list.filter((s) => s !== selector);
            if (next.length === list.length)
                return { changed: false, response: { ok: true } };
            if (next.length)
                all[origin] = next;
            else
                delete all[origin];
            return { changed: true, response: { ok: true } };
        }).then(
            (res) => sendResponse(res),
            () => sendResponse({ ok: false }),
        );
        return true;
    }
    if (msg?.type === "leakveil:clearClickblurOrigin") {
        if (!isExtensionPageSender(sender)) {
            sendResponse({ ok: false });
            return false;
        }
        const origin = typeof msg.origin === "string" ? msg.origin.trim() : "";
        if (!origin || FORBIDDEN_KEYS.has(origin)) {
            sendResponse({ ok: false });
            return false;
        }
        void enqueueClickblurWrite((all) => {
            if (!Object.prototype.hasOwnProperty.call(all, origin))
                return { changed: false, response: { ok: true } };
            delete all[origin];
            return { changed: true, response: { ok: true } };
        }).then(
            (res) => sendResponse(res),
            () => sendResponse({ ok: false }),
        );
        return true;
    }
    if (msg?.type === "leakveil:clearAllClickblur") {
        if (!isExtensionPageSender(sender)) {
            sendResponse({ ok: false });
            return false;
        }
        void enqueueClickblurWrite((all) => {
            const keys = Object.keys(all);
            if (!keys.length)
                return { changed: false, response: { ok: true } };
            for (const k of keys)
                delete all[k];
            return { changed: true, response: { ok: true } };
        }).then(
            (res) => sendResponse(res),
            () => sendResponse({ ok: false }),
        );
        return true;
    }
    if (!isValidTabId(sender?.tab?.id))
        return false;
    if (msg?.type === "leakveil:badgeUpdate") {
        if (!isValidFrameId(sender.frameId))
            return false;
        if (sender.documentLifecycle && sender.documentLifecycle !== "active")
            return false;
        const tabId = sender.tab.id;
        const frameId = sender.frameId;
        const count = clampCount(msg.count);
        const docId = typeof sender.documentId === "string" && sender.documentId ? sender.documentId : null;
        const appliedRevision = typeof msg.appliedRevision === "number" &&
            Number.isFinite(msg.appliedRevision) &&
            msg.appliedRevision >= 0
            ? Math.floor(msg.appliedRevision)
            : null;
        void enqueueBadgeOp(() => {
            let entry = tabBadgeState.get(tabId);
            if (!entry && frameId !== 0 && count === 0)
                return;
            if (!entry) {
                entry = { paused: false, frames: new Map(), topDocId: null, topRevision: 0 };
                tabBadgeState.set(tabId, entry);
            }
            if (frameId === 0) {
                if (entry.topDocId && docId && entry.topDocId !== docId)
                    entry.frames.clear();
                if (docId)
                    entry.topDocId = docId;
                entry.paused = Boolean(msg.sitePaused);
                if (appliedRevision !== null)
                    entry.topRevision = appliedRevision;
                entry.frames.set(0, count);
            }
            else if (count === 0) {
                entry.frames.delete(frameId);
            }
            else {
                entry.frames.set(frameId, count);
            }
            renderTabBadge(tabId);
        }, true);
        return false;
    }
    if (msg?.type === "leakveil:clearOriginClickblur") {
        const origin = getTrustedSenderOrigin(sender);
        if (!origin) {
            sendResponse({ ok: false });
            return false;
        }
        void enqueueClickblurWrite((all) => {
            if (Object.prototype.hasOwnProperty.call(all, origin)) {
                delete all[origin];
                return { changed: true, response: { ok: true } };
            }
            return { changed: false, response: { ok: true } };
        }).then(
            (res) => sendResponse(res),
            () => sendResponse({ ok: false }),
        );
        return true;
    }
    if (msg?.type === "leakveil:rememberClickblur") {
        const origin = getTrustedSenderOrigin(sender);
        const selector = typeof msg.selector === "string" ? msg.selector.trim() : "";
        if (!origin || !selector || selector.length > MAX_SELECTOR_LEN) {
            sendResponse({ ok: false });
            return false;
        }
        void enqueueClickblurWrite((all) => {
            const hasOrigin = Object.prototype.hasOwnProperty.call(all, origin);
            if (!hasOrigin && Object.keys(all).length >= MAX_ORIGINS)
                return { changed: false, response: { ok: false, reason: "origin_limit" } };
            const list = Array.isArray(all[origin]) ? [...all[origin]] : [];
            if (list.includes(selector))
                return { changed: false, response: { ok: true, duplicate: true } };
            if (list.length >= MAX_SELECTORS_PER_ORIGIN)
                return { changed: false, response: { ok: false, reason: "limit" } };
            list.push(selector);
            all[origin] = list;
            return { changed: true, response: { ok: true } };
        }, { enforceByteCap: true }).then(
            (res) => sendResponse(res),
            () => sendResponse({ ok: false }),
        );
        return true;
    }
    if (msg?.type === "leakveil:panic-dismiss") {
        if (sender.frameId !== 0)
            return false;
        try {
            Promise.resolve(chrome.tabs.sendMessage(sender.tab.id, { type: "leakveil:panic", state: false })).catch(() => { });
        }
        catch {
            /* tabs.sendMessage unavailable */
        }
        return false;
    }
    if (msg?.type === "leakveil:pickDone" || msg?.type === "leakveil:pickCancel") {
        try {
            Promise.resolve(chrome.tabs.sendMessage(sender.tab.id, { type: "leakveil:pickStop" })).catch(() => { });
        }
        catch {
            /* tabs.sendMessage unavailable */
        }
        return false;
    }
    return false;
});
const MENU_BLUR_ID = "leakveil-blur-element";
const MENU_UNBLUR_ID = "leakveil-unblur-element";
function setupContextMenus() {
    if (!chrome.contextMenus)
        return;
    chrome.contextMenus.removeAll(() => {
        void chrome.runtime.lastError;
        chrome.contextMenus.create({
            id: MENU_BLUR_ID,
            title: "LeakVeil: Blur this element",
            contexts: ["all"],
            documentUrlPatterns: HTTP_URL_PATTERNS,
        }, () => { void chrome.runtime.lastError; });
        chrome.contextMenus.create({
            id: MENU_UNBLUR_ID,
            title: "LeakVeil: Unblur this element",
            contexts: ["all"],
            documentUrlPatterns: HTTP_URL_PATTERNS,
        }, () => { void chrome.runtime.lastError; });
    });
}
chrome.contextMenus?.onClicked?.addListener(async (info, tab) => {
    if (!isValidTabId(tab?.id))
        return;
    const type = info.menuItemId === MENU_BLUR_ID
        ? "leakveil:contextBlur"
        : info.menuItemId === MENU_UNBLUR_ID
            ? "leakveil:contextUnblur"
            : null;
    if (!type)
        return;
    const opts = isValidFrameId(info.frameId) ? { frameId: info.frameId } : { frameId: 0 };
    try {
        await chrome.tabs.sendMessage(tab.id, { type }, opts);
    }
    catch {
        /* frame has no content script */
    }
});
chrome.runtime.onStartup?.addListener?.(() => {
    setupContextMenus();
});
chrome.runtime.onInstalled.addListener(async (details) => {
    setupContextMenus();
    if (details.reason !== "install")
        return;
    const defaults = {
        version: 1,
        activeProfileId: "default",
        pausedHosts: [],
        profiles: {
            default: {
                name: "Default",
                enabled: true,
                mode: "solid",
                patterns: { apiKey: true, email: true, phone: true, ip: true, card: true },
                customWords: [],
            },
        },
    };
    try {
        const existing = await chrome.storage.local.get(SETTINGS_KEY);
        if (!existing[SETTINGS_KEY]) {
            await chrome.storage.local.set({ [SETTINGS_KEY]: defaults });
        }
    }
    catch {
        /* first-run seeding failed; content script falls back to defaults */
    }
});

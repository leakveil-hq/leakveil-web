/**
 * LeakVeil Web - popup logic
 */
const SETTINGS_KEY = "leakveil:settings";
const DEFAULT_PICK_LABEL = "Click-to-blur an element";
const DEFAULT_PROFILE = {
    name: "Default",
    enabled: true,
    mode: "solid",
    patterns: { apiKey: true, email: true, phone: true, ip: true, card: true },
    customWords: [],
};
const DEFAULT_SETTINGS = {
    version: 1,
    activeProfileId: "default",
    pausedHosts: [],
    profiles: { default: DEFAULT_PROFILE },
};
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const VALID_MODES = new Set(["blur", "pixelate", "solid", "fake"]);
const PATTERN_KEYS = ["apiKey", "email", "phone", "ip", "card"];
const MAX_CUSTOM_WORDS = 1000;
const MAX_CUSTOM_WORD_LEN = 128;
function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
}
function safeRevision(v) {
    return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
}
function normalizeHostname(h) {
    return typeof h === "string" ? h.trim().toLowerCase().replace(/\.+$/, "") : "";
}
function normalizePausedHosts(raw) {
    if (!Array.isArray(raw))
        return [];
    const seen = new Set();
    const out = [];
    for (const h of raw) {
        if (typeof h !== "string")
            continue;
        const clean = normalizeHostname(h);
        if (!clean || seen.has(clean))
            continue;
        seen.add(clean);
        out.push(clean);
    }
    return out;
}
function normalizeSettings(raw) {
    if (raw && typeof raw === "object" && !Array.isArray(raw) &&
        raw.profiles && typeof raw.profiles === "object" && !Array.isArray(raw.profiles)) {
        const normalizedProfiles = {};
        for (const [id, prof] of Object.entries(raw.profiles)) {
            if (!id || FORBIDDEN_KEYS.has(id))
                continue;
            if (!prof || typeof prof !== "object" || Array.isArray(prof)) {
                normalizedProfiles[id] = { ...structuredClone(DEFAULT_PROFILE), name: id };
                continue;
            }
            const srcPat = prof.patterns && typeof prof.patterns === "object" && !Array.isArray(prof.patterns)
                ? prof.patterns
                : null;
            const patterns = {};
            for (const k of PATTERN_KEYS) {
                patterns[k] = srcPat && hasOwn(srcPat, k) && typeof srcPat[k] === "boolean"
                    ? srcPat[k]
                    : DEFAULT_PROFILE.patterns[k];
            }
            const trimmedName = typeof prof.name === "string" ? prof.name.trim() : "";
            const customWords = Array.isArray(prof.customWords)
                ? prof.customWords
                    .filter((w) => typeof w === "string")
                    .map((w) => w.trim())
                    .filter((w) => {
                        if (!w || w.length > MAX_CUSTOM_WORD_LEN * 2)
                            return false;
                        const len = [...w].length;
                        return len >= 2 && len <= MAX_CUSTOM_WORD_LEN && /[\p{L}\p{N}]/u.test(w);
                    })
                    .slice(0, MAX_CUSTOM_WORDS)
                : [];
            normalizedProfiles[id] = {
                name: trimmedName || id,
                enabled: typeof prof.enabled === "boolean" ? prof.enabled : DEFAULT_PROFILE.enabled,
                mode: typeof prof.mode === "string" && VALID_MODES.has(prof.mode) ? prof.mode : DEFAULT_PROFILE.mode,
                patterns,
                customWords,
            };
        }
        const ids = Object.keys(normalizedProfiles);
        if (ids.length) {
            const activeProfileId = typeof raw.activeProfileId === "string" &&
                !FORBIDDEN_KEYS.has(raw.activeProfileId) &&
                hasOwn(normalizedProfiles, raw.activeProfileId)
                ? raw.activeProfileId
                : ids[0];
            return {
                version: 1,
                activeProfileId,
                pausedHosts: normalizePausedHosts(raw.pausedHosts),
                profiles: normalizedProfiles,
                revision: safeRevision(raw.revision),
            };
        }
    }
    return { ...structuredClone(DEFAULT_SETTINGS), revision: 0 };
}
let currentHostname = "";
let currentTabId = undefined;
let currentSettings = null;
let saveQueue = Promise.resolve();
let statsReqSeq = 0;
let inFlightSaves = 0;
let uiInFlight = 0;
let pauseInFlight = 0;
let uiEditSeq = 0;
let pauseEditSeq = 0;
let pendingAwaitRevision = 0;
let resetInFlight = false;
async function readStoredSettingsStrict() {
    const res = await chrome.storage.local.get(SETTINGS_KEY);
    return normalizeSettings(res?.[SETTINGS_KEY]);
}
async function loadSettings() {
    try {
        return await readStoredSettingsStrict();
    }
    catch {
        /* storage unavailable - fall through to defaults */
        return normalizeSettings(undefined);
    }
}
async function saveSettings(s) {
    await chrome.storage.local.set({ [SETTINGS_KEY]: s });
}
async function activeTabId() {
    try {
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        const tab = Array.isArray(tabs) ? tabs[0] : null;
        return Number.isInteger(tab?.id) && tab.id >= 0 ? tab.id : undefined;
    }
    catch {
        return undefined;
    }
}
function syncPauseControl(settings, { skipChecked = false } = {}) {
    const pauseEl = document.getElementById("pauseSite");
    const pauseLabel = document.getElementById("pauseSiteLabel");
    if (!pauseEl || !pauseLabel)
        return;
    const paused = normalizePausedHosts(settings?.pausedHosts);
    pauseEl.disabled = !currentHostname;
    if (!skipChecked)
        pauseEl.checked = !!currentHostname && paused.includes(currentHostname);
    pauseLabel.textContent = currentHostname ? `Pause on ${currentHostname}` : "Pause on this site";
}
function setTabActionsState({ available, sitePaused = false }) {
    const pickBtn = document.getElementById("pick");
    const resetBtn = document.getElementById("resetOverrides");
    if (pickBtn) {
        pickBtn.textContent = DEFAULT_PICK_LABEL;
        if (!available) {
            pickBtn.disabled = true;
            pickBtn.removeAttribute("title");
        }
        else if (sitePaused) {
            pickBtn.disabled = true;
            pickBtn.title = "Unpause this site to use Click-to-blur";
        }
        else {
            pickBtn.disabled = false;
            pickBtn.removeAttribute("title");
        }
    }
    if (resetBtn)
        resetBtn.disabled = !available || resetInFlight;
}
function setStatsText(text, isError = false) {
    const stats = document.getElementById("stats");
    if (!stats)
        return;
    stats.classList.toggle("stats-error", isError);
    stats.textContent = text;
}
async function refreshStats(awaitRevision) {
    if (typeof awaitRevision === "number" && Number.isFinite(awaitRevision) && awaitRevision > pendingAwaitRevision) {
        pendingAwaitRevision = awaitRevision;
    }
    const targetRev = pendingAwaitRevision > 0 ? pendingAwaitRevision : undefined;
    const reqSeq = ++statsReqSeq;
    const startPauseSeq = pauseEditSeq;
    const id = await activeTabId();
    if (reqSeq !== statsReqSeq)
        return;
    currentTabId = id;
    if (id === undefined) {
        currentHostname = "";
        pendingAwaitRevision = 0;
        syncPauseControl(currentSettings);
        setTabActionsState({ available: false });
        setStatsText("No active tab.");
        return;
    }
    try {
        // Settings changes reach the page via a debounced storage listener, so a
        // getState right after saving can return the pre-change count. Bump a
        // revision on each save and wait (bounded) until the page reports it.
        const deadline = Date.now() + 2000;
        let res;
        do {
            res = await chrome.tabs.sendMessage(id, { type: "leakveil:getState" }, { frameId: 0 });
            if (reqSeq !== statsReqSeq)
                return;
            if (!res || res.ok !== true)
                throw new Error("invalid_state");
            if (targetRev === undefined || safeRevision(res.appliedRevision) >= targetRev)
                break;
            await new Promise((r) => setTimeout(r, 100));
            if (reqSeq !== statsReqSeq)
                return;
        } while (Date.now() < deadline);
        if (!res || res.ok !== true || typeof res.hostname !== "string")
            throw new Error("invalid_state");
        currentHostname = normalizeHostname(res.hostname);
        syncPauseControl(currentSettings, {
            skipChecked: pauseInFlight > 0 || pauseEditSeq !== startPauseSeq,
        });
        setTabActionsState({ available: true, sitePaused: res.sitePaused === true });
        let displayCount = typeof res.masked === "number" && Number.isFinite(res.masked) ? res.masked : 0;
        try {
            const bg = await chrome.runtime.sendMessage({ type: "leakveil:getTabBadgeCount", tabId: id });
            if (reqSeq !== statsReqSeq)
                return;
            if (bg?.ok === true && bg.hasEntry && typeof bg.total === "number" && Number.isFinite(bg.total)) {
                const bgRev = safeRevision(bg.appliedRevision);
                if (targetRev === undefined || bgRev >= targetRev) {
                    displayCount = bg.total;
                    if (targetRev !== undefined && targetRev === pendingAwaitRevision)
                        pendingAwaitRevision = 0;
                }
            }
        }
        catch {
            /* background unavailable in minimal test stubs */
        }
        if (reqSeq !== statsReqSeq)
            return;
        if (res.sitePaused === true) {
            setStatsText(`Paused on ${currentHostname || "this site"} (masked: ${displayCount})`);
        }
        else if (res.enabled === false) {
            setStatsText(displayCount > 0
                ? `Masking off on this profile (manual: ${displayCount})`
                : "Masking off on this profile");
        }
        else {
            setStatsText(`Masked on this page: ${displayCount}`);
        }
    }
    catch {
        if (reqSeq !== statsReqSeq)
            return;
        currentHostname = "";
        pendingAwaitRevision = 0;
        syncPauseControl(currentSettings);
        setTabActionsState({ available: false });
        setStatsText("Unavailable on this page — reload tab or check if restricted.");
    }
}
function enqueueSave(mutate) {
    const run = saveQueue.then(async () => {
        const latest = await readStoredSettingsStrict();
        const shouldSave = mutate(latest);
        if (shouldSave === false) {
            currentSettings = structuredClone(latest);
            return { settings: latest, saved: false };
        }
        const prevRev = safeRevision(currentSettings?.revision);
        const latestRev = safeRevision(latest.revision);
        latest.revision = Math.max(prevRev, latestRev) + 1;
        await saveSettings(latest);
        currentSettings = structuredClone(latest);
        return { settings: latest, saved: true };
    });
    saveQueue = run.catch(() => { });
    return run;
}
async function saveAndRefresh(mutate) {
    const result = await enqueueSave(mutate);
    if (result.saved) {
        void refreshStats(result.settings.revision);
    }
    else {
        void refreshStats();
    }
    return result;
}
async function renderShortcutHint() {
    const shortcutEl = document.getElementById("panicShortcut");
    const peekKeyEl = document.getElementById("peekKey");
    const platform = navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || "";
    const isMac = /mac/i.test(platform);
    if (isMac && peekKeyEl)
        peekKeyEl.textContent = "Option";
    if (!shortcutEl || typeof chrome.commands?.getAll !== "function")
        return;
    let cmds;
    try {
        cmds = await chrome.commands.getAll();
    }
    catch {
        return;
    }
    if (!Array.isArray(cmds))
        return;
    const panicCmd = cmds.find((c) => c?.name === "panic-blur");
    if (!panicCmd)
        return;
    const rawShortcut = typeof panicCmd.shortcut === "string" ? panicCmd.shortcut.trim() : "";
    shortcutEl.replaceChildren();
    if (!rawShortcut) {
        shortcutEl.textContent = "Unassigned";
        return;
    }
    let parts;
    if (rawShortcut.includes("+")) {
        parts = rawShortcut.split("+").map((p) => p.trim()).filter(Boolean);
        if (isMac)
            parts = parts.map((p) => (/^alt$/i.test(p) ? "Option" : p));
    }
    else {
        const mods = [];
        let rest = rawShortcut;
        while (rest.length > 1 && "⌘⌃⌥⇧".includes(rest[0])) {
            mods.push(rest[0]);
            rest = rest.slice(1);
        }
        parts = [...mods, rest].filter(Boolean);
    }
    parts.forEach((part, idx) => {
        if (idx > 0)
            shortcutEl.appendChild(document.createTextNode("+"));
        const kbd = document.createElement("kbd");
        kbd.textContent = part;
        shortcutEl.appendChild(kbd);
    });
}
async function main() {
    const enabledEl = document.getElementById("enabled");
    const pauseEl = document.getElementById("pauseSite");
    const profileEl = document.getElementById("profile");
    const modeEl = document.getElementById("mode");
    const pickBtn = document.getElementById("pick");
    const optBtn = document.getElementById("options");
    const resetBtn = document.getElementById("resetOverrides");
    let initialLoadFailed = false;
    try {
        currentSettings = await readStoredSettingsStrict();
    }
    catch {
        initialLoadFailed = true;
        currentSettings = normalizeSettings(undefined);
    }
    let settings = structuredClone(currentSettings);
    function activeProfileOf(s) {
        return hasOwn(s.profiles, s.activeProfileId) ? s.profiles[s.activeProfileId] : DEFAULT_PROFILE;
    }
    function renderProfiles(s) {
        profileEl.replaceChildren();
        for (const [id, p] of Object.entries(s.profiles)) {
            const o = document.createElement("option");
            o.value = id;
            o.textContent = p?.name || id;
            if (id === s.activeProfileId)
                o.selected = true;
            profileEl.appendChild(o);
        }
    }
    function applySettingsToUi(s, { syncPause = true } = {}) {
        renderProfiles(s);
        const activeProf = activeProfileOf(s);
        enabledEl.checked = typeof activeProf.enabled === "boolean" ? activeProf.enabled : DEFAULT_PROFILE.enabled;
        modeEl.value = activeProf.mode || DEFAULT_PROFILE.mode;
        if (syncPause)
            syncPauseControl(s);
    }
    applySettingsToUi(settings, { syncPause: true });
    enabledEl.addEventListener("change", async () => {
        const seq = ++uiEditSeq;
        inFlightSaves++;
        uiInFlight++;
        const nextChecked = enabledEl.checked;
        const targetId = profileEl.value || settings.activeProfileId;
        if (hasOwn(settings.profiles, targetId))
            settings.profiles[targetId].enabled = nextChecked;
        try {
            const result = await saveAndRefresh((latest) => {
                if (!hasOwn(latest.profiles, targetId))
                    return false;
                latest.profiles[targetId].enabled = nextChecked;
                return true;
            });
            settings = structuredClone(result.settings);
            if (uiInFlight === 1 || seq === uiEditSeq)
                applySettingsToUi(settings, { syncPause: pauseInFlight === 0 });
        }
        catch {
            settings = structuredClone(currentSettings);
            if (seq === uiEditSeq)
                applySettingsToUi(settings, { syncPause: pauseInFlight === 0 });
            setStatsText("Could not save settings. Changes reverted.", true);
        }
        finally {
            uiInFlight--;
            inFlightSaves--;
        }
    });
    pauseEl?.addEventListener("change", async () => {
        if (!currentHostname)
            return;
        const pSeq = ++pauseEditSeq;
        inFlightSaves++;
        pauseInFlight++;
        const host = currentHostname;
        const shouldPause = pauseEl.checked;
        try {
            const result = await saveAndRefresh((latest) => {
                const set = new Set(normalizePausedHosts(latest.pausedHosts));
                if (shouldPause)
                    set.add(host);
                else
                    set.delete(host);
                latest.pausedHosts = Array.from(set);
                return true;
            });
            settings = structuredClone(result.settings);
            if (pauseInFlight === 1 && pSeq === pauseEditSeq) {
                syncPauseControl(settings);
            }
        }
        catch {
            settings = structuredClone(currentSettings);
            if (pSeq === pauseEditSeq)
                syncPauseControl(settings);
            setStatsText("Could not save site pause state. Changes reverted.", true);
        }
        finally {
            pauseInFlight--;
            inFlightSaves--;
        }
    });
    profileEl.addEventListener("change", async () => {
        const seq = ++uiEditSeq;
        inFlightSaves++;
        uiInFlight++;
        const nextProfileId = profileEl.value;
        if (hasOwn(settings.profiles, nextProfileId)) {
            settings.activeProfileId = nextProfileId;
            const preview = settings.profiles[nextProfileId];
            enabledEl.checked = typeof preview.enabled === "boolean" ? preview.enabled : DEFAULT_PROFILE.enabled;
            modeEl.value = preview.mode || DEFAULT_PROFILE.mode;
        }
        try {
            const result = await saveAndRefresh((latest) => {
                if (!hasOwn(latest.profiles, nextProfileId))
                    return false;
                latest.activeProfileId = nextProfileId;
                return true;
            });
            settings = structuredClone(result.settings);
            if (seq === uiEditSeq)
                applySettingsToUi(settings, { syncPause: pauseInFlight === 0 });
        }
        catch {
            settings = structuredClone(currentSettings);
            if (seq === uiEditSeq)
                applySettingsToUi(settings, { syncPause: pauseInFlight === 0 });
            setStatsText("Could not switch profile. Changes reverted.", true);
        }
        finally {
            uiInFlight--;
            inFlightSaves--;
        }
    });
    modeEl.addEventListener("change", async () => {
        const seq = ++uiEditSeq;
        inFlightSaves++;
        uiInFlight++;
        const nextMode = modeEl.value;
        const targetId = profileEl.value || settings.activeProfileId;
        if (hasOwn(settings.profiles, targetId) && VALID_MODES.has(nextMode))
            settings.profiles[targetId].mode = nextMode;
        try {
            const result = await saveAndRefresh((latest) => {
                if (!hasOwn(latest.profiles, targetId) || !VALID_MODES.has(nextMode))
                    return false;
                latest.profiles[targetId].mode = nextMode;
                return true;
            });
            settings = structuredClone(result.settings);
            if (uiInFlight === 1 || seq === uiEditSeq)
                applySettingsToUi(settings, { syncPause: pauseInFlight === 0 });
        }
        catch {
            settings = structuredClone(currentSettings);
            if (seq === uiEditSeq)
                applySettingsToUi(settings, { syncPause: pauseInFlight === 0 });
            setStatsText("Could not save mask style. Changes reverted.", true);
        }
        finally {
            uiInFlight--;
            inFlightSaves--;
        }
    });
    pickBtn.addEventListener("click", async () => {
        await saveQueue;
        const id = await activeTabId();
        if (id !== undefined) {
            try {
                await chrome.tabs.sendMessage(id, { type: "leakveil:pickStart" });
                await saveQueue;
                window.close();
            }
            catch {
                pickBtn.textContent = "Not available on this page";
            }
        }
    });
    resetBtn?.addEventListener("click", async () => {
        if (resetInFlight)
            return;
        resetInFlight = true;
        resetBtn.disabled = true;
        try {
            const id = await activeTabId();
            if (id !== undefined) {
                await chrome.tabs.sendMessage(id, { type: "leakveil:resetOverrides" });
            }
        }
        catch {
            /* page has no content script or tab navigated */
        }
        finally {
            resetInFlight = false;
            await refreshStats();
        }
    });
    optBtn.addEventListener("click", async () => {
        await saveQueue;
        try {
            await Promise.resolve(chrome.runtime.openOptionsPage()).catch(() => { });
        }
        catch {
            /* options page unavailable */
        }
    });
    chrome.storage?.onChanged?.addListener?.((changes, area) => {
        if (area !== "local" || !changes || !hasOwn(changes, SETTINGS_KEY))
            return;
        if (inFlightSaves > 0)
            return;
        currentSettings = normalizeSettings(changes[SETTINGS_KEY]?.newValue);
        settings = structuredClone(currentSettings);
        applySettingsToUi(settings, { syncPause: pauseInFlight === 0 });
    });
    chrome.runtime.onMessage.addListener((msg, sender) => {
        if (msg?.type !== "leakveil:pickDone")
            return;
        if (sender?.tab?.id !== undefined && currentTabId !== undefined && sender.tab.id !== currentTabId)
            return;
        void refreshStats();
    });
    enabledEl.disabled = false;
    profileEl.disabled = false;
    modeEl.disabled = false;
    optBtn.disabled = false;
    await Promise.all([renderShortcutHint(), refreshStats()]);
    if (initialLoadFailed) {
        setStatsText("Could not load settings from local storage.", true);
    }
}
void main();

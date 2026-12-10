/**
 * LeakVeil Web - options page logic
 */
const SETTINGS_KEY = "leakveil:settings";
const CLICKBLUR_KEY = "leakveil:clickblur";
const MAX_SELECTOR_LEN = 512;
const MAX_SELECTORS_PER_ORIGIN = 200;
const MAX_CUSTOM_WORDS = 1000;
const MAX_CUSTOM_WORD_LEN = 128;
const MAX_PROFILE_NAME_LEN = 60;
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
function normalizeDigits(text) {
    return String(text).replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (ch) => {
        const code = ch.charCodeAt(0);
        return String.fromCharCode(48 + (code >= 0x06F0 ? code - 0x06F0 : code - 0x0660));
    });
}
function parseCustomWords(rawText) {
    const lines = String(rawText ?? "").split(/\r\n|\r|\n/);
    const words = [];
    const seen = new Set();
    let droppedShort = 0;
    let droppedLong = 0;
    let droppedInvalid = 0;
    let droppedDupes = 0;
    let droppedCap = 0;
    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed)
            continue;
        if (trimmed.length > MAX_CUSTOM_WORD_LEN * 2) {
            droppedLong++;
            continue;
        }
        const cpLen = [...trimmed].length;
        if (cpLen < 2) {
            droppedShort++;
            continue;
        }
        if (cpLen > MAX_CUSTOM_WORD_LEN) {
            droppedLong++;
            continue;
        }
        if (!/[\p{L}\p{N}]/u.test(trimmed)) {
            droppedInvalid++;
            continue;
        }
        const key = normalizeDigits(trimmed).toLowerCase();
        if (seen.has(key)) {
            droppedDupes++;
            continue;
        }
        if (words.length >= MAX_CUSTOM_WORDS) {
            droppedCap++;
            continue;
        }
        seen.add(key);
        words.push(trimmed);
    }
    return { words, droppedShort, droppedLong, droppedInvalid, droppedDupes, droppedCap };
}
function normalizeClickblur(raw) {
    const out = Object.create(null);
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
        return out;
    for (const [originKey, list] of Object.entries(raw)) {
        if (typeof originKey !== "string" || !Array.isArray(list))
            continue;
        const trimmedOrigin = originKey.trim();
        if (!trimmedOrigin || FORBIDDEN_KEYS.has(trimmedOrigin) || trimmedOrigin.endsWith("/"))
            continue;
        let parsed;
        try {
            parsed = new URL(trimmedOrigin);
        }
        catch {
            continue;
        }
        if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
            !parsed.origin ||
            parsed.origin === "null" ||
            FORBIDDEN_KEYS.has(parsed.origin) ||
            parsed.username ||
            parsed.password ||
            parsed.pathname !== "/" ||
            parsed.search ||
            parsed.hash) {
            continue;
        }
        const canonicalOrigin = parsed.origin;
        const clean = hasOwn(out, canonicalOrigin) ? out[canonicalOrigin] : [];
        const seen = new Set(clean);
        for (const item of list) {
            if (clean.length >= MAX_SELECTORS_PER_ORIGIN)
                break;
            if (typeof item !== "string")
                continue;
            const trimmed = item.trim();
            if (!trimmed || trimmed.length > MAX_SELECTOR_LEN || seen.has(trimmed))
                continue;
            seen.add(trimmed);
            clean.push(trimmed);
        }
        if (clean.length)
            out[canonicalOrigin] = clean;
    }
    return out;
}
function clickblurToPlain(map) {
    const out = {};
    for (const [origin, list] of Object.entries(map || {})) {
        if (!FORBIDDEN_KEYS.has(origin) && Array.isArray(list) && list.length)
            out[origin] = [...list];
    }
    return out;
}
const $ = (id) => document.getElementById(id);
let savedSettings;
let settings;
let currentId;
let clickblurMap = Object.create(null);
let savedTimer = null;
let storageQueue = Promise.resolve();
let globalEditSeq = 0;
let activeProfileDirty = false;
let activeProfileEditSeq = 0;
let inFlightActiveSave = false;
let idFallbackSeq = 0;
const dirtyFields = new Map();
const rawCustomWordsDraft = new Map();
const inFlightSaveFields = new Map();
const confirmStates = new WeakMap();
function updateDirtyIndicator() {
    const el = $("dirtyNotice");
    if (!el)
        return;
    el.hidden = !hasUnsavedChanges();
}
function resetConfirmState(btn) {
    if (!btn)
        return;
    const st = confirmStates.get(btn);
    if (!st)
        return;
    clearTimeout(st.timer);
    btn.textContent = st.defaultText;
    if (st.defaultAriaLabel === null)
        btn.removeAttribute("aria-label");
    else
        btn.setAttribute("aria-label", st.defaultAriaLabel);
    confirmStates.delete(btn);
}
function armOrConfirm(btn, confirmLabel, confirmAriaLabel, onConfirm) {
    if (!btn || btn.disabled)
        return;
    if (confirmStates.has(btn)) {
        resetConfirmState(btn);
        void onConfirm();
        return;
    }
    const defaultText = btn.textContent;
    const defaultAriaLabel = btn.getAttribute("aria-label");
    btn.textContent = confirmLabel;
    if (confirmAriaLabel)
        btn.setAttribute("aria-label", confirmAriaLabel);
    const timer = setTimeout(() => resetConfirmState(btn), 4000);
    confirmStates.set(btn, { timer, defaultText, defaultAriaLabel });
    btn.addEventListener("blur", () => resetConfirmState(btn), { once: true });
}
function enqueueStorageOp(fn) {
    const run = storageQueue.then(fn);
    storageQueue = run.catch(() => { });
    return run;
}
function showSaved(msg = "Saved locally.") {
    const s = $("saved");
    if (!s)
        return;
    s.textContent = msg;
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => {
        s.textContent = "";
    }, 2000);
}
function showError(msg) {
    const el = $("statusError");
    if (!el)
        return;
    el.textContent = msg;
    el.hidden = !msg;
}
function clearError() {
    showError("");
}
function showProfileError(msg) {
    const el = $("profileError");
    if (!el)
        return;
    el.textContent = msg;
    el.hidden = !msg;
}
function clearProfileError() {
    showProfileError("");
}
function focusHeading(headingId) {
    const heading = $(headingId);
    if (!heading)
        return;
    if (!heading.hasAttribute("tabindex")) {
        heading.tabIndex = -1;
        heading.addEventListener("blur", () => heading.removeAttribute("tabindex"), { once: true });
    }
    heading.focus();
}
function truncateLabelText(text, maxLen = 80) {
    const chars = [...String(text)];
    return chars.length > maxLen ? `${chars.slice(0, maxLen).join("")}…` : chars.join("");
}
function isFieldDirty(pid, field) {
    return dirtyFields.get(pid)?.has(field) === true;
}
function isFieldInFlight(pid, field) {
    return inFlightSaveFields.get(pid)?.has(field) === true;
}
function hasAnyDirtyField(pid) {
    const m = dirtyFields.get(pid);
    return Boolean(m && m.size > 0);
}
function hasUnsavedChanges() {
    if (activeProfileDirty)
        return true;
    for (const m of dirtyFields.values()) {
        if (m.size > 0)
            return true;
    }
    return false;
}
function getFieldValue(prof, field) {
    if (!prof)
        return undefined;
    if (field === "enabled")
        return Boolean(prof.enabled);
    if (field === "mode")
        return prof.mode || DEFAULT_PROFILE.mode;
    if (field === "customWords")
        return Array.isArray(prof.customWords) ? [...prof.customWords] : [];
    if (field.startsWith("patterns.")) {
        const k = field.slice("patterns.".length);
        return Boolean(prof.patterns && hasOwn(prof.patterns, k) ? prof.patterns[k] : DEFAULT_PROFILE.patterns[k]);
    }
    return undefined;
}
function setFieldValue(prof, field, val) {
    if (!prof)
        return;
    if (field === "enabled") {
        prof.enabled = Boolean(val);
    }
    else if (field === "mode") {
        prof.mode = VALID_MODES.has(val) ? val : DEFAULT_PROFILE.mode;
    }
    else if (field === "customWords") {
        prof.customWords = Array.isArray(val) ? [...val] : [];
    }
    else if (field.startsWith("patterns.")) {
        const k = field.slice("patterns.".length);
        if (!prof.patterns || typeof prof.patterns !== "object" || Array.isArray(prof.patterns))
            prof.patterns = { ...DEFAULT_PROFILE.patterns };
        prof.patterns[k] = Boolean(val);
    }
}
function fieldValuesEqual(field, a, b) {
    if (field !== "customWords")
        return a === b;
    const arrA = Array.isArray(a) ? a : [];
    const arrB = Array.isArray(b) ? b : [];
    if (arrA.length !== arrB.length)
        return false;
    for (let i = 0; i < arrA.length; i++) {
        if (arrA[i] !== arrB[i])
            return false;
    }
    return true;
}
function markFieldDirty(pid, field) {
    let map = dirtyFields.get(pid);
    if (!map) {
        map = new Map();
        dirtyFields.set(pid, map);
    }
    const seq = ++globalEditSeq;
    map.set(field, seq);
    updateDirtyIndicator();
    return seq;
}
function clearFieldDirty(pid, field) {
    const map = dirtyFields.get(pid);
    if (map) {
        map.delete(field);
        if (map.size === 0)
            dirtyFields.delete(pid);
    }
    if (field === "customWords")
        rawCustomWordsDraft.delete(pid);
    updateDirtyIndicator();
}
function syncFieldDirty(pid, field, nextVal, { forceBump = false } = {}) {
    const prof = hasOwn(settings.profiles, pid) ? settings.profiles[pid] : null;
    if (!prof)
        return;
    setFieldValue(prof, field, nextVal);
    const savedProf = hasOwn(savedSettings.profiles, pid) ? savedSettings.profiles[pid] : null;
    const matchesSaved = savedProf ? fieldValuesEqual(field, getFieldValue(prof, field), getFieldValue(savedProf, field)) : false;
    if (matchesSaved && !isFieldInFlight(pid, field)) {
        clearFieldDirty(pid, field);
    }
    else if (!matchesSaved || isFieldDirty(pid, field) || forceBump) {
        markFieldDirty(pid, field);
    }
}
function reconcileSettingsWithSaved(nextSaved) {
    const nextWorking = structuredClone(nextSaved);
    for (const [pid, fieldMap] of dirtyFields.entries()) {
        if (!hasOwn(settings.profiles, pid))
            continue;
        if (!hasOwn(nextWorking.profiles, pid)) {
            dirtyFields.delete(pid);
            rawCustomWordsDraft.delete(pid);
            continue;
        }
        const workingProf = settings.profiles[pid];
        const targetProf = nextWorking.profiles[pid];
        for (const field of Array.from(fieldMap.keys())) {
            const workingVal = getFieldValue(workingProf, field);
            const savedVal = getFieldValue(targetProf, field);
            if (!isFieldInFlight(pid, field) && fieldValuesEqual(field, workingVal, savedVal) &&
                !(field === "customWords" && rawCustomWordsDraft.has(pid) &&
                    rawCustomWordsDraft.get(pid) !== (savedVal || []).join("\n"))) {
                fieldMap.delete(field);
                if (field === "customWords")
                    rawCustomWordsDraft.delete(pid);
            }
            else {
                setFieldValue(targetProf, field, workingVal);
            }
        }
        if (fieldMap.size === 0)
            dirtyFields.delete(pid);
    }
    if (activeProfileDirty && !inFlightActiveSave && currentId === nextSaved.activeProfileId) {
        activeProfileDirty = false;
    }
    if (activeProfileDirty && hasOwn(nextWorking.profiles, currentId)) {
        nextWorking.activeProfileId = currentId;
    }
    updateDirtyIndicator();
    return nextWorking;
}
function renderProfiles() {
    const sel = $("profileSelect");
    sel.textContent = "";
    const ids = Object.keys(settings.profiles);
    for (const [id, p] of Object.entries(settings.profiles)) {
        const o = document.createElement("option");
        o.value = id;
        o.textContent = p?.name || id;
        if (id === currentId)
            o.selected = true;
        sel.appendChild(o);
    }
    const delBtn = $("deleteProfile");
    if (delBtn) {
        delBtn.disabled = ids.length <= 1;
        if (delBtn.disabled)
            resetConfirmState(delBtn);
    }
}
function renderPausedHosts(focusHint = null) {
    const container = $("pausedHostsList");
    if (!container)
        return;
    const shouldRestoreFocus = Boolean(focusHint) &&
        (container.contains(document.activeElement) || !document.activeElement || document.activeElement === document.body);
    container.textContent = "";
    const hosts = normalizePausedHosts(settings?.pausedHosts);
    if (!hosts.length) {
        const empty = document.createElement("p");
        empty.className = "muted";
        empty.textContent = "No paused sites.";
        container.appendChild(empty);
        if (shouldRestoreFocus)
            focusHeading("pausedHostsHeading");
        return;
    }
    const header = document.createElement("div");
    header.className = "list-header";
    const summary = document.createElement("span");
    summary.className = "muted";
    summary.textContent = `${hosts.length} paused ${hosts.length === 1 ? "site" : "sites"}`;
    const clearBtn = document.createElement("button");
    clearBtn.id = "clearPausedHosts";
    clearBtn.type = "button";
    clearBtn.className = "danger btn-sm";
    clearBtn.textContent = "Clear all";
    clearBtn.setAttribute("aria-label", "Clear all paused sites");
    clearBtn.addEventListener("click", () => void clearAllPausedHosts());
    header.append(summary, clearBtn);
    container.appendChild(header);
    const list = document.createElement("ul");
    list.className = "list-items";
    const removeButtons = [];
    hosts.forEach((host, idx) => {
        const li = document.createElement("li");
        li.className = "list-item";
        const span = document.createElement("span");
        span.className = "item-text";
        span.textContent = host;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "danger btn-sm";
        btn.textContent = "Remove";
        btn.setAttribute("aria-label", `Remove paused site ${host}`);
        btn.addEventListener("click", () => void removePausedHost(host, idx));
        removeButtons.push(btn);
        li.append(span, btn);
        list.appendChild(li);
    });
    container.appendChild(list);
    if (shouldRestoreFocus) {
        if (focusHint.type === "remove" && removeButtons.length > 0) {
            removeButtons[Math.min(focusHint.index, removeButtons.length - 1)].focus();
        }
        else {
            focusHeading("pausedHostsHeading");
        }
    }
}
function renderClickblur(focusHint = null) {
    const container = $("clickblurList");
    if (!container)
        return;
    const shouldRestoreFocus = Boolean(focusHint) &&
        (container.contains(document.activeElement) || !document.activeElement || document.activeElement === document.body);
    resetConfirmState($("clearAllClickblur"));
    container.textContent = "";
    const origins = Object.keys(clickblurMap).sort();
    if (!origins.length) {
        const empty = document.createElement("p");
        empty.className = "muted";
        empty.textContent = "No saved click-to-blur elements.";
        container.appendChild(empty);
        if (shouldRestoreFocus)
            focusHeading("clickblurHeading");
        return;
    }
    const header = document.createElement("div");
    header.className = "list-header";
    const summary = document.createElement("span");
    summary.className = "muted";
    summary.textContent = `${origins.length} ${origins.length === 1 ? "site" : "sites"}`;
    const clearAllBtn = document.createElement("button");
    clearAllBtn.id = "clearAllClickblur";
    clearAllBtn.type = "button";
    clearAllBtn.className = "danger btn-sm";
    clearAllBtn.textContent = "Clear all";
    clearAllBtn.setAttribute("aria-label", "Clear all saved click-to-blur elements");
    clearAllBtn.addEventListener("click", () => armOrConfirm(clearAllBtn, "Confirm clear all?", "Confirm clear all? Clear all saved click-to-blur elements", clearAllClickblur));
    header.append(summary, clearAllBtn);
    container.appendChild(header);
    const clearSiteButtons = [];
    const removeButtonsByOrigin = new Map();
    const allRemoveButtons = [];
    for (const origin of origins) {
        const selectors = hasOwn(clickblurMap, origin) ? clickblurMap[origin] : [];
        if (!selectors.length)
            continue;
        const group = document.createElement("div");
        group.className = "site-group";
        const groupHeader = document.createElement("div");
        groupHeader.className = "site-group-header";
        const originEl = document.createElement("h3");
        originEl.className = "site-origin";
        originEl.textContent = origin;
        const siteIdx = clearSiteButtons.length;
        const clearSiteBtn = document.createElement("button");
        clearSiteBtn.type = "button";
        clearSiteBtn.className = "danger btn-sm";
        clearSiteBtn.textContent = "Clear site";
        clearSiteBtn.setAttribute("aria-label", `Clear site: all click-to-blur elements for ${origin}`);
        clearSiteBtn.addEventListener("click", () => void clearClickblurOrigin(origin, siteIdx));
        clearSiteButtons.push(clearSiteBtn);
        groupHeader.append(originEl, clearSiteBtn);
        group.appendChild(groupHeader);
        const ul = document.createElement("ul");
        ul.className = "list-items";
        const originButtons = [];
        selectors.forEach((selector, idx) => {
            const li = document.createElement("li");
            li.className = "list-item";
            const code = document.createElement("span");
            code.className = "item-text";
            code.textContent = selector;
            const globalIdx = allRemoveButtons.length;
            const rmBtn = document.createElement("button");
            rmBtn.type = "button";
            rmBtn.className = "danger btn-sm";
            rmBtn.textContent = "Remove";
            rmBtn.setAttribute("aria-label", `Remove selector ${truncateLabelText(selector)} on ${origin}`);
            rmBtn.addEventListener("click", () => void removeClickblurSelector(origin, selector, idx, globalIdx));
            originButtons.push(rmBtn);
            allRemoveButtons.push(rmBtn);
            li.append(code, rmBtn);
            ul.appendChild(li);
        });
        removeButtonsByOrigin.set(origin, originButtons);
        group.appendChild(ul);
        container.appendChild(group);
    }
    if (shouldRestoreFocus) {
        if (focusHint.type === "remove") {
            const sameOriginBtns = removeButtonsByOrigin.get(focusHint.origin);
            if (sameOriginBtns && sameOriginBtns.length > 0) {
                sameOriginBtns[Math.min(focusHint.index, sameOriginBtns.length - 1)].focus();
            }
            else if (allRemoveButtons.length > 0) {
                allRemoveButtons[Math.min(focusHint.globalIndex ?? 0, allRemoveButtons.length - 1)].focus();
            }
            else {
                focusHeading("clickblurHeading");
            }
        }
        else if (focusHint.type === "clearSite" && clearSiteButtons.length > 0) {
            clearSiteButtons[Math.min(focusHint.index, clearSiteButtons.length - 1)].focus();
        }
        else {
            focusHeading("clickblurHeading");
        }
    }
}
function updatePausedHosts(transform, focusHint = null) {
    return enqueueStorageOp(async () => {
        try {
            const res = await chrome.storage.local.get(SETTINGS_KEY);
            const raw = res && hasOwn(res, SETTINGS_KEY) ? res[SETTINGS_KEY] : undefined;
            const target = normalizeSettings(raw);
            target.pausedHosts = normalizePausedHosts(transform(target.pausedHosts));
            const baseRev = Math.max(safeRevision(savedSettings?.revision), safeRevision(target.revision));
            target.revision = baseRev + 1;
            await chrome.storage.local.set({ [SETTINGS_KEY]: target });
            savedSettings = structuredClone(target);
            settings = reconcileSettingsWithSaved(savedSettings);
            renderPausedHosts(focusHint);
            clearError();
            showSaved();
        }
        catch {
            showError("Could not update paused sites in local storage.");
        }
    });
}
async function removePausedHost(host, idx = 0) {
    const targetHost = normalizeHostname(host);
    await updatePausedHosts((list) => list.filter((h) => normalizeHostname(h) !== targetHost), { type: "remove", index: idx });
}
async function clearAllPausedHosts() {
    await updatePausedHosts(() => [], { type: "clearAll" });
}
function mutateClickblur(ipcMsg, fallbackTransform, focusHint = null) {
    return enqueueStorageOp(async () => {
        try {
            let ipcRes;
            if (typeof chrome.runtime?.sendMessage === "function") {
                try {
                    ipcRes = await chrome.runtime.sendMessage(ipcMsg);
                }
                catch {
                    ipcRes = undefined;
                }
            }
            if (ipcRes && ipcRes.ok === false)
                throw new Error("clickblur_ipc_rejected");
            if (ipcRes && ipcRes.ok === true) {
                const res = await chrome.storage.local.get(CLICKBLUR_KEY);
                const raw = res && hasOwn(res, CLICKBLUR_KEY) ? res[CLICKBLUR_KEY] : undefined;
                clickblurMap = normalizeClickblur(raw);
                renderClickblur(focusHint);
                clearError();
                showSaved();
                return;
            }
            const res = await chrome.storage.local.get(CLICKBLUR_KEY);
            const raw = res && hasOwn(res, CLICKBLUR_KEY) ? res[CLICKBLUR_KEY] : undefined;
            const next = normalizeClickblur(raw);
            fallbackTransform(next);
            const cleaned = normalizeClickblur(next);
            await chrome.storage.local.set({ [CLICKBLUR_KEY]: clickblurToPlain(cleaned) });
            clickblurMap = cleaned;
            renderClickblur(focusHint);
            clearError();
            showSaved();
        }
        catch {
            showError("Could not update saved click-to-blur elements.");
        }
    });
}
async function removeClickblurSelector(origin, selector, idx = 0, globalIdx = 0) {
    await mutateClickblur({ type: "leakveil:removeClickblurSelector", origin, selector }, (map) => {
        if (!hasOwn(map, origin) || !Array.isArray(map[origin]))
            return;
        const filtered = map[origin].filter((s) => s !== selector);
        if (filtered.length)
            map[origin] = filtered;
        else
            delete map[origin];
    }, { type: "remove", origin, index: idx, globalIndex: globalIdx });
}
async function clearClickblurOrigin(origin, siteIdx = 0) {
    await mutateClickblur({ type: "leakveil:clearClickblurOrigin", origin }, (map) => {
        if (hasOwn(map, origin))
            delete map[origin];
    }, { type: "clearSite", index: siteIdx });
}
async function clearAllClickblur() {
    await mutateClickblur({ type: "leakveil:clearAllClickblur" }, (map) => {
        for (const k of Object.keys(map))
            delete map[k];
    }, { type: "clearAll" });
}
function renderProfile({ preserveDirty = false } = {}) {
    const p = hasOwn(settings.profiles, currentId) ? settings.profiles[currentId] : DEFAULT_PROFILE;
    const pats = p.patterns && typeof p.patterns === "object" ? p.patterns : DEFAULT_PROFILE.patterns;
    const words = Array.isArray(p.customWords) ? p.customWords : [];
    if (!preserveDirty || !isFieldDirty(currentId, "enabled"))
        $("profileEnabled").checked = typeof p.enabled === "boolean" ? p.enabled : DEFAULT_PROFILE.enabled;
    if (!preserveDirty || !isFieldDirty(currentId, "mode"))
        $("profileMode").value = p.mode || DEFAULT_PROFILE.mode;
    document
        .querySelectorAll("#patternChecks input[data-kind]")
        .forEach((cb) => {
        const kind = cb.dataset.kind;
        if (!preserveDirty || !isFieldDirty(currentId, `patterns.${kind}`))
            cb.checked = !!pats[kind];
    });
    if (!preserveDirty || !isFieldDirty(currentId, "customWords")) {
        $("customWords").value = rawCustomWordsDraft.has(currentId)
            ? rawCustomWordsDraft.get(currentId)
            : words.join("\n");
    }
}
function collect() {
    if (!hasOwn(settings.profiles, currentId))
        return null;
    syncFieldDirty(currentId, "enabled", $("profileEnabled").checked);
    syncFieldDirty(currentId, "mode", $("profileMode").value);
    document
        .querySelectorAll("#patternChecks input[data-kind]")
        .forEach((cb) => {
        syncFieldDirty(currentId, `patterns.${cb.dataset.kind}`, cb.checked);
    });
    const rawText = $("customWords").value;
    const parsed = parseCustomWords(rawText);
    const savedProf = hasOwn(savedSettings.profiles, currentId) ? savedSettings.profiles[currentId] : null;
    const savedWords = savedProf ? getFieldValue(savedProf, "customWords") : [];
    if (!isFieldInFlight(currentId, "customWords") && fieldValuesEqual("customWords", parsed.words, savedWords)) {
        setFieldValue(settings.profiles[currentId], "customWords", parsed.words);
        clearFieldDirty(currentId, "customWords");
    }
    else {
        const prevWords = getFieldValue(settings.profiles[currentId], "customWords");
        const wordsChanged = !fieldValuesEqual("customWords", parsed.words, prevWords);
        setFieldValue(settings.profiles[currentId], "customWords", parsed.words);
        rawCustomWordsDraft.set(currentId, rawText);
        if (wordsChanged || !isFieldDirty(currentId, "customWords"))
            markFieldDirty(currentId, "customWords");
    }
    return parsed;
}
function save() {
    return enqueueStorageOp(async () => {
        const trimInfo = collect();
        const snapshot = [];
        for (const [pid, fieldMap] of dirtyFields.entries()) {
            if (!hasOwn(settings.profiles, pid))
                continue;
            const prof = settings.profiles[pid];
            const fields = [];
            for (const [field, seq] of fieldMap.entries()) {
                fields.push({ field, seq, value: getFieldValue(prof, field) });
                let flight = inFlightSaveFields.get(pid);
                if (!flight) {
                    flight = new Set();
                    inFlightSaveFields.set(pid, flight);
                }
                flight.add(field);
            }
            if (fields.length)
                snapshot.push({ pid, fields });
        }
        const snapActiveDirty = activeProfileDirty;
        const snapActiveSeq = activeProfileEditSeq;
        const snapActiveId = currentId;
        if (snapActiveDirty)
            inFlightActiveSave = true;
        try {
            const res = await chrome.storage.local.get(SETTINGS_KEY);
            const rawLatest = res && hasOwn(res, SETTINGS_KEY) ? res[SETTINGS_KEY] : undefined;
            const base = normalizeSettings(rawLatest);
            const nextToSave = structuredClone(base);
            for (const item of snapshot) {
                if (!hasOwn(nextToSave.profiles, item.pid))
                    continue;
                for (const f of item.fields)
                    setFieldValue(nextToSave.profiles[item.pid], f.field, f.value);
            }
            if (snapActiveDirty && hasOwn(nextToSave.profiles, snapActiveId)) {
                nextToSave.activeProfileId = snapActiveId;
            }
            const baseRev = Math.max(safeRevision(savedSettings?.revision), safeRevision(base.revision));
            nextToSave.revision = baseRev + 1;
            await chrome.storage.local.set({ [SETTINGS_KEY]: nextToSave });
            savedSettings = structuredClone(nextToSave);
            for (const item of snapshot) {
                const fMap = dirtyFields.get(item.pid);
                const flight = inFlightSaveFields.get(item.pid);
                const savedProf = hasOwn(savedSettings.profiles, item.pid) ? savedSettings.profiles[item.pid] : null;
                for (const f of item.fields) {
                    flight?.delete(f.field);
                    if (!fMap)
                        continue;
                    if (fMap.get(f.field) === f.seq) {
                        fMap.delete(f.field);
                        if (f.field === "customWords")
                            rawCustomWordsDraft.delete(item.pid);
                    }
                    else if (savedProf && hasOwn(settings.profiles, item.pid)) {
                        const workingVal = getFieldValue(settings.profiles[item.pid], f.field);
                        const savedVal = getFieldValue(savedProf, f.field);
                        if (fieldValuesEqual(f.field, workingVal, savedVal) &&
                            !(f.field === "customWords" && rawCustomWordsDraft.has(item.pid))) {
                            fMap.delete(f.field);
                        }
                    }
                }
                if (flight && flight.size === 0)
                    inFlightSaveFields.delete(item.pid);
                if (fMap && fMap.size === 0)
                    dirtyFields.delete(item.pid);
            }
            if (snapActiveDirty) {
                inFlightActiveSave = false;
                if (activeProfileEditSeq === snapActiveSeq || currentId === savedSettings.activeProfileId)
                    activeProfileDirty = false;
            }
            settings = reconcileSettingsWithSaved(savedSettings);
            if (!hasOwn(settings.profiles, currentId))
                currentId = settings.activeProfileId;
            renderProfiles();
            renderProfile({ preserveDirty: true });
            renderPausedHosts();
            updateDirtyIndicator();
            clearError();
            clearProfileError();
            const notes = [];
            if (trimInfo?.droppedShort)
                notes.push(`${trimInfo.droppedShort} short`);
            if (trimInfo?.droppedLong)
                notes.push(`${trimInfo.droppedLong} too long (max ${MAX_CUSTOM_WORD_LEN} chars)`);
            if (trimInfo?.droppedInvalid)
                notes.push(`${trimInfo.droppedInvalid} invalid (need letter or number)`);
            if (trimInfo?.droppedDupes)
                notes.push(`${trimInfo.droppedDupes} duplicate`);
            if (trimInfo?.droppedCap)
                notes.push(`${trimInfo.droppedCap} over limit`);
            showSaved(notes.length ? `Saved locally (removed ${notes.join(", ")}).` : "Saved locally.");
        }
        catch {
            showError("Could not save profile settings. Your unsaved edits remain on screen.");
        }
        finally {
            for (const item of snapshot) {
                const flight = inFlightSaveFields.get(item.pid);
                if (flight) {
                    for (const f of item.fields)
                        flight.delete(f.field);
                    if (flight.size === 0)
                        inFlightSaveFields.delete(item.pid);
                }
            }
            if (snapActiveDirty)
                inFlightActiveSave = false;
        }
    });
}
function generateProfileId(mapA, mapB) {
    let candidate = "";
    let attempts = 0;
    do {
        const uuid = typeof crypto?.randomUUID === "function"
            ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
            : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
        const suffix = attempts > 0 ? `_${(++idFallbackSeq).toString(36)}` : "";
        candidate = `p_${uuid}${suffix}`;
        attempts++;
    } while (!candidate ||
        FORBIDDEN_KEYS.has(candidate) ||
        (mapA && hasOwn(mapA, candidate)) ||
        (mapB && hasOwn(mapB, candidate)));
    return candidate;
}
function hasDuplicateProfileName(profiles, trimmedLower, excludeId = null) {
    for (const [id, prof] of Object.entries(profiles)) {
        if (id === excludeId)
            continue;
        if (typeof prof?.name === "string" && prof.name.trim().toLowerCase() === trimmedLower)
            return true;
    }
    return false;
}
function addProfile() {
    clearProfileError();
    const rawName = $("newProfileName").value;
    const name = rawName.trim().slice(0, MAX_PROFILE_NAME_LEN).trim();
    if (!name) {
        showProfileError("Enter a profile name.");
        return Promise.resolve();
    }
    if (hasDuplicateProfileName(settings.profiles, name.toLowerCase())) {
        showProfileError("A profile with that name already exists.");
        return Promise.resolve();
    }
    return enqueueStorageOp(async () => {
        try {
            const res = await chrome.storage.local.get(SETTINGS_KEY);
            const rawLatest = res && hasOwn(res, SETTINGS_KEY) ? res[SETTINGS_KEY] : undefined;
            const base = normalizeSettings(rawLatest);
            if (hasDuplicateProfileName(base.profiles, name.toLowerCase())) {
                showProfileError("A profile with that name already exists.");
                return;
            }
            const id = generateProfileId(base.profiles, settings.profiles);
            const nextToSave = structuredClone(base);
            nextToSave.profiles[id] = {
                ...structuredClone(DEFAULT_PROFILE),
                name,
            };
            nextToSave.activeProfileId = id;
            nextToSave.revision = Math.max(safeRevision(savedSettings?.revision), safeRevision(base.revision)) + 1;
            await chrome.storage.local.set({ [SETTINGS_KEY]: nextToSave });
            savedSettings = structuredClone(nextToSave);
            currentId = id;
            activeProfileDirty = false;
            activeProfileEditSeq++;
            settings = reconcileSettingsWithSaved(savedSettings);
            $("newProfileName").value = "";
            clearProfileError();
            clearError();
            renderProfiles();
            renderProfile();
            renderPausedHosts();
            updateDirtyIndicator();
            showSaved();
        }
        catch {
            showError("Could not add profile in local storage.");
        }
    });
}
function deleteProfile() {
    clearProfileError();
    const ids = Object.keys(settings.profiles);
    if (ids.length <= 1)
        return Promise.resolve();
    const targetId = currentId;
    return enqueueStorageOp(async () => {
        try {
            const res = await chrome.storage.local.get(SETTINGS_KEY);
            const rawLatest = res && hasOwn(res, SETTINGS_KEY) ? res[SETTINGS_KEY] : undefined;
            const base = normalizeSettings(rawLatest);
            const baseIds = Object.keys(base.profiles);
            if (baseIds.length <= 1 || !hasOwn(base.profiles, targetId)) {
                savedSettings = structuredClone(base);
                settings = reconcileSettingsWithSaved(savedSettings);
                if (!hasOwn(settings.profiles, currentId))
                    currentId = settings.activeProfileId;
                renderProfiles();
                renderProfile({ preserveDirty: true });
                return;
            }
            const nextToSave = structuredClone(base);
            delete nextToSave.profiles[targetId];
            const remainingIds = Object.keys(nextToSave.profiles);
            if (nextToSave.activeProfileId === targetId || !hasOwn(nextToSave.profiles, nextToSave.activeProfileId)) {
                nextToSave.activeProfileId = remainingIds[0];
            }
            nextToSave.revision = Math.max(safeRevision(savedSettings?.revision), safeRevision(base.revision)) + 1;
            await chrome.storage.local.set({ [SETTINGS_KEY]: nextToSave });
            dirtyFields.delete(targetId);
            rawCustomWordsDraft.delete(targetId);
            savedSettings = structuredClone(nextToSave);
            if (currentId === targetId) {
                currentId = savedSettings.activeProfileId;
                activeProfileDirty = false;
                activeProfileEditSeq++;
            }
            settings = reconcileSettingsWithSaved(savedSettings);
            clearError();
            renderProfiles();
            renderProfile({ preserveDirty: true });
            renderPausedHosts();
            updateDirtyIndicator();
            showSaved();
        }
        catch {
            showError("Could not delete profile from local storage.");
        }
    });
}
function switchActiveProfile(nextId) {
    const seq = ++activeProfileEditSeq;
    inFlightActiveSave = true;
    return enqueueStorageOp(async () => {
        try {
            const res = await chrome.storage.local.get(SETTINGS_KEY);
            const rawLatest = res && hasOwn(res, SETTINGS_KEY) ? res[SETTINGS_KEY] : undefined;
            const base = normalizeSettings(rawLatest);
            if (!hasOwn(base.profiles, nextId)) {
                savedSettings = structuredClone(base);
                settings = reconcileSettingsWithSaved(savedSettings);
                if (!hasOwn(settings.profiles, currentId))
                    currentId = settings.activeProfileId;
                inFlightActiveSave = false;
                renderProfiles();
                renderProfile({ preserveDirty: true });
                updateDirtyIndicator();
                return;
            }
            const nextToSave = structuredClone(base);
            nextToSave.activeProfileId = nextId;
            nextToSave.revision = Math.max(safeRevision(savedSettings?.revision), safeRevision(base.revision)) + 1;
            await chrome.storage.local.set({ [SETTINGS_KEY]: nextToSave });
            savedSettings = structuredClone(nextToSave);
            inFlightActiveSave = false;
            if (activeProfileEditSeq === seq || currentId === savedSettings.activeProfileId) {
                activeProfileDirty = false;
            }
            settings = reconcileSettingsWithSaved(savedSettings);
            if (!hasOwn(settings.profiles, currentId))
                currentId = settings.activeProfileId;
            renderProfiles();
            renderProfile({ preserveDirty: true });
            renderPausedHosts();
            updateDirtyIndicator();
            clearError();
            clearProfileError();
            showSaved("Active profile switched locally.");
        }
        catch {
            inFlightActiveSave = false;
            if (currentId !== savedSettings?.activeProfileId) {
                activeProfileDirty = true;
            }
            updateDirtyIndicator();
            showError("Could not switch active profile in local storage.");
        }
    });
}
function setProfileControlsDisabled(disabled) {
    for (const id of ["profileSelect", "newProfileName", "addProfile", "deleteProfile", "profileEnabled", "profileMode", "customWords", "save"]) {
        const el = $(id);
        if (el)
            el.disabled = disabled;
    }
    document.querySelectorAll("#patternChecks input[data-kind]").forEach((cb) => {
        cb.disabled = disabled;
    });
}
async function main() {
    let raw;
    let settingsLoadFailed = false;
    try {
        const result = await chrome.storage.local.get(SETTINGS_KEY);
        raw = result && hasOwn(result, SETTINGS_KEY) ? result[SETTINGS_KEY] : undefined;
    }
    catch {
        settingsLoadFailed = true;
        raw = undefined;
    }
    let rawClickblur;
    let clickblurLoadFailed = false;
    try {
        const cbResult = await chrome.storage.local.get(CLICKBLUR_KEY);
        rawClickblur = cbResult && hasOwn(cbResult, CLICKBLUR_KEY) ? cbResult[CLICKBLUR_KEY] : undefined;
    }
    catch {
        clickblurLoadFailed = true;
        rawClickblur = undefined;
    }
    savedSettings = normalizeSettings(raw);
    settings = structuredClone(savedSettings);
    clickblurMap = normalizeClickblur(rawClickblur);
    currentId = hasOwn(settings.profiles, settings.activeProfileId)
        ? settings.activeProfileId
        : Object.keys(settings.profiles)[0];
    renderProfiles();
    renderProfile();
    renderPausedHosts();
    renderClickblur();
    updateDirtyIndicator();
    if (settingsLoadFailed) {
        setProfileControlsDisabled(true);
        showError("Could not load settings from local storage. Reload this page before making changes.");
    }
    else if (clickblurLoadFailed) {
        showError("Could not load saved click-to-blur elements from local storage.");
    }
    chrome.storage?.onChanged?.addListener?.((changes, area) => {
        if (area !== "local" || !changes)
            return;
        if (hasOwn(changes, SETTINGS_KEY)) {
            const nextSaved = normalizeSettings(changes[SETTINGS_KEY].newValue);
            savedSettings = structuredClone(nextSaved);
            settings = reconcileSettingsWithSaved(savedSettings);
            if (!hasOwn(settings.profiles, currentId)) {
                currentId = settings.activeProfileId;
                activeProfileDirty = false;
                activeProfileEditSeq++;
                renderProfiles();
                renderProfile();
            }
            else {
                renderProfiles();
                renderProfile({ preserveDirty: true });
            }
            renderPausedHosts();
            updateDirtyIndicator();
        }
        if (hasOwn(changes, CLICKBLUR_KEY)) {
            clickblurMap = normalizeClickblur(changes[CLICKBLUR_KEY].newValue);
            renderClickblur();
        }
    });
    $("profileEnabled").addEventListener("change", () => {
        syncFieldDirty(currentId, "enabled", $("profileEnabled").checked);
    });
    $("profileMode").addEventListener("change", () => {
        syncFieldDirty(currentId, "mode", $("profileMode").value);
    });
    document.querySelectorAll("#patternChecks input[data-kind]").forEach((cb) => {
        cb.addEventListener("change", () => {
            syncFieldDirty(currentId, `patterns.${cb.dataset.kind}`, cb.checked);
        });
    });
    $("customWords").addEventListener("input", () => {
        if (!hasOwn(settings.profiles, currentId))
            return;
        const val = $("customWords").value;
        const savedProf = hasOwn(savedSettings.profiles, currentId) ? savedSettings.profiles[currentId] : null;
        const savedText = savedProf && Array.isArray(savedProf.customWords) ? savedProf.customWords.join("\n") : "";
        if (!isFieldInFlight(currentId, "customWords") && val === savedText) {
            setFieldValue(settings.profiles[currentId], "customWords", savedProf ? [...savedProf.customWords] : []);
            clearFieldDirty(currentId, "customWords");
        }
        else {
            rawCustomWordsDraft.set(currentId, val);
            markFieldDirty(currentId, "customWords");
        }
    });
    $("customWords").addEventListener("change", () => {
        if (!hasOwn(settings.profiles, currentId))
            return;
        const rawText = $("customWords").value;
        const parsed = parseCustomWords(rawText);
        const savedProf = hasOwn(savedSettings.profiles, currentId) ? savedSettings.profiles[currentId] : null;
        const savedWords = savedProf ? getFieldValue(savedProf, "customWords") : [];
        if (!isFieldInFlight(currentId, "customWords") && fieldValuesEqual("customWords", parsed.words, savedWords)) {
            setFieldValue(settings.profiles[currentId], "customWords", parsed.words);
            clearFieldDirty(currentId, "customWords");
        }
        else {
            setFieldValue(settings.profiles[currentId], "customWords", parsed.words);
            rawCustomWordsDraft.set(currentId, rawText);
            markFieldDirty(currentId, "customWords");
        }
    });
    $("profileSelect").addEventListener("change", () => {
        const prevId = currentId;
        collect();
        const prevDirty = hasAnyDirtyField(prevId);
        const nextId = $("profileSelect").value;
        if (!hasOwn(settings.profiles, nextId))
            return;
        resetConfirmState($("deleteProfile"));
        currentId = nextId;
        settings.activeProfileId = currentId;
        clearProfileError();
        renderProfile();
        if (!prevDirty && !hasUnsavedChanges() && currentId !== savedSettings.activeProfileId) {
            activeProfileDirty = false;
            updateDirtyIndicator();
            void switchActiveProfile(currentId);
            return;
        }
        activeProfileEditSeq++;
        if (currentId === savedSettings.activeProfileId && !inFlightActiveSave) {
            activeProfileDirty = false;
        }
        else {
            activeProfileDirty = true;
        }
        updateDirtyIndicator();
    });
    $("newProfileName").addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            void addProfile();
        }
    });
    $("newProfileName").addEventListener("input", () => clearProfileError());
    $("addProfile").addEventListener("click", () => void addProfile());
    $("deleteProfile").addEventListener("click", () => armOrConfirm($("deleteProfile"), "Confirm delete?", null, deleteProfile));
    $("save").addEventListener("click", () => void save());
    window.addEventListener("beforeunload", (e) => {
        if (hasUnsavedChanges()) {
            e.preventDefault();
            e.returnValue = "";
        }
    });
}
void main();

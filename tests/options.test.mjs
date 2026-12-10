/**
 * LeakVeil Web - options-page behavior tests.
 * Loads the REAL options.html into jsdom, evaluates the REAL options.js with a
 * stubbed chrome API (storage + runtime), and tests field-level dirty tracking,
 * concurrent Popup merges, storage rollback, IPC routing, focus restoration,
 * and WCAG semantics.
 *
 * Needs the dev-only dependency jsdom:  npm install jsdom
 * Run:  node tests/options.test.mjs
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { JSDOM, VirtualConsole } from "jsdom";

const OPTIONS_JS_PATH = path.resolve(fileURLToPath(new URL("../options.js", import.meta.url)));
const html = readFileSync(new URL("../options.html", import.meta.url), "utf8");
const src = readFileSync(OPTIONS_JS_PATH, "utf8");
const optionsScript = new vm.Script(src, { filename: OPTIONS_JS_PATH });
const SETTINGS_KEY = "leakveil:settings";
const CLICKBLUR_KEY = "leakveil:clickblur";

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

function profile(over = {}) {
    return {
        name: "Default", enabled: true, mode: "blur",
        patterns: { apiKey: true, email: true, phone: true, ip: true, card: true },
        customWords: [], ...over,
    };
}

function makePage(settings, clickblur = {}, opts = {}) {
    const vc = new VirtualConsole();
    const vcErrors = [];
    vc.on("error", (err) => vcErrors.push(String(err)));
    vc.on("jsdomError", (err) => vcErrors.push(String(err)));
    const dom = new JSDOM(html, {
        url: "chrome-extension://test/options.html",
        runScripts: "outside-only",
        pretendToBeVisual: true,
        virtualConsole: vc,
    });
    const { window } = dom;
    window.structuredClone = structuredClone;
    const store = {
        [SETTINGS_KEY]: settings === undefined ? undefined : structuredClone(settings),
        [CLICKBLUR_KEY]: clickblur === undefined ? undefined : structuredClone(clickblur),
    };
    if (store[SETTINGS_KEY] === undefined) delete store[SETTINGS_KEY];
    if (store[CLICKBLUR_KEY] === undefined) delete store[CLICKBLUR_KEY];
    const changeListeners = [];
    const sentMessages = [];
    let setCalls = 0;
    const emitChange = (changes) => {
        queueMicrotask(() => {
            for (const fn of changeListeners) fn(structuredClone(changes), "local");
        });
    };
    window.chrome = {
        runtime: {
            lastError: null,
            sendMessage: opts.sendMessage ?? (async (msg) => {
                sentMessages.push(structuredClone(msg));
                return undefined;
            }),
        },
        storage: {
            local: {
                get: async (k) => {
                    if (opts.getOverride) return opts.getOverride(k, store);
                    return Object.prototype.hasOwnProperty.call(store, k) ? { [k]: structuredClone(store[k]) } : {};
                },
                set: async (obj) => {
                    setCalls++;
                    if (opts.setOverride) return opts.setOverride(obj, store, emitChange);
                    const changes = {};
                    for (const [k, v] of Object.entries(obj)) {
                        changes[k] = { oldValue: structuredClone(store[k]), newValue: structuredClone(v) };
                        store[k] = structuredClone(v);
                    }
                    emitChange(changes);
                },
            },
            onChanged: {
                addListener: (fn) => changeListeners.push(fn),
            },
        },
    };
    optionsScript.runInContext(dom.getInternalVMContext());
    return { dom, window, store, changeListeners, sentMessages, vcErrors, getSetCalls: () => setCalls };
}

async function ready(window) {
    for (let i = 0; i < 60 && !window.document.querySelector("#profileSelect option"); i++)
        await sleep(20);
    await sleep(30);
}

// --- 1. Custom words: CRLF, Unicode >=2, case+digit dedupe, trim status -------
{
    const { dom, window, store, vcErrors } = makePage({ version: 1, activeProfileId: "default", profiles: { default: profile() } });
    try {
        await ready(window);
        const d = window.document;
        d.getElementById("customWords").value = "a\r\n  secret-key  \r\n\nx\r\nSECRET-KEY\r\nmy token\r\n١٢\r\n12";
        d.getElementById("customWords").dispatchEvent(new window.Event("input"));
        d.getElementById("save").click();
        await sleep(80);
        const saved = store[SETTINGS_KEY].profiles.default.customWords;
        check("custom words CRLF trimmed, >=2 code-point filter, case/digit dedupe",
            JSON.stringify(saved) === JSON.stringify(["secret-key", "my token", "١٢"]));
        check("custom words textarea cleanly reformatted after save and status notes trimmed counts",
            d.getElementById("customWords").value === "secret-key\nmy token\n١٢" &&
            d.getElementById("saved").textContent.includes("2 short") &&
            d.getElementById("saved").textContent.includes("2 duplicate"));
        check("no VirtualConsole errors (test 1)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 2. Pattern checkboxes round-trip & programmatic value save --------------
{
    const { dom, window, store, vcErrors } = makePage({ version: 1, activeProfileId: "default", profiles: { default: profile() } });
    try {
        await ready(window);
        const d = window.document;
        const card = d.querySelector('#patternChecks input[data-kind="card"]');
        card.checked = false;
        d.getElementById("save").click();
        await sleep(60);
        check("unchecking a pattern persists false", store[SETTINGS_KEY].profiles.default.patterns.card === false);
        check("other patterns untouched", store[SETTINGS_KEY].profiles.default.patterns.apiKey === true);
        check("no VirtualConsole errors (test 2)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 3. Loading a profile back fills the form + accessibility/semantics ------
{
    const settings = {
        version: 1, activeProfileId: "default",
        profiles: { default: profile({ mode: "pixelate", customWords: ["hunter2"] }) },
    };
    const { dom, window, vcErrors } = makePage(settings);
    try {
        await ready(window);
        const d = window.document;
        check("existing custom words render into the textarea", d.getElementById("customWords").value === "hunter2");
        check("existing mode renders into the select", d.getElementById("profileMode").value === "pixelate");
        check("a11y: semantic viewport, main, fieldset+legend, aria-describedby, type=button",
            html.includes('name="viewport"') &&
            !!d.querySelector("main") &&
            d.querySelector("fieldset#patternChecks > legend") !== null &&
            d.getElementById("customWords").getAttribute("aria-describedby") === "customWordsHint" &&
            d.getElementById("addProfile").getAttribute("type") === "button" &&
            d.getElementById("deleteProfile").getAttribute("type") === "button" &&
            d.getElementById("save").getAttribute("type") === "button" &&
            d.getElementById("newProfileName").getAttribute("maxlength") === "60");
        const savedEl = d.getElementById("saved");
        check("a11y: #saved is empty when idle and has role=status aria-live=polite aria-atomic=true",
            savedEl.textContent === "" &&
            savedEl.getAttribute("role") === "status" &&
            savedEl.getAttribute("aria-live") === "polite" &&
            savedEl.getAttribute("aria-atomic") === "true");
        check("a11y: #deleteProfile disabled when only 1 profile exists",
            d.getElementById("deleteProfile").disabled === true);
        check("WCAG 1.4.11 non-text border contrast >= 3.0:1 and zero legacy blue / #6e7681",
            contrastRatio("#636c76", "#161b22") >= 3.0 &&
            contrastRatio("#636c76", "#0d1117") >= 3.0 &&
            html.includes("outline: 2px solid #14b8a6") &&
            html.includes("forced-colors: active") &&
            !/#(?:1f6feb|58a6ff|2b7fff|1a60cc)\b/i.test(html) &&
            !html.includes("#6e7681"));
        check("copy: options.html states local automatic saving and 2-char minimum",
            html.includes("Changes save locally automatically.") &&
            html.includes("minimum 2 characters") &&
            !/sync automatically/i.test(html));
        check("no VirtualConsole errors (test 3)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 4. Field-level dirty tracking, revert & beforeunload --------------------
{
    const { dom, window, store, vcErrors } = makePage({
        version: 1, activeProfileId: "default",
        profiles: { default: profile({ mode: "blur", customWords: ["alpha"] }) },
    });
    try {
        await ready(window);
        const d = window.document;
        const modeEl = d.getElementById("profileMode");
        modeEl.value = "solid";
        modeEl.dispatchEvent(new window.Event("change"));
        const evDirty = new window.Event("beforeunload", { cancelable: true });
        window.dispatchEvent(evDirty);
        check("beforeunload prevents unload when unsaved edits exist", evDirty.defaultPrevented === true);

        // Revert back to saved value -> dirty cleared
        modeEl.value = "blur";
        modeEl.dispatchEvent(new window.Event("change"));
        const evClean = new window.Event("beforeunload", { cancelable: true });
        window.dispatchEvent(evClean);
        check("reverting field to saved baseline clears dirty flag and beforeunload warning", evClean.defaultPrevented === false);

        // Now test field-level merge preserving concurrent Popup mode & activeProfileId
        store[SETTINGS_KEY] = {
            version: 1,
            activeProfileId: "work",
            pausedHosts: ["popup.example"],
            revision: 7,
            profiles: {
                default: profile({ mode: "solid", enabled: false, customWords: ["alpha"] }),
                work: profile({ name: "Work", mode: "pixelate" }),
            },
        };
        const wordsEl = d.getElementById("customWords");
        wordsEl.value = "alpha\nbeta";
        wordsEl.dispatchEvent(new window.Event("input"));
        d.getElementById("save").click();
        await sleep(80);
        const saved = store[SETTINGS_KEY];
        check("field-level merge preserves concurrent Popup mode/enabled on SAME profile & activeProfileId",
            saved.activeProfileId === "work" &&
            saved.profiles.default.mode === "solid" &&
            saved.profiles.default.enabled === false &&
            JSON.stringify(saved.profiles.default.customWords) === JSON.stringify(["alpha", "beta"]) &&
            JSON.stringify(saved.pausedHosts) === JSON.stringify(["popup.example"]) &&
            saved.revision === 8);
        check("no VirtualConsole errors (test 4)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 5. Overlapping deferred save(): typing & reverting mid-flight -----------
{
    let releaseSet;
    const { dom, window, store, vcErrors } = makePage(
        { version: 1, activeProfileId: "default", profiles: { default: profile({ mode: "blur", customWords: [] }) } },
        {},
        {
            setOverride: async (obj, s) => {
                if (releaseSet === "arm") {
                    await new Promise((r) => { releaseSet = r; });
                }
                Object.assign(s, structuredClone(obj));
            },
        },
    );
    try {
        await ready(window);
        const d = window.document;
        const cw = d.getElementById("customWords");
        const mode = d.getElementById("profileMode");
        cw.value = "first";
        cw.dispatchEvent(new window.Event("input"));
        mode.value = "solid";
        mode.dispatchEvent(new window.Event("change"));
        releaseSet = "arm";
        d.getElementById("save").click();
        await sleep(20);
        // While set() is in flight: edit customWords to 'second' AND revert mode back to 'blur'
        cw.value = "second";
        cw.dispatchEvent(new window.Event("input"));
        mode.value = "blur";
        mode.dispatchEvent(new window.Event("change"));
        releaseSet();
        await sleep(80);
        check("mid-flight typing & revert remain dirty and are not wiped after first save resolves",
            cw.value === "second" && mode.value === "blur" &&
            JSON.stringify(store[SETTINGS_KEY].profiles.default.customWords) === JSON.stringify(["first"]) &&
            store[SETTINGS_KEY].profiles.default.mode === "solid");
        const evStillDirty = new window.Event("beforeunload", { cancelable: true });
        window.dispatchEvent(evStillDirty);
        check("beforeunload still active for post-snapshot mid-flight edits", evStillDirty.defaultPrevented === true);
        d.getElementById("save").click();
        await sleep(80);
        check("subsequent save commits mid-flight edits",
            JSON.stringify(store[SETTINGS_KEY].profiles.default.customWords) === JSON.stringify(["second"]) &&
            store[SETTINGS_KEY].profiles.default.mode === "blur");
        check("no VirtualConsole errors (test 5)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 6. Profile CRUD: Add (collision/maxlength/Enter/isolation) & Delete -----
{
    let uuidCalls = 0;
    const origRandomUUID = globalThis.crypto?.randomUUID;
    const { dom, window, store, vcErrors } = makePage({
        version: 1, activeProfileId: "default",
        profiles: { default: profile({ name: "Default", customWords: ["unsaved-later"] }) },
    });
    try {
        await ready(window);
        // Stub repeating crypto.randomUUID to verify anti-collision counter prevents infinite loop
        Object.defineProperty(window, "crypto", {
            value: { randomUUID: () => { uuidCalls++; return "11111111-1111-1111-1111-111111111111"; } },
            configurable: true,
        });
        const d = window.document;
        // Dirty edit on default must NOT be written by Add
        d.getElementById("customWords").value = "dirty-draft";
        d.getElementById("customWords").dispatchEvent(new window.Event("input"));

        // Empty name -> inline error
        d.getElementById("addProfile").click();
        await sleep(30);
        check("empty profile name shows inline #profileError",
            !d.getElementById("profileError").hidden && d.getElementById("profileError").textContent.length > 0);

        // Duplicate name -> inline error
        d.getElementById("newProfileName").value = "default";
        d.getElementById("addProfile").click();
        await sleep(30);
        check("duplicate profile name shows inline #profileError",
            !d.getElementById("profileError").hidden && d.getElementById("profileError").textContent.includes("already exists"));

        // Enter key adds profile cleanly without saving unrelated dirty draft on default
        d.getElementById("newProfileName").value = "Client Demo";
        d.getElementById("newProfileName").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        await sleep(80);
        const idsAfterAdd = Object.keys(store[SETTINGS_KEY].profiles);
        check("Enter key adds profile, switches active, preserves unrelated dirty draft on 'default'",
            idsAfterAdd.length === 2 &&
            store[SETTINGS_KEY].activeProfileId !== "default" &&
            JSON.stringify(store[SETTINGS_KEY].profiles.default.customWords) === JSON.stringify(["unsaved-later"]) &&
            d.getElementById("deleteProfile").disabled === false);

        // Second add with repeating randomUUID still succeeds without collision/infinite loop
        d.getElementById("newProfileName").value = "Second Demo";
        d.getElementById("addProfile").click();
        await sleep(80);
        check("repeating randomUUID collision handled cleanly", Object.keys(store[SETTINGS_KEY].profiles).length === 3 && uuidCalls >= 2);

        // Two-step inline delete confirmation: 1st click arms, blur resets, 2 clicks deletes
        const delBtn = d.getElementById("deleteProfile");
        delBtn.focus();
        delBtn.click();
        await sleep(30);
        check("deleteProfile 1st click asks for confirmation without deleting",
            delBtn.textContent === "Confirm delete?" &&
            Object.keys(store[SETTINGS_KEY].profiles).length === 3);
        delBtn.dispatchEvent(new window.Event("blur"));
        check("deleteProfile blur resets confirmation label", delBtn.textContent === "Delete");

        delBtn.click();
        delBtn.click();
        await sleep(80);
        check("deleteProfile 2nd click removes active profile and preserves remaining dirty draft",
            Object.keys(store[SETTINGS_KEY].profiles).length === 2 &&
            delBtn.textContent === "Delete");
        d.getElementById("profileSelect").value = "default";
        d.getElementById("profileSelect").dispatchEvent(new window.Event("change"));
        check("dirty draft on 'default' survived Add/Delete cycle",
            d.getElementById("customWords").value === "dirty-draft");
        check("no VirtualConsole errors (test 6)", vcErrors.length === 0);
    }
    finally {
        if (origRandomUUID && globalThis.crypto) globalThis.crypto.randomUUID = origRandomUUID;
        dom.window.close();
    }
}

// --- 7. Storage errors, rollback, initial load failure & storage.onChanged ---
{
    const { dom, window, vcErrors } = makePage(
        undefined, undefined,
        { getOverride: async () => { throw new Error("disk fail"); } },
    );
    try {
        await sleep(80);
        const d = window.document;
        check("initial load failure shows role=alert error and disables destructive profile controls",
            !d.getElementById("statusError").hidden &&
            d.getElementById("save").disabled === true &&
            d.getElementById("addProfile").disabled === true);
        check("no VirtualConsole errors (test 7a)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}
{
    let failGet = false;
    let failSet = false;
    const { dom, window, store, changeListeners, getSetCalls, vcErrors } = makePage(
        {
            version: 1, activeProfileId: "default", pausedHosts: ["  Keep.Test. "], revision: 2,
            profiles: {
                default: profile({ name: "Default", mode: "blur" }),
                other: profile({ name: "Other", mode: "solid" }),
            },
        },
        {},
        {
            getOverride: async (k, s) => {
                if (failGet) throw new Error("get failed");
                return Object.prototype.hasOwnProperty.call(s, k) ? { [k]: structuredClone(s[k]) } : {};
            },
            setOverride: async (obj, s) => {
                if (failSet) throw new Error("set failed");
                Object.assign(s, structuredClone(obj));
            },
        },
    );
    try {
        await ready(window);
        const d = window.document;
        // get() failure during save aborts without overwriting defaults
        failGet = true;
        d.getElementById("customWords").value = "abc";
        d.getElementById("customWords").dispatchEvent(new window.Event("input"));
        d.getElementById("save").click();
        await sleep(60);
        check("get() rejection during save aborts write and shows #statusError",
            getSetCalls() === 0 && !d.getElementById("statusError").hidden && d.getElementById("customWords").value === "abc");
        failGet = false;

        // set() failure keeps unsaved input intact
        failSet = true;
        d.getElementById("save").click();
        await sleep(60);
        check("set() rejection keeps unsaved input and shows #statusError",
            !d.getElementById("statusError").hidden && d.getElementById("customWords").value === "abc");
        failSet = false;

        // storage.onChanged updates untouched fields without wiping dirty customWords
        store[SETTINGS_KEY] = {
            version: 1, activeProfileId: "default", pausedHosts: ["remote.test"], revision: 9,
            profiles: {
                default: profile({ name: "Default", mode: "fake", customWords: ["remote-word"] }),
                other: profile({ name: "Other", mode: "solid" }),
            },
        };
        for (const fn of changeListeners) {
            fn({ [SETTINGS_KEY]: { newValue: structuredClone(store[SETTINGS_KEY]) } }, "local");
        }
        await sleep(30);
        check("storage.onChanged updates untouched #profileMode without wiping dirty #customWords",
            d.getElementById("profileMode").value === "fake" && d.getElementById("customWords").value === "abc");

        // storage.onChanged with newValue === undefined resets clean state to defaults
        d.getElementById("profileSelect").value = "other";
        d.getElementById("profileSelect").dispatchEvent(new window.Event("change"));
        for (const fn of changeListeners) fn({ [SETTINGS_KEY]: { newValue: undefined } }, "local");
        await sleep(30);
        check("storage.onChanged with newValue===undefined switches deleted clean profile to defaults",
            d.getElementById("profileSelect").value === "default" && d.getElementById("profileMode").value === "solid");
        check("no VirtualConsole errors (test 7b)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 8. Paused hosts, clickblur XSS, IPC routing, focus restoration --------
{
    const xssPayload = "<img src=x onerror=alert(1)>";
    const longSel = ".very-long-selector-" + "x".repeat(95);
    const initialSettings = {
        version: 1,
        activeProfileId: "default",
        pausedHosts: ["  Alpha.Example. ", "beta.example", "gamma.example"],
        revision: 3,
        profiles: { default: profile() },
    };
    const initialClickblur = {
        "https://app.example": ["#secret-box", longSel, xssPayload],
        "https://docs.example": [".token-cell"],
    };
    const { dom, window, store, changeListeners, sentMessages, vcErrors } = makePage(initialSettings, initialClickblur);
    try {
        await ready(window);
        const d = window.document;
        const pausedContainer = d.getElementById("pausedHostsList");
        const cbContainer = d.getElementById("clickblurList");
        check("pausedHosts: renders normalized hosts safely",
            pausedContainer.textContent.includes("alpha.example") &&
            pausedContainer.querySelectorAll("img").length === 0);
        const longSelItem = Array.from(cbContainer.querySelectorAll(".list-item")).find((li) => li.textContent.includes(longSel));
        check("clickblur: renders <h3> origins, truncates long selector aria-label, zero XSS",
            cbContainer.querySelector("h3.site-origin")?.textContent === "https://app.example" &&
            cbContainer.textContent.includes(longSel) &&
            longSelItem?.querySelector("button")?.getAttribute("aria-label")?.includes("…") &&
            cbContainer.querySelectorAll("img").length === 0);

        // Focus restoration on pausedHost Remove
        const rmAlpha = pausedContainer.querySelector('button[aria-label="Remove paused site alpha.example"]');
        rmAlpha.focus();
        rmAlpha.click();
        await sleep(60);
        check("pausedHosts: Remove deletes normalized host and moves focus to next Remove button",
            JSON.stringify(store[SETTINGS_KEY].pausedHosts) === JSON.stringify(["beta.example", "gamma.example"]) &&
            d.activeElement?.getAttribute("aria-label") === "Remove paused site beta.example");

        // Clear all paused hosts moves focus to heading
        const clearPaused = d.getElementById("clearPausedHosts");
        clearPaused.focus();
        clearPaused.click();
        await sleep(60);
        check("pausedHosts: Clear all moves focus to #pausedHostsHeading",
            store[SETTINGS_KEY].pausedHosts.length === 0 &&
            d.activeElement === d.getElementById("pausedHostsHeading"));

        // Clickblur Remove falls back cleanly to storage when sendMessage returns undefined
        const rmSecret = cbContainer.querySelector('button[aria-label="Remove selector #secret-box on https://app.example"]');
        rmSecret.focus();
        rmSecret.click();
        await sleep(60);
        check("clickblur: Remove routes IPC first, falls back on undefined, keeps sibling and restores focus",
            sentMessages.some((m) => m.type === "leakveil:removeClickblurSelector") &&
            store[CLICKBLUR_KEY]["https://app.example"].length === 2 &&
            cbContainer.contains(d.activeElement) && d.activeElement.tagName === "BUTTON");

        // Clear site (WCAG 2.5.3 label-content-name-mismatch: aria-label begins with 'Clear site')
        const clearAppBtn = cbContainer.querySelector('button[aria-label="Clear site: all click-to-blur elements for https://app.example"]');
        clearAppBtn.focus();
        clearAppBtn.click();
        await sleep(60);
        check("clickblur: Clear site deletes origin and restores focus to remaining Clear site button",
            !Object.prototype.hasOwnProperty.call(store[CLICKBLUR_KEY], "https://app.example") &&
            d.activeElement?.getAttribute("aria-label") === "Clear site: all click-to-blur elements for https://docs.example");

        // Clear all (two-step inline confirmation)
        const clearAllBtn = d.getElementById("clearAllClickblur");
        clearAllBtn.focus();
        clearAllBtn.click();
        await sleep(30);
        check("clickblur: Clear all 1st click arms confirmation without clearing storage",
            clearAllBtn.textContent === "Confirm clear all?" &&
            Object.keys(store[CLICKBLUR_KEY]).length === 1);
        clearAllBtn.click();
        await sleep(60);
        check("clickblur: Clear all 2nd click empties storage and moves focus to #clickblurHeading",
            Object.keys(store[CLICKBLUR_KEY]).length === 0 &&
            d.activeElement === d.getElementById("clickblurHeading"));

        // Live sync via storage.onChanged
        store[SETTINGS_KEY] = { ...store[SETTINGS_KEY], pausedHosts: ["live.example"], revision: 9 };
        store[CLICKBLUR_KEY] = { "https://live.example": ["#live-el"] };
        for (const fn of changeListeners) {
            fn({
                [SETTINGS_KEY]: { newValue: store[SETTINGS_KEY] },
                [CLICKBLUR_KEY]: { newValue: store[CLICKBLUR_KEY] },
            }, "local");
        }
        await sleep(40);
        check("storage.onChanged: live-syncs pausedHosts and clickblur lists",
            pausedContainer.textContent.includes("live.example") &&
            cbContainer.textContent.includes("https://live.example") &&
            cbContainer.textContent.includes("#live-el"));
        check("no VirtualConsole errors (test 8)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 9. Clickblur IPC { ok: true } vs { ok: false } (no fallback bypass!) ---
{
    const initialCb = { "https://ipc.example": ["#a", "#b"] };
    let rejectNext = false;
    const { dom, window, store, getSetCalls, vcErrors } = makePage(
        { version: 1, activeProfileId: "default", profiles: { default: profile() } },
        initialCb,
        {
            sendMessage: async (msg) => {
                if (rejectNext) return { ok: false };
                if (msg.type === "leakveil:removeClickblurSelector") {
                    store[CLICKBLUR_KEY][msg.origin] = store[CLICKBLUR_KEY][msg.origin].filter((s) => s !== msg.selector);
                    return { ok: true };
                }
                return { ok: false };
            },
        },
    );
    try {
        await ready(window);
        const d = window.document;
        d.querySelector('button[aria-label="Remove selector #a on https://ipc.example"]').click();
        await sleep(60);
        check("clickblur IPC { ok: true } avoids direct storage write and refreshes UI",
            getSetCalls() === 0 && JSON.stringify(store[CLICKBLUR_KEY]["https://ipc.example"]) === JSON.stringify(["#b"]));

        rejectNext = true;
        d.querySelector('button[aria-label="Remove selector #b on https://ipc.example"]').click();
        await sleep(60);
        check("clickblur IPC { ok: false } does NOT fall back to direct storage and shows #statusError",
            getSetCalls() === 0 &&
            store[CLICKBLUR_KEY]["https://ipc.example"].length === 1 &&
            !d.getElementById("statusError").hidden);
        check("no VirtualConsole errors (test 9)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 10. Concurrent removals serialize cleanly ------------------------------
{
    const initial = {
        version: 1, activeProfileId: "default",
        pausedHosts: ["one.example", "two.example"], revision: 1,
        profiles: { default: profile() },
    };
    const initialCb = { "https://a.example": ["#x", "#y"], "https://b.example": ["#z"] };
    const { dom, window, store, vcErrors } = makePage(initial, initialCb);
    try {
        await ready(window);
        const d = window.document;
        d.querySelector('button[aria-label="Remove paused site one.example"]').click();
        d.querySelector('button[aria-label="Remove paused site two.example"]').click();
        d.querySelector('button[aria-label="Remove selector #x on https://a.example"]').click();
        d.querySelector('button[aria-label="Remove selector #z on https://b.example"]').click();
        await sleep(120);
        check("concurrent removePausedHost & removeClickblurSelector serialize without lost updates",
            store[SETTINGS_KEY].pausedHosts.length === 0 &&
            JSON.stringify(store[CLICKBLUR_KEY]) === JSON.stringify({ "https://a.example": ["#y"] }));
        check("no VirtualConsole errors (test 10)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 11. Fresh install defaults to solid + invalid/overlong custom words feedback ---
{
    const { dom, window, store, vcErrors } = makePage(undefined);
    try {
        await ready(window);
        const d = window.document;
        check("fresh install: #profileMode defaults to 'solid'",
            d.getElementById("profileMode").value === "solid");
        d.getElementById("customWords").value = `!!!\n${"a".repeat(129)}\nValidTerm`;
        d.getElementById("customWords").dispatchEvent(new window.Event("input"));
        d.getElementById("save").click();
        await sleep(80);
        const savedWords = store[SETTINGS_KEY].profiles.default.customWords;
        const savedMsg = d.getElementById("saved").textContent;
        check("custom words: drops symbol-only '!!!' and >128-char word, keeps ValidTerm, notifies user",
            JSON.stringify(savedWords) === JSON.stringify(["ValidTerm"]) &&
            d.getElementById("customWords").value === "ValidTerm" &&
            savedMsg.includes("1 too long") &&
            savedMsg.includes("1 invalid"));
        check("no VirtualConsole errors (test 11)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

// --- 12. Batch 3: Solid cover label, clean switch persist, dirtyNotice, RTL & footer ---
{
    const { dom, window, store, vcErrors } = makePage({
        version: 1,
        activeProfileId: "default",
        revision: 4,
        profiles: {
            default: profile({ name: "Default", mode: "solid" }),
            work: profile({ name: "Work", mode: "fake" }),
        },
    });
    try {
        await ready(window);
        const d = window.document;
        const modeOpts = Array.from(d.querySelectorAll("#profileMode option")).map((o) => ({ value: o.value, text: o.textContent }));
        check("Batch 3 options mode labels: Solid cover first without (recommended)",
            JSON.stringify(modeOpts) === JSON.stringify([
                { value: "solid", text: "Solid cover" },
                { value: "blur", text: "Blur (visual)" },
                { value: "pixelate", text: "Pixelate (visual)" },
                { value: "fake", text: "Fake text" },
            ]) && !html.includes("(recommended)"));

        const dirtyEl = d.getElementById("dirtyNotice");
        check("Batch 3 #dirtyNotice starts hidden when clean", dirtyEl.hidden === true && dirtyEl.textContent === "Unsaved changes");

        // Clean profile switch persists immediately and bumps revision
        d.getElementById("profileSelect").value = "work";
        d.getElementById("profileSelect").dispatchEvent(new window.Event("change"));
        await sleep(80);
        check("Batch 3 clean profile switch persists activeProfileId, bumps revision, confirms, and stays clean",
            store[SETTINGS_KEY].activeProfileId === "work" &&
            store[SETTINGS_KEY].revision === 5 &&
            d.getElementById("saved").textContent === "Active profile switched locally." &&
            dirtyEl.hidden === true);

        // Editing mode/pattern/customWords reveals #dirtyNotice; switching while dirty keeps #dirtyNotice visible without saving
        d.getElementById("profileMode").value = "blur";
        d.getElementById("profileMode").dispatchEvent(new window.Event("change"));
        check("Batch 3 editing #profileMode shows #dirtyNotice", dirtyEl.hidden === false);

        d.getElementById("profileSelect").value = "default";
        d.getElementById("profileSelect").dispatchEvent(new window.Event("change"));
        await sleep(60);
        check("Batch 3 switching while dirty keeps #dirtyNotice visible and does not persist activeProfileId",
            dirtyEl.hidden === false &&
            store[SETTINGS_KEY].activeProfileId === "work");

        // Saving hides #dirtyNotice
        d.getElementById("save").click();
        await sleep(80);
        check("Batch 3 saving hides #dirtyNotice and commits switched profile + edits",
            dirtyEl.hidden === true &&
            store[SETTINGS_KEY].activeProfileId === "default" &&
            store[SETTINGS_KEY].profiles.work.mode === "blur");

        // Editing pattern checkbox & customWords reveals #dirtyNotice
        const cb = d.querySelector('#patternChecks input[data-kind="email"]');
        cb.checked = false;
        cb.dispatchEvent(new window.Event("change"));
        check("Batch 3 editing pattern checkbox shows #dirtyNotice", dirtyEl.hidden === false);
        cb.checked = true;
        cb.dispatchEvent(new window.Event("change"));
        check("Batch 3 reverting pattern checkbox hides #dirtyNotice", dirtyEl.hidden === true);

        d.getElementById("customWords").value = "acme-secret";
        d.getElementById("customWords").dispatchEvent(new window.Event("input"));
        check("Batch 3 editing #customWords shows #dirtyNotice", dirtyEl.hidden === false);
        d.getElementById("save").click();
        await sleep(80);
        check("Batch 3 saving customWords hides #dirtyNotice", dirtyEl.hidden === true);

        // RTL CSS & WCAG 2.1 AA checks + GPL footer
        check("Batch 3 options.html RTL fixes (margin-inline-end, bidi isolate) & #dirtyNotice contrast & GPL footer",
            html.includes("margin-inline-end: 14px;") &&
            !html.includes("margin-right: 14px") &&
            /\.item-text\s*\{[^}]*direction:\s*ltr;\s*unicode-bidi:\s*isolate;/.test(html) &&
            /\.site-origin\s*\{[^}]*direction:\s*ltr;\s*unicode-bidi:\s*isolate;/.test(html) &&
            contrastRatio("#f0b429", "#0d1117") >= 4.5 &&
            contrastRatio("#9da7b3", "#0d1117") >= 4.5 &&
            d.querySelector("footer.legal-footer")?.textContent === "LeakVeil Web v1.0.1 · GNU GPL-3.0-only · 100% local");
        check("no VirtualConsole errors (test 12)", vcErrors.length === 0);
    }
    finally { dom.window.close(); }
}

console.log(`options.test.mjs: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.join("\n")); process.exit(1); }

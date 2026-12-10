/**
 * LeakVeil Web - settings integrity tests (no dependencies).
 * Slices the real normalizeSettings / loadSettings / normalizeClickblur
 * helpers and DEFAULT constants out of the shipped sources to verify strict
 * normalization, non-mutation, prototype-pollution immunity, and cross-file parity.
 *
 * Run: node tests/settings.test.mjs
 */
import { readFileSync } from "node:fs";

const popupSrc = readFileSync(new URL("../popup.js", import.meta.url), "utf8");
const optionsSrc = readFileSync(new URL("../options.js", import.meta.url), "utf8");
const contentSrc = readFileSync(new URL("../content.js", import.meta.url), "utf8");
const bgSrc = readFileSync(new URL("../background.js", import.meta.url), "utf8");

function extractFn(src, name) {
    const start = src.indexOf(`function ${name}(`);
    if (start < 0) throw new Error(`${name} not found - layout changed?`);
    const asyncPad = src.lastIndexOf("async", start) === start - 6 ? start - 6 : start;
    const braceStart = src.indexOf("{", start);
    if (braceStart < 0) throw new Error(`${name} opening brace not found`);
    let depth = 0, i = braceStart;
    for (; i < src.length; i++) {
        if (src[i] === "{") depth++;
        else if (src[i] === "}") { depth--; if (depth === 0) break; }
    }
    if (depth !== 0) throw new Error(`${name} unbalanced braces (depth=${depth})`);
    return src.slice(asyncPad, i + 1);
}
function extractConst(src, name) {
    const start = src.indexOf(`const ${name} =`);
    if (start < 0) throw new Error(`${name} not found`);
    const end = src.indexOf("};", start);
    if (end < 0) throw new Error(`${name} terminating }; not found`);
    return src.slice(start, end + 2);
}
function extractStmt(src, name) {
    const start = src.indexOf(`const ${name} =`);
    if (start < 0) throw new Error(`${name} not found`);
    const end = src.indexOf(";", start);
    if (end < 0) throw new Error(`${name} terminating ; not found`);
    return src.slice(start, end + 1);
}

function buildSettingsModule(src, extra = "") {
    return new Function(`
${extractConst(src, "DEFAULT_PROFILE")}
${extractConst(src, "DEFAULT_SETTINGS")}
${extractStmt(src, "FORBIDDEN_KEYS")}
${extractStmt(src, "VALID_MODES")}
${extractStmt(src, "PATTERN_KEYS")}
${extractStmt(src, "MAX_CUSTOM_WORDS")}
${extractStmt(src, "MAX_CUSTOM_WORD_LEN")}
${extractFn(src, "hasOwn")}
${extractFn(src, "safeRevision")}
${extractFn(src, "normalizeHostname")}
${extractFn(src, "normalizePausedHosts")}
${extractFn(src, "normalizeSettings")}
${extra}
return { DEFAULT_PROFILE, DEFAULT_SETTINGS, MAX_CUSTOM_WORDS, MAX_CUSTOM_WORD_LEN, normalizeSettings${extra ? ", extra" : ""} };
`)();
}

const popupMod = buildSettingsModule(
    popupSrc,
    `const SETTINGS_KEY = "leakveil:settings";
${extractFn(popupSrc, "readStoredSettingsStrict")}
${extractFn(popupSrc, "loadSettings")}
const extra = { loadSettings, readStoredSettingsStrict };`,
);
const optionsMod = buildSettingsModule(
    optionsSrc,
    `${extractStmt(optionsSrc, "MAX_SELECTOR_LEN")}
${extractStmt(optionsSrc, "MAX_SELECTORS_PER_ORIGIN")}
${extractFn(optionsSrc, "normalizeClickblur")}
const extra = { normalizeClickblur, MAX_SELECTOR_LEN, MAX_SELECTORS_PER_ORIGIN };`,
);
const contentMod = buildSettingsModule(contentSrc);

const bgMod = new Function(`
${extractStmt(bgSrc, "SETTINGS_KEY")}
${extractStmt(bgSrc, "CLICKBLUR_KEY")}
${extractStmt(bgSrc, "MAX_SELECTOR_LEN")}
${extractStmt(bgSrc, "MAX_SELECTORS_PER_ORIGIN")}
${extractStmt(bgSrc, "MAX_CUSTOM_WORD_LEN")}
function extractSeedDefaults() {
    const idx = ${JSON.stringify(bgSrc)}.indexOf("const defaults = {");
    const end = ${JSON.stringify(bgSrc)}.indexOf("};", idx);
    return new Function(${JSON.stringify(bgSrc)}.slice(idx, end + 2) + " return defaults;")();
}
return { SETTINGS_KEY, CLICKBLUR_KEY, MAX_SELECTOR_LEN, MAX_SELECTORS_PER_ORIGIN, MAX_CUSTOM_WORD_LEN, defaults: extractSeedDefaults() };
`)();

let passed = 0, failed = 0;
const failures = [];
const check = (name, cond) => { if (cond) passed++; else { failed++; failures.push(name); console.error(`FAIL: ${name}`); } };

function withChrome(storageImpl) {
    globalThis.chrome = { storage: { local: storageImpl } };
}

function deepFreeze(obj) {
    if (!obj || typeof obj !== "object") return obj;
    Object.freeze(obj);
    for (const v of Object.values(obj)) deepFreeze(v);
    return obj;
}

// --- Cross-file schema parity -------------------------------------------------
check("schema parity: DEFAULT_PROFILE identical across popup, options, content",
    JSON.stringify(popupMod.DEFAULT_PROFILE) === JSON.stringify(optionsMod.DEFAULT_PROFILE) &&
    JSON.stringify(optionsMod.DEFAULT_PROFILE) === JSON.stringify(contentMod.DEFAULT_PROFILE));
check("schema parity: DEFAULT_SETTINGS core fields identical across popup, options, content, background",
    popupMod.DEFAULT_SETTINGS.version === 1 &&
    optionsMod.DEFAULT_SETTINGS.version === 1 &&
    contentMod.DEFAULT_SETTINGS.version === 1 &&
    bgMod.defaults.version === 1 &&
    popupMod.DEFAULT_SETTINGS.activeProfileId === "default" &&
    optionsMod.DEFAULT_SETTINGS.activeProfileId === "default" &&
    contentMod.DEFAULT_SETTINGS.activeProfileId === "default" &&
    bgMod.defaults.activeProfileId === "default" &&
    JSON.stringify(popupMod.DEFAULT_SETTINGS.profiles) === JSON.stringify(bgMod.defaults.profiles) &&
    JSON.stringify(optionsMod.DEFAULT_SETTINGS.profiles) === JSON.stringify(bgMod.defaults.profiles) &&
    JSON.stringify(contentMod.DEFAULT_SETTINGS.profiles) === JSON.stringify(bgMod.defaults.profiles));
check("schema parity: selector and custom word limits match across files",
    optionsMod.extra.MAX_SELECTOR_LEN === bgMod.MAX_SELECTOR_LEN &&
    optionsMod.extra.MAX_SELECTORS_PER_ORIGIN === bgMod.MAX_SELECTORS_PER_ORIGIN &&
    popupMod.MAX_CUSTOM_WORD_LEN === 128 &&
    optionsMod.MAX_CUSTOM_WORD_LEN === 128 &&
    contentMod.MAX_CUSTOM_WORD_LEN === 128 &&
    bgMod.MAX_CUSTOM_WORD_LEN === 128);

// --- popup.loadSettings / readStoredSettingsStrict ---------------------------
withChrome({ get: async () => ({ "leakveil:settings": { version: 1, activeProfileId: "x", profiles: { x: { name: "X" } } } }) });
let s = await popupMod.extra.loadSettings();
check("popup: valid stored settings normalized", s.activeProfileId === "x" && s.revision === 0);

withChrome({ get: async () => ({}) });
s = await popupMod.extra.loadSettings();
check("popup: empty storage -> defaults", s.activeProfileId === "default" && !!s.profiles.default);

withChrome({ get: async () => ({ "leakveil:settings": "garbage" }) });
s = await popupMod.extra.loadSettings();
check("popup: non-object stored value -> defaults", s.activeProfileId === "default");

withChrome({ get: async () => ({ "leakveil:settings": { version: 1, activeProfileId: "x", profiles: {} } }) });
s = await popupMod.extra.loadSettings();
check("popup: empty profiles map -> defaults", s.activeProfileId === "default");

withChrome({ get: async () => { throw new Error("storage gone"); } });
s = await popupMod.extra.loadSettings();
check("popup: loadSettings swallows storage failure -> defaults", s.activeProfileId === "default");

let strictRejected = false;
try { await popupMod.extra.readStoredSettingsStrict(); } catch { strictRejected = true; }
check("popup: readStoredSettingsStrict propagates storage rejection", strictRejected);

withChrome({ get: async () => ({}) });
const a = await popupMod.extra.loadSettings();
a.profiles.default.name = "MUTATED";
a.profiles.default.patterns.card = false;
const b = await popupMod.extra.loadSettings();
check("popup: defaults are a deep clone (mutation cannot poison future loads)",
    b.profiles.default.name === "Default" && b.profiles.default.patterns.card === true);

withChrome({ get: async () => ({ "leakveil:settings": { version: 1, activeProfileId: "x", profiles: { x: { name: "X" } } } }) });
const partialPopup = await popupMod.extra.loadSettings();
check("popup: partial profile normalized with patterns/customWords/mode/enabled",
    partialPopup.profiles.x.enabled === true &&
    partialPopup.profiles.x.mode === "solid" &&
    partialPopup.profiles.x.patterns?.apiKey === true &&
    Array.isArray(partialPopup.profiles.x.customWords));

// --- Strict normalizeSettings across popup, options, and content -------------
const weirdInput = deepFreeze(JSON.parse(`{
  "version": 99,
  "revision": -5,
  "activeProfileId": "toString",
  "pausedHosts": ["  Example.TEST. ", "", 42, "example.test", "Sub.Test..."],
  "profiles": {
    "__proto__": { "name": "Evil" },
    "constructor": { "name": "Evil2" },
    "prototype": { "name": "Evil3" },
    "clean": {
      "name": "  Clean Profile  ",
      "enabled": "yes",
      "mode": "bogus",
      "patterns": { "apiKey": false, "email": "false", "phone": 1, "ip": null, "card": false, "extra": true },
      "customWords": ["  alpha  ", "", 123, "  "]
    }
  }
}`));

for (const [label, mod] of [["popup", popupMod], ["options", optionsMod], ["content", contentMod]]) {
    const res = mod.normalizeSettings(weirdInput);
    check(`${label}: rejects __proto__/constructor/prototype profile keys`,
        !Object.prototype.hasOwnProperty.call(res.profiles, "__proto__") &&
        !Object.prototype.hasOwnProperty.call(res.profiles, "constructor") &&
        !Object.prototype.hasOwnProperty.call(res.profiles, "prototype") &&
        ({}).polluted === undefined);
    check(`${label}: activeProfileId 'toString' replaced with valid own profile id`,
        res.activeProfileId === "clean");
    check(`${label}: trims profile name and customWords`,
        res.profiles.clean.name === "Clean Profile" &&
        JSON.stringify(res.profiles.clean.customWords) === JSON.stringify(["alpha"]));
    check(`${label}: strictly coerces 5 known boolean patterns and drops unknown keys`,
        res.profiles.clean.patterns.apiKey === false &&
        res.profiles.clean.patterns.email === true &&
        res.profiles.clean.patterns.phone === true &&
        res.profiles.clean.patterns.ip === true &&
        res.profiles.clean.patterns.card === false &&
        !Object.prototype.hasOwnProperty.call(res.profiles.clean.patterns, "extra"));
    check(`${label}: non-boolean enabled and bogus mode fall back safely`,
        res.profiles.clean.enabled === true && res.profiles.clean.mode === "solid");
    const existingBlur = mod.normalizeSettings({ version: 1, activeProfileId: "default", profiles: { default: { name: "Default", mode: "blur" } } });
    check(`${label}: preserves existing saved mode='blur'`, existingBlur.profiles.default.mode === "blur");
    const filteredWords = mod.normalizeSettings({
        version: 1, activeProfileId: "default",
        profiles: { default: { customWords: ["x", "!!!", "a".repeat(129), "ValidWord"] } },
    });
    check(`${label}: drops 1-char, symbol-only, and >128-char custom words`,
        JSON.stringify(filteredWords.profiles.default.customWords) === JSON.stringify(["ValidWord"]));
    check(`${label}: pausedHosts trimmed, lowercased, trailing dots stripped, deduplicated`,
        JSON.stringify(res.pausedHosts) === JSON.stringify(["example.test", "sub.test"]));
    check(`${label}: negative/NaN/Infinity/float revision clamped or reset`,
        res.revision === 0 &&
        mod.normalizeSettings({ ...weirdInput, revision: NaN }).revision === 0 &&
        mod.normalizeSettings({ ...weirdInput, revision: Infinity }).revision === 0 &&
        mod.normalizeSettings({ ...weirdInput, revision: 3.9 }).revision === 3);
    check(`${label}: array profiles or top-level array -> defaults`,
        mod.normalizeSettings([]).activeProfileId === "default" &&
        mod.normalizeSettings({ profiles: [] }).activeProfileId === "default" &&
        mod.normalizeSettings(null).activeProfileId === "default");
}

// Parity: exact identical output across all 3 normalizers
const pOut = JSON.stringify(popupMod.normalizeSettings(weirdInput));
const oOut = JSON.stringify(optionsMod.normalizeSettings(weirdInput));
const cOut = JSON.stringify(contentMod.normalizeSettings(weirdInput));
check("cross-file parity: popup, options, content produce identical normalizeSettings output",
    pOut === oOut && oOut === cOut);

// --- options.normalizeClickblur ----------------------------------------------
{
    const rawCb = JSON.parse(`{
      "__proto__": ["#x"],
      "constructor": ["#y"],
      "javascript:alert(1)": ["#z"],
      "https://user:pass@bad.example": ["#u"],
      "https://path.example/sub": ["#p"],
      "https://trailing.example/": ["#t"],
      "https://App.Example:443": ["  #one ", "#one", "", "${"a".repeat(513)}", "#two"],
      "https://cap.example": ${JSON.stringify(Array.from({ length: 210 }, (_, i) => `.sel-${i}`))}
    }`);
    const cb = optionsMod.extra.normalizeClickblur(rawCb);
    check("normalizeClickblur: returns null-prototype object", Object.getPrototypeOf(cb) === null);
    check("normalizeClickblur: drops forbidden, non-http(s), auth, path, and trailing-slash origins",
        !Object.prototype.hasOwnProperty.call(cb, "__proto__") &&
        !Object.prototype.hasOwnProperty.call(cb, "constructor") &&
        !cb["javascript:alert(1)"] &&
        !cb["https://user:pass@bad.example"] &&
        !cb["https://path.example/sub"] &&
        !cb["https://trailing.example/"]);
    check("normalizeClickblur: canonicalizes origin, trims, dedupes, and drops >512-char selectors",
        JSON.stringify(cb["https://app.example"]) === JSON.stringify(["#one", "#two"]));
    check("normalizeClickblur: caps selectors per origin at 200",
        cb["https://cap.example"]?.length === 200);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) { console.error("Failures:", failures.join(" | ")); process.exit(1); }

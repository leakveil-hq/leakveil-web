/**
 * LeakVeil Web - content script
 * Local-only DOM masking: scans text nodes for sensitive patterns and masks
 * them in place (blur / pixelate / solid / fake text). No network, no eval.
 */
const BOOT_VEIL_TIMEOUT_MS = 250;
const BOOT_VEIL_MAX_TIMEOUT_MS = 600;
let bootVeilLifted = false;
let bootVeilApplied = false;
let bootVeilPrevOpacity = "";
let bootVeilPrevPriority = "";
let bootVeilTimer = null;
let bootVeilRootObserver = null;
let bootVeilStartedAt = 0;
let internalMutationDepth = 0;
let contextInvalidated = false;
function withInternalMutation(fn) {
    internalMutationDepth++;
    try {
        return fn();
    }
    finally {
        internalMutationDepth--;
    }
}
function isExtensionContextValid() {
    if (contextInvalidated)
        return false;
    try {
        return Boolean(typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id);
    }
    catch {
        return false;
    }
}
function isContextInvalidatedError(err) {
    return /extension context invalidated/i.test(String(err?.message || err || ""));
}
function applyBootVeilToRoot(rootEl) {
    if (!rootEl || !rootEl.style)
        return;
    if (!bootVeilApplied) {
        bootVeilPrevOpacity = rootEl.style.getPropertyValue("opacity");
        bootVeilPrevPriority = rootEl.style.getPropertyPriority("opacity");
        bootVeilApplied = true;
    }
    withInternalMutation(() => {
        rootEl.style.setProperty("opacity", "0", "important");
    });
}
function liftBootVeil() {
    bootVeilLifted = true;
    if (bootVeilTimer !== null) {
        clearTimeout(bootVeilTimer);
        bootVeilTimer = null;
    }
    if (bootVeilRootObserver) {
        bootVeilRootObserver.disconnect();
        bootVeilRootObserver = null;
    }
    if (bootVeilApplied && document.documentElement?.style) {
        withInternalMutation(() => {
            const st = document.documentElement.style;
            if (bootVeilPrevOpacity)
                st.setProperty("opacity", bootVeilPrevOpacity, bootVeilPrevPriority || "");
            else
                st.removeProperty("opacity");
        });
    }
    bootVeilApplied = false;
}
function onBootVeilTimeout() {
    bootVeilTimer = null;
    if (bootVeilLifted)
        return;
    const remaining = BOOT_VEIL_MAX_TIMEOUT_MS - (nowMs() - bootVeilStartedAt);
    if (isExtensionContextValid() && autoEnabled && !sitePaused &&
        activeScanJobs.length > 0 && remaining > 0) {
        bootVeilTimer = setTimeout(onBootVeilTimeout, Math.min(100, remaining));
        return;
    }
    liftBootVeil();
}
function startBootVeil() {
    if (bootVeilLifted)
        return;
    bootVeilStartedAt = nowMs();
    if (!isExtensionContextValid()) {
        liftBootVeil();
        return;
    }
    if (document.documentElement) {
        applyBootVeilToRoot(document.documentElement);
    }
    else if (typeof MutationObserver === "function") {
        bootVeilRootObserver = new MutationObserver(() => {
            if (!isExtensionContextValid() || bootVeilLifted) {
                bootVeilRootObserver?.disconnect();
                bootVeilRootObserver = null;
                if (!isExtensionContextValid())
                    liftBootVeil();
                return;
            }
            if (document.documentElement) {
                applyBootVeilToRoot(document.documentElement);
                bootVeilRootObserver?.disconnect();
                bootVeilRootObserver = null;
            }
        });
        bootVeilRootObserver.observe(document, { childList: true });
    }
    bootVeilTimer = setTimeout(onBootVeilTimeout, BOOT_VEIL_TIMEOUT_MS);
}
startBootVeil();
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
    profiles: { default: DEFAULT_PROFILE },
    pausedHosts: [],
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
const SETTINGS_KEY = "leakveil:settings";
const CLICKBLUR_KEY = "leakveil:clickblur"; // { [origin]: string[] }
function normalizeDigits(text) {
    return String(text).replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (ch) => {
        const code = ch.charCodeAt(0);
        return String.fromCharCode(48 + (code >= 0x06F0 ? code - 0x06F0 : code - 0x0660));
    });
}
function prepareScanText(raw) {
    const str = String(raw);
    if (!/[^\x00-\x7F]/.test(str)) {
        return { text: str, startMap: null, endMap: null };
    }
    const INVISIBLE_OR_DIGIT_RE = /[\u00AD\u200B-\u200F\u061C\u202A-\u202E\u2066-\u2069\uFEFF\u0660-\u0669\u06F0-\u06F9]/;
    if (!INVISIBLE_OR_DIGIT_RE.test(str) && str.normalize("NFC") === str) {
        return { text: str, startMap: null, endMap: null };
    }
    const outChars = [];
    const sArr = [];
    const eArr = [];
    let skippedInvisibleAfterSpace = false;
    let lastEmittedSpace = "";
    let maybeNeedNfc = false;
    for (let i = 0; i < str.length; ) {
        const cp = str.codePointAt(i);
        const step = cp > 0xFFFF ? 2 : 1;
        if ((cp >= 0x2066 && cp <= 0x2069) || (cp >= 0x202A && cp <= 0x202E)) {
            skippedInvisibleAfterSpace = false;
            lastEmittedSpace = "";
            outChars.push("\u001F");
            sArr.push(i);
            eArr.push(i + step);
            i += step;
            continue;
        }
        if (cp === 0x00AD || cp === 0xFEFF || cp === 0x061C || (cp >= 0x200B && cp <= 0x200F)) {
            if (cp === 0x200E || cp === 0x200F || cp === 0x061C) {
                const prevCh = outChars.length > 0 ? outChars[outChars.length - 1] : "";
                const nextCh = i + step < str.length ? str[i + step] : "";
                if ((/[\u0590-\u08FF]/.test(prevCh) && /[A-Za-z0-9]/.test(nextCh)) ||
                    (/[A-Za-z0-9]/.test(prevCh) && /[\u0590-\u08FF]/.test(nextCh))) {
                    skippedInvisibleAfterSpace = false;
                    lastEmittedSpace = "";
                    outChars.push("\u001F");
                    sArr.push(i);
                    eArr.push(i + step);
                    i += step;
                    continue;
                }
            }
            if (lastEmittedSpace)
                skippedInvisibleAfterSpace = true;
            i += step;
            continue;
        }
        const ch = step === 1 ? str[i] : str.slice(i, i + step);
        if (skippedInvisibleAfterSpace && (ch === " " || ch === "\u00A0")) {
            skippedInvisibleAfterSpace = false;
            i += step;
            continue;
        }
        skippedInvisibleAfterSpace = false;
        let normCh = ch;
        if (cp >= 0x0660 && cp <= 0x0669)
            normCh = String.fromCharCode(48 + (cp - 0x0660));
        else if (cp >= 0x06F0 && cp <= 0x06F9)
            normCh = String.fromCharCode(48 + (cp - 0x06F0));
        else if (cp >= 0x0300)
            maybeNeedNfc = true;
        lastEmittedSpace = (normCh === " " || normCh === "\u00A0") ? normCh : "";
        outChars.push(normCh);
        for (let u = 0; u < normCh.length; u++) {
            sArr.push(i);
            eArr.push(i + step);
        }
        i += step;
    }
    const rawOut = outChars.join("");
    if (!maybeNeedNfc || rawOut.normalize("NFC") === rawOut) {
        return { text: rawOut, startMap: sArr, endMap: eArr };
    }
    const COMBINING_CH_RE = /^\p{M}$/u;
    const units = [];
    for (let i = 0; i < rawOut.length; ) {
        const cp = rawOut.codePointAt(i);
        const step = cp > 0xFFFF ? 2 : 1;
        units.push({
            ch: step === 1 ? rawOut[i] : rawOut.slice(i, i + step),
            cp,
            s: sArr[i],
            e: eArr[i + step - 1],
        });
        i += step;
    }
    const outParts = [];
    const startMap = [];
    const endMap = [];
    let cIdx = 0;
    while (cIdx < units.length) {
        const first = units[cIdx];
        let cEndIdx = cIdx + 1;
        while (cEndIdx < units.length) {
            const nxt = units[cEndIdx];
            if (COMBINING_CH_RE.test(nxt.ch) || (nxt.cp >= 0x1160 && nxt.cp <= 0x11FF))
                cEndIdx++;
            else
                break;
        }
        let clusterStr = "";
        for (let k = cIdx; k < cEndIdx; k++)
            clusterStr += units[k].ch;
        const norm = clusterStr.normalize("NFC");
        outParts.push(norm);
        if (norm === clusterStr) {
            for (let k = cIdx; k < cEndIdx; k++) {
                const item = units[k];
                for (let u = 0; u < item.ch.length; u++) {
                    startMap.push(item.s);
                    endMap.push(item.e);
                }
            }
        }
        else {
            const cStart = first.s;
            const cEnd = units[cEndIdx - 1].e;
            for (let u = 0; u < norm.length; u++) {
                startMap.push(cStart);
                endMap.push(cEnd);
            }
        }
        cIdx = cEndIdx;
    }
    return { text: outParts.join(""), startMap, endMap };
}
function luhnValid(digits) {
    const d = normalizeDigits(digits).replace(/\D/g, "");
    if (d.length < 13 || d.length > 19 || /^(\d)\1+$/.test(d))
        return false;
    let sum = 0;
    let dbl = false;
    for (let i = d.length - 1; i >= 0; i--) {
        let n = d.charCodeAt(i) - 48;
        if (n < 0 || n > 9)
            return false;
        if (dbl) {
            n *= 2;
            if (n > 9)
                n -= 9;
        }
        sum += n;
        dbl = !dbl;
    }
    return sum % 10 === 0;
}
function ipv4Valid(s) {
    const parts = s.split(".");
    if (parts.length !== 4)
        return false;
    return parts.every((p) => {
        if (p.length > 3 || p.length === 0)
            return false;
        const n = Number(p);
        return Number.isInteger(n) && n >= 0 && n <= 255 && String(n) === p;
    });
}
function ipv6Valid(s) {
    if (!s || s.includes(":::"))
        return false;
    const dbl = s.split("::");
    if (dbl.length > 2)
        return false;
    const hexRe = /^[0-9a-fA-F]{1,4}$/;
    let hasIpv4 = false;
    if (dbl.length === 2) {
        const left = dbl[0] ? dbl[0].split(":") : [];
        const right = dbl[1] ? dbl[1].split(":") : [];
        if (right.length && right[right.length - 1].includes(".")) {
            const tail = right.pop();
            if (!ipv4Valid(tail))
                return false;
            hasIpv4 = true;
        }
        if (left.some((g) => !hexRe.test(g)) || right.some((g) => !hexRe.test(g)))
            return false;
        const total = left.length + right.length + (hasIpv4 ? 2 : 0);
        if (total < 1 || total > 7)
            return false;
        if (hasIpv4)
            return true;
        if (total >= 4)
            return true;
        if (total === 3)
            return /\d/.test(s);
        if (left.length === 0 && right.length === 1)
            return /^\d{1,4}$/.test(right[0]) && Number(right[0]) >= 1;
        const isKnownV6Prefix = (g) => /^(?:[23][0-9a-f]{3}|f[cdef][0-9a-f]{2})$/i.test(g) && /\d/.test(g);
        if (right.length === 0)
            return (left.length >= 2 && /\d/.test(s)) || (left.length === 1 && isKnownV6Prefix(left[0]));
        if (left.length === 1 && right.length === 1)
            return isKnownV6Prefix(left[0]);
        return false;
    }
    const parts = s.split(":");
    if (parts.length && parts[parts.length - 1].includes(".")) {
        const tail = parts.pop();
        if (!ipv4Valid(tail))
            return false;
        hasIpv4 = true;
    }
    if (parts.some((g) => !hexRe.test(g)))
        return false;
    return parts.length + (hasIpv4 ? 2 : 0) === 8;
}
function escapeRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function buildPatterns(p) {
    const out = [];
    const pat = (p && p.patterns && typeof p.patterns === "object")
        ? p.patterns
        : { apiKey: true, email: true, phone: true, ip: true, card: true };
    if (pat.apiKey) {
        out.push({
            kind: "apiKey",
            regex: /(?<![A-Za-z0-9_])(?:sk-[A-Za-z0-9_-]{16,}|sk_live_[A-Za-z0-9]{16,}|sk_test_[A-Za-z0-9]{16,}|pk_live_[A-Za-z0-9]{16,}|pk_test_[A-Za-z0-9]{16,}|rk_live_[A-Za-z0-9]{16,}|rk_test_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9+/=_-]{16,}|AIza[0-9A-Za-z_-]{35}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}|glpat-[A-Za-z0-9._-]{20,}(?<!\.)|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|xapp-[A-Za-z0-9-]{10,}|xoxe-[A-Za-z0-9-]{10,}|npm_[A-Za-z0-9]{36,}|pypi-[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{30,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|shpat_[A-Za-z0-9]{20,}|shpca_[A-Za-z0-9]{20,}|shppa_[A-Za-z0-9]{20,}|ya29\.[0-9A-Za-z._-]{20,}(?<!\.)|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{8,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})(?![A-Za-z0-9_-])/g,
            validator: (val) => {
                if (val.startsWith("sk-") && !/^sk-(?:proj|ant|svcacct|admin|live|test)-/.test(val)) {
                    const body = val.slice(3);
                    if (/[a-z][_-][a-z]/.test(body) && !/[A-Z0-9]/.test(body))
                        return false;
                }
                return true;
            },
        });
        out.push({
            kind: "apiKey",
            requiresSubstring: "-----BEGIN ",
            match: (scanText, pushHit) => {
                const PEM_MAX_BLOCK = 131072;
                const PEM_HEADER_RE = /^-----BEGIN ((?:(?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY)|PGP PRIVATE KEY BLOCK)-----/;
                let pos = 0;
                while (pos < scanText.length) {
                    const bIdx = scanText.indexOf("-----BEGIN ", pos);
                    if (bIdx < 0)
                        break;
                    const hm = PEM_HEADER_RE.exec(scanText.slice(bIdx, bIdx + 64));
                    if (!hm) {
                        pos = bIdx + 11;
                        continue;
                    }
                    const headerEnd = bIdx + hm[0].length;
                    const footer = `-----END ${hm[1]}-----`;
                    const nextBegin = scanText.indexOf("-----BEGIN ", headerEnd);
                    const limit = nextBegin >= 0
                        ? Math.min(nextBegin, bIdx + PEM_MAX_BLOCK)
                        : Math.min(scanText.length, bIdx + PEM_MAX_BLOCK);
                    const relEnd = (limit - headerEnd >= footer.length)
                        ? scanText.slice(headerEnd, limit).indexOf(footer)
                        : -1;
                    if (relEnd >= 0) {
                        const end = headerEnd + relEnd + footer.length;
                        pushHit(bIdx, end);
                        pos = end;
                    }
                    else {
                        pushHit(bIdx, headerEnd);
                        pos = headerEnd;
                    }
                }
            },
        });
        out.push({
            kind: "apiKey",
            regex: /\b[Bb][Ee][Aa][Rr][Ee][Rr][ \t]+[A-Za-z0-9._~+/=-]{20,}(?![A-Za-z0-9._~+/=-])/g,
        });
        out.push({
            kind: "apiKey",
            requiresAnyChar: [":", "="],
            requiresRegex: /authorization/i,
            prefixGroup: 1,
            valueGroup: 2,
            regex: /((?:["'])?\bauthorization\b["']?[ \t]*[:=][ \t]*(?:["'])?Basic[ \t]+)([A-Za-z0-9+/]{8,}={0,2})(?![A-Za-z0-9+/=])/gi,
            validator: (val) => val.length >= 8 &&
                !/^(.)\1+$/.test(val) &&
                !/^(?:placeholder|changeme|example|credentials|password|username)$/i.test(val) &&
                ((/[A-Z]/.test(val) && /[a-z]/.test(val)) || /[0-9+/=]/.test(val)),
        });
        out.push({
            kind: "apiKey",
            requiresChar: "@",
            regex: /\b(?:postgres(?:ql)?|mysql|mongodb|rediss?|amqps?)(?:\+[A-Za-z0-9_-]+)?:\/\/[^\s"'<>@/?#:]*:[^\s"'<>@/?#]+@[^\s"'<>(),;`]+(?<!\.)/gi,
        });
        const PLACEHOLDER_SECRETS = new Set([
            "changeme",
            "your_api_key",
            "your-api-key",
            "your_secret_key",
            "your-secret-key",
            "your_token",
            "your-token",
            "your_password",
            "your-password",
            "placeholder",
            "example",
            "password",
            "undefined",
            "null",
            "true",
            "false",
            "none",
            "empty",
            "redacted",
            "required",
            "invalid",
            "invalid.",
            "optional",
            "disabled",
            "enabled",
            "unknown",
            "default",
            "secret",
            "secret_key",
            "secret-key",
            "api_key",
            "api-key",
            "access_token",
            "access-token",
            "forgot password",
            "forgot password?",
            "reset password",
            "change password",
            "new password",
            "old password",
            "current password",
            "confirm password",
            "wrong password",
            "invalid password",
            "incorrect password",
            "password required",
            "enter password",
            "enter token",
            "invalid token",
            "expired token",
            "missing token",
            "access denied",
            "unauthorized",
            "forbidden",
            "not provided",
            "not configured",
            "not set",
            "nullable|string",
        ]);
        const isValidSecretValue = (val) => {
            if (!val || val.length < 8 || val.trim() !== val)
                return false;
            const lower = val.toLowerCase();
            if (PLACEHOLDER_SECRETS.has(lower))
                return false;
            if (/^(?:your[_-]|example[_-]|placeholder[_-]|change[_-]?me)/.test(lower))
                return false;
            if (/^(.)\1+$/.test(val))
                return false;
            if ((val.startsWith("<") && val.endsWith(">")) ||
                val.startsWith("$\x7b") ||
                val.startsWith("\x7b\x7b") ||
                /^\$[A-Za-z_][A-Za-z0-9_]*$/.test(val))
                return false;
            if (/^(?:required|nullable|sometimes|present|bail|string|integer|numeric|boolean|alpha|alpha_num|alpha_dash|email|confirmed|unique|exists|min:[0-9]+|max:[0-9]+|size:[0-9]+|between:[0-9]+,[0-9]+)(?:\|(?:required|nullable|sometimes|present|bail|string|integer|numeric|boolean|alpha|alpha_num|alpha_dash|email|confirmed|unique|exists|min:[0-9]+|max:[0-9]+|size:[0-9]+|between:[0-9]+,[0-9]+))+$/i.test(val))
                return false;
            if (!/^Bearer\s+/i.test(val) && /\s/.test(val)) {
                const words = val.split(/\s+/);
                if (words.length >= 3 &&
                    words.every((w) => /^[A-Za-z0-9.,!?'():;-]+$/.test(w)) &&
                    words.filter((w) => /^[A-Za-z]{2,}$/.test(w)).length >= 2) {
                    if (/\b(?:enter|paste|type|input|provide|please|must|should|cannot|can't|invalid|expired|missing|required|forgot|reset|change|confirm|wrong|incorrect|denied|unauthorized|forbidden|failed|error|characters?|chars?|digits?|letters?|symbols?|least|maximum|minimum|between|your|the|from|settings?|account|login|sign\s*in|password|passcode|token|secret|api\s*key|session|continue|retry|again|here|empty|blank|valid|match(?:es|ing)?|found|configured|enabled|disabled|allowed|supported)\b/i.test(val))
                        return false;
                    if (/^[A-Z][a-z]+ /.test(val) && /[.!?]$/.test(val))
                        return false;
                }
                if (words.length >= 4 &&
                    /[^\x00-\x7F]/.test(val) &&
                    words.every((w) => /^[\p{L}\p{M}\p{N}.,!?'():;،؟-]+$/u.test(w)) &&
                    words.filter((w) => /^[\p{L}\p{M}]{2,}$/u.test(w)).length >= 3)
                    return false;
            }
            return true;
        };
        const SECRET_KEY_CORE = "(?:secret[_-]?access[_-]?key|api[_-]?key|secret[_-]?key|access[_-]?key|private[_-]?key|signing[_-]?key|encryption[_-]?key|master[_-]?key|(?:jwt|session|cookie|webhook|signing|app|nextauth|master|encryption|auth|client|shared|private|api)[_-]?secret|db[_-]?pass(?:word)?|password|passwd|pwd|(?:access|auth|refresh|session)[_-]?token|token)";
        const SECRET_KEY_SRC = `(?:["'])?\\b(?<![A-Za-z0-9_]-)(?:(?:[A-Za-z0-9]+[_-]){1,16}|[A-Za-z][A-Za-z0-9]{0,24})?${SECRET_KEY_CORE}\\b(?:["'](?:[ \\t]*\\])?)?`;
        const SECRET_HINT_RE = /(?:key|pass|pwd|secret|token)/i;
        out.push({
            kind: "apiKey",
            requiresAnyChar: [":", "="],
            requiresRegex: SECRET_HINT_RE,
            prefixGroup: 1,
            valueGroup: 2,
            regex: new RegExp(`(${SECRET_KEY_SRC}[ \\t]*[:=](?!=)[ \\t]*")((?:\\\\.|[^"\\\\\\r\\n]){8,4096})(?=")`, "gi"),
            validator: (val) => isValidSecretValue(val),
        });
        out.push({
            kind: "apiKey",
            requiresAnyChar: [":", "="],
            requiresRegex: SECRET_HINT_RE,
            prefixGroup: 1,
            valueGroup: 2,
            regex: new RegExp(`(${SECRET_KEY_SRC}[ \\t]*[:=](?!=)[ \\t]*')((?:\\\\.|[^'\\\\\\r\\n]){8,4096})(?=')`, "gi"),
            validator: (val) => isValidSecretValue(val),
        });
        out.push({
            kind: "apiKey",
            requiresAnyChar: [":", "="],
            requiresRegex: SECRET_HINT_RE,
            prefixGroup: 1,
            valueGroup: 2,
            regex: new RegExp(`(${SECRET_KEY_SRC}[ \\t]*[:=](?!=)[ \\t]*\\x60)((?:\\\\.|\\$(?!\\x7b)|[^\\x60\\\\$\\r\\n]){8,4096})(?=\\x60)`, "gi"),
            validator: (val) => isValidSecretValue(val),
        });
        const validateUnquotedSecret = (val, isColon, m, fullText) => {
            if (!isValidSecretValue(val))
                return false;
            if (/^(?:process\.env|os\.environ|import\.meta\.env)(?:[.[]|$)/.test(val))
                return false;
            if (val.endsWith("("))
                return false;
            if (/^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+\(/.test(val))
                return false;
            if (isColon && typeof fullText === "string" && /^[A-Za-z]+$/.test(val)) {
                const after = fullText.slice(m.index + m[0].length);
                if (/^[ \t]+[A-Za-z]/.test(after) && !/^[ \t]+[A-Za-z0-9_-]+[ \t]*[:=]/.test(after))
                    return false;
            }
            return true;
        };
        out.push({
            kind: "apiKey",
            requiresChar: ":",
            requiresRegex: SECRET_HINT_RE,
            prefixGroup: 1,
            valueGroup: 2,
            regex: new RegExp(`(${SECRET_KEY_SRC}[ \\t]*:[ \\t]*)(?!["'\\x60])([^\\s"'\\x60,;)\\x7d\\]]{8,4096})`, "gi"),
            validator: (val, m, fullText) => validateUnquotedSecret(val, true, m, fullText),
        });
        out.push({
            kind: "apiKey",
            requiresChar: "=",
            requiresRegex: SECRET_HINT_RE,
            prefixGroup: 1,
            valueGroup: 2,
            regex: new RegExp(`(${SECRET_KEY_SRC}[ \\t]*=(?!=)[ \\t]*)(?!["'\\x60])((?:[^\\s"'\\x60,;&)\\x7d\\]]|&(?![A-Za-z_][A-Za-z0-9_.-]{0,63}=)){8,4096})`, "gi"),
            validator: (val, m, fullText) => {
                if (m && typeof fullText === "string" && m.index > 0) {
                    const prev = fullText[m.index - 1];
                    if ((prev === "?" || prev === "&") && val.includes("&"))
                        return false;
                }
                return validateUnquotedSecret(val, false, m, fullText);
            },
        });
    }
    if (pat.email) {
        const NON_EMAIL_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg|avif|ico|bmp|tiff?|heic|pdf|m?js|ts|css|json|woff2|mp4|wasm|service|socket|timer)$/i;
        out.push({
            kind: "email",
            requiresChar: "@",
            regex: /(?<![\p{L}\p{M}0-9_%+-])(?<![\p{L}\p{M}0-9_%+-]\.)(?<![\p{L}\p{M}0-9_%+-]\.\.)[\p{L}\p{M}0-9_%+-]+(?:\.[\p{L}\p{M}0-9_%+-]+)*@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,}(?![A-Za-z0-9_-]|\.[A-Za-z0-9_.-])/gu,
            validator: (s, m, fullText) => {
                if (m && typeof fullText === "string" && m.index > 0) {
                    const before = fullText.slice(Math.max(0, m.index - 24), m.index);
                    if (/\b[A-Za-z][A-Za-z0-9+.-]{1,15}:\/\/$/i.test(before))
                        return false;
                }
                const at = s.indexOf("@");
                if (at < 1)
                    return false;
                const local = s.slice(0, at);
                const domain = s.slice(at + 1);
                if (local.startsWith(".") || local.endsWith(".") || local.includes(".."))
                    return false;
                if (domain.startsWith(".") || domain.endsWith(".") || domain.includes(".."))
                    return false;
                const labels = domain.split(".");
                if (labels.some((lbl) => !lbl || lbl.startsWith("-") || lbl.endsWith("-")))
                    return false;
                if (NON_EMAIL_EXT_RE.test(domain))
                    return false;
                return true;
            },
        });
    }
    if (pat.phone) {
        out.push({
            kind: "phone",
            rewindOnReject: true,
            // Balanced parentheses, optional trunk (0), and strict boundary rules
            // avoid swallowing adjacent words/numbers or matching GPS coordinates.
            regex: /(?<![A-Za-z0-9_.\-\u2013+])(?:\+[\u200E\u200F]?\d{9,15}|(?:\+[\u200E\u200F]?\d{1,3}|00[1-9]\d{0,2})(?:[ \u00A0.\-\u2013/]?\(0\))?(?:(?:[ \u00A0.\-\u2013/]?\(\d{1,4}\)|(?:[ \u00A0.\-\u2013/]|(?<=\)))\d{1,4})(?:[ \u00A0.\-\u2013/]\d{2}){3,5}|(?:[ \u00A0.\-\u2013/]?\(\d{1,4}\)|(?:[ \u00A0.\-\u2013/]|(?<=\)))\d{1,4})(?:[ \u00A0.\-\u2013/]|(?<=\)))\d{2,5}(?:(?:[ \u00A0.\-\u2013/]\d{2,3}){2}|[ \u00A0.\-\u2013/]\d{3,6})|(?:[ \u00A0.\-\u2013/]?\(\d{2,5}\)|(?:[ \u00A0.\-\u2013/]|(?<=\)))\d{2,5})(?:[ \u00A0.\-\u2013/]|(?<=\)))\d{4,8}|[ \u00A0.\-\u2013/]\d{7,12})|(?:1[ \u00A0.\-\u2013])?\(\d{2,4}\)[ \u00A0.\-\u2013]?\d{3,4}[ \u00A0.\-\u2013]\d{3,5}|(?:1[-\u2013.])?\d{2,4}([-\u2013.])\d{3,4}\1\d{3,5}|0\d{3,4}[-\u2013]\d{5,6}|(?<!\d{4}[ \u00A0])0\d{1,4}([ \u00A0])\d{3,4}\2\d{3,4}(?![ \u00A0]\d{4,})|(?<!\d{4}[ \u00A0])0\d{3,4}[ \u00A0]\d{5,6}(?![ \u00A0]\d{4,})|(?<!\d{4}[ \u00A0])[2-9]\d{2}([ \u00A0])[2-9]\d{2}\3\d{4}(?![ \u00A0]\d{4,})|\d{9,12})(?![A-Za-z0-9_]|[.\-\u2013][A-Za-z0-9_])/g,
            validator: (s) => {
                const trimmed = s.trim();
                if (/^\d{5}-\d{4}$/.test(trimmed))
                    return false; // US ZIP+4 postal code
                if (ipv4Valid(trimmed))
                    return false;
                if ((trimmed.match(/\./g) || []).length === 1)
                    return false; // single-dot decimal / GPS coordinate
                const is00Intl = /^00[1-9]/.test(trimmed) && /[ \u00A0.\-\u2013/]/.test(trimmed);
                const d = s.replace(/\D/g, "");
                if (d.length < 9 || d.length > 15)
                    return false; // E.164 caps at 15 digits
                if (/^(\d)\1+$/.test(d))
                    return false;
                // >12 digits is card territory unless explicitly +-prefixed
                if (d.length > 12 && !s.trim().startsWith("+") && !is00Intl)
                    return false;
                const groups = trimmed.split(/[ \u00A0.\-\u2013/]+/).filter(Boolean);
                if (groups.length >= 3 && groups.every((g) => /^\d{4}$/.test(g) && Number(g) >= 1900 && Number(g) <= 2099))
                    return false;
                if (/^\d{9,12}$/.test(trimmed) && !trimmed.startsWith("0")) {
                    if (trimmed.length === 12)
                        return false; // bare 12-digit non-0-leading IDs (e.g. tracking/order IDs)
                    if (/^1[5-9]\d{8}$/.test(trimmed))
                        return false; // Unix epoch seconds
                    if (/^[1-9]\d*0{6,}$/.test(trimmed))
                        return false; // round powers of 10
                    const isPow2 = (v) => {
                        while (v >= 2 && v % 2 === 0)
                            v /= 2;
                        return v === 1;
                    };
                    const n = Number(trimmed);
                    if (isPow2(n) || isPow2(n + 1))
                        return false;
                }
                return true;
            },
        });
    }
    if (pat.ip) {
        out.push({
            kind: "ip",
            regex: /(?<![A-Za-z0-9_.])(?:\d{1,3}\.){3}\d{1,3}(?![A-Za-z0-9_])(?!\.[A-Za-z0-9_])/g,
            validator: ipv4Valid,
        });
        out.push({
            kind: "ip",
            regex: /(?<![A-Za-z0-9_])(?<![0-9A-Fa-f:]:)(?<!:(?=:))(?:[0-9A-Fa-f]{0,4}:){2,7}(?:(?:\d{1,3}\.){3}\d{1,3}(?![A-Za-z0-9_]|\.[A-Za-z0-9_])|(?:[0-9A-Fa-f]{1,4}|(?<=::))(?![A-Za-z0-9_]|\.[A-Za-z0-9_]|:[0-9A-Fa-f:]))/g,
            validator: ipv6Valid,
        });
    }
    if (pat.card) {
        const cardGuard = (s) => {
            if (/^1[5-9]\d{11}$/.test(s))
                return false; // Unix ms timestamps
            const parts = s.split(/[ \u00A0\-\u2013]/);
            if (parts.length === 4 && parts.every((g) => g.length === 4)) {
                const nums = parts.map(Number);
                if (nums.every((n) => n >= 1900 && n <= 2099))
                    return false;
                const d1 = nums[1] - nums[0];
                if (Math.abs(d1) === 1 && nums[2] - nums[1] === d1 && nums[3] - nums[2] === d1)
                    return false;
            }
            return luhnValid(s);
        };
        out.push({
            kind: "card",
            rewindOnReject: true,
            regex: /(?<![A-Za-z0-9_.+\-\u2013])(?:\d{13,19}(?![A-Za-z0-9_]|\.[A-Za-z0-9_]|[-\u2013][A-Za-z0-9_])|\d{4}([-\u2013])\d{4}\1\d{4}\1\d{4}(?:\1\d{1,3}(?!\/\d))?(?![A-Za-z0-9_]|\.[A-Za-z0-9_]|[-\u2013][A-Za-z0-9_])|(?<!\d{4}[ \u00A0])\d{4}([ \u00A0])\d{4}\2\d{4}\2\d{4}(?![A-Za-z0-9_]|\.[A-Za-z0-9_]|[ \u00A0]\d{4,}|[-\u2013][A-Za-z0-9_])|\d{4}([ \u00A0\-\u2013])\d{6}\3\d{4,5}(?![A-Za-z0-9_]|\.[A-Za-z0-9_]|[-\u2013][A-Za-z0-9_]|[ \u00A0]\d{5,})|(?<!\d{4}[ \u00A0])4\d{3}([ \u00A0\-\u2013])\d{4}\4\d{5}(?![A-Za-z0-9_]|\.[A-Za-z0-9_]|[-\u2013][A-Za-z0-9_]|[ \u00A0]\d{4,})|(?<!\d{4}[ \u00A0])4\d{3}([ \u00A0\-\u2013])\d{4}\5\d{4}\5\d(?![A-Za-z0-9_]|\.[A-Za-z0-9_]|[-\u2013][A-Za-z0-9_]|[ \u00A0]\d{4,}|\/\d))/g,
            validator: cardGuard,
        });
        out.push({
            kind: "card",
            rewindOnReject: true,
            regex: /(?<![A-Za-z0-9_.+\-\u2013])(?<!\d{4}[ \u00A0])\d{4}([ \u00A0])\d{4}\1\d{4}\1\d{4}\1\d{3}(?!\/\d)(?![A-Za-z0-9_]|\.[A-Za-z0-9_]|[ \u00A0]\d{4,}|[-\u2013][A-Za-z0-9_])/g,
            validator: (s) => {
                if (!luhnValid(s))
                    return false;
                // Avoid absorbing a trailing 3-digit CVV onto an already-valid 16-digit card
                // unless UnionPay 62xx 19-digit BIN.
                const head16 = s.slice(0, s.length - 4);
                if (luhnValid(head16) && !s.startsWith("62"))
                    return false;
                return true;
            },
        });
    }
    const rawWords = Array.isArray(p?.customWords) ? p.customWords : [];
    const seenWords = new Set();
    const words = [];
    for (const entry of rawWords) {
        if (typeof entry !== "string")
            continue;
        const trimmed = entry.replace(/[\u200B-\u200F\u061C\u2066-\u2069\uFEFF]/g, "").trim();
        if (!trimmed || trimmed.length > MAX_CUSTOM_WORD_LEN * 2)
            continue;
        const normalized = normalizeDigits(trimmed).normalize("NFC");
        const cpLen = [...normalized].length;
        if (cpLen < 2 || cpLen > MAX_CUSTOM_WORD_LEN)
            continue;
        if (!/[\p{L}\p{N}]/u.test(normalized))
            continue;
        const key = normalized.toLowerCase();
        if (seenWords.has(key))
            continue;
        seenWords.add(key);
        words.push(normalized);
        if (words.length >= MAX_CUSTOM_WORDS)
            break;
    }
    words.sort((a, b) => b.length - a.length);
    if (words.length) {
        const BOUNDARY_CHAR_RE = /^[\p{L}\p{N}_]$/u;
        const NO_SPACE_SCRIPT_RE = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]$/u;
        const compiled = words.map((w) => {
            const cps = [...w];
            const first = cps[0];
            const last = cps[cps.length - 1];
            const lead = BOUNDARY_CHAR_RE.test(first) && !NO_SPACE_SCRIPT_RE.test(first)
                ? "(?<![\\p{L}\\p{N}_])"
                : "";
            const trail = BOUNDARY_CHAR_RE.test(last) && !NO_SPACE_SCRIPT_RE.test(last)
                ? "(?![\\p{L}\\p{N}_])"
                : "";
            return `${lead}${escapeRe(w)}${trail}`;
        });
        try {
            out.push({
                kind: "custom",
                regex: new RegExp(compiled.join("|"), "giu"),
            });
        }
        catch {
            /* degrade gracefully without disabling built-in detectors */
        }
    }
    return out;
}
// ----------------------------------------------------------- fake values ----
const fakeCache = new Map();
let fakeEmailCounter = 1;
let fakePhoneCounter = 1;
let fakeIpCounter = 1;
function clearFakeCache() {
    fakeCache.clear();
    fakeEmailCounter = 1;
    fakePhoneCounter = 1;
    fakeIpCounter = 1;
}
function fakeValue(kind, original) {
    if (kind === "card")
        return "0000 0000 0000 0000"; // neutral placeholder, never a real/test card
    if (kind === "apiKey") {
        const m = /^(sk-[A-Za-z0-9_-]{16,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9+/=_-]{16,}|AIza[0-9A-Za-z_-]{35}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}|glpat-[A-Za-z0-9._-]{20,}|A[KS]IA[0-9A-Z]{16}|(?:xox[baprs]|xapp|xoxe)-[A-Za-z0-9-]{10,}|npm_[A-Za-z0-9]{36,}|pypi-[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{30,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|shp(?:at|ca|pa)_[A-Za-z0-9]{20,}|ya29\.[0-9A-Za-z._-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{8,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})$/.exec(original);
        if (!m)
            return "••••••••••••";
        if (original.startsWith("eyJ"))
            return "eyJ" + original.slice(3).replace(/[^.]/g, "x");
        const pm = /^(sk-|sk_live_|sk_test_|pk_live_|pk_test_|rk_live_|rk_test_|whsec_|AIza|gh[pousr]_|github_pat_|glpat-|AKIA|ASIA|xox[baprs]-|xapp-|xoxe-|npm_|pypi-|hf_|SG\.|shpat_|shpca_|shppa_|ya29\.|eyJ)/.exec(original);
        return pm
            ? pm[1] + "x".repeat(Math.max(0, original.length - pm[1].length))
            : "••••••••••••";
    }
    if (kind !== "email" && kind !== "phone" && kind !== "ip") {
        return "█".repeat(Math.max(3, Math.min(original.length, 12)));
    }
    const cacheKey = `${kind}\0${original}`;
    const cached = fakeCache.get(cacheKey);
    if (cached !== undefined) {
        fakeCache.delete(cacheKey);
        fakeCache.set(cacheKey, cached);
        return cached;
    }
    let v;
    if (kind === "email") {
        const n = fakeEmailCounter++;
        v = `user${n}@example.com`;
    }
    else if (kind === "phone") {
        const n = fakePhoneCounter++;
        v = `+1 555 010 ${String(1000 + (n % 9000))}`;
    }
    else {
        const n = fakeIpCounter++;
        v = original.includes(":")
            ? `2001:db8::${(n % 9000) + 1}` // RFC 3849 IPv6 documentation range
            : `192.0.2.${(n % 250) + 1}`; // TEST-NET-1, documentation range
    }
    if (fakeCache.size >= 2000) {
        const oldest = fakeCache.keys().next().value;
        if (oldest !== undefined)
            fakeCache.delete(oldest);
    }
    fakeCache.set(cacheKey, v);
    return v;
}
// -------------------------------------------------------------- masking ----
const MAX_SELECTOR_LEN = 512;
const MAX_SELECTORS_PER_ORIGIN = 200;
const SESSION_TOKEN = (() => {
    try {
        if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
            const buf = new Uint8Array(6);
            crypto.getRandomValues(buf);
            return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
        }
    }
    catch {
        /* fallback below */
    }
    return Math.floor(Math.random() * 0xffffffffffff).toString(16).padStart(12, "0");
})();
const CLS_MASK = `c${SESSION_TOKEN}0`;
const modeClasses = {
    blur: `c${SESSION_TOKEN}1`,
    pixelate: `c${SESSION_TOKEN}2`,
    solid: `c${SESSION_TOKEN}3`,
    fake: `c${SESSION_TOKEN}4`,
};
const ALL_MODE_CLASSES = Object.values(modeClasses);
const CLS_CLICKBLUR = `c${SESSION_TOKEN}5`;
const CLS_MANUALBLUR = `c${SESSION_TOKEN}6`;
const CLS_PICK_HIGHLIGHT = `c${SESSION_TOKEN}7`;
const STYLE_EL_ID = `s${SESSION_TOKEN}`;
const PANIC_OVERLAY_ID = `p${SESSION_TOKEN}`;
function upperTag(el) {
    return el && typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
}
function parentComposed(el) {
    if (!el)
        return null;
    return el.parentElement || (el.getRootNode?.()?.host ?? null);
}
// Extension-isolated registries & state (never trust page-writable DOM attributes)
let originalMaskText = new WeakMap();
let maskGroups = new WeakMap(); // span -> span[] for split-element matches
let revealedMeta = new WeakMap(); // el -> { modeClass, fakeText, ... }
const ownedMaskSpans = new Set();
const ownedSplitSpans = new Set();
const collapsedMaskSpans = new WeakSet();
const spanHitCountMap = new WeakMap();
const ownedReadonlyInputs = new Set();
const ownedAttrEls = new Set();
let originalAttrValues = new WeakMap(); // el -> Map<attrName, originalValue>
let expectedAttrValues = new WeakMap(); // el -> Map<attrName, redactedValue>
const revealedAttrEls = new WeakSet();
const ownedClickBlurEls = new Set();
const ownedManualBlurEls = new Set();
const revealedMaskEls = new WeakSet();
const spanKindMap = new WeakMap();
const spanModeMap = new WeakMap();
let expectedMaskText = new WeakMap();
const expectedMaskCanvas = new WeakMap();
const activePixelateSpans = new Set();
let savedInlineStyles = new WeakMap();
const inlineHardenedEls = new WeakSet();
let savedAriaHidden = new WeakMap();
let savedInputType = new WeakMap();
const ownedOptionEls = new Set();
let originalOptionText = new WeakMap();
let expectedOptionText = new WeakMap();
let remaskAttempts = new WeakMap();
const moGuardForNode = new WeakMap();
const peekTimers = new Map();
const remaskRecoveryTimers = new Set();
function clearAllRemaskRecoveryTimers() {
    for (const tid of remaskRecoveryTimers) {
        clearTimeout(tid);
    }
    remaskRecoveryTimers.clear();
}
function clearPeekTimer(el) {
    const tid = peekTimers.get(el);
    if (tid !== undefined) {
        clearTimeout(tid);
        peekTimers.delete(el);
    }
}
function clearAllPeekTimers() {
    for (const tid of peekTimers.values()) {
        clearTimeout(tid);
    }
    peekTimers.clear();
}
function isOwnedAutoMask(el) {
    return Boolean(el && (ownedMaskSpans.has(el) || ownedReadonlyInputs.has(el)));
}
function isOwnedProtected(el) {
    return Boolean(el && (ownedMaskSpans.has(el) || ownedReadonlyInputs.has(el) || ownedClickBlurEls.has(el) || ownedManualBlurEls.has(el)));
}
function closestOwnedComposed(el, pred) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
        if (pred(cur))
            return cur;
        cur = parentComposed(cur);
    }
    return null;
}
function isElementInRoot(el, root) {
    if (!el || !root)
        return false;
    if (root === document)
        return el.getRootNode?.() === document;
    if (root instanceof ShadowRoot)
        return el.getRootNode?.() === root;
    return el === root || Boolean(root.contains?.(el));
}
function pruneDisconnectedOwned() {
    let pruned = false;
    for (const el of Array.from(ownedMaskSpans)) {
        if (!el.isConnected) {
            ownedMaskSpans.delete(el);
            ownedSplitSpans.delete(el);
            activePixelateSpans.delete(el);
            originalMaskText.delete(el);
            maskGroups.delete(el);
            revealedMeta.delete(el);
            expectedMaskText.delete(el);
            expectedMaskCanvas.delete(el);
            spanKindMap.delete(el);
            spanModeMap.delete(el);
            spanHitCountMap.delete(el);
            pruned = true;
        }
    }
    for (const el of Array.from(ownedReadonlyInputs)) {
        if (!el.isConnected) {
            ownedReadonlyInputs.delete(el);
            spanKindMap.delete(el);
            spanModeMap.delete(el);
            revealedMeta.delete(el);
            savedInlineStyles.delete(el);
            savedAriaHidden.delete(el);
            savedInputType.delete(el);
            pruned = true;
        }
    }
    for (const el of Array.from(ownedOptionEls)) {
        if (!el.isConnected) {
            ownedOptionEls.delete(el);
            originalOptionText.delete(el);
            expectedOptionText.delete(el);
            pruned = true;
        }
    }
    for (const el of Array.from(peekTimers.keys())) {
        if (!el.isConnected) {
            clearPeekTimer(el);
        }
    }
    for (const el of Array.from(ownedAttrEls)) {
        if (!el.isConnected) {
            ownedAttrEls.delete(el);
            originalAttrValues.delete(el);
            expectedAttrValues.delete(el);
            pruned = true;
        }
    }
    for (const el of Array.from(ownedClickBlurEls)) {
        if (!el.isConnected) {
            ownedClickBlurEls.delete(el);
            if (!ownedManualBlurEls.has(el))
                savedInlineStyles.delete(el);
            pruned = true;
        }
    }
    for (const el of Array.from(ownedManualBlurEls)) {
        if (!el.isConnected) {
            ownedManualBlurEls.delete(el);
            if (!ownedClickBlurEls.has(el))
                savedInlineStyles.delete(el);
            pruned = true;
        }
    }
    return pruned;
}
const PROTECTED_STYLE_PROPS = [
    "background",
    "color",
    "-webkit-text-fill-color",
    "text-shadow",
    "user-select",
    "forced-color-adjust",
    "filter",
    "-webkit-filter",
];
function setProtectedStyleProp(el, prop, value, isPageOwned) {
    if (!el || !el.style)
        return false;
    if (isPageOwned) {
        let map = savedInlineStyles.get(el);
        if (!map) {
            map = new Map();
            savedInlineStyles.set(el, map);
        }
        if (!map.has(prop)) {
            map.set(prop, {
                value: el.style.getPropertyValue(prop),
                priority: el.style.getPropertyPriority(prop),
            });
        }
    }
    if (el.style.getPropertyValue(prop) === value && el.style.getPropertyPriority(prop) === "important")
        return false;
    withInternalMutation(() => {
        el.style.setProperty(prop, value, "important");
    });
    inlineHardenedEls.add(el);
    return true;
}
function clearProtectedStyleProps(el, isPageOwned) {
    if (!el || !el.style)
        return;
    inlineHardenedEls.delete(el);
    if (!isPageOwned) {
        withInternalMutation(() => {
            for (const prop of PROTECTED_STYLE_PROPS)
                el.style.removeProperty(prop);
        });
        return;
    }
    const saved = savedInlineStyles.get(el);
    if (!saved)
        return;
    savedInlineStyles.delete(el);
    withInternalMutation(() => {
        for (const [prop, orig] of saved.entries()) {
            if (orig.value)
                el.style.setProperty(prop, orig.value, orig.priority || "");
            else
                el.style.removeProperty(prop);
        }
    });
}
function solidMaskText(original) {
    return Array.from(String(original), (ch) => (ch === "\n" || ch === "\r" ? ch : "\u2022")).join("");
}
function blurMaskText(original) {
    return Array.from(String(original), (ch) => (/\s/.test(ch) ? ch : "x")).join("");
}
const LEAKVEIL_STYLE_CSS = `
    .${CLS_MASK} { border-radius: 3px; }
    .${CLS_MASK}.${modeClasses.blur} { filter: blur(5px) !important; -webkit-filter: blur(5px) !important; user-select: none !important; }
    .${CLS_MASK}.${modeClasses.solid} {
      background: #1a1a1a !important;
      color: transparent !important;
      -webkit-text-fill-color: transparent !important;
      text-shadow: none !important;
      user-select: none !important;
      forced-color-adjust: none !important; /* high-contrast mode must not reveal the text */
    }
    .${CLS_MASK}.${modeClasses.solid} * { color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important; forced-color-adjust: none !important; }
    .${CLS_MASK}.${modeClasses.pixelate} { display: inline; }
    .${CLS_MASK}.${modeClasses.pixelate} canvas { display: inline-block; vertical-align: baseline; }
    .${CLS_MASK}.${modeClasses.fake} { border-radius: 3px; }
    .${CLS_CLICKBLUR} {
      filter: blur(8px) !important;
      -webkit-filter: blur(8px) !important;
      pointer-events: auto;
    }
    .${CLS_MANUALBLUR} {
      filter: blur(10px) !important;
      -webkit-filter: blur(10px) !important;
      pointer-events: auto;
    }
    .${CLS_PICK_HIGHLIGHT} {
      outline: 2px solid #ff5f56 !important;
      outline-offset: 1px !important;
      cursor: crosshair !important;
    }
    @media print {
      input.${CLS_MASK}, textarea.${CLS_MASK} { visibility: hidden !important; }
    }
  `;
let leakveilStyleEl = null; // private reference: a page-owned element with the same id must not disable us
const shadowStyleEls = new WeakMap(); // ShadowRoot -> injected <style> element
const injectedShadowStyles = new Set();
function injectStyles(root = document) {
    if (!isExtensionContextValid())
        return;
    if (root instanceof ShadowRoot) {
        const existing = shadowStyleEls.get(root);
        if (existing && existing.isConnected) {
            withInternalMutation(() => {
                if (existing.disabled)
                    existing.disabled = false;
                if (existing.textContent !== LEAKVEIL_STYLE_CSS)
                    existing.textContent = LEAKVEIL_STYLE_CSS;
            });
            return;
        }
        const style = document.createElement("style");
        style.id = STYLE_EL_ID;
        style.textContent = LEAKVEIL_STYLE_CSS;
        shadowStyleEls.set(root, style);
        injectedShadowStyles.add(style);
        withInternalMutation(() => {
            root.appendChild(style);
        });
        return;
    }
    if (leakveilStyleEl && leakveilStyleEl.isConnected) {
        withInternalMutation(() => {
            if (leakveilStyleEl.disabled)
                leakveilStyleEl.disabled = false;
            if (leakveilStyleEl.textContent !== LEAKVEIL_STYLE_CSS)
                leakveilStyleEl.textContent = LEAKVEIL_STYLE_CSS;
        });
        return;
    }
    const style = document.createElement("style");
    style.id = STYLE_EL_ID;
    const target = document.head || document.documentElement;
    if (!target)
        return;
    leakveilStyleEl = style;
    style.textContent = LEAKVEIL_STYLE_CSS;
    withInternalMutation(() => {
        target.appendChild(style);
    });
}
const MAX_PIXELATE_CANVASES = 300;
const PIXELATE_FRAME_BUDGET_MS = 10;
const MAX_INDIVIDUAL_SPANS_PER_NODE = 250;
let sharedMeasureCanvas = null;
let sharedMeasureCtx = null;
let lastMeasureFont = "";
let sharedCrushCanvas = null;
let sharedCrushCtx = null;
let deferredPixelateQueue = null;
let rafPixelateQueue = [];
let rafPixelateOffset = 0;
let rafPixelateId = null;
function shrinkScratchCanvases() {
    if (sharedCrushCanvas) {
        sharedCrushCanvas.width = 1;
        sharedCrushCanvas.height = 1;
    }
    if (sharedMeasureCanvas) {
        sharedMeasureCanvas.width = 1;
        sharedMeasureCanvas.height = 1;
        lastMeasureFont = "";
    }
}
function cancelRafPixelate() {
    rafPixelateQueue = [];
    rafPixelateOffset = 0;
    if (rafPixelateId !== null) {
        if (typeof cancelAnimationFrame === "function")
            cancelAnimationFrame(rafPixelateId);
        else
            clearTimeout(rafPixelateId);
        rafPixelateId = null;
    }
    shrinkScratchCanvases();
}
function scheduleRafPixelate(items) {
    if (!items || !items.length)
        return;
    for (const item of items)
        rafPixelateQueue.push(item);
    if (rafPixelateId !== null)
        return;
    const scheduleNext = (fn) => {
        if (typeof requestAnimationFrame === "function")
            rafPixelateId = requestAnimationFrame(fn);
        else
            rafPixelateId = setTimeout(fn, 16);
    };
    const run = () => {
        rafPixelateId = null;
        if (!isExtensionContextValid()) {
            teardownInvalidatedContext();
            return;
        }
        if (rafPixelateOffset >= rafPixelateQueue.length || !autoEnabled || currentMode !== "pixelate") {
            rafPixelateQueue = [];
            rafPixelateOffset = 0;
            shrinkScratchCanvases();
            return;
        }
        const deadline = nowMs() + PIXELATE_FRAME_BUDGET_MS;
        const styleCache = new Map();
        while (rafPixelateOffset < rafPixelateQueue.length) {
            const chunkEnd = Math.min(rafPixelateQueue.length, rafPixelateOffset + 16);
            for (let i = rafPixelateOffset; i < chunkEnd; i++) {
                const item = rafPixelateQueue[i];
                if (!item.span.isConnected || !ownedMaskSpans.has(item.span) || revealedMaskEls.has(item.span))
                    continue;
                const parent = item.span.parentElement;
                if (!styleCache.has(parent)) {
                    try {
                        styleCache.set(parent, readPixelateStyle(parent));
                    }
                    catch {
                        styleCache.set(parent, null);
                    }
                }
            }
            for (let i = rafPixelateOffset; i < chunkEnd; i++) {
                const item = rafPixelateQueue[i];
                if (!item.span.isConnected || !ownedMaskSpans.has(item.span) || revealedMaskEls.has(item.span))
                    continue;
                pixelateSpan(item.span, item.text, styleCache.get(item.span.parentElement));
            }
            rafPixelateOffset = chunkEnd;
            if (rafPixelateOffset < rafPixelateQueue.length && nowMs() >= deadline)
                break;
        }
        takeObserverRecords();
        if (rafPixelateOffset < rafPixelateQueue.length) {
            scheduleNext(run);
        }
        else {
            rafPixelateQueue = [];
            rafPixelateOffset = 0;
            shrinkScratchCanvases();
        }
    };
    scheduleNext(run);
}
function getMeasureCtx() {
    if (!sharedMeasureCtx) {
        const c = document.createElement("canvas");
        const ctx = c.getContext("2d");
        if (!ctx)
            return null;
        sharedMeasureCanvas = c;
        sharedMeasureCtx = ctx;
        lastMeasureFont = "";
    }
    return sharedMeasureCtx;
}
function getCrushTarget(smallW, smallH) {
    if (!sharedCrushCtx) {
        const c = document.createElement("canvas");
        c.width = smallW;
        c.height = smallH;
        const ctx = c.getContext("2d");
        if (!ctx)
            return null;
        sharedCrushCanvas = c;
        sharedCrushCtx = ctx;
    }
    else {
        if (sharedCrushCanvas.width < smallW)
            sharedCrushCanvas.width = smallW;
        if (sharedCrushCanvas.height < smallH)
            sharedCrushCanvas.height = smallH;
        sharedCrushCtx.clearRect(0, 0, sharedCrushCanvas.width, sharedCrushCanvas.height);
    }
    return { canvas: sharedCrushCanvas, ctx: sharedCrushCtx };
}
function readPixelateStyle(parent) {
    const cs = parent ? getComputedStyle(parent) : null;
    const parsedSize = cs ? parseFloat(cs.fontSize) : NaN;
    const fontSize = Number.isFinite(parsedSize) ? parsedSize : 14;
    const fontStyle = cs?.fontStyle || "normal";
    const fontWeight = cs?.fontWeight || "400";
    const fontFamily = cs?.fontFamily || "sans-serif";
    const direction = cs?.direction === "rtl" ? "rtl" : "ltr";
    const font = cs
        ? `${fontStyle} ${fontWeight} ${fontSize}px ${fontFamily}`
        : "14px sans-serif";
    const scaledFont = cs
        ? `${fontStyle} ${fontWeight} ${fontSize * 2}px ${fontFamily}`
        : "28px sans-serif";
    return {
        font,
        fontSize,
        scaledFont,
        direction,
        color: cs?.color || "#000",
        bgColor: cs && cs.backgroundColor && cs.backgroundColor !== "rgba(0, 0, 0, 0)"
            ? cs.backgroundColor
            : null,
    };
}
function pixelateSpan(span, text, precomputedStyle) {
    // Canvas can fail silently (getContext returns null in locked-down
    // environments). Never leave a pixelate span without its canvas or with
    // cleartext: fail closed to redacted solid text instead.
    const failClosed = () => {
        activePixelateSpans.delete(span);
        const redacted = solidMaskText(text);
        withInternalMutation(() => {
            span.textContent = redacted;
            span.classList.remove(modeClasses.pixelate);
            span.classList.add(CLS_MASK, modeClasses.solid);
        });
        spanModeMap.set(span, "solid");
        expectedMaskText.set(span, redacted);
        expectedMaskCanvas.delete(span);
    };
    if (/[\r\n]/.test(text) || precomputedStyle === null)
        return failClosed();
    if (!activePixelateSpans.has(span)) {
        if (activePixelateSpans.size >= MAX_PIXELATE_CANVASES) {
            for (const s of Array.from(activePixelateSpans)) {
                if (!s.isConnected || !ownedMaskSpans.has(s))
                    activePixelateSpans.delete(s);
            }
        }
        if (activePixelateSpans.size >= MAX_PIXELATE_CANVASES)
            return failClosed();
    }
    try {
        const st = precomputedStyle || readPixelateStyle(span.parentElement);
        const meas = getMeasureCtx();
        if (!meas)
            return failClosed();
        if (lastMeasureFont !== st.font) {
            meas.font = st.font;
            lastMeasureFont = st.font;
        }
        const w = Math.max(8, Math.ceil(meas.measureText(text).width));
        const h = Math.ceil(st.fontSize * 1.35);
        const scale = 2; // supersample for decent glyphs before crushing
        if (h <= 0 || w * scale > 16384 || h * scale > 16384 || (w * scale) * (h * scale) > 16_777_216)
            return failClosed();
        const c = document.createElement("canvas");
        c.width = w * scale;
        c.height = h * scale;
        const ctx = c.getContext("2d");
        if (!ctx)
            return failClosed();
        ctx.font = st.scaledFont;
        ctx.direction = st.direction === "rtl" ? "rtl" : "ltr";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        if (st.bgColor) {
            ctx.fillStyle = st.bgColor;
            ctx.fillRect(0, 0, c.width, c.height);
        }
        ctx.fillStyle = st.color;
        ctx.fillText(text, 0, c.height / 2);
        // crush down and back up = pixelation
        const block = Math.max(8, Math.round(st.fontSize * 0.55));
        const smallW = Math.max(2, Math.floor(w / block));
        const smallH = Math.max(2, Math.floor(h / block));
        const crush = getCrushTarget(smallW, smallH);
        if (!crush)
            return failClosed();
        crush.ctx.drawImage(c, 0, 0, c.width, c.height, 0, 0, smallW, smallH);
        ctx.imageSmoothingEnabled = false;
        ctx.clearRect(0, 0, c.width, c.height);
        ctx.drawImage(crush.canvas, 0, 0, smallW, smallH, 0, 0, c.width, c.height);
        crush.ctx.clearRect(0, 0, crush.canvas.width, crush.canvas.height);
        c.style.width = `${w}px`;
        c.style.height = `${h}px`;
        withInternalMutation(() => {
            span.classList.remove(modeClasses.solid);
            span.classList.add(CLS_MASK, modeClasses.pixelate);
            span.textContent = "";
            span.appendChild(c);
        });
        activePixelateSpans.add(span);
        spanModeMap.set(span, "pixelate");
        expectedMaskCanvas.set(span, c);
        expectedMaskText.delete(span);
    }
    catch {
        // fall back to solid if canvas fails
        failClosed();
    }
}
function flushDeferredPixelate(queue) {
    if (!queue.length)
        return;
    // Batch all computed style reads before DOM/canvas writes to avoid interleaved layout thrashing.
    const styleCache = new Map();
    for (const item of queue) {
        if (!item.span.isConnected || !ownedMaskSpans.has(item.span) || revealedMaskEls.has(item.span))
            continue;
        const parent = item.span.parentElement;
        if (!styleCache.has(parent)) {
            try {
                styleCache.set(parent, readPixelateStyle(parent));
            }
            catch {
                styleCache.set(parent, null);
            }
        }
    }
    for (const item of queue) {
        if (!item.span.isConnected || !ownedMaskSpans.has(item.span) || revealedMaskEls.has(item.span))
            continue;
        pixelateSpan(item.span, item.text, styleCache.get(item.span.parentElement));
    }
    shrinkScratchCanvases();
}
function maskNode(node, start, end, kind, mode, opts = {}) {
    const safeMode = hasOwn(modeClasses, mode) ? mode : "solid";
    const full = node.nodeValue || "";
    const matched = full.slice(start, end);
    let target;
    withInternalMutation(() => {
        target = start > 0 ? node.splitText(start) : node;
        if (end - start < (target.nodeValue || "").length)
            target.splitText(end - start);
    });
    const span = document.createElement("span");
    originalMaskText.set(span, matched);
    ownedMaskSpans.add(span);
    spanKindMap.set(span, kind);
    if (safeMode === "fake") {
        const fakeText = opts.fakeTextOverride !== undefined
            ? opts.fakeTextOverride
            : fakeValue(kind, matched);
        span.className = `${CLS_MASK} ${modeClasses.fake}`;
        span.textContent = fakeText;
        spanModeMap.set(span, "fake");
        expectedMaskText.set(span, fakeText);
    }
    else if (safeMode === "pixelate") {
        const placeholder = solidMaskText(matched);
        span.className = `${CLS_MASK} ${modeClasses.solid}`;
        span.textContent = placeholder;
        spanModeMap.set(span, "solid");
        expectedMaskText.set(span, placeholder);
        if (deferredPixelateQueue !== null) {
            withInternalMutation(() => {
                target.parentNode?.replaceChild(span, target);
            });
            deferredPixelateQueue.push({ span, text: matched });
        }
        else {
            withInternalMutation(() => {
                target.parentNode?.replaceChild(span, target);
            });
            pixelateSpan(span, matched);
        }
        return span;
    }
    else if (safeMode === "blur") {
        const redacted = blurMaskText(matched);
        span.className = `${CLS_MASK} ${modeClasses.blur}`;
        span.textContent = redacted;
        spanModeMap.set(span, "blur");
        expectedMaskText.set(span, redacted);
    }
    else {
        const redacted = solidMaskText(matched);
        span.className = `${CLS_MASK} ${modeClasses.solid}`;
        span.textContent = redacted;
        spanModeMap.set(span, "solid");
        expectedMaskText.set(span, redacted);
    }
    withInternalMutation(() => {
        target.parentNode?.replaceChild(span, target);
    });
    return span;
}
// -------------------------------------------------------------- scanning ----
// CODE stays scannable: developers record their editors.
const SKIP_TAGS = new Set([
    "SCRIPT",
    "STYLE",
    "NOSCRIPT",
    "HEAD",
    "TITLE",
    "TEXTAREA",
    "INPUT",
    "SELECT",
    "OPTION",
    "IFRAME",
    "CANVAS",
    "SVG",
    "MATH",
    "TEMPLATE",
    "NOEMBED",
    "NOFRAMES",
    "OBJECT",
]);
const INLINE_GROUP_TAGS = new Set([
    "TD", "TH", "P", "DIV", "LI", "DD", "BUTTON", "A", "CODE", "PRE",
    "H1", "H2", "H3", "H4", "H5", "H6", "LABEL", "DT", "FIGCAPTION",
    "CAPTION", "BLOCKQUOTE", "SUMMARY", "LEGEND", "ADDRESS", "SECTION", "ARTICLE",
]);
const INLINE_GROUP_SELECTOR = Array.from(INLINE_GROUP_TAGS).map((t) => t.toLowerCase()).join(", ");
const INLINE_PASSTHROUGH_TAGS = new Set([
    "SPAN", "B", "STRONG", "I", "EM", "U", "S", "MARK", "SMALL", "BIG",
    "SUB", "SUP", "FONT", "ABBR", "CITE", "TIME", "DATA", "Q", "KBD",
    "SAMP", "VAR", "BDI", "BDO", "WBR", "INS", "DEL",
]);
const READONLY_INPUT_TYPES = new Set(["", "text", "search", "email", "tel", "url", "number"]);
const PASSWORD_MASKABLE_INPUT_TYPES = new Set(["", "text", "email", "url", "search", "tel"]);
let patterns = [];
let currentMode = "solid";
let autoEnabled = false;
let sitePaused = false;
function hasSkippedTagAncestor(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
        if (SKIP_TAGS.has(upperTag(cur)))
            return true;
        cur = parentComposed(cur);
    }
    return false;
}
function isSkippedAncestor(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
        if (SKIP_TAGS.has(upperTag(cur)) || cur.isContentEditable)
            return true;
        cur = parentComposed(cur);
    }
    return false;
}
const SENSITIVE_TEXT_ATTRS = ["title", "alt", "placeholder", "aria-label"];
const SENSITIVE_ATTR_SET = new Set(["title", "alt", "placeholder", "aria-label", "href"]);
const NON_INLINE_CONTAINER_DISPLAYS = new Set(["flex", "inline-flex", "grid", "inline-grid"]);
const SEPARATE_CHILD_DISPLAYS = new Set([
    "inline-block", "table-cell", "flex", "inline-flex", "grid", "inline-grid",
    "block", "list-item", "table-row", "table",
]);
const CONNECTOR_END_RE = /[@._\-+:/]$/;
function hasCustomStyles(rootNode) {
    if (!rootNode)
        return false;
    if (rootNode instanceof ShadowRoot) {
        const ownSheet = shadowStyleEls.get(rootNode)?.sheet;
        const sheetCount = rootNode.styleSheets ? rootNode.styleSheets.length : 0;
        if (sheetCount > (ownSheet ? 1 : 0))
            return true;
        return Boolean(rootNode.adoptedStyleSheets && rootNode.adoptedStyleSheets.length > 0);
    }
    const doc = rootNode.nodeType === 9 ? rootNode : rootNode.ownerDocument;
    if (!doc)
        return false;
    const ownSheet = leakveilStyleEl?.sheet;
    const sheetCount = doc.styleSheets ? doc.styleSheets.length : 0;
    if (sheetCount > (ownSheet ? 1 : 0))
        return true;
    return Boolean(doc.adoptedStyleSheets && doc.adoptedStyleSheets.length > 0);
}
function getDisplaySafe(el, useComputed = true) {
    try {
        const inlineDisp = el.style?.display;
        if (inlineDisp)
            return inlineDisp;
        if (!useComputed)
            return "";
        return (typeof getComputedStyle === "function" ? getComputedStyle(el)?.display : "") || "";
    }
    catch {
        return "";
    }
}
function isSkippedForAttrs(el) {
    if (!el || el.nodeType !== 1)
        return true;
    if (el === panicOverlayEl || el === leakveilStyleEl || injectedShadowStyles.has(el) ||
        ownedMaskSpans.has(el) || ownedClickBlurEls.has(el) || ownedManualBlurEls.has(el) ||
        el.isContentEditable) {
        return true;
    }
    const tag = upperTag(el);
    if (SKIP_TAGS.has(tag) && tag !== "INPUT" && tag !== "TEXTAREA")
        return true;
    const anc = parentComposed(el);
    return anc ? isSkippedAncestor(anc) : false;
}
function redactAttrText(rawVal) {
    const clean = findHits(rawVal);
    if (!clean.length)
        return null;
    const parts = [];
    let cursor = 0;
    for (const h of clean) {
        if (h.s > cursor)
            parts.push(rawVal.slice(cursor, h.s));
        const matched = rawVal.slice(h.s, h.e);
        parts.push(currentMode === "fake" ? fakeValue(h.kind, matched) : solidMaskText(matched));
        cursor = h.e;
    }
    if (cursor < rawVal.length)
        parts.push(rawVal.slice(cursor));
    return parts.join("");
}
function deleteSavedAttr(el, attr) {
    const origMap = originalAttrValues.get(el);
    if (origMap) {
        origMap.delete(attr);
        if (origMap.size === 0) {
            originalAttrValues.delete(el);
            ownedAttrEls.delete(el);
        }
    }
    const expMap = expectedAttrValues.get(el);
    if (expMap) {
        expMap.delete(attr);
        if (expMap.size === 0)
            expectedAttrValues.delete(el);
    }
}
function setSavedAttr(el, attr, origVal, redactedVal) {
    let origMap = originalAttrValues.get(el);
    if (!origMap) {
        origMap = new Map();
        originalAttrValues.set(el, origMap);
    }
    let expMap = expectedAttrValues.get(el);
    if (!expMap) {
        expMap = new Map();
        expectedAttrValues.set(el, expMap);
    }
    origMap.set(attr, origVal);
    expMap.set(attr, redactedVal);
    ownedAttrEls.add(el);
    withInternalMutation(() => {
        el.setAttribute(attr, redactedVal);
    });
}
function extractMailtoTarget(href) {
    const trimmed = String(href || "").trim();
    if (!/^mailto:/i.test(trimmed))
        return "";
    const rawAddr = trimmed.slice(7).split(/[?#]/, 1)[0];
    try {
        return decodeURIComponent(rawAddr);
    }
    catch {
        return rawAddr;
    }
}
function scanElementAttributes(el) {
    if (!autoEnabled || patterns.length === 0 || !el || el.nodeType !== 1 || !el.isConnected)
        return 0;
    if (!el.hasAttributes?.() || revealedAttrEls.has(el) || revealedMaskEls.has(el) || isSkippedForAttrs(el))
        return 0;
    let changed = 0;
    const hadOwned = ownedAttrEls.has(el);
    for (const attr of SENSITIVE_TEXT_ATTRS) {
        const cur = el.getAttribute(attr);
        if (cur == null || !cur.trim()) {
            if (hadOwned)
                deleteSavedAttr(el, attr);
            continue;
        }
        if (hadOwned && expectedAttrValues.get(el)?.get(attr) === cur)
            continue;
        const redacted = redactAttrText(cur);
        if (redacted !== null && redacted !== cur) {
            setSavedAttr(el, attr, cur, redacted);
            changed++;
        }
        else if (hadOwned) {
            deleteSavedAttr(el, attr);
        }
    }
    if (upperTag(el) === "A" && patterns.some((p) => p.kind === "email")) {
        const curHref = el.getAttribute("href");
        if (curHref == null || !curHref.trim()) {
            if (hadOwned)
                deleteSavedAttr(el, "href");
        }
        else if (!hadOwned || expectedAttrValues.get(el)?.get("href") !== curHref) {
            const addr = extractMailtoTarget(curHref);
            if (addr && findHits(addr).some((h) => h.kind === "email")) {
                setSavedAttr(el, "href", curHref, "mailto:redacted@invalid");
                changed++;
            }
            else if (hadOwned) {
                deleteSavedAttr(el, "href");
            }
        }
    }
    return changed;
}
function temporarilyRestoreAttrs(el) {
    if (!el || !ownedAttrEls.has(el))
        return false;
    const origMap = originalAttrValues.get(el);
    if (!origMap || origMap.size === 0)
        return false;
    const expMap = expectedAttrValues.get(el);
    revealedAttrEls.add(el);
    withInternalMutation(() => {
        for (const [attr, origVal] of origMap.entries()) {
            if (!expMap || el.getAttribute(attr) === expMap.get(attr)) {
                el.setAttribute(attr, origVal);
            }
        }
    });
    return true;
}
function reapplyRedactedAttrs(el) {
    revealedAttrEls.delete(el);
    if (!el || !el.isConnected || !ownedAttrEls.has(el))
        return false;
    const origMap = originalAttrValues.get(el);
    const expMap = expectedAttrValues.get(el);
    if (!origMap || origMap.size === 0) {
        ownedAttrEls.delete(el);
        return false;
    }
    const emailOn = patterns.some((p) => p.kind === "email");
    for (const [attr, origVal] of Array.from(origMap.entries())) {
        let nextRedacted = null;
        if (attr === "href") {
            const addr = extractMailtoTarget(origVal);
            if (emailOn && addr && findHits(addr).some((h) => h.kind === "email"))
                nextRedacted = "mailto:redacted@invalid";
        }
        else {
            nextRedacted = redactAttrText(origVal);
        }
        if (nextRedacted !== null && nextRedacted !== origVal) {
            if (expMap)
                expMap.set(attr, nextRedacted);
            withInternalMutation(() => {
                el.setAttribute(attr, nextRedacted);
            });
        }
        else {
            deleteSavedAttr(el, attr);
        }
    }
    return true;
}
function restoreAttributesIn(root, { keepRevealed = false } = {}) {
    const emailOn = patterns.some((p) => p.kind === "email");
    for (const el of Array.from(ownedAttrEls)) {
        if (!isElementInRoot(el, root))
            continue;
        const origMap = originalAttrValues.get(el);
        const expMap = expectedAttrValues.get(el);
        if (keepRevealed && (revealedAttrEls.has(el) || revealedMaskEls.has(el)) && origMap) {
            let stillMatches = false;
            for (const [attr, origVal] of origMap.entries()) {
                if (attr === "href") {
                    const addr = extractMailtoTarget(origVal);
                    if (emailOn && addr && findHits(addr).some((h) => h.kind === "email")) {
                        stillMatches = true;
                        break;
                    }
                }
                else if (findHits(origVal).length > 0) {
                    stillMatches = true;
                    break;
                }
            }
            if (stillMatches)
                continue;
        }
        if (origMap) {
            withInternalMutation(() => {
                for (const [attr, origVal] of origMap.entries()) {
                    if (!expMap || el.getAttribute(attr) === expMap.get(attr)) {
                        el.setAttribute(attr, origVal);
                    }
                }
            });
        }
        ownedAttrEls.delete(el);
        originalAttrValues.delete(el);
        expectedAttrValues.delete(el);
        revealedAttrEls.delete(el);
    }
}
function buildCollapsedMaskPayload(text, mode) {
    const clean = findHits(text);
    const effectiveMode = mode === "fake" ? "fake" : (mode === "blur" ? "blur" : "solid");
    if (!clean.length) {
        return {
            effectiveMode,
            redactedFull: effectiveMode === "blur" ? blurMaskText(text) : solidMaskText(text),
            hitCount: 1,
            firstKind: "custom",
        };
    }
    const parts = [];
    let cursor = 0;
    for (const h of clean) {
        if (h.s > cursor)
            parts.push(text.slice(cursor, h.s));
        const matched = text.slice(h.s, h.e);
        if (effectiveMode === "fake")
            parts.push(fakeValue(h.kind, matched));
        else if (effectiveMode === "blur")
            parts.push(blurMaskText(matched));
        else
            parts.push(solidMaskText(matched));
        cursor = h.e;
    }
    if (cursor < text.length)
        parts.push(text.slice(cursor));
    return {
        effectiveMode,
        redactedFull: parts.join(""),
        hitCount: clean.length,
        firstKind: clean[0].kind,
    };
}
function discoverShadowRootsIn(root, { deadline = Infinity, out = null } = {}) {
    if (!root || !isExtensionContextValid())
        return [];
    const doc = root instanceof Document ? root : root.ownerDocument;
    if (!doc)
        return [];
    const newlyFound = [];
    const queue = [root];
    let steps = 0;
    while (queue.length) {
        const curRoot = queue.shift();
        const visit = (sr) => {
            const isNew = !observedRoots.has(sr);
            injectStyles(sr);
            attachObserver(sr);
            if (out)
                out.push(sr);
            if (isNew)
                newlyFound.push(sr);
            queue.push(sr);
        };
        if (curRoot.nodeType === Node.ELEMENT_NODE && curRoot.shadowRoot)
            visit(curRoot.shadowRoot);
        const elWalker = doc.createTreeWalker(curRoot, NodeFilter.SHOW_ELEMENT);
        let el;
        while ((el = elWalker.nextNode())) {
            if (el.shadowRoot)
                visit(el.shadowRoot);
            if (deadline !== Infinity && (++steps & 31) === 0 && nowMs() >= deadline)
                return newlyFound;
        }
    }
    return newlyFound;
}
function collectShadowRoots(root, out, newlyFound = null) {
    const found = discoverShadowRootsIn(root, { out });
    if (newlyFound) {
        for (const sr of found)
            newlyFound.push(sr);
    }
}
function textNodesIn(root, out) {
    const doc = root instanceof Document ? root : root.ownerDocument;
    if (!doc)
        return;
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(n) {
            const t = n;
            if (!t.nodeValue || !t.nodeValue.trim())
                return NodeFilter.FILTER_REJECT;
            const p = t.parentNode;
            const el = t.parentElement || (p && p.nodeType === 11 ? p.host : null);
            if (!el)
                return NodeFilter.FILTER_REJECT;
            if (t.parentElement && closestOwnedComposed(t.parentElement, isOwnedProtected))
                return NodeFilter.FILTER_REJECT;
            if (p && p.nodeType === 11 && closestOwnedComposed(el, isOwnedProtected))
                return NodeFilter.FILTER_REJECT;
            if (isSkippedAncestor(el))
                return NodeFilter.FILTER_REJECT;
            return NodeFilter.FILTER_ACCEPT;
        },
    });
    let n;
    while ((n = walker.nextNode()))
        out.push(n);
}
function findHits(text) {
    const KIND_PRIORITY = { apiKey: 6, card: 5, email: 4, phone: 3, ip: 2, custom: 1 };
    const prep = prepareScanText(text);
    const scanText = prep.text;
    const hits = [];
    for (const p of patterns) {
        try {
            if (p.requiresChar && !scanText.includes(p.requiresChar))
                continue;
            if (p.requiresSubstring && !scanText.includes(p.requiresSubstring))
                continue;
            if (p.requiresAnyChar && !p.requiresAnyChar.some((ch) => scanText.includes(ch)))
                continue;
            if (p.requiresRegex && !p.requiresRegex.test(scanText))
                continue;
            if (typeof p.match === "function") {
                p.match(scanText, (s, e) => {
                    hits.push({ s, e, ms: s, me: e, kind: p.kind });
                });
                continue;
            }
            p.regex.lastIndex = 0;
            let m;
            let zeroWidthGuard = 0;
            while ((m = p.regex.exec(scanText))) {
                if (!m[0]) {
                    if (++zeroWidthGuard > 100)
                        break;
                    p.regex.lastIndex++;
                    continue;
                }
                const hasValueGroup = typeof p.valueGroup === "number";
                const val = hasValueGroup ? m[p.valueGroup] : m[0];
                if (!val) {
                    if (m.index === p.regex.lastIndex)
                        p.regex.lastIndex++;
                    continue;
                }
                const prefixLen = (typeof p.prefixGroup === "number" && m[p.prefixGroup])
                    ? m[p.prefixGroup].length
                    : 0;
                const start = m.index + (hasValueGroup ? prefixLen : 0);
                const end = start + val.length;
                const ms = hasValueGroup ? m.index : start;
                const me = hasValueGroup ? m.index + m[0].length : end;
                if (!p.validator || p.validator(val, m, scanText)) {
                    hits.push({ s: start, e: end, ms, me, kind: p.kind });
                }
                else if (p.rewindOnReject) {
                    let next = m.index + 1;
                    if (/[A-Za-z0-9_]/.test(scanText[m.index])) {
                        while (next < scanText.length && /[A-Za-z0-9_]/.test(scanText[next]))
                            next++;
                    }
                    if (next < p.regex.lastIndex)
                        p.regex.lastIndex = next;
                }
                if (m.index === p.regex.lastIndex)
                    p.regex.lastIndex++;
            }
        }
        catch {
            /* isolate pattern engine error so remaining detectors continue working */
        }
    }
    if (!hits.length)
        return hits;
    const prio = (k) => KIND_PRIORITY[k] || 0;
    const mergeHits = (list) => {
        list.sort((a, b) => a.s - b.s || b.e - a.e || prio(b.kind) - prio(a.kind));
        const out = [];
        let lastEnd = -1;
        for (const h of list) {
            if (h.s >= lastEnd) {
                out.push(h);
                lastEnd = h.e;
            }
            else {
                const last = out[out.length - 1];
                if (h.e > lastEnd) {
                    last.e = h.e;
                    lastEnd = h.e;
                    last.ms = Math.min(last.ms, h.ms);
                    last.me = Math.max(last.me, h.me);
                    if (prio(h.kind) > prio(last.kind))
                        last.kind = h.kind;
                }
                else if (h.s === last.s && h.e === last.e) {
                    last.ms = Math.min(last.ms, h.ms);
                    last.me = Math.max(last.me, h.me);
                    if (prio(h.kind) > prio(last.kind))
                        last.kind = h.kind;
                }
            }
        }
        return out;
    };
    let clean = mergeHits(hits);
    if (prep.startMap && prep.endMap && prep.startMap.length > 0) {
        const sMap = prep.startMap;
        const eMap = prep.endMap;
        const maxIdx = sMap.length - 1;
        for (const h of clean) {
            const rs = sMap[Math.min(h.s, maxIdx)];
            const re = eMap[Math.min(Math.max(h.e - 1, h.s), maxIdx)];
            const rms = sMap[Math.min(h.ms, maxIdx)];
            const rme = eMap[Math.min(Math.max(h.me - 1, h.ms), maxIdx)];
            h.s = rs;
            h.e = re;
            h.ms = Math.min(rms, rs);
            h.me = Math.max(rme, re);
        }
        clean = mergeHits(clean);
    }
    return clean;
}
function maskTextNodeMatches(node) {
    const text = node.nodeValue || "";
    const clean = findHits(text);
    if (!clean.length || !node.isConnected)
        return 0;
    if (clean.length > MAX_INDIVIDUAL_SPANS_PER_NODE) {
        const { effectiveMode, redactedFull, hitCount, firstKind } = buildCollapsedMaskPayload(text, currentMode);
        const span = document.createElement("span");
        span.className = `${CLS_MASK} ${modeClasses[effectiveMode]}`;
        span.textContent = redactedFull;
        originalMaskText.set(span, text);
        ownedMaskSpans.add(span);
        collapsedMaskSpans.add(span);
        spanKindMap.set(span, firstKind);
        spanModeMap.set(span, effectiveMode);
        spanHitCountMap.set(span, hitCount);
        expectedMaskText.set(span, redactedFull);
        try {
            withInternalMutation(() => {
                node.parentNode?.replaceChild(span, node);
            });
            return hitCount;
        }
        catch {
            ownedMaskSpans.delete(span);
            return 0;
        }
    }
    let count = 0;
    for (let i = clean.length - 1; i >= 0; i--) {
        try {
            maskNode(node, clean[i].s, clean[i].e, clean[i].kind, currentMode);
            count++;
        }
        catch {
            /* node changed under us; skip */
        }
    }
    return count;
}
function collectInlineRuns(container) {
    if (!container || container.childNodes.length === 0 ||
        (container.childNodes.length === 1 && container.firstChild.nodeType === Node.TEXT_NODE)) {
        return [];
    }
    let hasInlineCandidate = false;
    for (let c = container.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === Node.TEXT_NODE) {
            if (c.nodeValue && c.nodeValue.trim()) {
                hasInlineCandidate = true;
                break;
            }
        }
        else if (c.nodeType === Node.ELEMENT_NODE && INLINE_PASSTHROUGH_TAGS.has(upperTag(c))) {
            hasInlineCandidate = true;
            break;
        }
    }
    if (!hasInlineCandidate)
        return [];
    const runs = [];
    let cur = [];
    const flush = () => {
        if (cur.length >= 2)
            runs.push(cur);
        cur = [];
    };
    const pushTextSlices = (tn) => {
        const val = tn.nodeValue || "";
        if (!val)
            return;
        let start = 0;
        while (start < val.length) {
            const nl = val.indexOf("\n", start);
            if (nl < 0) {
                cur.push({ node: tn, sliceStart: start, sliceEnd: val.length });
                break;
            }
            if (nl > start)
                cur.push({ node: tn, sliceStart: start, sliceEnd: nl });
            flush();
            start = nl + 1;
        }
    };
    const useComputed = hasCustomStyles(container.getRootNode?.() || container);
    const displayCache = new Map();
    const cachedDisplay = (el) => {
        let d = displayCache.get(el);
        if (d === undefined) {
            d = getDisplaySafe(el, useComputed);
            displayCache.set(el, d);
        }
        return d;
    };
    const walk = (node) => {
        const splitSiblings = node.nodeType === Node.ELEMENT_NODE &&
            node.childElementCount > 1 &&
            NON_INLINE_CONTAINER_DISPLAYS.has(cachedDisplay(node));
        for (const child of node.childNodes) {
            if (splitSiblings)
                flush();
            if (child.nodeType === Node.TEXT_NODE) {
                pushTextSlices(child);
            }
            else if (child.nodeType === Node.ELEMENT_NODE) {
                const tag = upperTag(child);
                if (SKIP_TAGS.has(tag) ||
                    child.isContentEditable ||
                    child.shadowRoot ||
                    isOwnedProtected(child) ||
                    revealedMaskEls.has(child) ||
                    !INLINE_PASSTHROUGH_TAGS.has(tag)) {
                    flush();
                }
                else if (SEPARATE_CHILD_DISPLAYS.has(cachedDisplay(child))) {
                    flush();
                    walk(child);
                    flush();
                }
                else {
                    walk(child);
                }
            }
            if (splitSiblings)
                flush();
        }
    };
    walk(container);
    flush();
    return runs;
}
function findOverlappingRange(segs, rs, re) {
    if (rs >= re || !segs.length)
        return { startIdx: 0, endIdx: -1, count: 0 };
    let lo = 0;
    let hi = segs.length - 1;
    let first = segs.length;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (segs[mid].end > rs) {
            first = mid;
            hi = mid - 1;
        }
        else {
            lo = mid + 1;
        }
    }
    let last = first - 1;
    while (last + 1 < segs.length && segs[last + 1].start < re) {
        last++;
    }
    const count = last >= first ? last - first + 1 : 0;
    return { startIdx: first, endIdx: last, count };
}
function replaceWithMergedText(el, text) {
    const parent = el.parentNode;
    if (!parent)
        return;
    const prev = el.previousSibling;
    const next = el.nextSibling;
    withInternalMutation(() => {
        if (prev && prev.nodeType === Node.TEXT_NODE) {
            let combined = (prev.nodeValue || "") + text;
            if (next && next.nodeType === Node.TEXT_NODE) {
                combined += (next.nodeValue || "");
                parent.removeChild(next);
            }
            prev.nodeValue = combined;
            parent.removeChild(el);
        }
        else if (next && next.nodeType === Node.TEXT_NODE) {
            next.nodeValue = text + (next.nodeValue || "");
            parent.removeChild(el);
        }
        else {
            el.replaceWith(document.createTextNode(text));
        }
    });
}
function stripAutoMaskFromElement(el, keepManualClick = true) {
    const meta = revealedMeta.get(el);
    const hasManual = keepManualClick && (ownedManualBlurEls.has(el) || Boolean(meta?.hadManual));
    const hasClick = keepManualClick && (ownedClickBlurEls.has(el) || Boolean(meta?.hadClick));
    ownedMaskSpans.delete(el);
    ownedSplitSpans.delete(el);
    activePixelateSpans.delete(el);
    expectedMaskText.delete(el);
    expectedMaskCanvas.delete(el);
    spanKindMap.delete(el);
    spanModeMap.delete(el);
    spanHitCountMap.delete(el);
    clearProtectedStyleProps(el, true);
    if (hasManual || hasClick) {
        const orig = originalMaskText.get(el);
        withInternalMutation(() => {
            el.classList.remove(CLS_MASK, ...ALL_MODE_CLASSES);
            if (hasManual) {
                el.classList.add(CLS_MANUALBLUR);
                ownedManualBlurEls.add(el);
            }
            if (hasClick) {
                el.classList.add(CLS_CLICKBLUR);
                ownedClickBlurEls.add(el);
            }
            if (orig !== undefined)
                el.textContent = orig;
        });
        originalMaskText.delete(el);
        maskGroups.delete(el);
        revealedMeta.delete(el);
        revealedMaskEls.delete(el);
        return;
    }
    const parent = el.parentNode;
    if (!parent)
        return;
    const original = originalMaskText.get(el);
    originalMaskText.delete(el);
    maskGroups.delete(el);
    revealedMeta.delete(el);
    revealedMaskEls.delete(el);
    if (original !== undefined) {
        replaceWithMergedText(el, original);
    }
    else {
        withInternalMutation(() => {
            while (el.firstChild)
                parent.insertBefore(el.firstChild, el);
            parent.removeChild(el);
        });
    }
}
function unwrapBrokenSplitGroups(container) {
    if (ownedSplitSpans.size === 0)
        return;
    const seenGroups = new Set();
    for (const el of Array.from(ownedSplitSpans)) {
        if (!isElementInRoot(el, container))
            continue;
        const grp = maskGroups.get(el);
        if (!grp) {
            ownedSplitSpans.delete(el);
            continue;
        }
        if (seenGroups.has(grp))
            continue;
        seenGroups.add(grp);
        if (grp.every((m) => m.isConnected))
            continue;
        for (const m of grp) {
            maskGroups.delete(m);
            ownedSplitSpans.delete(m);
            if (!m.isConnected || revealedMaskEls.has(m))
                continue;
            stripAutoMaskFromElement(m, true);
        }
    }
}
function scanInlineContainer(container) {
    if (!container)
        return 0;
    const isShadow = container.nodeType === 11;
    const connected = isShadow ? Boolean(container.host?.isConnected) : container.isConnected;
    if (!connected)
        return 0;
    if (isShadow
        ? (isSkippedAncestor(container.host) || closestOwnedComposed(container.host, isOwnedProtected))
        : (isSkippedAncestor(container) || closestOwnedComposed(container, isOwnedProtected))) {
        return 0;
    }
    unwrapBrokenSplitGroups(container);
    const runs = collectInlineRuns(container);
    if (!runs.length)
        return 0;
    let count = 0;
    for (let r = runs.length - 1; r >= 0; r--) {
        const run = runs[r];
        let offset = 0;
        const segs = [];
        let concat = "";
        for (const entry of run) {
            const fullVal = entry.node.nodeValue || "";
            const sliceVal = fullVal.slice(entry.sliceStart, entry.sliceEnd);
            if (!sliceVal)
                continue;
            segs.push({
                node: entry.node,
                sliceStart: entry.sliceStart,
                start: offset,
                end: offset + sliceVal.length,
            });
            concat += sliceVal;
            offset += sliceVal.length;
        }
        if (segs.length < 2 || !concat.trim())
            continue;
        const clean = findHits(concat);
        if (!clean.length)
            continue;
        for (let i = clean.length - 1; i >= 0; i--) {
            const h = clean[i];
            const matchStart = h.ms ?? h.s;
            const matchEnd = h.me ?? h.e;
            const matchRange = findOverlappingRange(segs, matchStart, matchEnd);
            if (matchRange.count < 2)
                continue;
            let valRange = findOverlappingRange(segs, h.s, h.e);
            if (valRange.count < 1)
                continue;
            let effectiveStart = h.s;
            let startSeg = valRange.startIdx;
            const endSeg = valRange.endIdx;
            while (startSeg < endSeg) {
                const segText = concat.slice(segs[startSeg].start, segs[startSeg].end);
                if (CONNECTOR_END_RE.test(segText))
                    break;
                const nextStart = segs[startSeg + 1].start;
                const tail = concat.slice(nextStart, h.e);
                const subHits = findHits(tail);
                const standalone = subHits.find((sh) =>
                    sh.kind === h.kind &&
                    tail.slice(0, sh.s).trim() === "" &&
                    nextStart + sh.e === h.e);
                if (!standalone)
                    break;
                effectiveStart = nextStart + standalone.s;
                startSeg++;
            }
            if (effectiveStart !== h.s) {
                valRange = findOverlappingRange(segs, effectiveStart, h.e);
                if (valRange.count < 1)
                    continue;
            }
            const fakeFull = currentMode === "fake" ? fakeValue(h.kind, concat.slice(effectiveStart, h.e)) : undefined;
            const groupSpans = [];
            for (let k = valRange.endIdx; k >= valRange.startIdx; k--) {
                const seg = segs[k];
                if (!seg.node.isConnected)
                    continue;
                const localStart = Math.max(0, effectiveStart - seg.start);
                const localEnd = Math.min(seg.end - seg.start, h.e - seg.start);
                if (localStart >= localEnd)
                    continue;
                try {
                    const sp = maskNode(seg.node, seg.sliceStart + localStart, seg.sliceStart + localEnd, h.kind, currentMode, {
                        fakeTextOverride: currentMode === "fake" ? (k === valRange.startIdx ? fakeFull : "") : undefined,
                    });
                    if (sp)
                        groupSpans.unshift(sp);
                }
                catch {
                    /* node changed under us; skip */
                }
            }
            if (groupSpans.length > 1) {
                for (const sp of groupSpans) {
                    maskGroups.set(sp, groupSpans);
                    ownedSplitSpans.add(sp);
                }
                count++;
            }
            else if (groupSpans.length === 1) {
                count++;
            }
        }
    }
    return count;
}
function isEligibleReadonlyInput(el) {
    const tag = upperTag(el);
    if (tag === "INPUT" && (el.readOnly || el.disabled)) {
        const t = (el.type || "").toLowerCase();
        if (READONLY_INPUT_TYPES.has(t))
            return true;
        if (t === "password" && savedInputType.has(el))
            return true;
    }
    return tag === "TEXTAREA" && (el.readOnly || el.disabled);
}
function applyInputA11yHide(inp) {
    if (!inp || inp.nodeType !== 1)
        return;
    if (!savedAriaHidden.has(inp)) {
        savedAriaHidden.set(inp, inp.hasAttribute("aria-hidden") ? inp.getAttribute("aria-hidden") : null);
    }
    if (inp.getAttribute("aria-hidden") !== "true") {
        withInternalMutation(() => {
            inp.setAttribute("aria-hidden", "true");
        });
    }
    try {
        const rootNode = inp.getRootNode?.();
        const active = rootNode && "activeElement" in rootNode ? rootNode.activeElement : document.activeElement;
        if (active === inp && typeof inp.blur === "function")
            inp.blur();
    }
    catch {
        /* ignore */
    }
}
function restoreInputA11yHide(inp) {
    if (!inp || !savedAriaHidden.has(inp))
        return;
    const prev = savedAriaHidden.get(inp);
    savedAriaHidden.delete(inp);
    withInternalMutation(() => {
        if (prev === null)
            inp.removeAttribute("aria-hidden");
        else
            inp.setAttribute("aria-hidden", prev);
    });
}
function applyInputTypeMask(inp) {
    if (!inp || inp.nodeType !== 1 || upperTag(inp) !== "INPUT")
        return false;
    if (!savedInputType.has(inp)) {
        const t = (inp.type || "").toLowerCase();
        if (!PASSWORD_MASKABLE_INPUT_TYPES.has(t))
            return false;
        savedInputType.set(inp, inp.hasAttribute("type") ? inp.getAttribute("type") : null);
    }
    if ((inp.type || "").toLowerCase() !== "password") {
        withInternalMutation(() => {
            inp.type = "password";
        });
        return true;
    }
    return false;
}
function restoreInputTypeMask(inp) {
    if (!inp || !savedInputType.has(inp))
        return;
    const prev = savedInputType.get(inp);
    savedInputType.delete(inp);
    if ((inp.type || "").toLowerCase() !== "password")
        return;
    withInternalMutation(() => {
        if (prev === null)
            inp.removeAttribute("type");
        else
            inp.setAttribute("type", prev);
    });
}
function unmaskReadonlyInput(inp) {
    ownedReadonlyInputs.delete(inp);
    spanKindMap.delete(inp);
    spanModeMap.delete(inp);
    clearProtectedStyleProps(inp, true);
    restoreInputA11yHide(inp);
    restoreInputTypeMask(inp);
    withInternalMutation(() => {
        inp.classList.remove(CLS_MASK, ...ALL_MODE_CLASSES);
    });
    if (!ownedClickBlurEls.has(inp) && !ownedManualBlurEls.has(inp)) {
        revealedMaskEls.delete(inp);
        revealedMeta.delete(inp);
    }
}
function scanSingleProtectedInput(inp) {
    if (!inp || !inp.isConnected) {
        if (inp && ownedReadonlyInputs.has(inp))
            unmaskReadonlyInput(inp);
        return 0;
    }
    const anc = parentComposed(inp);
    if (hasSkippedTagAncestor(anc)) {
        if (ownedReadonlyInputs.has(inp)) {
            unmaskReadonlyInput(inp);
            return 1;
        }
        return 0;
    }
    const val = inp.value || "";
    const hits = val.trim() ? findHits(val) : [];
    if (ownedReadonlyInputs.has(inp)) {
        if (!isEligibleReadonlyInput(inp) || !hits.length) {
            unmaskReadonlyInput(inp);
            return 1;
        }
        const targetMode = currentMode === "solid" ? "solid" : "blur";
        const modeCls = modeClasses[targetMode];
        if (revealedMaskEls.has(inp)) {
            const meta = revealedMeta.get(inp);
            if (meta && meta.revealedValue !== undefined && val !== meta.revealedValue) {
                revealedMaskEls.delete(inp);
                revealedMeta.delete(inp);
                withInternalMutation(() => {
                    inp.classList.remove(...ALL_MODE_CLASSES);
                    inp.classList.add(CLS_MASK, modeCls);
                    if (meta.hadManual) {
                        inp.classList.add(CLS_MANUALBLUR);
                        ownedManualBlurEls.add(inp);
                    }
                    if (meta.hadClick) {
                        inp.classList.add(CLS_CLICKBLUR);
                        ownedClickBlurEls.add(inp);
                    }
                });
                applyInputA11yHide(inp);
                applyInputTypeMask(inp);
                spanKindMap.set(inp, hits[0].kind);
                spanModeMap.set(inp, targetMode);
                return 1;
            }
            return 0;
        }
        applyInputA11yHide(inp);
        applyInputTypeMask(inp);
        spanKindMap.set(inp, hits[0].kind);
        spanModeMap.set(inp, targetMode);
        if (!inp.classList.contains(CLS_MASK) || !inp.classList.contains(modeCls)) {
            withInternalMutation(() => {
                inp.classList.remove(...ALL_MODE_CLASSES);
                inp.classList.add(CLS_MASK, modeCls);
            });
        }
        return 0;
    }
    if (inp.isContentEditable || isSkippedAncestor(anc))
        return 0;
    if (!isEligibleReadonlyInput(inp) || isOwnedProtected(inp) || revealedMaskEls.has(inp))
        return 0;
    if (!hits.length)
        return 0;
    const targetMode = currentMode === "solid" ? "solid" : "blur";
    const modeCls = modeClasses[targetMode];
    withInternalMutation(() => {
        inp.classList.add(CLS_MASK, modeCls);
    });
    applyInputA11yHide(inp);
    applyInputTypeMask(inp);
    ownedReadonlyInputs.add(inp);
    spanKindMap.set(inp, hits[0].kind);
    spanModeMap.set(inp, targetMode);
    return 1;
}
function scanReadonlyInputs(root) {
    const candidates = new Set();
    const consider = (el) => {
        if (isEligibleReadonlyInput(el) || ownedReadonlyInputs.has(el)) {
            candidates.add(el);
        }
    };
    if (root.nodeType === Node.ELEMENT_NODE)
        consider(root);
    root.querySelectorAll?.("input[readonly], input[disabled], textarea[readonly], textarea[disabled]").forEach((el) => consider(el));
    for (const el of ownedReadonlyInputs) {
        if (isElementInRoot(el, root))
            candidates.add(el);
    }
    let count = 0;
    for (const inp of candidates)
        count += scanSingleProtectedInput(inp);
    return count;
}
function hasSkippedOptionAncestor(opt) {
    let cur = parentComposed(opt);
    while (cur && cur.nodeType === 1) {
        const tag = upperTag(cur);
        if (tag !== "SELECT" && tag !== "OPTGROUP" &&
            (SKIP_TAGS.has(tag) || cur.isContentEditable || isOwnedProtected(cur))) {
            return true;
        }
        cur = parentComposed(cur);
    }
    return false;
}
function redactOptionText(rawVal, clean) {
    const parts = [];
    let cursor = 0;
    for (const h of clean) {
        if (h.s > cursor)
            parts.push(rawVal.slice(cursor, h.s));
        const matched = rawVal.slice(h.s, h.e);
        if (currentMode === "fake")
            parts.push(fakeValue(h.kind, matched));
        else if (currentMode === "blur")
            parts.push(blurMaskText(matched));
        else
            parts.push(solidMaskText(matched));
        cursor = h.e;
    }
    if (cursor < rawVal.length)
        parts.push(rawVal.slice(cursor));
    return parts.join("");
}
function unmaskOption(opt) {
    const orig = originalOptionText.get(opt);
    const exp = expectedOptionText.get(opt);
    ownedOptionEls.delete(opt);
    originalOptionText.delete(opt);
    expectedOptionText.delete(opt);
    withInternalMutation(() => {
        if (orig !== undefined && (exp === undefined || opt.textContent === exp)) {
            opt.textContent = orig;
        }
    });
}
function restoreOptionsIn(root) {
    for (const opt of Array.from(ownedOptionEls)) {
        if (!isElementInRoot(opt, root))
            continue;
        unmaskOption(opt);
    }
}
function scanSingleOption(opt) {
    if (!opt || !opt.isConnected) {
        if (opt && ownedOptionEls.has(opt))
            unmaskOption(opt);
        return 0;
    }
    if (hasSkippedOptionAncestor(opt)) {
        if (ownedOptionEls.has(opt)) {
            unmaskOption(opt);
            return 1;
        }
        return 0;
    }
    const cur = opt.textContent || "";
    if (ownedOptionEls.has(opt)) {
        if (expectedOptionText.get(opt) === cur)
            return 0;
        ownedOptionEls.delete(opt);
        originalOptionText.delete(opt);
        expectedOptionText.delete(opt);
    }
    const clean = cur.trim() ? findHits(cur) : [];
    if (!clean.length)
        return 0;
    const redacted = redactOptionText(cur, clean);
    if (redacted === cur)
        return 0;
    originalOptionText.set(opt, cur);
    expectedOptionText.set(opt, redacted);
    ownedOptionEls.add(opt);
    withInternalMutation(() => {
        opt.textContent = redacted;
    });
    return 1;
}
const SYNC_SCAN_BUDGET_MS = 12;
const INITIAL_VEIL_SCAN_BUDGET_MS = 120;
const WORK_CHUNK_BUDGET_MS = 18;
const OVERFLOW_SCAN_DELAY_MS = 16;
const SHADOW_SWEEP_INTERVAL_MS = 1500;
const SHADOW_SWEEP_BUDGET_MS = 10;
const PEEK_TIMEOUT_MS = 10000;
const REMASK_WINDOW_MS = 1000;
const REMASK_MAX_PER_WINDOW = 5;
const REMASK_COOLDOWN_MS = 5000;
const REMASK_RECOVERY_DELAY_MS = REMASK_COOLDOWN_MS + 100;
const REMASK_MAX_CONSECUTIVE_TRIPS = 2;
const activeScanJobs = [];
let workFrameScheduled = false;
let workFrameTimer = null;
let workFrameGen = 0;
let workChannel = null;
function closeWorkChannel() {
    if (workChannel) {
        try {
            workChannel.port1.onmessage = null;
            workChannel.port1.close();
            workChannel.port2.close();
        }
        catch {
            /* ignore */
        }
        workChannel = null;
    }
}
function cancelWorkFrame() {
    workFrameGen++;
    workFrameScheduled = false;
    if (workFrameTimer !== null) {
        clearTimeout(workFrameTimer);
        workFrameTimer = null;
    }
    closeWorkChannel();
}
function createScanJob(root, guardEl = null) {
    const doc = root instanceof Document ? root : root.ownerDocument;
    if (!doc)
        return null;
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode(n) {
            if (n.nodeType === Node.ELEMENT_NODE) {
                if (n === panicOverlayEl || n === leakveilStyleEl || injectedShadowStyles.has(n) ||
                    isOwnedProtected(n) || n.isContentEditable) {
                    return NodeFilter.FILTER_REJECT;
                }
                const tag = upperTag(n);
                if (SKIP_TAGS.has(tag) && tag !== "INPUT" && tag !== "TEXTAREA" &&
                    tag !== "SELECT" && tag !== "OPTION" && tag !== "OPTGROUP") {
                    return NodeFilter.FILTER_REJECT;
                }
                return NodeFilter.FILTER_ACCEPT;
            }
            if (n.nodeType === Node.TEXT_NODE) {
                if (!n.nodeValue || n.nodeValue.trim().length < 2)
                    return NodeFilter.FILTER_REJECT;
                const pe = n.parentElement;
                if (pe && (SKIP_TAGS.has(upperTag(pe)) || isOwnedProtected(pe) || pe.isContentEditable))
                    return NodeFilter.FILTER_REJECT;
                return NodeFilter.FILTER_ACCEPT;
            }
            return NodeFilter.FILTER_SKIP;
        },
    });
    return {
        root,
        walker,
        guardEl,
        started: false,
        nextNode: null,
    };
}
function visitScanElement(el) {
    let count = 0;
    if (el.shadowRoot) {
        const isNew = !observedRoots.has(el.shadowRoot);
        injectStyles(el.shadowRoot);
        attachObserver(el.shadowRoot);
        if (isNew || activeScanJobs.every((j) => j.root !== el.shadowRoot)) {
            const srJob = createScanJob(el.shadowRoot);
            if (srJob)
                activeScanJobs.push(srJob);
        }
    }
    const tag = upperTag(el);
    if ((tag === "INPUT" || tag === "TEXTAREA") &&
        (isEligibleReadonlyInput(el) || ownedReadonlyInputs.has(el))) {
        count += scanSingleProtectedInput(el);
    }
    else if (tag === "OPTION") {
        count += scanSingleOption(el);
    }
    if (el.hasAttributes?.()) {
        count += scanElementAttributes(el);
    }
    if (INLINE_GROUP_TAGS.has(tag) && el.childNodes.length >= 2) {
        count += scanInlineContainer(el);
    }
    return count;
}
function visitScanTextNode(tn) {
    if (!tn.isConnected || !tn.nodeValue || tn.nodeValue.trim().length < 2)
        return 0;
    const pe = tn.parentElement;
    if (pe && (SKIP_TAGS.has(upperTag(pe)) || isOwnedProtected(pe) || pe.isContentEditable))
        return 0;
    return maskTextNodeMatches(tn);
}
function processScanWork(deadline, { deferPixelate = true } = {}) {
    if (!autoEnabled || patterns.length === 0) {
        activeScanJobs.length = 0;
        return 0;
    }
    const prevQueue = deferredPixelateQueue;
    const batchQueue = currentMode === "pixelate" ? [] : null;
    deferredPixelateQueue = batchQueue;
    let count = 0;
    let steps = 0;
    try {
        while (activeScanJobs.length > 0) {
            const job = activeScanJobs[0];
            const root = job.root;
            const connected = root.nodeType === 11
                ? Boolean(root.host?.isConnected)
                : (root === document ? true : root.isConnected !== false);
            if (!connected) {
                activeScanJobs.shift();
                continue;
            }
            if (!job.started) {
                job.started = true;
                const rootTag = root.nodeType === Node.ELEMENT_NODE ? upperTag(root) : "";
                if (rootTag === "OPTION" || rootTag === "OPTGROUP") {
                    if (hasSkippedOptionAncestor(root)) {
                        activeScanJobs.shift();
                        continue;
                    }
                }
                else {
                    const rootAnc = root.nodeType === 11 ? root.host : parentComposed(root);
                    if (rootAnc && (isSkippedAncestor(rootAnc) || closestOwnedComposed(rootAnc, isOwnedProtected))) {
                        activeScanJobs.shift();
                        continue;
                    }
                }
                if (root.nodeType === 11) {
                    count += scanInlineContainer(root);
                }
                else if (root.nodeType === Node.ELEMENT_NODE) {
                    if (isOwnedProtected(root) || root.isContentEditable) {
                        activeScanJobs.shift();
                        continue;
                    }
                    if (SKIP_TAGS.has(rootTag) && rootTag !== "INPUT" && rootTag !== "TEXTAREA" &&
                        rootTag !== "SELECT" && rootTag !== "OPTION" && rootTag !== "OPTGROUP") {
                        activeScanJobs.shift();
                        continue;
                    }
                    if (!INLINE_GROUP_TAGS.has(rootTag) && rootTag !== "OPTION" && rootTag !== "SELECT" && rootTag !== "OPTGROUP") {
                        const anc = root.closest?.(INLINE_GROUP_SELECTOR);
                        if (anc)
                            count += scanInlineContainer(anc);
                        else if (root.parentNode?.nodeType === 11)
                            count += scanInlineContainer(root.parentNode);
                    }
                    const elMasked = visitScanElement(root);
                    count += elMasked;
                    if (elMasked > 0 && job.guardEl) {
                        recordRemaskAttempt(job.guardEl);
                        job.guardEl = null;
                    }
                    steps++;
                }
                job.nextNode = job.walker.nextNode();
            }
            while (job.nextNode) {
                if (steps > 0 && (steps & 63) === 0 && nowMs() >= deadline) {
                    return count;
                }
                const cur = job.nextNode;
                if (cur.nodeType === Node.TEXT_NODE) {
                    job.nextNode = job.walker.nextNode();
                    const tnMasked = visitScanTextNode(cur);
                    count += tnMasked;
                    if (tnMasked > 0 && job.guardEl) {
                        recordRemaskAttempt(job.guardEl);
                        job.guardEl = null;
                    }
                }
                else if (cur.nodeType === Node.ELEMENT_NODE) {
                    const elMasked = visitScanElement(cur);
                    count += elMasked;
                    if (elMasked > 0 && job.guardEl) {
                        recordRemaskAttempt(job.guardEl);
                        job.guardEl = null;
                    }
                    job.nextNode = job.walker.nextNode();
                }
                else {
                    job.nextNode = job.walker.nextNode();
                }
                steps++;
            }
            activeScanJobs.shift();
        }
    }
    finally {
        deferredPixelateQueue = prevQueue;
        if (batchQueue && batchQueue.length) {
            if (deferPixelate)
                scheduleRafPixelate(batchQueue);
            else
                flushDeferredPixelate(batchQueue);
        }
    }
    return count;
}
function scheduleWorkFrame() {
    if (!isExtensionContextValid() || workFrameScheduled || activeScanJobs.length === 0)
        return;
    workFrameScheduled = true;
    const gen = workFrameGen;
    const run = () => {
        if (gen !== workFrameGen)
            return;
        workFrameScheduled = false;
        workFrameTimer = null;
        if (!isExtensionContextValid()) {
            teardownInvalidatedContext();
            return;
        }
        if (!autoEnabled || patterns.length === 0 || activeScanJobs.length === 0) {
            activeScanJobs.length = 0;
            if (!bootVeilLifted)
                liftBootVeil();
            closeWorkChannel();
            return;
        }
        processScanWork(nowMs() + WORK_CHUNK_BUDGET_MS, { deferPixelate: true });
        takeObserverRecords();
        if (activeScanJobs.length > 0) {
            scheduleWorkFrame();
        }
        else {
            if (!bootVeilLifted)
                liftBootVeil();
            reportBadge();
            closeWorkChannel();
        }
    };
    if (typeof MessageChannel === "function") {
        if (!workChannel) {
            workChannel = new MessageChannel();
        }
        workChannel.port1.onmessage = run;
        workChannel.port2.postMessage(null);
    }
    else {
        workFrameTimer = setTimeout(run, 0);
    }
}
function enqueueScanRoot(root, guardEl = null) {
    if (!root)
        return 0;
    if (root.nodeType === Node.TEXT_NODE) {
        if (!root.isConnected)
            return 0;
        const p = root.parentNode;
        const el = root.parentElement || (p && p.nodeType === 11 ? p.host : null);
        if (!el || isSkippedAncestor(el) || closestOwnedComposed(el, isOwnedProtected))
            return 0;
        let masked = 0;
        if (p && p.nodeType === 11) {
            masked += scanInlineContainer(p);
        }
        else if (root.parentElement &&
            (root.parentElement.childNodes.length > 1 || INLINE_PASSTHROUGH_TAGS.has(upperTag(root.parentElement)))) {
            const grp = INLINE_GROUP_TAGS.has(upperTag(root.parentElement))
                ? root.parentElement
                : root.parentElement.closest?.(INLINE_GROUP_SELECTOR);
            if (grp)
                masked += scanInlineContainer(grp);
        }
        if (root.isConnected)
            masked += maskTextNodeMatches(root);
        return masked;
    }
    if (root.nodeType === Node.ELEMENT_NODE) {
        const rootTag = upperTag(root);
        if (rootTag === "INPUT" || rootTag === "TEXTAREA") {
            let masked = 0;
            if (isEligibleReadonlyInput(root) || ownedReadonlyInputs.has(root))
                masked += scanSingleProtectedInput(root);
            if (root.hasAttributes?.())
                masked += scanElementAttributes(root);
            return masked;
        }
        if (rootTag === "OPTION") {
            return scanSingleOption(root);
        }
    }
    if (activeScanJobs.some((j) => j.root === root))
        return 0;
    const job = createScanJob(root, guardEl);
    if (job)
        activeScanJobs.push(job);
    return 0;
}
function scanRoot(root, { deferPixelate = false, budgetMs = SYNC_SCAN_BUDGET_MS } = {}) {
    if (!root || !autoEnabled || patterns.length === 0)
        return 0;
    const prevQueue = deferredPixelateQueue;
    const batchQueue = currentMode === "pixelate" ? [] : null;
    deferredPixelateQueue = batchQueue;
    let count = 0;
    try {
        if (root.nodeType === Node.TEXT_NODE) {
            return enqueueScanRoot(root);
        }
        count += enqueueScanRoot(root);
        count += processScanWork(nowMs() + budgetMs, { deferPixelate });
    }
    finally {
        deferredPixelateQueue = prevQueue;
        if (batchQueue && batchQueue.length) {
            if (deferPixelate)
                scheduleRafPixelate(batchQueue);
            else
                flushDeferredPixelate(batchQueue);
        }
    }
    if (activeScanJobs.length > 0)
        scheduleWorkFrame();
    return count;
}
const observedRoots = new Map(); // root -> MutationObserver
const pending = new Set();
const pendingAttrEls = new Set();
const pendingClickBlurRoots = new Set();
let readonlyScanNeeded = false;
let clickBlurPending = false;
let scanScheduled = false;
let scanTimer = null;
function nowMs() {
    return typeof performance !== "undefined" && typeof performance.now === "function"
        ? performance.now()
        : Date.now();
}
function takeObserverRecords() {
    for (const mo of observedRoots.values()) {
        mo.takeRecords?.();
    }
}
function pruneDisconnectedShadowRoots() {
    let pruned = false;
    for (const [root, mo] of observedRoots.entries()) {
        if (root instanceof ShadowRoot && !root.host?.isConnected) {
            mo.disconnect();
            observedRoots.delete(root);
            pruned = true;
        }
    }
    return pruned;
}
function invalidateMutatedMask(maskEl) {
    const grp = maskGroups.get(maskEl);
    if (grp) {
        for (const m of grp) {
            maskGroups.delete(m);
            if (m !== maskEl && m.isConnected)
                stripAutoMaskFromElement(m, true);
        }
    }
    const ownedCanvas = expectedMaskCanvas.get(maskEl);
    if (ownedCanvas && ownedCanvas.parentNode === maskEl) {
        withInternalMutation(() => {
            ownedCanvas.remove();
        });
    }
    ownedMaskSpans.delete(maskEl);
    ownedSplitSpans.delete(maskEl);
    activePixelateSpans.delete(maskEl);
    originalMaskText.delete(maskEl);
    expectedMaskText.delete(maskEl);
    expectedMaskCanvas.delete(maskEl);
    spanKindMap.delete(maskEl);
    spanModeMap.delete(maskEl);
    spanHitCountMap.delete(maskEl);
    maskGroups.delete(maskEl);
    clearProtectedStyleProps(maskEl, true);
    const hadManual = ownedManualBlurEls.has(maskEl);
    const hadClick = ownedClickBlurEls.has(maskEl);
    if (hadManual || hadClick) {
        withInternalMutation(() => {
            maskEl.classList.remove(CLS_MASK, ...ALL_MODE_CLASSES);
        });
        revealedMeta.delete(maskEl);
        revealedMaskEls.delete(maskEl);
        return;
    }
    revealedMeta.delete(maskEl);
    revealedMaskEls.delete(maskEl);
    const parent = maskEl.parentNode;
    if (!parent)
        return;
    if (maskEl.children.length === 0) {
        replaceWithMergedText(maskEl, maskEl.textContent || "");
    }
    else {
        withInternalMutation(() => {
            while (maskEl.firstChild)
                parent.insertBefore(maskEl.firstChild, maskEl);
            parent.removeChild(maskEl);
        });
    }
}
function isMaskContentIntact(maskEl) {
    if (revealedMaskEls.has(maskEl)) {
        const orig = originalMaskText.get(maskEl);
        return orig !== undefined && maskEl.childElementCount === 0 && maskEl.textContent === orig;
    }
    const mode = spanModeMap.get(maskEl);
    if (mode === "pixelate") {
        const c = expectedMaskCanvas.get(maskEl);
        return Boolean(c && maskEl.childNodes.length === 1 && maskEl.firstChild === c);
    }
    const exp = expectedMaskText.get(maskEl);
    return exp !== undefined && maskEl.childElementCount === 0 && maskEl.textContent === exp;
}
function scheduleRemaskRecovery(el, st) {
    if (!isExtensionContextValid() || !autoEnabled || sitePaused || !el || !el.isConnected)
        return;
    if (st.recoveryTimer !== null)
        return;
    const tid = setTimeout(() => {
        remaskRecoveryTimers.delete(tid);
        if (st.recoveryTimer === tid)
            st.recoveryTimer = null;
        if (!isExtensionContextValid()) {
            teardownInvalidatedContext();
            return;
        }
        if (!autoEnabled || sitePaused || patterns.length === 0 || !el.isConnected)
            return;
        if (st.trips >= REMASK_MAX_CONSECUTIVE_TRIPS)
            return;
        st.cooldownUntil = 0;
        st.count = 0;
        st.windowStart = nowMs();
        queueFromMO(el, el);
        drainPendingQueue(SYNC_SCAN_BUDGET_MS, { deferPixelate: true });
    }, REMASK_RECOVERY_DELAY_MS);
    st.recoveryTimer = tid;
    remaskRecoveryTimers.add(tid);
}
function isRemaskCoolingDown(el, now = nowMs()) {
    if (!el || el.nodeType !== 1)
        return false;
    const st = remaskAttempts.get(el);
    if (!st)
        return false;
    if (st.cooldownUntil > now)
        return true;
    if (st.cooldownUntil > 0 && st.cooldownUntil <= now) {
        st.cooldownUntil = 0;
        st.count = 0;
        st.windowStart = now;
        if (st.recoveryTimer !== null) {
            clearTimeout(st.recoveryTimer);
            remaskRecoveryTimers.delete(st.recoveryTimer);
            st.recoveryTimer = null;
        }
    }
    return false;
}
function recordRemaskAttempt(el, now = nowMs()) {
    if (!el || el.nodeType !== 1)
        return false;
    let st = remaskAttempts.get(el);
    if (!st) {
        st = { count: 1, windowStart: now, cooldownUntil: 0, trips: 0, recoveryTimer: null };
        remaskAttempts.set(el, st);
        return false;
    }
    if (st.cooldownUntil > now)
        return true;
    if (st.cooldownUntil > 0) {
        st.cooldownUntil = 0;
        st.count = 1;
        st.windowStart = now;
        if (st.recoveryTimer !== null) {
            clearTimeout(st.recoveryTimer);
            remaskRecoveryTimers.delete(st.recoveryTimer);
            st.recoveryTimer = null;
        }
        return false;
    }
    if (now - st.windowStart > REMASK_WINDOW_MS) {
        st.count = 1;
        st.windowStart = now;
        st.trips = 0;
        return false;
    }
    st.count++;
    if (st.count > REMASK_MAX_PER_WINDOW) {
        st.trips = (st.trips || 0) + 1;
        if (st.trips >= REMASK_MAX_CONSECUTIVE_TRIPS) {
            st.cooldownUntil = Infinity;
            if (st.recoveryTimer !== null) {
                clearTimeout(st.recoveryTimer);
                remaskRecoveryTimers.delete(st.recoveryTimer);
                st.recoveryTimer = null;
            }
        }
        else {
            st.cooldownUntil = now + REMASK_COOLDOWN_MS;
            scheduleRemaskRecovery(el, st);
        }
        return true;
    }
    return false;
}
function queueFromMO(node, guardEl) {
    if (guardEl && isRemaskCoolingDown(guardEl))
        return false;
    if (guardEl && guardEl.nodeType === 1)
        moGuardForNode.set(node, guardEl);
    pending.add(node);
    return true;
}
function handleExternalMaskMutation(maskEl) {
    if (internalMutationDepth > 0 || !maskEl || !maskEl.isConnected)
        return;
    if (!ownedMaskSpans.has(maskEl))
        return;
    if (isMaskContentIntact(maskEl))
        return;
    const rescanTarget = maskEl.parentElement || (maskEl.getRootNode?.()?.nodeType === 11 ? maskEl.getRootNode() : null);
    invalidateMutatedMask(maskEl);
    if (rescanTarget)
        queueFromMO(rescanTarget, rescanTarget.nodeType === 1 ? rescanTarget : null);
}
function reassertOwnedElement(el, attrName) {
    if (!el || !el.isConnected || revealedMaskEls.has(el))
        return false;
    let mutated = false;
    if (ownedMaskSpans.has(el)) {
        const mode = spanModeMap.get(el) || "solid";
        const modeCls = modeClasses[mode] || modeClasses.solid;
        if (!el.classList.contains(CLS_MASK) || !el.classList.contains(modeCls)) {
            withInternalMutation(() => {
                el.classList.remove(...ALL_MODE_CLASSES);
                el.classList.add(CLS_MASK, modeCls);
            });
            mutated = true;
        }
        if (attrName === "style") {
            if (mode === "solid") {
                for (const [p, v] of [
                    ["background", "#1a1a1a"],
                    ["color", "transparent"],
                    ["-webkit-text-fill-color", "transparent"],
                    ["text-shadow", "none"],
                    ["user-select", "none"],
                    ["forced-color-adjust", "none"],
                ]) {
                    if (setProtectedStyleProp(el, p, v, false))
                        mutated = true;
                }
            }
            else if (mode === "blur") {
                for (const [p, v] of [
                    ["filter", "blur(5px)"],
                    ["-webkit-filter", "blur(5px)"],
                    ["user-select", "none"],
                ]) {
                    if (setProtectedStyleProp(el, p, v, false))
                        mutated = true;
                }
            }
        }
    }
    if (ownedReadonlyInputs.has(el)) {
        const mode = spanModeMap.get(el) === "solid" ? "solid" : "blur";
        const modeCls = modeClasses[mode];
        if (!el.classList.contains(CLS_MASK) || !el.classList.contains(modeCls)) {
            withInternalMutation(() => {
                el.classList.remove(...ALL_MODE_CLASSES);
                el.classList.add(CLS_MASK, modeCls);
            });
            mutated = true;
        }
        if (attrName === "aria-hidden" && el.getAttribute("aria-hidden") !== "true") {
            applyInputA11yHide(el);
            mutated = true;
        }
        if (attrName === "style" && el.style) {
            if (mode === "solid") {
                const props = [
                    ["background", "#1a1a1a"],
                    ["color", "transparent"],
                    ["-webkit-text-fill-color", "transparent"],
                    ["text-shadow", "none"],
                    ["user-select", "none"],
                    ["forced-color-adjust", "none"],
                ];
                const tampered = inlineHardenedEls.has(el) ||
                    props.some(([p, v]) => el.style.getPropertyValue(p) && el.style.getPropertyValue(p) !== v);
                if (tampered) {
                    for (const [p, v] of props) {
                        if (setProtectedStyleProp(el, p, v, true))
                            mutated = true;
                    }
                }
            }
            else {
                const f = el.style.getPropertyValue("filter");
                const wf = el.style.getPropertyValue("-webkit-filter");
                if (inlineHardenedEls.has(el) || (f && f !== "blur(5px)") || (wf && wf !== "blur(5px)")) {
                    if (setProtectedStyleProp(el, "filter", "blur(5px)", true))
                        mutated = true;
                    if (setProtectedStyleProp(el, "-webkit-filter", "blur(5px)", true))
                        mutated = true;
                }
            }
        }
    }
    if (ownedClickBlurEls.has(el)) {
        if (!el.classList.contains(CLS_CLICKBLUR)) {
            withInternalMutation(() => {
                el.classList.add(CLS_CLICKBLUR);
            });
            mutated = true;
        }
        if (attrName === "style" && el.style) {
            const f = el.style.getPropertyValue("filter");
            const wf = el.style.getPropertyValue("-webkit-filter");
            if (inlineHardenedEls.has(el) || (f && f !== "blur(8px)") || (wf && wf !== "blur(8px)")) {
                if (setProtectedStyleProp(el, "filter", "blur(8px)", true))
                    mutated = true;
                if (setProtectedStyleProp(el, "-webkit-filter", "blur(8px)", true))
                    mutated = true;
            }
        }
    }
    if (ownedManualBlurEls.has(el)) {
        if (!el.classList.contains(CLS_MANUALBLUR)) {
            withInternalMutation(() => {
                el.classList.add(CLS_MANUALBLUR);
            });
            mutated = true;
        }
        if (attrName === "style" && el.style) {
            const f = el.style.getPropertyValue("filter");
            const wf = el.style.getPropertyValue("-webkit-filter");
            if (inlineHardenedEls.has(el) || (f && f !== "blur(10px)") || (wf && wf !== "blur(10px)")) {
                if (setProtectedStyleProp(el, "filter", "blur(10px)", true))
                    mutated = true;
                if (setProtectedStyleProp(el, "-webkit-filter", "blur(10px)", true))
                    mutated = true;
            }
        }
    }
    return mutated;
}
function drainPendingQueue(budgetMs = SYNC_SCAN_BUDGET_MS, { deferPixelate = true } = {}) {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return;
    }
    const start = nowMs();
    const deadline = start + budgetMs;
    pruneDisconnectedShadowRoots();
    pruneDisconnectedOwned();
    const scannedRoots = new Set();
    let processed = 0;
    let exhausted = false;
    const prevQueue = deferredPixelateQueue;
    const batchQueue = currentMode === "pixelate" ? [] : null;
    deferredPixelateQueue = batchQueue;
    try {
        for (const el of pendingAttrEls) {
            if (processed > 0 && nowMs() >= deadline) {
                exhausted = true;
                break;
            }
            pendingAttrEls.delete(el);
            if (!el.isConnected || !autoEnabled || patterns.length === 0)
                continue;
            try {
                scanElementAttributes(el);
            }
            catch {
                /* ignore */
            }
            processed++;
        }
        if (!exhausted) {
            const recordedGuards = new Set();
            for (const n of pending) {
                if (processed > 0 && nowMs() >= deadline) {
                    exhausted = true;
                    break;
                }
                pending.delete(n);
                const guardEl = moGuardForNode.get(n);
                moGuardForNode.delete(n);
                if (guardEl && isRemaskCoolingDown(guardEl))
                    continue;
                const connected = n.nodeType === 11 ? Boolean(n.host?.isConnected) : n.isConnected !== false;
                if (!connected)
                    continue;
                if (scannedRoots.size > 0 && n.nodeType === Node.ELEMENT_NODE) {
                    let covered = false;
                    let anc = n.parentElement;
                    while (anc) {
                        if (scannedRoots.has(anc)) {
                            covered = true;
                            break;
                        }
                        anc = anc.parentElement;
                    }
                    if (covered)
                        continue;
                }
                if (autoEnabled && patterns.length > 0) {
                    try {
                        const masked = enqueueScanRoot(n, guardEl);
                        if (masked > 0 && guardEl && !recordedGuards.has(guardEl)) {
                            recordedGuards.add(guardEl);
                            recordRemaskAttempt(guardEl);
                        }
                        if (n.nodeType !== Node.TEXT_NODE)
                            scannedRoots.add(n);
                    }
                    catch {
                        /* ignore */
                    }
                }
                processed++;
            }
        }
        if (autoEnabled && patterns.length > 0 && activeScanJobs.length > 0) {
            processScanWork(deadline, { deferPixelate });
            if (activeScanJobs.length > 0)
                exhausted = true;
        }
    }
    finally {
        deferredPixelateQueue = prevQueue;
        if (batchQueue && batchQueue.length) {
            if (deferPixelate)
                scheduleRafPixelate(batchQueue);
            else
                flushDeferredPixelate(batchQueue);
        }
    }
    if (autoEnabled && patterns.length > 0 && readonlyScanNeeded) {
        if (!exhausted && (processed === 0 || nowMs() < deadline)) {
            readonlyScanNeeded = false;
            try {
                scanReadonlyInputs(document);
                for (const sr of observedRoots.keys()) {
                    if (sr instanceof ShadowRoot && sr.host?.isConnected)
                        scanReadonlyInputs(sr);
                }
            }
            catch {
                /* ignore */
            }
        }
    }
    if (!exhausted && (clickBlurPending || pendingClickBlurRoots.size > 0)) {
        clickBlurPending = false;
        if (pendingClickBlurRoots.size > 0) {
            for (const r of Array.from(pendingClickBlurRoots)) {
                pendingClickBlurRoots.delete(r);
                if (r === document || r.isConnected)
                    applyRemembered(r);
            }
        }
        else {
            applyRemembered(document);
        }
    }
    takeObserverRecords();
    reportBadge();
    if (activeScanJobs.length > 0)
        scheduleWorkFrame();
    if (pending.size || pendingAttrEls.size || readonlyScanNeeded || clickBlurPending || pendingClickBlurRoots.size)
        scheduleScan(OVERFLOW_SCAN_DELAY_MS);
}
function scheduleScan(delay = OVERFLOW_SCAN_DELAY_MS) {
    if (!isExtensionContextValid() || scanScheduled)
        return;
    scanScheduled = true;
    scanTimer = setTimeout(() => {
        scanTimer = null;
        scanScheduled = false;
        if (!isExtensionContextValid()) {
            teardownInvalidatedContext();
            return;
        }
        drainPendingQueue(SYNC_SCAN_BUDGET_MS, { deferPixelate: true });
    }, delay);
}
function attachObserver(root) {
    if (!isExtensionContextValid() || observedRoots.has(root))
        return;
    const mo = new MutationObserver((muts) => {
        if (!isExtensionContextValid()) {
            teardownInvalidatedContext();
            return;
        }
        if (typeof document === "undefined" || !document || !document.documentElement) {
            try {
                mo.disconnect();
            }
            catch {
                /* ignore */
            }
            observedRoots.delete(root);
            return;
        }
        const shouldApplyClickBlur = !sitePaused && rememberedSelectors.length > 0;
        let sawClickBlurMutation = false;
        let sawElementRemoval = false;
        let sawRemovedMaskOrHost = false;
        let sawModalChange = false;
        let sawPanicTamper = false;
        let repaired = false;
        try {
            if (autoEnabled || shouldApplyClickBlur || panicOn) {
                const ownShadowStyle = root instanceof ShadowRoot ? shadowStyleEls.get(root) : null;
                for (const m of muts) {
                    if (m.type === "childList") {
                        m.removedNodes.forEach((n) => {
                            if (n === panicOverlayEl || n === leakveilStyleEl || n === ownShadowStyle)
                                return;
                            if (n.nodeType === 1) {
                                sawElementRemoval = true;
                                if (n.shadowRoot)
                                    sawRemovedMaskOrHost = true;
                                if (upperTag(n) === "DIALOG")
                                    sawModalChange = true;
                            }
                        });
                        m.addedNodes.forEach((n) => {
                            if (n === leakveilStyleEl || n === panicOverlayEl || n === ownShadowStyle)
                                return; // our own repairs are not page content
                            if (n.nodeType === Node.ELEMENT_NODE) {
                                const isOwnMask = ownedMaskSpans.has(n) ||
                                    (upperTag(n) === "CANVAS" && ownedMaskSpans.has(n.parentElement) && n === expectedMaskCanvas.get(n.parentElement));
                                if (!isOwnMask) {
                                    sawClickBlurMutation = true;
                                    if (shouldApplyClickBlur)
                                        pendingClickBlurRoots.add(n);
                                }
                                if (upperTag(n) === "DIALOG" || n.querySelector?.("dialog"))
                                    sawModalChange = true;
                            }
                            else if (n.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
                                sawClickBlurMutation = true;
                                if (shouldApplyClickBlur)
                                    pendingClickBlurRoots.add(document);
                            }
                            if (!autoEnabled)
                                return;
                            if (n.nodeType === Node.TEXT_NODE) {
                                const pn = n.parentNode;
                                if (pn && pn.nodeType === 11) {
                                    if (pn.host && !isSkippedAncestor(pn.host) && !closestOwnedComposed(pn.host, isOwnedProtected))
                                        pending.add(n);
                                    return;
                                }
                                // textContent replacement adds a bare Text node - queue only the Text node
                                const p = n.parentElement;
                                if (p && p !== panicOverlayEl) {
                                    const maskEl = closestOwnedComposed(p, isOwnedAutoMask);
                                    if (maskEl && ownedMaskSpans.has(maskEl)) {
                                        handleExternalMaskMutation(maskEl);
                                    }
                                    else if (!maskEl && upperTag(p) === "TEXTAREA") {
                                        if (isEligibleReadonlyInput(p) || ownedReadonlyInputs.has(p))
                                            queueFromMO(p, p);
                                    }
                                    else if (!maskEl && upperTag(p) === "OPTION") {
                                        if (!ownedOptionEls.has(p) || expectedOptionText.get(p) !== (p.textContent || ""))
                                            queueFromMO(p, p);
                                    }
                                    else if (!maskEl) {
                                        queueFromMO(n, p);
                                    }
                                }
                                return;
                            }
                            if (n.nodeType === Node.ELEMENT_NODE || n.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
                                const el = n;
                                if (el.nodeType === Node.ELEMENT_NODE) {
                                    const maskEl = closestOwnedComposed(el, isOwnedAutoMask);
                                    if (maskEl && ownedMaskSpans.has(maskEl)) {
                                        const isOwnCanvas = upperTag(el) === "CANVAS" && el.parentElement === maskEl && el === expectedMaskCanvas.get(maskEl);
                                        if (!isOwnCanvas)
                                            handleExternalMaskMutation(maskEl);
                                        return;
                                    }
                                }
                                const guardEl = (m.target && m.target.nodeType === 1 && m.removedNodes.length > 0) ? m.target : null;
                                queueFromMO(n, guardEl);
                            }
                        });
                        if (autoEnabled && m.target && m.target.nodeType === Node.ELEMENT_NODE) {
                            const mt = m.target;
                            if (upperTag(mt) === "TEXTAREA" &&
                                (isEligibleReadonlyInput(mt) || ownedReadonlyInputs.has(mt))) {
                                queueFromMO(mt, mt);
                            }
                            else if (upperTag(mt) === "OPTION" &&
                                (!ownedOptionEls.has(mt) || expectedOptionText.get(mt) !== (mt.textContent || ""))) {
                                queueFromMO(mt, mt);
                            }
                            const maskEl = closestOwnedComposed(mt, isOwnedAutoMask);
                            if (maskEl && ownedMaskSpans.has(maskEl))
                                handleExternalMaskMutation(maskEl);
                        }
                    }
                    else if (m.type === "characterData" && autoEnabled) {
                        const t = m.target;
                        const pn = t.parentNode;
                        if (pn && pn.nodeType === 11) {
                            if (pn.host && !isSkippedAncestor(pn.host) && !closestOwnedComposed(pn.host, isOwnedProtected))
                                pending.add(t);
                        }
                        else if (t.parentElement) {
                            const p = t.parentElement;
                            const maskEl = closestOwnedComposed(p, isOwnedAutoMask);
                            if (maskEl && ownedMaskSpans.has(maskEl)) {
                                handleExternalMaskMutation(maskEl);
                            }
                            else if (!maskEl && upperTag(p) === "TEXTAREA") {
                                if (isEligibleReadonlyInput(p) || ownedReadonlyInputs.has(p))
                                    queueFromMO(p, p);
                            }
                            else if (!maskEl && upperTag(p) === "OPTION") {
                                if (!ownedOptionEls.has(p) || expectedOptionText.get(p) !== (p.textContent || ""))
                                    queueFromMO(p, p);
                            }
                            else if (!maskEl) {
                                queueFromMO(t, p);
                            }
                        }
                    }
                    else if (m.type === "attributes") {
                        const el = m.target;
                        const attrName = m.attributeName;
                        if (attrName === "open") {
                            sawModalChange = true;
                        }
                        else if (attrName === "class" || attrName === "style" || attrName === "aria-hidden") {
                            if (el && el.nodeType === 1) {
                                if (el === panicOverlayEl) {
                                    if (attrName !== "aria-hidden" && panicOn)
                                        sawPanicTamper = true;
                                }
                                else if (isOwnedProtected(el)) {
                                    if (reassertOwnedElement(el, attrName))
                                        repaired = true;
                                }
                            }
                        }
                        else if (attrName === "contenteditable") {
                            // Do NOT destroy existing masks when contenteditable is toggled;
                            // only scan newly non-editable elements.
                            if (el && el.nodeType === 1 && !el.isContentEditable && autoEnabled) {
                                pending.add(el);
                            }
                        }
                        else if (autoEnabled &&
                            (attrName === "readonly" || attrName === "value" ||
                                attrName === "type" || attrName === "disabled")) {
                            if (el && el.nodeType === 1 &&
                                (upperTag(el) === "INPUT" || upperTag(el) === "TEXTAREA") &&
                                (isEligibleReadonlyInput(el) || ownedReadonlyInputs.has(el))) {
                                pending.add(el);
                            }
                        }
                        else if (autoEnabled && SENSITIVE_ATTR_SET.has(attrName) && el && el.nodeType === 1) {
                            if (expectedAttrValues.get(el)?.get(attrName) !== el.getAttribute(attrName)) {
                                deleteSavedAttr(el, attrName);
                                pendingAttrEls.add(el);
                            }
                        }
                    }
                }
            }
            if (root instanceof ShadowRoot) {
                const srStyle = shadowStyleEls.get(root);
                if (!srStyle || !srStyle.isConnected || srStyle.disabled || srStyle.textContent !== LEAKVEIL_STYLE_CSS) {
                    injectStyles(root); // shadow stylesheet removed/disabled: put it back immediately
                    repaired = true;
                }
            }
            else {
                if (!leakveilStyleEl || !leakveilStyleEl.isConnected || leakveilStyleEl.disabled || leakveilStyleEl.textContent !== LEAKVEIL_STYLE_CSS) {
                    injectStyles(); // page removed/disabled our stylesheet: put it back immediately
                    repaired = true;
                }
            }
            if (panicOn && (sawModalChange || sawPanicTamper || !panicOverlayEl || !panicOverlayEl.isConnected)) {
                if (sawModalChange)
                    refreshOpenModalDialogs();
                if (syncPanicOverlay()) // keep panic cover mounted, in top layer, inside topmost modal, and restyled
                    repaired = true;
            }
            if (sawElementRemoval) {
                if (pruneDisconnectedOwned() || pruneDisconnectedShadowRoots() || sawRemovedMaskOrHost)
                    reportBadge();
            }
            else if (sawRemovedMaskOrHost) {
                pruneDisconnectedShadowRoots();
                reportBadge();
            }
            if (shouldApplyClickBlur && sawClickBlurMutation)
                clickBlurPending = true;
        }
        finally {
            if (repaired)
                takeObserverRecords();
        }
        if ((autoEnabled && (pending.size || pendingAttrEls.size || readonlyScanNeeded)) || clickBlurPending)
            drainPendingQueue(SYNC_SCAN_BUDGET_MS, { deferPixelate: true });
    });
    const obsOpts = {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: [
            "open", "readonly", "value", "type", "disabled", "contenteditable",
            "class", "style", "aria-hidden", "title", "alt", "placeholder", "aria-label", "href",
        ],
    };
    mo.observe(root, obsOpts);
    if (root instanceof ShadowRoot)
        root.addEventListener("toggle", onPopoverToggle, true);
    observedRoots.set(root, mo);
}
// ---------------------------------------------------------- click-to-blur ----
let pickMode = false;
let hovered = null;
let rememberedSelectors = [];
let rememberedLoaded = false;
let clickblurGen = 0;
function getPersistableOrigin() {
    try {
        return location.origin && location.origin !== "null" ? location.origin : "";
    }
    catch {
        return "";
    }
}
function cssPath(el) {
    if (!el || el.nodeType !== 1 || el.getRootNode?.() !== document)
        return "";
    const parts = [];
    let cur = el;
    let anchored = false;
    while (cur && cur.nodeType === 1) {
        const tag = upperTag(cur).toLowerCase();
        if (!tag)
            return "";
        if (cur === document.documentElement) {
            parts.unshift("html");
            anchored = true;
            break;
        }
        if (cur === document.body) {
            parts.unshift("body");
            anchored = true;
            break;
        }
        if (cur.id) {
            const idSel = `${CSS.escape(tag)}#${CSS.escape(cur.id)}`;
            try {
                if (document.querySelectorAll(idSel).length === 1) {
                    parts.unshift(idSel);
                    anchored = true;
                    break;
                }
            }
            catch {
                /* invalid selector */
            }
        }
        let part = CSS.escape(tag);
        const parent = cur.parentElement;
        if (parent) {
            const same = Array.from(parent.children).filter((c) => upperTag(c) === upperTag(cur));
            if (same.length > 1)
                part += `:nth-of-type(${same.indexOf(cur) + 1})`;
        }
        parts.unshift(part);
        cur = parent;
    }
    if (!anchored || !parts.length)
        return "";
    const sel = parts.join(" > ");
    if (sel.length > MAX_SELECTOR_LEN)
        return "";
    try {
        const matches = document.querySelectorAll(sel);
        if (matches.length !== 1 || matches[0] !== el)
            return "";
    }
    catch {
        return "";
    }
    return sel;
}
function setHover(el) {
    if (hovered && hovered !== el) {
        withInternalMutation(() => {
            hovered.classList.remove(CLS_PICK_HIGHLIGHT);
        });
    }
    hovered = el;
    if (hovered) {
        const rootNode = hovered.getRootNode?.();
        if (rootNode instanceof ShadowRoot)
            injectStyles(rootNode);
        withInternalMutation(() => {
            hovered.classList.add(CLS_PICK_HIGHLIGHT);
        });
    }
}
function parseClickblurForOrigin(rawClickblur, origin) {
    if (!origin || !rawClickblur || typeof rawClickblur !== "object" || Array.isArray(rawClickblur))
        return [];
    if (!hasOwn(rawClickblur, origin))
        return [];
    const list = rawClickblur[origin];
    return Array.isArray(list)
        ? list.filter((s) => typeof s === "string" && s.trim().length > 0 && s.length <= MAX_SELECTOR_LEN)
        : [];
}
function isNoReceiverError(err) {
    return /receiving end does not exist|could not establish connection|no receiver/i.test(String(err?.message || err || ""));
}
async function rememberSelector(sel) {
    if (!isExtensionContextValid() || typeof sel !== "string")
        return false;
    const trimmed = sel.trim();
    if (!trimmed || trimmed.length > MAX_SELECTOR_LEN)
        return false;
    clickblurGen++;
    const alreadyPresent = rememberedSelectors.includes(trimmed);
    if (!alreadyPresent) {
        if (rememberedSelectors.length >= MAX_SELECTORS_PER_ORIGIN)
            return false;
        rememberedSelectors.push(trimmed);
    }
    rememberedLoaded = true;
    const origin = getPersistableOrigin();
    if (!origin)
        return true;
    const rollback = () => {
        if (!alreadyPresent) {
            const idx = rememberedSelectors.indexOf(trimmed);
            if (idx >= 0)
                rememberedSelectors.splice(idx, 1);
        }
    };
    let res;
    let noReceiver = false;
    if (typeof chrome?.runtime?.sendMessage !== "function") {
        noReceiver = true;
    }
    else {
        try {
            res = await chrome.runtime.sendMessage({
                type: "leakveil:rememberClickblur",
                origin,
                selector: trimmed,
            });
        }
        catch (err) {
            if (isContextInvalidatedError(err) || !isExtensionContextValid()) {
                teardownInvalidatedContext();
                rollback();
                return false;
            }
            if (isNoReceiverError(err)) {
                noReceiver = true;
            }
            else {
                rollback();
                return false;
            }
        }
    }
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        rollback();
        return false;
    }
    if (res && res.ok === true)
        return true;
    if (res && res.ok === false) {
        rollback();
        return false;
    }
    const allowFallback = noReceiver ||
        res === undefined ||
        (res && typeof res === "object" && !hasOwn(res, "ok"));
    if (!allowFallback) {
        rollback();
        return false;
    }
    try {
        const all = ((await chrome.storage.local.get(CLICKBLUR_KEY))[CLICKBLUR_KEY] || {});
        const list = Array.isArray(all[origin]) ? all[origin] : [];
        if (!list.includes(trimmed)) {
            if (list.length >= MAX_SELECTORS_PER_ORIGIN) {
                rollback();
                return false;
            }
            list.push(trimmed);
            all[origin] = list;
            await chrome.storage.local.set({ [CLICKBLUR_KEY]: all });
        }
        return true;
    }
    catch (err) {
        if (isContextInvalidatedError(err) || !isExtensionContextValid())
            teardownInvalidatedContext();
        rollback();
        return false;
    }
}
function applyRemembered(root = document) {
    if (!isExtensionContextValid() || sitePaused || !rememberedSelectors.length || !root)
        return 0;
    let applied = 0;
    const applyToEl = (el) => {
        if (!ownedClickBlurEls.has(el) && !revealedMaskEls.has(el)) {
            ownedClickBlurEls.add(el);
            withInternalMutation(() => {
                el.classList.add(CLS_CLICKBLUR);
            });
            applied++;
        }
        else if (ownedClickBlurEls.has(el) && !revealedMaskEls.has(el) && !el.classList.contains(CLS_CLICKBLUR)) {
            withInternalMutation(() => {
                el.classList.add(CLS_CLICKBLUR);
            });
            applied++;
        }
    };
    for (const sel of rememberedSelectors) {
        try {
            if (root !== document && root.nodeType === Node.ELEMENT_NODE) {
                if (root.matches?.(sel))
                    applyToEl(root);
            }
            root.querySelectorAll?.(sel).forEach(applyToEl);
        }
        catch {
            /* stale selector */
        }
    }
    return applied;
}
function clearClickBlurredIn(root) {
    for (const el of Array.from(ownedClickBlurEls)) {
        if (!isElementInRoot(el, root))
            continue;
        ownedClickBlurEls.delete(el);
        withInternalMutation(() => {
            el.classList.remove(CLS_CLICKBLUR);
        });
        if (!ownedManualBlurEls.has(el) && !isOwnedAutoMask(el)) {
            clearProtectedStyleProps(el, true);
        }
        const meta = revealedMeta.get(el);
        if (meta) {
            meta.hadClick = false;
            meta.click = false;
        }
    }
}
function resolvePickTarget(e) {
    const path = typeof e.composedPath === "function" ? e.composedPath() : [e.target];
    let el = null;
    for (const node of path) {
        if (!node)
            continue;
        if (node.nodeType === 1) {
            el = node;
            break;
        }
        if (node.nodeType === 3 && node.parentElement) {
            el = node.parentElement;
            break;
        }
    }
    if (!el)
        return null;
    if (panicOverlayEl && (el === panicOverlayEl || panicOverlayEl.contains(el)))
        return panicOverlayEl;
    const svg = el.closest?.("svg");
    if (svg)
        el = svg;
    while (el && el.nodeType === 1 && isOwnedAutoMask(el)) {
        el = el.parentElement;
    }
    if (!el || el.nodeType !== 1 || el === document.documentElement || el === document.body)
        return null;
    return el;
}
function onPickSuppress(e) {
    if (!e.isTrusted || !pickMode)
        return;
    const t = resolvePickTarget(e);
    if (panicOverlayEl && t === panicOverlayEl)
        return;
    e.preventDefault();
    e.stopPropagation();
}
function enablePickMode() {
    if (!isExtensionContextValid() || pickMode)
        return;
    pickMode = true;
    document.addEventListener("mousemove", onPickMove, true);
    document.addEventListener("pointerdown", onPickSuppress, true);
    document.addEventListener("mousedown", onPickSuppress, true);
    document.addEventListener("mouseup", onPickSuppress, true);
    document.addEventListener("click", onPickClick, true);
    document.addEventListener("keydown", onPickEsc, true);
}
function disablePickMode() {
    pickMode = false;
    setHover(null);
    document.removeEventListener("mousemove", onPickMove, true);
    document.removeEventListener("pointerdown", onPickSuppress, true);
    document.removeEventListener("mousedown", onPickSuppress, true);
    document.removeEventListener("mouseup", onPickSuppress, true);
    document.removeEventListener("click", onPickClick, true);
    document.removeEventListener("keydown", onPickEsc, true);
}
function onPickMove(e) {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return;
    }
    if (!e.isTrusted)
        return;
    const t = resolvePickTarget(e);
    if (!t || t === panicOverlayEl) {
        setHover(null);
        return;
    }
    setHover(t);
}
function safeRuntimeNotify(msg) {
    if (!isExtensionContextValid() || typeof chrome?.runtime?.sendMessage !== "function")
        return;
    try {
        Promise.resolve(chrome.runtime.sendMessage(msg)).catch((err) => {
            if (isContextInvalidatedError(err) || !isExtensionContextValid())
                teardownInvalidatedContext();
        });
    }
    catch (err) {
        if (isContextInvalidatedError(err) || !isExtensionContextValid())
            teardownInvalidatedContext();
    }
}
function onPickClick(e) {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return;
    }
    if (!e.isTrusted)
        return;
    const t = resolvePickTarget(e);
    if (panicOverlayEl && t === panicOverlayEl)
        return; // allow panic overlay click-to-dismiss
    e.preventDefault();
    e.stopPropagation();
    if (!t || sitePaused) {
        disablePickMode();
        safeRuntimeNotify({ type: "leakveil:pickCancel" });
        return;
    }
    const rootNode = t.getRootNode?.();
    if (rootNode instanceof ShadowRoot) {
        injectStyles(rootNode);
        attachObserver(rootNode);
    }
    revealedMaskEls.delete(t);
    ownedClickBlurEls.add(t);
    withInternalMutation(() => {
        t.classList.add(CLS_CLICKBLUR);
    });
    const sel = cssPath(t);
    if (sel)
        void rememberSelector(sel);
    setHover(null);
    disablePickMode();
    takeObserverRecords();
    reportBadge(true);
    safeRuntimeNotify({ type: "leakveil:pickDone" });
}
function onPickEsc(e) {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return;
    }
    if (!e.isTrusted)
        return;
    if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        disablePickMode();
        safeRuntimeNotify({ type: "leakveil:pickCancel" });
    }
}
// --------------------------------------- selective Alt+Click & context menu ----
let lastContextTarget = null;
function setAutoElementRevealed(el, reveal) {
    const members = maskGroups.get(el) || [el];
    const connectedMembers = members.filter((m) => m.isConnected);
    const firstConnected = connectedMembers[0];
    const activeMode = hasOwn(modeClasses, currentMode) ? currentMode : "solid";
    let groupFakeText;
    if (!reveal && activeMode === "fake" && members.length > 1 && firstConnected) {
        const firstMeta = revealedMeta.get(firstConnected);
        if (firstMeta?.modeClass !== modeClasses.fake || firstMeta.fakeText === undefined) {
            const fullOrig = members.map((m) => originalMaskText.get(m) ?? "").join("");
            const kind = spanKindMap.get(firstConnected) || spanKindMap.get(members[0]) || "custom";
            groupFakeText = fakeValue(kind, fullOrig);
        }
    }
    for (let idx = 0; idx < members.length; idx++) {
        const m = members[idx];
        if (!m.isConnected)
            continue;
        const mTag = upperTag(m);
        if (mTag === "INPUT" || mTag === "TEXTAREA") {
            if (reveal) {
                const modeCls = ALL_MODE_CLASSES.find((c) => m.classList.contains(c)) || modeClasses.solid;
                const hadManual = ownedManualBlurEls.has(m);
                const hadClick = ownedClickBlurEls.has(m);
                revealedMeta.set(m, { modeClass: modeCls, hadManual, hadClick, revealedValue: m.value || "" });
                revealedMaskEls.add(m);
                clearProtectedStyleProps(m, true);
                restoreInputA11yHide(m);
                restoreInputTypeMask(m);
                withInternalMutation(() => {
                    m.classList.remove(CLS_MASK, ...ALL_MODE_CLASSES, CLS_MANUALBLUR, CLS_CLICKBLUR);
                });
                if (ownedAttrEls.has(m))
                    temporarilyRestoreAttrs(m);
            }
            else {
                clearPeekTimer(m);
                const meta = revealedMeta.get(m);
                const inputMode = activeMode === "solid" ? "solid" : "blur";
                const inputModeCls = modeClasses[inputMode];
                revealedMaskEls.delete(m);
                spanModeMap.set(m, inputMode);
                withInternalMutation(() => {
                    m.classList.remove(...ALL_MODE_CLASSES);
                    m.classList.add(CLS_MASK, inputModeCls);
                    if (meta?.hadManual) {
                        m.classList.add(CLS_MANUALBLUR);
                        ownedManualBlurEls.add(m);
                    }
                    if (meta?.hadClick) {
                        m.classList.add(CLS_CLICKBLUR);
                        ownedClickBlurEls.add(m);
                    }
                });
                applyInputA11yHide(m);
                applyInputTypeMask(m);
                if (ownedAttrEls.has(m))
                    reapplyRedactedAttrs(m);
            }
            continue;
        }
        if (!reveal) {
            clearPeekTimer(m);
        }
        const orig = originalMaskText.get(m);
        const parentAnchor = m.closest?.("a");
        if (reveal) {
            const prevMode = spanModeMap.get(m) || "solid";
            const modeCls = modeClasses[prevMode] || modeClasses.solid;
            const fakeText = prevMode === "fake" ? m.textContent : undefined;
            const hadManual = ownedManualBlurEls.has(m);
            const hadClick = ownedClickBlurEls.has(m);
            revealedMeta.set(m, { modeClass: modeCls, fakeText, hadManual, hadClick });
            revealedMaskEls.add(m);
            activePixelateSpans.delete(m);
            clearProtectedStyleProps(m, false);
            withInternalMutation(() => {
                m.classList.remove(CLS_MASK, ...ALL_MODE_CLASSES, CLS_MANUALBLUR, CLS_CLICKBLUR);
                if (orig !== undefined)
                    m.textContent = orig;
            });
            if (parentAnchor && ownedAttrEls.has(parentAnchor))
                temporarilyRestoreAttrs(parentAnchor);
        }
        else if (collapsedMaskSpans.has(m) && orig !== undefined) {
            const meta = revealedMeta.get(m);
            revealedMaskEls.delete(m);
            clearProtectedStyleProps(m, false);
            const { effectiveMode, redactedFull, hitCount, firstKind } = buildCollapsedMaskPayload(orig, activeMode);
            const modeCls = modeClasses[effectiveMode];
            withInternalMutation(() => {
                m.classList.remove(...ALL_MODE_CLASSES);
                m.classList.add(CLS_MASK, modeCls);
                if (meta?.hadManual) {
                    m.classList.add(CLS_MANUALBLUR);
                    ownedManualBlurEls.add(m);
                }
                if (meta?.hadClick) {
                    m.classList.add(CLS_CLICKBLUR);
                    ownedClickBlurEls.add(m);
                }
                m.textContent = redactedFull;
            });
            spanKindMap.set(m, firstKind);
            spanModeMap.set(m, effectiveMode);
            spanHitCountMap.set(m, hitCount);
            expectedMaskText.set(m, redactedFull);
            expectedMaskCanvas.delete(m);
            activePixelateSpans.delete(m);
            if (parentAnchor && ownedAttrEls.has(parentAnchor))
                reapplyRedactedAttrs(parentAnchor);
        }
        else {
            const meta = revealedMeta.get(m);
            const modeCls = modeClasses[activeMode];
            revealedMaskEls.delete(m);
            clearProtectedStyleProps(m, false);
            withInternalMutation(() => {
                m.classList.remove(...ALL_MODE_CLASSES);
                m.classList.add(CLS_MASK, modeCls);
                if (meta?.hadManual) {
                    m.classList.add(CLS_MANUALBLUR);
                    ownedManualBlurEls.add(m);
                }
                if (meta?.hadClick) {
                    m.classList.add(CLS_CLICKBLUR);
                    ownedClickBlurEls.add(m);
                }
            });
            if (activeMode === "fake") {
                const nextFake = (meta?.modeClass === modeClasses.fake && meta.fakeText !== undefined)
                    ? meta.fakeText
                    : (groupFakeText !== undefined
                        ? (m === firstConnected ? groupFakeText : "")
                        : (orig !== undefined ? fakeValue(spanKindMap.get(m) || "custom", orig) : ""));
                withInternalMutation(() => {
                    m.textContent = nextFake;
                });
                spanModeMap.set(m, "fake");
                expectedMaskText.set(m, nextFake);
                expectedMaskCanvas.delete(m);
                activePixelateSpans.delete(m);
            }
            else if (activeMode === "pixelate" && orig !== undefined) {
                const placeholder = solidMaskText(orig);
                withInternalMutation(() => {
                    m.textContent = placeholder;
                });
                spanModeMap.set(m, "solid");
                expectedMaskText.set(m, placeholder);
                pixelateSpan(m, orig);
            }
            else if (activeMode === "blur" && orig !== undefined) {
                const redacted = blurMaskText(orig);
                withInternalMutation(() => {
                    m.textContent = redacted;
                });
                spanModeMap.set(m, "blur");
                expectedMaskText.set(m, redacted);
                expectedMaskCanvas.delete(m);
                activePixelateSpans.delete(m);
            }
            else if (orig !== undefined) {
                const redacted = solidMaskText(orig);
                withInternalMutation(() => {
                    m.textContent = redacted;
                });
                spanModeMap.set(m, "solid");
                expectedMaskText.set(m, redacted);
                expectedMaskCanvas.delete(m);
                activePixelateSpans.delete(m);
            }
            if (parentAnchor && ownedAttrEls.has(parentAnchor))
                reapplyRedactedAttrs(parentAnchor);
        }
    }
    takeObserverRecords();
}
function schedulePeekTimeout(target) {
    if (!target)
        return;
    const keyEl = (maskGroups.get(target) || [target])[0];
    clearPeekTimer(keyEl);
    const tid = setTimeout(() => {
        peekTimers.delete(keyEl);
        if (!isExtensionContextValid()) {
            teardownInvalidatedContext();
            return;
        }
        if (keyEl.isConnected && (revealedMaskEls.has(keyEl) || revealedAttrEls.has(keyEl))) {
            toggleElementReveal(keyEl, false);
            if (isExtensionContextValid())
                reportBadge(true);
        }
    }, PEEK_TIMEOUT_MS);
    peekTimers.set(keyEl, tid);
}
function toggleElementReveal(target, forceReveal) {
    if (!target || target.nodeType !== 1)
        return false;
    const keyEl = (maskGroups.get(target) || [target])[0];
    if (isOwnedAutoMask(target)) {
        const isRev = revealedMaskEls.has(target);
        const next = forceReveal !== undefined ? forceReveal : !isRev;
        if (next !== isRev) {
            setAutoElementRevealed(target, next);
            if (next)
                schedulePeekTimeout(keyEl);
            else
                clearPeekTimer(keyEl);
        }
        else if (next && (ownedManualBlurEls.has(target) || ownedClickBlurEls.has(target))) {
            withInternalMutation(() => {
                target.classList.remove(CLS_MANUALBLUR, CLS_CLICKBLUR);
            });
            takeObserverRecords();
            schedulePeekTimeout(keyEl);
        }
        else if (!next) {
            clearPeekTimer(keyEl);
        }
        return true;
    }
    if (ownedManualBlurEls.has(target) || ownedClickBlurEls.has(target)) {
        const isManual = ownedManualBlurEls.has(target);
        const isClick = ownedClickBlurEls.has(target);
        const isRev = revealedMaskEls.has(target);
        const next = forceReveal !== undefined ? forceReveal : !isRev;
        if (next && !isRev && (isManual || isClick)) {
            revealedMeta.set(target, { manual: isManual, click: isClick });
            revealedMaskEls.add(target);
            clearProtectedStyleProps(target, true);
            withInternalMutation(() => {
                target.classList.remove(CLS_MANUALBLUR, CLS_CLICKBLUR);
            });
            if (ownedAttrEls.has(target))
                temporarilyRestoreAttrs(target);
            takeObserverRecords();
            schedulePeekTimeout(keyEl);
        }
        else if (!next && isRev) {
            clearPeekTimer(keyEl);
            const meta = revealedMeta.get(target);
            revealedMaskEls.delete(target);
            withInternalMutation(() => {
                if (meta?.manual || ownedManualBlurEls.has(target)) {
                    target.classList.add(CLS_MANUALBLUR);
                    ownedManualBlurEls.add(target);
                }
                if (meta?.click || ownedClickBlurEls.has(target)) {
                    target.classList.add(CLS_CLICKBLUR);
                    ownedClickBlurEls.add(target);
                }
            });
            if (ownedAttrEls.has(target))
                reapplyRedactedAttrs(target);
            takeObserverRecords();
        }
        return true;
    }
    if (ownedAttrEls.has(target)) {
        const isRev = revealedAttrEls.has(target);
        const next = forceReveal !== undefined ? forceReveal : !isRev;
        if (next && !isRev) {
            temporarilyRestoreAttrs(target);
            schedulePeekTimeout(keyEl);
        }
        else if (!next && isRev) {
            clearPeekTimer(keyEl);
            reapplyRedactedAttrs(target);
        }
        takeObserverRecords();
        return true;
    }
    return false;
}
function findInteractiveTargetFromEvent(e) {
    const path = typeof e.composedPath === "function" ? e.composedPath() : [e.target];
    for (const node of path) {
        if (!node || node.nodeType !== 1)
            continue;
        const match = closestOwnedComposed(node, isOwnedProtected);
        if (match)
            return match;
    }
    for (const node of path) {
        if (!node || node.nodeType !== 1)
            continue;
        const attrMatch = closestOwnedComposed(node, (n) => ownedAttrEls.has(n));
        if (attrMatch)
            return attrMatch;
    }
    return null;
}
function rehideAllRevealed() {
    clearAllPeekTimers();
    let changed = false;
    const seenGroups = new Set();
    for (const el of Array.from(ownedMaskSpans)) {
        if (!el.isConnected || !revealedMaskEls.has(el))
            continue;
        const grp = maskGroups.get(el);
        if (grp) {
            if (seenGroups.has(grp))
                continue;
            seenGroups.add(grp);
        }
        setAutoElementRevealed(el, false);
        changed = true;
    }
    for (const el of Array.from(ownedReadonlyInputs)) {
        if (!el.isConnected || !revealedMaskEls.has(el))
            continue;
        setAutoElementRevealed(el, false);
        changed = true;
    }
    for (const el of Array.from(ownedClickBlurEls)) {
        if (!el.isConnected || !revealedMaskEls.has(el))
            continue;
        if (toggleElementReveal(el, false))
            changed = true;
    }
    for (const el of Array.from(ownedManualBlurEls)) {
        if (!el.isConnected || !revealedMaskEls.has(el))
            continue;
        if (toggleElementReveal(el, false))
            changed = true;
    }
    for (const el of Array.from(ownedAttrEls)) {
        if (!el.isConnected || !revealedAttrEls.has(el))
            continue;
        if (reapplyRedactedAttrs(el))
            changed = true;
    }
    if (changed) {
        takeObserverRecords();
        if (isExtensionContextValid())
            reportBadge(true);
    }
    return changed;
}
function onDocumentKeyDown(e) {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return;
    }
    if (!e.isTrusted)
        return;
    if (panicOn && e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        if (panicOverlayEl && panicOverlayEl.isConnected) {
            try { panicOverlayEl.focus?.({ preventScroll: true }); } catch (_) { /* ignore */ }
        }
        return;
    }
    if (e.key !== "Escape" || pickMode || panicOn || e.defaultPrevented)
        return;
    try {
        if (refreshOpenModalDialogs().length > 0 || document.querySelector('dialog[open], [aria-modal="true"]'))
            return;
    }
    catch {
        /* ignore */
    }
    rehideAllRevealed();
}
function onDocumentClick(e) {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return;
    }
    if (!e.isTrusted || pickMode)
        return;
    if (!e.altKey) {
        if (!panicOn && peekTimers.size > 0) {
            const target = findInteractiveTargetFromEvent(e);
            const insideRevealed = Boolean(target && (revealedMaskEls.has(target) || revealedAttrEls.has(target)));
            if (!insideRevealed)
                rehideAllRevealed();
        }
        return;
    }
    const target = findInteractiveTargetFromEvent(e);
    if (!target)
        return;
    e.preventDefault();
    e.stopPropagation();
    toggleElementReveal(target);
    reportBadge(true);
}
function onDocumentContextMenu(e) {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return;
    }
    if (!e.isTrusted)
        return;
    const path = typeof e.composedPath === "function" ? e.composedPath() : [e.target];
    let el = null;
    for (const node of path) {
        if (!node)
            continue;
        if (node.nodeType === 1) {
            el = node;
            break;
        }
        if (node.nodeType === 3 && node.parentElement) {
            el = node.parentElement;
            break;
        }
    }
    if (el && el.closest?.("svg"))
        el = el.closest("svg");
    lastContextTarget = el;
}
function onReadonlyInputEvent(e) {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return;
    }
    if (!autoEnabled)
        return;
    const t = e.target;
    if (t && t.nodeType === 1) {
        if (e.type === "focus" && ownedReadonlyInputs.has(t) && !revealedMaskEls.has(t)) {
            try {
                if (typeof t.blur === "function")
                    t.blur();
            }
            catch {
                /* ignore */
            }
            return;
        }
        if (isEligibleReadonlyInput(t) || ownedReadonlyInputs.has(t)) {
            pending.add(t);
            scheduleScan();
        }
    }
}
document.addEventListener("click", onDocumentClick, true);
document.addEventListener("contextmenu", onDocumentContextMenu, true);
document.addEventListener("keydown", onDocumentKeyDown, true);
for (const evName of ["change", "focus", "blur"]) {
    document.addEventListener(evName, onReadonlyInputEvent, true);
}
function applyManualBlur(el) {
    if (!isExtensionContextValid() || !el || !el.isConnected || el === document.documentElement || el === document.body)
        return false;
    if (panicOverlayEl && (el === panicOverlayEl || panicOverlayEl.contains(el)))
        return false;
    const rootNode = el.getRootNode?.();
    if (rootNode instanceof ShadowRoot) {
        injectStyles(rootNode);
        attachObserver(rootNode);
    }
    revealedMaskEls.delete(el);
    ownedManualBlurEls.add(el);
    withInternalMutation(() => {
        el.classList.add(CLS_MANUALBLUR);
    });
    takeObserverRecords();
    return true;
}
function applyContextUnblur(el) {
    if (!el || !el.isConnected)
        return false;
    let acted = false;
    let curManual = closestOwnedComposed(el, (n) => ownedManualBlurEls.has(n));
    while (curManual) {
        const nextManual = closestOwnedComposed(parentComposed(curManual), (n) => ownedManualBlurEls.has(n));
        ownedManualBlurEls.delete(curManual);
        withInternalMutation(() => {
            curManual.classList.remove(CLS_MANUALBLUR);
        });
        const meta = revealedMeta.get(curManual);
        if (meta)
            meta.hadManual = false;
        if (!isOwnedAutoMask(curManual) && !ownedClickBlurEls.has(curManual)) {
            revealedMaskEls.delete(curManual);
            clearProtectedStyleProps(curManual, true);
        }
        acted = true;
        curManual = nextManual;
    }
    const masked = closestOwnedComposed(el, isOwnedAutoMask);
    if (masked) {
        toggleElementReveal(masked, true);
        acted = true;
    }
    let curClick = closestOwnedComposed(el, (n) => ownedClickBlurEls.has(n));
    while (curClick) {
        const nextClick = closestOwnedComposed(parentComposed(curClick), (n) => ownedClickBlurEls.has(n));
        toggleElementReveal(curClick, true);
        acted = true;
        curClick = nextClick;
    }
    takeObserverRecords();
    return acted;
}
function resetOverridesIn(root) {
    for (const el of Array.from(ownedManualBlurEls)) {
        if (!isElementInRoot(el, root))
            continue;
        ownedManualBlurEls.delete(el);
        withInternalMutation(() => {
            el.classList.remove(CLS_MANUALBLUR);
        });
        const meta = revealedMeta.get(el);
        if (meta) {
            meta.hadManual = false;
            meta.manual = false;
        }
        if (!isOwnedAutoMask(el) && !ownedClickBlurEls.has(el)) {
            revealedMaskEls.delete(el);
            revealedMeta.delete(el);
            clearProtectedStyleProps(el, true);
        }
    }
    for (const el of Array.from(ownedClickBlurEls)) {
        if (!isElementInRoot(el, root))
            continue;
        ownedClickBlurEls.delete(el);
        withInternalMutation(() => {
            el.classList.remove(CLS_CLICKBLUR);
        });
        const meta = revealedMeta.get(el);
        if (meta) {
            meta.hadClick = false;
            meta.click = false;
        }
        if (!isOwnedAutoMask(el)) {
            revealedMaskEls.delete(el);
            revealedMeta.delete(el);
            clearProtectedStyleProps(el, true);
        }
    }
    const seenGroups = new Set();
    for (const el of Array.from(ownedMaskSpans)) {
        if (!isElementInRoot(el, root) || !revealedMaskEls.has(el))
            continue;
        const meta = revealedMeta.get(el);
        if (meta) {
            meta.hadManual = false;
            meta.hadClick = false;
        }
        const grp = maskGroups.get(el);
        if (grp) {
            if (seenGroups.has(grp))
                continue;
            seenGroups.add(grp);
        }
        setAutoElementRevealed(el, false);
    }
    for (const el of Array.from(ownedReadonlyInputs)) {
        if (!isElementInRoot(el, root) || !revealedMaskEls.has(el))
            continue;
        const meta = revealedMeta.get(el);
        if (meta) {
            meta.hadManual = false;
            meta.hadClick = false;
        }
        setAutoElementRevealed(el, false);
    }
    takeObserverRecords();
}
function resetAllPageOverrides() {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return;
    }
    clickblurGen++;
    rememberedSelectors = [];
    rememberedLoaded = true;
    const origin = getPersistableOrigin();
    if (origin) {
        void (async () => {
            let res;
            let noReceiver = false;
            if (typeof chrome?.runtime?.sendMessage !== "function") {
                noReceiver = true;
            }
            else {
                try {
                    res = await chrome.runtime.sendMessage({
                        type: "leakveil:clearOriginClickblur",
                        origin,
                    });
                }
                catch (err) {
                    if (isContextInvalidatedError(err) || !isExtensionContextValid()) {
                        teardownInvalidatedContext();
                        return;
                    }
                    if (isNoReceiverError(err))
                        noReceiver = true;
                    else
                        return;
                }
            }
            if (!isExtensionContextValid()) {
                teardownInvalidatedContext();
                return;
            }
            if (res && (res.ok === true || res.ok === false))
                return;
            const allowFallback = noReceiver ||
                res === undefined ||
                (res && typeof res === "object" && !hasOwn(res, "ok"));
            if (!allowFallback)
                return;
            try {
                const all = ((await chrome.storage.local.get(CLICKBLUR_KEY))[CLICKBLUR_KEY] || {});
                if (hasOwn(all, origin)) {
                    delete all[origin];
                    await chrome.storage.local.set({ [CLICKBLUR_KEY]: all });
                }
            }
            catch (err) {
                if (isContextInvalidatedError(err) || !isExtensionContextValid())
                    teardownInvalidatedContext();
            }
        })();
    }
    pruneDisconnectedShadowRoots();
    pruneDisconnectedOwned();
    resetOverridesIn(document);
    for (const root of observedRoots.keys()) {
        if (root instanceof ShadowRoot)
            resetOverridesIn(root);
    }
    reportBadge(true);
    requestReinit();
}
// ------------------------------------------------------------------ panic ----
let panicOn = false;
let panicOverlayEl = null; // private reference: a page-owned element with the same id must not count as ours
let panicPreviousFocus = null;
let openModalDialogs = [];
const PANIC_STYLES = {
    position: "fixed", inset: "0", "z-index": "2147483647",
    width: "100vw", height: "100vh", margin: "0", padding: "0", border: "0",
    "box-sizing": "border-box", "max-width": "none", "max-height": "none",
    overflow: "hidden",
    background: "#0d1117", display: "flex", "align-items": "center",
    "justify-content": "center", color: "#8b949e", font: "14px/1.4 monospace",
    cursor: "pointer", "pointer-events": "auto",
    opacity: "1", visibility: "visible", filter: "none",
    transform: "none", scale: "none", translate: "none", rotate: "none",
    "clip-path": "none", "mask-image": "none", "mix-blend-mode": "normal",
    "content-visibility": "visible",
};
const expectedPanicStyleText = new WeakMap();
function applyPanicStyles(el) {
    // inline with !important: no global #id rule that would style page-owned elements.
    // the popover UA sheet sets width/height fit-content, margin auto, padding and a
    // border, so the box is pinned back to the full viewport here as well.
    if (!el || !el.style)
        return false;
    const expected = expectedPanicStyleText.get(el);
    if (expected && el.style.cssText === expected)
        return false;
    withInternalMutation(() => {
        el.style.cssText = "";
        for (const [name, value] of Object.entries(PANIC_STYLES)) {
            el.style.setProperty(name, value, "important");
        }
    });
    expectedPanicStyleText.set(el, el.style.cssText);
    return true;
}
function panicOverlayInTopLayer(el) {
    try { return el.matches(":popover-open"); } catch (_) { return false; }
}
function refreshOpenModalDialogs() {
    if (typeof document === "undefined" || !document)
        return openModalDialogs;
    const liveModals = new Set();
    const roots = [document];
    for (const root of observedRoots.keys()) {
        if (root instanceof ShadowRoot && root.host?.isConnected)
            roots.push(root);
    }
    for (const root of roots) {
        try {
            root.querySelectorAll("dialog:modal").forEach((d) => {
                if (d.isConnected)
                    liveModals.add(d);
            });
        }
        catch (_) { /* :modal unsupported */ }
    }
    openModalDialogs = openModalDialogs.filter((d) => d.isConnected && liveModals.has(d));
    for (const d of liveModals) {
        if (!openModalDialogs.includes(d))
            openModalDialogs.push(d);
    }
    return openModalDialogs;
}
function panicMountPoint() {
    // an open modal <dialog> makes the rest of the document inert, top-layer
    // elements included: the cover would paint over the dialog but no longer be
    // hit-testable/clickable. mounting inside the topmost modal keeps it live.
    if (typeof document === "undefined" || !document)
        return null;
    const modals = refreshOpenModalDialogs();
    if (modals.length)
        return modals[modals.length - 1];
    return document.documentElement || null;
}
function onPopoverToggle(e) {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return;
    }
    if (!panicOn || !panicOverlayEl || !panicOverlayEl.isConnected)
        return;
    if (e.target === panicOverlayEl) {
        if (e.newState === "closed" && panicOverlayEl.hasAttribute("popover")) {
            try { panicOverlayEl.showPopover(); } catch (_) { }
        }
        return;
    }
    if (e.newState !== "open")
        return;
    if (!e.target || upperTag(e.target) === "DETAILS" || !e.target.hasAttribute?.("popover"))
        return;
    if (panicOverlayEl.hasAttribute("popover")) {
        try { panicOverlayEl.hidePopover(); } catch (_) { }
        try { panicOverlayEl.showPopover(); } catch (_) { }
    }
}
document.addEventListener("toggle", onPopoverToggle, true);
function showPanicOverlay() {
    const mount = panicMountPoint();
    if (!mount)
        return null;
    try {
        if (!panicPreviousFocus && document.activeElement &&
            document.activeElement !== document.body &&
            document.activeElement !== document.documentElement &&
            document.activeElement !== panicOverlayEl) {
            panicPreviousFocus = document.activeElement;
        }
        if (document.activeElement && typeof document.activeElement.blur === "function")
            document.activeElement.blur();
    }
    catch (_) { /* ignore */ }
    const el = document.createElement("div");
    el.id = PANIC_OVERLAY_ID;
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", "LeakVeil panic screen cover. Click or press Ctrl+Shift+X to dismiss.");
    el.tabIndex = -1;
    el.textContent = "LeakVeil panic mode - press panic shortcut or click to dismiss";
    applyPanicStyles(el);
    el.addEventListener("click", (e) => {
        if (!isExtensionContextValid()) {
            teardownInvalidatedContext();
            return;
        }
        if (!e.isTrusted)
            return;
        e.preventDefault();
        e.stopPropagation();
        togglePanic(false);
        safeRuntimeNotify({ type: "leakveil:panic-dismiss" });
    });
    withInternalMutation(() => {
        mount.appendChild(el);
    });
    // top layer: a z-index, however large, does not cover <dialog>.showModal() or
    // popovers. manual popover = no light dismiss, our own click handler closes it.
    if (typeof el.showPopover === "function") {
        try {
            el.setAttribute("popover", "manual");
            el.showPopover();
        }
        catch (_) {
            el.removeAttribute("popover"); // plain fixed div fallback
        }
    }
    try {
        el.focus?.({ preventScroll: true });
    }
    catch (_) { /* ignore */ }
    return el;
}
function togglePanic(force) {
    const visible = !!panicOverlayEl && panicOverlayEl.isConnected;
    const shouldEnable = force !== undefined ? force : !visible;
    panicOn = shouldEnable;
    if (shouldEnable) {
        if (!isExtensionContextValid()) {
            panicOn = false;
            return;
        }
        rehideAllRevealed();
        if (document.documentElement)
            collectShadowRoots(document.documentElement, []);
        if (!visible) {
            panicOverlayEl = showPanicOverlay();
        }
        else {
            applyPanicStyles(panicOverlayEl);
            if (panicOverlayEl.hasAttribute("popover") && !panicOverlayInTopLayer(panicOverlayEl)) {
                try { panicOverlayEl.showPopover(); } catch (_) { } // page closed it: reopen
            }
        }
        takeObserverRecords();
    }
    else if (panicOverlayEl) {
        rehideAllRevealed();
        try { panicOverlayEl.hidePopover(); } catch (_) { }
        withInternalMutation(() => {
            panicOverlayEl.remove();
        });
        panicOverlayEl = null;
        takeObserverRecords();
        const prevFocus = panicPreviousFocus;
        panicPreviousFocus = null;
        if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === "function" &&
            !isOwnedProtected(prevFocus) && prevFocus !== document.body) {
            try { prevFocus.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
        }
    }
}
function syncPanicOverlay() {
    if (!panicOn)
        return false;
    if (!panicOverlayEl || !panicOverlayEl.isConnected) {
        togglePanic(true);
        return true;
    }
    let changed = applyPanicStyles(panicOverlayEl);
    const mount = panicMountPoint();
    if (!mount)
        return changed;
    if (panicOverlayEl.parentNode !== mount) {
        if (panicOverlayEl.hasAttribute("popover")) {
            try { panicOverlayEl.hidePopover(); } catch (_) { }
        }
        withInternalMutation(() => {
            mount.appendChild(panicOverlayEl);
        });
        changed = true;
        if (typeof panicOverlayEl.showPopover === "function") {
            try {
                panicOverlayEl.setAttribute("popover", "manual");
                panicOverlayEl.showPopover();
            }
            catch (_) {
                panicOverlayEl.removeAttribute("popover");
            }
        }
    }
    else if (panicOverlayEl.hasAttribute("popover") && !panicOverlayInTopLayer(panicOverlayEl)) {
        try { panicOverlayEl.showPopover(); } catch (_) { }
        changed = true;
    }
    return changed;
}
// ---------------------------------------------------------------- messages ----
function countLiveMasks() {
    pruneDisconnectedShadowRoots();
    pruneDisconnectedOwned();
    const seenGroups = new Set();
    const countedEls = new Set();
    let count = 0;
    for (const el of ownedMaskSpans) {
        if (!el.isConnected || revealedMaskEls.has(el))
            continue;
        countedEls.add(el);
        if (ownedAttrEls.size > 0) {
            let anc = el.parentElement;
            while (anc && anc !== document.body && anc !== document.documentElement) {
                if (ownedAttrEls.has(anc)) {
                    countedEls.add(anc);
                    break;
                }
                anc = anc.parentElement;
            }
        }
        const grp = maskGroups.get(el);
        if (grp) {
            if (seenGroups.has(grp))
                continue;
            seenGroups.add(grp);
        }
        count += spanHitCountMap.get(el) || 1;
    }
    for (const el of ownedReadonlyInputs) {
        if (!el.isConnected || revealedMaskEls.has(el) || countedEls.has(el))
            continue;
        countedEls.add(el);
        count++;
    }
    for (const el of ownedOptionEls) {
        if (!el.isConnected || countedEls.has(el))
            continue;
        countedEls.add(el);
        count++;
    }
    for (const el of ownedClickBlurEls) {
        if (!el.isConnected || revealedMaskEls.has(el) || countedEls.has(el))
            continue;
        countedEls.add(el);
        count++;
    }
    for (const el of ownedManualBlurEls) {
        if (!el.isConnected || revealedMaskEls.has(el) || countedEls.has(el))
            continue;
        countedEls.add(el);
        count++;
    }
    for (const el of ownedAttrEls) {
        if (!el.isConnected || revealedAttrEls.has(el) || revealedMaskEls.has(el) || countedEls.has(el))
            continue;
        countedEls.add(el);
        count++;
    }
    return count;
}
let badgeTimer = null;
let lastBadgeKey = "";
let hasSentInitialBadge = false;
function emitBadgeUpdate() {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return;
    }
    const count = countLiveMasks();
    const key = `${count}|${sitePaused ? 1 : 0}|${autoEnabled ? 1 : 0}|${appliedRevision}`;
    if (key === lastBadgeKey)
        return;
    lastBadgeKey = key;
    const initial = !hasSentInitialBadge;
    hasSentInitialBadge = true;
    const rollbackOnFail = (err) => {
        if (isContextInvalidatedError(err) || !isExtensionContextValid()) {
            teardownInvalidatedContext();
            return;
        }
        if (lastBadgeKey === key)
            lastBadgeKey = "";
        if (initial)
            hasSentInitialBadge = false;
    };
    try {
        Promise.resolve(chrome.runtime.sendMessage({
            type: "leakveil:badgeUpdate",
            count,
            sitePaused,
            enabled: autoEnabled,
            appliedRevision,
            initial,
        })).catch(rollbackOnFail);
    }
    catch (err) {
        rollbackOnFail(err);
    }
}
function reportBadge(immediate = false) {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return;
    }
    if (immediate) {
        clearTimeout(badgeTimer);
        badgeTimer = null;
        emitBadgeUpdate();
        return;
    }
    clearTimeout(badgeTimer);
    badgeTimer = setTimeout(() => {
        badgeTimer = null;
        if (!isExtensionContextValid()) {
            teardownInvalidatedContext();
            return;
        }
        emitBadgeUpdate();
    }, 30);
}
function onRuntimeMessage(msg, sender, sendResponse) {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return false;
    }
    if (sender && sender.id && sender.id !== chrome.runtime.id)
        return false;
    switch (msg?.type) {
        case "leakveil:panic":
            togglePanic(typeof msg.state === "boolean" ? msg.state : undefined);
            sendResponse({ ok: true, panicOn });
            break;
        case "leakveil:pickStart":
            enablePickMode();
            sendResponse({ ok: true });
            break;
        case "leakveil:pickStop":
            disablePickMode();
            sendResponse({ ok: true });
            break;
        case "leakveil:settingsChanged":
            clearTimeout(settingsRescanTimer);
            settingsRescanTimer = null;
            requestReinit();
            sendResponse({ ok: true });
            break;
        case "leakveil:getState":
            sendResponse({
                ok: true,
                masked: countLiveMasks(),
                enabled: autoEnabled,
                appliedRevision,
                panicOn,
                hostname: getEffectiveHostname(),
                sitePaused,
            });
            break;
        case "leakveil:contextBlur": {
            if (lastContextTarget && !lastContextTarget.isConnected)
                lastContextTarget = null;
            const applied = applyManualBlur(lastContextTarget);
            if (applied)
                reportBadge(true);
            sendResponse({ ok: true, applied });
            break;
        }
        case "leakveil:contextUnblur": {
            if (lastContextTarget && !lastContextTarget.isConnected)
                lastContextTarget = null;
            const applied = applyContextUnblur(lastContextTarget);
            if (applied)
                reportBadge(true);
            sendResponse({ ok: true, applied });
            break;
        }
        case "leakveil:resetOverrides":
            resetAllPageOverrides();
            sendResponse({ ok: true });
            break;
        default:
            break;
    }
    return false;
}
chrome.runtime.onMessage.addListener(onRuntimeMessage);
// Live settings propagation: options/popup writes take effect on open pages
// without a reload or a per-tab message. Debounced (one logical change can
// produce several storage writes) and coalesced (never two rescans at once).
let initRunning = false;
let initAgain = false;
let initialized = false;
let appliedRevision = 0;
function requestReinit() {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return;
    }
    initAgain = true;
    if (!initRunning)
        void runInitLoop().catch((error) => {
            if (isContextInvalidatedError(error) || !isExtensionContextValid())
                teardownInvalidatedContext();
            else
                console.error("LeakVeil reinitialization failed", error);
        });
}
async function runInitLoop() {
    initRunning = true;
    try {
        while (initAgain) {
            if (!isExtensionContextValid()) {
                teardownInvalidatedContext();
                return;
            }
            initAgain = false;
            await init(initialized);
            if (!isExtensionContextValid()) {
                teardownInvalidatedContext();
                return;
            }
            initialized = true;
        }
    }
    finally {
        initRunning = false;
        if (initAgain && isExtensionContextValid())
            void runInitLoop().catch((error) => {
                if (isContextInvalidatedError(error) || !isExtensionContextValid())
                    teardownInvalidatedContext();
                else
                    console.error("LeakVeil reinitialization failed", error);
            });
    }
}
let settingsRescanTimer = null;
function onStorageChanged(changes, area) {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return;
    }
    if (area !== "local")
        return;
    if (changes[CLICKBLUR_KEY]) {
        const origin = getPersistableOrigin();
        if (origin) {
            clickblurGen++;
            const nextList = changes[CLICKBLUR_KEY].newValue?.[origin];
            rememberedSelectors = Array.isArray(nextList)
                ? nextList.filter((s) => typeof s === "string" && s.trim().length > 0 && s.length <= MAX_SELECTOR_LEN)
                : [];
            rememberedLoaded = true;
            clearClickBlurredIn(document);
            for (const root of observedRoots.keys()) {
                if (root instanceof ShadowRoot)
                    clearClickBlurredIn(root);
            }
            if (!sitePaused)
                applyRemembered();
            takeObserverRecords();
            reportBadge();
        }
    }
    if (changes[SETTINGS_KEY]) {
        clearTimeout(settingsRescanTimer);
        settingsRescanTimer = setTimeout(() => {
            settingsRescanTimer = null;
            if (!isExtensionContextValid()) {
                teardownInvalidatedContext();
                return;
            }
            requestReinit();
        }, 150);
    }
}
chrome.storage?.onChanged?.addListener?.(onStorageChanged);
function maskStillMatchesPatterns(el, grp) {
    const tag = upperTag(el);
    if (tag === "INPUT" || tag === "TEXTAREA") {
        const val = el.value || "";
        return isEligibleReadonlyInput(el) && val.trim().length > 0 && findHits(val).length > 0;
    }
    if (grp && grp.length > 1) {
        if (grp.some((m) => !m.isConnected))
            return false;
        const fullOrig = grp.map((m) => originalMaskText.get(m) ?? m.textContent ?? "").join("");
        return fullOrig.trim().length > 0 && findHits(fullOrig).length > 0;
    }
    const orig = originalMaskText.get(el) ?? el.textContent ?? "";
    return orig.trim().length > 0 && findHits(orig).length > 0;
}
function restoreMasksIn(root, { keepRevealed = false } = {}) {
    const keptGroups = new Set();
    const strippedGroups = new Set();
    for (const el of Array.from(ownedMaskSpans)) {
        if (!isElementInRoot(el, root))
            continue;
        const grp = maskGroups.get(el);
        if (keepRevealed && revealedMaskEls.has(el)) {
            if (grp) {
                if (keptGroups.has(grp))
                    continue;
                if (!strippedGroups.has(grp) && maskStillMatchesPatterns(el, grp)) {
                    keptGroups.add(grp);
                    continue;
                }
                strippedGroups.add(grp);
            }
            else if (maskStillMatchesPatterns(el, null)) {
                continue;
            }
        }
        stripAutoMaskFromElement(el, true);
    }
    for (const el of Array.from(ownedReadonlyInputs)) {
        if (!isElementInRoot(el, root))
            continue;
        if (keepRevealed && revealedMaskEls.has(el) && maskStillMatchesPatterns(el, null))
            continue;
        unmaskReadonlyInput(el);
        revealedMaskEls.delete(el);
        revealedMeta.delete(el);
    }
    restoreOptionsIn(root);
    restoreAttributesIn(root, { keepRevealed });
}
function getEffectiveHostname() {
    const direct = normalizeHostname(location.hostname || "");
    if (direct)
        return direct;
    let cur = window;
    for (let depth = 0; depth < 16; depth++) {
        try {
            const parent = cur.parent;
            if (!parent || parent === cur)
                break;
            cur = parent;
            const host = normalizeHostname(cur.location?.hostname || "");
            if (host)
                return host;
        }
        catch {
            break;
        }
    }
    try {
        if (document.referrer)
            return normalizeHostname(new URL(document.referrer).hostname || "");
    }
    catch {
        /* invalid referrer */
    }
    return "";
}
// -------------------------------------------------------------------- init ----
let lastActiveProfileKey = null;
let domContentLoadedBound = false;
let windowLoadBound = false;
let shadowCatchupScheduled = false;
const shadowCatchupTimers = [];
let shadowSweepInterval = null;
let shadowSweepWalker = null;
function discoverShadowRootsBudgeted(root, budgetMs) {
    if (!root || !isExtensionContextValid())
        return [];
    const doc = root instanceof Document ? root : root.ownerDocument;
    if (!doc)
        return [];
    if (!shadowSweepWalker) {
        shadowSweepWalker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    }
    const deadline = nowMs() + budgetMs;
    const newlyFound = [];
    let steps = 0;
    let el;
    while ((el = shadowSweepWalker.nextNode())) {
        if (el.shadowRoot) {
            const sr = el.shadowRoot;
            const isNew = !observedRoots.has(sr);
            injectStyles(sr);
            attachObserver(sr);
            if (isNew)
                newlyFound.push(sr);
            const nested = discoverShadowRootsIn(sr, { deadline });
            for (const nsr of nested)
                newlyFound.push(nsr);
        }
        if ((++steps & 31) === 0 && nowMs() >= deadline)
            return newlyFound;
    }
    shadowSweepWalker = null;
    return newlyFound;
}
function stopShadowSweep() {
    shadowSweepWalker = null;
    if (shadowSweepInterval !== null) {
        clearInterval(shadowSweepInterval);
        shadowSweepInterval = null;
    }
}
function startShadowSweep() {
    if (shadowSweepInterval !== null || !isExtensionContextValid())
        return;
    shadowSweepInterval = setInterval(() => {
        if (!isExtensionContextValid()) {
            teardownInvalidatedContext();
            return;
        }
        if (!autoEnabled || sitePaused || patterns.length === 0 || document.hidden || !document.documentElement)
            return;
        const newlyFound = discoverShadowRootsBudgeted(document.documentElement, SHADOW_SWEEP_BUDGET_MS);
        if (!newlyFound.length)
            return;
        let changed = 0;
        for (const sr of newlyFound)
            changed += scanRoot(sr, { deferPixelate: true });
        if (changed > 0 || activeScanJobs.length > 0) {
            takeObserverRecords();
            reportBadge();
        }
    }, SHADOW_SWEEP_INTERVAL_MS);
}
function runShadowCatchup() {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return;
    }
    if (!autoEnabled || patterns.length === 0 || !document.documentElement)
        return;
    const newlyFound = discoverShadowRootsIn(document.documentElement, { deadline: nowMs() + SYNC_SCAN_BUDGET_MS });
    if (!newlyFound.length)
        return;
    let changed = 0;
    for (const sr of newlyFound)
        changed += scanRoot(sr, { deferPixelate: true });
    if (!sitePaused)
        applyRemembered(document);
    takeObserverRecords();
    if (changed > 0 || activeScanJobs.length > 0)
        reportBadge();
}
function scheduleShadowCatchups() {
    if (shadowCatchupScheduled)
        return;
    shadowCatchupScheduled = true;
    for (const delay of [500, 1500]) {
        shadowCatchupTimers.push(setTimeout(runShadowCatchup, delay));
    }
}
function onWindowLoad() {
    runShadowCatchup();
}
function onDomContentLoaded() {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return;
    }
    injectStyles();
    if (autoEnabled && document.documentElement) {
        const veilBudget = !bootVeilLifted
            ? Math.min(INITIAL_VEIL_SCAN_BUDGET_MS, Math.max(SYNC_SCAN_BUDGET_MS, BOOT_VEIL_TIMEOUT_MS - (nowMs() - bootVeilStartedAt) - 20))
            : SYNC_SCAN_BUDGET_MS;
        discoverShadowRootsIn(document.documentElement, { deadline: nowMs() + Math.min(SYNC_SCAN_BUDGET_MS, veilBudget) });
        scanRoot(document.documentElement, { deferPixelate: true, budgetMs: veilBudget });
    }
    if (!sitePaused) {
        applyRemembered();
    }
    takeObserverRecords();
    if (activeScanJobs.length === 0 || !autoEnabled || sitePaused)
        liftBootVeil();
    lastBadgeKey = "";
    reportBadge(true);
}
async function init(rescan = false) {
    let initFailed = false;
    try {
        if (!isExtensionContextValid()) {
            teardownInvalidatedContext();
            return;
        }
        injectStyles();
        const needClickblur = !rememberedLoaded;
        const cbGen = needClickblur ? ++clickblurGen : 0;
        const cbOrigin = needClickblur ? getPersistableOrigin() : "";
        let storageRes = null;
        try {
            storageRes = await chrome.storage.local.get(
                needClickblur ? [SETTINGS_KEY, CLICKBLUR_KEY] : SETTINGS_KEY,
            );
        }
        catch (err) {
            if (isContextInvalidatedError(err) || !isExtensionContextValid()) {
                teardownInvalidatedContext();
                return;
            }
            storageRes = null;
        }
        if (!isExtensionContextValid()) {
            teardownInvalidatedContext();
            return;
        }
        const raw = storageRes?.[SETTINGS_KEY];
        if (needClickblur && cbGen === clickblurGen) {
            rememberedSelectors = parseClickblurForOrigin(storageRes?.[CLICKBLUR_KEY], cbOrigin);
            rememberedLoaded = true;
        }
        injectStyles();
        const settings = normalizeSettings(raw);
        if (raw && typeof raw === "object" && !Array.isArray(raw) && hasOwn(raw, "revision"))
            appliedRevision = settings.revision;
        const firstKey = Object.keys(settings.profiles)[0];
        const activeProfileKey = hasOwn(settings.profiles, settings.activeProfileId) ? settings.activeProfileId : (firstKey || "default");
        const rawProfile = hasOwn(settings.profiles, activeProfileKey) ? settings.profiles[activeProfileKey] : DEFAULT_PROFILE;
        const profileEnabled = rawProfile.enabled;
        const profileMode = hasOwn(modeClasses, rawProfile.mode) ? rawProfile.mode : DEFAULT_PROFILE.mode;
        const host = getEffectiveHostname();
        sitePaused = !!host && settings.pausedHosts.includes(host);
        autoEnabled = profileEnabled && !sitePaused;
        currentMode = profileMode;
        if (!autoEnabled || currentMode !== "fake" || (lastActiveProfileKey !== null && lastActiveProfileKey !== activeProfileKey)) {
            clearFakeCache();
        }
        if (!autoEnabled || currentMode !== "pixelate") {
            cancelRafPixelate();
        }
        lastActiveProfileKey = activeProfileKey;
        patterns = buildPatterns(rawProfile);
        pruneDisconnectedShadowRoots();
        pruneDisconnectedOwned();
        if (rescan) {
            pending.clear();
            pendingAttrEls.clear();
            pendingClickBlurRoots.clear();
            activeScanJobs.length = 0;
            cancelWorkFrame();
            clearAllPeekTimers();
            clearAllRemaskRecoveryTimers();
            remaskAttempts = new WeakMap();
            shadowSweepWalker = null;
            readonlyScanNeeded = false;
            clickBlurPending = false;
            cancelRafPixelate();
            // strip old masks so mode/settings changes take effect, in the light
            // DOM and every observed open shadow root
            restoreMasksIn(document, { keepRevealed: autoEnabled });
            for (const root of observedRoots.keys()) {
                if (root instanceof ShadowRoot)
                    restoreMasksIn(root, { keepRevealed: autoEnabled });
            }
        }
        if (!observedRoots.has(document)) {
            attachObserver(document);
        }
        if (!autoEnabled || sitePaused) {
            clearAllRemaskRecoveryTimers();
            stopShadowSweep();
            if (sitePaused) {
                clearClickBlurredIn(document);
                for (const root of observedRoots.keys()) {
                    if (root instanceof ShadowRoot)
                        clearClickBlurredIn(root);
                }
            }
            else {
                applyRemembered();
            }
            takeObserverRecords();
            liftBootVeil();
            reportBadge(true);
        }
        else {
            if (document.documentElement) {
                const veilBudget = !bootVeilLifted
                    ? Math.min(INITIAL_VEIL_SCAN_BUDGET_MS, Math.max(SYNC_SCAN_BUDGET_MS, BOOT_VEIL_TIMEOUT_MS - (nowMs() - bootVeilStartedAt) - 20))
                    : SYNC_SCAN_BUDGET_MS;
                scanRoot(document.documentElement, { deferPixelate: true, budgetMs: veilBudget });
            }
            applyRemembered();
            takeObserverRecords();
            if (activeScanJobs.length === 0)
                liftBootVeil();
            if (patterns.length > 0)
                startShadowSweep();
            else
                stopShadowSweep();
            reportBadge(true);
        }
        if (document.readyState === "loading" && !domContentLoadedBound) {
            domContentLoadedBound = true;
            document.addEventListener("DOMContentLoaded", onDomContentLoaded, { once: true });
        }
        if (document.readyState !== "complete" && !windowLoadBound) {
            windowLoadBound = true;
            window.addEventListener("load", onWindowLoad, { once: true });
        }
        scheduleShadowCatchups();
    }
    catch (err) {
        initFailed = true;
        throw err;
    }
    finally {
        if (initFailed || activeScanJobs.length === 0 || !autoEnabled || sitePaused)
            liftBootVeil();
    }
}
function onPageHide() {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return;
    }
    disablePickMode();
    let isSubframe = false;
    try {
        isSubframe = window !== window.top;
    }
    catch {
        isSubframe = true;
    }
    if (!isSubframe)
        return;
    safeRuntimeNotify({
        type: "leakveil:badgeUpdate",
        count: 0,
        sitePaused,
        enabled: autoEnabled,
        appliedRevision,
        initial: false,
    });
}
function onPageShow(e) {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return;
    }
    if (!e.persisted)
        return;
    lastBadgeKey = "";
    rememberedLoaded = false;
    reportBadge(true);
    requestReinit();
}
function onPrerenderingChange() {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return;
    }
    lastBadgeKey = "";
    hasSentInitialBadge = false;
    reportBadge(true);
}
function onBeforePrint() {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return;
    }
    rehideAllRevealed();
}
window.addEventListener("pagehide", onPageHide);
window.addEventListener("pageshow", onPageShow);
window.addEventListener("beforeprint", onBeforePrint);
document.addEventListener("prerenderingchange", onPrerenderingChange);
// Slow fallback sweep for remembered click-blurs, late attachShadow & readonly inputs
let periodicSweepInterval = setInterval(() => {
    if (!isExtensionContextValid()) {
        teardownInvalidatedContext();
        return;
    }
    pruneDisconnectedShadowRoots();
    pruneDisconnectedOwned();
    if (document.visibilityState !== "visible")
        return;
    let changed = 0;
    if (autoEnabled && patterns.length > 0 && document.documentElement) {
        const newlyFound = [];
        const allSr = [];
        collectShadowRoots(document.documentElement, allSr, newlyFound);
        for (const sr of newlyFound)
            changed += scanRoot(sr);
        changed += scanReadonlyInputs(document);
        for (const sr of observedRoots.keys()) {
            if (sr instanceof ShadowRoot && sr.host?.isConnected)
                changed += scanReadonlyInputs(sr);
        }
    }
    if (!sitePaused)
        changed += applyRemembered();
    if (changed > 0) {
        takeObserverRecords();
        reportBadge();
    }
}, 30000);
let teardownRan = false;
function teardownInvalidatedContext() {
    if (teardownRan)
        return;
    teardownRan = true;
    contextInvalidated = true;
    autoEnabled = false;
    sitePaused = false;
    panicOn = false;
    initAgain = false;
    scanScheduled = false;
    readonlyScanNeeded = false;
    clickBlurPending = false;
    pending.clear();
    pendingAttrEls.clear();
    pendingClickBlurRoots.clear();
    activeScanJobs.length = 0;
    cancelWorkFrame();
    liftBootVeil();
    cancelRafPixelate();
    stopShadowSweep();
    clearAllPeekTimers();
    clearAllRemaskRecoveryTimers();
    while (shadowCatchupTimers.length) {
        clearTimeout(shadowCatchupTimers.pop());
    }
    clearTimeout(scanTimer);
    scanTimer = null;
    clearTimeout(badgeTimer);
    badgeTimer = null;
    clearTimeout(settingsRescanTimer);
    settingsRescanTimer = null;
    if (periodicSweepInterval !== null) {
        clearInterval(periodicSweepInterval);
        periodicSweepInterval = null;
    }
    for (const [root, mo] of observedRoots.entries()) {
        try {
            mo.disconnect();
        }
        catch {
            /* ignore */
        }
        if (root instanceof ShadowRoot) {
            try {
                root.removeEventListener("toggle", onPopoverToggle, true);
            }
            catch {
                /* ignore */
            }
        }
    }
    observedRoots.clear();
    disablePickMode();
    document.removeEventListener("click", onDocumentClick, true);
    document.removeEventListener("contextmenu", onDocumentContextMenu, true);
    document.removeEventListener("keydown", onDocumentKeyDown, true);
    for (const evName of ["change", "focus", "blur"]) {
        document.removeEventListener(evName, onReadonlyInputEvent, true);
    }
    document.removeEventListener("toggle", onPopoverToggle, true);
    document.removeEventListener("DOMContentLoaded", onDomContentLoaded, { once: true });
    document.removeEventListener("prerenderingchange", onPrerenderingChange);
    window.removeEventListener("load", onWindowLoad, { once: true });
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("pageshow", onPageShow);
    window.removeEventListener("beforeprint", onBeforePrint);
    try {
        chrome.runtime?.onMessage?.removeListener?.(onRuntimeMessage);
    }
    catch {
        /* context already gone */
    }
    try {
        chrome.storage?.onChanged?.removeListener?.(onStorageChanged);
    }
    catch {
        /* context already gone */
    }
    // Fail-closed teardown: re-hide any temporarily peeked items, dismiss the
    // blocking panic overlay so the user isn't trapped, clear in-memory
    // originals for GC, and leave active DOM masks & CSS intact.
    rehideAllRevealed();
    if (panicOverlayEl) {
        try { panicOverlayEl.hidePopover(); } catch (_) { }
        withInternalMutation(() => {
            panicOverlayEl.remove();
        });
        panicOverlayEl = null;
        const prevFocus = panicPreviousFocus;
        panicPreviousFocus = null;
        if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === "function" &&
            !isOwnedProtected(prevFocus) && prevFocus !== document.body) {
            try { prevFocus.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
        }
    }
    else {
        panicPreviousFocus = null;
    }
    clearFakeCache();
    ownedMaskSpans.clear();
    ownedSplitSpans.clear();
    ownedReadonlyInputs.clear();
    ownedOptionEls.clear();
    ownedAttrEls.clear();
    ownedClickBlurEls.clear();
    ownedManualBlurEls.clear();
    activePixelateSpans.clear();
    injectedShadowStyles.clear();
    originalMaskText = new WeakMap();
    maskGroups = new WeakMap();
    revealedMeta = new WeakMap();
    originalAttrValues = new WeakMap();
    expectedAttrValues = new WeakMap();
    expectedMaskText = new WeakMap();
    savedInlineStyles = new WeakMap();
    savedAriaHidden = new WeakMap();
    savedInputType = new WeakMap();
    originalOptionText = new WeakMap();
    expectedOptionText = new WeakMap();
    remaskAttempts = new WeakMap();
}
requestReinit(); // first load goes through the same serialized loop

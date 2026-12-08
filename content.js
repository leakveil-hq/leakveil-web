/**
 * LeakVeil Web - content script
 * Local-only DOM masking: scans text nodes for sensitive patterns and masks
 * them in place (blur / pixelate / solid / fake text). No network, no eval.
 */
const BOOT_VEIL_CLASS = "leakveil-boot-veil";
const BOOT_VEIL_TIMEOUT_MS = 250;
let bootVeilLifted = false;
let bootVeilTimer = null;
let bootVeilRootObserver = null;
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
    document.documentElement?.classList?.remove(BOOT_VEIL_CLASS);
}
function startBootVeil() {
    if (bootVeilLifted)
        return;
    if (document.documentElement) {
        document.documentElement.classList?.add(BOOT_VEIL_CLASS);
    }
    else if (typeof MutationObserver === "function") {
        bootVeilRootObserver = new MutationObserver(() => {
            if (bootVeilLifted) {
                bootVeilRootObserver?.disconnect();
                bootVeilRootObserver = null;
                return;
            }
            if (document.documentElement) {
                document.documentElement.classList?.add(BOOT_VEIL_CLASS);
                bootVeilRootObserver?.disconnect();
                bootVeilRootObserver = null;
            }
        });
        bootVeilRootObserver.observe(document, { childList: true });
    }
    bootVeilTimer = setTimeout(liftBootVeil, BOOT_VEIL_TIMEOUT_MS);
}
startBootVeil();
const DEFAULT_PROFILE = {
    name: "Default",
    enabled: true,
    mode: "blur",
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
                ? prof.customWords.filter((w) => typeof w === "string").map((w) => w.trim()).filter(Boolean)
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
const REVEALED_ATTR = "data-leakveil-revealed";
const MASK_TITLE = "Alt+Click to reveal/hide";
function normalizeDigits(text) {
    return String(text).replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (ch) => {
        const code = ch.charCodeAt(0);
        return String.fromCharCode(48 + (code >= 0x06F0 ? code - 0x06F0 : code - 0x0660));
    });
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
                let count = 0;
                while (pos < scanText.length && count < 10000) {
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
                    count++;
                }
            },
        });
        out.push({
            kind: "apiKey",
            regex: /\b[Bb][Ee][Aa][Rr][Ee][Rr][ \t]+[A-Za-z0-9._~+/=-]{20,}(?![A-Za-z0-9._~+/=-])/g,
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
                    words.filter((w) => /^[A-Za-z]{2,}$/.test(w)).length >= 2)
                    return false;
                if (words.length >= 4 &&
                    /[^\x00-\x7F]/.test(val) &&
                    words.every((w) => /^[\p{L}\p{M}\p{N}.,!?'():;،؟-]+$/u.test(w)) &&
                    words.filter((w) => /^[\p{L}\p{M}]{2,}$/u.test(w)).length >= 3)
                    return false;
            }
            return true;
        };
        const SECRET_KEY_CORE = "(?:secret[_-]?access[_-]?key|api[_-]?key|secret[_-]?key|access[_-]?key|private[_-]?key|(?:jwt|session|cookie|webhook|signing|app|nextauth|master|encryption|auth|client|shared|private|api)[_-]?secret|db[_-]?pass(?:word)?|password|passwd|pwd|(?:access|auth|refresh|session)[_-]?token|token)";
        const SECRET_KEY_SRC = `(?:["'])?\\b(?<![A-Za-z0-9_]-)(?:(?:[A-Za-z0-9]+[_-]){1,16}|[A-Za-z][A-Za-z0-9]{0,24})?${SECRET_KEY_CORE}\\b["']?`;
        const SECRET_HINT_RE = /(?:key|pass|pwd|secret|token)/i;
        out.push({
            kind: "apiKey",
            requiresAnyChar: [":", "="],
            requiresRegex: SECRET_HINT_RE,
            prefixGroup: 1,
            valueGroup: 2,
            regex: new RegExp(`(${SECRET_KEY_SRC}\\s*[:=]\\s*")((?:\\\\.|[^"\\\\\\r\\n]){8,4096})(?=")`, "gi"),
            validator: (val) => isValidSecretValue(val),
        });
        out.push({
            kind: "apiKey",
            requiresAnyChar: [":", "="],
            requiresRegex: SECRET_HINT_RE,
            prefixGroup: 1,
            valueGroup: 2,
            regex: new RegExp(`(${SECRET_KEY_SRC}\\s*[:=]\\s*')((?:\\\\.|[^'\\\\\\r\\n]){8,4096})(?=')`, "gi"),
            validator: (val) => isValidSecretValue(val),
        });
        out.push({
            kind: "apiKey",
            requiresAnyChar: [":", "="],
            requiresRegex: SECRET_HINT_RE,
            prefixGroup: 1,
            valueGroup: 2,
            regex: new RegExp(`(${SECRET_KEY_SRC}\\s*[:=]\\s*\\x60)((?:\\\\.|\\$(?!\\x7b)|[^\\x60\\\\$\\r\\n]){8,4096})(?=\\x60)`, "gi"),
            validator: (val) => isValidSecretValue(val),
        });
        out.push({
            kind: "apiKey",
            requiresAnyChar: [":", "="],
            requiresRegex: SECRET_HINT_RE,
            prefixGroup: 1,
            valueGroup: 3,
            regex: new RegExp(`(${SECRET_KEY_SRC}\\s*([:=])\\s*)(?!["'\\x60])([^\\s"'\\x60,;&)\\x7d\\]]{8,4096})`, "gi"),
            validator: (val, m, fullText) => {
                if (!isValidSecretValue(val))
                    return false;
                if (/^(?:process\.env|os\.environ|import\.meta\.env)(?:[.[]|$)/.test(val))
                    return false;
                if (val.endsWith("("))
                    return false;
                if (/^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+\(/.test(val))
                    return false;
                if (m && m[2] === ":" && typeof fullText === "string" && /^[A-Za-z]+$/.test(val)) {
                    const after = fullText.slice(m.index + m[0].length);
                    if (/^[ \t]+[A-Za-z]/.test(after) && !/^[ \t]+[A-Za-z0-9_-]+\s*[:=]/.test(after))
                        return false;
                }
                return true;
            },
        });
    }
    if (pat.email) {
        const NON_EMAIL_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg|avif|ico|bmp|tiff?|heic|pdf|m?js|ts|css|json|woff2|mp4|wasm|service|socket|timer)$/i;
        out.push({
            kind: "email",
            requiresChar: "@",
            regex: /(?<![A-Za-z0-9_%+-])(?<![A-Za-z0-9_%+-]\.)(?<![A-Za-z0-9_%+-]\.\.)[A-Za-z0-9_%+-]+(?:\.[A-Za-z0-9_%+-]+)*@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,}(?![A-Za-z0-9_-]|\.[A-Za-z0-9_.-])/g,
            validator: (s) => {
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
            regex: /(?<![A-Za-z0-9_.\-\u2013+])(?:\+[\u200E\u200F]?\d{9,15}|(?:\+[\u200E\u200F]?\d{1,3}|00[1-9]\d{0,2})(?:[ \u00A0.\-\u2013]?\(0\))?(?:(?:[ \u00A0.\-\u2013]?\(\d{1,4}\)|(?:[ \u00A0.\-\u2013]|(?<=\)))\d{1,4})(?:[ \u00A0.\-\u2013]\d{2}){3,5}|(?:[ \u00A0.\-\u2013]?\(\d{1,4}\)|(?:[ \u00A0.\-\u2013]|(?<=\)))\d{1,4})(?:[ \u00A0.\-\u2013]|(?<=\)))\d{2,5}(?:(?:[ \u00A0.\-\u2013]\d{2,3}){2}|[ \u00A0.\-\u2013]\d{3,4})|(?:[ \u00A0.\-\u2013]?\(\d{2,5}\)|(?:[ \u00A0.\-\u2013]|(?<=\)))\d{2,5})(?:[ \u00A0.\-\u2013]|(?<=\)))\d{4,8})|(?:1[ \u00A0.\-\u2013])?\(\d{2,4}\)[ \u00A0.\-\u2013]?\d{3,4}[ \u00A0.\-\u2013]\d{3,5}|(?:1[-\u2013.])?\d{2,4}([-\u2013.])\d{3,4}\1\d{3,5}|0\d{3,4}[-\u2013]\d{5,6}|(?<!\d{4}[ \u00A0])0\d{1,4}([ \u00A0])\d{3,4}\2\d{3,4}(?![ \u00A0]\d{4,})|(?<!\d{4}[ \u00A0])0\d{3,4}[ \u00A0]\d{5,6}(?![ \u00A0]\d{4,})|(?<!\d{4}[ \u00A0])[2-9]\d{2}([ \u00A0])[2-9]\d{2}\3\d{4}(?![ \u00A0]\d{4,})|\d{9,12})(?![A-Za-z0-9_]|[.\-\u2013][A-Za-z0-9_])/g,
            validator: (s) => {
                const trimmed = s.trim();
                if (/^\d{5}-\d{4}$/.test(trimmed))
                    return false; // US ZIP+4 postal code
                if (ipv4Valid(trimmed))
                    return false;
                if ((trimmed.match(/\./g) || []).length === 1)
                    return false; // single-dot decimal / GPS coordinate
                const is00Intl = /^00[1-9]/.test(trimmed) && /[ \u00A0.\-\u2013]/.test(trimmed);
                const d = s.replace(/\D/g, "");
                if (d.length < 9 || d.length > 15)
                    return false; // E.164 caps at 15 digits
                if (/^(\d)\1+$/.test(d))
                    return false;
                // >12 digits is card territory unless explicitly +-prefixed
                if (d.length > 12 && !s.trim().startsWith("+") && !is00Intl)
                    return false;
                const groups = trimmed.split(/[ \u00A0.\-\u2013]+/).filter(Boolean);
                if (groups.length >= 3 && groups.every((g) => /^\d{4}$/.test(g) && Number(g) >= 1900 && Number(g) <= 2099))
                    return false;
                if (/^\d{9,12}$/.test(trimmed) && !trimmed.startsWith("0")) {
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
            regex: /(?<![A-Za-z0-9_.])(?:\d{1,3}\.){3}\d{1,3}(?![A-Za-z0-9_.])/g,
            validator: ipv4Valid,
        });
        out.push({
            kind: "ip",
            regex: /(?<![A-Za-z0-9_])(?<![0-9A-Fa-f:]:)(?<!:(?=:))(?:[0-9A-Fa-f]{0,4}:){2,7}(?:(?:\d{1,3}\.){3}\d{1,3}(?![A-Za-z0-9_]|\.[A-Za-z0-9_])|(?:[0-9A-Fa-f]{1,4}|(?<=::))(?![A-Za-z0-9_]|\.[A-Za-z0-9_]|:[0-9A-Fa-f:]))/g,
            validator: ipv6Valid,
        });
    }
    if (pat.card) {
        out.push({
            kind: "card",
            rewindOnReject: true,
            regex: /(?<![A-Za-z0-9_.+\-\u2013])(?:\d{13,19}(?![A-Za-z0-9_]|\.[A-Za-z0-9_]|[-\u2013][A-Za-z0-9_])|\d{4}([-\u2013])\d{4}\1\d{4}\1\d{4}(?:\1\d{1,3}(?!\/\d))?(?![A-Za-z0-9_]|\.[A-Za-z0-9_]|[-\u2013][A-Za-z0-9_])|(?<!\d{4}[ \u00A0])\d{4}([ \u00A0])\d{4}\2\d{4}\2\d{4}(?![A-Za-z0-9_]|\.[A-Za-z0-9_]|[ \u00A0]\d{4,}|[-\u2013][A-Za-z0-9_])|\d{4}([ \u00A0\-\u2013])\d{6}\3\d{4,5}(?![A-Za-z0-9_]|\.[A-Za-z0-9_]|[-\u2013][A-Za-z0-9_]|[ \u00A0]\d{5,}))/g,
            validator: (s) => {
                if (/^1[5-9]\d{11}$/.test(s))
                    return false; // Unix ms timestamps
                const parts = s.split(/[ \u00A0\-\u2013]/);
                if (parts.length === 4 && parts.every((g) => g.length === 4)) {
                    const nums = parts.map(Number);
                    if (nums.every((n) => n >= 1900 && n <= 2099))
                        return false;
                    const d1 = nums[1] - nums[0];
                    if (Math.abs(d1) <= 1 && nums[2] - nums[1] === d1 && nums[3] - nums[2] === d1)
                        return false;
                }
                return luhnValid(s);
            },
        });
    }
    const MAX_CUSTOM_WORDS = 1000;
    const rawWords = Array.isArray(p?.customWords) ? p.customWords : [];
    const seenWords = new Set();
    const words = [];
    for (const entry of rawWords) {
        if (typeof entry !== "string")
            continue;
        const trimmed = entry.trim();
        if ([...trimmed].length < 2)
            continue;
        if (!/[\p{L}\p{N}]/u.test(trimmed))
            continue;
        const normalized = normalizeDigits(trimmed);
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
        out.push({
            kind: "custom",
            regex: new RegExp(words.map(escapeRe).join("|"), "giu"),
        });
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
const MASK_ATTR = "data-leakveil";
const MAX_SELECTOR_LEN = 512;
const MAX_SELECTORS_PER_ORIGIN = 200;
function upperTag(el) {
    return el && typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
}
function parentComposed(el) {
    if (!el)
        return null;
    return el.parentElement || (el.getRootNode?.()?.host ?? null);
}
function closestComposed(el, selector) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
        if (cur.matches?.(selector))
            return cur;
        cur = parentComposed(cur);
    }
    return null;
}
// Original text of every masked span, kept in extension-world state (never in
// the DOM) so rescans can restore the page exactly, in every mode.
const originalMaskText = new WeakMap();
const maskGroups = new WeakMap(); // span -> span[] for split-element matches
const revealedMeta = new WeakMap(); // el -> { modeClass, fakeText }
const modeClasses = {
    blur: "lv-mode-blur",
    pixelate: "lv-mode-pixelate",
    solid: "lv-mode-solid",
    fake: "lv-mode-fake",
};
const ALL_MODE_CLASSES = Object.values(modeClasses);
const LEAKVEIL_STYLE_CSS = `
    html.leakveil-boot-veil { opacity: 0 !important; }
    .leakveil-masked { border-radius: 3px; }
    .leakveil-masked.lv-mode-blur { filter: blur(5px) !important; -webkit-filter: blur(5px) !important; }
    .leakveil-masked.lv-mode-solid {
      background: #1a1a1a !important;
      color: transparent !important;
      -webkit-text-fill-color: transparent !important;
      text-shadow: none !important;
      user-select: none !important;
      forced-color-adjust: none !important; /* high-contrast mode must not reveal the text */
    }
    .leakveil-masked.lv-mode-solid * { color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important; forced-color-adjust: none !important; }
    .leakveil-masked.lv-mode-pixelate { display: inline; }
    .leakveil-masked.lv-mode-pixelate canvas { display: inline-block; vertical-align: baseline; }
    .leakveil-masked.lv-mode-fake { border-radius: 3px; }
    .leakveil-clickblurred {
      filter: blur(8px) !important;
      -webkit-filter: blur(8px) !important;
      pointer-events: auto;
    }
    .leakveil-manual-blur {
      filter: blur(10px) !important;
      -webkit-filter: blur(10px) !important;
      pointer-events: auto;
    }
    [data-leakveil-revealed="1"] {
      filter: none !important;
      -webkit-filter: none !important;
    }
    .leakveil-pick-highlight {
      outline: 2px solid #ff5f56 !important;
      outline-offset: 1px !important;
      cursor: crosshair !important;
    }
  `;
let leakveilStyleEl = null; // private reference: a page-owned element with the same id must not disable us
const shadowStyleEls = new WeakMap(); // ShadowRoot -> injected <style> element
function injectStyles(root = document) {
    if (root instanceof ShadowRoot) {
        const existing = shadowStyleEls.get(root);
        if (existing && existing.isConnected) {
            if (existing.disabled)
                existing.disabled = false;
            if (existing.textContent !== LEAKVEIL_STYLE_CSS)
                existing.textContent = LEAKVEIL_STYLE_CSS;
            return;
        }
        const style = document.createElement("style");
        style.id = "leakveil-styles";
        style.textContent = LEAKVEIL_STYLE_CSS;
        shadowStyleEls.set(root, style);
        root.appendChild(style);
        return;
    }
    if (leakveilStyleEl && leakveilStyleEl.isConnected) {
        if (leakveilStyleEl.disabled)
            leakveilStyleEl.disabled = false;
        if (leakveilStyleEl.textContent !== LEAKVEIL_STYLE_CSS)
            leakveilStyleEl.textContent = LEAKVEIL_STYLE_CSS;
        return;
    }
    const style = document.createElement("style");
    style.id = "leakveil-styles";
    const target = document.head || document.documentElement;
    if (!target)
        return;
    leakveilStyleEl = style;
    style.textContent = LEAKVEIL_STYLE_CSS;
    target.appendChild(style);
}
let sharedMeasureCanvas = null;
let sharedMeasureCtx = null;
let lastMeasureFont = "";
let sharedCrushCanvas = null;
let sharedCrushCtx = null;
let deferredPixelateQueue = null;
let rafPixelateQueue = [];
let rafPixelateId = null;
function cancelRafPixelate() {
    rafPixelateQueue = [];
    if (rafPixelateId !== null) {
        if (typeof cancelAnimationFrame === "function")
            cancelAnimationFrame(rafPixelateId);
        else
            clearTimeout(rafPixelateId);
        rafPixelateId = null;
    }
}
function scheduleRafPixelate(items) {
    if (!items || !items.length)
        return;
    for (const item of items)
        rafPixelateQueue.push(item);
    if (rafPixelateId !== null)
        return;
    const run = () => {
        rafPixelateId = null;
        const batch = rafPixelateQueue;
        rafPixelateQueue = [];
        if (!batch.length || !autoEnabled || currentMode !== "pixelate")
            return;
        flushDeferredPixelate(batch);
        takeObserverRecords();
    };
    if (typeof requestAnimationFrame === "function") {
        rafPixelateId = requestAnimationFrame(run);
    }
    else {
        rafPixelateId = setTimeout(run, 16);
    }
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
    // environments). Never leave a lv-mode-pixelate span without its canvas:
    // it would show the secret in cleartext. Fail closed to solid instead.
    const failClosed = () => {
        if (!span.textContent && text)
            span.textContent = text;
        span.classList.remove(modeClasses.pixelate);
        span.classList.add(modeClasses.solid);
    };
    if (/[\r\n]/.test(text) || precomputedStyle === null)
        return failClosed();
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
        span.classList.remove(modeClasses.solid);
        span.classList.add(modeClasses.pixelate);
        span.textContent = "";
        span.appendChild(c);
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
        if (!item.span.isConnected || !item.span.hasAttribute(MASK_ATTR) || item.span.getAttribute(REVEALED_ATTR) === "1")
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
        if (!item.span.isConnected || !item.span.hasAttribute(MASK_ATTR) || item.span.getAttribute(REVEALED_ATTR) === "1")
            continue;
        pixelateSpan(item.span, item.text, styleCache.get(item.span.parentElement));
    }
}
function maskNode(node, start, end, kind, mode, opts = {}) {
    const safeMode = Object.prototype.hasOwnProperty.call(modeClasses, mode) ? mode : "blur";
    const full = node.nodeValue || "";
    const matched = full.slice(start, end);
    const target = start > 0 ? node.splitText(start) : node;
    if (end - start < (target.nodeValue || "").length)
        target.splitText(end - start);
    const span = document.createElement("span");
    originalMaskText.set(span, matched);
    span.className = `leakveil-masked ${modeClasses[safeMode]}`;
    span.setAttribute(MASK_ATTR, kind);
    span.title = MASK_TITLE;
    if (safeMode === "fake") {
        span.textContent = opts.fakeTextOverride !== undefined
            ? opts.fakeTextOverride
            : fakeValue(kind, matched);
    }
    else if (safeMode === "pixelate") {
        span.textContent = matched;
        if (deferredPixelateQueue !== null) {
            span.className = `leakveil-masked ${modeClasses.solid}`;
            target.parentNode?.replaceChild(span, target);
            deferredPixelateQueue.push({ span, text: matched });
        }
        else {
            target.parentNode?.replaceChild(span, target);
            pixelateSpan(span, matched);
        }
        return span;
    }
    else {
        span.textContent = matched;
    }
    target.parentNode?.replaceChild(span, target);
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
const MASK_OR_REVEALED_SELECTOR = `[${MASK_ATTR}], [${REVEALED_ATTR}], .leakveil-clickblurred, .leakveil-manual-blur`;
let patterns = [];
let currentMode = "blur";
let autoEnabled = false;
let sitePaused = false;
function isSkippedAncestor(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
        if (SKIP_TAGS.has(upperTag(cur)) || cur.isContentEditable)
            return true;
        cur = parentComposed(cur);
    }
    return false;
}
function collectShadowRoots(root, out, newlyFound = null) {
    const doc = root instanceof Document ? root : root.ownerDocument;
    if (!doc)
        return;
    const visit = (sr) => {
        const isNew = !observedRoots.has(sr);
        injectStyles(sr);
        attachObserver(sr);
        out.push(sr);
        if (isNew && newlyFound)
            newlyFound.push(sr);
        collectShadowRoots(sr, out, newlyFound);
    };
    if (root.nodeType === Node.ELEMENT_NODE && root.shadowRoot)
        visit(root.shadowRoot);
    const elWalker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let el;
    while ((el = elWalker.nextNode())) {
        if (el.shadowRoot)
            visit(el.shadowRoot);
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
            if (t.parentElement && t.parentElement.closest?.(MASK_OR_REVEALED_SELECTOR))
                return NodeFilter.FILTER_REJECT;
            if (p && p.nodeType === 11 && el.closest?.(MASK_OR_REVEALED_SELECTOR))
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
    const scanText = normalizeDigits(text);
    const hits = [];
    for (const p of patterns) {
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
        let validHits = 0;
        let zeroWidthGuard = 0;
        while ((m = p.regex.exec(scanText)) && validHits < 10000) {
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
                validHits++;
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
    if (!hits.length)
        return hits;
    const prio = (k) => KIND_PRIORITY[k] || 0;
    hits.sort((a, b) => a.s - b.s || b.e - a.e || prio(b.kind) - prio(a.kind));
    // merge overlapping intervals (preserving full bounds and highest priority kind)
    const clean = [];
    let lastEnd = -1;
    for (const h of hits) {
        if (h.s >= lastEnd) {
            clean.push(h);
            lastEnd = h.e;
        }
        else {
            const last = clean[clean.length - 1];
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
    return clean;
}
function maskTextNodeMatches(node) {
    const text = node.nodeValue || "";
    const clean = findHits(text);
    if (!clean.length || !node.isConnected)
        return 0;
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
    const walk = (node) => {
        for (const child of node.childNodes) {
            if (child.nodeType === Node.TEXT_NODE) {
                pushTextSlices(child);
            }
            else if (child.nodeType === Node.ELEMENT_NODE) {
                const tag = upperTag(child);
                if (SKIP_TAGS.has(tag) ||
                    child.isContentEditable ||
                    child.shadowRoot ||
                    child.matches?.(MASK_OR_REVEALED_SELECTOR) ||
                    !INLINE_PASSTHROUGH_TAGS.has(tag)) {
                    flush();
                }
                else {
                    walk(child);
                }
            }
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
}
function stripAutoMaskFromElement(el, keepManualClick = true) {
    const meta = revealedMeta.get(el);
    const hasManual = keepManualClick && (el.classList.contains("leakveil-manual-blur") || Boolean(meta?.hadManual));
    const hasClick = keepManualClick && (el.classList.contains("leakveil-clickblurred") || Boolean(meta?.hadClick));
    if (hasManual || hasClick) {
        const orig = originalMaskText.get(el);
        el.removeAttribute(MASK_ATTR);
        el.removeAttribute(REVEALED_ATTR);
        el.classList.remove("leakveil-masked", ...ALL_MODE_CLASSES);
        if (hasManual)
            el.classList.add("leakveil-manual-blur");
        if (hasClick)
            el.classList.add("leakveil-clickblurred");
        if (orig !== undefined)
            el.textContent = orig;
        originalMaskText.delete(el);
        maskGroups.delete(el);
        revealedMeta.delete(el);
        if (!el.hasAttribute("title"))
            el.setAttribute("title", MASK_TITLE);
        return;
    }
    const parent = el.parentNode;
    if (!parent)
        return;
    const original = originalMaskText.get(el);
    originalMaskText.delete(el);
    maskGroups.delete(el);
    revealedMeta.delete(el);
    if (original !== undefined) {
        replaceWithMergedText(el, original);
    }
    else {
        while (el.firstChild)
            parent.insertBefore(el.firstChild, el);
        parent.removeChild(el);
    }
}
function unwrapBrokenSplitGroups(container) {
    const seenGroups = new Set();
    container.querySelectorAll(`[${MASK_ATTR}]`).forEach((el) => {
        const grp = maskGroups.get(el);
        if (!grp || seenGroups.has(grp))
            return;
        seenGroups.add(grp);
        if (grp.every((m) => m.isConnected))
            return;
        for (const m of grp) {
            maskGroups.delete(m);
            if (!m.isConnected || m.getAttribute(REVEALED_ATTR) === "1")
                continue;
            stripAutoMaskFromElement(m, true);
        }
    });
}
function scanInlineGroups(root) {
    const doc = root instanceof Document ? root : root.ownerDocument;
    if (!doc)
        return 0;
    const containers = new Set();
    if (root.nodeType === 11) {
        containers.add(root);
    }
    else if (root.nodeType === Node.ELEMENT_NODE) {
        if (INLINE_GROUP_TAGS.has(upperTag(root))) {
            containers.add(root);
        }
        else {
            const anc = root.closest?.(INLINE_GROUP_SELECTOR);
            if (anc)
                containers.add(anc);
            else if (root.parentNode?.nodeType === 11)
                containers.add(root.parentNode);
        }
    }
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let el;
    while ((el = walker.nextNode())) {
        if (INLINE_GROUP_TAGS.has(upperTag(el)))
            containers.add(el);
    }
    let count = 0;
    for (const container of containers) {
        const isShadow = container.nodeType === 11;
        const connected = isShadow ? Boolean(container.host?.isConnected) : container.isConnected;
        if (!connected)
            continue;
        if (isShadow
            ? isSkippedAncestor(container.host)
            : (isSkippedAncestor(container) || container.closest?.(MASK_OR_REVEALED_SELECTOR))) {
            continue;
        }
        unwrapBrokenSplitGroups(container);
        const runs = collectInlineRuns(container);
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
                const valRange = findOverlappingRange(segs, h.s, h.e);
                if (valRange.count < 1)
                    continue;
                const fakeFull = currentMode === "fake" ? fakeValue(h.kind, concat.slice(h.s, h.e)) : undefined;
                const groupSpans = [];
                for (let k = valRange.endIdx; k >= valRange.startIdx; k--) {
                    const seg = segs[k];
                    if (!seg.node.isConnected)
                        continue;
                    const localStart = Math.max(0, h.s - seg.start);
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
                    for (const sp of groupSpans)
                        maskGroups.set(sp, groupSpans);
                    count++;
                }
                else if (groupSpans.length === 1) {
                    count++;
                }
            }
        }
    }
    return count;
}
function isEligibleReadonlyInput(el) {
    const tag = upperTag(el);
    if (tag === "INPUT" && el.readOnly && !el.disabled &&
        READONLY_INPUT_TYPES.has((el.type || "").toLowerCase())) {
        return true;
    }
    return tag === "TEXTAREA" && el.readOnly && !el.disabled;
}
function unmaskReadonlyInput(inp) {
    inp.removeAttribute(MASK_ATTR);
    inp.removeAttribute(REVEALED_ATTR);
    inp.classList.remove("leakveil-masked", ...ALL_MODE_CLASSES);
    if (inp.getAttribute("title") === MASK_TITLE &&
        !inp.classList.contains("leakveil-manual-blur") &&
        !inp.classList.contains("leakveil-clickblurred")) {
        inp.removeAttribute("title");
    }
}
function scanReadonlyInputs(root) {
    const candidates = new Set();
    const consider = (el) => {
        const tag = upperTag(el);
        if (isEligibleReadonlyInput(el) ||
            ((tag === "INPUT" || tag === "TEXTAREA") && (el.hasAttribute(MASK_ATTR) || el.hasAttribute(REVEALED_ATTR)))) {
            candidates.add(el);
        }
    };
    if (root.nodeType === Node.ELEMENT_NODE)
        consider(root);
    root.querySelectorAll?.(
        `input[readonly], textarea[readonly], input[${MASK_ATTR}], textarea[${MASK_ATTR}], input[${REVEALED_ATTR}], textarea[${REVEALED_ATTR}]`,
    ).forEach((el) => consider(el));
    let count = 0;
    for (const inp of candidates) {
        if (!inp.isConnected)
            continue;
        if (inp.isContentEditable || isSkippedAncestor(parentComposed(inp))) {
            if (inp.hasAttribute(MASK_ATTR)) {
                unmaskReadonlyInput(inp);
                revealedMeta.delete(inp);
                count++;
            }
            continue;
        }
        const val = inp.value || "";
        const hits = val.trim() ? findHits(val) : [];
        if (inp.hasAttribute(MASK_ATTR)) {
            if (!isEligibleReadonlyInput(inp) || !hits.length) {
                unmaskReadonlyInput(inp);
                revealedMeta.delete(inp);
                count++;
                continue;
            }
            if (inp.getAttribute(REVEALED_ATTR) === "1") {
                const meta = revealedMeta.get(inp);
                if (meta && meta.revealedValue !== undefined && val !== meta.revealedValue) {
                    inp.removeAttribute(REVEALED_ATTR);
                    revealedMeta.delete(inp);
                    const modeCls = currentMode === "solid" ? modeClasses.solid : modeClasses.blur;
                    inp.classList.remove(...ALL_MODE_CLASSES);
                    inp.classList.add("leakveil-masked", modeCls);
                    if (meta.hadManual)
                        inp.classList.add("leakveil-manual-blur");
                    if (meta.hadClick)
                        inp.classList.add("leakveil-clickblurred");
                    inp.setAttribute(MASK_ATTR, hits[0].kind);
                    if (!inp.hasAttribute("title"))
                        inp.setAttribute("title", MASK_TITLE);
                    count++;
                }
                continue;
            }
            if (inp.getAttribute(MASK_ATTR) !== hits[0].kind)
                inp.setAttribute(MASK_ATTR, hits[0].kind);
            continue;
        }
        if (!isEligibleReadonlyInput(inp) || inp.matches?.(MASK_OR_REVEALED_SELECTOR))
            continue;
        if (!hits.length)
            continue;
        const modeCls = currentMode === "solid" ? modeClasses.solid : modeClasses.blur;
        inp.classList.add("leakveil-masked", modeCls);
        inp.setAttribute(MASK_ATTR, hits[0].kind);
        if (!inp.hasAttribute("title"))
            inp.setAttribute("title", MASK_TITLE);
        count++;
    }
    return count;
}
function scanRoot(root, { deferPixelate = false } = {}) {
    if (!root || !autoEnabled || patterns.length === 0)
        return 0;
    const shadowRoots = [];
    collectShadowRoots(root, shadowRoots);
    const prevQueue = deferredPixelateQueue;
    const batchQueue = currentMode === "pixelate" ? [] : null;
    deferredPixelateQueue = batchQueue;
    let count = 0;
    try {
        count = scanInlineGroups(root);
        for (const sr of shadowRoots)
            count += scanInlineGroups(sr);
        const nodes = [];
        textNodesIn(root, nodes);
        for (const sr of shadowRoots)
            textNodesIn(sr, nodes);
        for (const node of nodes)
            count += maskTextNodeMatches(node);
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
    count += scanReadonlyInputs(root);
    for (const sr of shadowRoots)
        count += scanReadonlyInputs(sr);
    return count;
}
// ------------------------------------------------------ mutation watching ----
const SYNC_SCAN_BUDGET_MS = 12;
const OVERFLOW_SCAN_DELAY_MS = 16;
const observedRoots = new Map(); // root -> MutationObserver
const pending = new Set();
let readonlyScanNeeded = false;
let clickBlurPending = false;
let scanScheduled = false;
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
    originalMaskText.delete(maskEl);
    maskGroups.delete(maskEl);
    revealedMeta.delete(maskEl);
    const hadManual = maskEl.classList.contains("leakveil-manual-blur");
    const hadClick = maskEl.classList.contains("leakveil-clickblurred");
    if (hadManual || hadClick) {
        maskEl.removeAttribute(MASK_ATTR);
        maskEl.removeAttribute(REVEALED_ATTR);
        maskEl.classList.remove("leakveil-masked", ...ALL_MODE_CLASSES);
        return;
    }
    const parent = maskEl.parentNode;
    if (!parent)
        return;
    if (maskEl.children.length === 0) {
        replaceWithMergedText(maskEl, maskEl.textContent || "");
    }
    else {
        while (maskEl.firstChild)
            parent.insertBefore(maskEl.firstChild, maskEl);
        parent.removeChild(maskEl);
    }
}
function handleExternalMaskMutation(maskEl) {
    if (!maskEl || !maskEl.isConnected)
        return;
    if (upperTag(maskEl) === "INPUT" || upperTag(maskEl) === "TEXTAREA")
        return;
    if (maskEl.classList.contains(modeClasses.pixelate) || maskEl.classList.contains(modeClasses.fake))
        return;
    if (!maskEl.hasAttribute(MASK_ATTR))
        return;
    const storedOrig = originalMaskText.get(maskEl);
    if (storedOrig === undefined || maskEl.textContent === storedOrig)
        return;
    const rescanTarget = maskEl.parentElement || (maskEl.getRootNode?.()?.nodeType === 11 ? maskEl.getRootNode() : null);
    invalidateMutatedMask(maskEl);
    if (rescanTarget)
        pending.add(rescanTarget);
}
function drainPendingQueue(budgetMs = SYNC_SCAN_BUDGET_MS, { deferPixelate = true } = {}) {
    const start = nowMs();
    pruneDisconnectedShadowRoots();
    const scannedRoots = new Set();
    let processed = 0;
    let exhausted = false;
    for (const n of pending) {
        if (processed > 0 && nowMs() - start >= budgetMs) {
            exhausted = true;
            break;
        }
        pending.delete(n);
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
                scanRoot(n, { deferPixelate });
                scannedRoots.add(n);
            }
            catch {
                /* ignore */
            }
        }
        processed++;
    }
    if (autoEnabled && patterns.length > 0 && (readonlyScanNeeded || processed > 0)) {
        if (!exhausted && (processed === 0 || nowMs() - start < budgetMs)) {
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
        else {
            readonlyScanNeeded = true;
        }
    }
    if (!exhausted && (clickBlurPending || processed > 0)) {
        clickBlurPending = false;
        applyRemembered(); // re-apply cached click-blurs on SPA rerenders without storage I/O
    }
    takeObserverRecords();
    reportBadge();
    if (pending.size || readonlyScanNeeded || clickBlurPending)
        scheduleScan(OVERFLOW_SCAN_DELAY_MS);
}
function scheduleScan(delay = OVERFLOW_SCAN_DELAY_MS) {
    if (scanScheduled)
        return;
    scanScheduled = true;
    setTimeout(() => {
        scanScheduled = false;
        drainPendingQueue(SYNC_SCAN_BUDGET_MS, { deferPixelate: true });
    }, delay);
}
function attachObserver(root) {
    if (observedRoots.has(root))
        return;
    const mo = new MutationObserver((muts) => {
        const shouldApplyClickBlur = !sitePaused && rememberedSelectors.length > 0;
        let sawClickBlurMutation = false;
        let sawRemovedMaskOrHost = false;
        let sawModalChange = false;
        if (autoEnabled || shouldApplyClickBlur || panicOn) {
            const ownShadowStyle = root instanceof ShadowRoot ? shadowStyleEls.get(root) : null;
            for (const m of muts) {
                if (m.type === "childList") {
                    m.removedNodes.forEach((n) => {
                        if (n === panicOverlayEl || n === leakveilStyleEl || n === ownShadowStyle)
                            return;
                        if (n.nodeType === 1) {
                            if (n.matches?.(MASK_OR_REVEALED_SELECTOR) ||
                                n.querySelector?.(MASK_OR_REVEALED_SELECTOR) ||
                                n.shadowRoot) {
                                sawRemovedMaskOrHost = true;
                            }
                            if (upperTag(n) === "DIALOG")
                                sawModalChange = true;
                        }
                        if (autoEnabled)
                            readonlyScanNeeded = true;
                    });
                    m.addedNodes.forEach((n) => {
                        if (n === leakveilStyleEl || n === panicOverlayEl || n === ownShadowStyle)
                            return; // our own repairs are not page content
                        if (n.nodeType === Node.ELEMENT_NODE) {
                            const isOwnMask = n.hasAttribute?.(MASK_ATTR) ||
                                (upperTag(n) === "CANVAS" && n.parentElement?.hasAttribute?.(MASK_ATTR));
                            if (!isOwnMask)
                                sawClickBlurMutation = true;
                            if (upperTag(n) === "DIALOG" || n.querySelector?.("dialog"))
                                sawModalChange = true;
                        }
                        else if (n.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
                            sawClickBlurMutation = true;
                        }
                        if (!autoEnabled)
                            return;
                        if (n.nodeType === Node.TEXT_NODE) {
                            const pn = n.parentNode;
                            if (pn && pn.nodeType === 11) {
                                if (pn.host && !isSkippedAncestor(pn.host) && !pn.host.closest?.(MASK_OR_REVEALED_SELECTOR))
                                    pending.add(pn);
                                return;
                            }
                            // textContent replacement adds a bare Text node - queue its parent
                            const p = n.parentElement;
                            if (p && p !== panicOverlayEl) {
                                const maskEl = p.closest?.(`[${MASK_ATTR}], [${REVEALED_ATTR}]`);
                                if (maskEl) {
                                    handleExternalMaskMutation(maskEl);
                                }
                                else if (upperTag(p) === "TEXTAREA") {
                                    if (isEligibleReadonlyInput(p) || p.hasAttribute(MASK_ATTR) || p.hasAttribute(REVEALED_ATTR))
                                        pending.add(p);
                                }
                                else {
                                    pending.add(p);
                                }
                            }
                            return;
                        }
                        if (n.nodeType === Node.ELEMENT_NODE || n.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
                            const el = n;
                            if (el.nodeType === Node.ELEMENT_NODE) {
                                const maskEl = el.closest?.(`[${MASK_ATTR}], [${REVEALED_ATTR}]`);
                                if (maskEl) {
                                    const isOwnCanvas = upperTag(el) === "CANVAS" && el.parentElement === maskEl;
                                    if (!isOwnCanvas)
                                        handleExternalMaskMutation(maskEl);
                                    return;
                                }
                            }
                            pending.add(n);
                        }
                    });
                    if (autoEnabled && m.target && m.target.nodeType === Node.ELEMENT_NODE) {
                        const mt = m.target;
                        if (upperTag(mt) === "TEXTAREA" &&
                            (isEligibleReadonlyInput(mt) || mt.hasAttribute(MASK_ATTR) || mt.hasAttribute(REVEALED_ATTR))) {
                            pending.add(mt);
                        }
                        const maskEl = mt.closest?.(`[${MASK_ATTR}], [${REVEALED_ATTR}]`);
                        if (maskEl)
                            handleExternalMaskMutation(maskEl);
                    }
                }
                else if (m.type === "characterData" && autoEnabled) {
                    const t = m.target;
                    const pn = t.parentNode;
                    if (pn && pn.nodeType === 11) {
                        if (pn.host && !isSkippedAncestor(pn.host) && !pn.host.closest?.(MASK_OR_REVEALED_SELECTOR))
                            pending.add(pn);
                    }
                    else if (t.parentElement) {
                        const p = t.parentElement;
                        const maskEl = p.closest?.(`[${MASK_ATTR}], [${REVEALED_ATTR}]`);
                        if (maskEl) {
                            handleExternalMaskMutation(maskEl);
                        }
                        else if (upperTag(p) === "TEXTAREA") {
                            if (isEligibleReadonlyInput(p) || p.hasAttribute(MASK_ATTR) || p.hasAttribute(REVEALED_ATTR))
                                pending.add(p);
                        }
                        else {
                            pending.add(p);
                        }
                    }
                }
                else if (m.type === "attributes") {
                    if (m.attributeName === "open") {
                        sawModalChange = true;
                    }
                    else if (m.attributeName === "contenteditable") {
                        const el = m.target;
                        if (el && el.nodeType === 1) {
                            if (el.isContentEditable) {
                                restoreMasksIn(el, { keepRevealed: false });
                                if (el.hasAttribute(MASK_ATTR))
                                    stripAutoMaskFromElement(el, false);
                                takeObserverRecords();
                                reportBadge();
                            }
                            else if (autoEnabled) {
                                pending.add(el);
                            }
                        }
                    }
                    else if (autoEnabled &&
                        (m.attributeName === "readonly" || m.attributeName === "value" ||
                            m.attributeName === "type" || m.attributeName === "disabled")) {
                        const el = m.target;
                        if (el && el.nodeType === 1 &&
                            (upperTag(el) === "INPUT" || upperTag(el) === "TEXTAREA") &&
                            (isEligibleReadonlyInput(el) || el.hasAttribute(MASK_ATTR) || el.hasAttribute(REVEALED_ATTR))) {
                            pending.add(el);
                        }
                    }
                }
            }
        }
        if (root instanceof ShadowRoot) {
            const srStyle = shadowStyleEls.get(root);
            if (!srStyle || !srStyle.isConnected || srStyle.disabled || srStyle.textContent !== LEAKVEIL_STYLE_CSS)
                injectStyles(root); // shadow stylesheet removed/disabled: put it back immediately
        }
        else {
            if (!leakveilStyleEl || !leakveilStyleEl.isConnected || leakveilStyleEl.disabled || leakveilStyleEl.textContent !== LEAKVEIL_STYLE_CSS)
                injectStyles(); // page removed/disabled our stylesheet: put it back immediately
        }
        if (panicOn) {
            if (sawModalChange)
                refreshOpenModalDialogs();
            syncPanicOverlay(); // keep panic cover mounted, in top layer, and inside topmost modal
        }
        if (sawRemovedMaskOrHost) {
            pruneDisconnectedShadowRoots();
            reportBadge();
        }
        if (shouldApplyClickBlur && sawClickBlurMutation)
            clickBlurPending = true;
        if ((autoEnabled && (pending.size || readonlyScanNeeded)) || clickBlurPending)
            drainPendingQueue(SYNC_SCAN_BUDGET_MS, { deferPixelate: true });
    });
    const obsOpts = {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["open", "readonly", "value", "type", "disabled", "contenteditable"],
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
    if (hovered && hovered !== el)
        hovered.classList.remove("leakveil-pick-highlight");
    hovered = el;
    if (hovered) {
        const rootNode = hovered.getRootNode?.();
        if (rootNode instanceof ShadowRoot)
            injectStyles(rootNode);
        hovered.classList.add("leakveil-pick-highlight");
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
async function rememberSelector(sel) {
    if (typeof sel !== "string")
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
    try {
        res = await chrome.runtime.sendMessage({
            type: "leakveil:rememberClickblur",
            origin,
            selector: trimmed,
        });
    }
    catch {
        res = undefined;
    }
    if (res && res.ok === true)
        return true;
    if (res && res.ok === false) {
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
    catch {
        return false;
    }
}
function applyRemembered() {
    if (sitePaused || !rememberedSelectors.length)
        return 0;
    let applied = 0;
    for (const sel of rememberedSelectors) {
        try {
            document.querySelectorAll(sel).forEach((el) => {
                if (!el.classList.contains("leakveil-clickblurred") &&
                    el.getAttribute(REVEALED_ATTR) !== "1") {
                    el.classList.add("leakveil-clickblurred");
                    if (!el.hasAttribute("title"))
                        el.setAttribute("title", MASK_TITLE);
                    applied++;
                }
            });
        }
        catch {
            /* stale selector */
        }
    }
    return applied;
}
function clearClickBlurredIn(root) {
    root.querySelectorAll(".leakveil-clickblurred").forEach((el) => {
        el.classList.remove("leakveil-clickblurred");
        if (el.getAttribute("title") === MASK_TITLE &&
            !el.hasAttribute(MASK_ATTR) &&
            !el.classList.contains("leakveil-manual-blur")) {
            el.removeAttribute("title");
        }
    });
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
    while (el && el.nodeType === 1 && el.hasAttribute?.(MASK_ATTR)) {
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
    if (pickMode)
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
    if (!e.isTrusted)
        return;
    const t = resolvePickTarget(e);
    if (!t || t === panicOverlayEl) {
        setHover(null);
        return;
    }
    setHover(t);
}
function onPickClick(e) {
    if (!e.isTrusted)
        return;
    const t = resolvePickTarget(e);
    if (panicOverlayEl && t === panicOverlayEl)
        return; // allow panic overlay click-to-dismiss
    e.preventDefault();
    e.stopPropagation();
    if (!t || sitePaused) {
        disablePickMode();
        Promise.resolve(chrome.runtime.sendMessage({ type: "leakveil:pickCancel" })).catch(() => { });
        return;
    }
    const rootNode = t.getRootNode?.();
    if (rootNode instanceof ShadowRoot) {
        injectStyles(rootNode);
        attachObserver(rootNode);
    }
    t.classList.add("leakveil-clickblurred");
    t.removeAttribute(REVEALED_ATTR);
    if (!t.hasAttribute("title"))
        t.setAttribute("title", MASK_TITLE);
    const sel = cssPath(t);
    if (sel)
        void rememberSelector(sel);
    setHover(null);
    disablePickMode();
    reportBadge(true);
    Promise.resolve(chrome.runtime.sendMessage({ type: "leakveil:pickDone" })).catch(() => { });
}
function onPickEsc(e) {
    if (!e.isTrusted)
        return;
    if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        disablePickMode();
        Promise.resolve(chrome.runtime.sendMessage({ type: "leakveil:pickCancel" })).catch(() => { });
    }
}
// --------------------------------------- selective Alt+Click & context menu ----
let lastContextTarget = null;
function setAutoElementRevealed(el, reveal) {
    const members = maskGroups.get(el) || [el];
    const connectedMembers = members.filter((m) => m.isConnected);
    const firstConnected = connectedMembers[0];
    const activeMode = Object.prototype.hasOwnProperty.call(modeClasses, currentMode) ? currentMode : "blur";
    let groupFakeText;
    if (!reveal && activeMode === "fake" && members.length > 1 && firstConnected) {
        const firstMeta = revealedMeta.get(firstConnected);
        if (firstMeta?.modeClass !== modeClasses.fake || firstMeta.fakeText === undefined) {
            const fullOrig = members.map((m) => originalMaskText.get(m) ?? "").join("");
            const kind = firstConnected.getAttribute(MASK_ATTR) || members[0].getAttribute(MASK_ATTR) || "custom";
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
                const modeCls = ALL_MODE_CLASSES.find((c) => m.classList.contains(c)) || modeClasses.blur;
                const hadManual = m.classList.contains("leakveil-manual-blur");
                const hadClick = m.classList.contains("leakveil-clickblurred");
                revealedMeta.set(m, { modeClass: modeCls, hadManual, hadClick, revealedValue: m.value || "" });
                m.classList.remove("leakveil-masked", ...ALL_MODE_CLASSES, "leakveil-manual-blur", "leakveil-clickblurred");
                m.setAttribute(REVEALED_ATTR, "1");
            }
            else {
                const meta = revealedMeta.get(m);
                const inputModeCls = activeMode === "solid" ? modeClasses.solid : modeClasses.blur;
                m.removeAttribute(REVEALED_ATTR);
                m.classList.remove(...ALL_MODE_CLASSES);
                m.classList.add("leakveil-masked", inputModeCls);
                if (meta?.hadManual)
                    m.classList.add("leakveil-manual-blur");
                if (meta?.hadClick)
                    m.classList.add("leakveil-clickblurred");
            }
            continue;
        }
        const orig = originalMaskText.get(m);
        if (reveal) {
            const modeCls = ALL_MODE_CLASSES.find((c) => m.classList.contains(c)) || modeClasses.blur;
            const fakeText = modeCls === modeClasses.fake ? m.textContent : undefined;
            const hadManual = m.classList.contains("leakveil-manual-blur");
            const hadClick = m.classList.contains("leakveil-clickblurred");
            revealedMeta.set(m, { modeClass: modeCls, fakeText, hadManual, hadClick });
            m.classList.remove("leakveil-masked", ...ALL_MODE_CLASSES, "leakveil-manual-blur", "leakveil-clickblurred");
            m.setAttribute(REVEALED_ATTR, "1");
            if (orig !== undefined && (modeCls === modeClasses.fake || modeCls === modeClasses.pixelate)) {
                m.textContent = orig;
            }
        }
        else {
            const meta = revealedMeta.get(m);
            const modeCls = modeClasses[activeMode];
            m.removeAttribute(REVEALED_ATTR);
            m.classList.remove(...ALL_MODE_CLASSES);
            m.classList.add("leakveil-masked", modeCls);
            if (meta?.hadManual)
                m.classList.add("leakveil-manual-blur");
            if (meta?.hadClick)
                m.classList.add("leakveil-clickblurred");
            if (activeMode === "fake") {
                if (meta?.modeClass === modeClasses.fake && meta.fakeText !== undefined) {
                    m.textContent = meta.fakeText;
                }
                else if (groupFakeText !== undefined) {
                    m.textContent = m === firstConnected ? groupFakeText : "";
                }
                else if (orig !== undefined) {
                    m.textContent = fakeValue(m.getAttribute(MASK_ATTR) || "custom", orig);
                }
            }
            else if (activeMode === "pixelate" && orig !== undefined) {
                m.textContent = orig;
                pixelateSpan(m, orig);
            }
            else if (orig !== undefined) {
                m.textContent = orig;
            }
        }
    }
}
function toggleElementReveal(target, forceReveal) {
    if (!target || target.nodeType !== 1)
        return false;
    if (target.hasAttribute(MASK_ATTR)) {
        const isRev = target.getAttribute(REVEALED_ATTR) === "1";
        const next = forceReveal !== undefined ? forceReveal : !isRev;
        if (next !== isRev) {
            setAutoElementRevealed(target, next);
        }
        else if (next && (target.classList.contains("leakveil-manual-blur") || target.classList.contains("leakveil-clickblurred"))) {
            target.classList.remove("leakveil-manual-blur", "leakveil-clickblurred");
        }
        return true;
    }
    if (target.classList.contains("leakveil-manual-blur") || target.classList.contains("leakveil-clickblurred") || target.hasAttribute(REVEALED_ATTR)) {
        const isManual = target.classList.contains("leakveil-manual-blur");
        const isClick = target.classList.contains("leakveil-clickblurred");
        const isRev = target.getAttribute(REVEALED_ATTR) === "1";
        const next = forceReveal !== undefined ? forceReveal : !isRev;
        if (next && (isManual || isClick)) {
            revealedMeta.set(target, { manual: isManual, click: isClick });
            target.classList.remove("leakveil-manual-blur", "leakveil-clickblurred");
            target.setAttribute(REVEALED_ATTR, "1");
        }
        else if (!next && isRev) {
            const meta = revealedMeta.get(target);
            target.removeAttribute(REVEALED_ATTR);
            if (meta?.manual)
                target.classList.add("leakveil-manual-blur");
            if (meta?.click)
                target.classList.add("leakveil-clickblurred");
        }
        return true;
    }
    return false;
}
function findInteractiveTargetFromEvent(e) {
    const path = typeof e.composedPath === "function" ? e.composedPath() : [e.target];
    for (const node of path) {
        if (!node || node.nodeType !== 1)
            continue;
        const match = node.closest?.(MASK_OR_REVEALED_SELECTOR) ||
            (node.matches?.(MASK_OR_REVEALED_SELECTOR) ? node : null);
        if (match)
            return match;
    }
    return null;
}
document.addEventListener("click", (e) => {
    if (!e.isTrusted || pickMode || !e.altKey)
        return;
    const target = findInteractiveTargetFromEvent(e);
    if (!target)
        return;
    e.preventDefault();
    e.stopPropagation();
    toggleElementReveal(target);
    reportBadge(true);
}, true);
document.addEventListener("contextmenu", (e) => {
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
}, true);
for (const evName of ["change", "focus", "blur"]) {
    document.addEventListener(evName, (e) => {
        if (!autoEnabled)
            return;
        const t = e.target;
        if (t && t.nodeType === 1) {
            const tag = upperTag(t);
            if ((tag === "INPUT" || tag === "TEXTAREA") &&
                (isEligibleReadonlyInput(t) || t.hasAttribute(MASK_ATTR) || t.hasAttribute(REVEALED_ATTR))) {
                pending.add(t);
                scheduleScan();
            }
        }
    }, true);
}
function applyManualBlur(el) {
    if (!el || !el.isConnected || el === document.documentElement || el === document.body)
        return false;
    if (panicOverlayEl && (el === panicOverlayEl || panicOverlayEl.contains(el)))
        return false;
    const rootNode = el.getRootNode?.();
    if (rootNode instanceof ShadowRoot) {
        injectStyles(rootNode);
        attachObserver(rootNode);
    }
    el.removeAttribute(REVEALED_ATTR);
    el.classList.add("leakveil-manual-blur");
    if (!el.hasAttribute("title"))
        el.setAttribute("title", MASK_TITLE);
    return true;
}
function applyContextUnblur(el) {
    if (!el || !el.isConnected)
        return false;
    let acted = false;
    let curManual = closestComposed(el, ".leakveil-manual-blur");
    while (curManual) {
        curManual.classList.remove("leakveil-manual-blur");
        const meta = revealedMeta.get(curManual);
        if (meta)
            meta.hadManual = false;
        if (!curManual.hasAttribute(MASK_ATTR) && !curManual.classList.contains("leakveil-clickblurred")) {
            curManual.removeAttribute(REVEALED_ATTR);
            if (curManual.getAttribute("title") === MASK_TITLE)
                curManual.removeAttribute("title");
        }
        acted = true;
        curManual = closestComposed(parentComposed(curManual), ".leakveil-manual-blur");
    }
    const masked = closestComposed(el, `[${MASK_ATTR}]`);
    if (masked) {
        toggleElementReveal(masked, true);
        acted = true;
    }
    let curClick = closestComposed(el, ".leakveil-clickblurred");
    while (curClick) {
        toggleElementReveal(curClick, true);
        acted = true;
        curClick = closestComposed(parentComposed(curClick), ".leakveil-clickblurred");
    }
    return acted;
}
function resetOverridesIn(root) {
    root.querySelectorAll(".leakveil-manual-blur, .leakveil-clickblurred").forEach((el) => {
        el.classList.remove("leakveil-manual-blur", "leakveil-clickblurred");
        const meta = revealedMeta.get(el);
        if (meta) {
            meta.hadManual = false;
            meta.hadClick = false;
            meta.manual = false;
            meta.click = false;
        }
        if (el.getAttribute("title") === MASK_TITLE && !el.hasAttribute(MASK_ATTR))
            el.removeAttribute("title");
    });
    const seenGroups = new Set();
    root.querySelectorAll(`[${REVEALED_ATTR}]`).forEach((el) => {
        if (el.hasAttribute(MASK_ATTR)) {
            const meta = revealedMeta.get(el);
            if (meta) {
                meta.hadManual = false;
                meta.hadClick = false;
            }
            const grp = maskGroups.get(el);
            if (grp) {
                if (seenGroups.has(grp))
                    return;
                seenGroups.add(grp);
            }
            setAutoElementRevealed(el, false);
        }
        else {
            el.removeAttribute(REVEALED_ATTR);
            revealedMeta.delete(el);
            if (el.getAttribute("title") === MASK_TITLE)
                el.removeAttribute("title");
        }
    });
}
function resetAllPageOverrides() {
    clickblurGen++;
    rememberedSelectors = [];
    rememberedLoaded = true;
    const origin = getPersistableOrigin();
    if (origin) {
        void (async () => {
            let res;
            try {
                res = await chrome.runtime.sendMessage({
                    type: "leakveil:clearOriginClickblur",
                    origin,
                });
            }
            catch {
                res = undefined;
            }
            if (res && (res.ok === true || res.ok === false))
                return;
            try {
                const all = ((await chrome.storage.local.get(CLICKBLUR_KEY))[CLICKBLUR_KEY] || {});
                if (Object.prototype.hasOwnProperty.call(all, origin)) {
                    delete all[origin];
                    await chrome.storage.local.set({ [CLICKBLUR_KEY]: all });
                }
            }
            catch {
                /* storage unavailable */
            }
        })();
    }
    pruneDisconnectedShadowRoots();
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
let openModalDialogs = [];
function applyPanicStyles(el) {
    // inline with !important: no global #id rule that would style page-owned elements.
    // the popover UA sheet sets width/height fit-content, margin auto, padding and a
    // border, so the box is pinned back to the full viewport here as well.
    const styles = {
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
    for (const [name, value] of Object.entries(styles))
        el.style.setProperty(name, value, "important");
}
function panicOverlayInTopLayer(el) {
    try { return el.matches(":popover-open"); } catch (_) { return false; }
}
function refreshOpenModalDialogs() {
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
    const modals = refreshOpenModalDialogs();
    if (modals.length)
        return modals[modals.length - 1];
    return document.documentElement;
}
function onPopoverToggle(e) {
    if (!panicOn || !panicOverlayEl || !panicOverlayEl.isConnected)
        return;
    if (e.newState !== "open" || e.target === panicOverlayEl)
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
        if (document.activeElement && typeof document.activeElement.blur === "function")
            document.activeElement.blur();
    }
    catch (_) { /* ignore */ }
    const el = document.createElement("div");
    el.id = "leakveil-panic-overlay";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("tabindex", "-1");
    el.textContent = "LeakVeil panic mode - press panic shortcut or click to dismiss";
    applyPanicStyles(el);
    el.addEventListener("click", (e) => {
        if (!e.isTrusted)
            return;
        e.preventDefault();
        e.stopPropagation();
        togglePanic(false);
        try {
            Promise.resolve(chrome.runtime.sendMessage({ type: "leakveil:panic-dismiss" })).catch(() => { });
        }
        catch (_) { /* runtime unavailable */ }
    });
    mount.appendChild(el);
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
        if (document.documentElement)
            collectShadowRoots(document.documentElement, []);
        if (!visible) {
            panicOverlayEl = showPanicOverlay();
        }
        else if (panicOverlayEl.hasAttribute("popover") && !panicOverlayInTopLayer(panicOverlayEl)) {
            try { panicOverlayEl.showPopover(); } catch (_) { } // page closed it: reopen
        }
    }
    else if (panicOverlayEl) {
        try { panicOverlayEl.hidePopover(); } catch (_) { }
        panicOverlayEl.remove();
        panicOverlayEl = null;
    }
}
function syncPanicOverlay() {
    if (!panicOn)
        return;
    if (!panicOverlayEl || !panicOverlayEl.isConnected) {
        togglePanic(true);
        return;
    }
    const mount = panicMountPoint();
    if (!mount)
        return;
    if (panicOverlayEl.parentNode !== mount) {
        if (panicOverlayEl.hasAttribute("popover")) {
            try { panicOverlayEl.hidePopover(); } catch (_) { }
        }
        mount.appendChild(panicOverlayEl);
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
    }
}
// ---------------------------------------------------------------- messages ----
function countLiveMasks() {
    pruneDisconnectedShadowRoots();
    const roots = [document];
    for (const root of observedRoots.keys()) {
        if (root instanceof ShadowRoot && root.host?.isConnected)
            roots.push(root);
    }
    const seenGroups = new Set();
    const countedEls = new Set();
    let count = 0;
    for (const root of roots) {
        root.querySelectorAll(`[${MASK_ATTR}]`).forEach((el) => {
            if (!el.isConnected || el.getAttribute(REVEALED_ATTR) === "1")
                return;
            countedEls.add(el);
            const grp = maskGroups.get(el);
            if (grp) {
                if (seenGroups.has(grp))
                    return;
                seenGroups.add(grp);
            }
            count++;
        });
        root.querySelectorAll(".leakveil-clickblurred, .leakveil-manual-blur").forEach((el) => {
            if (!el.isConnected || el.getAttribute(REVEALED_ATTR) === "1" || countedEls.has(el))
                return;
            countedEls.add(el);
            count++;
        });
    }
    return count;
}
let badgeTimer = null;
let lastBadgeKey = "";
let hasSentInitialBadge = false;
function emitBadgeUpdate() {
    const count = countLiveMasks();
    const key = `${count}|${sitePaused ? 1 : 0}|${autoEnabled ? 1 : 0}|${appliedRevision}`;
    if (key === lastBadgeKey)
        return;
    lastBadgeKey = key;
    const initial = !hasSentInitialBadge;
    hasSentInitialBadge = true;
    const rollbackOnFail = () => {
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
    catch {
        rollbackOnFail();
    }
}
function reportBadge(immediate = false) {
    if (immediate) {
        clearTimeout(badgeTimer);
        badgeTimer = null;
        emitBadgeUpdate();
        return;
    }
    clearTimeout(badgeTimer);
    badgeTimer = setTimeout(() => {
        badgeTimer = null;
        emitBadgeUpdate();
    }, 30);
}
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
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
});
// Live settings propagation: options/popup writes take effect on open pages
// without a reload or a per-tab message. Debounced (one logical change can
// produce several storage writes) and coalesced (never two rescans at once).
let initRunning = false;
let initAgain = false;
let initialized = false;
let appliedRevision = 0;
function requestReinit() {
    initAgain = true;
    if (!initRunning)
        void runInitLoop().catch((error) => console.error("LeakVeil reinitialization failed", error));
}
async function runInitLoop() {
    initRunning = true;
    try {
        while (initAgain) {
            initAgain = false;
            await init(initialized);
            initialized = true;
        }
    }
    finally {
        initRunning = false;
        if (initAgain)
            void runInitLoop().catch((error) => console.error("LeakVeil reinitialization failed", error));
    }
}
let settingsRescanTimer = null;
chrome.storage.onChanged.addListener((changes, area) => {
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
        settingsRescanTimer = setTimeout(requestReinit, 150);
    }
});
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
    root.querySelectorAll(`[${MASK_ATTR}]`).forEach((el) => {
        const grp = maskGroups.get(el);
        if (keepRevealed && el.getAttribute(REVEALED_ATTR) === "1") {
            if (grp) {
                if (keptGroups.has(grp))
                    return;
                if (!strippedGroups.has(grp) && maskStillMatchesPatterns(el, grp)) {
                    keptGroups.add(grp);
                    return;
                }
                strippedGroups.add(grp);
            }
            else if (maskStillMatchesPatterns(el, null)) {
                return;
            }
        }
        if (upperTag(el) === "INPUT" || upperTag(el) === "TEXTAREA") {
            unmaskReadonlyInput(el);
            revealedMeta.delete(el);
            return;
        }
        stripAutoMaskFromElement(el, true);
    });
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
async function init(rescan = false) {
    try {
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
        catch {
            storageRes = null;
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
        if (rescan) {
            pending.clear();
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
                scanRoot(document.documentElement, { deferPixelate: true });
            }
            applyRemembered();
            takeObserverRecords();
            liftBootVeil();
            reportBadge(true);
        }
        if (document.readyState === "loading" && !domContentLoadedBound) {
            domContentLoadedBound = true;
            document.addEventListener("DOMContentLoaded", () => {
                injectStyles();
                if (autoEnabled && document.documentElement) {
                    scanRoot(document.documentElement, { deferPixelate: true });
                }
                if (!sitePaused) {
                    applyRemembered();
                }
                takeObserverRecords();
                liftBootVeil();
                lastBadgeKey = "";
                reportBadge(true);
            }, { once: true });
        }
    }
    finally {
        liftBootVeil();
    }
}
window.addEventListener("pagehide", () => {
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
    try {
        Promise.resolve(chrome.runtime.sendMessage({
            type: "leakveil:badgeUpdate",
            count: 0,
            sitePaused,
            enabled: autoEnabled,
            appliedRevision,
            initial: false,
        })).catch(() => { });
    }
    catch {
        /* runtime unavailable */
    }
});
window.addEventListener("pageshow", (e) => {
    if (!e.persisted)
        return;
    lastBadgeKey = "";
    rememberedLoaded = false;
    reportBadge(true);
    requestReinit();
});
document.addEventListener("prerenderingchange", () => {
    lastBadgeKey = "";
    hasSentInitialBadge = false;
    reportBadge(true);
});
// Slow fallback sweep for remembered click-blurs, late attachShadow & readonly inputs
setInterval(() => {
    pruneDisconnectedShadowRoots();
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
requestReinit(); // first load goes through the same serialized loop

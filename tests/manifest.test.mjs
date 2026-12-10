/**
 * LeakVeil Web - manifest/package sanity tests (no dependencies).
 * Verifies the MV3 manifest parses, stays minimal-permission, references
 * only files that exist, and that no shipped file makes network calls or uses
 * unsafe DOM sinks.
 *
 * Run: node tests/manifest.test.mjs
 */
import { readFileSync, existsSync } from "node:fs";

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond) {
    if (cond) { passed++; }
    else { failed++; failures.push(name); console.error(`FAIL: ${name}`); }
}

const root = new URL("../", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("manifest.json", root), "utf8"));
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
const pkgLock = JSON.parse(readFileSync(new URL("package-lock.json", root), "utf8"));

check("manifest v3", manifest.manifest_version === 3);
check("name and version present", typeof manifest.name === "string" && /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(manifest.version));
check("manifest version matches package.json and package-lock.json",
    manifest.version === pkg.version &&
    manifest.version === pkgLock.version &&
    manifest.version === pkgLock.packages?.[""]?.version);
check("package.json author is LeakVeil", pkg.author === "LeakVeil");
check("minimum_chrome_version is 114", manifest.minimum_chrome_version === "114");
check(
    "only storage and contextMenus permissions (no tabs)",
    JSON.stringify([...(manifest.permissions || [])].sort()) === JSON.stringify(["contextMenus", "storage"]) &&
    !(manifest.permissions || []).includes("tabs"),
);
check("no host, optional, WAR, or sandbox permissions",
    (!manifest.host_permissions || manifest.host_permissions.length === 0) &&
    !manifest.optional_permissions &&
    !manifest.optional_host_permissions &&
    !manifest.web_accessible_resources &&
    !manifest.sandbox);
check("no remote code: no externally_connectable web origins", !manifest.externally_connectable?.matches);
check("background service_worker is classic script (no module type)",
    manifest.background?.service_worker === "background.js" && !manifest.background?.type);
check("content script runs at document_start", manifest.content_scripts?.[0]?.run_at === "document_start");
check("content script injects content.css",
    Array.isArray(manifest.content_scripts?.[0]?.css) &&
    manifest.content_scripts[0].css.includes("content.css"));
// Chrome Web Store caps the manifest description at 132 characters.
check(
    "description is non-empty and <= 132 chars",
    typeof manifest.description === "string" && manifest.description.length > 0 && manifest.description.length <= 132,
);

const referenced = [
    manifest.background?.service_worker,
    manifest.action?.default_popup,
    manifest.options_page,
    ...(manifest.content_scripts || []).flatMap((cs) => [...(cs.js || []), ...(cs.css || [])]),
    ...Object.values(manifest.icons || {}),
];
check("all required manifest paths are non-empty strings", referenced.every((f) => typeof f === "string" && f.length > 0));
for (const f of referenced.filter(Boolean)) {
    check(`referenced file exists: ${f}`, existsSync(new URL(f, root)));
}

// RUNTIME_ALLOWLIST parity check
const packager = readFileSync(new URL("scripts/package-store.mjs", root), "utf8");
const allowMatch = packager.match(/const RUNTIME_ALLOWLIST = \[([\s\S]*?)\];/);
const allowlist = allowMatch
    ? Array.from(allowMatch[1].matchAll(/"([^"]+)"/g), (m) => m[1])
    : [];
const localFiles = ["content.css", "content.js", "background.js", "popup.js", "options.js", "popup.html", "options.html"];
check("RUNTIME_ALLOWLIST has strictly 13 files including LICENSE and NOTICE.txt and 0 markdown files",
    allowlist.length === 13 &&
    allowlist.includes("content.css") &&
    allowlist.includes("LICENSE") &&
    allowlist.includes("NOTICE.txt") &&
    allowlist.every((f) => !/\.(?:md)$/i.test(f)));
check("RUNTIME_ALLOWLIST JS/HTML/CSS files match scanned localFiles",
    JSON.stringify(allowlist.filter((f) => /\.(?:js|html|css)$/.test(f)).sort()) === JSON.stringify([...localFiles].sort()));
check("packager validates content_scripts[].css against RUNTIME_ALLOWLIST",
    packager.includes("cs.css"));
for (const ref of referenced.filter(Boolean)) {
    check(`manifest reference is allowlisted: ${ref}`, allowlist.includes(ref));
}

// Zero-network guarantee & XSS/exec sink audit across all shipped JS & HTML files.
const networkRe = /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|navigator\.sendBeacon|WebTransport|RTCPeerConnection|importScripts\s*\(|sendNativeMessage|(?:https?|wss?):\/\/|["'`(=]\s*\/\/[A-Za-z0-9]/i;
const unsafeSinkRe = /\.(?:innerHTML|outerHTML)\b|\binsertAdjacentHTML\s*\(|\bdocument\.write(?:ln)?\s*\(|\bDOMParser\b|\bsrcdoc\b|\beval\s*\(|\bnew\s+Function\s*\(/;
for (const f of localFiles) {
    const src = readFileSync(new URL(f, root), "utf8");
    check(`zero-network: ${f}`, !networkRe.test(src));
    check(`zero unsafe DOM/exec sinks: ${f}`, !unsafeSinkRe.test(src));
}

const normDigits = (s) => String(s).replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (c) =>
    String.fromCharCode(48 + (c.charCodeAt(0) >= 0x06F0 ? c.charCodeAt(0) - 0x06F0 : c.charCodeAt(0) - 0x0660)));
const isReservedIpv4 = (ip) => {
    const parts = ip.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b, c, d] = parts;
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
        a === 127 || (a === 0 && b === 0 && c === 0 && d === 0) ||
        (a === 255 && b === 255 && c === 255 && d === 255) ||
        (a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113);
};
const phoneRe = /(?<![A-Za-z0-9_])(?:\+\d{1,3}[-. ]?\(?\d{2,4}\)?[-. ]?\d{3,4}[-. ]?\d{3,6}|\(\d{3}\)[-. ]?\d{3}[-. ]?\d{4}|\d{3,4}[-. ]\d{3,4}[-. ]\d{4})(?![A-Za-z0-9_])/g;
const localPathRe = /(?:[A-Za-z]:\\[^\s"'`]+|\/Users\/[^\s"'`]+|\/home\/[^\s"'`]+)/;
for (const f of ["manifest.json", ...localFiles, "NOTICE.txt", "README.md", "PRIVACY.md", "SECURITY.md", "CONTRIBUTING.md"]) {
    const raw = readFileSync(new URL(f, root), "utf8");
    const norm = normDigits(raw);
    const v4s = norm.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) || [];
    const liveV4 = v4s.filter((ip) => !isReservedIpv4(ip));
    const v6s = norm.match(/(?<![A-Za-z0-9_:])(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}(?![A-Za-z0-9_:])/g) || [];
    const liveV6 = v6s.filter((ip) => /[0-9a-fA-F]/.test(ip) && ip.split(":").length >= 3 && !ip.includes(":::") &&
        !/^(?:2001:0?db8:|::1$)/i.test(ip));
    const phones = (norm.match(phoneRe) || []).filter((p) => {
        const d = p.replace(/\D/g, "");
        return d.length >= 9 && d.length <= 15 &&
            !/^1?55501\d{2}$/.test(d) && d !== "000000000000";
    });
    check(`PII hygiene (reserved ranges only, no local paths): ${f}`,
        liveV4.length === 0 && liveV6.length === 0 && phones.length === 0 && !localPathRe.test(raw));
}

// Panic hotkey must be wired to the background command the content script handles.
check("panic command defined (Ctrl+Shift+X / Command+Shift+X)",
    manifest.commands?.["panic-blur"]?.suggested_key?.default === "Ctrl+Shift+X" &&
    manifest.commands?.["panic-blur"]?.suggested_key?.mac === "Command+Shift+X");
const bg = readFileSync(new URL("background.js", root), "utf8");
check("background relays panic-blur", bg.includes('"panic-blur"') && bg.includes("leakveil:panic"));
check("background registers contextMenus (blur + unblur)",
    bg.includes("contextMenus") && bg.includes("leakveil:contextBlur") && bg.includes("leakveil:contextUnblur"));
const content = readFileSync(new URL("content.js", root), "utf8");
check("content handles leakveil:panic and leakveil:contextUnblur",
    content.includes('"leakveil:panic"') && content.includes('"leakveil:contextUnblur"'));
// Solid mode must also defeat -webkit-text-fill-color overrides from page CSS.
check("solid mode forces text-fill-color transparent", content.includes("-webkit-text-fill-color: transparent !important"));
check("solid mode survives forced-colors (high contrast)", content.includes("forced-color-adjust: none !important"));
check("solid mode enforces user-select: none !important", content.includes("user-select: none !important"));
check("content.js uses inline opacity boot veil and does not write data-leakveil or Alt+Click title attributes",
    !content.includes("data-leakveil") &&
    !content.includes("Alt+Click to reveal/hide") &&
    content.includes('setProperty("opacity", "0", "important")'));
check("panic overlay uses kebab-case z-index", content.includes('"z-index": "2147483647"'));
const popupHtml = readFileSync(new URL("popup.html", root), "utf8");
check("popup switches use <span class=\"switch\"> + role=\"switch\" + aria-hidden slider",
    popupHtml.includes('<span class="switch">') &&
    popupHtml.includes('role="switch"') &&
    popupHtml.includes('aria-hidden="true"') &&
    !popupHtml.includes('<label class="switch">'));
// Phone detector must not treat bare long digit runs (>12, no +) as phones.
check("phone validator caps bare runs at 12 digits", content.includes('d.length > 12 && !s.trim().startsWith("+")'));
check("version is 1.0.2", manifest.version === "1.0.2" && pkg.version === "1.0.2");
check("NOTICE.txt exists and contains GPL-3.0-only attribution", (() => {
    const noticeUrl = new URL("NOTICE.txt", root);
    if (!existsSync(noticeUrl)) return false;
    const notice = readFileSync(noticeUrl, "utf8");
    return notice.includes("LeakVeil Web v1.0.2") &&
        notice.includes("Copyright (C) 2026 LeakVeil contributors") &&
        notice.includes("GPL-3.0-only") &&
        notice.includes("LICENSE");
})());
check("package.json and package-lock.json declare GPL-3.0-only license",
    pkg.license === "GPL-3.0-only" && pkgLock.packages?.[""]?.license === "GPL-3.0-only");
check(".gitattributes enforces LF text and binary png", (() => {
    const gaUrl = new URL(".gitattributes", root);
    if (!existsSync(gaUrl)) return false;
    const ga = readFileSync(gaUrl, "utf8");
    return ga.includes("* text=auto eol=lf") && ga.includes("*.png binary");
})());
check("LICENSE exists and contains verbatim GPL-3.0 header and terms", (() => {
    const licUrl = new URL("LICENSE", root);
    if (!existsSync(licUrl)) return false;
    const lic = readFileSync(licUrl, "utf8");
    return lic.includes("GNU GENERAL PUBLIC LICENSE") &&
        lic.includes("Version 3, 29 June 2007") &&
        lic.includes("END OF TERMS AND CONDITIONS") &&
        lic.includes("How to Apply These Terms");
})());
for (const docFile of ["PRIVACY.md", "SECURITY.md", "CONTRIBUTING.md"]) {
    check(`release doc exists and is non-empty: ${docFile}`, (() => {
        const u = new URL(docFile, root);
        return existsSync(u) && readFileSync(u, "utf8").trim().length > 0;
    })());
}
const readme = readFileSync(new URL("README.md", root), "utf8");
check("README accurately lists storage and contextMenus permissions",
    readme.includes("storage") && readme.includes("contextMenus") && readme.includes("chrome.storage.session") && !readme.includes("sole permission"));
const optionsHtml = readFileSync(new URL("options.html", root), "utf8");
check("options.html sets accessible placeholder color #9da7b3",
    /input::placeholder\s*\{[^}]*color:\s*#9da7b3/.test(optionsHtml));
const legacyBlueRe = /#(?:1f6feb|58a6ff|2b7fff|1a60cc)\b/i;
for (const f of localFiles) {
    const src = readFileSync(new URL(f, root), "utf8");
    check(`zero legacy blue accents in ${f}`, !legacyBlueRe.test(src));
}
check("package-store.mjs uses fileURLToPath for cross-platform path resolution",
    packager.includes("fileURLToPath"));

const contentCss = readFileSync(new URL("content.css", root), "utf8");
check("content.css has 0 external URLs and 0 @import directives",
    !/url\s*\(/i.test(contentCss) && !/@import\b/i.test(contentCss));
check("content.css contains zero static fingerprinting selectors",
    !contentCss.includes("leakveil-boot-veil") &&
    !contentCss.includes(".leakveil-masked") &&
    !contentCss.includes(".lv-mode-") &&
    !contentCss.includes(".leakveil-clickblurred") &&
    !contentCss.includes(".leakveil-manual-blur") &&
    !contentCss.includes("data-leakveil"));
const legacyBrandRe = new RegExp(["key" + "blur", "kb" + "-mode-"].join("|"), "i");
for (const f of ["manifest.json", ...localFiles, "NOTICE.txt", "README.md", "PRIVACY.md", "SECURITY.md", "CONTRIBUTING.md", "package.json", "package-lock.json", "scripts/package-store.mjs"]) {
    const src = readFileSync(new URL(f, root), "utf8");
    check(`zero legacy brand strings: ${f}`, !legacyBrandRe.test(src));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) { console.error("Failures:", failures.join(" | ")); process.exit(1); }

/**
 * LeakVeil Web - DOM behavior tests.
 * Loads the real content.js into a jsdom page with a stubbed `chrome` API and
 * exercises scanning, all four mask modes, mutation pickup, panic, settings
 * changes, click-blur memory and shadow DOM.
 *
 * Needs the dev-only dependency jsdom:  npm install jsdom
 * Run:  node tests/dom.test.mjs
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { JSDOM, VirtualConsole } from "jsdom";

const CONTENT_JS_PATH = path.resolve(fileURLToPath(new URL("../content.js", import.meta.url)));
const src = readFileSync(CONTENT_JS_PATH, "utf8");
const contentScript = new vm.Script(src, { filename: CONTENT_JS_PATH });
const SETTINGS_KEY = "leakveil:settings";
const CLICKBLUR_KEY = "leakveil:clickblur";
const SK_LIVE_PREFIX = ["sk", "live", ""].join("_");
const FAKE_STRIPE_KEY = ["sk", "live", "4eC39HqLyjWDarjtT1zdp7dc"].join("_");
const FAKE_STRIPE_SPA_KEY = ["sk", "live", "SPATEST1122334455667788"].join("_");
const FAKE_RSA_PEM = [
    `${"-".repeat(5)}BEGIN RSA ${["PRIVATE", "KEY"].join(" ")}${"-".repeat(5)}`,
    "MIIEpAIBAAKCAQEA7",
    `${"-".repeat(5)}END RSA ${["PRIVATE", "KEY"].join(" ")}${"-".repeat(5)}`,
].join("\n");

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond) {
    if (cond) { passed++; }
    else { failed++; failures.push(name); console.error(`FAIL: ${name}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TRUSTED_SYM = Symbol("leakveil-test-trusted");
function trusted(ev) {
    ev[TRUSTED_SYM] = true;
    return ev;
}

function profile(over = {}) {
    return {
        name: "T", enabled: true, mode: "solid",
        patterns: { apiKey: true, email: true, phone: true, ip: true, card: true },
        customWords: [], ...over,
    };
}
function settingsOf(p) {
    return { version: 1, activeProfileId: "default", profiles: { default: p } };
}
function getInjectedStyle(root) {
    const styles = root.querySelectorAll ? [...root.querySelectorAll("style")] : [];
    return styles.find((s) => s.textContent && s.textContent.includes("forced-color-adjust")) || null;
}
function getSessionClasses(doc) {
    const st = getInjectedStyle(doc);
    const css = st?.textContent || "";
    const pick = (re) => css.match(re)?.[1] || "";
    const pick2 = (re) => css.match(re)?.[2] || "";
    return {
        styleId: st?.id || "",
        mask: pick(/\.([a-z0-9]+)\s*\{\s*border-radius:\s*3px;/i),
        blur: pick2(/\.([a-z0-9]+)\.([a-z0-9]+)\s*\{\s*filter:\s*blur\(5px\)/i),
        solid: pick2(/\.([a-z0-9]+)\.([a-z0-9]+)\s*\{\s*background:\s*#1a1a1a/i),
        pixelate: pick2(/\.([a-z0-9]+)\.([a-z0-9]+)\s*\{\s*display:\s*inline;/i),
        fake: pick2(/\.([a-z0-9]+)\.([a-z0-9]+)\s*\{\s*border-radius:\s*3px;\s*\}/i),
        clickblur: pick(/\.([a-z0-9]+)\s*\{\s*filter:\s*blur\(8px\)/i),
        manualblur: pick(/\.([a-z0-9]+)\s*\{\s*filter:\s*blur\(10px\)/i),
        pick: pick(/\.([a-z0-9]+)\s*\{\s*outline:\s*2px solid #ff5f56/i),
    };
}
function findMaskSpans(root, doc = root.ownerDocument || root) {
    const cls = getSessionClasses(doc);
    return cls.mask ? [...root.querySelectorAll(`span.${cls.mask}`)] : [];
}
function findPanicOverlay(root = document) {
    return root.querySelector('[role="dialog"][aria-modal="true"]');
}

function makePage(html, { url = "https://example.test/page", settings = settingsOf(profile()), storage = {}, setupWindow } = {}) {
    const vc = new VirtualConsole(); // swallow jsdom "not implemented" noise
    vc.on("error", () => {});
    vc.on("jsdomError", () => {});
    const dom = new JSDOM(`<!doctype html><html><head></head><body>${html}</body></html>`, {
        url,
        runScripts: "outside-only",
        pretendToBeVisual: true,
        virtualConsole: vc,
    });
    const { window } = dom;
    window.structuredClone = structuredClone;
    if (!window.CSS) window.CSS = {};
    if (!window.CSS.escape) window.CSS.escape = (s) => s.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
    const listeners = { message: [], changed: [] };
    const sentMessages = [];
    const store = { ...storage, [SETTINGS_KEY]: settings };
    window.chrome = {
        runtime: {
            id: "ext-test-id",
            onMessage: {
                addListener: (fn) => listeners.message.push(fn),
                removeListener: (fn) => {
                    const idx = listeners.message.indexOf(fn);
                    if (idx >= 0) listeners.message.splice(idx, 1);
                },
            },
            sendMessage: async (msg) => { sentMessages.push(msg); return {}; },
            lastError: null,
        },
        storage: {
            local: {
                get: async (k) => {
                    if (Array.isArray(k)) {
                        const out = {};
                        for (const key of k) {
                            if (Object.prototype.hasOwnProperty.call(store, key))
                                out[key] = store[key];
                        }
                        return out;
                    }
                    if (k == null)
                        return { ...store };
                    return Object.prototype.hasOwnProperty.call(store, k) ? { [k]: store[k] } : {};
                },
                set: async (obj) => { Object.assign(store, obj); },
            },
            onChanged: {
                addListener: (fn) => listeners.changed.push(fn),
                removeListener: (fn) => {
                    const idx = listeners.changed.indexOf(fn);
                    if (idx >= 0) listeners.changed.splice(idx, 1);
                },
            },
        },
    };
    if (setupWindow) setupWindow(window);
    const wrappedListeners = new WeakMap();
    const origAdd = window.EventTarget.prototype.addEventListener;
    const origRem = window.EventTarget.prototype.removeEventListener;
    const wrapListener = (fn) => {
        if (typeof fn !== "function") return fn;
        let wrapped = wrappedListeners.get(fn);
        if (!wrapped) {
            wrapped = function (e) {
                const ev = (e && e[TRUSTED_SYM])
                    ? new Proxy(e, {
                        get(target, prop) {
                            if (prop === "isTrusted") return true;
                            const val = Reflect.get(target, prop, target);
                            return typeof val === "function" ? val.bind(target) : val;
                        },
                    })
                    : e;
                return fn.call(this, ev);
            };
            wrappedListeners.set(fn, wrapped);
        }
        return wrapped;
    };
    window.EventTarget.prototype.addEventListener = function (type, fn, opts) {
        return origAdd.call(this, type, wrapListener(fn), opts);
    };
    window.EventTarget.prototype.removeEventListener = function (type, fn, opts) {
        return origRem.call(this, type, wrappedListeners.get(fn) || fn, opts);
    };
    contentScript.runInContext(dom.getInternalVMContext());
    return { window, listeners, store, dom, sentMessages };
}

const send = (pg, msg) => {
    let out;
    pg.listeners.message[0](msg, {}, (r) => { out = r; });
    return out;
};
async function changeSettings(pg, settings) {
    pg.store[SETTINGS_KEY] = settings;
    for (const fn of pg.listeners.changed) fn({ [SETTINGS_KEY]: { newValue: settings } }, "local");
    await sleep(400); // debounce 150ms + async init + scan
}

async function main() {
    // 1. basic blur masking on init ----------------------------------------
    {
        const pg = makePage(`<p>Contact user@example.com today</p>`, { settings: settingsOf(profile({ mode: "blur" })) });
        await sleep(80);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const spans = findMaskSpans(d);
        check("blur: email wrapped in masked span", spans.length === 1);
        check("blur: blur class applied & zero data-leakveil attr",
            spans[0]?.classList.contains(cls.blur) && !spans[0]?.hasAttribute("data-leakveil"));
        check("blur: DOM text redacted (zero original secret in body.textContent)",
            !d.body.textContent.includes("user@example.com") &&
            /^x+$/.test(spans[0]?.textContent || "") &&
            spans[0]?.textContent.length === "user@example.com".length);
        pg.dom.window.close();
    }
    // 2. solid mode ---------------------------------------------------------
    {
        const pg = makePage(`<p>key ${FAKE_STRIPE_KEY} end</p>`, { settings: settingsOf(profile({ mode: "solid" })) });
        await sleep(80);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const spans = findMaskSpans(d);
        check("solid: solid class applied and text replaced with bullets",
            spans.length === 1 &&
            spans[0].classList.contains(cls.solid) &&
            /^•+$/.test(spans[0].textContent || "") &&
            !d.body.textContent.includes(SK_LIVE_PREFIX));
        pg.dom.window.close();
    }
    // 3. fake mode ----------------------------------------------------------
    {
        const pg = makePage(`<p>a fake@x.example b</p><p>c fake@x.example d</p>`, { settings: settingsOf(profile({ mode: "fake" })) });
        await sleep(80);
        const spans = findMaskSpans(pg.window.document);
        check("fake: both occurrences masked", spans.length === 2);
        check("fake: text replaced", spans.every((s) => !s.textContent.includes("fake@x.example")));
        check("fake: same original -> same fake", spans[0]?.textContent === spans[1]?.textContent);
        check("fake: body no longer contains original", !pg.window.document.body.textContent.includes("fake@x.example"));
        pg.dom.window.close();
    }
    // 3b. fake mode is idempotent under rescan (no re-mask loop) --------------
    {
        // Detector-shaped fakes (the phone/email/ip/card fakes all re-match
        // their own detectors) must NOT be re-masked: the masked-span guard
        // is what prevents an infinite fake->fake->fake replacement loop.
        const pg = makePage(`<p>call +44 7700 900123 or mail a@b.co now</p>`, { settings: settingsOf(profile({ mode: "fake" })) });
        await sleep(80);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const countBefore = findMaskSpans(d).length;
        check("setup: two fakes placed", countBefore === 2);
        // force a full rescan by toggling enabled off and on
        await changeSettings(pg, settingsOf(profile({ enabled: false })));
        await changeSettings(pg, settingsOf(profile({ enabled: true, mode: "fake" })));
        await sleep(200);
        const countAfter = findMaskSpans(d).length;
        check("fake: rescan does not multiply masks", countAfter === 2);
        check("fake: no nested masks (no re-mask of a fake)",
            d.querySelectorAll(`span.${cls.mask} span.${cls.mask}`).length === 0);
        check("fake: no runaway fake-counter text (user1/user2 not user900)",
            !/user\d{3,}@example\.com/.test(d.body.textContent));
        pg.dom.window.close();
    }
    // 4. pixelate without canvas must fail CLOSED (solid), not show cleartext
    {
        const pg = makePage(`<p>secret user@example.com tail</p>`, { settings: settingsOf(profile({ mode: "pixelate" })) });
        await sleep(80);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const span = findMaskSpans(d)[0];
        const hasCanvas = !!span?.querySelector("canvas");
        check(
            "pixelate: without canvas 2d support, falls back to solid (no cleartext, no unmasked pixelate span)",
            (hasCanvas || !!span?.classList.contains(cls.solid)) && !d.body.textContent.includes("user@example.com"),
        );
        pg.dom.window.close();
    }
    // 5. SKIP_TAGS respected; CODE stays scannable --------------------------
    {
        const pg = makePage(`
          <script>var k = "${FAKE_STRIPE_KEY}";</script>
          <textarea>${FAKE_STRIPE_KEY}</textarea>
          <input value="${FAKE_STRIPE_KEY}">
          <code>${FAKE_STRIPE_KEY}</code>`);
        await sleep(80);
        const d = pg.window.document;
        check("skip: script untouched", d.querySelector("script")?.textContent.includes(SK_LIVE_PREFIX));
        check("skip: textarea untouched", d.querySelector("textarea")?.textContent.includes(SK_LIVE_PREFIX));
        check("skip: input untouched", d.querySelector("input")?.value.includes(SK_LIVE_PREFIX));
        check("code IS masked (devs record editors)",
            findMaskSpans(d.querySelector("code"), d).length === 1 &&
            !d.querySelector("code")?.textContent.includes(SK_LIVE_PREFIX));
        pg.dom.window.close();
    }
    // 6. mutation pickup -----------------------------------------------------
    {
        const pg = makePage(`<div id="host">clean</div>`);
        await sleep(80);
        const p = pg.window.document.createElement("p");
        p.textContent = `leaked ${FAKE_STRIPE_KEY} now`;
        pg.window.document.getElementById("host").appendChild(p);
        await sleep(250);
        check("mutation: dynamically added secret masked",
            findMaskSpans(pg.window.document.getElementById("host"), pg.window.document).length === 1 &&
            !pg.window.document.getElementById("host").textContent.includes(FAKE_STRIPE_KEY));
        pg.dom.window.close();
    }
    // 7. panic toggle ---------------------------------------------------------
    {
        const pg = makePage(`<p>hi</p>`);
        await sleep(80);
        const d = pg.window.document;
        const r1 = send(pg, { type: "leakveil:panic" });
        check("panic: overlay added", !!findPanicOverlay(d));
        check("panic: reports on", r1?.panicOn === true);
        // page tries to remove it -> a mutation should recreate it
        findPanicOverlay(d).remove();
        d.body.appendChild(d.createElement("b"));
        await sleep(120);
        check("panic: page-removed overlay recreated", !!findPanicOverlay(d));
        const r2 = send(pg, { type: "leakveil:panic" });
        check("panic: toggled off", r2?.panicOn === false && !findPanicOverlay(d));
        pg.dom.window.close();
    }
    // 8. settings change: disable -> exact restore ---------------------------
    {
        const pg = makePage(`<p>Mail user@example.com or admin@test.org now</p>`);
        await sleep(80);
        const d = pg.window.document;
        check("setup: two masks", findMaskSpans(d).length === 2);
        await changeSettings(pg, settingsOf(profile({ enabled: false })));
        check("disable: no masks remain", findMaskSpans(d).length === 0);
        check("disable: original text restored exactly",
            d.body.textContent.trim() === "Mail user@example.com or admin@test.org now");
        await changeSettings(pg, settingsOf(profile({ enabled: true, mode: "solid" })));
        const cls = getSessionClasses(d);
        check("re-enable solid: re-masked",
            findMaskSpans(d).filter((s) => s.classList.contains(cls.solid)).length === 2);
        pg.dom.window.close();
    }
    // 8b. rapid settings changes coalesce to the LAST state -------------------
    {
        const pg = makePage(`<p>Mail user@example.com today</p>`, { settings: settingsOf(profile({ mode: "blur" })) });
        await sleep(80);
        const d = pg.window.document;
        check("setup: masked", findMaskSpans(d).length === 1);
        // Three rapid-fire changes with no settle time between them; the
        // debounce must coalesce and the final visible state must reflect
        // ONLY the last settings, never a stale intermediate one.
        for (const fn of pg.listeners.changed) fn({ [SETTINGS_KEY]: { newValue: settingsOf(profile({ enabled: false })) } }, "local");
        for (const fn of pg.listeners.changed) fn({ [SETTINGS_KEY]: { newValue: settingsOf(profile({ enabled: true, mode: "blur" })) } }, "local");
        pg.store[SETTINGS_KEY] = settingsOf(profile({ enabled: true, mode: "solid" }));
        for (const fn of pg.listeners.changed) fn({ [SETTINGS_KEY]: { newValue: pg.store[SETTINGS_KEY] } }, "local");
        await sleep(500);
        const cls = getSessionClasses(d);
        const spans = findMaskSpans(d);
        check("rapid changes: final state is last settings (solid, 1 mask)",
            spans.length === 1 && spans[0].classList.contains(cls.solid));
        await sleep(300);
        check("rapid changes: state stays settled (no late rescan flips it)",
            findMaskSpans(d).filter((s) => s.classList.contains(cls.solid)).length === 1);
        pg.dom.window.close();
    }
    // 9. multiple secrets in one text node -----------------------------------
    {
        const pg = makePage(`<p>ips 10.0.0.1 and 192.168.0.1 differ</p>`);
        await sleep(80);
        const d = pg.window.document;
        check("multi-hit node: both masked",
            findMaskSpans(d).length === 2 &&
            !d.body.textContent.includes("10.0.0.1") &&
            !d.body.textContent.includes("192.168.0.1"));
        pg.dom.window.close();
    }
    // 10. card validator gate end-to-end --------------------------------------
    {
        const pg = makePage(`<p>good 4111 1111 1111 1111 bad 4111 1111 1111 1112</p>`);
        await sleep(80);
        const d = pg.window.document;
        const cards = findMaskSpans(d);
        check("card: only luhn-valid masked",
            cards.length === 1 && !d.body.textContent.includes("4111 1111 1111 1111"));
        check("card: bad-luhn text left in page", d.body.textContent.includes("1112"));
        pg.dom.window.close();
    }
    // 11. remembered click-blur applied on load --------------------------------
    {
        const pg = makePage(`<div id="secretPanel">panel</div>`, {
            storage: { [CLICKBLUR_KEY]: { "https://example.test": ["#secretPanel"] } },
        });
        await sleep(120);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        check("clickblur: remembered selector blurred on load",
            d.getElementById("secretPanel")?.classList.contains(cls.clickblur));
        pg.dom.window.close();
    }
    // 12. pick mode click blurs and remembers ----------------------------------
    {
        const pg = makePage(`<div><span id="target">pick me</span></div>`);
        await sleep(80);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        send(pg, { type: "leakveil:pickStart" });
        const t = d.getElementById("target");
        const ev = trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true }));
        t.dispatchEvent(ev);
        await sleep(60);
        check("pick: clicked element blurred", t.classList.contains(cls.clickblur));
        const remembered = pg.store[CLICKBLUR_KEY]?.["https://example.test"] || [];
        check("pick: selector remembered", remembered.some((s) => s.includes("#target")));
        pg.dom.window.close();
    }
    // 13. open shadow root scanned ---------------------------------------------
    {
        const pg = makePage(`<div id="shadowHost"></div>`);
        const d = pg.window.document;
        const sr = d.getElementById("shadowHost").attachShadow({ mode: "open" });
        sr.innerHTML = `<p>shadow user@example.com</p>`;
        await sleep(150);
        check("shadow dom: masked inside open shadow root",
            findMaskSpans(sr, d).length === 1 && !sr.textContent.includes("user@example.com"));
        check("shadow dom: randomized style injected into open shadow root", !!getInjectedStyle(sr));
        pg.dom.window.close();
    }
    // 14. getState reports --------------------------------------------------------
    {
        const pg = makePage(`<p>user@example.com</p>`);
        await sleep(80);
        const st = send(pg, { type: "leakveil:getState" });
        check("getState: masked count, enabled, and panicOn reported", st?.ok === true && st.masked === 1 && st.enabled === true && st.panicOn === false);
        pg.dom.window.close();
    }
    // 15. panic explicit state + click-dismiss relay -----------------------------
    {
        const pg = makePage(`<p>hi</p>`);
        await sleep(80);
        const d = pg.window.document;
        const r1 = send(pg, { type: "leakveil:panic", state: true });
        const r2 = send(pg, { type: "leakveil:panic", state: true });
        const st = send(pg, { type: "leakveil:getState" });
        check("panic explicit state=true is idempotent", r1?.panicOn === true && r2?.panicOn === true && st?.panicOn === true);
        // Untrusted synthetic click() must NOT dismiss panic overlay
        findPanicOverlay(d).click();
        await sleep(20);
        check("panic untrusted click() does NOT dismiss overlay or notify runtime",
            !!findPanicOverlay(d) &&
            !pg.sentMessages.some((m) => m?.type === "leakveil:panic-dismiss"));
        // Trusted user click DOES dismiss panic overlay
        findPanicOverlay(d).dispatchEvent(
            trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true })),
        );
        await sleep(20);
        check("panic trusted click-dismiss removes overlay and notifies runtime",
            !findPanicOverlay(d) &&
            pg.sentMessages.some((m) => m?.type === "leakveil:panic-dismiss"));
        const r3 = send(pg, { type: "leakveil:panic", state: false });
        check("panic explicit state=false stays cleanly off", r3?.panicOn === false);
        pg.dom.window.close();
    }
    // 16. dynamically inserted shadow host masked + styled -----------------------
    {
        const pg = makePage(`<div id="box"></div>`);
        await sleep(80);
        const d = pg.window.document;
        const host = d.createElement("div");
        const sr = host.attachShadow({ mode: "open" });
        sr.innerHTML = `<p>dynamic dyn@example.com</p>`;
        d.getElementById("box").appendChild(host);
        await sleep(160);
        check("dynamic shadow host: secret masked",
            findMaskSpans(sr, d).length === 1 && !sr.textContent.includes("dyn@example.com"));
        check("dynamic shadow host: randomized style injected", !!getInjectedStyle(sr));
        pg.dom.window.close();
    }
    // 17. dialog opened while panic active promotes overlay into modal -----------
    {
        const pg = makePage(`<dialog id="dlg"><p>modal</p></dialog>`);
        await sleep(80);
        const doc = pg.window.document;
        const dlg = doc.getElementById("dlg");
        let isModal = false;
        let showCalls = 0;
        let hideCalls = 0;
        let popoverOpen = false;
        const origQSA = doc.querySelectorAll.bind(doc);
        doc.querySelectorAll = (sel) => (sel === "dialog:modal" ? (isModal ? [dlg] : []) : origQSA(sel));
        pg.window.HTMLElement.prototype.showPopover = function () { showCalls++; popoverOpen = true; };
        pg.window.HTMLElement.prototype.hidePopover = function () { hideCalls++; popoverOpen = false; };
        const origMatches = pg.window.HTMLElement.prototype.matches;
        pg.window.HTMLElement.prototype.matches = function (sel) {
            if (sel === ":popover-open") return popoverOpen && this.getAttribute("role") === "dialog";
            return origMatches.call(this, sel);
        };

        send(pg, { type: "leakveil:panic", state: true });
        const ov = findPanicOverlay(doc);
        check("panic-then-modal setup: initially mounted on html", ov?.parentNode === doc.documentElement && showCalls === 1);

        isModal = true;
        dlg.setAttribute("open", "");
        await sleep(50);
        check("panic-then-modal: overlay re-mounted inside dialog and re-promoted",
            dlg.contains(ov) && hideCalls >= 1 && showCalls >= 2);

        isModal = false;
        dlg.removeAttribute("open");
        await sleep(50);
        check("panic-then-modal close: overlay moves back to html", ov.parentNode === doc.documentElement && showCalls >= 3);
        pg.dom.window.close();
    }
    // 18. IPv6 + ZIP+4 rejection in DOM -----------------------------------------
    {
        const pg = makePage(`<p>v6 2001:db8:400f:80d::200e time 12:34:56 mac 00:1A:2B:3C:4D:5E zip 92998-3874</p>`);
        await sleep(80);
        const d = pg.window.document;
        const spans = findMaskSpans(d);
        check("ipv6: masked in DOM, timestamp/MAC rejected",
            spans.length === 1 && !d.body.textContent.includes("2001:db8:400f:80d::200e"));
        check("zip+4: 92998-3874 not masked as phone",
            spans.length === 1 && d.body.textContent.includes("92998-3874"));
        pg.dom.window.close();
    }
    // 19. split-span masking inside <td>/<button> + non-merge across <td> + <svg> skipped + exact restore
    {
        const html = `
          <table><tr>
            <td id="cell1"><span>4111</span> <span>1111</span> <span>1111</span> <span>1111</span></td>
            <td id="cell2">4111 1111</td>
            <td id="cell3">1111 1111</td>
          </tr></table>
          <button id="btn-card"><b>4111</b> <i>1111 1111 1111</i></button>
          <svg id="svg-card"><text><tspan>4111 1111</tspan><tspan> 1111 1111</tspan></text></svg>
        `;
        const pg = makePage(html);
        await sleep(80);
        const d = pg.window.document;
        const c1Before = d.getElementById("cell1").innerHTML;
        check("split card in <td> masked", findMaskSpans(d.getElementById("cell1"), d).length >= 2);
        check("split card in <button> masked", findMaskSpans(d.getElementById("btn-card"), d).length >= 2);
        check("adjacent <td> cells NOT merged",
            findMaskSpans(d.getElementById("cell2"), d).length === 0 &&
            findMaskSpans(d.getElementById("cell3"), d).length === 0);
        check("<svg> skipped in split-span pass", findMaskSpans(d.getElementById("svg-card"), d).length === 0);
        // switch to fake mode and then disable -> exact restore
        await changeSettings(pg, settingsOf(profile({ mode: "fake" })));
        check("split card fake mode replaces text without leaking card", !d.getElementById("cell1").textContent.includes("4111"));
        await changeSettings(pg, settingsOf(profile({ enabled: false })));
        check("split card disabled: 0 masks remain", findMaskSpans(d).length === 0);
        check("split card disabled: exact text restored", d.getElementById("cell1").textContent === "4111 1111 1111 1111");
        check("split card disabled: span structure intact", d.getElementById("cell1").querySelectorAll("span").length === 4 && c1Before.length > 0);
        pg.dom.window.close();
    }
    // 20. readonly inputs masked visually without mutating .value -------------
    {
        const pg = makePage(`
          <input id="ro" readonly value="${FAKE_STRIPE_KEY}" />
          <textarea id="ta-ro" readonly>user@example.com</textarea>
          <input id="ed" value="${FAKE_STRIPE_KEY}" />
          <input id="dis" disabled value="${FAKE_STRIPE_KEY}" />
        `);
        await sleep(80);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const ro = d.getElementById("ro");
        const taRo = d.getElementById("ta-ro");
        check("readonly input masked visually, .value untouched",
            ro.classList.contains(cls.mask) && ro.classList.contains(cls.solid) &&
            ro.value === FAKE_STRIPE_KEY);
        check("readonly textarea masked visually, .value untouched",
            taRo.classList.contains(cls.mask) && taRo.classList.contains(cls.solid) &&
            taRo.value === "user@example.com");
        check("editable input remains untouched, disabled input masked visually (.value untouched)",
            !d.getElementById("ed").classList.contains(cls.mask) &&
            d.getElementById("dis").classList.contains(cls.mask) &&
            d.getElementById("dis").classList.contains(cls.solid) &&
            d.getElementById("dis").value === FAKE_STRIPE_KEY);
        await changeSettings(pg, settingsOf(profile({ enabled: false })));
        check("readonly inputs clean up on disable without removing element",
            !!d.getElementById("ro") && !ro.classList.contains(cls.mask) && send(pg, { type: "leakveil:getState" }).masked === 0);
        pg.dom.window.close();
    }
    // 21. Alt+Click selective reveal/re-blur + mutation stability + normal click no-op
    {
        const pg = makePage(`<p id="p">mail user@example.com</p>`, { settings: settingsOf(profile({ mode: "fake" })) });
        await sleep(80);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const span = findMaskSpans(d)[0];
        check("masked span has zero data-leakveil, data-leakveil-revealed, or Alt+Click title attrs",
            !span?.hasAttribute("data-leakveil") &&
            !span?.hasAttribute("data-leakveil-revealed") &&
            !span?.hasAttribute("title"));
        const fakeText = span.textContent;
        // Normal click and untrusted Alt+Click must do nothing
        span.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: false })));
        span.dispatchEvent(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true }));
        await sleep(20);
        check("normal click and untrusted Alt+Click do NOT reveal", span.textContent === fakeText && span.classList.contains(cls.mask));
        // Trusted Alt+Click reveals original text and skips MutationObserver re-mask
        span.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        await sleep(160);
        check("Alt+Click reveals original text in fake mode and stays revealed",
            !span.classList.contains(cls.mask) &&
            span.textContent === "user@example.com");
        // Second trusted Alt+Click swaps back to fake text
        span.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        await sleep(40);
        check("second Alt+Click re-masks back to fake text",
            span.classList.contains(cls.mask) &&
            span.textContent === fakeText);
        pg.dom.window.close();
    }
    // 22. right-click context blur/unblur & resetOverrides ---------------------
    {
        const pg = makePage(`<img id="cardImg" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" /><p id="p2">user@example.com</p>`);
        await sleep(80);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const img = d.getElementById("cardImg");
        img.dispatchEvent(trusted(new pg.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
        send(pg, { type: "leakveil:contextBlur" });
        check("contextBlur blurs target <img>", img.classList.contains(cls.manualblur));
        img.dispatchEvent(trusted(new pg.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
        send(pg, { type: "leakveil:contextUnblur" });
        check("contextUnblur unblurs target <img>", !img.classList.contains(cls.manualblur));
        img.dispatchEvent(trusted(new pg.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
        send(pg, { type: "leakveil:contextBlur" });
        const span = findMaskSpans(d.getElementById("p2"), d)[0];
        span.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        send(pg, { type: "leakveil:resetOverrides" });
        await sleep(100);
        check("resetOverrides clears manual blurs and Alt+Click reveals",
            !img.classList.contains(cls.manualblur) &&
            findMaskSpans(d.getElementById("p2"), d).length === 1 &&
            !d.getElementById("p2").textContent.includes("user@example.com") &&
            send(pg, { type: "leakveil:getState" }).masked === 1);
        pg.dom.window.close();
    }
    // 23. per-site pause via pausedHosts + hostname in getState ----------------
    {
        const s = settingsOf(profile());
        s.pausedHosts = ["example.test"];
        const pg = makePage(`<p>user@example.com</p>`, { settings: s });
        await sleep(80);
        const st = send(pg, { type: "leakveil:getState" });
        check("pausedHosts disables masking on matching hostname and getState reports hostname/sitePaused",
            st?.hostname === "example.test" && st?.sitePaused === true && st?.enabled === false &&
            findMaskSpans(pg.window.document).length === 0);
        pg.dom.window.close();
    }
    // 24. pixelate mode renders canvases with shared offscreen reuse & restores -
    {
        let canvasesCreated = 0;
        const pg = makePage(
            `<p>a@x.org b@x.org c@x.org</p><p id="c"><span>4111</span> <span>1111</span> <span>1111</span> <span>1111</span></p>`,
            {
                settings: settingsOf(profile({ mode: "pixelate" })),
                setupWindow: (win) => {
                    const origCreate = win.document.createElement.bind(win.document);
                    win.document.createElement = (tag, ...rest) => {
                        if (String(tag).toLowerCase() === "canvas") canvasesCreated++;
                        return origCreate(tag, ...rest);
                    };
                    win.HTMLCanvasElement.prototype.getContext = function (type) {
                        if (type !== "2d") return null;
                        return {
                            font: "",
                            fillStyle: "#000",
                            textBaseline: "alphabetic",
                            imageSmoothingEnabled: true,
                            measureText: (t) => ({ width: (t || "").length * 8 }),
                            fillRect: () => {},
                            fillText: () => {},
                            clearRect: () => {},
                            drawImage: () => {},
                        };
                    };
                },
            },
        );
        await sleep(100);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const spans = findMaskSpans(d);
        check("pixelate: all 10 spans (3 emails + 4 card segments + 3 spaces) masked with randomized pixelate class and child <canvas>",
            spans.length === 10 &&
            spans.every((s) => s.classList.contains(cls.pixelate) && !!s.querySelector("canvas") && s.textContent === ""));
        check("pixelate: shared measure/crush canvases reused (<= 12 created for 10 spans)",
            canvasesCreated <= 12);
        const firstSpan = spans[0];
        firstSpan.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        await sleep(40);
        check("pixelate: Alt+Click reveals original text",
            !firstSpan.classList.contains(cls.mask) && firstSpan.textContent === "a@x.org");
        firstSpan.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        await sleep(40);
        check("pixelate: second Alt+Click re-pixelates with canvas",
            firstSpan.classList.contains(cls.pixelate) && !!firstSpan.querySelector("canvas") && firstSpan.textContent === "");
        await changeSettings(pg, settingsOf(profile({ enabled: false })));
        check("pixelate: disable restores exact original text",
            d.body.textContent.trim() === "a@x.org b@x.org c@x.org4111 1111 1111 1111" &&
            findMaskSpans(d).length === 0);
        pg.dom.window.close();
    }
    // 25. multi-frame pick sync, Escape cancel, idempotent enable, html/body guard
    {
        const pg = makePage(`<div id="t">pick</div>`);
        await sleep(80);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        send(pg, { type: "leakveil:pickStart" });
        send(pg, { type: "leakveil:pickStart" }); // idempotent second start
        const t = d.getElementById("t");
        // Untrusted click/Escape during pickMode must be ignored
        t.dispatchEvent(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true }));
        d.dispatchEvent(new pg.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        await sleep(20);
        check("pick: untrusted click and Escape are ignored",
            !t.classList.contains(cls.clickblur) &&
            !pg.sentMessages.some((m) => m?.type === "leakveil:pickDone" || m?.type === "leakveil:pickCancel"));
        // Trusted clicking <body> must NOT blur body; cancels pick cleanly
        d.body.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true })));
        await sleep(20);
        check("pick: clicking body does not blur body and sends pickCancel",
            !d.body.classList.contains(cls.clickblur) &&
            pg.sentMessages.some((m) => m?.type === "leakveil:pickCancel"));
        // Trusted Escape cancels pick mode and notifies background
        send(pg, { type: "leakveil:pickStart" });
        d.dispatchEvent(trusted(new pg.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
        await sleep(20);
        t.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true })));
        check("pick: Escape disables pickMode and sends pickCancel",
            !t.classList.contains(cls.clickblur) &&
            pg.sentMessages.filter((m) => m?.type === "leakveil:pickCancel").length >= 2);
        // leakveil:pickStop disables active pickMode (from another frame)
        send(pg, { type: "leakveil:pickStart" });
        send(pg, { type: "leakveil:pickStop" });
        t.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true })));
        check("pick: leakveil:pickStop disables pickMode across frames",
            !t.classList.contains(cls.clickblur));
        pg.dom.window.close();
    }
    // 26. clickblur storage cache, sitePaused strip/restore, resetOverrides clears clickblur
    {
        let clickblurGets = 0;
        const pg = makePage(`<div id="cbTarget">secret panel</div><p id="autoP">user@example.com</p>`, {
            storage: { [CLICKBLUR_KEY]: { "https://example.test": ["#cbTarget"] } },
            setupWindow: (win) => {
                const origGet = win.chrome.storage.local.get;
                win.chrome.storage.local.get = async (k) => {
                    if (k === CLICKBLUR_KEY || (Array.isArray(k) && k.includes(CLICKBLUR_KEY))) clickblurGets++;
                    return origGet(k);
                };
            },
        });
        await sleep(100);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const cb = d.getElementById("cbTarget");
        check("clickblur: applied on load with single storage read",
            cb.classList.contains(cls.clickblur) && clickblurGets === 1);
        // Trigger several DOM mutations; cached selectors must not re-read storage
        for (let i = 0; i < 3; i++) {
            const p = d.createElement("p");
            p.textContent = `note ${i}`;
            d.body.appendChild(p);
            await sleep(80);
        }
        check("clickblur: DOM mutations use in-memory cache (no repeated storage.get)",
            clickblurGets === 1);
        // Pause site -> clickblur class stripped visually, storage kept
        await changeSettings(pg, { ...settingsOf(profile()), pausedHosts: ["example.test"] });
        check("clickblur: sitePaused strips clickblur class visually while keeping storage",
            !cb.classList.contains(cls.clickblur) &&
            pg.store[CLICKBLUR_KEY]["https://example.test"].includes("#cbTarget"));
        // Unpause -> restored automatically from cache
        await changeSettings(pg, { ...settingsOf(profile()), pausedHosts: [] });
        check("clickblur: unpausing restores clickblur class",
            cb.classList.contains(cls.clickblur));
        // resetOverrides clears clickblur AND removes origin from CLICKBLUR_KEY
        send(pg, { type: "leakveil:resetOverrides" });
        await sleep(120);
        check("resetOverrides: clears clickblur and deletes origin from storage",
            !cb.classList.contains(cls.clickblur) &&
            !pg.store[CLICKBLUR_KEY]?.["https://example.test"]);
        pg.dom.window.close();
    }
    // 27. stacked manual blur + auto mask unblurs in one action & mode-aware re-hide
    {
        const pg = makePage(`<div id="wrap"><span id="inner">user@example.com</span></div>`, {
            settings: settingsOf(profile({ mode: "blur" })),
        });
        await sleep(80);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const wrap = d.getElementById("wrap");
        wrap.dispatchEvent(trusted(new pg.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
        send(pg, { type: "leakveil:contextBlur" });
        const masked = findMaskSpans(d.getElementById("inner"), d)[0];
        check("stacked setup: wrapper manual-blurred and inner auto-masked",
            wrap.classList.contains(cls.manualblur) && !!masked);
        // Right-clicking inside inner masked span and invoking contextUnblur clears BOTH
        masked.dispatchEvent(trusted(new pg.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
        send(pg, { type: "leakveil:contextUnblur" });
        check("stacked contextUnblur: clears manual blur AND reveals underlying auto mask",
            !wrap.classList.contains(cls.manualblur) &&
            !masked.classList.contains(cls.mask) &&
            masked.textContent === "user@example.com");
        // Switch mode to solid while revealed, then re-hide via Alt+Click -> uses solid!
        await changeSettings(pg, settingsOf(profile({ mode: "solid" })));
        const maskedAfterSwitch = d.querySelector("#inner span");
        check("mode switch preserves revealed state",
            !!maskedAfterSwitch && !maskedAfterSwitch.classList.contains(cls.mask) &&
            maskedAfterSwitch.textContent === "user@example.com");
        maskedAfterSwitch.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        await sleep(40);
        check("mode-aware re-hide: Alt+Click re-masks with active solid mode instead of stale blur",
            maskedAfterSwitch.classList.contains(cls.solid) &&
            !maskedAfterSwitch.classList.contains(cls.blur) &&
            /^•+$/.test(maskedAfterSwitch.textContent || ""));
        pg.dom.window.close();
    }
    // 28. corrupt profile.mode fails safe, onMessage returns false, live masked count & shadow prune, multi-line pixelate fail-closed
    {
        const pg = makePage(`<div id="row"><p id="p1">user@example.com</p><div id="shHost"></div></div>`, {
            settings: settingsOf(profile({ mode: "bogus-mode" })),
        });
        const sh = pg.window.document.getElementById("shHost").attachShadow({ mode: "open" });
        sh.innerHTML = `<p>shadow@example.com</p>`;
        await sleep(140);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const firstSpan = findMaskSpans(d.getElementById("p1"), d)[0];
        check("corrupt profile.mode fails safe to solid (never undefined)",
            !!firstSpan && firstSpan.classList.contains(cls.solid) && !firstSpan.className.includes("undefined"));
        // Verify onMessage returns false (no dangling async channel)
        let msgRet;
        msgRet = pg.listeners.message[0]({ type: "leakveil:getState" }, {}, () => {});
        check("onMessage returns false for sync messages", msgRet === false);
        msgRet = pg.listeners.message[0]({ type: "leakveil:unknown" }, {}, () => {});
        check("onMessage returns false for unknown messages", msgRet === false);
        // Live masked count drops when nodes/shadow host are removed
        const st1 = send(pg, { type: "leakveil:getState" });
        d.getElementById("shHost").remove();
        d.getElementById("p1").remove();
        const st2 = send(pg, { type: "leakveil:getState" });
        check("live masked count reflects removed nodes and detached shadow hosts",
            st1.masked === 2 && st2.masked === 0);
        pg.dom.window.close();
    }
    {
        const pg = makePage(
            `<pre>${FAKE_RSA_PEM}</pre>`,
            {
                settings: settingsOf(profile({ mode: "pixelate" })),
                setupWindow: (win) => {
                    win.HTMLCanvasElement.prototype.getContext = function (type) {
                        if (type !== "2d") return null;
                        return {
                            font: "", fillStyle: "#000", textBaseline: "alphabetic", imageSmoothingEnabled: true,
                            measureText: (t) => ({ width: (t || "").length * 8 }),
                            fillRect: () => {}, fillText: () => {}, clearRect: () => {}, drawImage: () => {},
                        };
                    };
                },
            },
        );
        await sleep(100);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const pemSpan = findMaskSpans(d)[0];
        check("pixelate: multi-line PEM block fails closed cleanly to solid (redacted, no pixelate class)",
            !!pemSpan && pemSpan.classList.contains(cls.solid) && !pemSpan.classList.contains(cls.pixelate) &&
            !pemSpan.textContent.includes("BEGIN RSA") && pemSpan.textContent.split("\n").length === 3);
        pg.dom.window.close();
    }
    // 29. Arabic-Indic / Persian digits mask & restore verbatim ----------------
    {
        const pg = makePage(`<p id="ar">card ٤١١١ ١١١١ ١١١١ ١١١١ ip ١٩٢.١٦٨.١.٢٠ phone ۰۹۱۲-۳۴۵-۶۷۸۹</p>`, {
            settings: settingsOf(profile({ mode: "fake" })),
        });
        await sleep(80);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const spans = findMaskSpans(d);
        check("arabic/persian: card, ip, and phone all masked", spans.length === 3);
        check("arabic/persian: fake mode hides original Unicode digits",
            !d.getElementById("ar").textContent.includes("٤١١١") &&
            !d.getElementById("ar").textContent.includes("۰۹۱۲"));
        const cardSpan = spans[0];
        cardSpan.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        await sleep(40);
        check("arabic/persian: Alt+Click reveals exact original Arabic-Indic card digits",
            !cardSpan.classList.contains(cls.mask) &&
            cardSpan.textContent === "٤١١١ ١١١١ ١١١١ ١١١١");
        await changeSettings(pg, settingsOf(profile({ enabled: false })));
        check("arabic/persian: disabling restores exact original Unicode text",
            d.getElementById("ar").textContent === "card ٤١١١ ١١١١ ١١١١ ١١١١ ip ١٩٢.١٦٨.١.٢٠ phone ۰۹۱۲-۳۴۵-۶۷۸۹");
        pg.dom.window.close();
    }
    // 30. secret_assignment value-only masking & repeated-digit card rejection
    {
        const pg = makePage(`<pre id="env">API_KEY=super_secret_987654\nCARD=8888 8888 8888 8888\nPASSWORD=changeme</pre>`);
        await sleep(80);
        const d = pg.window.document;
        const spans = findMaskSpans(d);
        check("secret_assignment: masks only secret value, leaves API_KEY= visible",
            spans.length === 1 &&
            !d.getElementById("env").textContent.includes("super_secret_987654") &&
            d.getElementById("env").textContent.includes("API_KEY="));
        check("repeated-digit card 8888 and placeholder changeme are not masked",
            d.getElementById("env").textContent.includes("8888 8888 8888 8888") &&
            d.getElementById("env").textContent.includes("changeme"));
        pg.dom.window.close();
    }
    // 31. badgeUpdate emission on init, reveal/re-hide, pause, and resetOverrides
    {
        const pg = makePage(`<p>a@b.co and c@d.co</p>`);
        await sleep(80);
        const d = pg.window.document;
        const initBadges = pg.sentMessages.filter((m) => m?.type === "leakveil:badgeUpdate");
        check("badgeUpdate: emitted on init with count=2 and initial=true",
            initBadges.length >= 1 &&
            initBadges[0].count === 2 &&
            initBadges[0].sitePaused === false &&
            initBadges[0].enabled === true &&
            initBadges[0].initial === true);
        const firstMask = findMaskSpans(d)[0];
        firstMask.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        await sleep(40);
        const afterReveal = pg.sentMessages.filter((m) => m?.type === "leakveil:badgeUpdate").pop();
        check("badgeUpdate: Alt+Click reveal emits updated count=1",
            afterReveal?.count === 1 && afterReveal?.initial === false);
        firstMask.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        await sleep(40);
        const afterRehide = pg.sentMessages.filter((m) => m?.type === "leakveil:badgeUpdate").pop();
        check("badgeUpdate: Alt+Click re-hide emits count=2", afterRehide?.count === 2);
        await changeSettings(pg, { ...settingsOf(profile()), pausedHosts: ["example.test"] });
        const afterPause = pg.sentMessages.filter((m) => m?.type === "leakveil:badgeUpdate").pop();
        check("badgeUpdate: pausing emits sitePaused=true and count=0",
            afterPause?.sitePaused === true && afterPause?.count === 0);
        await changeSettings(pg, { ...settingsOf(profile()), pausedHosts: [] });
        send(pg, { type: "leakveil:resetOverrides" });
        await sleep(80);
        const afterReset = pg.sentMessages.filter((m) => m?.type === "leakveil:badgeUpdate").pop();
        check("badgeUpdate: after unpause + resetOverrides reports count=2",
            afterReset?.sitePaused === false && afterReset?.count === 2);
        pg.dom.window.close();
    }
    // 32. F-03/F-04/F-05/F-08/F-09 DOM regressions ---------------------------
    {
        const logLines = Array.from({ length: 250 }, (_, i) => `12:34:${String(i % 60).padStart(2, "0")} user${i}@example.com`).join("\n")
            + "\n2001:0db8:85a3:0000:0000:8a2e:0370:7334";
        const pg = makePage(
            `<pre id="pw">PASSWORD="Pass!@#$"\nSECRET_KEY="!@#$%^&*()"</pre>` +
            `<pre id="bulk">${logLines}</pre>` +
            `<p id="benign">icon@2x.png {"password": "Enter your password"}</p>` +
            `<div id="imgWrap"><img id="mImg" alt="x" /></div>` +
            `<input id="dynRo" value="${FAKE_STRIPE_KEY}" />`,
            { settings: settingsOf(profile({ mode: "fake" })) },
        );
        await sleep(120);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        check("fake mode redacts symbol/short passwords completely (no Pass!@#$ leak)",
            !d.getElementById("pw").textContent.includes("Pass") &&
            !d.getElementById("pw").textContent.includes("!@#$") &&
            findMaskSpans(d.getElementById("pw"), d).length === 2);
        check("bulk <pre> with 250 timestamps masks all 250 emails + trailing IPv6 via collapsed span",
            findMaskSpans(d.getElementById("bulk"), d).length === 1 &&
            findMaskSpans(d.getElementById("bulk"), d)[0].textContent.split("\n").length === 251 &&
            !d.getElementById("bulk").textContent.includes("user0@example.com") &&
            !d.getElementById("bulk").textContent.includes("2001:0db8:85a3:0000:0000:8a2e:0370:7334"));
        check("Retina asset icon@2x.png and UI JSON prose stay unmasked",
            findMaskSpans(d.getElementById("benign"), d).length === 0);
        const stBefore = send(pg, { type: "leakveil:getState" });
        const img = d.getElementById("mImg");
        img.dispatchEvent(trusted(new pg.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
        send(pg, { type: "leakveil:contextBlur" });
        const stAfter = send(pg, { type: "leakveil:getState" });
        check("manual contextBlur increments countLiveMasks() / getState().masked (including 251 collapsed hits)",
            stBefore.masked === 253 && stAfter.masked === stBefore.masked + 1);
        const dynRo = d.getElementById("dynRo");
        dynRo.setAttribute("readonly", "");
        await sleep(140);
        check("dynamic readonly attribute mutation triggers readonly input masking",
            dynRo.classList.contains(cls.mask));
        pg.dom.window.close();
    }
    // 33. N-02, N-06, N-07, N-11, N-13 regressions ----------------------------
    {
        const pg = makePage(
            `<div id="cbLive">panel</div><div id="decoy">decoy</div>` +
            `<input id="roLife" readonly value="${FAKE_STRIPE_KEY}" />` +
            `<p id="mail">user@example.com</p>`,
            { storage: { [CLICKBLUR_KEY]: { "https://example.test": ["#cbLive"] } } },
        );
        await sleep(100);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const cbLive = d.getElementById("cbLive");
        const decoy = d.getElementById("decoy");
        const roLife = d.getElementById("roLife");

        // N-07: untrusted contextmenu cannot hijack lastContextTarget
        cbLive.dispatchEvent(trusted(new pg.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
        decoy.dispatchEvent(new pg.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        send(pg, { type: "leakveil:contextBlur" });
        check("N-07: untrusted contextmenu does NOT hijack lastContextTarget",
            cbLive.classList.contains(cls.manualblur) && !decoy.classList.contains(cls.manualblur));

        // N-06: storage.onChanged deleting selector unblurs open page immediately
        pg.store[CLICKBLUR_KEY] = {};
        for (const fn of pg.listeners.changed) fn({ [CLICKBLUR_KEY]: { newValue: {} } }, "local");
        await sleep(40);
        check("N-06: deleting clickblur selector in storage immediately unblurs open tab",
            !cbLive.classList.contains(cls.clickblur));

        // N-11: removing readonly or changing value to non-secret unmasks input
        check("N-11 setup: readonly input initially masked", roLife.classList.contains(cls.mask));
        roLife.removeAttribute("readonly");
        await sleep(140);
        check("N-11: removing readonly attribute unmasks input",
            !roLife.classList.contains(cls.mask));
        roLife.setAttribute("readonly", "");
        await sleep(140);
        check("N-11: restoring readonly re-masks secret input", roLife.classList.contains(cls.mask));
        roLife.setAttribute("value", "benign text");
        await sleep(140);
        check("N-11: changing readonly input value to non-secret unmasks it",
            !roLife.classList.contains(cls.mask));

        // N-02: BFCache pageshow (persisted: true) re-emits leakveil:badgeUpdate
        const sentBefore = pg.sentMessages.filter((m) => m?.type === "leakveil:badgeUpdate").length;
        const psEv = new pg.window.Event("pageshow");
        Object.defineProperty(psEv, "persisted", { value: true });
        pg.window.dispatchEvent(psEv);
        await sleep(20);
        const sentAfter = pg.sentMessages.filter((m) => m?.type === "leakveil:badgeUpdate");
        check("N-02: pageshow(persisted=true) re-emits live badgeUpdate",
            sentAfter.length > sentBefore && sentAfter.at(-1).count >= 1);
        pg.dom.window.close();
    }
    // N-13: getEffectiveHostname() walks window.parent for nested srcdoc
    {
        const pg = makePage(`<p id="sd">nested@example.com</p>`, {
            url: "about:srcdoc",
            settings: { ...settingsOf(profile()), pausedHosts: ["parent.example"] },
            setupWindow: (win) => {
                Object.defineProperty(win, "parent", {
                    value: { location: { hostname: "parent.example" }, parent: { location: { hostname: "top.example" } } },
                    configurable: true,
                });
            },
        });
        await sleep(100);
        const st = send(pg, { type: "leakveil:getState" });
        check("N-13: nested srcdoc walks window.parent to inherit parent hostname and pause",
            st?.hostname === "parent.example" && st?.sitePaused === true &&
            findMaskSpans(pg.window.document).length === 0);
        pg.dom.window.close();
    }
    // 34. Slice 4: SKIP_TAGS lowercase svg/script/math/title untouched --------
    {
        const pg = makePage(
            `<svg id="s1"><text>user@example.com</text><script>var k="${FAKE_STRIPE_KEY}";</script></svg>` +
            `<math id="m1"><mi>user@example.com</mi></math>` +
            `<template id="t1"><p>user@example.com</p></template>`,
            {
                setupWindow: (win) => {
                    const titleEl = win.document.createElement("title");
                    titleEl.textContent = "user@example.com";
                    win.document.head.appendChild(titleEl);
                },
            },
        );
        await sleep(100);
        const d = pg.window.document;
        check("SKIP_TAGS: lowercase svg/script/math/title/template untouched",
            findMaskSpans(d.getElementById("s1"), d).length === 0 &&
            findMaskSpans(d.getElementById("m1"), d).length === 0 &&
            findMaskSpans(d.getElementById("t1"), d).length === 0 &&
            findMaskSpans(d.head, d).length === 0 &&
            d.querySelector("#s1 text")?.textContent === "user@example.com" &&
            d.querySelector("head title")?.textContent === "user@example.com");
        pg.dom.window.close();
    }
    // 35. Slice 4: syntax-highlighted valueGroup split masking & multi-line <pre><code>
    {
        const lines = Array.from({ length: 60 }, (_, i) =>
            `<span>API_KEY</span><span>=</span><span>secret_line_${i}_token_987654</span>`).join("\n");
        const pg = makePage(
            `<code id="sh1"><span>API_KEY</span><span>=</span><span>super_secret_987654</span></code>` +
            `<pre id="sh2"><code><span>"password"</span>: <span>"hunter2_real_pw"</span></code></pre>` +
            `<pre id="shBulk"><code>${lines}</code></pre>` +
            `<h2 id="h2Split"><span>4111</span> <span>1111</span> <span>1111</span> <span id="last4">1111</span></h2>`,
        );
        await sleep(220);
        const d = pg.window.document;
        const sh1Masks = findMaskSpans(d.getElementById("sh1"), d);
        const sh2Masks = findMaskSpans(d.getElementById("sh2"), d);
        check("syntax-highlighted API_KEY=secret masks ONLY value span",
            sh1Masks.length === 1 && !d.getElementById("sh1").textContent.includes("super_secret_987654") &&
            d.querySelector("#sh1 span").textContent === "API_KEY");
        check("syntax-highlighted JSON password masks ONLY value",
            sh2Masks.length === 1 && !d.getElementById("sh2").textContent.includes("hunter2_real_pw") &&
            d.querySelector("#sh2 span").textContent === "\"password\"");
        check("multi-line <pre><code> splits on newlines and masks all 60 lines",
            findMaskSpans(d.getElementById("shBulk"), d).length === 60);
        check("<h2> inline container masks split card",
            findMaskSpans(d.getElementById("h2Split"), d).length >= 4);
        d.getElementById("last4").textContent = "2222";
        await sleep(140);
        check("partial split-group update unwraps remaining connected spans when card becomes invalid",
            findMaskSpans(d.getElementById("h2Split"), d).length === 0 &&
            d.getElementById("h2Split").textContent === "4111 1111 1111 2222");
        pg.dom.window.close();
    }
    // 36. Slice 4: Shadow DOM direct text/inline children & late attachShadow sweep
    {
        let sweepFn = null;
        const pg = makePage(`<div id="shDirect"></div><div id="shLate"></div>`, {
            setupWindow: (win) => {
                const origSI = win.setInterval;
                win.setInterval = (fn, ms) => {
                    if (ms === 30000) sweepFn = fn;
                    return origSI(fn, ms);
                };
                Object.defineProperty(win.document, "visibilityState", { value: "visible", configurable: true });
            },
        });
        const d = pg.window.document;
        const sr = d.getElementById("shDirect").attachShadow({ mode: "open" });
        sr.appendChild(d.createTextNode("direct@example.com "));
        for (const grp of ["4111", " 1111", " 1111", " 1111"]) {
            const sp = d.createElement("span");
            sp.textContent = grp;
            sr.appendChild(sp);
        }
        await sleep(140);
        check("shadow dom: direct Text and direct inline <span> children under ShadowRoot masked",
            findMaskSpans(sr, d).length >= 3 && !sr.textContent.includes("direct@example.com"));

        // Late attachShadow on already-connected host discovered on 30s sweep
        const lateSr = d.getElementById("shLate").attachShadow({ mode: "open" });
        const lp = d.createElement("p");
        lp.textContent = "late@example.com";
        lateSr.appendChild(lp);
        check("late attachShadow setup: sweep callback captured", typeof sweepFn === "function");
        sweepFn?.();
        await sleep(40);
        check("late attachShadow: 30s sweep discovers, styles, observes, and masks ShadowRoot",
            !!getInjectedStyle(lateSr) &&
            findMaskSpans(lateSr, d).length === 1 &&
            !lateSr.textContent.includes("late@example.com"));
        pg.dom.window.close();
    }
    // 37. Slice 4: Readonly inputs dynamic updates, reveal invalidation & contenteditable
    {
        const pg = makePage(
            `<input id="roJs" readonly value="" />` +
            `<input id="roPw" type="password" readonly value="${FAKE_STRIPE_KEY}" />` +
            `<input id="roDis" readonly disabled value="user@example.com" />` +
            `<input id="disOnly" disabled value="user@example.com" />` +
            `<input id="roRev" readonly value="user@example.com" />` +
            `<textarea id="taClr" readonly>user@example.com</textarea>` +
            `<div id="ceBox"><p>ce@example.com</p></div>`,
        );
        await sleep(100);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const roJs = d.getElementById("roJs");
        const roPw = d.getElementById("roPw");
        const roDis = d.getElementById("roDis");
        const disOnly = d.getElementById("disOnly");
        const roRev = d.getElementById("roRev");
        const taClr = d.getElementById("taClr");
        const ceBox = d.getElementById("ceBox");

        roJs.value = FAKE_STRIPE_KEY;
        roJs.dispatchEvent(new pg.window.Event("change", { bubbles: true }));
        await sleep(120);
        check("readonly input: JS .value = ... caught via change listener",
            roJs.classList.contains(cls.mask));

        check("readonly input: type=password initially unmasked", !roPw.classList.contains(cls.mask));
        roPw.setAttribute("type", "text");
        await sleep(120);
        check("readonly input: type=password -> text masks immediately",
            roPw.classList.contains(cls.mask));

        check("readonly + disabled input is masked initially", roDis.classList.contains(cls.mask));
        check("disabled-only input is masked initially", disOnly.classList.contains(cls.mask));
        disOnly.removeAttribute("disabled");
        await sleep(120);
        const unmaskedOnEnable = !disOnly.classList.contains(cls.mask);
        disOnly.setAttribute("disabled", "");
        await sleep(120);
        check("disabled-only input: removing/adding disabled toggles masking",
            unmaskedOnEnable && disOnly.classList.contains(cls.mask));

        roRev.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        check("readonly input: Alt+Click reveals", !roRev.classList.contains(cls.mask));
        roRev.value = FAKE_STRIPE_KEY;
        roRev.dispatchEvent(new pg.window.Event("change", { bubbles: true }));
        await sleep(120);
        check("readonly input: changing .value after Alt+Click reveal clears reveal and re-masks",
            roRev.classList.contains(cls.mask));

        check("readonly textarea: initially masked", taClr.classList.contains(cls.mask));
        taClr.textContent = "clean";
        await sleep(120);
        check("readonly textarea: textContent clear unmasks it", !taClr.classList.contains(cls.mask));

        check("contenteditable: ceBox initially masked", findMaskSpans(ceBox, d).length === 1);
        Object.defineProperty(ceBox, "isContentEditable", { value: true, configurable: true });
        ceBox.setAttribute("contenteditable", "true");
        const ceNewP = d.createElement("p");
        ceNewP.textContent = "new-editable@example.com";
        ceBox.appendChild(ceNewP);
        await sleep(60);
        check("contenteditable: preserves existing mask while skipping newly editable nodes",
            findMaskSpans(ceBox, d).length === 1 &&
            !ceBox.textContent.includes("ce@example.com") &&
            ceNewP.textContent === "new-editable@example.com");
        pg.dom.window.close();
    }
    // 38. Slice 4: Panic overlay (2 out-of-order dialogs, shadow dialog, popover toggle, non-bubbling dismiss)
    {
        const pg = makePage(`<dialog id="dlgEarly"></dialog><dialog id="dlgLate"></dialog><div id="shHost"></div>`);
        await sleep(80);
        const d = pg.window.document;
        const dlgEarly = d.getElementById("dlgEarly");
        const dlgLate = d.getElementById("dlgLate");
        const shHost = d.getElementById("shHost");
        const sr = shHost.attachShadow({ mode: "open" });
        const shDlg = d.createElement("dialog");
        sr.appendChild(shDlg);

        const modals = new Set();
        let showCalls = 0;
        let hideCalls = 0;
        let popoverOpen = false;
        const origDocQSA = d.querySelectorAll.bind(d);
        d.querySelectorAll = (sel) => (sel === "dialog:modal" ? [dlgEarly, dlgLate].filter((x) => modals.has(x)) : origDocQSA(sel));
        const origSrQSA = sr.querySelectorAll.bind(sr);
        sr.querySelectorAll = (sel) => (sel === "dialog:modal" ? (modals.has(shDlg) ? [shDlg] : []) : origSrQSA(sel));
        pg.window.HTMLElement.prototype.showPopover = function () { showCalls++; popoverOpen = true; };
        pg.window.HTMLElement.prototype.hidePopover = function () { hideCalls++; popoverOpen = false; };
        const origMatches = pg.window.HTMLElement.prototype.matches;
        pg.window.HTMLElement.prototype.matches = function (sel) {
            if (sel === ":popover-open") return popoverOpen && this.getAttribute("role") === "dialog";
            return origMatches.call(this, sel);
        };

        // Open dlgLate FIRST, then dlgEarly SECOND (out of DOM order)
        modals.add(dlgLate);
        dlgLate.setAttribute("open", "");
        send(pg, { type: "leakveil:panic", state: true });
        const ov = findPanicOverlay(d);
        check("panic a11y/CSS resets: role=dialog, aria-modal=true, pointer-events: auto",
            ov?.getAttribute("role") === "dialog" &&
            ov?.getAttribute("aria-modal") === "true" &&
            ov?.style.getPropertyValue("pointer-events") === "auto" &&
            ov?.style.getPropertyValue("scale") === "none");
        check("panic dialog 1: mounted in dlgLate", dlgLate.contains(ov));

        modals.add(dlgEarly);
        dlgEarly.setAttribute("open", "");
        await sleep(40);
        check("panic out-of-order 2 dialogs: re-mounts into newly opened dlgEarly (not dlgLate)",
            dlgEarly.contains(ov) && !dlgLate.contains(ov));

        // Open dialog inside ShadowRoot
        modals.add(shDlg);
        shDlg.setAttribute("open", "");
        await sleep(40);
        check("panic shadow dialog: re-mounts into ShadowRoot dialog", shDlg.contains(ov));

        // Later page popover toggle re-promotes panicOverlayEl
        const showsBeforeToggle = showCalls;
        const pagePopover = d.createElement("div");
        pagePopover.setAttribute("popover", "auto");
        d.body.appendChild(pagePopover);
        const toggleEv = new pg.window.Event("toggle", { bubbles: false });
        Object.defineProperty(toggleEv, "newState", { value: "open" });
        pagePopover.dispatchEvent(toggleEv);
        check("panic popover toggle: re-promotes overlay when page opens a later popover",
            showCalls > showsBeforeToggle);

        // Dismiss click must not bubble to dialog
        let parentClicked = false;
        shDlg.addEventListener("click", () => { parentClicked = true; });
        ov.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true })));
        check("panic dismiss: stopPropagation prevents parent dialog click handler from running",
            !parentClicked && !findPanicOverlay(sr));
        pg.dom.window.close();
    }
    // 39. Slice 4: pixelate RTL, large-font scaling, 0px & flushDeferredPixelate fail-closed
    {
        const drawCalls = [];
        const fillCalls = [];
        let throwStyle = false;
        const pg = makePage(
            `<p id="rtlP">user@example.com</p><p id="bigP">other@example.com</p><p id="zeroP">zero@example.com</p><p id="errP">err@example.com</p>`,
            {
                settings: settingsOf(profile({ mode: "pixelate" })),
                setupWindow: (win) => {
                    const origGCS = win.getComputedStyle.bind(win);
                    win.getComputedStyle = (el) => {
                        if (throwStyle && el?.id === "errP") throw new Error("style boom");
                        const cs = origGCS(el);
                        if (el?.id === "rtlP") {
                            return new Proxy(cs, { get: (t, p) => (p === "direction" ? "rtl" : p === "fontSize" ? "16px" : Reflect.get(t, p, t)) });
                        }
                        if (el?.id === "bigP") {
                            return new Proxy(cs, { get: (t, p) => (p === "fontSize" ? "72px" : Reflect.get(t, p, t)) });
                        }
                        if (el?.id === "zeroP") {
                            return new Proxy(cs, { get: (t, p) => (p === "fontSize" ? "0px" : Reflect.get(t, p, t)) });
                        }
                        return cs;
                    };
                    win.HTMLCanvasElement.prototype.getContext = function (type) {
                        if (type !== "2d") return null;
                        const canvasRef = this;
                        return {
                            font: "", fillStyle: "#000", direction: "ltr", textAlign: "start",
                            textBaseline: "alphabetic", imageSmoothingEnabled: true,
                            measureText: (t) => ({ width: (t || "").length * 10 }),
                            fillRect: () => {},
                            fillText: function () { fillCalls.push({ direction: this.direction, textAlign: this.textAlign }); },
                            clearRect: () => {},
                            drawImage: (_src, _sx, _sy, _sw, _sh, _dx, _dy, dw, dh) => {
                                drawCalls.push({ targetW: canvasRef.width, dw, dh });
                            },
                        };
                    };
                },
            },
        );
        await sleep(100);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        check("pixelate RTL: sets ctx.direction='rtl' and ctx.textAlign='left'",
            fillCalls.some((c) => c.direction === "rtl" && c.textAlign === "left"));
        check("pixelate large font (72px): block divisor scales with fontSize (smallW <= floor(w/35))",
            drawCalls.some((c) => c.dw >= 2 && c.dw <= 5));
        check("pixelate 0px fontSize: fails closed to solid",
            findMaskSpans(d.getElementById("zeroP"), d)[0]?.classList.contains(cls.solid));
        throwStyle = true;
        await changeSettings(pg, settingsOf(profile({ mode: "pixelate", customWords: ["ErrWord"] })));
        const errSpan = findMaskSpans(d.getElementById("errP"), d)[0];
        check("pixelate flushDeferredPixelate: getComputedStyle throw fails closed to solid",
            errSpan?.classList.contains(cls.solid) && !errSpan?.classList.contains(cls.pixelate));
        pg.dom.window.close();
    }
    // 40. Slice 4: removedNodes badge update, loadRemembered async race, Pick Mode & cssPath
    {
        let resolveInitialClickblur;
        const deepHtml = `${"<div>".repeat(14)}<span id="deepTarget">deep</span>${"</div>".repeat(14)}`;
        const pg = makePage(
            `<div id="remBox"><p>bye@example.com</p></div>` +
            `<div id="cbRaceTarget">cb</div>` +
            `<p id="autoSpanWrap">user@example.com</p>` +
            deepHtml,
            {
                setupWindow: (win) => {
                    const origGet = win.chrome.storage.local.get;
                    let firstCb = true;
                    win.chrome.storage.local.get = async (k) => {
                        if ((k === CLICKBLUR_KEY || (Array.isArray(k) && k.includes(CLICKBLUR_KEY))) && firstCb) {
                            firstCb = false;
                            return new Promise((res) => { resolveInitialClickblur = res; });
                        }
                        return origGet(k);
                    };
                },
            },
        );
        await sleep(60);
        const d = pg.window.document;
        const cls = getSessionClasses(d);

        // While initial loadRememberedSelectors is in-flight, storage.onChanged delivers newer selector
        for (const fn of pg.listeners.changed) {
            fn({ [CLICKBLUR_KEY]: { newValue: { "https://example.test": ["#cbRaceTarget"] } } }, "local");
        }
        resolveInitialClickblur({
            [SETTINGS_KEY]: pg.store[SETTINGS_KEY],
            [CLICKBLUR_KEY]: { "https://example.test": ["#remBox"] },
        });
        await sleep(80);
        check("loadRememberedSelectors async race: stale get() does not overwrite newer storage.onChanged state",
            d.getElementById("cbRaceTarget").classList.contains(cls.clickblur) &&
            !d.getElementById("remBox").classList.contains(cls.clickblur));

        // Removing masked container triggers badgeUpdate with decremented count
        const badgeBeforeRem = pg.sentMessages.filter((m) => m?.type === "leakveil:badgeUpdate").at(-1)?.count;
        d.getElementById("remBox").remove();
        await sleep(80);
        const latestBadge = pg.sentMessages.filter((m) => m?.type === "leakveil:badgeUpdate").at(-1);
        check("removedNodes: removing masked container emits decremented badgeUpdate",
            badgeBeforeRem === 3 && latestBadge?.count === 2 && typeof latestBadge.appliedRevision === "number");

        // Pick Mode: mousedown suppressed, clicking auto-masked span lifts to parent, deep element anchored uniquely
        send(pg, { type: "leakveil:pickStart" });
        const mdEv = trusted(new pg.window.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
        d.getElementById("deepTarget").dispatchEvent(mdEv);
        check("pick: mousedown suppressed while pickMode is active", mdEv.defaultPrevented === true);

        const autoMaskedSpan = findMaskSpans(d.getElementById("autoSpanWrap"), d)[0];
        autoMaskedSpan.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true })));
        await sleep(40);
        check("pick: clicking auto-masked span lifts to parent (#autoSpanWrap), never blurs transient span",
            !autoMaskedSpan.classList.contains(cls.clickblur) &&
            d.getElementById("autoSpanWrap").classList.contains(cls.clickblur));

        // Deep element (>12 levels) without ID gets anchored unique cssPath
        d.getElementById("deepTarget").removeAttribute("id");
        send(pg, { type: "leakveil:pickStart" });
        const deepEl = d.querySelector("div div div div div div div div div div div div div div span");
        deepEl.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true })));
        await sleep(60);
        const storedList = pg.store[CLICKBLUR_KEY]?.["https://example.test"] || [];
        const deepSel = storedList.find((s) => s.includes("span") && s.startsWith("body > "));
        check("pick cssPath: >12-level element anchored to body > ... and matches uniquely",
            !!deepSel && d.querySelectorAll(deepSel).length === 1 && d.querySelector(deepSel) === deepEl);

        // Explicit { ok: false, reason: "limit" } from background rolls back & does NOT fall back to storage.local
        let localSetsBefore = 0;
        const origSet = pg.window.chrome.storage.local.set;
        pg.window.chrome.storage.local.set = async (obj) => { localSetsBefore++; return origSet(obj); };
        pg.window.chrome.runtime.sendMessage = async (msg) => {
            pg.sentMessages.push(msg);
            if (msg?.type === "leakveil:rememberClickblur") return { ok: false, reason: "limit" };
            return {};
        };
        const rejectEl = d.createElement("aside");
        rejectEl.id = "rejectEl";
        d.body.appendChild(rejectEl);
        send(pg, { type: "leakveil:pickStart" });
        rejectEl.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true })));
        await sleep(60);
        check("rememberSelector: explicit { ok: false } does NOT write directly to storage.local",
            localSetsBefore === 0 && !(pg.store[CLICKBLUR_KEY]?.["https://example.test"] || []).includes("aside#rejectEl"));
        pg.dom.window.close();
    }
    // 41. Slice 4: applyContextUnblur no-collateral + Shadow DOM, applyManualBlur, email disable un-reveal, injectStyles repair
    {
        const pg = makePage(
            `<div id="wrap"><p id="plain">hello</p><p id="sib">other@example.com</p></div>` +
            `<div id="shBlurHost"></div>` +
            `<div id="shLateCtx"></div>` +
            `<p id="revEmail">rev@example.com</p>`,
        );
        await sleep(100);
        const d = pg.window.document;
        const cls = getSessionClasses(d);

        // applyContextUnblur must NOT reveal unrelated sibling auto-masked span
        const wrap = d.getElementById("wrap");
        wrap.dispatchEvent(trusted(new pg.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
        send(pg, { type: "leakveil:contextBlur" });
        d.getElementById("plain").dispatchEvent(trusted(new pg.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
        send(pg, { type: "leakveil:contextUnblur" });
        const sibMask = findMaskSpans(d.getElementById("sib"), d)[0];
        check("applyContextUnblur: unblurs #wrap without collaterally revealing unrelated sibling auto-mask",
            !wrap.classList.contains(cls.manualblur) &&
            !!sibMask && sibMask.classList.contains(cls.mask));

        // applyContextUnblur crosses Shadow DOM boundary to unblur blurred shadow host
        const shHost = d.getElementById("shBlurHost");
        const sr1 = shHost.attachShadow({ mode: "open" });
        const srInner = d.createElement("p");
        srInner.textContent = "inside";
        sr1.appendChild(srInner);
        shHost.dispatchEvent(trusted(new pg.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
        send(pg, { type: "leakveil:contextBlur" });
        check("shadow host manual-blurred", shHost.classList.contains(cls.manualblur));
        srInner.dispatchEvent(trusted(new pg.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, composed: true })));
        send(pg, { type: "leakveil:contextUnblur" });
        check("applyContextUnblur: crosses ShadowRoot boundary to unblur shadow host",
            !shHost.classList.contains(cls.manualblur));

        // applyManualBlur injects style & attaches observer on late ShadowRoot
        const shLate = d.getElementById("shLateCtx");
        const srLate = shLate.attachShadow({ mode: "open" });
        const lateSpan = d.createElement("span");
        lateSpan.textContent = "manual shadow";
        srLate.appendChild(lateSpan);
        lateSpan.dispatchEvent(trusted(new pg.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, composed: true })));
        send(pg, { type: "leakveil:contextBlur" });
        check("applyManualBlur: styles late ShadowRoot and blurs target",
            lateSpan.classList.contains(cls.manualblur) && !!getInjectedStyle(srLate));

        // Disabling email pattern un-reveals previously Alt+Click-revealed email spans
        const emailSpan = findMaskSpans(d.getElementById("revEmail"), d)[0];
        emailSpan.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        check("setup: email span revealed", !emailSpan.classList.contains(cls.mask) && emailSpan.textContent === "rev@example.com");
        await changeSettings(pg, settingsOf(profile({ patterns: { apiKey: true, email: false, phone: true, ip: true, card: true } })));
        check("disabling email un-reveals previously revealed email spans",
            findMaskSpans(d.getElementById("revEmail"), d).length === 0 &&
            d.getElementById("revEmail").textContent === "rev@example.com");

        // injectStyles repairs disabled/emptied stylesheet on DOM mutation
        const styleEl = getInjectedStyle(d);
        styleEl.disabled = true;
        styleEl.textContent = "";
        d.body.appendChild(d.createElement("i"));
        await sleep(40);
        check("injectStyles: repairs disabled or emptied stylesheet immediately",
            styleEl.disabled === false && styleEl.textContent.includes(cls.mask));

        // prerenderingchange re-emits badgeUpdate with initial=true
        const beforePre = pg.sentMessages.filter((m) => m?.type === "leakveil:badgeUpdate").length;
        d.dispatchEvent(new pg.window.Event("prerenderingchange"));
        const afterPre = pg.sentMessages.filter((m) => m?.type === "leakveil:badgeUpdate");
        check("prerenderingchange: re-emits badgeUpdate with initial=true",
            afterPre.length > beforePre && afterPre.at(-1)?.initial === true);
        pg.dom.window.close();
    }

    // 42. FOUC / document_start / pre-paint masking regressions ---------------
    // (a) document_start with readyState === "loading" and body === null + streaming chunks + DOMContentLoaded
    {
        let docReadyState = "loading";
        const storageCalls = [];
        let domErrors = 0;
        const pg = makePage("", {
            setupWindow: (win) => {
                win.addEventListener("error", () => { domErrors++; });
                win.document.body?.remove();
                Object.defineProperty(win.document, "readyState", {
                    get: () => docReadyState,
                    configurable: true,
                });
                const origGet = win.chrome.storage.local.get;
                win.chrome.storage.local.get = async (k) => {
                    storageCalls.push(k);
                    await sleep(15);
                    return origGet(k);
                };
            },
        });
        const d = pg.window.document;
        check("doc_start (a): inline boot veil immediately added on documentElement",
            !d.documentElement.classList.contains("leakveil-boot-veil") &&
            d.documentElement.style.getPropertyValue("opacity") === "0" &&
            d.documentElement.style.getPropertyPriority("opacity") === "important");
        check("doc_start (a): single batched storage.local.get requests both settings and clickblur",
            storageCalls.length === 1 &&
            Array.isArray(storageCalls[0]) &&
            storageCalls[0].includes(SETTINGS_KEY) &&
            storageCalls[0].includes(CLICKBLUR_KEY));

        await sleep(35);
        check("doc_start (a): init completes with body === null without errors and lifts boot veil",
            d.body === null && domErrors === 0 && d.documentElement.style.getPropertyValue("opacity") === "");

        // Stream Chunk 1 while readyState === "loading"
        const body = d.createElement("body");
        const p1 = d.createElement("p");
        p1.id = "c1";
        p1.textContent = `key ${FAKE_STRIPE_KEY}`;
        body.appendChild(p1);
        d.documentElement.appendChild(body);
        await Promise.resolve();
        await Promise.resolve();
        check("doc_start (a): Chunk 1 masked synchronously while readyState is still loading",
            docReadyState === "loading" && findMaskSpans(d.getElementById("c1"), d).length === 1);

        // Stream Chunk 2 + settle debounced badge, then fire DOMContentLoaded
        const p2 = d.createElement("p");
        p2.id = "c2";
        p2.textContent = "stream@example.com";
        body.appendChild(p2);
        await sleep(50);
        const badgesBeforeDcl = pg.sentMessages.filter((m) => m?.type === "leakveil:badgeUpdate").length;
        docReadyState = "interactive";
        d.dispatchEvent(new pg.window.Event("DOMContentLoaded"));
        const badgesAfterDcl = pg.sentMessages.filter((m) => m?.type === "leakveil:badgeUpdate");
        check("doc_start (a): DOMContentLoaded catch-up masks Chunk 2, ensures veil lifted, and forces fresh badgeUpdate",
            findMaskSpans(d.getElementById("c2"), d).length === 1 &&
            d.documentElement.style.getPropertyValue("opacity") === "" &&
            badgesAfterDcl.length > badgesBeforeDcl &&
            badgesAfterDcl.at(-1)?.count === 2);
        pg.dom.window.close();
    }
    // (b) Paused site & disabled profile lift boot veil immediately without masking
    {
        const sPaused = settingsOf(profile());
        sPaused.pausedHosts = ["example.test"];
        const pgPaused = makePage(`<div id="cb">keep</div><p>user@example.com</p>`, {
            settings: sPaused,
            storage: { [CLICKBLUR_KEY]: { "https://example.test": ["#cb"] } },
        });
        check("doc_start (b1): paused site starts with inline boot veil",
            pgPaused.window.document.documentElement.style.getPropertyValue("opacity") === "0");
        await sleep(30);
        const clsPaused = getSessionClasses(pgPaused.window.document);
        check("doc_start (b1): paused site lifts boot veil immediately (<250ms) without masking",
            pgPaused.window.document.documentElement.style.getPropertyValue("opacity") === "" &&
            findMaskSpans(pgPaused.window.document).length === 0 &&
            !pgPaused.window.document.getElementById("cb").classList.contains(clsPaused.clickblur));
        pgPaused.dom.window.close();

        const pgDis = makePage(`<p>user@example.com</p>`, {
            settings: settingsOf(profile({ enabled: false })),
        });
        check("doc_start (b2): disabled profile starts with inline boot veil",
            pgDis.window.document.documentElement.style.getPropertyValue("opacity") === "0");
        await sleep(30);
        check("doc_start (b2): disabled profile lifts boot veil immediately (<250ms) without masking",
            pgDis.window.document.documentElement.style.getPropertyValue("opacity") === "" &&
            findMaskSpans(pgDis.window.document).length === 0);
        pgDis.dom.window.close();
    }
    // (c) Fail-open 250ms watchdog lifts boot veil if storage stalls & restores prior inline opacity
    {
        const pg = makePage(`<p>user@example.com</p>`, {
            setupWindow: (win) => {
                win.document.documentElement.style.opacity = "0.85";
                win.chrome.storage.local.get = () => new Promise(() => {}); // never resolves
            },
        });
        const htmlEl = pg.window.document.documentElement;
        check("doc_start (c): inline boot veil active immediately when storage stalls",
            htmlEl.style.getPropertyValue("opacity") === "0");
        await sleep(100);
        check("doc_start (c): boot veil still active at 100ms before 250ms watchdog",
            htmlEl.style.getPropertyValue("opacity") === "0");
        await sleep(230);
        check("doc_start (c): 250ms fail-open watchdog lifts boot veil and restores prior inline opacity",
            htmlEl.style.getPropertyValue("opacity") === "0.85");
        pg.dom.window.close();
    }
    // (d) Dynamic SPA insertion is masked synchronously in microtask turn before any 16ms/60ms timer
    {
        const pg = makePage(`<div id="spaHost"></div>`, { settings: settingsOf(profile({ mode: "blur" })) });
        await sleep(60);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const heldTimers = [];
        const origSetTimeout = pg.window.setTimeout;
        pg.window.setTimeout = (fn, ms = 0, ...args) => {
            if (ms >= 10) {
                heldTimers.push({ fn, ms, args });
                return heldTimers.length;
            }
            return origSetTimeout(fn, ms, ...args);
        };
        const p = d.createElement("p");
        p.id = "spaAdded";
        p.textContent = FAKE_STRIPE_SPA_KEY;
        d.getElementById("spaHost").appendChild(p);
        await Promise.resolve();
        await Promise.resolve();
        await new Promise((r) => queueMicrotask(r));
        const span = findMaskSpans(d.getElementById("spaAdded"), d)[0];
        check("doc_start (d): SPA dynamic secret masked synchronously in microtask turn before any timer fires",
            !!span && span.classList.contains(cls.blur));
        pg.dom.window.close();
    }
    // (e) pixelate mode applies fail-closed solid before requestAnimationFrame completes
    {
        const rafCallbacks = [];
        const pg = makePage(`<p id="initPix">pix@example.com</p>`, {
            settings: settingsOf(profile({ mode: "pixelate" })),
            setupWindow: (win) => {
                win.requestAnimationFrame = (cb) => {
                    rafCallbacks.push(cb);
                    return rafCallbacks.length;
                };
                win.cancelAnimationFrame = () => {};
                win.HTMLCanvasElement.prototype.getContext = function (type) {
                    if (type !== "2d") return null;
                    return {
                        font: "", fillStyle: "#000", direction: "ltr", textAlign: "start",
                        textBaseline: "alphabetic", imageSmoothingEnabled: true,
                        measureText: (t) => ({ width: (t || "").length * 8 }),
                        fillRect: () => {}, fillText: () => {}, clearRect: () => {}, drawImage: () => {},
                    };
                };
            },
        });
        await sleep(30);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const s1 = findMaskSpans(d.getElementById("initPix"), d)[0];
        check("doc_start (e): initial pixelate uses fail-closed solid before rAF runs (and never leaks cleartext)",
            !!s1 && s1.classList.contains(cls.solid) &&
            !s1.classList.contains(cls.pixelate) &&
            !s1.querySelector("canvas") &&
            !d.body.textContent.includes("pix@example.com") &&
            rafCallbacks.length >= 1);

        const dynP = d.createElement("p");
        dynP.id = "dynPix";
        dynP.textContent = "dynpix@example.com";
        d.body.appendChild(dynP);
        await Promise.resolve();
        await Promise.resolve();
        await new Promise((r) => queueMicrotask(r));
        const s2 = findMaskSpans(d.getElementById("dynPix"), d)[0];
        check("doc_start (e): dynamic pixelate uses fail-closed solid before rAF runs",
            !!s2 && s2.classList.contains(cls.solid) &&
            !s2.classList.contains(cls.pixelate) &&
            !s2.querySelector("canvas") &&
            !d.body.textContent.includes("dynpix@example.com"));

        while (rafCallbacks.length) {
            const cb = rafCallbacks.shift();
            cb(16);
        }
        check("doc_start (e): rAF swaps both spans from solid to pixelate with canvas",
            s1.classList.contains(cls.pixelate) && !s1.classList.contains(cls.solid) &&
            !!s1.querySelector("canvas") && s1.textContent === "" &&
            s2.classList.contains(cls.pixelate) && !s2.classList.contains(cls.solid) &&
            !!s2.querySelector("canvas") && s2.textContent === "");
        pg.dom.window.close();
    }

    // 43. Batch 1: solid & blur 5-channel leak closure + PEM lines + mode switches
    {
        const pg = makePage(
            `<p id="s1">user@example.com</p><pre id="pem">${FAKE_RSA_PEM}</pre><input id="ro" readonly value="user@example.com" />`,
            { settings: settingsOf(profile({ mode: "solid" })) },
        );
        await sleep(80);
        const d = pg.window.document;
        check("5-channel solid: zero real secret substring in document.body.textContent",
            !d.body.textContent.includes("user@example.com") &&
            !d.body.textContent.includes("MIIEpAIBAAKCAQEA7") &&
            !d.body.textContent.includes("BEGIN RSA"));
        const pemSpan = findMaskSpans(d.getElementById("pem"), d)[0];
        check("5-channel solid: multi-line PEM preserves exact line count (3 lines) with bullets",
            pemSpan?.textContent.split("\n").length === 3 && /^•+\n•+\n•+$/.test(pemSpan?.textContent || ""));
        check("5-channel solid: readonly input .value untouched",
            d.getElementById("ro").value === "user@example.com");

        // Switch to blur -> zero secret substring in DOM
        await changeSettings(pg, settingsOf(profile({ mode: "blur" })));
        check("5-channel blur: zero real secret substring in document.body.textContent",
            !d.body.textContent.includes("user@example.com") &&
            !d.body.textContent.includes("MIIEpAIBAAKCAQEA7") &&
            !d.body.textContent.includes("BEGIN RSA"));
        const s1Span = findMaskSpans(d.getElementById("s1"), d)[0];
        s1Span.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        await sleep(40);
        check("5-channel blur: Alt+Click reveals exact original", s1Span.textContent === "user@example.com");
        s1Span.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        await sleep(40);
        check("5-channel blur: second Alt+Click re-redacts secret", s1Span.textContent !== "user@example.com" && !d.body.textContent.includes("user@example.com"));

        // Mode round-trips (blur -> fake -> solid -> disabled) preserve exact original
        await changeSettings(pg, settingsOf(profile({ mode: "fake" })));
        check("5-channel mode switch to fake: no original secret in DOM", !d.body.textContent.includes("user@example.com"));
        await changeSettings(pg, settingsOf(profile({ mode: "solid" })));
        check("5-channel mode switch to solid: no original secret in DOM", !d.body.textContent.includes("user@example.com"));
        await changeSettings(pg, settingsOf(profile({ enabled: false })));
        check("5-channel disable: restores exact original text & PEM",
            d.getElementById("s1").textContent === "user@example.com" &&
            d.getElementById("pem").textContent === FAKE_RSA_PEM);
        pg.dom.window.close();
    }

    // 44. Batch 1: 13,000-char custom word + symbol-only "!!!" do not break built-ins
    {
        const hugeWord = "Z".repeat(13000);
        const pg = makePage(`<p>email user@example.com custom MySecretBrand</p>`, {
            settings: settingsOf(profile({ customWords: [hugeWord, "!!!", "MySecretBrand"] })),
        });
        await sleep(80);
        const d = pg.window.document;
        const st = send(pg, { type: "leakveil:getState" });
        check("custom word hardening: 13,000-char and '!!!' do not crash or disable built-in/valid detectors",
            st?.masked === 2 &&
            !d.body.textContent.includes("user@example.com") &&
            !d.body.textContent.includes("MySecretBrand"));
        pg.dom.window.close();
    }

    // 45. v1.0.2 fail-closed zombie teardown after extension update/reload
    {
        let domErrors = 0;
        const pg = makePage(
            `<p id="zp">user@example.com</p>` +
            `<div id="zcb" title="call +201143820722 now">cb</div>` +
            `<input id="zro" readonly value="ro@example.com" />` +
            `<select id="zsel"><option id="zopt" selected>opt@example.com</option></select>`,
            {
                storage: { [CLICKBLUR_KEY]: { "https://example.test": ["#zcb"] } },
                setupWindow: (win) => {
                    win.addEventListener("error", () => { domErrors++; });
                },
            },
        );
        await sleep(80);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        send(pg, { type: "leakveil:panic", state: true });
        check("zombie setup: masked, clickblurred, styled, input hidden, option redacted, and panic active",
            findMaskSpans(d).length === 1 &&
            !!findPanicOverlay(d) &&
            !!getInjectedStyle(d) &&
            d.getElementById("zro").getAttribute("aria-hidden") === "true" &&
            d.getElementById("zro").type === "password" &&
            !d.getElementById("zopt").textContent.includes("opt@example.com") &&
            !d.getElementById("zsel").outerHTML.includes("opt@example.com"));
        // Simulate extension reload/update invalidating chrome.runtime.id
        pg.window.chrome.runtime.id = undefined;
        const mut = d.createElement("p");
        mut.textContent = "after@example.com";
        d.body.appendChild(mut);
        await sleep(80);
        check("zombie fail-closed teardown: 0 secrets restored, masks/styles/aria-hidden/type=password kept, panic dismissed, 0 errors",
            domErrors === 0 &&
            findMaskSpans(d).length === 1 &&
            !d.getElementById("zp").textContent.includes("user@example.com") &&
            !d.getElementById("zcb").getAttribute("title").includes("201143820722") &&
            d.getElementById("zcb").classList.contains(cls.clickblur) &&
            d.getElementById("zro").classList.contains(cls.mask) &&
            d.getElementById("zro").getAttribute("aria-hidden") === "true" &&
            d.getElementById("zro").type === "password" &&
            !d.getElementById("zopt").textContent.includes("opt@example.com") &&
            !d.getElementById("zsel").outerHTML.includes("opt@example.com") &&
            !findPanicOverlay(d) &&
            !!getInjectedStyle(d));
        // Subsequent DOM mutation does not re-mask or throw (observers disconnected)
        const mut2 = d.createElement("p");
        mut2.textContent = "later@example.com";
        d.body.appendChild(mut2);
        await sleep(40);
        check("zombie teardown: observers disconnected (new secrets unmasked, 0 errors)",
            domErrors === 0 && findMaskSpans(d).length === 1);
        pg.dom.window.close();
    }

    // 46. Batch 1: anti-spoofing internal registry & randomized identifiers
    {
        const pg1 = makePage(
            `<span data-leakveil="email">spoof@example.com</span>` +
            `<span data-leakveil-revealed="1">revealed-spoof@example.com</span>` +
            `<div class="leakveil-clickblurred">cb-spoof@example.com</div>`,
        );
        const pg2 = makePage(`<p>x@y.co</p>`);
        await sleep(100);
        const d1 = pg1.window.document;
        const d2 = pg2.window.document;
        const cls1 = getSessionClasses(d1);
        const cls2 = getSessionClasses(d2);
        const st1 = send(pg1, { type: "leakveil:getState" });
        check("anti-spoofing: page-injected data-leakveil/revealed/.leakveil-clickblurred do NOT skip scanning or inflate badge",
            st1?.masked === 3 &&
            !d1.body.textContent.includes("spoof@example.com") &&
            !d1.body.textContent.includes("revealed-spoof@example.com") &&
            !d1.body.textContent.includes("cb-spoof@example.com"));
        check("identifier randomization: two instances generate distinct opaque class tokens and style IDs",
            cls1.mask && cls2.mask && cls1.mask !== cls2.mask &&
            cls1.styleId && cls2.styleId && cls1.styleId !== cls2.styleId &&
            !cls1.mask.includes("leakveil") && !cls1.solid.includes("lv-mode"));
        pg1.dom.window.close();
        pg2.dom.window.close();
    }

    // 47. Batch 1: fake & pixelate external DOM mutation re-masks new secret & discards stale original
    {
        for (const mode of ["fake", "pixelate"]) {
            const pg = makePage(`<p id="extTarget">old@example.com</p>`, {
                settings: settingsOf(profile({ mode })),
                setupWindow: mode === "pixelate"
                    ? (win) => {
                        win.HTMLCanvasElement.prototype.getContext = function (type) {
                            if (type !== "2d") return null;
                            return {
                                font: "", fillStyle: "#000", direction: "ltr", textAlign: "start",
                                textBaseline: "alphabetic", imageSmoothingEnabled: true,
                                measureText: (t) => ({ width: (t || "").length * 8 }),
                                fillRect: () => {}, fillText: () => {}, clearRect: () => {}, drawImage: () => {},
                            };
                        };
                    }
                    : undefined,
            });
            await sleep(100);
            const d = pg.window.document;
            const firstMask = findMaskSpans(d.getElementById("extTarget"), d)[0];
            check(`external mutation (${mode}) setup: masked`, !!firstMask);
            firstMask.textContent = "newsecret@example.com";
            await sleep(120);
            check(`external mutation (${mode}): host rewrite re-masks new secret`,
                !d.getElementById("extTarget").textContent.includes("newsecret@example.com") &&
                findMaskSpans(d.getElementById("extTarget"), d).length === 1);
            await changeSettings(pg, settingsOf(profile({ enabled: false })));
            check(`external mutation (${mode}): disabling restores NEW text, never stale old@example.com`,
                d.getElementById("extTarget").textContent === "newsecret@example.com");
            pg.dom.window.close();
        }
    }

    // 48. Batch 1: anti-tampering (contentEditable on body, class/style strip, panic tamper, <details> toggle, sender.id guard)
    {
        const pg = makePage(`<p id="tp">user@example.com</p><details id="det"><summary>S</summary>body</details>`, {
            settings: settingsOf(profile({ mode: "blur" })),
        });
        await sleep(80);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const span = findMaskSpans(d.getElementById("tp"), d)[0];

        // Setting document.body.contentEditable = "true" must NOT destroy existing masks
        Object.defineProperty(d.body, "isContentEditable", { value: true, configurable: true });
        d.body.setAttribute("contenteditable", "true");
        await sleep(60);
        check("anti-tamper: body contentEditable='true' does NOT destroy existing masks",
            findMaskSpans(d.getElementById("tp"), d).length === 1 && !d.getElementById("tp").textContent.includes("user@example.com"));

        // Stripping mask class or setting filter: none !important re-asserts protection
        span.className = "";
        span.style.setProperty("filter", "none", "important");
        await sleep(60);
        check("anti-tamper: stripped class and inline filter override are re-asserted",
            span.classList.contains(cls.mask) &&
            span.classList.contains(cls.blur) &&
            span.style.getPropertyValue("filter") === "blur(5px)");

        // Panic overlay tamper + <details> toggle no-flicker
        let hideCalls = 0;
        let showCalls = 0;
        pg.window.HTMLElement.prototype.showPopover = function () { showCalls++; };
        pg.window.HTMLElement.prototype.hidePopover = function () { hideCalls++; };
        const origMatches = pg.window.HTMLElement.prototype.matches;
        pg.window.HTMLElement.prototype.matches = function (sel) {
            if (sel === ":popover-open") return this.getAttribute("role") === "dialog";
            return origMatches.call(this, sel);
        };
        send(pg, { type: "leakveil:panic", state: true });
        const ov = findPanicOverlay(d);
        ov.style.setProperty("display", "none", "important");
        await sleep(60);
        check("anti-tamper: panic overlay display:none !important re-asserted to display:flex !important",
            ov.style.getPropertyValue("display") === "flex" && ov.style.getPropertyPriority("display") === "important");

        const showsBeforeDet = showCalls;
        const hidesBeforeDet = hideCalls;
        const detEv = new pg.window.Event("toggle", { bubbles: false });
        Object.defineProperty(detEv, "newState", { value: "open" });
        d.getElementById("det").dispatchEvent(detEv);
        check("<details> toggle does NOT flicker panic overlay",
            showCalls === showsBeforeDet && hideCalls === hidesBeforeDet);

        // Cross-extension sender.id must be ignored
        let foreignResp;
        const fRet = pg.listeners.message[0]({ type: "leakveil:panic", state: false }, { id: "foreign-ext-id" }, (r) => { foreignResp = r; });
        check("sender.id guard: foreign extension message ignored",
            fRet === false && foreignResp === undefined && !!findPanicOverlay(d));
        pg.dom.window.close();
    }

    // 49. Batch 1: resetAllPageOverrides does NOT bypass background { ok: false }
    {
        let localSets = 0;
        const pg = makePage(`<div id="rTarget">cb</div>`, {
            storage: { [CLICKBLUR_KEY]: { "https://example.test": ["#rTarget"] } },
            setupWindow: (win) => {
                const origSet = win.chrome.storage.local.set;
                win.chrome.storage.local.set = async (obj) => { localSets++; return origSet(obj); };
                win.chrome.runtime.sendMessage = async (msg) => {
                    pg.sentMessages.push(msg);
                    if (msg?.type === "leakveil:clearOriginClickblur") return { ok: false };
                    return {};
                };
            },
        });
        await sleep(80);
        send(pg, { type: "leakveil:resetOverrides" });
        await sleep(80);
        check("resetAllPageOverrides: explicit { ok: false } does NOT fall back to direct storage.local.set",
            localSets === 0 && pg.store[CLICKBLUR_KEY]["https://example.test"].includes("#rTarget"));
        pg.dom.window.close();
    }

    // 50. Batch 1: Zero-secret-leak test across storage, sendMessage payloads, and console
    {
        const secrets = [
            FAKE_STRIPE_KEY,
            "leakcheck@corp.example",
            "4111 1111 1111 1111",
            "+44 7700 900123",
            "192.168.10.20",
        ];
        const consoleLogs = [];
        const origErr = console.error;
        const origWarn = console.warn;
        const origLog = console.log;
        console.error = (...a) => consoleLogs.push(a.join(" "));
        console.warn = (...a) => consoleLogs.push(a.join(" "));
        console.log = (...a) => consoleLogs.push(a.join(" "));
        const sessionWrites = [];
        const localWrites = [];
        const pg = makePage(
            `<p>${secrets.join(" | ")}</p>`,
            {
                settings: settingsOf(profile({ mode: "solid" })),
                setupWindow: (win) => {
                    const origSet = win.chrome.storage.local.set;
                    win.chrome.storage.local.set = async (obj) => {
                        localWrites.push(JSON.stringify(obj));
                        return origSet(obj);
                    };
                    win.chrome.storage.session = {
                        get: async () => ({}),
                        set: async (obj) => { sessionWrites.push(JSON.stringify(obj)); },
                    };
                },
            },
        );
        try {
            await sleep(80);
            await changeSettings(pg, settingsOf(profile({ mode: "blur" })));
            await changeSettings(pg, settingsOf(profile({ mode: "fake" })));
            send(pg, { type: "leakveil:getState" });
        }
        finally {
            console.error = origErr;
            console.warn = origWarn;
            console.log = origLog;
        }
        const blob = [
            JSON.stringify(pg.store),
            ...localWrites,
            ...sessionWrites,
            ...pg.sentMessages.map((m) => JSON.stringify(m)),
            ...consoleLogs,
        ].join("\n");
        check("zero-secret-leak: zero original secret substrings in storage, sendMessage payloads, or console",
            secrets.every((s) => !blob.includes(s)));
        pg.dom.window.close();
    }

    // 51. Batch 2: label absorption prevention without breaking genuine split secrets
    {
        const pg = makePage(
            `<p id="lbl1"><span>Email</span><span>sarah.chen@example.com</span></p>` +
            `<p id="lbl2"><span>E-mail</span><span>sarah.chen@example.com</span></p>` +
            `<p id="lbl3"><span>Mail</span><span>sarah@example.com</span></p>` +
            `<p id="lbl4"><span>Contact</span><span>sarah@example.com</span></p>` +
            `<p id="lbl5"><span>Send to</span><span>sarah@example.com</span></p>` +
            `<p id="lbl6"><span>Call 1</span><span>212-555-0100</span></p>` +
            `<p id="lbl7"><span>Server 1</span><span>92.0.2.45</span></p>` +
            `<div id="lblFlex" style="display:flex"><span>Email</span><span>flex@example.com</span></div>` +
            `<p id="lblIb"><span style="display:inline-block">Email</span><span style="display:inline-block">ib@example.com</span></p>` +
            `<p id="splitKey"><span>sk_test_</span><span>4eC39HqLyjWDarjtT1zdp7dc</span></p>` +
            `<p id="splitEmail"><span>sarah</span><span>@example.com</span></p>` +
            `<p id="splitIp"><span>192.</span><span>0.2.45</span></p>`,
        );
        await sleep(120);
        const d = pg.window.document;
        for (const [id, lbl, secret] of [
            ["lbl1", "Email", "sarah.chen@example.com"],
            ["lbl2", "E-mail", "sarah.chen@example.com"],
            ["lbl3", "Mail", "sarah@example.com"],
            ["lbl4", "Contact", "sarah@example.com"],
            ["lbl5", "Send to", "sarah@example.com"],
            ["lbl6", "Call 1", "212-555-0100"],
            ["lbl7", "Server 1", "92.0.2.45"],
            ["lblFlex", "Email", "flex@example.com"],
            ["lblIb", "Email", "ib@example.com"],
        ]) {
            const el = d.getElementById(id);
            check(`label absorption (${id}): '${lbl}' stays unmasked while '${secret}' is masked`,
                el.textContent.includes(lbl) && !el.textContent.includes(secret) &&
                findMaskSpans(el, d).length === 1);
        }
        check("genuine split secret (sk_test_ + body) still merges and masks",
            findMaskSpans(d.getElementById("splitKey"), d).length === 2 &&
            !d.getElementById("splitKey").textContent.includes("sk_test_") &&
            !d.getElementById("splitKey").textContent.includes("4eC39"));
        check("genuine split email (sarah + @example.com) still merges and masks",
            findMaskSpans(d.getElementById("splitEmail"), d).length === 2 &&
            !d.getElementById("splitEmail").textContent.includes("sarah") &&
            !d.getElementById("splitEmail").textContent.includes("@example.com"));
        check("genuine split IP (192. + 0.2.45) still merges and masks",
            findMaskSpans(d.getElementById("splitIp"), d).length === 2 &&
            !d.getElementById("splitIp").textContent.includes("192.") &&
            !d.getElementById("splitIp").textContent.includes("0.2.45"));
        pg.dom.window.close();
    }

    // 52. Batch 2: disabled inputs/textareas & sensitive HTML attributes + mailto
    {
        const pg = makePage(
            `<input id="disIn" disabled value="${FAKE_STRIPE_KEY}" />` +
            `<input id="roDisIn" readonly disabled value="user@example.com" />` +
            `<textarea id="disTa" disabled>user@example.com</textarea>` +
            `<input id="disPw" type="password" disabled value="user@example.com" />` +
            `<input id="disHid" type="hidden" disabled value="user@example.com" />` +
            `<input id="roTitle" readonly value="a@b.co" title="Email: ro@example.com" placeholder="hint: ph@example.com" />` +
            `<img id="attrImg" alt="Owner alt@example.com" title="Tip tip@example.com" />` +
            `<button id="attrBtn" aria-label="Call +44 7700 900123">Go</button>` +
            `<a id="mailLink" href="mailto:secret@example.com?subject=hi" title="Mail secret@example.com">Contact</a>`,
        );
        await sleep(120);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        check("disabled input, readonly+disabled input, and disabled textarea masked without mutating .value",
            d.getElementById("disIn").classList.contains(cls.mask) && d.getElementById("disIn").value === FAKE_STRIPE_KEY &&
            d.getElementById("roDisIn").classList.contains(cls.mask) && d.getElementById("roDisIn").value === "user@example.com" &&
            d.getElementById("disTa").classList.contains(cls.mask) && d.getElementById("disTa").value === "user@example.com");
        check("disabled password and hidden inputs stay unmasked",
            !d.getElementById("disPw").classList.contains(cls.mask) &&
            !d.getElementById("disHid").classList.contains(cls.mask));
        const roTitle = d.getElementById("roTitle");
        const attrImg = d.getElementById("attrImg");
        const attrBtn = d.getElementById("attrBtn");
        const mailLink = d.getElementById("mailLink");
        check("sensitive attributes (title, alt, placeholder, aria-label, mailto href) redacted",
            !roTitle.getAttribute("title").includes("ro@example.com") &&
            roTitle.getAttribute("title").startsWith("Email: ") &&
            !roTitle.getAttribute("placeholder").includes("ph@example.com") &&
            !attrImg.getAttribute("alt").includes("alt@example.com") &&
            !attrImg.getAttribute("title").includes("tip@example.com") &&
            !attrBtn.getAttribute("aria-label").includes("7700") &&
            mailLink.getAttribute("href") === "mailto:redacted@invalid" &&
            !mailLink.getAttribute("title").includes("secret@example.com"));

        // Alt+Click on mailto <a> and readonly input temporarily restores redacted attrs, second Alt+Click re-redacts
        mailLink.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        roTitle.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        check("Alt+Click temporarily restores mailto href and input title",
            mailLink.getAttribute("href") === "mailto:secret@example.com?subject=hi" &&
            mailLink.getAttribute("title") === "Mail secret@example.com" &&
            roTitle.getAttribute("title") === "Email: ro@example.com");
        mailLink.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        roTitle.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        check("second Alt+Click re-redacts mailto href and input title",
            mailLink.getAttribute("href") === "mailto:redacted@invalid" &&
            !roTitle.getAttribute("title").includes("ro@example.com"));

        // Mode switch to fake replaces redacted attributes with fake values
        await changeSettings(pg, settingsOf(profile({ mode: "fake" })));
        check("fake mode redacts alt/aria-label with deterministic fake values",
            /@example\.com/.test(attrImg.getAttribute("alt")) && !attrImg.getAttribute("alt").includes("alt@example.com") &&
            attrBtn.getAttribute("aria-label").includes("+1 555"));

        // Disable restores all original attributes cleanly
        await changeSettings(pg, settingsOf(profile({ enabled: false })));
        check("disable restores all original attribute values and mailto href",
            roTitle.getAttribute("title") === "Email: ro@example.com" &&
            roTitle.getAttribute("placeholder") === "hint: ph@example.com" &&
            attrImg.getAttribute("alt") === "Owner alt@example.com" &&
            attrImg.getAttribute("title") === "Tip tip@example.com" &&
            attrBtn.getAttribute("aria-label") === "Call +44 7700 900123" &&
            mailLink.getAttribute("href") === "mailto:secret@example.com?subject=hi" &&
            mailLink.getAttribute("title") === "Mail secret@example.com");
        pg.dom.window.close();
    }

    // 53. Batch 2: Escape re-hides peeked items; panic activation/dismissal clears peeked items
    {
        const pg = makePage(`<p id="pkP">peek@example.com</p><a id="pkA" href="mailto:link@example.com">Link</a>`);
        await sleep(100);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const sp = findMaskSpans(d.getElementById("pkP"), d)[0];
        const lnk = d.getElementById("pkA");

        sp.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        lnk.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        check("peek setup: span and mailto link revealed",
            !sp.classList.contains(cls.mask) && sp.textContent === "peek@example.com" &&
            lnk.getAttribute("href") === "mailto:link@example.com");

        d.dispatchEvent(trusted(new pg.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
        await sleep(30);
        check("Escape re-hides all peeked items (span and mailto link)",
            sp.classList.contains(cls.mask) && !sp.textContent.includes("peek@example.com") &&
            lnk.getAttribute("href") === "mailto:redacted@invalid");

        // Re-peek, activate panic, dismiss panic -> peeked items stay hidden
        sp.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        check("re-peek setup: span revealed before panic", !sp.classList.contains(cls.mask));
        send(pg, { type: "leakveil:panic", state: true });
        check("panic activation re-hides peeked item", sp.classList.contains(cls.mask));
        send(pg, { type: "leakveil:panic", state: false });
        check("panic dismissal keeps previously peeked item hidden",
            sp.classList.contains(cls.mask) && !d.body.textContent.includes("peek@example.com"));
        pg.dom.window.close();
    }

    // 54. Batch 2: late-attached open ShadowRoot discovered via post-load catch-up (no 30s sweep)
    {
        const pg = makePage(`<div id="lateHost"></div>`);
        await sleep(100);
        const d = pg.window.document;
        const host = d.getElementById("lateHost");
        const sr = host.attachShadow({ mode: "open" });
        const p = d.createElement("p");
        p.textContent = "late-shadow@example.com";
        sr.appendChild(p);
        // Wait for scheduled 500ms catch-up check (not 30s sweep)
        await sleep(600);
        check("late attachShadow discovered, styled, and masked via post-load catch-up",
            !!getInjectedStyle(sr) &&
            findMaskSpans(sr, d).length === 1 &&
            !sr.textContent.includes("late-shadow@example.com"));
        // Verify ShadowRoot MutationObserver is attached (subsequent mutation inside sr is masked)
        const p2 = d.createElement("p");
        p2.textContent = "later-mut@example.com";
        sr.appendChild(p2);
        await sleep(100);
        check("late attachShadow observer masks subsequent mutations inside ShadowRoot",
            findMaskSpans(sr, d).length === 2 &&
            !sr.textContent.includes("later-mut@example.com"));
        pg.dom.window.close();
    }

    // 55. Batch 2: giant text node (12,000 unique emails) zero-tail collapse & exact restore
    {
        const bigEmails = Array.from({ length: 12000 }, (_, i) => `u${i}@example.com`).join(" ");
        const pg = makePage(`<pre id="giant"></pre>`, {
            setupWindow: () => {},
        });
        await sleep(60);
        const d = pg.window.document;
        const pre = d.getElementById("giant");
        pre.textContent = bigEmails;
        await sleep(250);
        const spans = findMaskSpans(pre, d);
        const txt = pre.textContent;
        const st = send(pg, { type: "leakveil:getState" });
        check("giant 12,000-email node: collapsed to 1 span with ZERO tail exposure",
            spans.length === 1 &&
            !txt.includes("u0@example.com") &&
            !txt.includes("u9999@example.com") &&
            !txt.includes("u10000@example.com") &&
            !txt.includes("u11999@example.com") &&
            st?.masked === 12000);
        await changeSettings(pg, settingsOf(profile({ enabled: false })));
        check("giant 12,000-email node: disable restores full exact original text",
            pre.textContent === bigEmails && findMaskSpans(pre, d).length === 0);
        pg.dom.window.close();
    }

    // 56. Batch 2: pixelate canvas cap (MAX_PIXELATE_CANVASES = 300) fails closed to solid
    {
        const manyP = Array.from({ length: 320 }, (_, i) => `<p>cap${i}@example.com</p>`).join("");
        const rafCallbacks = [];
        const pg = makePage(manyP, {
            settings: settingsOf(profile({ mode: "pixelate" })),
            setupWindow: (win) => {
                win.requestAnimationFrame = (cb) => {
                    rafCallbacks.push(cb);
                    return rafCallbacks.length;
                };
                win.cancelAnimationFrame = () => {};
                win.HTMLCanvasElement.prototype.getContext = function (type) {
                    if (type !== "2d") return null;
                    return {
                        font: "", fillStyle: "#000", direction: "ltr", textAlign: "start",
                        textBaseline: "alphabetic", imageSmoothingEnabled: true,
                        measureText: (t) => ({ width: (t || "").length * 8 }),
                        fillRect: () => {}, fillText: () => {}, clearRect: () => {}, drawImage: () => {},
                    };
                };
            },
        });
        for (let iter = 0; iter < 50 && (rafCallbacks.length > 0 || findMaskSpans(pg.window.document).length < 320); iter++) {
            while (rafCallbacks.length) {
                const cb = rafCallbacks.shift();
                cb(16);
            }
            await sleep(20);
        }
        while (rafCallbacks.length) {
            const cb = rafCallbacks.shift();
            cb(16);
        }
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const spans = findMaskSpans(d);
        const canvasSpans = spans.filter((s) => s.classList.contains(cls.pixelate) && s.querySelector("canvas"));
        const solidSpans = spans.filter((s) => s.classList.contains(cls.solid) && !s.querySelector("canvas"));
        check("pixelate canvas cap (320 secrets): <= 300 canvases created, remainder fail closed to solid, 0 cleartext leaked",
            spans.length === 320 &&
            canvasSpans.length === 300 &&
            solidSpans.length === 20 &&
            !d.body.textContent.includes("@example.com"));
        pg.dom.window.close();
    }

    // 57. Batch 3: panic overlay aria-label, focus trap, and focus restoration
    {
        const pg = makePage(`<button id="behindA" type="button">A</button><button id="behindB" type="button">B</button>`);
        await sleep(60);
        const d = pg.window.document;
        const btnA = d.getElementById("behindA");
        btnA.focus();
        check("panic a11y setup: #behindA focused before panic", d.activeElement === btnA);
        send(pg, { type: "leakveil:panic", state: true });
        const ov = findPanicOverlay(d);
        check("panic a11y: overlay has accessible aria-label, role=dialog, aria-modal=true, tabIndex=-1, and receives focus",
            !!ov &&
            ov.getAttribute("aria-label") === "LeakVeil panic screen cover. Click or press Ctrl+Shift+X to dismiss." &&
            ov.getAttribute("role") === "dialog" &&
            ov.getAttribute("aria-modal") === "true" &&
            ov.tabIndex === -1 &&
            d.activeElement === ov);
        const tabEv = trusted(new pg.window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
        d.dispatchEvent(tabEv);
        const shiftTabEv = trusted(new pg.window.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
        d.dispatchEvent(shiftTabEv);
        check("panic focus trap: Tab and Shift+Tab prevented and focus stays on overlay",
            tabEv.defaultPrevented === true &&
            shiftTabEv.defaultPrevented === true &&
            d.activeElement === ov);
        send(pg, { type: "leakveil:panic", state: false });
        check("panic dismiss: restores focus to underlying #behindA button",
            !findPanicOverlay(d) && d.activeElement === btnA);
        pg.dom.window.close();
    }

    // 58. v1.0.2: readonly/disabled input aria-hidden AXTree protection + focus blur
    {
        const pg = makePage(
            `<input id="roA" readonly value="ro@example.com" />` +
            `<input id="roPrev" readonly aria-hidden="false" value="prev@example.com" />` +
            `<input id="disA" disabled value="${FAKE_STRIPE_KEY}" />` +
            `<textarea id="taA" readonly>ta@example.com</textarea>`,
            {
                setupWindow: (win) => {
                    win.document.getElementById("roA")?.focus();
                },
            },
        );
        await sleep(100);
        const d = pg.window.document;
        const roA = d.getElementById("roA");
        const roPrev = d.getElementById("roPrev");
        const disA = d.getElementById("disA");
        const taA = d.getElementById("taA");
        check("N1 a11y: readonly/disabled inputs & textarea get aria-hidden='true' while .value stays intact",
            roA.getAttribute("aria-hidden") === "true" && roA.value === "ro@example.com" &&
            roPrev.getAttribute("aria-hidden") === "true" &&
            disA.getAttribute("aria-hidden") === "true" && disA.value === FAKE_STRIPE_KEY &&
            taA.getAttribute("aria-hidden") === "true" && taA.value === "ta@example.com" &&
            d.activeElement !== roA);

        // Tampering aria-hidden gets re-asserted
        roA.removeAttribute("aria-hidden");
        await sleep(50);
        check("N1 a11y: removing aria-hidden on masked input is re-asserted",
            roA.getAttribute("aria-hidden") === "true");

        // Alt+Click peek restores prior aria-hidden; Esc re-applies aria-hidden='true'
        roPrev.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        check("N1 a11y: Alt+Click peek restores prior aria-hidden='false'",
            roPrev.getAttribute("aria-hidden") === "false");
        d.dispatchEvent(trusted(new pg.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
        await sleep(30);
        check("N1 a11y: Escape re-applies aria-hidden='true'",
            roPrev.getAttribute("aria-hidden") === "true");

        // Disabling restores prior aria-hidden cleanly
        await changeSettings(pg, settingsOf(profile({ enabled: false })));
        check("N1 a11y: disable removes added aria-hidden and restores prior aria-hidden='false'",
            !roA.hasAttribute("aria-hidden") &&
            roPrev.getAttribute("aria-hidden") === "false" &&
            !disA.hasAttribute("aria-hidden") &&
            !taA.hasAttribute("aria-hidden"));
        pg.dom.window.close();
    }

    // 59. v1.0.2: MutationObserver fight circuit-breaker (>5 re-masks in 1s -> 5s cooldown)
    {
        const pg = makePage(`<p id="fightP">fight@example.com</p>`);
        await sleep(80);
        const d = pg.window.document;
        const p = d.getElementById("fightP");
        let restores = 0;
        const pageMo = new pg.window.MutationObserver(() => {
            if (p.textContent !== "fight@example.com") {
                restores++;
                p.textContent = "fight@example.com";
            }
        });
        pageMo.observe(p, { childList: true, subtree: true, characterData: true });
        p.textContent = "fight@example.com";
        await sleep(120);
        pageMo.disconnect();
        check("MO circuit-breaker: trips cooldown after <= 6 fights instead of looping endlessly",
            restores >= 5 && restores <= 8);
        pg.dom.window.close();
    }

    // 60. v1.0.2: bootVeil holds while multi-chunk scan is in progress and lifts fail-open at 250ms
    {
        const manyP = Array.from({ length: 60 }, (_, i) => `<p>b${i}@example.com</p>`).join("");
        let nowTick = 0;
        const pg = makePage(manyP, {
            setupWindow: (win) => {
                win.performance.now = () => nowTick;
                const origCTW = win.document.createTreeWalker.bind(win.document);
                win.document.createTreeWalker = (...args) => {
                    const tw = origCTW(...args);
                    let steps = 0;
                    const origNext = tw.nextNode.bind(tw);
                    tw.nextNode = () => {
                        steps++;
                        if (steps > 40) nowTick += 5;
                        return origNext();
                    };
                    return tw;
                };
            },
        });
        const d = pg.window.document;
        check("bootVeil hold: active immediately at document_start",
            d.documentElement.style.getPropertyValue("opacity") === "0");
        await sleep(320);
        check("bootVeil hold: lifts cleanly by 250ms watchdog / scan completion and masks all 60 secrets",
            d.documentElement.style.getPropertyValue("opacity") === "" &&
            findMaskSpans(d).length === 60 &&
            !d.body.textContent.includes("@example.com"));
        pg.dom.window.close();
    }

    // 61. v1.0.2: fast 1500ms late attachShadow sweep & clean interval stop on pause/disable
    {
        const intervals = [];
        const cleared = [];
        let nextIntId = 100;
        const pg = makePage(`<div id="late1500"></div>`, {
            setupWindow: (win) => {
                Object.defineProperty(win.document, "hidden", { value: false, configurable: true });
                win.setInterval = (fn, ms) => {
                    const id = ++nextIntId;
                    intervals.push({ id, fn, ms });
                    return id;
                };
                win.clearInterval = (id) => { cleared.push(id); };
            },
        });
        await sleep(80);
        const sweep1500 = intervals.find((x) => x.ms === 1500);
        check("shadow sweep: 1500ms sweep registered while enabled", !!sweep1500);
        const sr = pg.window.document.getElementById("late1500").attachShadow({ mode: "open" });
        const sp = pg.window.document.createElement("p");
        sp.textContent = "late1500@example.com";
        sr.appendChild(sp);
        sweep1500.fn();
        await sleep(40);
        check("shadow sweep: 1500ms sweep discovers, styles, and masks late ShadowRoot",
            !!getInjectedStyle(sr) &&
            findMaskSpans(sr, pg.window.document).length === 1 &&
            !sr.textContent.includes("late1500@example.com"));
        await changeSettings(pg, settingsOf(profile({ enabled: false })));
        check("shadow sweep: 1500ms interval cleared when disabled",
            cleared.includes(sweep1500.id));
        pg.dom.window.close();
    }

    // 62. v1.0.2: <select>/<option> redaction preserves .value across solid/blur/fake and restores on disable
    {
        const pg = makePage(
            `<select id="sNoVal"><option id="oNoVal" selected>sel@example.com</option><option id="oPlain">Normal label</option></select>` +
            `<select id="sWithVal"><option id="oWithVal" value="id-42" selected>Call +44 7700 900123</option></select>`,
            { settings: settingsOf(profile({ mode: "solid" })) },
        );
        await sleep(80);
        const d = pg.window.document;
        const sNoVal = d.getElementById("sNoVal");
        const oNoVal = d.getElementById("oNoVal");
        const oWithVal = d.getElementById("oWithVal");
        check("select/option solid: redacts option text, keeps outerHTML secret-free, preserves explicit .value & plain option",
            !oNoVal.textContent.includes("sel@example.com") &&
            /^•+$/.test(oNoVal.textContent) &&
            !oNoVal.hasAttribute("value") &&
            !sNoVal.outerHTML.includes("sel@example.com") &&
            d.getElementById("oPlain").textContent === "Normal label" &&
            oWithVal.textContent.startsWith("Call •") &&
            !oWithVal.textContent.includes("7700") &&
            d.getElementById("sWithVal").value === "id-42");

        await changeSettings(pg, settingsOf(profile({ mode: "blur" })));
        check("select/option blur: replaces matched option text with x placeholders and keeps outerHTML secret-free",
            /^x+$/.test(oNoVal.textContent) &&
            !oNoVal.textContent.includes("sel@example.com") &&
            !sNoVal.outerHTML.includes("sel@example.com"));

        await changeSettings(pg, settingsOf(profile({ mode: "fake" })));
        check("select/option fake: replaces matched option text with fake placeholder, keeps outerHTML secret-free & preserves explicit .value",
            /^user\d+@example\.com$/.test(oNoVal.textContent) &&
            !oNoVal.hasAttribute("value") &&
            !sNoVal.outerHTML.includes("sel@example.com") &&
            d.getElementById("sWithVal").value === "id-42" &&
            oWithVal.textContent.includes("+1 555"));

        await changeSettings(pg, settingsOf(profile({ enabled: false })));
        check("select/option disable: restores original text and .value cleanly without leaving value attr",
            oNoVal.textContent === "sel@example.com" &&
            sNoVal.value === "sel@example.com" &&
            !oNoVal.hasAttribute("value") &&
            oWithVal.textContent === "Call +44 7700 900123" &&
            oWithVal.getAttribute("value") === "id-42");
        pg.dom.window.close();
    }

    // 63. v1.0.2: Unicode DOM masking (soft hyphen, NFC/NFD local parts, bidi isolates)
    {
        const pg = makePage(
            `<p id="uSoft">john.doe@exam\u00ADple.com</p>` +
            `<p id="uNfc">j\u00F6hn@example.com</p>` +
            `<p id="uNfd1">jo\u0308hn@example.com</p>` +
            `<p id="uNfd2">joh\u0308n@example.com</p>` +
            `<p id="uBidi">x\u2066john.doe@example.com\u2069y</p>`,
        );
        await sleep(80);
        const d = pg.window.document;
        check("Unicode DOM: soft hyphen, NFC, and NFD emails fully masked with 0 prefix leak",
            findMaskSpans(d.getElementById("uSoft"), d).length === 1 &&
            !/[a-z@]/i.test(d.getElementById("uSoft").textContent) &&
            findMaskSpans(d.getElementById("uNfc"), d).length === 1 &&
            !/j|ö|@/i.test(d.getElementById("uNfc").textContent) &&
            findMaskSpans(d.getElementById("uNfd1"), d).length === 1 &&
            !/j|o|@/i.test(d.getElementById("uNfd1").textContent) &&
            findMaskSpans(d.getElementById("uNfd2"), d).length === 1 &&
            !/j|o|h|@/i.test(d.getElementById("uNfd2").textContent));
        check("Unicode DOM: bidi isolates leave surrounding x and y unmasked outside 20-dot span",
            d.getElementById("uBidi").textContent === `x\u2066${"•".repeat(20)}\u2069y` &&
            findMaskSpans(d.getElementById("uBidi"), d).length === 1);
        pg.dom.window.close();
    }

    // 64. v1.0.2: Alt+Click peek 10s auto-timeout & click-away re-hide
    {
        const timeouts = [];
        const clearedTids = [];
        let nextTid = 5000;
        const pg = makePage(`<p id="pkTarget">peek10@example.com</p><button id="outsideBtn" type="button">Out</button>`, {
            setupWindow: (win) => {
                const origST = win.setTimeout;
                const origCT = win.clearTimeout;
                win.setTimeout = (fn, ms, ...args) => {
                    if (ms === 10000) {
                        const id = ++nextTid;
                        timeouts.push({ id, fn, ms });
                        return id;
                    }
                    return origST(fn, ms, ...args);
                };
                win.clearTimeout = (id) => {
                    if (id >= 5000) clearedTids.push(id);
                    return origCT(id);
                };
            },
        });
        await sleep(80);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const sp = findMaskSpans(d.getElementById("pkTarget"), d)[0];
        const outBtn = d.getElementById("outsideBtn");

        // Peek -> click inside revealed span stays revealed -> click outside re-hides & clears timer
        sp.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        check("peek click-away setup: revealed & 10s timer scheduled",
            !sp.classList.contains(cls.mask) && sp.textContent === "peek10@example.com" && timeouts.length === 1);
        sp.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: false })));
        check("peek click-inside: normal click inside revealed span keeps it revealed",
            !sp.classList.contains(cls.mask) && sp.textContent === "peek10@example.com");
        outBtn.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: false })));
        check("peek click-away: clicking outside re-hides peeked span and clears 10s timer",
            sp.classList.contains(cls.mask) && !sp.textContent.includes("peek10@example.com") && clearedTids.includes(timeouts[0].id));

        // Re-peek and trigger 10s timeout callback directly -> auto-re-hides
        sp.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        check("peek 10s timeout setup: revealed & 2nd 10s timer scheduled",
            !sp.classList.contains(cls.mask) && timeouts.length === 2);
        timeouts[1].fn();
        check("peek 10s timeout: auto-re-hides revealed span",
            sp.classList.contains(cls.mask) && !sp.textContent.includes("peek10@example.com"));
        pg.dom.window.close();
    }

    // 65. v1.0.2: countLiveMasks avoids double-counting attribute + inner text mask on same element
    {
        const pg = makePage(
            `<p id="bothP" title="a@b.com">a@b.com</p>` +
            `<a id="bothA" href="mailto:c@d.com" title="c@d.com">c@d.com</a>` +
            `<img id="attrOnly" alt="e@f.com" />`,
        );
        await sleep(80);
        const st = send(pg, { type: "leakveil:getState" });
        check("countLiveMasks: 2 combined text+attr elements + 1 attr-only element = 3 (no double-count)",
            st?.masked === 3);
        pg.dom.window.close();
    }

    // 66. v1.0.2 polish: savedInputType round-trip (Ctrl+F/PDF protection) & @media print CSS
    {
        const pg = makePage(
            `<input id="roNoType" readonly value="a@example.com" />` +
            `<input id="roEmail" type="email" readonly value="b@example.com" />` +
            `<input id="disUrl" type="url" disabled value="https://app.example.com/key=${FAKE_STRIPE_KEY}" />` +
            `<textarea id="taPrint" readonly>c@example.com</textarea>`,
        );
        await sleep(100);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const roNoType = d.getElementById("roNoType");
        const roEmail = d.getElementById("roEmail");
        const disUrl = d.getElementById("disUrl");
        const taPrint = d.getElementById("taPrint");
        const styleEl = getInjectedStyle(d);
        check("savedInputType: text/email/url readonly+disabled inputs become type=password with .value untouched",
            roNoType.type === "password" && roNoType.value === "a@example.com" &&
            roEmail.type === "password" && roEmail.value === "b@example.com" &&
            disUrl.type === "password" && disUrl.value === `https://app.example.com/key=${FAKE_STRIPE_KEY}`);
        check("@media print: injected CSS hides masked inputs & textareas during print",
            !!styleEl &&
            /@media\s+print\s*\{[\s\S]*visibility:\s*hidden\s*!important/.test(styleEl.textContent) &&
            styleEl.textContent.includes(`input.${cls.mask}, textarea.${cls.mask}`));

        // Alt+Click peek restores original type, Escape re-applies type=password
        roNoType.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        roEmail.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        check("savedInputType: Alt+Click peek restores original type attribute",
            !roNoType.hasAttribute("type") && roNoType.type === "text" &&
            roEmail.getAttribute("type") === "email");
        d.dispatchEvent(trusted(new pg.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
        await sleep(30);
        check("savedInputType: Escape re-applies type=password",
            roNoType.type === "password" && roEmail.type === "password");

        // Disable restores original type attributes cleanly
        await changeSettings(pg, settingsOf(profile({ enabled: false })));
        check("savedInputType: disable restores original type attrs cleanly",
            !roNoType.hasAttribute("type") && roNoType.type === "text" &&
            roEmail.getAttribute("type") === "email" &&
            disUrl.getAttribute("type") === "url" &&
            !taPrint.classList.contains(cls.mask));

        // Re-enable -> fail-closed teardown leaves type=password in place
        await changeSettings(pg, settingsOf(profile({ enabled: true })));
        check("savedInputType: re-enable re-applies type=password",
            roNoType.type === "password" && roEmail.type === "password" && disUrl.type === "password");
        pg.window.chrome.runtime.id = undefined;
        const mut = d.createElement("p");
        mut.textContent = "trig@example.com";
        d.body.appendChild(mut);
        await sleep(40);
        check("savedInputType: fail-closed teardown keeps type=password in place",
            roNoType.type === "password" && roEmail.type === "password" && disUrl.type === "password");
        pg.dom.window.close();
    }

    // 67. v1.0.2 polish: circuit-breaker post-cooldown recovery (transient) & hostile cap (2nd trip)
    {
        let nowTick = 1000;
        const recoveryTimers = [];
        const clearedRecoveryIds = [];
        let nextRecTid = 8000;
        const pg = makePage(`<p id="trP">tr@example.com</p><p id="hoP">ho@example.com</p>`, {
            setupWindow: (win) => {
                win.performance.now = () => nowTick;
                const origST = win.setTimeout;
                const origCT = win.clearTimeout;
                win.setTimeout = (fn, ms, ...args) => {
                    if (ms === 5100) {
                        const id = ++nextRecTid;
                        recoveryTimers.push({ id, fn, ms, cleared: false });
                        return id;
                    }
                    return origST(fn, ms, ...args);
                };
                win.clearTimeout = (id) => {
                    if (id >= 8000) {
                        clearedRecoveryIds.push(id);
                        const rec = recoveryTimers.find((r) => r.id === id);
                        if (rec) rec.cleared = true;
                    }
                    return origCT(id);
                };
            },
        });
        await sleep(80);
        const d = pg.window.document;
        const trP = d.getElementById("trP");
        const hoP = d.getElementById("hoP");

        // (a) Transient burst: revert 6 times, stop page MO, fire 5100ms recovery -> re-masks cleanly
        let trRestores = 0;
        const trMo = new pg.window.MutationObserver(() => {
            if (trP.textContent !== "tr@example.com") {
                trRestores++;
                trP.textContent = "tr@example.com";
            }
        });
        trMo.observe(trP, { childList: true, subtree: true, characterData: true });
        trP.textContent = "tr@example.com";
        await sleep(80);
        trMo.disconnect();
        check("circuit-breaker transient: trips cooldown and schedules 1 recovery timer (5100ms)",
            trRestores >= 5 && trRestores <= 8 && recoveryTimers.length === 1 && !recoveryTimers[0].cleared);
        nowTick += 5100;
        recoveryTimers[0].fn();
        await sleep(40);
        check("circuit-breaker transient: recovery timer re-masks element after cooldown",
            findMaskSpans(trP, d).length === 1 && !trP.textContent.includes("tr@example.com"));

        // Advancing beyond 1s resets trips = 0 so a later transient burst can still recover
        nowTick += 1200;
        let trRestores2 = 0;
        const trMo2 = new pg.window.MutationObserver(() => {
            if (trP.textContent !== "tr@example.com") {
                trRestores2++;
                trP.textContent = "tr@example.com";
            }
        });
        trMo2.observe(trP, { childList: true, subtree: true, characterData: true });
        trP.textContent = "tr@example.com";
        await sleep(80);
        trMo2.disconnect();
        check("circuit-breaker transient: recovered element resets trips and recovers again on later burst",
            trRestores2 >= 5 && recoveryTimers.length === 2);
        nowTick += 5100;
        recoveryTimers[1].fn();
        await sleep(40);
        check("circuit-breaker transient: 2nd burst re-masked after cooldown",
            findMaskSpans(trP, d).length === 1 && !trP.textContent.includes("tr@example.com"));

        // (b) Hostile reverter: Trip #1 schedules recovery -> Trip #2 caps element with 0 further retries
        let hoRestores = 0;
        const hoMo = new pg.window.MutationObserver(() => {
            if (hoP.textContent !== "ho@example.com") {
                hoRestores++;
                hoP.textContent = "ho@example.com";
            }
        });
        hoMo.observe(hoP, { childList: true, subtree: true, characterData: true });
        hoP.textContent = "ho@example.com";
        await sleep(80);
        const timersAfterTrip1 = recoveryTimers.length;
        const restoresAfterTrip1 = hoRestores;
        check("circuit-breaker hostile: Trip #1 schedules 1 recovery timer",
            timersAfterTrip1 === 3 && restoresAfterTrip1 >= 5);
        nowTick += 5100;
        recoveryTimers[2].fn();
        await sleep(80);
        hoMo.disconnect();
        check("circuit-breaker hostile: Trip #2 caps element without scheduling further recovery timers",
            recoveryTimers.length === 3 && hoRestores > restoresAfterTrip1 && hoRestores <= restoresAfterTrip1 + 8);
        pg.dom.window.close();
    }

    // 68. v1.0.2 polish: adaptive bootVeil extends past 250ms up to 600ms while activeScanJobs drain
    {
        const manyP = Array.from({ length: 60 }, (_, i) => `<p>av${i}@example.com</p>`).join("");
        let nowTick = 0;
        const scheduledVeilTimers = [];
        const heldWorkCallbacks = [];
        let nextVeilTid = 9000;
        const pg = makePage(manyP, {
            setupWindow: (win) => {
                win.performance.now = () => nowTick;
                const origST = win.setTimeout;
                const origCT = win.clearTimeout;
                win.setTimeout = (fn, ms, ...args) => {
                    if (ms === 250 || ms === 100) {
                        const id = ++nextVeilTid;
                        scheduledVeilTimers.push({ id, fn, ms, cleared: false });
                        return id;
                    }
                    return origST(fn, ms, ...args);
                };
                win.clearTimeout = (id) => {
                    if (id >= 9000) {
                        const rec = scheduledVeilTimers.find((t) => t.id === id);
                        if (rec) rec.cleared = true;
                    }
                    return origCT(id);
                };
                // Hold MessageChannel work frames so activeScanJobs stays non-empty at 250ms
                win.MessageChannel = class {
                    constructor() {
                        const p1 = { onmessage: null, close() {} };
                        const p2 = { postMessage() { if (p1.onmessage) heldWorkCallbacks.push(p1.onmessage); }, close() {} };
                        this.port1 = p1;
                        this.port2 = p2;
                    }
                };
                const origCTW = win.document.createTreeWalker.bind(win.document);
                win.document.createTreeWalker = (...args) => {
                    const tw = origCTW(...args);
                    let steps = 0;
                    const origNext = tw.nextNode.bind(tw);
                    tw.nextNode = () => {
                        steps++;
                        if (steps > 10) nowTick += 25;
                        return origNext();
                    };
                    return tw;
                };
            },
        });
        const d = pg.window.document;
        // Let init finish initial chunk so activeScanJobs is non-empty and initial 250ms timer is armed
        await sleep(30);
        // Simulate 250ms firing while activeScanJobs still has work -> should extend, not lift!
        nowTick = 260;
        const t250 = scheduledVeilTimers.find((t) => t.ms === 250);
        if (t250) t250.fn();
        check("adaptive bootVeil: extends past 250ms when activeScanJobs still draining",
            !!t250 &&
            heldWorkCallbacks.length > 0 &&
            d.documentElement.style.getPropertyValue("opacity") === "0" &&
            scheduledVeilTimers.some((t) => t.ms === 100));
        // Simulate hard cap at 600ms -> lifts fail-open
        nowTick = 605;
        const tExt = scheduledVeilTimers.find((t) => t.ms === 100);
        if (tExt) tExt.fn();
        check("adaptive bootVeil: lifts fail-open at 600ms hard cap",
            d.documentElement.style.getPropertyValue("opacity") === "");
        while (heldWorkCallbacks.length) heldWorkCallbacks.shift()();
        await sleep(50);
        pg.dom.window.close();
    }

    // 69. v1.0.2 polish: beforeprint immediately re-hides Alt+Click peeked span & readonly input
    {
        const pg = makePage(
            `<p id="bpP">bp@example.com</p><input id="bpIn" readonly value="bpin@example.com" />`,
        );
        await sleep(80);
        const d = pg.window.document;
        const cls = getSessionClasses(d);
        const sp = findMaskSpans(d.getElementById("bpP"), d)[0];
        const bpIn = d.getElementById("bpIn");
        sp.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        bpIn.dispatchEvent(trusted(new pg.window.MouseEvent("click", { bubbles: true, cancelable: true, altKey: true })));
        check("beforeprint setup: span and readonly input are peeked before print",
            !sp.classList.contains(cls.mask) && sp.textContent === "bp@example.com" &&
            !bpIn.classList.contains(cls.mask) && bpIn.type === "text");
        pg.window.dispatchEvent(new pg.window.Event("beforeprint"));
        check("beforeprint: immediately re-hides peeked span and readonly input",
            sp.classList.contains(cls.mask) &&
            !sp.textContent.includes("bp@example.com") &&
            bpIn.classList.contains(cls.mask) &&
            bpIn.type === "password" &&
            bpIn.getAttribute("aria-hidden") === "true");
        pg.dom.window.close();
    }

    console.log(`\n${passed} passed, ${failed} failed`);
    if (failed) { console.error("Failures:", failures.join(" | ")); process.exit(1); }
    process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });

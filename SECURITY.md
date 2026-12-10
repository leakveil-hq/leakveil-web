# Security Policy — LeakVeil Web

## Security Model & Masking Modes (`v1.0.0`)

LeakVeil Web (`v1.0.0`) provides local-only, best-effort visual privacy masking for cooperative web pages during screen sharing and screen recording. The default masking mode in `v1.0.0` is **`Blur (visual)`** (`blur`).

| Masking Mode | Classification | Behavior (`v1.0.0`) |
| --- | --- | --- |
| **Solid cover (recommended)** (`solid`) | **Strongest visual cover (CSS)** | DOM/CSS visual cover: applies an opaque surface, forces `-webkit-text-fill-color: transparent !important`, sets `forced-color-adjust: none !important`, and blocks drag-selection (`user-select: none !important`). The underlying matched text remains in the page DOM, so `Ctrl+F`, accessibility trees, DOM inspection, and some print/PDF or programmatic copy paths can still access it. |
| **Blur (visual)** (`blur`) *(default)* | **Visual presentation-only (CSS)** | DOM/CSS visual cover: applies a CSS `blur()` filter over matched spans/elements. The underlying matched text remains in the page DOM, so `Ctrl+F`, accessibility trees, DOM inspection, copy/paste, and PDF export can still access it. |
| **Pixelate (visual)** (`pixelate`) | **Visual presentation-only (DOM text replaced)** | Replaces matched text spans with an inline pixelated `<canvas>` (temporarily applying `Solid cover` CSS before `requestAnimationFrame` rasterization, and failing closed to `Solid cover` if Canvas 2D is unavailable, text is multiline, or canvas dimensions exceed limits). Read-only `<input>` and `<textarea>` fields use CSS styling (`blur`) without mutating `.value`. |
| **Fake text** (`fake`) | **Neutral visual placeholder (DOM text replaced)** | Replaces displayed DOM text with neutral placeholders using **per-frame sequential counters** (for email, phone, and IP) backed by a per-frame in-memory 2,000-entry LRU cache (e.g., `user1@example.com`, `+1 555 010 ****`, `192.0.2.*`, RFC 3849 `2001:db8::*`, `0000 0000 0000 0000`; recognized API keys retain their prefix with remaining length masked as `x`, other `apiKey` matches use `••••••••••••`, and custom words use `█` blocks). Placeholders are **not** cryptographically deterministic across reloads or frames; the cache clears on disable, site pause, mode change, profile switch, or reload. Original matched values are held in extension-isolated tab memory (`WeakMap`) to support `Alt+Click` reveal and mode switching; read-only `<input>` and `<textarea>` fields use CSS styling (`blur`) without mutating `.value`. |

## Threat Boundaries & Architecture

- **Cooperative Pages Only:** Websites own their own DOM and stylesheets. A hostile or adversarial page can rewrite its own DOM, render secrets inside `<canvas>`, WebGL, images, or closed Shadow DOM, or strip visual styles. LeakVeil Web is designed to prevent accidental shoulder-surfing and screen-recording leaks on normal pages—not to act as a security sandbox against malicious web applications.
- **`about:` Pages & Restricted Origins:** Top-level `about:` pages (such as `about:blank`) do not match `http://*/*` or `https://*/*` and are **not** scripted. Setting `match_about_blank: true` covers `about:blank` and `about:srcdoc` child subframes that inherit an `http://` or `https://` origin. Browsers also block content scripts on internal pages (`chrome://`, `edge://`, `brave://`), extension settings pages, Chrome Web Store, and Microsoft Edge Add-ons; the toolbar popup automatically disables page-action controls on restricted or non-maskable tabs.
- **Cross-Origin Iframes & Extension Storage:** Content scripts execute in `http(s)` frames (`all_frames: true`) within standard browser origin boundaries. In Manifest V3, extension local storage (`storage.local`) is **scoped per extension (not per website origin)**—all frames running the extension's content script share access to extension local storage, and settings (`customWords`, `pausedHosts`, saved click-to-blur selectors) are stored locally without additional encryption. For click-to-blur persistence, `background.js` enforces sender origin binding (`sender.origin` / `sender.url`) on click-to-blur messages (`leakveil:rememberClickblur`, `leakveil:clearOriginClickblur`), validates caps (512-char selector, 200 selectors per origin, 500 origins), and serializes honest-path writes, and `content.js` never bypasses `{ ok: false }` rejections from `background.js`.
- **Pre-Paint Masking & Large-Page Budgets:** `content.css` and `content.js` run at `run_at: "document_start"` with a single batched local storage read and a fail-open **`250 ms` boot veil** (`html.leakveil-boot-veil`, auto-lifted as soon as initial scanning finishes or at `250 ms` so pages never stay blank if storage stalls). Dynamic DOM mutations apply pre-paint masking synchronously within a **`12 ms` per-pass budget** and defer remaining work on very large pages (`16 ms` overflow continuation) to keep the browser responsive. In `pixelate` mode, deferred scans apply fail-closed `solid` styling immediately before `requestAnimationFrame` Canvas 2D rasterization. If storage reads exceed `250 ms`, if a very large DOM overflows the `12 ms` pass, or when switching tabs/windows with unmasked content already painted, use the all-frame top-layer Panic overlay (`Ctrl+Shift+X` / `Command+Shift+X`, `popover="manual"` covering modal `<dialog>` elements).

## Known Limitations (`v1.0.0`)

- **Editable inputs & rich-text editors:** Editable `<input>`, `<textarea>`, and `contenteditable` editors (e.g., Gmail compose, Notion, Slack) are intentionally skipped to avoid breaking typing, IME input, and cursor/selection state.
- **Opaque & restricted surfaces:** Closed Shadow DOM (`mode: "closed"`), `<canvas>`/WebGL text, images, SVG text, and browser-restricted pages (`chrome://`, `edge://`, `brave://`, Chrome Web Store, Microsoft Edge Add-ons, extension settings pages, and top-level `about:` pages) cannot be masked.
- **HTML attributes & browser chrome:** HTML attributes (`title`, `alt`, `placeholder`, `aria-label`, `mailto:` `href` hover previews) and the browser tab `<title>` are not masked in `v1.0.0`.
- **DOM-level visibility in CSS modes:** Because `Blur (visual)` and `Solid cover (recommended)` keep matched text in the DOM, only visual presentation is obscured; choose `Fake text` or `Pixelate (visual)` when you also want displayed DOM text nodes replaced.

## Self-Verification Guide (Zero-Network & Reproducible Build)

You can independently verify that the shipped package makes zero network calls and matches the source code:

1. **Static Permission & Zero-Network Audit (no dependencies required):**
   ```sh
   node tests/manifest.test.mjs
   ```
   Confirms `manifest.json` requests only `storage` and `contextMenus` (`0` `tabs`, `0` `host_permissions`), zero `externally_connectable` origins, zero unsafe DOM/exec sinks (`.innerHTML`, `eval`, etc.), and zero network APIs (`fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `navigator.sendBeacon`, or external `http(s)://` URLs) across all shipped files.

2. **Live DevTools Network Inspection:**
   - Open `chrome://extensions` or `edge://extensions`, enable **Developer mode**, load `dist/store` (or inspect the installed extension), and open DevTools **Network** tabs for the service worker (`background.js`), the popup (`popup.html`), Settings (`options.html`), and a test page.
   - Verify **0** external network requests originate from the extension (only local extension-origin assets).

3. **Reproducible Build & SHA-256 Verification:**
   ```sh
   npm run package
   ```
   The packaging script writes fixed DOS timestamps and includes strictly the 11 allowlisted runtime files (`manifest.json`, `background.js`, `content.css`, `content.js`, `popup.html`, `popup.js`, `options.html`, `options.js`, and the 3 PNG icons). Because `zlib` deflate output can vary across Node.js versions, verify the release artifact either by:
   - Comparing the SHA-256 checksum of `dist/LeakVeil-Web-v1.0.0-store.zip` (using `Get-FileHash -Algorithm SHA256 dist/LeakVeil-Web-v1.0.0-store.zip` on Windows or `sha256sum dist/LeakVeil-Web-v1.0.0-store.zip` on Linux/macOS) using the **same Node.js version** documented with the release artifact, **or**
   - Extracting the published ZIP and comparing all 11 files byte-for-byte against `dist/store/` (or the repository source files).

## Reporting Vulnerabilities

Please report security issues privately via **GitHub Security Advisories** at [github.com/leakveil-hq/leakveil-web/security/advisories](https://github.com/leakveil-hq/leakveil-web/security/advisories) rather than opening a public issue. Include reproduction steps, affected browser/OS version, and impact assessment.

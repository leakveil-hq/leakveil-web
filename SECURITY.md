# Security Policy — LeakVeil Web

## Security Model & Masking Modes (`v1.0.1`)

LeakVeil Web (`v1.0.1`) provides local-only, best-effort privacy masking for cooperative web pages during screen sharing and screen recording. The default masking mode in `v1.0.1` is **`Solid cover`** (`solid`), and **all four masking modes replace matched DOM text nodes** while keeping original strings strictly in extension-isolated tab memory (`WeakMap`).

| Masking Mode | Classification | Behavior (`v1.0.1`) |
| --- | --- | --- |
| **Solid cover** (`solid`) *(default)* | **Strongest cover (DOM text replaced + CSS)** | Replaces matched DOM text nodes with neutral `•` placeholders (preserving length), applies an opaque CSS surface, forces `-webkit-text-fill-color: transparent !important`, sets `forced-color-adjust: none !important`, and blocks drag-selection (`user-select: none !important`). `Ctrl+F`, clipboard copy, PDF export, and accessibility trees see only neutral placeholders; `readonly` and `disabled` `<input>`/`<textarea>` fields use CSS masking without mutating `.value`. |
| **Blur (visual)** (`blur`) | **Visual blur + DOM text replaced** | Replaces matched DOM text nodes with neutral `x` placeholders and applies a CSS `blur()` filter over matched spans/elements. `Ctrl+F`, clipboard copy, PDF export, and accessibility trees see only neutral placeholders; `readonly` and `disabled` `<input>`/`<textarea>` fields use CSS masking without mutating `.value`. |
| **Pixelate (visual)** (`pixelate`) | **Pixelated canvas (DOM text replaced)** | Replaces matched text spans with an inline pixelated `<canvas>` (temporarily applying `Solid cover` CSS before `requestAnimationFrame` rasterization, and failing closed to `Solid cover` if Canvas 2D is unavailable, text is multiline, or canvas dimensions exceed limits). `readonly` and `disabled` `<input>`/`<textarea>` fields use CSS styling without mutating `.value`. |
| **Fake text** (`fake`) | **Neutral visual placeholder (DOM text replaced)** | Replaces displayed DOM text with neutral placeholders using **per-frame sequential counters** (for email, phone, and IP) backed by a per-frame in-memory 2,000-entry LRU cache (e.g., `user1@example.com`, `+1 555 010 ****`, `192.0.2.*`, RFC 3849 `2001:db8::*`, `0000 0000 0000 0000`; recognized API keys and JWTs retain their prefix/structure with masked payload characters, other `apiKey` matches use `••••••••••••`, and custom words use `█` blocks). Placeholders are **not** cryptographically deterministic across reloads or frames; the cache clears on disable, site pause, mode change, profile switch, or reload. Original matched values are held in extension-isolated tab memory (`WeakMap`) to support `Alt+Click` reveal and mode switching; `readonly` and `disabled` `<input>`/`<textarea>` fields use CSS styling without mutating `.value`. |

## Threat Boundaries & Architecture

- **Cooperative Pages Only:** Websites own their own DOM and stylesheets. A hostile or adversarial page can rewrite its own DOM, render secrets inside `<canvas>`, WebGL, images, or closed Shadow DOM, or strip visual styles. LeakVeil Web is designed to prevent accidental shoulder-surfing and screen-recording leaks on normal pages—not to act as a security sandbox against malicious web applications.
- **`about:` Pages & Restricted Origins:** Top-level `about:` pages (such as `about:blank`) do not match `http://*/*` or `https://*/*` and are **not** scripted. Setting `match_about_blank: true` covers `about:blank` and `about:srcdoc` child subframes that inherit an `http://` or `https://` origin. Browsers also block content scripts on internal pages (`chrome://`, `edge://`, `brave://`), extension settings pages, Chrome Web Store, and Microsoft Edge Add-ons; the toolbar popup automatically disables page-action controls on restricted or non-maskable tabs.
- **Cross-Origin Iframes & Extension Storage:** Content scripts execute in `http(s)` frames (`all_frames: true`) within standard browser origin boundaries. In Manifest V3, extension local storage (`storage.local`) is **scoped per extension (not per website origin)**—all frames running the extension's content script share access to extension local storage, and settings (`customWords`, `pausedHosts`, saved click-to-blur selectors) are stored locally without additional encryption. For click-to-blur persistence, `background.js` enforces sender origin binding (`sender.origin` / `sender.url`) on click-to-blur messages (`leakveil:rememberClickblur`, `leakveil:clearOriginClickblur`), validates caps (512-char selector, 200 selectors per origin, 500 origins), and serializes honest-path writes, and `content.js` never bypasses `{ ok: false }` rejections from `background.js`.
- **Pre-Paint Masking, Anti-Spoofing & Large-Page Budgets:** `content.css` and `content.js` run at `run_at: "document_start"` with a single batched local storage read and a fail-open **`250 ms` boot veil** (inline `opacity: 0 !important`, auto-lifted as soon as initial scanning finishes or at `250 ms` so pages never stay blank if storage stalls). All injected class names, style IDs, and panic overlay IDs use randomized per-session tokens tracked in private `WeakSet`/`WeakMap` registries—writing zero static `data-leakveil` or `lv-mode-*` DOM beacons—and zombie scripts automatically tear down all listeners, masks, and styles if the extension reloads or updates. Dynamic DOM mutations apply pre-paint masking synchronously within a **`12 ms` per-pass budget** and defer remaining work on very large pages (`16 ms` overflow continuation) to keep the browser responsive. Custom words are capped at `128` code points (`1,000` entries) and each pattern runs inside `try/catch` isolation. Sensitive attributes (`title`, `alt`, `placeholder`, `aria-label`, `mailto:`) are redacted in-memory, `Escape` or Panic activation/dismissal automatically re-hides `Alt+Click` peeked items, and the all-frame top-layer Panic overlay (`Ctrl+Shift+X` / `Command+Shift+X`, `popover="manual"` covering modal `<dialog>` elements) traps `Tab` focus with an accessible dialog name (`aria-label`) until dismissed.

## Known Limitations (`v1.0.1`)

- **Editable inputs & rich-text editors:** Editable `<input>`, `<textarea>`, and `contenteditable` editors (e.g., Gmail compose, Notion, Slack) are intentionally skipped to avoid breaking typing, IME input, and cursor/selection state.
- **Read-only & disabled form values:** `<input>` / `<textarea>` elements marked `readonly` or `disabled` are visually masked via CSS without mutating `.value` so page copy buttons keep working; programmatic `.value` reads on those controls still return the underlying value.
- **Opaque & restricted surfaces:** Closed Shadow DOM (`mode: "closed"`), `<canvas>`/WebGL text, images, SVG `<text>` elements outside standard text-node rendering or custom graphics, and browser-restricted pages (`chrome://`, `edge://`, `brave://`, Chrome Web Store, Microsoft Edge Add-ons, extension settings pages, and top-level `about:` pages) cannot be masked.
- **Browser tab `<title>`:** The browser tab's own `<title>` string in browser chrome is not masked.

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
   The packaging script writes fixed DOS timestamps and includes strictly the 13 allowlisted files (`manifest.json`, `background.js`, `content.css`, `content.js`, `popup.html`, `popup.js`, `options.html`, `options.js`, the 3 PNG icons, `LICENSE`, and `NOTICE.txt`). Because `zlib` deflate output can vary across Node.js versions, verify the release artifact either by:
   - Comparing the SHA-256 checksum of `dist/LeakVeil-Web-v1.0.1-store.zip` (using `Get-FileHash -Algorithm SHA256 dist/LeakVeil-Web-v1.0.1-store.zip` on Windows or `sha256sum dist/LeakVeil-Web-v1.0.1-store.zip` on Linux/macOS) using the **same Node.js version** documented with the release artifact, **or**
   - Extracting the published ZIP and comparing all 13 files byte-for-byte against `dist/store/` (or the repository source files).

## Reporting Vulnerabilities

Please report security issues privately via **GitHub Security Advisories** at [github.com/leakveil-hq/leakveil-web/security/advisories](https://github.com/leakveil-hq/leakveil-web/security/advisories) rather than opening a public issue. Include reproduction steps, affected browser/OS version, and impact assessment.

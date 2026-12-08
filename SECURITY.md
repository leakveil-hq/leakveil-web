# Security Policy — LeakVeil Web

## 1. Security Model & Masking Mode Classification

LeakVeil Web (`v1.0.0`) provides local-only, best-effort visual privacy masking for cooperative web pages during screen sharing and screen recording.

| Masking Mode | Classification | Behavior |
| --- | --- | --- |
| **Solid cover (recommended)** (`solid`) | **Strongest visual cover** | Covers matched secrets with an opaque surface, forces `-webkit-text-fill-color: transparent !important`, sets `forced-color-adjust: none !important`, and disables selection (`user-select: none !important`). Recommended whenever sensitive credentials may appear on screen. |
| **Blur (visual)** (`blur`) | **Visual presentation-only** | Applies a CSS `blur()` filter over matched spans/elements. Visually obscures content in normal view, not cryptographic redaction. |
| **Pixelate (visual)** (`pixelate`) | **Visual presentation-only** | Replaces matched text spans with an inline pixelated `<canvas>` rendering (failing closed to `Solid cover (recommended)` if Canvas 2D is unavailable, text is multiline, or canvas dimensions exceed limits). Read-only `<input>` and `<textarea>` fields use `solid` or `blur` CSS styling. |
| **Fake text** (`fake`) | **Neutral visual placeholder** | Replaces displayed text with consistent per-tab placeholders using per-kind sequential counters and an in-tab 2,000-entry LRU cache (e.g., `user1@example.com`, `+1 555 010 ****`, RFC 3849 `2001:db8::*`, `192.0.2.*`, `0000 0000 0000 0000`; recognized API keys retain their prefix and original length masked with `x`, other `apiKey` matches use `••••••••••••`, and custom words use `█` blocks), while holding original values strictly in extension-isolated JS memory for that tab only. |

## 2. Known Limitations & Boundaries

- **Cooperative Pages Only:** Websites own their own DOM and stylesheets. A hostile or adversarial page can rewrite its own DOM, render secrets inside `<canvas>`, WebGL, images, or closed Shadow DOM, or strip visual styles. LeakVeil Web is designed to prevent accidental shoulder-surfing and recording leaks on normal pages—not to act as a sandbox against malicious web applications.
- **Restricted Browser Pages:** Browsers block content scripts on internal pages (`chrome://`, `edge://`, `brave://`), top-level `about:` pages, extension settings pages, and web store galleries. Inherited-origin `about:blank` and `about:srcdoc` child iframes inside `http://`/`https://` pages are masked (`match_about_blank: true`). The toolbar popup automatically disables page-action controls on restricted or non-maskable tabs.
- **Cross-Origin Iframes:** Content scripts execute inside frames (`all_frames: true`) within standard browser origin boundaries. In Manifest V3, all content scripts share `chrome.storage.local` if a content-script context itself were compromised; however, `sender.origin` strictly binds the `background.js` click-to-blur message handler, validation caps (512-char selector, 200 selectors per origin, 500 origins), and honest-path serialized writes, and `content.js` never bypasses `{ ok: false }` rejections from `background.js`.
- **Initial Frame Rendering:** `content.css` and `content.js` run at `run_at: "document_start"` with a single batched `chrome.storage.local` read, a `250 ms` fail-open boot veil (`html.leakveil-boot-veil`, auto-lifted if storage stalls so no page stays blank), synchronous pre-paint `MutationObserver` masking (`12 ms` per-batch budget, `16 ms` overflow continuation), and immediate fail-closed `solid` placeholders in `pixelate` mode before `requestAnimationFrame` Canvas 2D rasterization. Remaining browser limits include closed Shadow DOM, `<canvas>`/WebGL/image-rendered text, restricted internal browser pages (`chrome://`, `edge://`, etc.), storage reads exceeding `250 ms`, and secrets rendered before navigation or extension activation—use the Panic overlay (`Ctrl+Shift+X` / `Command+Shift+X`, top-layer `popover="manual"` covering modal `<dialog>` elements across all frames) before switching tabs or windows when needed.

## 3. Self-Verification Guide (Zero-Network & Reproducible Build)

You can independently verify that the shipped package makes zero network calls and matches the source code byte-for-byte:

1. **Static Permission & Zero-Network Audit (no dependencies required):**
   ```sh
   node tests/manifest.test.mjs
   ```
   Confirms `manifest.json` requests only `storage` and `contextMenus` (`0` `tabs`, `0` `host_permissions`), zero `externally_connectable` origins, zero `.innerHTML`, and zero network APIs (`fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `navigator.sendBeacon`, or external `http(s)://` URLs) across all shipped files.

2. **Live DevTools Network Inspection:**
   - Open `chrome://extensions` (or `edge://extensions`), enable **Developer mode**, load `dist/store` (or inspect the installed extension), and open DevTools **Network** tabs for the service worker (`background.js`), the popup (`popup.html`), Settings (`options.html`), and a test page.
   - Verify **0** network requests originate from the extension (`chrome-extension://<id>/...` only).

3. **Reproducible Build & SHA-256 Verification:**
   ```sh
   npm run package
   ```
   Compare the SHA-256 checksum of `dist/LeakVeil-Web-v1.0.0-store.zip` (using `Get-FileHash -Algorithm SHA256 dist/LeakVeil-Web-v1.0.0-store.zip` on Windows or `sha256sum dist/LeakVeil-Web-v1.0.0-store.zip` on Linux/macOS) against the published release artifact hash. The packaging script writes deterministic timestamps and strictly includes the 11 allowlisted runtime files (including `content.css`). Exact ZIP byte-for-byte SHA-256 reproducibility also depends on the Node.js / `zlib` deflate version (documented alongside each release artifact).

## 4. Reporting Vulnerabilities

Please report security issues privately via **GitHub Security Advisories** on the repository rather than opening a public issue. Include reproduction steps, affected browser/OS version, and impact assessment.

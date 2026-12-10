# LeakVeil Web

Local-only privacy masking for screen recordings and live demos. A Manifest V3 browser extension for Microsoft Edge and Google Chrome that scans pages locally and masks API keys, emails, phone numbers, IP addresses, payment cards, and custom words with zero network calls.

> **Threat Model:** LeakVeil Web provides best-effort visual masking on cooperative pages to help prevent accidental exposure during screen sharing and recordings. Websites control their own DOM and stylesheets and can bypass in-page masks, so do not rely on it as leak-proof redaction against adversarial pages. See [`SECURITY.md`](SECURITY.md) for the full threat model and [`PRIVACY.md`](PRIVACY.md) for the privacy policy.

## Install

- **Microsoft Edge:** Install from [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/iondmpghdleapcgadgnnblpfijcbdmml).
- **Google Chrome:** Chrome Web Store review for `v1.0.2` is pending. Requires Google Chrome or Microsoft Edge `>= 114`. Until published, install unpacked below.
- **Manual (`Load unpacked`) — Edge or Chrome:**
  1. Download and extract a release package (or run `npm run package` and select `dist/store`).
  2. Open `edge://extensions` or `chrome://extensions`.
  3. Enable **Developer mode**.
  4. Click **Load unpacked** and select the folder containing `manifest.json`.

## What v1.0.2 Does

- **Automatic secret & PII detection:** API keys and tokens for common cloud/developer services, JWTs, PEM blocks, emails (including Unicode NFC/NFD local parts and soft-hyphen `U+00AD` stripping), phones, IPv4/IPv6, Luhn-verified payment cards (including 13-digit grouped Visa), Arabic-Indic/Persian digits, Arabic bidi/ZWSP/NFD normalization with directional isolate boundaries, and custom word lists. Built-in detectors target common high-precision credential and PII formats (designed for `0%` false positives); add organization-specific or uncommon token formats via Custom Words rather than assuming exhaustive coverage of every vendor token format.
- **DOM, attribute & frame coverage:** Runs at `document_start` with manifest-injected `content.css`, an adaptive fail-open `250–600 ms` boot veil (base `250 ms`, extended up to `600 ms` while initial scan jobs drain), macrotask chunk continuation (`18 ms` via `MessageChannel`) across all `http(s)` frames (`all_frames: true`, `match_about_blank: true`), scans open `ShadowRoot` hosts (with a lightweight `1.5 s` late-attachment sweep), handles split-element matches across adjacent inline tags, redacts sensitive HTML attributes (`title`, `alt`, `placeholder`, `aria-label`, `mailto:`) and `<select>`/`<option>` labels in-memory (keeping `outerHTML` secret-free and preserving explicit `value` attributes), hides masked `readonly`/`disabled` `<input>`/`<textarea>` controls visually (`@media print` hidden), from accessibility trees (`aria-hidden="true"`), and via `type="password"` on text-like `<input>` controls, trips a `5 s` cooldown with one post-cooldown recovery scan (capped on a 2nd consecutive trip) if a page `MutationObserver` fights re-masking (`>5` times/s), and fails closed on context invalidation (leaving active masks intact).
- **Interactive controls & Panic overlay:** `Alt+Click` (`Option+Click` on macOS) peek/re-blur on masked items (`10 s` auto-timeout, click-away re-hide, and `Escape`, `beforeprint`, or Panic activation/dismissal automatically re-hide peeked items), Click-to-blur selector picker (persisted per origin) and right-click context-menu blur/unblur (current page load only), per-site pause and override reset, multi-profile Settings management (`options.html`), live aggregated per-tab badge (`#0f766e` / `OFF`), and an accessible top-layer `popover="manual"` all-frame Panic overlay (`Ctrl+Shift+X` / `Command+Shift+X`) with `Tab` focus trap covering modal `<dialog>` elements.

## Masking Modes

The default mode in `v1.0.2` is **`Solid cover`** (`solid`), and **all four modes replace matched DOM text nodes** so original secrets never remain in `document.body.textContent` (`Ctrl+F`, clipboard copy, PDF export, or accessibility trees). Originals are kept strictly in extension-isolated tab memory (`WeakMap`) for `Alt+Click` reveal and mode switching.

| Mode | DOM Text | Visual Behavior (`v1.0.2`) |
| --- | --- | --- |
| **Solid cover** (`solid`) *(default)* | Replaced with `•` placeholders | Strongest cover: opaque CSS surface defeating `-webkit-text-fill-color`, `forced-colors`, and drag-selection (`user-select: none`) with neutralized DOM text. |
| **Blur (visual)** (`blur`) | Replaced with `x` placeholders | CSS `blur()` filter over matched content with neutralized DOM text. |
| **Pixelate (visual)** (`pixelate`) | Replaced with `<canvas>` | Replaces text spans with an inline pixelated `<canvas>` (temporarily uses `Solid cover` CSS before `requestAnimationFrame` rasterization and fails closed to `Solid cover` if Canvas 2D is unavailable, text is multiline, or canvas dimensions exceed limits). `readonly`/`disabled` inputs use CSS styling. |
| **Fake text** (`fake`) | Replaced with placeholders | Replaces displayed text using per-frame sequential counters and an in-memory 2,000-entry LRU cache (`user*@example.com`, `+1 555 010 ****`, `192.0.2.*`, `2001:db8::*`, `0000 0000 0000 0000`; recognized API keys and JWTs keep their prefix/structure masked with `x`, other keys use `••••••••••••`, custom words use `█` blocks). Originals stay in extension-isolated tab memory (`WeakMap`); `readonly`/`disabled` inputs use CSS styling. |

## Permissions & Zero-Network Design

LeakVeil Web makes zero network requests—no `fetch`/`XMLHttpRequest`, no telemetry, no CDN links, and no remote assets.

`manifest.json` requests strictly two permissions:
- **`storage`**: Local extension storage (`chrome.storage.local`) for profiles, paused sites, and per-origin click-to-blur selectors (never synced via `storage.sync`), plus ephemeral browser session storage (`chrome.storage.session`) for per-tab badge counts cleared when the browser closes.
- **`contextMenus`**: Right-click *"LeakVeil: Blur this element"* and *"LeakVeil: Unblur this element"* menu items.

LeakVeil Web requests **zero** `tabs` permissions and **zero** `host_permissions`. Browsers display the standard site-access prompt (*"Read and change all your data on all websites"*) solely because `manifest.json` declares `content_scripts` on `http://*/*` and `https://*/*` for local in-tab masking.

## Verify It Yourself

1. **Zero-Network & Permission Static Check (zero dependencies):**
   ```sh
   node tests/manifest.test.mjs
   ```
   Verifies `manifest.json` permissions, allowlist parity, zero unsafe DOM/exec sinks, and zero network APIs or external URLs across all shipped files.
2. **Reproducible Store ZIP Verification:**
   ```sh
   npm run package
   ```
   Builds the allowlisted 13-file `dist/store/` folder and deterministic `dist/LeakVeil-Web-v1.0.2-store.zip` (`83,397` bytes on Node.js `v26.13.1`, SHA-256 `E06259A8E849EB7BF8AA1FD569F36D89659A238B037A42413728E4BC154B6A76`). Verify the SHA-256 hash (`Get-FileHash -Algorithm SHA256 dist/LeakVeil-Web-v1.0.2-store.zip` on Windows or `sha256sum dist/LeakVeil-Web-v1.0.2-store.zip` on Linux/macOS) against the release hash using the same Node.js version, or compare the 13 extracted files byte-for-byte (see [`SECURITY.md`](SECURITY.md)).

## Known Limitations

- `bootVeil` is fail-open (capped at `250–600 ms`) to prevent blank-screen lockouts on heavily throttled CPUs or massive multi-thousand-secret pages, where progressive masking completes shortly after lift.
- Editable `<input>`, `<textarea>`, and `contenteditable` editors (e.g., Gmail compose, Notion, Slack) are intentionally skipped to avoid breaking typing and cursor state.
- Text-like `readonly`/`disabled` `<input>` elements are switched to `type="password"` while masked (closing `Ctrl+F` and `Print to PDF` leaks alongside CSS masking and `aria-hidden="true"`), while `<textarea readonly/disabled>` keeps `.value` intact for page JS/forms (masked visually, hidden from `AXTree` and `Print to PDF`, while browser `Ctrl+F` may still match underlying textarea `.value`); programmatic `.value` reads still return the underlying value.
- Actively hostile page scripts continuously reverting masked DOM text are capped after cooldown recovery to protect tab responsiveness.
- `data-*` attributes are left untouched; secrets rendered via CSS `content: attr(data-*)` pseudo-elements are not masked.
- Secrets split across separate block-level elements (e.g., adjacent `<p>` or `display: block` elements) are not merged or masked (split matches across adjacent inline tags are supported).
- Homoglyph lookalike domains using non-ASCII scripts remain out of scope.
- Closed Shadow DOM (`mode: "closed"`), `<canvas>` text, images, and custom SVG graphics cannot be masked.
- The browser tab's own `<title>` in browser chrome is not masked.
- Browser-restricted pages (`edge://`, `chrome://`, Microsoft Edge Add-ons, Chrome Web Store, and top-level `about:` pages) cannot be scripted.

See [`SECURITY.md`](SECURITY.md) for full details.

## Shortcuts

- **Panic overlay:** `Ctrl+Shift+X` (`Command+Shift+X` on macOS) covers the entire tab across all frames. Remap at `edge://extensions/shortcuts` or `chrome://extensions/shortcuts`.
- **Peek / re-blur:** `Alt+Click` (`Option+Click` on macOS) any masked item to toggle reveal on the current page.

## Tests & Packaging

Requires **Node.js >= 20.15.0**. The extension itself has zero runtime dependencies; `npm install` installs `jsdom` for dev/tests only (needed by `dom.test.mjs`, `options.test.mjs`, and `popup.test.mjs`).

```sh
node tests/detectors.test.mjs     # detector patterns (no dependencies)
node tests/manifest.test.mjs      # manifest + zero-network static checks (no dependencies)
node tests/background.test.mjs    # service-worker routing, badge & install seeding (no dependencies)
node tests/settings.test.mjs      # settings integrity (corrupt storage, defaults; no dependencies)
npm install                       # dev/tests only: installs jsdom
node tests/dom.test.mjs           # full DOM behavior suite (needs jsdom)
node tests/options.test.mjs       # options page: rules, paused sites, clickblur round-trip (needs jsdom)
node tests/popup.test.mjs         # popup: enable/profile/mode persistence, pick routing (needs jsdom)
```

`npm test` runs all seven test suites. `npm run package` outputs `dist/store/` (13 allowlisted files including `LICENSE` and `NOTICE.txt`) and `dist/LeakVeil-Web-v1.0.2-store.zip`.

## Documentation & License

- Privacy policy: [`PRIVACY.md`](PRIVACY.md)
- Security model & verification: [`SECURITY.md`](SECURITY.md)
- Contributing & review standards: [`CONTRIBUTING.md`](CONTRIBUTING.md)
- Attribution notice: [`NOTICE.txt`](NOTICE.txt)
- License: **GNU General Public License v3.0 only (`GPL-3.0-only`)** — see [`LICENSE`](LICENSE). `GPL-3.0-only` applies strictly to the source code in this `leakveil-web` repository and does not grant rights to the **LeakVeil** trademark or logo.

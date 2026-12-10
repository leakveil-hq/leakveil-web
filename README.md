# LeakVeil Web

Local-only privacy masking for screen recordings and live demos. A Manifest V3 browser extension for Microsoft Edge and Google Chrome that scans pages locally and masks API keys, emails, phone numbers, IP addresses, payment cards, and custom words with zero network calls.

> **Threat Model:** LeakVeil Web provides best-effort visual masking on cooperative pages to help prevent accidental exposure during screen sharing and recordings. Websites control their own DOM and stylesheets and can bypass in-page masks, so do not rely on it as leak-proof redaction against adversarial pages. See [`SECURITY.md`](SECURITY.md) for the full threat model and [`PRIVACY.md`](PRIVACY.md) for the privacy policy.

## Install

- **Microsoft Edge:** Install from [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/search?q=LeakVeil+Web) (search for **LeakVeil Web**).
- **Google Chrome:** Chrome Web Store review for `v1.0.0` is currently pending. Until published, install unpacked below.
- **Manual (`Load unpacked`) — Edge or Chrome:**
  1. Download and extract a release package (or run `npm run package` and select `dist/store`).
  2. Open `edge://extensions` or `chrome://extensions`.
  3. Enable **Developer mode**.
  4. Click **Load unpacked** and select the folder containing `manifest.json`.

## What v1.0.0 Does

- **Automatic secret & PII detection:** API keys and tokens for common cloud/developer services, JWTs, PEM blocks, emails, phones, IPv4/IPv6, Luhn-verified payment cards, Arabic-Indic/Persian digits, and custom word lists.
- **DOM & frame coverage:** Runs at `document_start` with manifest-injected `content.css`, a fail-open `250 ms` boot veil, and synchronous pre-paint mutation masking (`12 ms` per-pass budget with `16 ms` overflow deferral) across all `http(s)` frames (`all_frames: true`, `match_about_blank: true`), scans open `ShadowRoot` hosts, handles split-element matches across adjacent inline tags, and visually masks `<input readonly>` / `<textarea readonly>` values without mutating `.value`.
- **Interactive controls & Panic overlay:** `Alt+Click` (`Option+Click` on macOS) peek/re-blur on masked items, Click-to-blur selector picker (persisted per origin) and right-click context-menu blur/unblur (current page load only), per-site pause and override reset, multi-profile Settings management (`options.html`), live aggregated per-tab badge (`#0f766e` / `OFF`), and a top-layer `popover="manual"` all-frame Panic overlay (`Ctrl+Shift+X` / `Command+Shift+X`) that covers modal `<dialog>` elements.

## Masking Modes

The default mode in `v1.0.0` is **`Blur (visual)`** (`blur`). Switch to **`Solid cover (recommended)`** (`solid`) for the strongest visual cover on screen, or choose **`Fake text`** (`fake`) or **`Pixelate (visual)`** (`pixelate`) when you also want displayed DOM text replaced.

| Mode | DOM Text | Visual Behavior (`v1.0.0`) |
| --- | --- | --- |
| **Solid cover (recommended)** (`solid`) | Remains in DOM | Strongest visual cover: opaque CSS surface defeating `-webkit-text-fill-color`, `forced-colors`, and drag-selection (`user-select: none`). |
| **Blur (visual)** (`blur`) *(default)* | Remains in DOM | CSS `blur()` filter over matched content. |
| **Pixelate (visual)** (`pixelate`) | Replaced with `<canvas>` | Replaces text spans with an inline pixelated `<canvas>` (temporarily uses `Solid cover` CSS before `requestAnimationFrame` rasterization and fails closed to `Solid cover` if Canvas 2D is unavailable, text is multiline, or canvas dimensions exceed limits). Read-only inputs use CSS styling. |
| **Fake text** (`fake`) | Replaced with placeholders | Replaces displayed text using per-frame sequential counters and an in-memory 2,000-entry LRU cache (`user*@example.com`, `+1 555 010 ****`, `192.0.2.*`, `2001:db8::*`, `0000 0000 0000 0000`; recognized API keys keep their prefix masked with `x`, other keys use `••••••••••••`, custom words use `█` blocks). Originals stay in extension-isolated tab memory (`WeakMap`); read-only inputs use CSS styling. |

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
   Builds the allowlisted 11-file `dist/store/` folder and deterministic `dist/LeakVeil-Web-v1.0.0-store.zip`. Verify the SHA-256 hash (`Get-FileHash -Algorithm SHA256 dist/LeakVeil-Web-v1.0.0-store.zip` on Windows or `sha256sum dist/LeakVeil-Web-v1.0.0-store.zip` on Linux/macOS) against the release hash using the same Node.js version, or compare the 11 extracted files byte-for-byte (see [`SECURITY.md`](SECURITY.md)).

## Known Limitations

- Editable `<input>`, `<textarea>`, and `contenteditable` editors (e.g., Gmail compose, Notion, Slack) are intentionally skipped to avoid breaking typing and cursor state.
- Closed Shadow DOM (`mode: "closed"`), `<canvas>` text, images, and SVG text cannot be masked.
- HTML attributes (`title`, `alt`, `placeholder`, `aria-label`, `mailto:` hover previews) and the browser tab `<title>` are not masked in `v1.0.0`.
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

`npm test` runs all seven test suites. `npm run package` outputs `dist/store/` and `dist/LeakVeil-Web-v1.0.0-store.zip`.

## Documentation & License

- Privacy policy: [`PRIVACY.md`](PRIVACY.md)
- Security model & verification: [`SECURITY.md`](SECURITY.md)
- Contributing & review standards: [`CONTRIBUTING.md`](CONTRIBUTING.md)
- License: **GNU General Public License v3.0 only (`GPL-3.0-only`)** — see [`LICENSE`](LICENSE). `GPL-3.0-only` applies strictly to the source code in this `leakveil-web` repository and does not grant rights to the **LeakVeil** trademark or logo.

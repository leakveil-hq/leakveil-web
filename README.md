# LeakVeil Web

Local-only privacy masking for screen recordings and live demos. A Manifest V3 browser extension for Chrome and Edge that scans pages locally and blurs or covers API keys, emails, phone numbers, IPv4/IPv6 addresses, Luhn-checked payment cards, and custom words.

## v1.0.0 (Initial Public Release)

- **Automatic secret & PII detection:** API keys/tokens (Stripe, GitHub, AWS, OpenAI/Anthropic/HuggingFace, bearer tokens, connection strings, PEM private key blocks including `DSA`/`ENCRYPTED`, and value-only `secret_assignment` detection), emails, phone numbers (with Arabic-Indic/Persian digit normalization and US ZIP+4 rejection), IPv4/IPv6 addresses, Luhn-checked payment cards (with repeated-digit rejection), and case-insensitive custom word lists.
- **DOM & frame coverage:** Runs at `document_start` with manifest-injected `content.css`, a fail-open `250 ms` boot veil, and synchronous pre-paint mutation masking to reduce page-load and dynamic SPA flash exposure across all frames (`all_frames: true`, `match_about_blank: true`), scans open `ShadowRoot` hosts, supports inline-group split-element masking across adjacent HTML tags, and visually masks `<input readonly>` / `<textarea readonly>` values without mutating `.value`.
- **Interactive controls & Panic overlay:** `Alt+Click` peek/re-blur on masked items, Click-to-blur selector picker and right-click context menu blur/unblur for images and elements, per-site pause and override reset, multi-profile Settings management for paused sites and saved selectors, live aggregated per-tab badge (`#0f766e` / `OFF`), and a top-layer `popover="manual"` all-frame Panic overlay (`Ctrl+Shift+X` / `Command+Shift+X`) that covers modal `<dialog>` elements.
- **Reproducible store packaging:** `npm run package` outputs an allowlisted `dist/store/` bundle and deterministic `dist/LeakVeil-Web-v1.0.0-store.zip`.

## Masking Modes

| Mode | Strength | Behavior |
| --- | --- | --- |
| **Solid cover (recommended)** (`solid`) | Strongest visual cover | Opaque masking surface defeating `-webkit-text-fill-color`, `forced-colors`, and text selection. |
| **Blur (visual)** (`blur`) | Visual presentation-only | CSS `blur()` filter over matched content. |
| **Pixelate (visual)** (`pixelate`) | Visual presentation-only | Inline `<canvas>` pixelation replacement (failing closed to `Solid cover (recommended)` if Canvas 2D is unavailable, text is multiline, or canvas dimensions exceed limits); read-only inputs use `solid` or `blur` CSS styling. |
| **Fake text** (`fake`) | Neutral placeholders | Consistent per-tab placeholders via per-kind counters and an in-tab 2,000-entry LRU cache (`user*@example.com`, `192.0.2.*`, `2001:db8::*`, `0000 0000 0000 0000`; recognized API keys keep prefix + length masked with `x`); originals remain strictly in extension-isolated tab memory. |

## Zero-network by design

LeakVeil Web never contacts the internet. There are no `fetch`/`XMLHttpRequest` calls, no telemetry, no CDN links, and no remote assets — only the local files shipped in this package. Masking is best-effort visual masking on cooperative pages: a hostile page controls its own DOM and can bypass in-page masks, so do not rely on this as leak-proof redaction against adversarial sites.

The only permissions requested are `storage` (`chrome.storage.local` for profiles, paused sites, and per-site click-to-blur rules, plus ephemeral `chrome.storage.session` in memory for per-tab badge counts cleared when the browser closes) and `contextMenus` (for right-click element blur/unblur). LeakVeil Web never requests `tabs` or `host_permissions`. Chromium browsers display the standard site-access prompt (*"Read and change all your data on all websites"*) solely because `manifest.json` declares `content_scripts` on `http://*/*` and `https://*/*` for local in-tab masking. See [`PRIVACY.md`](PRIVACY.md) and [`SECURITY.md`](SECURITY.md) for the full privacy policy, threat model, and 3-step self-verification guide.

## Install (load unpacked)

1. Download or extract the release package (or run `npm run package` and select `dist/store`).
2. Open `chrome://extensions` (or `edge://extensions`).
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the folder containing `manifest.json`.

## Panic hotkey & Quick Peek

- **Panic overlay:** `Ctrl+Shift+X` (`Command+Shift+X` on macOS) covers the entire tab across all frames. Remap at `chrome://extensions/shortcuts` (or `edge://extensions/shortcuts`).
- **Peek / re-blur:** `Alt+Click` (`Option+Click` on macOS) any masked item to toggle reveal on the current page.

## Tests & Packaging

Requires **Node.js >= 20.15.0**.

```sh
node tests/detectors.test.mjs     # detector patterns (no dependencies)
node tests/manifest.test.mjs      # manifest + zero-network static checks (no dependencies)
npm install                       # dev-only: installs jsdom
node tests/dom.test.mjs           # full DOM behavior suite (needs jsdom)
node tests/background.test.mjs    # service-worker routing, badge & install seeding
node tests/settings.test.mjs      # settings integrity (corrupt storage, defaults)
node tests/options.test.mjs       # options page: rules, paused sites, clickblur save round-trip (needs jsdom)
node tests/popup.test.mjs         # popup: enable/profile/mode persistence, pick routing (needs jsdom)
```

`npm test` runs all seven suites. `npm run package` builds `dist/store/` and `dist/LeakVeil-Web-v1.0.0-store.zip`.

## License & Trademark

Licensed under **GNU General Public License v3.0 only (`GPL-3.0-only`)** — see [`LICENSE`](LICENSE) and [`CONTRIBUTING.md`](CONTRIBUTING.md). `GPL-3.0-only` applies strictly to the source code in this `leakveil-web` repository and does not grant rights to the **LeakVeil** trademark or logo, or to separate LeakVeil products.

## Upcoming Ecosystem

Planned companion tools in the LeakVeil ecosystem will bring local-only desktop live screen protection and offline recorded-video redaction.

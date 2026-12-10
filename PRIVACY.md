# Privacy Policy — LeakVeil Web

**Effective Version:** `1.0.2`

LeakVeil Web is a local-only privacy masking browser extension for screen recordings and live demos. Everything runs inside your browser with zero external servers.

## 1. Data Processed Locally in Your Browser

- **Page Content (In-Tab Only):** When enabled on a website, the content script scans visible text nodes in the light DOM and open Shadow DOM (including late-attached shadow roots), sensitive HTML attributes (`title`, `alt`, `placeholder`, `aria-label`, and `mailto:` links), `<select>`/`<option>` labels, plus `readonly` and `disabled` text-like form inputs (`<input>` of types `text`, `search`, `email`, `tel`, `url`, `number`, or omitted type, and `<textarea>`) inside your active tabs to mask matching patterns (API keys/tokens, email addresses, phone numbers, IPv4/IPv6 addresses, Luhn-verified payment card numbers, and user-defined custom words). LeakVeil Web skips editable `<input>`, `<textarea>`, and `contenteditable` fields, **never reads `<input type="password">` values**, and **never reads cookies, `localStorage`, or `sessionStorage`**.
- **DOM Text Handling & Ephemeral In-Memory State (`v1.0.2`):**
  - Original matched strings and redacted attribute/`<option>` values are held strictly in extension-isolated tab memory (`WeakMap`) so masking can be temporarily toggled with `Alt+Click` (auto-re-hiding after `10 s` or on click-away), switched between modes, or restored on rescan/unmask without exposing originals to `Ctrl+F`, clipboard copy, PDF export, or accessibility trees. If the extension context is invalidated (reload/update), in-memory originals are discarded and active DOM masks remain in place (fail-closed).
  - Across **all four modes** (**`Solid cover`** default, **`Blur (visual)`**, **`Pixelate (visual)`**, and **`Fake text`**), matched DOM text nodes are replaced with neutral placeholders (`•` characters in `Solid cover`, `x` characters in `Blur (visual)`, synthetic placeholders in `Fake text`, or an inline pixelated `<canvas>` in `Pixelate (visual)` — which temporarily uses `Solid cover` before `requestAnimationFrame` rasterization and fails closed to `Solid cover` if Canvas 2D is unavailable, text is multiline, or canvas dimensions exceed limits). Sensitive attributes and `<option>` labels are likewise replaced with neutral placeholders in-memory (`WeakMap`-backed) without breaking form `.value` attributes.
  - `readonly` and `disabled` `<input>`/`<textarea>` form fields remain visually masked via CSS and hidden from accessibility trees (`aria-hidden="true"`, blurred if focused) without mutating `.value` so page copy buttons keep working.
  - In **`Fake text`** mode, a per-frame in-memory 2,000-entry LRU placeholder cache keeps repeated email, phone, and IP placeholders consistent within that frame and is cleared when masking is disabled, paused on the site, switched away from `Fake text`, switched to another profile, or reloaded. None of this in-tab memory is ever written to disk or transmitted anywhere.
- **Extension Local Storage (`storage.local`):**
  - `leakveil:settings`: Your profiles, active profile, masking mode, enabled detector toggles, user-configured `customWords`, paused site hostnames (`pausedHosts`), and settings revision counter.
  - `leakveil:clickblur`: Per-origin CSS selectors that you manually save via **Click-to-blur**. Right-click context-menu blur applies in-memory for the current page load only and is not saved to storage.
  - Settings stored in the extension's local storage (including user-configured `customWords` and saved per-origin click-to-blur selectors) are stored locally in your browser without additional encryption. LeakVeil Web **never** uses `storage.sync` and never uploads settings to any cloud account.
- **Browser Session Storage (`storage.session`):**
  - `leakveil:tabBadgeState`: Ephemeral per-tab state storing per-frame numeric masked counts and paused/enabled badge state (`paused`, `topRevision` used by the toolbar popup to wait for live rescan parity, and `topDocId`), used solely to render the toolbar icon badge and popup counter. It lives only in browser session storage and is cleared automatically when your browser closes.

## 2. Zero Network Requests, Zero Telemetry, Zero Sharing

LeakVeil Web makes **zero** network requests:
- No `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, or `navigator.sendBeacon` calls.
- No analytics, usage telemetry, crash reporting, remote configuration, or remote code loading.
- No user accounts, tracking identifiers, advertising, or data sale/transfer to third parties.

## Limited Use

LeakVeil Web's use of information received from Google APIs will adhere to the Chrome Web Store User Data Policy, including the Limited Use requirements.

LeakVeil Web collects no user data, transfers no data to third parties, never uses data for advertising or creditworthiness, and never allows humans to read user data because all processing stays strictly inside your browser.

## 3. Permissions & Browser Site-Access Prompt

`manifest.json` requests strictly two permissions:
- **`storage`**: Stores your local configuration in the extension's local storage (`storage.local`) and ephemeral per-tab badge state in browser session storage (`storage.session`).
- **`contextMenus`**: Adds the right-click *"LeakVeil: Blur this element"* and *"LeakVeil: Unblur this element"* menu items.

LeakVeil Web requests **zero** `tabs` permissions and **zero** `host_permissions`.

**Why your browser shows a site-access prompt:** When installing from **Microsoft Edge Add-ons** or the **Chrome Web Store**, your browser displays the standard site-access prompt (such as *"Read and change all your data on all websites"*). This is triggered solely by the declarative `content_scripts` entry (`matches: ["http://*/*", "https://*/*"]`, `css: ["content.css"]`, `js: ["content.js"]`, `run_at: "document_start"`, `all_frames: true`, `match_about_blank: true`) required to mask sensitive text locally on pages you visit. No page content ever leaves your device.

## 4. User Controls & Data Deletion

You remain in full control of all local data at all times:
- **Pause per site or toggle off:** Use *"Pause on this site"* or the profile toggle in the toolbar popup to disable masking immediately.
- **Inspect or delete stored data:** Open **Settings** (`options.html`) to edit or delete profiles, clear `customWords`, remove paused sites, or delete saved click-to-blur selectors per site or all at once.
- **Complete removal:** Uninstalling LeakVeil Web immediately removes all data in the extension's local storage and browser session storage from your browser.

## 5. Contact

For privacy questions or inquiries, please open an issue at [github.com/leakveil-hq/leakveil-web/issues](https://github.com/leakveil-hq/leakveil-web/issues).

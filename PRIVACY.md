# Privacy Policy — LeakVeil Web

**Effective Version:** `1.0.0`

LeakVeil Web is a local-only privacy masking browser extension for screen recordings and live demos. Everything runs inside your browser with zero external servers.

## 1. Data Processed Locally in Your Browser

- **Page Content (In-Tab Only):** When enabled on a website, the content script scans visible text nodes (including open Shadow DOM) and read-only form fields (`<input readonly>` and `<textarea readonly>`) inside your active browser tabs to visually mask matching patterns (API keys/tokens, email addresses, phone numbers, IPv4/IPv6 addresses, Luhn-valid payment card numbers, and user-defined custom words).
- **Ephemeral In-Memory State:** Original matched strings are held strictly in extension-isolated JavaScript memory for that tab across all four masking modes (`Blur (visual)`, `Pixelate (visual)`, `Solid cover (recommended)`, and `Fake text`) so you can temporarily reveal/re-blur with `Alt+Click`, switch masking modes, or recover from page DOM updates. In `Fake text` mode, an additional in-tab 2,000-entry LRU placeholder cache keeps repeated values consistent and is cleared when masking is disabled, paused on the site, switched away from `Fake text`, or when switching profiles. None of these in-tab strings are ever saved to disk or transmitted anywhere.
- **Local Extension Storage (`chrome.storage.local`):**
  - `leakveil:settings`: Your profiles, masking mode, enabled detector toggles, custom word list, and paused site hostnames (`pausedHosts`).
  - `leakveil:clickblur`: Per-origin CSS selectors that you manually chose to blur via Click-to-blur (right-click context-menu blur is tab-ephemeral and is not persisted to storage).
  - LeakVeil Web **never** uses `chrome.storage.sync` and never uploads settings to any cloud account.
- **Session Badge State (`chrome.storage.session`):**
  - `leakveil:tabBadgeState`: Ephemeral per-tab state holding per-frame numeric masked counts, per-tab `paused` status, `topRevision` (queried by the toolbar popup to wait for live rescan parity), and `topDocId` used solely to render the toolbar icon badge and popup counter. It lives only in browser session storage and is cleared automatically when the browser closes.

## 2. Zero Network Requests, Zero Telemetry, Zero Sharing

LeakVeil Web makes **zero** network requests:
- No `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, or `navigator.sendBeacon` calls.
- No analytics, usage telemetry, crash reporting, remote configuration, or remote code loading.
- No user accounts, tracking identifiers, advertising, or data sale/transfer to third parties.

## 3. Permissions & Browser Site-Access Prompt

`manifest.json` requests strictly two permissions:
- **`storage`**: Stores your local configuration (`chrome.storage.local`) and ephemeral per-tab badge state (`chrome.storage.session`).
- **`contextMenus`**: Adds the right-click *"LeakVeil: Blur this element"* and *"LeakVeil: Unblur this element"* menu items.

LeakVeil Web requests **zero** `tabs` permissions and **zero** `host_permissions`.

**Why Chromium shows a site-access prompt:** When installing from the Chrome Web Store or Microsoft Edge Add-ons, the browser displays the standard warning *"Read and change all your data on all websites"*. This is triggered solely by the declarative `content_scripts` entry (`matches: ["http://*/*", "https://*/*"]`, `css: ["content.css"]`, `js: ["content.js"]`, `run_at: "document_start"`, `all_frames: true`, `match_about_blank: true`) required to mask sensitive text locally on pages you visit. No page content ever leaves your device.

## 4. User Controls & Data Deletion

You remain in full control of all local data at all times:
- **Pause per site or toggle off:** Use *"Pause on this site"* or the profile toggle in the toolbar popup to disable masking immediately.
- **Inspect or delete stored data:** Open **Settings** (`options.html`) to edit or delete profiles, clear custom words, remove paused sites, or delete saved click-to-blur selectors per site or all at once.
- **Complete removal:** Uninstalling LeakVeil Web immediately removes all extension storage (`chrome.storage.local` and `chrome.storage.session`) from your browser.

## 5. Contact

For privacy questions or inquiries, please open an issue in the project's GitHub repository Issues tracker.

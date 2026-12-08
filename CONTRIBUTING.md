# Contributing to LeakVeil Web

Thank you for your interest in contributing to **LeakVeil Web**.

## License & Scope

- The source code in this repository (`leakveil-web`) is licensed under the **GNU General Public License v3.0 only (`GPL-3.0-only`)**. See [`LICENSE`](LICENSE) for the full text.
- **Scope & Trademark Boundary:** `GPL-3.0-only` applies strictly to the source code in this `leakveil-web` repository. It does **not** grant any rights or license to the **LeakVeil** name, trademarks, or logo mark, nor does it extend to separate LeakVeil products (such as upcoming local desktop live-protection or recorded-video redaction tools).

## Contributor License Agreement (CLA)

By submitting a pull request or patch to this repository, you confirm that:

1. You are the original author of the contribution (or otherwise have the full legal right to submit it under these terms).
2. You grant the repository maintainer a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable copyright and patent license to use, reproduce, modify, prepare derivative works of, publicly display, sublicense, distribute, and relicense your contribution as needed—including distribution under `GPL-3.0-only` and compliance with Chrome Web Store and Microsoft Edge Add-ons store distribution terms.

## Engineering & Review Standards

To preserve LeakVeil Web's privacy and auditability guarantees, all contributions must adhere to:

- **Zero runtime dependencies:** Do not add runtime packages (`dependencies` in `package.json` must remain absent). `jsdom` is dev/test-only.
- **Zero network calls:** Shipped runtime files (`content.js`, `background.js`, `popup.*`, `options.*`) must contain no `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `navigator.sendBeacon`, or external URLs.
- **No unsafe DOM sinks or dynamic code:** Never use `.innerHTML`, `outerHTML`, `document.write`, `eval`, or `new Function` in shipped runtime files.
- **Minimal permissions:** `manifest.json` must retain strictly `["storage", "contextMenus"]` (`0` `tabs`, `0` `host_permissions`).
- **PII-safe test data:** Use only RFC-reserved IPs (`192.0.2.*`, `198.51.100.*`, `203.0.113.*`, `2001:db8::*`), `example.com`/`.test` domains, synthetic tokens, and reserved test phone numbers in tests and docs.
- **100% test pass:** Run `npm test` and confirm all 7 test suites pass with `0` failures before opening a pull request.

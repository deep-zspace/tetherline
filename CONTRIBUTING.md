# Contributing

Thanks for helping! Some ground rules:

- **No runtime dependencies.** The extension, bridge and web app use only Node built-ins and browser APIs, which keeps installs small and the supply chain short. Discuss in an issue first if you think one is needed.
- **No build step** for the extension and web app. The Android app builds with the SDK command-line tools (`android/build.sh`).
- **Run the tests:**
  ```bash
  node --test test/unit.test.js
  ```
  For changes to the tap or the live sync, also run the end-to-end tests against a real `claude` (see the header of `test/sync-e2e.js`).
- **Keep it safe by default:** never weaken pairing or auth, never put keys in URLs or logs, and escape everything Claude prints before rendering it.
- **Branding:** Tetherline is independent of Anthropic. Don't add Anthropic or Claude logos or brand visuals. Refer to Claude Code only to say what Tetherline works with.

Code style: plain modern JavaScript (`'use strict'`, CommonJS in the extension), small functions, and comments that explain *why*.

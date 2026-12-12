# Releasing

Releases are cut from git tags by `.github/workflows/release.yml`.

1. Bump `version` in `extension/package.json` and add an entry to `extension/CHANGELOG.md`. The Android version is derived from it.
2. Commit, then tag and push:
   ```bash
   git tag v0.5.1 && git push origin main v0.5.1
   ```
3. The workflow:
   - checks the tag matches `package.json`,
   - runs the tests,
   - builds `tetherline-<v>.vsix` and the signed `tetherline-<v>.apk`,
   - creates a GitHub Release with both files and `SHA256SUMS.txt`.

   It also publishes to the VS Code Marketplace and Open VSX when their tokens are set.

The web app on GitHub Pages redeploys automatically when `extension/web/` changes on `main` (`.github/workflows/pages.yml`).

## Repository secrets

| Secret | Used for |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | Release signing key (`base64 -w0 release.jks`). Keep a backup: Android only installs updates signed with the same key. |
| `ANDROID_KEYSTORE_PASSWORD` | Its password |
| `ANDROID_KEY_ALIAS` | Its key alias |
| `VSCE_PAT` | *(optional)* Azure DevOps token with Marketplace → Manage scope, for publisher `tetherline` |
| `OVSX_PAT` | *(optional)* Open VSX access token for namespace `tetherline` |

## Publishing to the VS Code Marketplace (one-time setup)

1. Sign in at https://marketplace.visualstudio.com/manage with a Microsoft account and create the publisher **`tetherline`**.
2. At https://dev.azure.com, create a personal access token: organisation **All accessible organizations**, scope **Marketplace → Manage**.
3. Save it as the `VSCE_PAT` repository secret:
   ```bash
   gh secret set VSCE_PAT
   ```
   The next tag publishes automatically.

## Publishing to Open VSX (VSCodium, Cursor and others; one-time setup)

1. Sign in at https://open-vsx.org with GitHub, sign the publisher agreement, and create an access token.
2. Create the namespace:
   ```bash
   npx ovsx create-namespace tetherline -p <token>
   ```
3. Save the token:
   ```bash
   gh secret set OVSX_PAT
   ```

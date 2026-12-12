<p align="center"><img src="extension/media/icon.png" width="96" alt="Tetherline icon"></p>

<h1 align="center">Tetherline</h1>

<p align="center"><b>A phone remote for Claude Code.</b> Live-synced with the VS Code panel and self-hosted, on any provider.</p>

<p align="center">
<a href="https://github.com/deep-zspace/tetherline/actions/workflows/ci.yml"><img src="https://github.com/deep-zspace/tetherline/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
<a href="https://github.com/deep-zspace/tetherline/releases"><img src="https://img.shields.io/github/v/release/deep-zspace/tetherline" alt="Release"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT"></a>
</p>

Claude Code's own Remote Control needs a claude.ai account. Tetherline gives you the same thing for any provider: **Amazon Bedrock, Google Vertex AI or the Anthropic API**. It runs on your computer, so your code and conversations never pass through a third-party server.

Your phone and the Claude tab in VS Code drive the **same session at the same time**:

- **Messages:**
  - What you type on the phone appears in the VS Code chat, and the reverse.
  - Text and thinking stream live.
  - Markdown, tables, code and images render as they do in VS Code.
- **Approvals, plans and questions** show the same options as VS Code on both devices. Whichever you answer first wins and the other one closes. The phone notifies you when Claude needs you.
- **Session controls:**
  - Model, effort, ultracode, thinking and fast mode.
  - Permission modes: Manual, Accept edits, Plan, Auto and Don't ask.
  - Output style, slash commands, MCP toggles, context usage, Stop, and sending a task to the background.
- **Agents:** a live agent map, every agent's transcript, background tasks, and agent hand-backs shown as they are in the panel.
- **Several computers in one app,** each with its own sessions. Start or reopen a session from the phone, and it opens as a real Claude tab in VS Code.
- **Input:** voice (Android), camera and photo attachments.

```
 Phone / browser ──WebSocket──► Bridge (in VS Code) ◄──unix socket──► tap ◄──stdio──► claude
   (Tailscale or LAN)              :8765                                ▲              one process
                                                                        └──── VS Code Claude panel
```

## Install

There are three parts: the **VS Code extension** on each computer, and on the phone either the **Android app** or the **web app**.

### 1. VS Code extension (each computer)

Download `tetherline-<version>.vsix` from the [latest release](https://github.com/deep-zspace/tetherline/releases/latest), then:

```bash
code --install-extension tetherline-0.5.0.vsix
```

Reload VS Code. Tetherline starts its bridge, turns on live sync for every Claude tab, and adds a **Remote** item to the status bar. Tabs that were already open switch over after their current reply.

Live sync needs macOS or Linux. On Windows, use VS Code with WSL.

### 2. Phone

- **Android app:** download `tetherline-<version>.apk` from the release, open it on the phone and allow the install. It keeps the connection alive in the background, notifies you when Claude needs you, and supports voice and the camera.
- **Web app:** open the computer's address (for example `http://10.0.0.5:8765`) in any phone browser and add it to your home screen. There is also a hosted copy at **https://deep-zspace.github.io/tetherline/** that can drive several computers at once, as long as they're served over HTTPS (see below).

### 3. Pair

In VS Code, click **Remote** → **Pair a phone**. In the app, enter the address and the 8-character code (letters and digits, like `K7QF-9XWM`). Each phone gets its own key, and you can revoke keys under **Remote** → **Paired devices**.

## Use it from anywhere

### Sign in with GitHub (relay)

No Tailscale, no open ports: the computer dials out to a Tetherline relay, and the phone signs in with the same GitHub account.

1. In VS Code, run **Tetherline: Sign In with GitHub (Use Anywhere)** and enter the relay address (self-hosted, see [docs/relay.md](docs/relay.md)). VS Code shows a short code; enter it at `github.com/login/device`.
2. On the phone (the hosted web app or the Android app), tap **Sign in with GitHub**.
3. Approve the phone once: VS Code and the phone show the same 12-character safety code. Check they match, tap **The code matches** on the phone and **Allow** in VS Code.

Everything between the phone and the computer is end-to-end encrypted (ECDH P-256 + AES-GCM). The relay only routes ciphertext; it never sees your messages, code, approvals or Claude credentials. The safety code is built from both keys and fresh commit/reveal nonces, so even a malicious relay can't sit in the middle unnoticed. Being signed in to GitHub is not enough: every phone is approved on each computer, and both sides pin each other's keys. Details: [docs/relay-protocol.md](docs/relay-protocol.md).

### Tailscale

The simplest secure setup is [Tailscale](https://tailscale.com) (free for personal use). Install it on the computer and the phone, sign both into the same account, and pair using the computer's Tailscale address (`100.x.y.z:8765`). Traffic is end-to-end encrypted with WireGuard and never exposed to the internet.

For HTTPS, which the hosted web app and browser voice input need, let Tailscale put a certificate in front of the bridge:

```bash
tailscale serve --bg 8765
```

Then pair with `https://<computer>.<tailnet>.ts.net`, and set `tetherline.publicUrl` to that address so the pairing screen shows it.

To keep the bridge off your LAN entirely, set `tetherline.host` to the computer's Tailscale IP.

For other options, see [docs/internet-access.md](docs/internet-access.md).

## Security

- **Pairing:** one-time 8-character codes of letters and digits (40 bits; 5 minutes, single use, limited guesses, rate limited) are exchanged for a random 256-bit key per device. Only the key's SHA-256 is stored, in `~/.tetherline/config.json` (mode 600).
- **Failed sign-ins:** 30 per 10 minutes per IP, then that IP is blocked.
- **Local-only parts:** the hook endpoint, the VS Code panel's key and the tap socket only work from the computer itself. The socket also lives in an owner-only folder and needs a secret.
- **Bypass permissions** is refused unless you enable `tetherline.allowBypassPermissions`.
- **Web page hardening:** strict CSP, `nosniff` and `no-referrer`. Everything Claude prints is escaped.

Details are in [docs/architecture.md](docs/architecture.md). To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Build from source

No dependencies and no build step for the extension and web app. They're plain JavaScript on Node built-ins.

```bash
scripts/package-extension.sh                     # dist/tetherline-<version>.vsix
```
```bash
android/build.sh                                 # android/Tetherline.apk (JDK 17 + Android SDK 35, no Gradle)
```
```bash
scripts/build-web.sh                             # dist/web, the hosted web app
```
```bash
node --test test/unit.test.js                    # unit and bridge tests
```
```bash
node extension/bridge/standalone.js --pair       # run the bridge without VS Code
```

The end-to-end tests in `test/*-e2e.js` drive a real `claude` through the tap. See the header of each file.

| Path | |
|---|---|
| `extension/` | VS Code extension: `extension.js` (activation, live sync, pairing UI) |
| `extension/bridge/` | Bridge server, process tap, auth, WebSocket, transcripts, agents |
| `extension/web/` | The phone UI, served by the bridge, bundled in the Android app and hosted on Pages |
| `android/` | Native Android shell: WebView, voice, notifications, background service, camera |
| `docs/` | Architecture, internet access plan, release process |

## Project status and contributing

Tetherline is young and changing fast. Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Releases are cut from tags; see [docs/releasing.md](docs/releasing.md).

## Not affiliated with Anthropic

Tetherline is an independent open-source project, released under the [MIT license](LICENSE). It is **not affiliated with, endorsed by or sponsored by Anthropic**. Claude and Claude Code are trademarks of Anthropic, PBC, and are used here only to say what Tetherline works with.

Tetherline does not include, modify or redistribute Claude Code. It runs the Claude Code you already have installed, through the extension's documented `claudeCode.claudeProcessWrapper` setting, with your existing sign-in or provider. It does not offer or proxy a Claude login. You are responsible for following the terms of your Claude Code license and model provider.

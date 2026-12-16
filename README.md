<p align="center"><img src="extension/media/icon.png" width="96" alt="Tetherline icon"></p>

<h1 align="center">Tetherline</h1>

<p align="center"><b>Remote control for Claude Code, from your phone.</b><br>
Works with <b>Amazon Bedrock</b>, <b>Google Vertex AI</b> and the <b>Anthropic API</b>. Live-synced with the VS Code panel. Self-hosted, end-to-end encrypted, open source.</p>

<p align="center">
<a href="https://github.com/deep-zspace/tetherline/actions/workflows/ci.yml"><img src="https://github.com/deep-zspace/tetherline/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
<a href="https://github.com/deep-zspace/tetherline/releases"><img src="https://img.shields.io/github/v/release/deep-zspace/tetherline" alt="Release"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT"></a>
<a href="https://deep-zspace.github.io/tetherline/"><img src="https://img.shields.io/badge/web%20app-open-f9bb1f" alt="Web app"></a>
</p>

<p align="center">
<img src="docs/screenshots/home.jpg" width="19%" alt="Home: sessions on your computers">
<img src="docs/screenshots/timeline.jpg" width="19%" alt="Conversation timeline with a diff">
<img src="docs/screenshots/approval.jpg" width="19%" alt="Approve a command from the phone">
<img src="docs/screenshots/agent-map.jpg" width="19%" alt="Agent map with workflows and subagents">
<img src="docs/screenshots/reply.jpg" width="19%" alt="Markdown, tables and highlighted code">
</p>

Claude Code's built-in Remote Control needs a claude.ai subscription login. **Tetherline gives you remote control on any provider**, including Claude Code on AWS Bedrock or Vertex, through the copy of Claude Code you already run in VS Code.

Your phone and the Claude tab in VS Code drive **the same session at the same time**. There's nothing to hand over or take back.

- **Watch it work, live.** Replies and thinking stream as they're written. Every step sits on a timeline: commands with their output, file reads with line numbers, edits as real diffs (word-level, split view on wide screens), searches, web lookups, todos.
- **Approve from anywhere.** Permission prompts, plans and Claude's questions arrive as cards that show exactly what will happen: the command, the diff or the plan. The options are the same as in VS Code ("Yes, and use auto mode", "No, keep planning", "Tell Claude what to do instead"), and you get a notification when Claude needs you.
- **Full control:**
  - Model, effort, ultracode, thinking, fast mode and output style.
  - Permission modes: Manual, Accept edits, Plan, Auto and Don't ask.
  - Slash commands, MCP servers, context usage, Stop, and sending a task to the background.
- **See every agent.** A live agent map draws the orchestrator, workflows, agents, subagents and background tasks as a graph you can pan and zoom. Tap any one to read its conversation.
- **Preview what Claude makes.** HTML pages, SVG, Markdown and images render right on the phone, sent end-to-end encrypted and shown in a locked-down frame (no scripts, no network). Published artifacts get a card with an Open button, and links in command output are tappable.
- **Undo and inspect.** Rewind Claude's file edits to any of your messages, see every changed file with its diffs, ask a side question without interrupting, and check usage and plan limits, permission rules, hooks, skills and memory.
- **Organized.** VS Code, terminal and Claude app sessions are kept apart, searchable and pinnable. On a tablet or desktop the list sits beside the conversation. A task for an offline computer waits and starts when it's back.
- **All your computers in one app.** Start or reopen sessions on any of them; each opens as a real Claude tab in VS Code.
- **Always reachable (optional).** Turn on **Keep running when VS Code is closed** and a small background service takes over while VS Code is closed, so you can start a session from your phone any time the computer is on. A new phone can be approved from a phone you already approved.
- **Notifications** when Claude needs you, in the Android app and, with Web Push, in the web app even when it's closed.
- **Your phone's input:** voice, camera and photos.

## Quick start (2 minutes)

1. **On each computer:** install the VS Code extension from the [latest release](https://github.com/deep-zspace/tetherline/releases/latest):
   ```bash
   code --install-extension tetherline-0.9.3.vsix
   ```
   Reload VS Code. A **Remote** item appears in the status bar.
2. **Sign in:** click **Remote** → **Sign In with GitHub (Use Anywhere)**.
3. **On your phone:** install the Android app (the `.apk` in the release) or open **https://deep-zspace.github.io/tetherline/**, then tap **Sign in with GitHub**.
4. **Approve the phone once:** check that VS Code and the phone show the same 12-character code, then tap **Allow**.

That's it: no Tailscale, no port forwarding, no IP addresses. Prefer to keep everything on your own network? Pair over Wi-Fi or Tailscale instead (see below).

## How it compares

| | Claude Code Remote Control | Tetherline |
|---|---|---|
| Works with Bedrock, Vertex, API keys | No (claude.ai login) | **Yes** |
| Same live session as the VS Code panel | — | **Yes** |
| Self-hostable, open source | No | **Yes** (MIT) |
| End-to-end encrypted relay | — | **Yes**, plus a LAN/Tailscale mode with no relay at all |
| Android app, web app | Claude app | **Both**, plus several computers in one app |

## FAQ

**Can I control Claude Code from my phone if I use AWS Bedrock?** Yes, that's what Tetherline was built for. It drives your existing Claude Code process, whatever provider it's signed in with.

**Does my code go through your servers?** No. On Wi-Fi or Tailscale the phone talks straight to your computer. With GitHub sign-in the relay only forwards end-to-end encrypted messages: it can't read your code, chats or approvals, and never sees Claude credentials.

**Does it work with Claude Code in the terminal?** VS Code sessions are fully live-synced. Terminal sessions can be mirrored with hooks (**Remote → Mirror terminal sessions**).

**Dev containers?** Install the extension inside the container too (VS Code keeps a separate copy of each extension there): open the Extensions view in the container window and install the `.vsix`, or add it to `devcontainer.json`. The container and the host then show up as two computers.

**iPhone?** The web app works in Safari and can be added to the home screen, where it can also get notifications (iOS 16.4 or later). A native iOS app is on the roadmap.

**Can I start a session when VS Code is closed?** Yes, if you turn on **Remote** → **Keep running when VS Code is closed**. It installs a user service (systemd or launchd) that runs the same bridge with VS Code's own runtime. On Linux it stops when you log out unless you enable lingering (`loginctl enable-linger`).

## Install

There are three parts: the **VS Code extension** on each computer, and on the phone either the **Android app** or the **web app**.

### 1. VS Code extension (each computer)

Download `tetherline-<version>.vsix` from the [latest release](https://github.com/deep-zspace/tetherline/releases/latest), then:

```bash
code --install-extension tetherline-0.9.3.vsix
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

1. In VS Code, run **Tetherline: Sign In with GitHub (Use Anywhere)**. It uses the public relay at `relay.tetherline.workers.dev` by default; you can [run your own](docs/relay.md) and set `tetherline.relayUrl`. VS Code shows a short code; enter it at `github.com/login/device`.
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

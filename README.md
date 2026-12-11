# Claude Remote

Control Claude Code on your computer from your phone, on **any provider**: Amazon Bedrock, Google Vertex or the Anthropic API. It works like Remote Control, but self-hosted, with nothing going through anyone else's servers.

**Live-synced with the Claude Code VS Code extension.** Your phone and the VS Code Claude tab drive the *same* session, at the same time:

- Messages typed on the phone show up in the VS Code chat, and the reverse.
- Approvals (edits, commands, plans, Claude's questions) appear on both devices; whichever you answer first wins, and the other one closes.
- Model, effort and permission mode changes (Ask, Accept edits, Plan, Auto) apply to the open session.
- Slash commands, skills and plugins all work, plus compact, context usage, MCP server toggles, Stop and Ctrl+B background.
- Live streaming text and thinking, tool calls with diffs, todo lists and cost.
- Voice input (native in the Android app) and photo attachments.
- Start a new session from the phone, or reopen a past one: it opens as a real Claude tab in VS Code.
- Optional: mirror `claude` running in a terminal (hooks), with approvals and replies from the phone in Away mode.

```
 Phone app ──HTTP+SSE──► Bridge (inside VS Code) ◄──unix socket──► tap ◄──stdio──► claude  ◄── same process
   (Tailscale / Wi-Fi)        :8765                                   ▲
                                                                      └── VS Code Claude panel (stdio)
```

## How it works

The official Claude Code extension has a setting, `claudeCode.claudeProcessWrapper`: an executable it launches `claude` through. Claude Remote sets it to a tiny wrapper (`~/.claude-remote/bin/claude-remote-wrap`) that runs **the tap** (`tap.js`). The tap starts the real `claude` and forwards every byte between it and the VS Code panel, unchanged. It also mirrors the conversation to the bridge and lets the bridge inject into that same process:

- **Phone messages** are written to Claude's input. The CLI echoes them (the extension runs it with `--replay-user-messages`), so the VS Code chat shows them.
- **Permission prompts** go to both devices. When the phone answers, the tap answers Claude and closes the VS Code dialog, and drops VS Code's late reply.
- **Controls** (`set_permission_mode`, `apply_flag_settings` for model and effort, `interrupt`, `get_context_usage`, `mcp_status`/`mcp_toggle`, `background_tasks`, `rename_session`) go over Claude Code's own control channel, the protocol the Agent SDK uses.

Live sync is always on. There's nothing to toggle: the extension keeps the setting in place for every window.

Safety: if the bridge is down, the tap is a plain pipe. If the tap itself can't start, the wrapper runs `claude` directly. Anything that isn't a chat session (sign-in, probes, subcommands) passes straight through.

When no VS Code window has the session's folder open, the bridge runs the session itself with the same `claude` binary, your settings, CLAUDE.md, MCP servers, skills and Bedrock config. When you later open that session in VS Code, the bridge copy closes and VS Code takes over, so it never forks.

## Install

```bash
cd ~/data/projects/claude-remote && ./package-vsix.sh
```
```bash
code --install-extension ~/data/projects/claude-remote/claude-remote-0.2.0.vsix --force
```

Reload VS Code. Claude Remote then:

- starts the bridge,
- turns on live sync for every Claude tab,
- shows a **Remote** item in the status bar.

Claude tabs that were already open switch over after their current reply.

**Android app:**

```bash
cd ~/data/projects/claude-remote/android && ./build.sh
```
```bash
adb install -r ~/data/projects/claude-remote/android/ClaudeRemote.apk
```

**Pair:** in VS Code, click **Remote** → **Pair a phone**. In the app, enter the address and the 6-digit code, or scan the QR code with the phone's camera app. A browser works too: open the address and enter the code.

**From anywhere:** use the Tailscale address (install Tailscale on the phone, same tailnet). On the same Wi-Fi, the LAN address works. If the phone can't connect, the laptop's firewall may be blocking port 8765:

```bash
sudo ufw allow from 10.0.0.0/24 to any port 8765 proto tcp
```

## Security

- **Per-device keys.** Pairing exchanges a one-time 6-digit code (valid 5 minutes, single use, limited guesses, rate limited per IP) for a random 256-bit key unique to that phone. Only its SHA-256 hash is stored (`~/.claude-remote/config.json`, mode 600). Revoke devices in VS Code (**Remote** → **Paired devices**) or from the phone's settings; a revoked device is disconnected immediately.
- **Failed auth is rate limited** (30 failures per 10 minutes per IP, then blocked).
- **Local only:** the VS Code panel's key and the hook endpoint only work from this computer. The tap and window socket (`~/.claude-remote/bridge.sock`) is owner-only and also needs a secret.
- **Strict page policy:** CSP, `nosniff`, `no-referrer`. All Claude output is escaped before rendering.
- **Bypass permissions** mode is refused unless you enable `claudeRemote.allowBypassPermissions`.
- **Traffic is plain HTTP;** use Tailscale (WireGuard-encrypted) when you're not on a network you trust. To keep the bridge off your LAN entirely, set `claudeRemote.host` to your Tailscale IP.

## Settings

| Setting | Default | |
|---|---|---|
| `claudeRemote.port` | 8765 | |
| `claudeRemote.host` | 0.0.0.0 | e.g. your Tailscale IP to keep the bridge off the LAN |
| `claudeRemote.idleMinutes` | 30 | Bridge-run sessions stop their process when idle (they resume on your next message) |
| `claudeRemote.claudePath` | auto | `claude` used for bridge-run sessions |
| `claudeRemote.publicUrl` | | e.g. `https://box.tailnet.ts.net` from `tailscale serve`; also enables browser voice |
| `claudeRemote.allowBypassPermissions` | false | |
| `claudeRemote.desktopNotifications` | true | Show phone-session approvals in VS Code too |
| `claudeRemote.holdMinutes` | 55 | Terminal sessions in Away mode: how long they wait for the phone |

## Development

- `extension/`: the VS Code extension. `bridge/` holds the server, tap, auth and the socket server; `web/` is the phone UI. Plain JavaScript, no dependencies, no build step.
- `android/`: a native WebView shell (voice, notifications, background connection, photo picker, QR deep links). `./build.sh` builds it with the SDK command-line tools only (no Gradle).
- `test/sync-e2e.js`: an end-to-end test that drives the real `claude` through the tap like the VS Code extension does, and checks messages, approvals in both directions, mode, effort, context and interrupt from a phone client.
- Run the bridge without VS Code: `node extension/bridge/standalone.js --pair` prints a pairing code.

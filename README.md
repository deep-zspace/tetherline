# Claude Remote

Control Claude Code on your computer from your phone, on **any provider**: Amazon Bedrock, Google Vertex, or the Anthropic API. Like Remote Control, but self-hosted, with nothing going through anyone else's servers.

- **Full control from the phone:** model, effort, permission mode (ask / accept edits / plan / auto), every slash command, skill and plugin, stop, compact, context usage
- **Approvals:** edit diffs, Bash commands, plan review ("Ready to code?"), Claude's multiple-choice questions
- **Live streaming** of Claude's text and thinking, tool calls with results, todo lists, cost
- **Voice input:** native speech recognition in the Android app
- **Desktop sessions too:** sessions running in the official Claude Code VS Code extension or the terminal show up live, and you can approve, reply or take them over from the phone
- Light and dark themes that look and feel like the Claude app. On a desktop browser, the app is shown in a phone frame.

```
 Phone (Android app / browser)                 Your computer
 ┌──────────────────────┐      HTTP + SSE      ┌──────────────────────────────────────────┐
 │ Claude Remote UI      │ ◄──────────────────► │ VS Code extension = bridge server :8765  │
 │ sessions · approvals  │   (Tailscale / LAN)  │   ├─ owned sessions: claude -p stream-json│
 │ model/effort/mode     │                      │   │   (full control channel)             │
 │ voice · notifications │                      │   └─ /hook ◄─ curl hooks in ~/.claude/    │
 └──────────────────────┘                      │        settings.json (every other session)│
                                               └──────────────────────────────────────────┘
```

## How it works

There are two ways a session can be connected.

1. **Owned sessions (full control).** When you start a session from the phone, or tap **Take full control**, the bridge runs `claude` itself. It uses the same binary, `~/.claude` settings, CLAUDE.md, MCP servers, skills and Bedrock config as everywhere else, over the CLI's `stream-json` control channel (the protocol the official Agent SDK uses). That channel supports `set_model`, effort, `set_permission_mode`, `interrupt`, slash commands, context usage and `can_use_tool` approvals, so the phone can do everything the desktop can. Sessions are normal Claude Code sessions: `claude --resume <id>` or the VS Code extension can pick them up again later.

2. **Mirrored sessions (hooks).** **Install hooks** adds small `curl` hooks to `~/.claude/settings.json`, so every Claude Code session (VS Code extension, terminal, JetBrains) reports to the bridge. The phone sees the live transcript. With **Away** on, approvals, questions and plan reviews come to the phone, and when Claude finishes a turn it waits for your reply from the phone (delivered through a Stop hook). Messages you send while Claude is working are fed in at its next step. If the bridge isn't running, the hooks silently do nothing.

## Install

### 1. VS Code extension

```bash
cd ~/data/projects/claude-remote && ./package-vsix.sh
```
```bash
code --install-extension ~/data/projects/claude-remote/claude-remote-0.1.0.vsix
```

Reload VS Code. A **Remote** item appears in the status bar. Click it for the menu:

- **Install / update Claude Code hooks** (needed only for mirroring desktop sessions; restart running Claude sessions afterwards)
- **Pair a phone (QR code)**
- **Away mode** (also `Ctrl+Alt+R`)
- **Open Claude Remote panel in VS Code**: the same full-control UI, inside VS Code

No VS Code? Run the bridge directly: `node extension/bridge/standalone.js --install-hooks`.

### 2. Android app

```bash
cd ~/data/projects/claude-remote/android && ./build.sh
```
```bash
adb install -r ~/data/projects/claude-remote/android/ClaudeRemote.apk
```

(Or copy `ClaudeRemote.apk` to the phone and open it.) Then scan the **Android app** QR code from VS Code's pairing screen with the phone camera. It opens the app already paired.

Instead of the app, you can open the **browser** QR link in Chrome and choose *Add to Home screen*. Voice then uses the keyboard's mic, because browsers only allow the speech API over HTTPS.

### 3. Reaching your computer from anywhere

Use **Tailscale** (already on this machine): install it on the phone, sign in to the same tailnet, and pick the *Tailscale* address on the pairing screen. Traffic is end-to-end encrypted and works on cellular. On the same Wi-Fi, the LAN address works too.

## Security

- Every API call needs a 192-bit token, which is in the QR code. **Regenerate access token** in the menu revokes it.
- The hook endpoint only accepts requests from localhost with a separate secret.
- Plain HTTP is fine over Tailscale, which encrypts traffic. On shared Wi-Fi, prefer Tailscale, or set `claudeRemote.host` to your Tailscale IP so the bridge isn't exposed on the LAN at all.
- *Bypass permissions* mode is hidden unless you enable `claudeRemote.allowBypassPermissions`.

## Settings

| Setting | Default | |
|---|---|---|
| `claudeRemote.port` | 8765 | Re-install hooks after changing |
| `claudeRemote.host` | 0.0.0.0 | e.g. your Tailscale IP to restrict exposure |
| `claudeRemote.claudePath` | auto | Path to `claude` |
| `claudeRemote.holdMinutes` | 55 | How long a desktop session waits for the phone |
| `claudeRemote.idleMinutes` | 30 | Idle phone-run sessions stop their process (resume on next message) |
| `claudeRemote.publicUrl` | | e.g. `https://box.tailnet.ts.net` from `tailscale serve` (also enables browser voice) |
| `claudeRemote.allowBypassPermissions` | false | |
| `claudeRemote.desktopNotifications` | true | Remote approvals also pop up in VS Code |

## Limitations

- Model, effort and mode can't be changed inside a session that's open in the **official** VS Code Claude panel (that UI has no remote API). Use **Take full control**: the session continues in Claude Remote (phone or the VS Code panel). The official panel shows the new messages when you reopen the session there.
- Desktop-session replies while Claude is idle require Away mode (the session waits for you). Otherwise, sending a message takes the session over.
- Claude Code only. Other agents in VS Code (Copilot, etc.) don't expose a control surface.

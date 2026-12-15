# Tetherline: a phone remote for Claude Code

<p>
<img src="https://raw.githubusercontent.com/deep-zspace/tetherline/main/docs/screenshots/timeline.jpg" width="24%" alt="Conversation timeline with a diff">
<img src="https://raw.githubusercontent.com/deep-zspace/tetherline/main/docs/screenshots/approval.jpg" width="24%" alt="Approve a command from the phone">
<img src="https://raw.githubusercontent.com/deep-zspace/tetherline/main/docs/screenshots/agent-map.jpg" width="24%" alt="Agent map">
<img src="https://raw.githubusercontent.com/deep-zspace/tetherline/main/docs/screenshots/reply.jpg" width="24%" alt="Markdown and code">
</p>

Tetherline lets you drive the Claude Code session in VS Code from your phone. It works with **any provider**: Amazon Bedrock, Google Vertex AI or the Anthropic API. It runs on your own machine, so nothing goes through anyone else's servers.

Your phone and the Claude tab in VS Code control the **same session at the same time**. Nothing switches over and there's no hand-back.

- **Messages:** what you type on the phone appears in the VS Code chat, and the reverse. Replies and thinking stream live.
- **Approvals, plans and questions** appear on both devices, with the same options as VS Code ("Yes, and use auto mode", "No, keep planning", "Tell Claude what to do instead"…). Whichever device you answer on first wins.
- **Session controls:**
  - Model, effort, ultracode, thinking, fast mode and output style.
  - Permission modes: Manual, Accept edits, Plan, Auto and Don't ask.
  - Slash commands, Stop, and sending a task to the background.
- **Agents:** the agent map, each agent's transcript, background tasks and agent hand-backs.
- **Images and attachments:** images Claude reads or you attach, plus camera and photo uploads.
- **Several computers and sessions in one app.** Start or reopen a session from the phone, and it opens as a real Claude tab in VS Code.

## Get started

1. Install this extension and reload VS Code. Live sync turns on for every Claude tab, and a **Remote** item appears in the status bar.
2. Click **Remote** → **Pair a phone**.
3. On your phone, open the address shown, or use the Android app from the [releases page](https://github.com/deep-zspace/tetherline/releases). Then enter the 8-character code (letters and digits, like `K7QF-9XWM`).

Away from home, run **Tetherline: Sign In with GitHub (Use Anywhere)**: this computer connects out to a Tetherline relay (you enter a short code on github.com), and your phone signs in with the same GitHub account. You approve each phone here once after checking that both screens show the same safety code. Messages are end-to-end encrypted; the relay only sees ciphertext. Or use [Tailscale](https://tailscale.com) on both devices and pair with the Tailscale address.

## How it works

The Claude Code extension can start Claude through a wrapper program (`claudeCode.claudeProcessWrapper`). Tetherline sets that to a small tap. The tap:

- passes every byte between VS Code and Claude through unchanged,
- mirrors the session to a local bridge,
- lets your phone send messages, answer approvals and change settings in that same process.

If anything fails, Claude runs exactly as it would without Tetherline.

## Security

- **Pairing:** a one-time 8-character code of letters and digits (5 minutes, single use, rate limited) is exchanged for a 256-bit key unique to each device. Only a hash of the key is stored, and you can revoke devices at any time.
- **Local-only parts:** the bridge's local socket and hook endpoint are reachable from this computer only.
- **Bypass permissions** is off unless you turn it on.
- **Encryption:** traffic on your LAN is plain HTTP. Anywhere else, use the GitHub sign-in relay (end-to-end encrypted, safety-code approval per phone, pinned keys) or Tailscale, which is WireGuard-encrypted.

## Settings

| Setting | Default | |
|---|---|---|
| `tetherline.port` | 8765 | Bridge port |
| `tetherline.host` | 0.0.0.0 | For example, your Tailscale IP to keep the bridge off the LAN |
| `tetherline.publicUrl` | | For example `https://box.tailnet.ts.net` from `tailscale serve` |
| `tetherline.allowBypassPermissions` | false | |
| `tetherline.idleMinutes` | 30 | Phone-started sessions stop their process when idle |
| `tetherline.claudePath` | auto | `claude` for sessions the bridge runs itself |

Live sync needs macOS or Linux; on Windows, use WSL.

## Not affiliated with Anthropic

Tetherline is an independent open-source project (MIT). It is not affiliated with, endorsed by or sponsored by Anthropic. Claude and Claude Code are trademarks of Anthropic, PBC.

Tetherline does not include or modify Claude Code. It runs the Claude Code you already have, with your existing sign-in or provider. You are responsible for following your provider's terms.

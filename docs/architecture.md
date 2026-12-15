# Architecture

```
 Phone app / browser ──WebSocket (or SSE)──► Bridge ◄──unix socket──► tap ◄──stdio──► claude
                                            (VS Code ext.)              ▲
                                                                        └──stdio──── VS Code Claude panel
```

## The tap: one process, two screens

The Claude Code VS Code extension has a setting, `claudeCode.claudeProcessWrapper`: a program it launches `claude` through, as `<wrapper> <claude binary> <flags…>`. Tetherline sets it to `~/.tetherline/bin/tetherline-wrap`. That small `sh` script runs `tap.js` with VS Code's own Node runtime (Electron, with `ELECTRON_RUN_AS_NODE=1`).

The tap starts the real `claude` and forwards every byte between it and the panel unchanged. It also mirrors the stream-json traffic to the bridge over an owner-only unix socket. Through the same socket, the bridge can inject into that process:

- **Messages from the phone** are written to Claude's stdin. The extension runs the CLI with `--replay-user-messages`, so the CLI echoes them and the VS Code chat shows them too.
- **Permission requests** (`can_use_tool`) go to every device. When the phone answers first, the tap replies to Claude, closes the VS Code dialog with `control_cancel_request`, and drops VS Code's late reply.
- **Controls** use Claude Code's own control channel, the protocol the Agent SDK uses:
  - `set_permission_mode`
  - `apply_flag_settings`, for the model, effort and ultracode
  - `interrupt`
  - `get_settings` and `get_context_usage`
  - `mcp_status` and `mcp_toggle`
  - `background_tasks` and `rename_session`

Live sync is always on. The extension re-applies the setting if something removes it. A user's existing process wrapper is kept and chained.

**Fail-safe behaviour:**

- **Bridge down:** the tap is a plain pipe.
- **Tap can't start:** the wrapper runs `claude` directly.
- **Not a chat session** (sign-in, probes, subcommands): passes straight through.

## The bridge

`extension/bridge/server.js` runs inside VS Code. One window hosts it, and other windows connect to it over the socket. It also runs standalone with `standalone.js`, or as a background service with `service.js`. It tracks three kinds of sessions:

| Kind | Source |
|---|---|
| `vscode` | A Claude tab in VS Code, through the tap |
| `owned` | Started from the phone in a folder no VS Code window has open. The bridge runs `claude` itself with stream-json. When VS Code opens that session later, the bridge copy closes, so the session never forks. |
| `hooks` | Optional mirror of `claude` running in a terminal, through Claude Code hooks |

The phone keeps **one WebSocket per computer** (`/api/ws`):

- **Server pushes** arrive as `{e, d}` frames.
- **Requests** go as `{op: 'req', id, method, path, body}` and are answered with `{e: 'res', d: {id, status, body}}`, so every REST route also works over the socket.
- **Subscriptions:** clients subscribe to sessions with `watch`.
- **Streaming:** text deltas are batched every 50 ms and always flushed before the finished message.
- **Fallback:** authenticated SSE over `fetch`.

**Background service (optional).** **Keep running when VS Code is closed** installs a user service (systemd `~/.config/systemd/user/tetherline.service`, or launchd `~/Library/LaunchAgents/dev.tetherline.bridge.plist`). It runs a private copy of the bridge from `~/.tetherline/service` with VS Code's runtime (`ELECTRON_RUN_AS_NODE=1`). The copy is refreshed when the extension updates. Only one process can host the bridge:

- The service hosts whenever the port is free.
- A VS Code window that finds the service hosting connects over the socket with `canHost: true`. Once no phone-started turn is running and nothing waits for an answer, the service stops and the window starts its own bridge.
- When the last window closes, the service hosts again within a few seconds.

Keys, paired phones and the relay sign-in live in `~/.tetherline`, so phones see the same computer either way. With VS Code closed, new phones are approved from a phone you already approved (see relay-protocol.md §3).

**File previews.** `POST /api/file {sessionId, path}` returns a file for the phone to preview. It is read-only and narrow:
- only `.html .htm .svg .md .markdown .png .jpg .jpeg .gif .webp .css`, at most 8 MB;
- only inside the session's folder, after resolving symlinks, and never under a hidden file or folder.

The phone shows images and SVG as `<img>` (no scripts), Markdown with its own renderer, and HTML in an `<iframe sandbox="">` (no scripts, forms, popups or navigation, opaque origin) with a `default-src 'none'` policy. Relative images and stylesheets are fetched the same way and inlined as `data:` URLs.

Images are stored once in an in-memory LRU (`media.js`) and sent to the phone as references. Agents (subagents, background shells and workflows) come from the CLI's `task_*` events and from `<session>/subagents/*.jsonl` (`agents.js`).

## Security model

- **Pairing:** an 8-character code of letters and digits (`XXXX-XXXX`, Crockford base32, 40 bits), valid 5 minutes, single use, 5 wrong guesses, rate limited per IP. It is exchanged for a random 256-bit device key. Only the key's SHA-256 is stored, and keys are compared in constant time.
- **Failed sign-ins:** limited per IP. Valid keys always pass.
- **WebSocket key:** sent in `Sec-WebSocket-Protocol` (`tetherline, cr.<key>`), never in the URL.
- **Local-only endpoints:** the VS Code panel's key and the hook endpoint only work from loopback. The hook secret lives in a 0600 header file, so it never appears in `ps` output.
- **The unix socket:** lives in a folder the bridge checks is owner-only, and every connection must present a secret.
- **Command-line safety:** session ids and keys are validated (`KEY_RE`), and CLI flags are passed as `--flag=value`, so a crafted id can't become a flag.
- **HTTP hardening:**
  - Strict CSP, `nosniff`, `no-referrer`, and request and header timeouts.
  - A connection cap.
  - CORS for bearer-token requests only. No cookies are ever used.
- **Bypass permissions** is refused unless the user allows it.

Traffic is plain HTTP unless you put TLS in front, for example with `tailscale serve`. Use it on a network you trust or over Tailscale.

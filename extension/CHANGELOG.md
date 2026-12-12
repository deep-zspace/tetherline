# Changelog

## 0.5.0

- Renamed from "Claude Remote" to **Tetherline**: an independent project, not affiliated with Anthropic. New icon and colours.
  Existing paired phones keep working: paired devices move from `~/.claude-remote` to `~/.tetherline` automatically.
- Settings moved from `claudeRemote.*` to `tetherline.*`.
- Web app can be hosted on its own (GitHub Pages) and drive any HTTPS bridge.
- Unit and bridge tests in CI; releases build the `.vsix` and a signed APK.

## 0.4.1

- Fixed a stray copy of the last streamed words (and the cursor) at the end of a finished reply.

## 0.4.0

- Panel parity on the phone: agent map and agent transcripts, images, plan and permission options as in VS Code,
  effort, ultracode, thinking and fast toggles, output style, context and prompt-cache indicators, camera.
- One WebSocket per computer for all live traffic, with an authenticated SSE fallback.

## 0.3.0

- Always-on live sync with the Claude Code VS Code panel via `claudeCode.claudeProcessWrapper`.
- Multiple computers in one app, dark mode by default, per-device keys and one-time pairing codes.

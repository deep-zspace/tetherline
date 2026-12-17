# Changelog

## 0.9.4

Found by testing on a real phone (Galaxy S24 Ultra):
- **Android: the app could crash when you turned the screen off and on quickly.** Its background
  connection service was stopped before Android let it start, which Android treats as a crash. The service is
  now asked to stop itself, after it has started properly.
- **Agent map: tapping an agent in Graph view opened it and closed it again at once.** The tap's follow-up
  click landed on the backdrop of the (shorter) agent sheet. That click is now ignored, so the agent opens and
  stays open.
- Agents with a result summary no longer show up as the "N more earlier" box.
- Finished shell commands from older computers no longer crowd the map; the map fits itself even when it
  was opened with the screen off.
- An agent's prompt shows as formatted text in its transcript.
- "Background command … completed (exit code 0)" reads as one tidy line: what ran, and how it ended.
- A computer running a Tetherline extension older than 0.8 is now flagged in the app (they don't report a
  version), and "Unknown action" from an older extension says to update it instead.

## 0.9.3

Fixes from a second full review, mostly around the background service and the dev container port fallback:
- **Updates never interrupt a phone-started turn.** New files and settings are staged, and the background
  service restarts itself once nothing is running. Its settings now live in `~/.tetherline/service.json`, so
  changing them doesn't touch the systemd unit or launch agent. Services from 0.9.2 are restarted once.
- **Stop the bridge** now also keeps the background service off, until you start it again.
- **Away mode** is shared by VS Code and the background service (`~/.tetherline/away`).
- The background service uses the same port fallback as VS Code (a dev container's forwarded bridge no longer
  keeps it from running), and a VS Code window joins this computer's bridge on whatever port it runs.
- **Terminal hooks follow the bridge's port** (`~/.tetherline/port`), so they never reach another environment's
  bridge. Out-of-date hooks get a one-time prompt to update.
- New-phone approval cards use the time left as the computer counts it, so a phone whose clock is off still
  sees them, and they disappear when that computer goes offline.
- Agent maps with a loop in their parent links no longer hang.
- Smaller: systemd quoting of `$`, a clearer message when no port is free (with retries), activation no longer
  waits on slow ports.

## 0.9.2

**Security** (from a full code review):
- Text from Claude or a tool could break out of a link and add an event handler. The markdown renderer now
  keeps everything it generates out of reach of the next rule, with a regression test for the payloads.
- The Android app now has the same content security policy as the web app, so even a missed bug of that
  kind can't run code there.
- Pairing links and QR codes (`tetherline://pair`, `#add=`) no longer pair by themselves: they fill in the
  form with the address, and you tap Pair.
- A second VS Code window checks the bridge socket's folder is private before sending its secret.
- File previews: links inside a previewed page can't navigate anywhere, and asset downloads are limited
  (24 files, 12 MB, three at a time). The size limit is enforced on what's actually read.

**Agent map:**
- Tapping a node in the graph opens it reliably (a finger's small movement no longer counts as a drag).
- The list scrolls properly and no longer overlaps "Running in the background".
- Agents keep their name; what they're doing right now ("Editing tests/test-can.sh") shows underneath.
- Running and newest agents come first; very large maps draw the 24 most relevant boxes and sum up the rest.
- Session titles no longer start with VS Code's `<ide_opened_file>` context.

**VS Code:**
- A Tetherline bridge in a dev container no longer blocks the one on the host. VS Code forwards the
  container's port to the host, and the host used to mistake it for its own bridge. Now it recognizes the
  other environment and uses the next port.

**Other fixes:** previews of artifacts in Claude's scratchpad; Markdown links inside a previewed file; photos
sent to a terminal session are refused with a clear message instead of dropped silently; emoji split across
transcript reads; links ending in `)`; the artifact card opens the artifact's own link.

## 0.9.1

- **Preview files Claude makes, on the phone:** HTML pages, SVG, Markdown and images. Tap **Preview** on a
  Write or Edit step, in the Changes panel, or tap a file name Claude mentions (like `out/report.html`).
  - The computer sends the file end-to-end encrypted. It only serves files inside the session's folder (symlinks
    resolved), never hidden files, only these kinds, up to 8 MB.
  - HTML opens in a frame with no permissions: no scripts, forms, popups or navigation, an origin of its own and
    no network, so a page can't see the app or phone home. Its own images and stylesheets are inlined. You can
    switch to the source.
- **Artifact card:** when Claude publishes an artifact you get its title and description with **Open** and
  **Preview here**, instead of a raw tool call.
- **Links in tool output are tappable** (command output, fetch results, tool inputs).

## 0.9.0

- **Keeps running when VS Code is closed** (opt in: **Remote** → **Keep running when VS Code is closed**). A small
  user service (systemd on Linux, launchd on macOS) hosts the bridge whenever no VS Code window does, with the
  same keys, phones and relay sign-in. Start sessions from the phone any time the computer is on. When you open
  VS Code it takes the bridge back as soon as nothing is mid-turn, so its tabs, pairing screen and prompts work
  as before.
- **Approve a new phone from a phone you already approved.** The request shows up on your other phones with the
  safety code to compare, so you don't need VS Code to add a phone. VS Code still asks too.
- **Notifications with the web app closed** (Web Push, Settings → **Notify when the app is closed**). The relay
  sends an empty push to phones that are offline when Claude needs you; nothing about your session is in it. Each
  account gets its own push key, made by the relay. The Android app keeps its own notifications.
- **Agent map as a graph:** the orchestrator, workflows, agents and background tasks laid out as a tree you can
  pan and zoom, with live edges, status colours and a list view.
- **New colours:** graphite background with the gold accent, and a colour per kind of step (reads, edits,
  commands, web, agents, MCP, plans) across the timeline, cards, menus, settings and the status line.
- Approval cards show what kind of tool is asking. The status line shows the step Claude is on right now.
- Compact composer on narrow phones (nothing gets cut off).

## 0.8.0

- **Everything the VS Code panel can do, from the phone:**
  - **Rewind files** to before any of your messages, with a preview of what changes. Tap one of your messages,
    or use the session menu.
  - **Ask on the side:** a quick question that doesn't interrupt Claude.
  - **Usage and limits:** session cost and lines changed, plan limits with reset times, a per-model breakdown.
  - **Read-only views:** plan, permission rules, hooks, skills (tap to use one), memory files, and Claude Code's status.
  - **Agents and tasks:** stop a running agent or background task, and read a background task's live output.
  - **Composer:** cancel a queued message before Claude reads it, and suggested next prompts as a tap-to-use chip.
  - **MCP:** reconnect a failing server, sign in to one that needs it.
  - **Export** the conversation as text.
- **Session menu** reorganized into This session, Controls, Setup and Session.
- **Changes panel:** every file Claude changed, with its diffs and a jump to the step.
- **Home:** search, separate VS Code, Terminal and Claude app sessions (from Claude Code's own records), pinned
  sessions, "Running now", and recent sessions grouped by day.
- **Offline computers:** queue a task and it starts by itself when the computer is back online.
- **New task screen** redesigned: the task first, then computer and folder chips, then model, effort and mode.
- **Tablets and desktops:** the session list sits beside the conversation.
- **Instant open:** recent conversations show at once from this device, then refresh. They're cleared when
  a computer is removed or you sign out.
- **Update notices** in the app and in VS Code when a newer release is on GitHub; computers running an older
  extension are flagged too.
- Live session titles, and rate-limit warnings, as Claude Code reports them.

## 0.7.0

- **Redesigned app** (see docs/design.md): bundled Instrument Sans and JetBrains Mono, Lucide icons, a 4 px
  spacing grid and a consistent radius scale.
- **Conversation timeline:** Claude's steps hang off a rail with status nodes and per-tool icons. Read results keep the
  file's own line numbers; searches show results grouped by file; long output folds; commands show their exit code.
- **Syntax highlighting** for about 30 languages, built in (no third-party code), in code blocks, commands, file reads
  and diffs. Code blocks get a language label, line numbers, a wrap toggle and copy.
- **Diff viewer:** old/new line numbers, word-level highlights, folded unchanged lines, and a side-by-side view.
- **Agent map as a tree:** orchestrator → workflows and agents → subagents, with live status, model, time and tokens;
  a running Workflow shows its agents inline in the conversation.
- **Approval cards** show what the command is for, and the exact diff or command.
- **Everything Claude records is shown:** redacted thinking, server-side web search, documents and API errors are no
  longer dropped. MCP tools have readable names.
- **Safety:** opening the model, mode, MCP, context or command menus never starts a session by itself any more;
  it asks first and warns when the conversation was active elsewhere in the last few minutes.

## 0.6.2

- **History after reopening a session is complete and in order.** Live messages the bridge remembered were
  appended after the transcript instead of merged by time, so a reopened long session ended in a wall of
  "Thought for…" rows from hours earlier. They're now placed by time, limited to the window you're viewing.
- **Agent map matches the VS Code panel:** agents from the current part of the conversation (since the last
  compaction) plus anything still running, with "Show earlier agents" for the rest. A resumed agent is no longer
  listed twice, and ordinary shell commands no longer count as background tasks (only running background ones show).
  The agent list is cached, so long sessions with hundreds of agents stay fast.
- **Session titles like VS Code's:** the title you set or the AI-generated title, not the raw first prompt.
- **Rendering:** Bash calls are titled by what they do with IN/OUT boxes; edits show +added/−removed lines;
  pasted text shows as a collapsible "Pasted text" chip; table cells no longer break words mid-character
  and wide tables scroll sideways.

## 0.6.1

- Android: while Tetherline is on screen it asks for low-latency Wi-Fi. Android's Wi-Fi power saving was adding
  about 250 ms to the first message after every pause, so replies, approvals and taps now feel immediate.
  Released automatically when you leave the app.
- Relay: a failed GitHub sign-in now says why (GitHub's error code), e.g. a wrong client secret.

## 0.6.0

- **Sign in with GitHub, use it from anywhere:** a self-hostable relay (Cloudflare Workers or Docker) forwards
  end-to-end encrypted frames between your phone and computers. No Tailscale, no open ports.
  - Computers sign in with GitHub's device flow through the relay's own OAuth app; phones with the OAuth web
    flow and PKCE. The relay never accepts GitHub tokens minted for other apps.
  - Every phone is approved once per computer with a 12-character safety code built from both keys and
    commit/reveal nonces. The phone confirms the code too, and both sides pin each other's keys.
  - Approvals are bound to the exact request on screen; the relay can't wipe a computer's key or approved
    phones, and phones can't remove other devices.
- Pairing codes are now 8 characters of letters and digits (`K7QF-9XWM`, 40 bits).
- New forest and gold colour palette.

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

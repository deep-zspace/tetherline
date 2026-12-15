# Tetherline design system

**What it is:** a remote control for a coding agent. The person holding the phone wants to know what Claude is doing right now, and to act on it (approve, steer, stop) in one tap.

The vocabulary comes from the developer's world: terminals, diffs, logs and approvals. So the app reads like a well-typeset build log, not a chat toy.

## Principles

1. **One loud thing.** Gold means *you need to act* (a pending approval, the send button, a waiting agent). Everything else is quiet forest and ink.
2. **The conversation is a timeline.** Claude's steps (thinking, tool calls, agents) hang off a thin rail with status nodes, as in a CI log. Prose runs full width beside it. Your messages are bubbles on the right.
3. **Show the change, not the call.** An edit is a diff, a command is IN/OUT, a read is a snippet with line numbers, a search is a result list. Raw JSON is the last resort.
4. **Everything is a tap away, nothing is in the way.** Details collapse; long output folds; approvals dock above the composer and show exactly what will happen.
5. **Never surprise.** No menu starts or forks a session; anything destructive or session-starting asks first.

## Tokens

| Role | Dark | Light |
|---|---|---|
| Background (forest night) | `#0b120f` | `#f7faf8` |
| Surface / raised | `#121c18` / `#1a2620` | `#ffffff` / `#eaf1ed` |
| Ink / secondary / muted | `#e9f3ee` / `#c4d5cc` / `#87a195` | `#0e1a14` / `#2f4339` / `#5d7468` |
| Accent (gold, act now) | `#f9bb1f` on `#1d1503` | `#f2ae0b` on `#1d1503` |
| Added / removed | `#5fd08a` on `#14301f` / `#f08a7e` on `#3a1a18` | `#1f7a43` on `#e3f4e8` / `#b3402f` on `#fbe7e3` |
| Plan / info | `#8bb4e6` | `#2f5d90` |

**Type:**
- **Instrument Sans** (variable, OFL) for the interface and prose.
- **JetBrains Mono** (variable, OFL) for code, commands and paths.
- Phone scale: 12 / 13 / 14 / 15.5 (body) / 17 / 20 / 26.
- Prose line height 1.6; code 12.5 px at line height 1.55.
- Weights: 400 body, 550 labels, 650 titles. No all-caps labels.

**Spacing and shape:**
- Spacing on a 4 px grid: 4, 8, 12, 16, 20, 24, 32.
- Radii follow the hierarchy: 6 (inline code, small chips), 10 (code and tool panels), 14 (cards), 22 (composer, sheets).

**Icons:** Lucide (ISC), 24 px grid, stroke 1.8, drawn at 16–20 px.

**Motion:** only in answer to an action (expand, confirm, a sheet sliding up), plus the pulsing "working" node. `prefers-reduced-motion` turns it off.

## Components

| Component | Shape |
|---|---|
| Timeline row | Status node (running / done / failed), tool icon, tool name, plain-language summary, right-aligned meta (`+12 −3`, exit code, duration); chevron to expand |
| Bash | Title is its description; body is IN (command) / OUT (output, folded after 12 lines) |
| Read | Path with line range; body is a highlighted snippet with line numbers |
| Edit / Write / MultiEdit | Diff viewer: file header with `+/−`, unified with line numbers and word-level highlights; split view on wide screens |
| Grep / Glob | Query, then matches grouped by file |
| Web | Favicon-free URL or query, then the summary |
| Agent | Card with status, type, model, duration, tokens; opens its transcript |
| Todo | Checklist with progress |
| Code block | Language label, copy, wrap toggle, line numbers when over 3 lines, syntax colours (built-in highlighter, no third-party code) |
| Markdown | Headings scaled to the phone, tight lists, quotes, tables that scroll, links, images, task lists |
| Approval card | What, where, and the exact change (command / diff / plan), then numbered choices as in VS Code, plus "Tell Claude what to do instead" |
| Composer | Attachments row; mode, model and command chips; mic; send and stop |
| Home | Computers; sessions needing you first; running; recent with clean titles |
| Agent map | Tree since the last compaction, "Show earlier agents" |

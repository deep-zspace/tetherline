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
| Background (graphite) | `#141519` | `#f5f6f9` |
| Surface / raised / sunken | `#1c1d23` / `#25262e` / `#101115` | `#ffffff` / `#eceef3` / `#eef0f4` |
| Ink / secondary / muted | `#eceef4` / `#c5c8d3` / `#8d91a0` | `#14161c` / `#3a3f4c` / `#697083` |
| Accent (gold: you need to act) | `#f9bb1f` on `#1d1503` | `#f2ae0b` on `#1d1503` |
| Added / removed | `#4ade80` on `#12291d` / `#fb7185` on `#33161c` | `#15803d` on `#e2f6e9` / `#be123c` on `#fde7ec` |

**Hues.** Every kind of thing has one colour, used for its timeline node, card, menu icon and graph node:

| Hue | Dark | Light | Means |
|---|---|---|---|
| Gold | `#f9bb1f` | `#d99a00` | Act now, skills |
| Violet | `#a78bfa` | `#7c3aed` | Agents, thinking, questions |
| Sky | `#38bdf8` | `#0284c7` | Reading, searching |
| Green | `#4ade80` | `#16a34a` | Edits, added, done |
| Coral | `#fb7185` | `#e11d48` | Failed, removed, destructive |
| Orange | `#fb923c` | `#ea580c` | Shell commands, terminal sessions |
| Teal | `#2dd4bf` | `#0d9488` | Web, phone |
| Pink | `#f472b6` | `#db2777` | MCP, plugins, slash commands |
| Blue | `#60a5fa` | `#2563eb` | Plans, info, VS Code sessions |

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
| Agent map | A left-to-right graph: the session at the root, then workflows, agents and subagents, with background tasks off the root. Nodes are cards tinted by kind and state; running edges are animated gold, failed ones coral. Pan, pinch or wheel to zoom; tap a node to open it. A list view is one tap away |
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
| Agent map (list view) | Tree since the last compaction, "Show earlier agents" |

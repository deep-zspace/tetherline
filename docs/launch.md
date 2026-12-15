# Getting Tetherline in front of people

Who it's for: developers who run Claude Code through **Amazon Bedrock, Google Vertex AI or an API key**. Anthropic's Remote Control needs a claude.ai subscription login, so it doesn't work for them. Companies with Bedrock contracts are a big part of this group, so lead with that.

What people search for: "Claude Code remote control Bedrock", "Claude Code from phone", "Claude Code mobile", "approve Claude Code permissions remotely", "Claude Code Vertex AI remote". The README, repo description, topics and Marketplace keywords all use these phrases.

## Channels, in order of impact

| Where | What | Why |
|---|---|---|
| **VS Code Marketplace + Open VSX** | Publish the extension (see [releasing.md](releasing.md)); the listing uses `extension/README.md` | Where people install it. Search there is the long tail. |
| **awesome-claude-code lists** | Pull request adding one line under "Tooling" / "Mobile" | Steady, high-intent traffic |
| **Hacker News, Show HN** | Draft below; post on a weekday morning (US time), reply to comments for the first hours | One good day brings most early stars |
| **r/ClaudeAI, r/ClaudeCode** | Draft below, with a screen recording | The exact audience |
| **Anthropic Discord** (`#share-your-projects` or similar) | Short post plus GIF | Developers already using Claude Code |
| **X / LinkedIn** | 20-second screen recording: phone approves a diff while VS Code updates live | Video spreads; mention AWS Bedrock |
| **dev.to / Medium / Hashnode** | "How I control Claude Code on Bedrock from my phone": the tap, the relay, E2E encryption | Search traffic for months |
| **AWS community** (re:Post, AWS Community Builders) | Angle: "Claude Code on Bedrock, now with a phone remote" | Bedrock users can't use Remote Control |

**Before posting:**
1. Record a 20–30 second clip: send a message from the phone, the reply streams, approve an edit, and the VS Code tab updates at the same time.
2. Set the repo's social preview image: Settings → Social preview, a 1280×640 image with the icon, the name and one line.
3. Pin the repo on your GitHub profile.

## Drafts

### Show HN

**Title:** Show HN: Tetherline – remote control for Claude Code on Bedrock/Vertex, from your phone

I use Claude Code through AWS Bedrock, and Anthropic's Remote Control only works with a claude.ai login. So I built an open-source replacement.

- It drives the same Claude Code session that's open in VS Code. Your phone and the editor stay in sync, with no hand-off.
- **Approvals from the phone:** permission prompts, plans and questions show up as cards with the actual diff or command.
- **Live view:** streaming replies, a timeline of every tool call, and an agent map for workflows and subagents.
- **Connecting:** over your LAN or Tailscale; or sign in with GitHub and go through a relay that only forwards end-to-end-encrypted frames.
- MIT licensed, no runtime dependencies; Android app plus web app.

How it works: VS Code's Claude Code extension can launch `claude` through a wrapper. Tetherline's wrapper taps the stream-json traffic and injects phone messages and control requests into the same process.

https://github.com/deep-zspace/tetherline

### Reddit (r/ClaudeAI, r/ClaudeCode)

**Title:** I built an open-source "Remote Control" for Claude Code that works on Bedrock / Vertex / API keys

If your Claude Code runs on Bedrock or Vertex, the built-in Remote Control won't work for you. Tetherline is a free, self-hosted alternative.

- **Same session as VS Code:** what you type on the phone shows up in the VS Code chat and the reverse, live.
- **Approve from your phone:** edits show as real diffs, commands with their output, plans with "Yes, and use auto mode" and the other options.
- **Full control:** model, effort, modes and slash commands, plus an agent map for workflows and subagents.
- **Connecting:** GitHub sign-in through an end-to-end-encrypted relay, or LAN/Tailscale with no relay at all.

Repo, APK and web app: https://github.com/deep-zspace/tetherline. Feedback welcome, especially from Bedrock users.

### awesome-claude-code entry

`- [Tetherline](https://github.com/deep-zspace/tetherline) - Phone remote for Claude Code on any provider (Bedrock, Vertex, API): live-synced with the VS Code panel, approvals with diffs, agent map, E2E-encrypted relay. MIT.`

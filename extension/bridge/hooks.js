'use strict';
// Installs / removes the Claude Code hooks that pipe every session into the bridge.
// Hooks are plain `curl` command hooks so they work in the CLI, the VS Code
// extension, JetBrains, and `claude -p`, on any provider (Bedrock, Vertex, API).
// If the bridge isn't running, curl fails instantly and `|| true` keeps Claude
// Code silent, so leaving the hooks installed is harmless.

const fs = require('fs');
const path = require('path');
const os = require('os');

const MARK = '# claude-remote';
const SETTINGS = path.join(os.homedir(), '.claude', 'settings.json');

// Long holds: approvals, questions and "waiting for your next message".
const LONG = 3600;
const EVENTS = {
  SessionStart: 15,
  UserPromptSubmit: 15,
  PreToolUse: LONG,
  PermissionRequest: LONG,
  PostToolUse: 15,
  Notification: 15,
  Stop: LONG,
  SessionEnd: 5,
};

function hookCommand(port, hookToken, timeout) {
  const maxTime = Math.max(3, timeout - 5);
  return `curl -sS -m ${maxTime} -X POST -H 'Content-Type: application/json' ` +
    `-H 'X-Claude-Remote: ${hookToken}' -H "X-Claude-Remote-Owned: \${CLAUDE_REMOTE_OWNED:-0}" --data-binary @- ` +
    `http://127.0.0.1:${port}/hook 2>/dev/null || true ${MARK}`;
}

function readSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); }
  catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new Error(`Could not parse ${SETTINGS}: ${e.message}`);
  }
}

function writeSettings(obj) {
  fs.mkdirSync(path.dirname(SETTINGS), { recursive: true });
  if (fs.existsSync(SETTINGS)) fs.copyFileSync(SETTINGS, SETTINGS + '.claude-remote.bak');
  const tmp = SETTINGS + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
  fs.renameSync(tmp, SETTINGS);
}

function stripOurs(hooks) {
  const out = {};
  for (const [event, groups] of Object.entries(hooks || {})) {
    const kept = [];
    for (const g of groups || []) {
      const hs = (g.hooks || []).filter(h => !(typeof h.command === 'string' && h.command.includes(MARK)));
      if (hs.length) kept.push({ ...g, hooks: hs });
    }
    if (kept.length) out[event] = kept;
  }
  return out;
}

function install(port, hookToken) {
  const s = readSettings();
  const hooks = stripOurs(s.hooks);
  for (const [event, timeout] of Object.entries(EVENTS)) {
    hooks[event] = hooks[event] || [];
    hooks[event].push({ hooks: [{ type: 'command', command: hookCommand(port, hookToken, timeout), timeout }] });
  }
  s.hooks = hooks;
  writeSettings(s);
}

function uninstall() {
  const s = readSettings();
  if (!s.hooks) return;
  s.hooks = stripOurs(s.hooks);
  if (!Object.keys(s.hooks).length) delete s.hooks;
  writeSettings(s);
}

/** 'current' | 'stale' (installed for another port/token) | 'missing' */
function status(port, hookToken) {
  let s;
  try { s = readSettings(); } catch { return 'missing'; }
  let found = 0, current = 0;
  for (const event of Object.keys(EVENTS)) {
    for (const g of (s.hooks && s.hooks[event]) || []) {
      for (const h of g.hooks || []) {
        if (typeof h.command === 'string' && h.command.includes(MARK)) {
          found++;
          if (h.command.includes(`:${port}/hook`) && h.command.includes(hookToken)) current++;
        }
      }
    }
  }
  if (current === Object.keys(EVENTS).length) return 'current';
  return found ? 'stale' : 'missing';
}

module.exports = { install, uninstall, status, SETTINGS };

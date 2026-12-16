'use strict';
// Installs / removes the Claude Code hooks that pipe every session into the bridge.
// Hooks are plain `curl` command hooks so they work in the CLI, the VS Code
// extension, JetBrains, and `claude -p`, on any provider (Bedrock, Vertex, API).
// If the bridge isn't running, curl fails instantly and `|| true` keeps Claude
// Code silent, so leaving the hooks installed is harmless.

const fs = require('fs');
const path = require('path');
const os = require('os');

const MARK = '# tetherline';
const LEGACY_MARK = '# claude-remote';   // hooks written before the 0.5 rename
const ours = c => typeof c === 'string' && (c.includes(MARK) || c.includes(LEGACY_MARK));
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

// The hook secret lives in a private file (mode 600), never in settings.json or curl's argv,
// so other local users can't read it from the settings file or from `ps`.
const HEADER_FILE = path.join(process.env.TETHERLINE_HOME || path.join(os.homedir(), '.tetherline'), 'hook-header');

function writeHeaderFile(hookToken) {
  fs.mkdirSync(path.dirname(HEADER_FILE), { recursive: true, mode: 0o700 });
  const tmp = HEADER_FILE + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, `X-Tetherline: ${hookToken}\n`, { mode: 0o600 });
  fs.renameSync(tmp, HEADER_FILE);
}

function shq(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }

// The port the hosting bridge really listens on (it can move, e.g. when a dev container's forwarded
// bridge holds the usual one). Hooks read it on every call, so they always reach this computer's bridge.
const PORT_FILE = path.join(path.dirname(HEADER_FILE), 'port');

function hookCommand(port, timeout) {
  const maxTime = Math.max(3, timeout - 5);
  const p = Number.isInteger(port) && port > 0 && port < 65536 ? port : 8765;
  return `curl -sS -m ${maxTime} -X POST -H 'Content-Type: application/json' ` +
    `-H @${shq(HEADER_FILE)} -H "X-Tetherline-Owned: \${TETHERLINE_OWNED:-0}" --data-binary @- ` +
    `"http://127.0.0.1:$(cat ${shq(PORT_FILE)} 2>/dev/null || echo ${p})/hook" 2>/dev/null || true ${MARK}`;
}

/** Called by the bridge that hosts: where hooks should go. Digits only, so the shell can't be fed anything else. */
function writePort(port) {
  if (!Number.isInteger(port) || port <= 0 || port >= 65536) return;
  try {
    fs.mkdirSync(path.dirname(PORT_FILE), { recursive: true, mode: 0o700 });
    const tmp = PORT_FILE + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, String(port), { mode: 0o600 });
    fs.renameSync(tmp, PORT_FILE);
  } catch { /* hooks fall back to the configured port */ }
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
  if (fs.existsSync(SETTINGS)) fs.copyFileSync(SETTINGS, SETTINGS + '.tetherline.bak');
  const tmp = SETTINGS + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
  fs.renameSync(tmp, SETTINGS);
}

function stripOurs(hooks) {
  const out = {};
  for (const [event, groups] of Object.entries(hooks || {})) {
    const kept = [];
    for (const g of groups || []) {
      const hs = (g.hooks || []).filter(h => !ours(h.command));
      if (hs.length) kept.push({ ...g, hooks: hs });
    }
    if (kept.length) out[event] = kept;
  }
  return out;
}

function install(port, hookToken) {
  writeHeaderFile(hookToken);
  const s = readSettings();
  const hooks = stripOurs(s.hooks);
  for (const [event, timeout] of Object.entries(EVENTS)) {
    hooks[event] = hooks[event] || [];
    hooks[event].push({ hooks: [{ type: 'command', command: hookCommand(port, timeout), timeout }] });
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

/** 'current' | 'stale' (installed for another port/secret) | 'missing' */
function status(port, hookToken) {
  let s;
  try { s = readSettings(); } catch { return 'missing'; }
  let found = 0, current = 0;
  for (const event of Object.keys(EVENTS)) {
    for (const g of (s.hooks && s.hooks[event]) || []) {
      for (const h of g.hooks || []) {
        if (ours(h.command)) {
          found++;
          // Current hooks read the port file; older ones have a fixed port.
          if ((h.command.includes(PORT_FILE) || h.command.includes(`:${port}/hook`)) && h.command.includes(HEADER_FILE)) current++;
        }
      }
    }
  }
  if (!found) return 'missing';
  let headerOk = false;
  try { headerOk = fs.readFileSync(HEADER_FILE, 'utf8').trim() === `X-Tetherline: ${hookToken}`; } catch { /* missing */ }
  return current === Object.keys(EVENTS).length && headerOk ? 'current' : 'stale';
}

/** Keep the secret file in sync when hooks are installed (e.g. after the secret changed). */
function refreshHeader(hookToken) {
  try { if (status(0, hookToken) !== 'missing') writeHeaderFile(hookToken); } catch { /* ignore */ }
}

module.exports = { install, uninstall, status, refreshHeader, writePort, SETTINGS, HEADER_FILE, PORT_FILE, hookCommand };

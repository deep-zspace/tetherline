'use strict';
// Tetherline process tap.
//
// Installed as the official Claude Code VS Code extension's `claudeCode.claudeProcessWrapper`
// (through the tiny `tetherline-wrap` shell script). The extension runs:
//     <wrapper> <real claude binary> <cli flags...>
// We spawn the real binary and sit on its stdio, forwarding every byte both ways, unchanged.
// While doing so we mirror the stream-json traffic to the Tetherline bridge over a private
// Unix socket, and let the bridge inject into the SAME process:
//   * user messages from the phone (the CLI echoes them with --replay-user-messages, so the
//     VS Code chat shows them live)
//   * control requests (interrupt, permission mode, model, effort, context usage, MCP...)
//   * answers to permission prompts: whichever of VS Code / phone answers first wins; the other
//     side's prompt is cancelled.
//
// Safety rules: the user's Claude session must never break because of us.
//   - Anything that is not a stream-json chat launch (auth, probes, subcommands) is passed
//     straight through with inherited stdio.
//   - If the bridge is down, we are a transparent pipe and keep retrying quietly.
//   - Unparseable lines are forwarded verbatim. Exceptions in mirroring never touch forwarding.

const { spawn } = require('child_process');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const HOME = process.env.TETHERLINE_HOME || path.join(os.homedir(), '.tetherline');
/** Unix socket paths are limited to ~104 bytes: fall back to a short per-user path when needed. */
function socketPath(home) {
  const p = path.join(home, 'bridge.sock');
  if (Buffer.byteLength(p) < 100) return p;
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'u';
  const h = require('crypto').createHash('sha256').update(home).digest('hex').slice(0, 10);
  return path.join(os.tmpdir(), `tetherline-${uid}`, `${h}.sock`);
}

/** The socket's directory must be ours and private, or another local user could impersonate the bridge. */
function socketDirSafe(sock) {
  try {
    const st = fs.lstatSync(path.dirname(sock));
    if (!st.isDirectory()) return false;
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return false;
    return (st.mode & 0o077) === 0;
  } catch { return false; }
}
const SOCK = socketPath(HOME);
const OUR_PREFIX = 'tetherline-';

const argv = process.argv.slice(2);
let bin = argv[0];
let args = argv.slice(1);

// If the extension found no bundled binary it passes flags only; fall back to `claude` on PATH.
if (!bin || bin.startsWith('-')) { args = argv; bin = findClaude(); }

// A process wrapper the user had before Tetherline (e.g. a sandbox): we run Claude through it.
const CHAIN = process.env.TETHERLINE_CHAIN || '';
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.TETHERLINE_HOME;
delete env.TETHERLINE_CHAIN;

function findClaude() {
  for (const c of [path.join(os.homedir(), '.local', 'bin', 'claude'), '/usr/local/bin/claude', '/opt/homebrew/bin/claude', '/usr/bin/claude']) {
    try { fs.accessSync(c, fs.constants.X_OK); return c; } catch { /* next */ }
  }
  return 'claude';
}

function argValue(list, name) {
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a === name) return list[i + 1];
    if (a.startsWith(name + '=')) return a.slice(name.length + 1);
  }
  return undefined;
}

function effectiveArgs() {
  if (args.includes('--args-from-env') && env.CLAUDE_CODE_ARGS_FROM_ENV) {
    try { const a = JSON.parse(env.CLAUDE_CODE_ARGS_FROM_ENV); if (Array.isArray(a)) return a.map(String); } catch { /* ignore */ }
  }
  return args;
}

const eff = effectiveArgs();
const isChat = argValue(eff, '--input-format') === 'stream-json' && argValue(eff, '--output-format') === 'stream-json';
const isProbe = env.CLAUDE_CODE_CONFIG_PROBE === '1' || env.CLAUDE_CODE_SAFE_MODE === '1' || env.TETHERLINE_OWNED === '1';

function forwardSignals(child) {
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGQUIT']) {
    process.on(sig, () => { try { child.kill(sig); } catch { /* gone */ } });
  }
}

function exitLike(code, signal) {
  if (signal) { process.removeAllListeners(signal); try { process.kill(process.pid, signal); } catch { /* ignore */ } }
  process.exit(code == null ? 1 : code);
}


// =================================================================== tap
function runTap(onSpawned) {
  const child = CHAIN ? spawn(CHAIN, [bin, ...args], { stdio: ['pipe', 'pipe', 'pipe'], env }) : spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'], env });
  onSpawned();
  forwardSignals(child);
  child.on('error', err => { process.stderr.write(`tetherline-wrap: failed to start ${bin}: ${err.message}\n`); process.exit(127); });

  const state = {
    sessionId: argValue(eff, '--resume') || argValue(eff, '--session-id') || null,
    cwd: process.cwd(),
    model: argValue(eff, '--model') || null,
    permissionMode: argValue(eff, '--permission-mode') || null,
    entrypoint: env.CLAUDE_CODE_ENTRYPOINT || null,
    initRequestId: null,
    init: null,
    busy: false,
  };
  const pendingPerms = new Map();   // request_id -> can_use_tool request (from CLI, unanswered)
  const phoneAnswered = new Set();  // request_ids the phone answered: drop the extension's late answer
  const echoToDrop = new Set();     // our control_responses the CLI will echo back (replay mode)
  const ourRequests = new Map();    // request_id -> { cid }

  // ---- stdio forwarding (the part that must never fail)
  let stdoutOpen = true;
  process.stdout.on('error', () => { stdoutOpen = false; });
  child.stdin.on('error', () => { /* child gone */ });
  child.stderr.on('data', d => { try { process.stderr.write(d); } catch { /* ignore */ } });

  const toExtension = line => { if (stdoutOpen) process.stdout.write(line + '\n'); };
  const toClaude = line => { if (!child.stdin.destroyed) child.stdin.write(line + '\n'); };

  lineReader(process.stdin, line => {
    let forward = true;
    try {
      const m = parseMaybe(line);
      if (m) {
        if (m.type === 'control_request' && m.request && m.request.subtype === 'initialize') state.initRequestId = m.request_id;
        else if (m.type === 'control_response' && m.response) {
          const id = m.response.request_id;
          if (phoneAnswered.has(id)) { phoneAnswered.delete(id); forward = false; }
          else if (pendingPerms.has(id)) { pendingPerms.delete(id); bridge.send({ t: 'perm_resolved', id, by: 'desktop' }); }
        } else if (m.type === 'user' && m.message) {
          state.busy = true;
        }
      }
    } catch { /* never block forwarding */ }
    if (forward) toClaude(line);
  }, () => { try { child.stdin.end(); } catch { /* ignore */ } });

  lineReader(child.stdout, line => {
    let forward = true;
    try {
      const m = parseMaybe(line);
      if (m) forward = onClaudeMessage(m);
    } catch { /* never block forwarding */ }
    if (forward) toExtension(line);
  });

  child.on('exit', (code, signal) => {
    bridge.send({ t: 'exit', code, signal });
    bridge.close();
    const done = () => exitLike(code, signal);
    if (stdoutOpen && process.stdout.writableLength) process.stdout.once('drain', done); else setImmediate(done);
  });

  // ---- what Claude says
  function onClaudeMessage(m) {
    switch (m.type) {
      case 'control_response': {
        const r = m.response || {};
        const id = r.request_id;
        if (echoToDrop.has(id)) { echoToDrop.delete(id); return false; }   // replay of our own answer
        const ours = ourRequests.get(id);
        if (ours) {
          ourRequests.delete(id);
          bridge.send({ t: 'ctl_result', cid: ours.cid, ok: r.subtype !== 'error', response: r.response || null, error: r.error || null });
          return false;
        }
        if (id && id === state.initRequestId && r.subtype !== 'error') {
          state.init = r.response || {};
          if (state.init.current_permission_mode) state.permissionMode = state.init.current_permission_mode;
          bridge.send({ t: 'init', init: slimInit(state.init), state: publicState() });
        }
        return true;
      }
      case 'control_request': {
        const req = m.request || {};
        if (req.subtype === 'can_use_tool') { pendingPerms.set(m.request_id, req); bridge.send({ t: 'perm', id: m.request_id, req }); }
        return true;
      }
      case 'control_cancel_request':
        if (pendingPerms.delete(m.request_id)) bridge.send({ t: 'perm_resolved', id: m.request_id, by: 'cancelled' });
        return true;
      case 'system':
        if (m.subtype === 'init') {
          if (m.session_id) state.sessionId = m.session_id;
          if (m.model) state.model = m.model;
          if (m.permissionMode) state.permissionMode = m.permissionMode;
          if (m.cwd) state.cwd = m.cwd;
          state.busy = true;
          bridge.send({ t: 'state', state: publicState() });
        } else if (m.subtype === 'status' && m.permissionMode) {
          state.permissionMode = m.permissionMode;
          bridge.send({ t: 'state', state: publicState() });
        } else if (m.session_id && !state.sessionId) {
          state.sessionId = m.session_id;
          bridge.send({ t: 'state', state: publicState() });
        }
        bridge.send({ t: 'msg', m: slimSystem(m) });
        return true;
      case 'result':
        state.busy = false;
        bridge.send({ t: 'msg', m });
        bridge.send({ t: 'state', state: publicState() });
        return true;
      case 'stream_event':
        if (!m.parent_tool_use_id) bridge.send({ t: 'delta', e: m.event }, true);
        return true;
      case 'assistant':
        if (m.message && m.message.model && m.message.model !== '<synthetic>') state.model = m.message.model;
        bridge.send({ t: 'msg', m });
        return true;
      case 'user':
        bridge.send({ t: 'msg', m });
        return true;
      // Suggested next prompt, queue state of sent messages, rate limits: the phone shows these too.
      case 'prompt_suggestion':
      case 'command_lifecycle':
      case 'rate_limit_event':
        bridge.send({ t: 'msg', m });
        return true;
      default:
        return true;
    }
  }

  function publicState() {
    return { sessionId: state.sessionId, cwd: state.cwd, model: state.model, permissionMode: state.permissionMode, busy: state.busy, entrypoint: state.entrypoint, pid: child.pid };
  }

  // ---- what the bridge asks for
  function onBridgeCommand(c) {
    switch (c.op) {
      case 'send': {
        const content = Array.isArray(c.content) && c.content.length ? c.content : String(c.text || '');
        const uuid = crypto.randomUUID();
        toClaude(JSON.stringify({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: state.sessionId || '', uuid }));
        state.busy = true;
        bridge.send({ t: 'ack', cid: c.cid, uuid });
        return;
      }
      case 'answer': {
        if (!pendingPerms.has(c.id)) { bridge.send({ t: 'ack', cid: c.cid, error: 'already answered' }); return; }
        const req = pendingPerms.get(c.id);
        pendingPerms.delete(c.id);
        const decision = { ...c.decision };
        if (req.tool_use_id && !decision.toolUseID) decision.toolUseID = req.tool_use_id;
        phoneAnswered.add(c.id);
        echoToDrop.add(c.id);
        toClaude(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: c.id, response: decision } }));
        // Close the dialog in VS Code; its SDK then answers with an error, which we drop above.
        toExtension(JSON.stringify({ type: 'control_cancel_request', request_id: c.id }));
        bridge.send({ t: 'perm_resolved', id: c.id, by: 'phone' });
        bridge.send({ t: 'ack', cid: c.cid });
        setTimeout(() => { phoneAnswered.delete(c.id); echoToDrop.delete(c.id); }, 120000).unref();
        return;
      }
      case 'control': {
        const id = OUR_PREFIX + crypto.randomUUID();
        ourRequests.set(id, { cid: c.cid });
        setTimeout(() => {
          if (ourRequests.delete(id)) bridge.send({ t: 'ctl_result', cid: c.cid, ok: false, error: 'timed out' });
        }, c.timeout || 30000).unref();
        toClaude(JSON.stringify({ type: 'control_request', request_id: id, request: { ...(c.payload || {}), subtype: c.subtype } }));
        return;
      }
      case 'snapshot':
        bridge.send({ t: 'snapshot', state: publicState(), init: state.init ? slimInit(state.init) : null, perms: [...pendingPerms].map(([id, req]) => ({ id, req })) });
        return;
    }
  }

  // ---- bridge connection
  const bridge = new BridgeLink(() => ({
    t: 'hello', kind: 'tap', token: readHookToken(), version: 1,
    state: publicState(), init: state.init ? slimInit(state.init) : null,
    perms: [...pendingPerms].map(([id, req]) => ({ id, req })),
  }), onBridgeCommand);
  bridge.connect();
}

function slimInit(i) {
  return {
    models: i.models || [], output_styles: i.available_output_styles || [], commands: (i.commands || []).map(c => ({ name: c.name, description: c.description, argumentHint: c.argumentHint || '' })),
    agents: (i.agents || []).map(a => (a && a.name) || a), output_style: i.output_style, account: i.account || null,
    claude_code_version: i.claude_code_version || null, current_permission_mode: i.current_permission_mode || null,
  };
}
function slimSystem(m) {
  if (m.subtype === 'init') {
    return { type: 'system', subtype: 'init', session_id: m.session_id, model: m.model, permissionMode: m.permissionMode, cwd: m.cwd,
      effort: m.effort, fast_mode_state: m.fast_mode_state, ultrathink_available: m.ultrathink_available, output_style: m.output_style,
      footer_indicator: m.footer_indicator, view_mode: m.view_mode };
  }
  return m;
}

function readHookToken() {
  try { return JSON.parse(fs.readFileSync(path.join(HOME, 'config.json'), 'utf8')).hookToken || ''; } catch { return ''; }
}

function parseMaybe(line) {
  const c = line.charCodeAt(0);
  if (c !== 123 /* { */) return null;
  try { return JSON.parse(line); } catch { return null; }
}

/** Splits a stream into lines without ever losing bytes; handles multi-megabyte lines. */
function lineReader(stream, onLine, onEnd) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    // Only scan the new chunk for newlines: linear even for multi-megabyte lines.
    const from = buf.length;
    buf += chunk;
    let start = 0, nl = buf.indexOf('\n', from);
    while (nl >= 0) {
      onLine(buf.slice(start, nl));
      start = nl + 1;
      nl = buf.indexOf('\n', start);
    }
    if (start) buf = buf.slice(start);
  });
  stream.on('end', () => { if (buf.length) onLine(buf); buf = ''; if (onEnd) onEnd(); });
  stream.on('error', () => { if (onEnd) onEnd(); });
}

/** Newline-delimited JSON over the bridge's Unix socket, with quiet reconnects. */
class BridgeLink {
  constructor(hello, onCommand) {
    this.hello = hello; this.onCommand = onCommand;
    this.sock = null; this.ready = false; this.closed = false; this.delay = 1000;
  }
  connect() {
    if (this.closed) return;
    if (!socketDirSafe(SOCK)) return this.retry();   // never hand our secret to a socket we don't own
    let s;
    try { s = net.connect(SOCK); } catch { return this.retry(); }
    this.sock = s;
    let buf = '';
    s.setEncoding('utf8');
    s.on('connect', () => { this.ready = true; this.delay = 1000; this.write(this.hello()); });
    s.on('data', d => {
      const from = buf.length;
      buf += d;
      if (buf.length > 64 * 1024 * 1024) { buf = ''; s.destroy(); return; }
      let start = 0, nl = buf.indexOf('\n', from);
      while (nl >= 0) {
        const line = buf.slice(start, nl); start = nl + 1; nl = buf.indexOf('\n', start);
        let c; try { c = JSON.parse(line); } catch { continue; }
        try { this.onCommand(c); } catch { /* ignore */ }
      }
      if (start) buf = buf.slice(start);
    });
    s.on('error', () => { /* handled by close */ });
    s.on('close', () => { this.ready = false; this.sock = null; this.retry(); });
    s.unref();
  }
  retry() {
    if (this.closed) return;
    const t = setTimeout(() => this.connect(), this.delay);
    t.unref();
    this.delay = Math.min(this.delay * 2, 15000);
  }
  write(obj) {
    if (!this.ready || !this.sock) return;
    try { this.sock.write(JSON.stringify(obj) + '\n'); } catch { /* ignore */ }
  }
  send(obj, droppable) {
    if (!this.ready || !this.sock) return;
    // Never let a slow bridge balloon memory: drop streaming deltas when backed up.
    if (droppable && this.sock.writableLength > 4 * 1024 * 1024) return;
    if (this.sock.writableLength > 64 * 1024 * 1024) { this.sock.destroy(); return; }
    this.write(obj);
  }
  close() { this.closed = true; if (this.sock) { try { this.sock.end(); } catch { /* ignore */ } } }
}

// =================================================================== entry point
function passthrough() {
  const child = CHAIN ? spawn(CHAIN, [bin, ...args], { stdio: 'inherit', env }) : spawn(bin, args, { stdio: 'inherit', env });
  forwardSignals(child);
  child.on('error', err => { process.stderr.write(`tetherline-wrap: failed to start ${bin}: ${err.message}\n`); process.exit(127); });
  child.on('exit', exitLike);
}

if (!isChat || isProbe) {
  passthrough();
} else {
  let started = false;
  try { runTap(() => { started = true; }); }
  catch (e) {
    process.stderr.write(`tetherline-wrap: tap failed (${e && e.message}); running Claude directly\n`);
    if (!started) passthrough();
  }
}

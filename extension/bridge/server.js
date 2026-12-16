'use strict';
// Tetherline bridge.
//
// Sessions come from three places, all controlled the same way from the phone:
//   vscode    a Claude tab in VS Code, reached through its process tap (claudeProcessWrapper).
//             Phone and VS Code drive the SAME process: messages, approvals, model/effort/mode
//             changes and interrupts show up live in both.
//   phone     a session the bridge runs itself (`claude -p` stream-json) when no VS Code window
//             has that folder open.
//   terminal  a `claude` running in a terminal, mirrored through hooks (live transcript,
//             approvals and replies in Away mode).
// The HTTP API + Server-Sent Events serve the phone app. Node built-ins only.

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const T = require('./transcript');
const { OwnedSession } = require('./owned');
const { LiveServer } = require('./live');
const { Auth, HOME, socketPath } = require('./auth');
const hooksLib = require('./hooks');
const { MediaStore } = require('./media');
const { AgentTracker } = require('./agents');
const WS = require('./ws');
const { RelayLink } = require('./relay-link');

const WEB_DIR = path.join(__dirname, '..', 'web');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
};
const MODES = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), geolocation=(), microphone=(self)',
};
// connect-src allows other paired computers (one UI can drive several bridges) and wss: for a relay
// (CSP's https: does not cover wss:), plus ws: on loopback only, for a relay under test on this machine.
// File previews on the phone (see previewFile): kinds that render safely in the app.
const PREVIEW_TYPES = { '.html': 'text/html', '.htm': 'text/html', '.svg': 'image/svg+xml', '.md': 'text/markdown', '.markdown': 'text/markdown', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.css': 'text/css' };
const PREVIEW_MAX = 8 * 1024 * 1024;
/** This session's Claude Code scratchpad folders: <tmp>/claude-<uid>/<project>/<sessionId>/scratchpad. */
function scratchpads(sessionId) {
  const out = [];
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  if (uid === null) return out;
  for (const tmp of new Set([os.tmpdir(), '/tmp'])) {
    const base = path.join(tmp, `claude-${uid}`);
    let projects; try { projects = fs.readdirSync(base); } catch { continue; }
    for (const p of projects.slice(0, 500)) {
      try { const d = fs.realpathSync(path.join(base, p, sessionId, 'scratchpad')); if (fs.statSync(d).isDirectory()) out.push(d); } catch { /* none */ }
    }
  }
  return out;
}
const bridgeId = token => require('crypto').createHash('sha256').update('tetherline-bridge-id:' + token).digest('hex').slice(0, 16);
const PAGE_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' http: https: wss: ws://127.0.0.1:* ws://localhost:*; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self' vscode-webview: vscode-file:";
// The API is bearer-token only (no cookies), so it can be called cross-origin safely.
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS', 'Access-Control-Max-Age': '600' };

/** Stable sort of feed entries by timestamp; an entry without one keeps the time of the entry before it. */
function sortByTime(entries) {
  let last = 0;
  return entries
    .map((e, i) => { const t = Date.parse(e.ts); if (!Number.isNaN(t)) last = t; return { e, i, t: Number.isNaN(t) ? last : t }; })
    .sort((a, b) => a.t - b.t || a.i - b.i)
    .map(x => x.e);
}

function taskId(v) { const id = String(v || ''); if (!/^[\w:.-]{1,120}$/.test(id)) throw new Error('Unknown task'); return id; }

const BRIDGE_VERSION = (() => { try { return require('../package.json').version; } catch { return null; } })();

const KEY_RE = /^[A-Za-z0-9][\w-]{0,79}$/;
function isLoopback(addr) { return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1'; }
function rid() { return crypto.randomBytes(8).toString('hex'); }
function clean(ip) { return String(ip || '').replace(/^::ffff:/, ''); }
function eq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a), bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}
const sameDir = (a, b) => !!a && !!b && path.resolve(String(a)) === path.resolve(String(b));

function findClaude(configured) {
  if (configured && configured !== 'claude') return configured;
  for (const c of [path.join(os.homedir(), '.local', 'bin', 'claude'), path.join(os.homedir(), '.claude', 'local', 'claude'),
    '/usr/local/bin/claude', '/opt/homebrew/bin/claude', '/usr/bin/claude']) {
    try { fs.accessSync(c, fs.constants.X_OK); return c; } catch { /* next */ }
  }
  return 'claude';
}

function describeSuggestion(s) {
  if (!s || typeof s !== 'object') return String(s);
  if (s.type === 'addRules' && Array.isArray(s.rules)) return `Always allow ${s.rules.map(r => r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName).join(', ')}`;
  if (s.type === 'setMode') return s.mode === 'acceptEdits' ? 'Allow all edits this session' : `Switch to ${s.mode} mode`;
  if (s.type === 'addDirectories') return `Allow access to ${(s.directories || []).join(', ')}`;
  return s.type || 'Remember this choice';
}

class Bridge extends EventEmitter {
  /** opts: { port, host, claudePath, holdSeconds, ownedIdleMinutes, allowBypass, away, configFile, socketPath, relayHome, workspaceFolders(), windowAgent, log } */
  constructor(opts) {
    super();
    this.opts = opts;
    this.log = opts.log || (() => {});
    this.auth = new Auth({ configFile: opts.configFile });
    // Away mode lives in ~/.tetherline (shared by every host: VS Code windows and the background service).
    this.awayFile = path.join(opts.relayHome || HOME, 'away');
    this.away = opts.away !== undefined ? !!opts.away : fs.existsSync(this.awayFile);
    this.sessions = new Map();   // key -> session record
    this.owned = new Map();      // key -> OwnedSession
    this.pending = new Map();    // id -> pending item
    this.clients = new Set();    // live phone connections (WebSocket or SSE), see addClient()
    this.media = new MediaStore();
    this.tailers = new Map();    // sessionId -> { tailer, touched }
    this.windowAgents = new Map();
    if (opts.windowAgent) this.windowAgents.set('local', opts.windowAgent);
    this.claudePath = findClaude(opts.claudePath);
    this.holdMs = Math.max(60, Math.min(opts.holdSeconds || 3300, 3500)) * 1000;
    this.ownedIdleMs = (opts.ownedIdleMinutes || 30) * 60 * 1000;
    this.live = new LiveServer({ socketPath: opts.socketPath || socketPath(HOME), hookToken: this.auth.hookToken, log: this.log });
    this.live.on('tap', (t, hello) => { t._helloPerms = hello.perms || []; this.attachTap(t); });
    this.live.on('window', w => { this.windowAgents.set(w.id, w); this.broadcastState(); });
    this.live.on('window-close', w => { this.windowAgents.delete(w.id); this.broadcastState(); });
    // Use-anywhere link through a relay (GitHub sign-in, end-to-end encrypted). Approved relay
    // phones become ordinary live clients (see addClient), so they get exactly the local protocol.
    this.relay = new RelayLink({ bridge: this, home: opts.relayHome || HOME, log: this.log });
    // A phone you already approved can approve the next one (no VS Code needed): show the request to every connected client.
    this.relay.on('approval', a => { this.broadcastState(); this.broadcast('phone-request', { name: a.name, login: a.login }); this.relay.nudge(); });
    this.relay.on('approval-ended', () => this.broadcastState());
    // A VS Code window that can host the bridge connected to this one (the background service hands over to it).
    this.live.on('window', w => { if (w.canHost) this.emit('host-wanted', w); });
  }

  /**
   * A file Claude made, for the phone to preview (HTML, SVG, Markdown, images). Read-only and narrow:
   * only inside the session's folder (symlinks resolved, so nothing escapes it), never in a hidden
   * folder or file, only these types, at most PREVIEW_MAX bytes. Over the relay the answer travels
   * end-to-end encrypted like everything else.
   */
  previewFile(sessionId, file) {
    if (typeof sessionId !== 'string' || !/^[\w-]{1,80}$/.test(sessionId) || typeof file !== 'string' || !file || file.length > 4096 || file.includes('\0')) return { status: 400, error: 'bad request' };
    let cwd = (this.sessions.get(sessionId) || {}).cwd;
    if (!cwd) { const t = T.findTranscript(sessionId); if (t) cwd = T.peekMeta(t).cwd; }
    if (!cwd) return { status: 404, error: 'Unknown session' };
    if (!PREVIEW_TYPES[path.extname(file).toLowerCase()]) return { status: 415, error: 'This kind of file has no preview' };
    // Allowed folders: the session's folder, and this session's own Claude scratchpad
    // (<tmp>/claude-<uid>/<project>/<session id>/scratchpad), where artifacts and drafts are written.
    const roots = [];
    try { roots.push(fs.realpathSync(cwd)); } catch { /* folder gone */ }
    for (const r of scratchpads(sessionId)) roots.push(r);
    let real;
    try { real = fs.realpathSync(path.resolve(roots[0] || cwd, file)); } catch { return { status: 404, error: 'File not found' }; }
    let root = null, rel = null;
    for (const r of roots) {
      const x = path.relative(r, real);
      if (x && !x.startsWith('..') && !path.isAbsolute(x)) { root = r; rel = x; break; }
    }
    if (!root) return { status: 403, error: "Only files in the session's folder can be previewed" };
    if (rel.split(path.sep).some(seg => seg.startsWith('.'))) return { status: 403, error: 'Hidden files are not previewed' };
    const type = PREVIEW_TYPES[path.extname(real).toLowerCase()];
    if (!type) return { status: 415, error: 'This kind of file has no preview' };
    // One open file: the size is checked on what is actually read, so a file still being written can't slip past.
    let fd;
    try { fd = fs.openSync(real, 'r'); } catch { return { status: 404, error: 'File not found' }; }
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile()) return { status: 404, error: 'File not found' };
      const tooBig = n => ({ status: 413, error: `Too large to preview (${(n / 1048576).toFixed(1)} MB, the limit is ${PREVIEW_MAX / 1048576} MB)` });
      if (st.size > PREVIEW_MAX) return tooBig(st.size);
      const buf = Buffer.alloc(PREVIEW_MAX + 1);
      let n = 0, r;
      while (n < buf.length && (r = fs.readSync(fd, buf, n, buf.length - n, n)) > 0) n += r;
      if (n > PREVIEW_MAX) return tooBig(n);
      return { path: real.split(path.sep).join('/'), rel: rel.split(path.sep).join('/'), name: path.basename(real), type, size: n, mtime: st.mtimeMs, data: buf.subarray(0, n).toString('base64') };
    } finally { fs.closeSync(fd); }
  }

  /** Nothing would be lost by stopping now: no phone-started turn is running and nothing waits for an answer. */
  canYield() {
    for (const o of this.owned.values()) if (o.state === 'running' || o.state === 'starting') return false;
    return this.pending.size === 0 && this.relay.pendingRequests().length === 0;
  }

  get hookToken() { return this.auth.hookToken; }

  // ================================================================ lifecycle
  async start() {
    const listen = host => new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => this.route(req, res).catch(err => {
        this.log(`error ${req.method} ${String(req.url).split('?')[0]}: ${err.stack || err}`);
        if (!res.headersSent) this.json(res, err.status || 500, { error: String(err.message || err) });
        else try { res.end(); } catch { /* ignore */ }
      }));
      // requestTimeout covers receiving the request only, so long-poll responses (hooks, SSE) are unaffected.
      srv.requestTimeout = 60000;
      srv.headersTimeout = 20000;
      srv.keepAliveTimeout = 5000;
      srv.maxConnections = 512;
      srv.on('upgrade', (req, socket) => this.onUpgrade(req, socket));
      srv.on('error', reject);
      srv.listen(this.opts.port, host, () => { srv.removeListener('error', reject); resolve(srv); });
    });
    const host = this.opts.host || '0.0.0.0';
    this.servers = [await listen(host)];
    // Bound to one interface (e.g. a Tailscale IP): also listen on loopback for hooks, the VS Code panel and the CLI.
    if (!['0.0.0.0', '::', '127.0.0.1', 'localhost', '::1'].includes(host)) {
      try { this.servers.push(await listen('127.0.0.1')); } catch (e) { this.log(`loopback listener: ${e.message}`); }
    }
    this.port = this.servers[0].address().port;
    try { await this.live.start(); }
    catch (e) { await Promise.all(this.servers.map(x => new Promise(r => x.close(() => r())))); throw e; }
    // Hooks read the port from ~/.tetherline/port, so terminal sessions reach this bridge on whatever port it got.
    if (!this.opts.noPortFile) hooksLib.writePort(this.port);
    this.heartbeat = setInterval(() => this.ping(), 20000);
    this.gc = setInterval(() => this.collect(), 60000);
    // Only once this process really hosts the bridge: a second window must never run a second link.
    if (this.relay.signedIn) this.relay.connect();
  }

  stop() {
    clearInterval(this.heartbeat); clearInterval(this.gc);
    this.relay.close();
    for (const p of [...this.pending.values()]) this.cancelPending(p, 'bridge stopped');
    for (const t of this.tailers.values()) t.tailer.close();
    for (const c of this.clients) try { c.end(); } catch { /* ignore */ }
    for (const o of new Set(this.owned.values())) o.close();
    return Promise.all([this.live.stop(), ...(this.servers || []).map(x => new Promise(r => { x.close(() => r()); if (x.closeAllConnections) x.closeAllConnections(); }))]);
  }

  // ================================================================ sessions
  session(id, patch = {}) {
    let s = this.sessions.get(id);
    if (!s) {
      s = { id, cwd: null, transcriptPath: null, title: null, kind: null, state: 'idle', live: false, lastEvent: Date.now(), permissionMode: null, model: null, effort: null, cost: null, queue: [], stopRequested: false, buffer: [] };
      this.sessions.set(id, s);
    }
    for (const [k, v] of Object.entries(patch)) if (v !== undefined && v !== null) s[k] = v;
    if (!s.transcriptPath && !id.startsWith('tap-') && !id.startsWith('new-')) s.transcriptPath = T.findTranscript(id);
    if (!s.title && s.transcriptPath) {
      const m = T.peekMeta(s.transcriptPath);
      s.title = m.best;
      if (!s.cwd) s.cwd = m.cwd;
      s.source = m.source;
    }
    return s;
  }

  /** The AI title (or one you set) lands in the transcript after a turn: pick it up like VS Code does. */
  refreshTitle(s) {
    if (!s) return;
    if (!s.transcriptPath && s.id && !s.id.startsWith('tap-') && !s.id.startsWith('new-')) s.transcriptPath = T.findTranscript(s.id);
    if (!s.transcriptPath) return;
    // The file is written a moment after the result arrives; look again shortly.
    clearTimeout(s._titleT);
    s._titleT = setTimeout(() => {
      const t = T.peekMeta(s.transcriptPath).best;
      if (t && t !== s.title) { s.title = t; this.broadcastState(); }
    }, 1500);
    if (s._titleT.unref) s._titleT.unref();
  }

  tapFor(key) {
    for (const t of this.live.taps.values()) if (t.alive && t.key === key) return t;
    return null;
  }
  ownedFor(key) { const o = this.owned.get(key); return o && o.state !== 'exited' ? o : null; }
  driverFor(key) { return this.tapFor(key) || this.ownedFor(key); }
  /** What the next message will use (model, effort, ultracode…), straight from the CLI like the VS Code panel reads it. */
  async refreshApplied(key) {
    const d = this.driverFor(key);
    const s = this.sessions.get(key);
    if (!d || !s) return;
    try {
      const r = await d.control('get_settings', {}, 8000);
      const a = (r && r.applied) || {};
      s.applied = { effort: a.effort || null, ultracode: !!a.ultracode, ultracodeRequested: !!a.ultracodeRequested, ultracodeAvailable: a.ultracodeAvailable === true, ultrathinkAvailable: !!a.ultrathinkAvailable, model: a.model || null };
      s.effort = s.applied.effort || s.effort;
      s.outputStyle = (r.effective && r.effective.outputStyle) || s.outputStyle || null;
    } catch { /* older CLI: keep what we know */ }
    try {
      const c = await d.control('get_context_usage', { detail: 'summary' }, 8000);
      if (c && c.maxTokens) s.context = { used: c.totalTokens, max: c.maxTokens, pct: Math.round(c.percentage || 0), autoCompact: c.autoCompactThreshold || null };
    } catch { /* ignore */ }
    this.toWatchers('controls', { sessionId: key });
    this.broadcastState();
  }
  /** Prompt-cache clock and last usage, from assistant messages (same source as the VS Code footer). */
  noteUsage(key, msg) {
    const s = this.sessions.get(key);
    const u = msg && msg.message && msg.message.usage;
    if (!s || !u) return;
    const cc = u.cache_creation || {};
    const ttl = (cc.ephemeral_1h_input_tokens || 0) > 0 ? 3600000 : (cc.ephemeral_5m_input_tokens || 0) > 0 ? 300000 : (s.cache && s.cache.ttl) || null;
    if ((u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) > 0 && ttl) s.cache = { ttl, at: Date.now() };
    s.lastUsage = { input: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), output: u.output_tokens || 0 };
  }

  agentsOf(key) {
    const s = this.sessions.get(key);
    if (!s) return null;
    if (!s.agents) s.agents = new AgentTracker();
    return s.agents;
  }
  /** Feed a stream message to the session's agent map; tell watchers when it changes. */
  trackAgents(key, msg) {
    const a = this.agentsOf(key);
    if (!a || !a.onMessage(msg)) return;
    clearTimeout(a._push);
    a._push = setTimeout(() => {
      const s = this.sessions.get(key);
      const l = a.list(s && s.transcriptPath);
      this.toWatchers('agents', { sessionId: key, agents: l.agents, earlier: l.earlier });
      this.broadcastState();
    }, 150);
  }

  sessionHasPending(key) { return [...this.pending.values()].some(p => p.sessionId === key && p.kind !== 'waiting'); }

  publicSession(s) {
    const tap = this.tapFor(s.id), o = !tap && this.ownedFor(s.id);
    let state = s.state, kind = s.kind;
    if (tap) { kind = 'vscode'; state = this.sessionHasPending(s.id) ? 'needs-you' : (tap.state.busy ? 'running' : 'idle'); }
    else if (o) { kind = 'phone'; state = this.sessionHasPending(s.id) ? 'needs-you' : (o.state === 'running' ? 'running' : 'idle'); }
    else if (kind === 'vscode' || kind === 'phone') { kind = null; if (state !== 'ended') state = 'idle'; }
    return {
      id: s.id, cwd: s.cwd, title: s.title, state, kind, live: !!(tap || o || (s.kind === 'terminal' && s.live)),
      controllable: !!(tap || o), lastEvent: s.lastEvent,
      model: tap ? tap.state.model : o ? o.model : s.model, effort: s.effort,
      permissionMode: tap ? tap.state.permissionMode : o ? o.permissionMode : s.permissionMode,
      cost: o ? o.cost : s.cost, queued: s.queue.length,
      source: tap ? 'vscode' : o ? 'phone' : s.kind === 'terminal' ? 'terminal' : (s.source || null),
      suggestion: s.suggestion || null, pendingMessages: (s.cmdQueue || []).filter(q => q.state === 'queued').map(q => ({ uuid: q.uuid, text: q.text })),
      agentsRunning: s.agents ? [...s.agents.tasks.values()].filter(t => t.status === 'running').length : 0,
      applied: s.applied || null, context: s.context || null, cache: s.cache || null, fastMode: s.fastMode || null, outputStyle: s.outputStyle || null,
    };
  }

  publicPending(p) {
    return {
      id: p.id, sessionId: p.sessionId, kind: p.kind, tool: p.tool, input: p.input, suggestions: p.suggestions, reason: p.reason, createdAt: p.createdAt, message: p.message,
      // Structured choices so the phone can offer each one separately (like VS Code's numbered options).
      options: (p.rawSuggestions || []).map((s, i) => ({ index: i, type: s && s.type, mode: s && s.mode, label: (p.suggestions || [])[i] })).filter(o => !(o.type === 'setMode' && o.mode === 'bypassPermissions' && !this.opts.allowBypass)),
    };
  }

  snapshot() {
    return {
      version: BRIDGE_VERSION,
      away: this.away,
      host: os.hostname(),
      hooks: this.hookStatus ? this.hookStatus() : 'unknown',
      sync: this.syncStatus ? this.syncStatus() : 'unknown',
      windows: [...this.windowAgents.values()].map(w => ({ folders: w.folders || [] })),
      allowBypass: !!this.opts.allowBypass,
      sessions: [...this.sessions.values()].filter(s => !s.id.startsWith('new-')).sort((a, b) => b.lastEvent - a.lastEvent).slice(0, 40).map(s => this.publicSession(s)),
      pending: [...this.pending.values()].map(p => this.publicPending(p)),
      phones: [...this.clients].filter(c => c.deviceId !== 'local').length,
      service: !!this.opts.service,
      // expiresIn, not a time of day: the phone's clock may differ from this computer's.
      phoneRequests: this.relay.pendingRequests().map(r => ({ phoneId: r.phoneId, requestId: r.requestId, name: r.name, code: r.code, expiresIn: Math.max(0, r.expires - Date.now()) })),
    };
  }

  setAway(on) {
    this.away = !!on;
    try { if (this.away) fs.writeFileSync(this.awayFile, '1', { mode: 0o600 }); else fs.rmSync(this.awayFile, { force: true }); } catch { /* best effort */ }
    if (!this.away) for (const p of [...this.pending.values()]) if (p.kind === 'waiting') this.deliver(p, { release: true });
    this.toast(this.away ? 'Away mode on: terminal sessions send approvals and replies to your phone' : 'Away mode off');
    this.broadcastState();
    this.emit('away', this.away);
  }

  // ================================================================ broadcast
  send(c, event, data) { try { c.push(event, data); } catch { /* gone */ } }
  broadcast(event, data) { for (const c of this.clients) this.send(c, event, data); }
  /** Session-scoped events (transcript entries, streaming text) go only to clients watching that session. */
  toWatchers(event, data) {
    for (const c of this.clients) if (c.watch === data.sessionId || c.watch === '*') this.send(c, event, data);
  }
  broadcastState() {
    clearTimeout(this._stateTimer);
    this._stateTimer = setTimeout(() => { const s = this.snapshot(); this.broadcast('state', s); this.emit('state', s); }, 40);
  }
  toast(text, level = 'info') { this.broadcast('toast', { text, level }); }
  ping() { for (const c of this.clients) try { c.ping(); } catch { /* ignore */ } }

  /** Registers a live connection. c: { push(event, data), ping(), end(), deviceId } */
  addClient(c, who, watch) {
    // Relay phone ids live in their own namespace so LAN revocation (dropDevice) never matches them.
    c.deviceId = who.kind === 'device' ? who.device.id : who.kind === 'relay' ? 'relay:' + who.device.id : 'local';
    c.kind = who.kind;
    c.clientId = rid();
    c.watch = watch || null;
    this.clients.add(c);
    this.send(c, 'hello', { clientId: c.clientId, host: os.hostname(), version: 3, transport: c.transport });
    this.send(c, 'state', this.snapshot());
    this.broadcastState();
  }
  removeClient(c) { if (this.clients.delete(c)) this.broadcastState(); }

  onUpgrade(req, socket) {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/api/ws') return WS.reject(socket, 400);
    const ip = clean(req.socket.remoteAddress);
    // The key rides in the subprotocol header ("tetherline, cr.<key>"; apps before 0.5 send "claude-remote"), never in the URL.
    const protos = String(req.headers['sec-websocket-protocol'] || '').split(',').map(x => x.trim());
    const tokProto = protos.find(x => x.startsWith('cr.'));
    const who = tokProto ? this.auth.check(tokProto.slice(3), ip, isLoopback(req.socket.remoteAddress)) : null;
    if (!who) {
      if (this.auth.isBlocked(ip)) return WS.reject(socket, 429);
      this.auth.failed(ip);
      return WS.reject(socket, 401);
    }
    const ws = WS.accept(req, socket, protos.includes('tetherline') ? 'tetherline' : 'claude-remote');
    if (!ws) return;
    const c = {
      transport: 'ws',
      push: (event, data) => ws.send(JSON.stringify({ e: event, d: data })),
      ping: () => ws.ping(),
      end: () => ws.close(1000),
    };
    ws.onclose = () => this.removeClient(c);
    ws.onmessage = text => this.onWsMessage(c, who, text);
    this.addClient(c, who, url.searchParams.get('watch'));
  }

  async onWsMessage(c, who, text) {
    // A relay phone whose approval was revoked (or whose key no longer matches the pin) gets nothing, not even watch.
    if (who.kind === 'relay' && !this.relay.isTrusted(who.device.id)) { c.end(); return; }
    let m; try { m = JSON.parse(text); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.op === 'watch') {
      if (m.sessionId === null || (typeof m.sessionId === 'string' && /^[\w*-]{1,80}$/.test(m.sessionId))) c.watch = m.sessionId;
      return;
    }
    if (m.op !== 'req' || typeof m.path !== 'string' || !m.path.startsWith('/api/') || m.path.startsWith('/api/stream') || m.path.startsWith('/api/media/')) return;
    // Revoked while connected: stop serving.
    if (who.kind === 'device' && !this.auth.devices().some(d => d.id === who.device.id)) { c.end(); return; }
    const reply = (status, body) => c.push('res', { id: m.id, status, body });
    const req = { method: String(m.method || 'GET').toUpperCase(), who, _body: m.body && typeof m.body === 'object' ? m.body : {}, on() {}, socket: {} };
    const res = {
      headersSent: false, destroyed: false, status: 200,
      writeHead(code) { this.status = code; this.headersSent = true; },
      end(body) { let b = null; try { b = body ? JSON.parse(body) : null; } catch { b = null; } reply(this.status, b); },
      write() {}, on() {},
    };
    try { await this.api(req, res, new URL(m.path, 'http://x')); }
    catch (e) { reply(e.status || 400, { error: e.message }); }
  }

  pushEntries(key, entries) {
    this.flushDeltas(key);
    entries = this.media.externalize(entries);
    const s = this.sessions.get(key);
    if (s) {
      s.lastEvent = Date.now();
      s.buffer.push(...entries);
      if (s.buffer.length > 800) s.buffer.splice(0, s.buffer.length - 800);
    }
    this.toWatchers('entries', { sessionId: key, entries });
  }

  echoUser(key, text, remote = true) {
    this.pushEntries(key, [{ uuid: 'local-' + rid(), ts: new Date().toISOString(), role: 'user', remote, blocks: [{ t: 'text', text }] }]);
  }

  mergeBuffered(key, entries) {
    const s = this.sessions.get(key);
    if (!s || !s.buffer.length || !this.driverFor(key)) return entries;
    const uuids = new Set(entries.map(e => e.uuid));
    const userTexts = new Set(entries.filter(e => e.role === 'user').map(e => e.blocks.filter(b => b.t === 'text').map(b => b.text).join('\n').trim()));
    // Only live entries inside the window the transcript covers: anything older belongs to history the
    // phone didn't ask for (and used to land at the bottom of the feed, out of order). Inside the window,
    // live copies fill what the file holds but the reader hides (e.g. thinking stored without a duration),
    // or what hasn't been written to the file yet.
    const start = entries.length ? Date.parse(entries[0].ts) : NaN;
    const extra = s.buffer.filter(e => {
      if (uuids.has(e.uuid)) return false;
      const t = Date.parse(e.ts);
      if (!Number.isNaN(start) && !Number.isNaN(t) && t < start) return false;
      if (String(e.uuid).startsWith('local-')) return !userTexts.has(e.blocks.map(b => b.text).join('\n').trim());
      return true;
    });
    if (!extra.length) return entries;
    return sortByTime(entries.concat(extra));
  }

  ensureTail(s) {
    if (!s.transcriptPath || this.driverFor(s.id)) return;
    const t = this.tailers.get(s.id);
    if (t) { t.touched = Date.now(); return; }
    const tailer = new T.Tailer(s.transcriptPath, entries => {
      if (this.driverFor(s.id)) return;
      const cur = this.tailers.get(s.id); if (cur) cur.touched = Date.now();
      this.toWatchers('entries', { sessionId: s.id, entries: this.media.externalize(entries) });
    });
    this.tailers.set(s.id, { tailer, touched: Date.now() });
  }
  dropTail(id) { const t = this.tailers.get(id); if (t) { t.tailer.close(); this.tailers.delete(id); } }

  collect() {
    const now = Date.now();
    for (const [id, t] of this.tailers) {
      const s = this.sessions.get(id);
      const busy = s && (s.state === 'running' || s.state === 'waiting' || s.state === 'needs-you');
      if (!busy && now - t.touched > 15 * 60 * 1000) this.dropTail(id);
    }
    for (const [id, o] of this.owned) {
      if (o.state === 'idle' && !this.sessionHasPending(id) && now - o.lastActive > this.ownedIdleMs) { this.log(`closing idle phone session ${id}`); o.close(); }
    }
    for (const [id, s] of this.sessions) {
      if ((s.state === 'ended' || id.startsWith('tap-')) && !this.driverFor(id) && now - s.lastEvent > 6 * 3600 * 1000) this.sessions.delete(id);
    }
  }

  // ================================================================ pending items
  /** deliver(decision|null) is called exactly once (null = cancelled). */
  addPending(kind, sessionId, fields, deliver) {
    const p = { id: rid(), kind, sessionId, createdAt: Date.now(), ...fields, _deliver: deliver };
    if (!p.noTimeout) {
      p._timer = setTimeout(() => {
        if (kind === 'waiting') this.deliver(p, { release: true }, 'timed out');
        else this.cancelPending(p, 'timed out');
      }, this.holdMs);
    }
    this.pending.set(p.id, p);
    const s = this.sessions.get(sessionId);
    if (s) { if (!this.driverFor(sessionId)) s.state = kind === 'waiting' ? 'waiting' : 'needs-you'; s.lastEvent = Date.now(); }
    this.broadcast('pending', this.publicPending(p));
    this.broadcastState();
    this.emit('pending', this.publicPending(p));
    this.relay.nudge();   // wakes phones that are offline (an empty Web Push through the relay)
    return p;
  }

  deliver(p, decision, why) {
    if (!this.pending.has(p.id)) return;
    this.pending.delete(p.id);
    clearTimeout(p._timer);
    const s = this.sessions.get(p.sessionId);
    if (s && s.state !== 'ended' && !this.driverFor(p.sessionId)) s.state = p.kind === 'waiting' ? (decision && decision.text ? 'running' : 'idle') : 'running';
    if (why) this.log(`pending ${p.kind} ${p.id}: ${why}`);
    this.broadcast('resolved', { id: p.id, why: why || 'answered' });
    this.broadcastState();
    this.emit('resolved', p.id);
    try { p._deliver(decision); } catch (e) { this.log(`deliver failed: ${e.message}`); }
  }
  cancelPending(p, why) { this.deliver(p, null, why); }
  dropPending(p, why) {   // answered elsewhere: remove without delivering
    if (!this.pending.has(p.id)) return;
    this.pending.delete(p.id); clearTimeout(p._timer);
    this.broadcast('resolved', { id: p.id, why });
    this.broadcastState();
    this.emit('resolved', p.id);
  }

  /** Answer a pending item. body.action: allow | always | deny | answer | message | release */
  resolvePending(id, body = {}) {
    const p = this.pending.get(id);
    if (!p) return false;
    const a = body.action;
    if (p.kind === 'waiting') {
      if (a === 'message' && typeof body.text === 'string' && body.text) { this.echoUser(p.sessionId, body.text); this.deliver(p, { text: body.text }); }
      else this.deliver(p, { release: true });
      return true;
    }
    let decision;
    if (a === 'allow' || a === 'always' || a === 'answer') {
      const input = a === 'answer' ? { ...p.rawInput, answers: sanitizeAnswers(body.answers) } : p.rawInput;
      decision = { behavior: 'allow', updatedInput: input };
      const raw = Array.isArray(p.rawSuggestions) ? p.rawSuggestions : [];
      let chosen = [];
      if (Array.isArray(body.apply)) chosen = body.apply.filter(i => Number.isInteger(i) && raw[i]).map(i => raw[i]);
      else if (a === 'always') chosen = raw;
      chosen = chosen.filter(s => !(s && s.type === 'setMode' && s.mode === 'bypassPermissions' && !this.opts.allowBypass));
      if (chosen.length) decision.updatedPermissions = chosen;
    } else {
      const who = body.from === 'desktop' ? 'in VS Code' : 'from their phone';
      const msg = typeof body.message === 'string' ? body.message.slice(0, 4000) : '';
      decision = { behavior: 'deny', message: msg ? `The user denied this ${who}: ${msg}` : `The user denied this ${who}.` };
      if (body.interrupt) decision.interrupt = true;
    }
    this.deliver(p, decision);
    return true;
  }

  permissionFields(req) {
    return {
      tool: req.tool_name, rawInput: req.input || req.tool_input || {}, input: T.clipInput(req.input || req.tool_input || {}),
      rawSuggestions: req.permission_suggestions || null,
      suggestions: (req.permission_suggestions || []).map(describeSuggestion),
      reason: req.decision_reason ? String(req.decision_reason).replace(/\x1b\[[0-9;]*m/g, '').slice(0, 500) : null,
    };
  }

  // ================================================================ VS Code sessions (taps)
  attachTap(tap) {
    this.log(`tap connected: ${tap.key} (pid ${tap.state.pid}, ${tap.state.cwd})`);
    this.adoptTapKey(tap, null);
    tap.on('state', prevKey => {
      if (prevKey !== tap.key) this.adoptTapKey(tap, prevKey);
      const s = this.session(tap.key, { cwd: tap.state.cwd, model: tap.state.model, permissionMode: tap.state.permissionMode });
      s.lastEvent = Date.now();
      this.broadcastState();
    });
    tap.on('init', () => { this.broadcast('controls', { sessionId: tap.key }); this.refreshApplied(tap.key); });
    tap.on('event', m => this.onTapEvent(tap, m));
    tap.on('close', () => {
      const k = tap.key;
      this.log(`tap closed: ${k}`);
      for (const p of [...this.pending.values()]) if (p.tapId === tap.id) this.dropPending(p, 'session closed');
      const s = this.sessions.get(k);
      if (s) { s.live = false; s.state = 'idle'; }
      this.broadcast('turn-end', { sessionId: k });
      this.broadcastState();
    });
    this.emit('tap', tap);
  }

  adoptTapKey(tap, prevKey) {
    const key = tap.key;
    // The same session was running on the bridge (phone): VS Code takes over cleanly.
    const o = this.ownedFor(key);
    if (o) { this.log(`session ${key} opened in VS Code: closing the bridge copy`); this.owned.delete(key); o.close(); }
    if (prevKey && this.sessions.has(prevKey)) {
      const old = this.sessions.get(prevKey);
      this.sessions.delete(prevKey);
      if (!this.sessions.has(key)) { old.id = key; old.transcriptPath = null; this.sessions.set(key, old); }
      for (const p of this.pending.values()) if (p.sessionId === prevKey) p.sessionId = key;
      this.broadcast('redirect', { from: prevKey, to: key });
    }
    const s = this.session(key, { cwd: tap.state.cwd, model: tap.state.model, permissionMode: tap.state.permissionMode });
    s.kind = 'vscode'; s.live = true; s.lastEvent = Date.now();
    this.dropTail(key);
    // A tap that reconnects after a bridge restart re-announces prompts that are still open.
    for (const { id, req } of (tap._helloPerms || [])) this.addTapPermission(tap, id, req);
    tap._helloPerms = null;
    this.broadcastState();
  }

  addTapPermission(tap, requestId, req) {
    for (const p of this.pending.values()) if (p.tapId === tap.id && p.tapReq === requestId) return;
    const kind = req.tool_name === 'AskUserQuestion' ? 'question' : 'permission';
    this.addPending(kind, tap.key, { ...this.permissionFields(req), tapId: tap.id, tapReq: requestId, noTimeout: true }, decision => {
      if (!decision) return;   // cancelled here: VS Code still shows its own prompt
      tap.answer(requestId, decision).catch(e => this.toast(`Could not answer: ${e.message}`, 'error'));
    });
  }

  onTapEvent(tap, m) {
    const key = tap.key;
    switch (m.t) {
      case 'msg': {
        const msg = m.m || {};
        if (msg.type === 'result') {
          const s = this.sessions.get(key);
          if (s && typeof msg.total_cost_usd === 'number') s.cost = msg.total_cost_usd;
          if (msg.is_error && msg.subtype !== 'error_during_execution' && msg.result) this.toast(`Claude: ${String(msg.result).slice(0, 300)}`, 'error');
          this.flushDeltas(key);
          this.refreshTitle(s);
          this.broadcast('turn-end', { sessionId: key, cost: s && s.cost, duration: msg.duration_ms, ok: !msg.is_error, title: s && s.title });
          if (s && msg.fast_mode_state) s.fastMode = msg.fast_mode_state;
          this.refreshApplied(key);
          this.broadcastState();
          return;
        }
        if (msg.type === 'prompt_suggestion') {
          const s = this.sessions.get(key);
          if (s) s.suggestion = typeof msg.suggestion === 'string' ? msg.suggestion.slice(0, 500) : null;
          this.toWatchers('suggestion', { sessionId: key, text: s && s.suggestion });
          return;
        }
        if (msg.type === 'command_lifecycle' && typeof msg.command_uuid === 'string') {
          const s = this.session(key);
          s.cmdQueue = s.cmdQueue || [];
          const item = s.cmdQueue.find(q => q.uuid === msg.command_uuid);
          if (msg.state === 'queued') { if (item) item.state = 'queued'; else s.cmdQueue.push({ uuid: msg.command_uuid, text: (s.sent && s.sent.get(msg.command_uuid)) || '', state: 'queued' }); }
          else s.cmdQueue = s.cmdQueue.filter(q => q.uuid !== msg.command_uuid);
          this.toWatchers('queue', { sessionId: key, items: s.cmdQueue.slice(-20) });
          return;
        }
        if (msg.type === 'rate_limit_event') {
          const info = msg.rate_limit_info || msg;
          if (info && (info.status === 'rejected' || info.status === 'allowed_warning')) this.toast(info.status === 'rejected' ? `Rate limit reached${info.resetsAt ? ', resets ' + new Date(info.resetsAt * 1000).toLocaleTimeString() : ''}` : 'Close to the rate limit', info.status === 'rejected' ? 'error' : 'info');
          return;
        }
        if (msg.type === 'system') {
          const s = this.sessions.get(key);
          if (msg.subtype === 'session_title_changed' && s && msg.title && (!msg.session_id || msg.session_id === key)) { s.title = String(msg.title).slice(0, 200); this.broadcastState(); }
          if (msg.subtype === 'compact_boundary') { this.toast('Conversation compacted'); if (s) s.cache = null; }
          if (msg.subtype === 'init' && s) { if (msg.effort) s.effort = msg.effort; if (msg.fast_mode_state) s.fastMode = msg.fast_mode_state; if (msg.output_style) s.outputStyle = msg.output_style; }
          this.trackAgents(key, msg);
          return;
        }
        if ((msg.type === 'user' || msg.type === 'assistant') && msg.parent_tool_use_id) { this.trackAgents(key, msg); return; }
        if (msg.type === 'assistant' && !msg.parent_tool_use_id) this.noteUsage(key, msg);
        if ((msg.type === 'user' || msg.type === 'assistant') && !msg.parent_tool_use_id) {
          const e = T.normalize({ ...msg, uuid: msg.uuid || 'v-' + rid(), timestamp: msg.timestamp || new Date().toISOString() });
          if (e) {
            if (e.role === 'user') { const s = this.sessions.get(key); if (s && !s.title) { const t = e.blocks.find(b => b.t === 'text'); if (t) s.title = t.text.replace(/\s+/g, ' ').slice(0, 120); } }
            this.pushEntries(key, [e]);
          }
        }
        return;
      }
      case 'delta': this.forwardDelta(key, m.e); return;
      case 'perm': this.addTapPermission(tap, m.id, m.req || {}); return;
      case 'perm_resolved':
        for (const p of [...this.pending.values()]) if (p.tapId === tap.id && p.tapReq === m.id) this.dropPending(p, m.by === 'desktop' ? 'answered in VS Code' : m.by);
        return;
    }
  }

  forwardDelta(key, ev) {
    if (!ev) return;
    this._deltas = this._deltas || new Map();
    let d = this._deltas.get(key);
    if (ev.type === 'message_start') {
      if (d) { clearTimeout(d.timer); this._deltas.delete(key); }
      this.toWatchers('delta', { sessionId: key, k: 'reset' });
      return;
    }
    if (ev.type !== 'content_block_delta' || !ev.delta) return;
    const k = ev.delta.type === 'text_delta' ? 'text' : ev.delta.type === 'thinking_delta' ? 'thinking' : null;
    if (!k) return;
    if (!d) { d = { text: '', thinking: '', timer: null }; this._deltas.set(key, d); }
    d[k] += k === 'text' ? ev.delta.text : ev.delta.thinking;
    if (!d.timer) d.timer = setTimeout(() => this.flushDeltas(key), 50);
  }
  /** Send any batched streaming text now. Called before a finished message goes out, so a late
   *  batch can never arrive after the final text (which would leave a stray draft on the phone). */
  flushDeltas(key) {
    const d = this._deltas && this._deltas.get(key);
    if (!d) return;
    clearTimeout(d.timer);
    this._deltas.delete(key);
    if (d.thinking) this.toWatchers('delta', { sessionId: key, k: 'thinking', text: d.thinking });
    if (d.text) this.toWatchers('delta', { sessionId: key, k: 'text', text: d.text });
  }

  syncEnabled() { return this.syncStatus ? this.syncStatus() === 'on' : true; }

  windowFor(cwd) {
    if (!cwd) return null;
    for (const w of this.windowAgents.values()) if ((w.folders || []).some(f => sameDir(f, cwd))) return w;
    return null;
  }

  waitForTap(match, ms = 30000) {
    return new Promise((resolve, reject) => {
      for (const t of this.live.taps.values()) if (t.alive && match(t)) return resolve(t);
      const onTap = t => { if (match(t)) { done(); resolve(t); } };
      const timer = setTimeout(() => { done(); reject(new Error('VS Code opened the session, but Claude did not start in time. Check VS Code.')); }, ms);
      const done = () => { clearTimeout(timer); this.live.removeListener('tap', onTap); };
      this.live.on('tap', onTap);
    });
  }

  /** Make sure a session is running somewhere we can drive it: VS Code first, the bridge as fallback. */
  async ensureLive(key, opts = {}) {
    if (!KEY_RE.test(key)) throw new Error('Bad session id');
    const d = this.driverFor(key);
    if (d) return d;
    if (key.startsWith('tap-') || key.startsWith('new-')) throw new Error('That session has closed');
    const s = this.session(key);
    if (s.kind === 'terminal' && s.live && s.state !== 'ended') throw new Error('This session is running in a terminal. Reply and approve from here; change its model or mode in the terminal.');
    if (!s.cwd || !fs.existsSync(s.cwd)) throw new Error(`Can't find the folder for this session (${s.cwd || 'unknown'})`);
    for (const p of [...this.pending.values()]) if (p.sessionId === key && p.kind === 'waiting') this.deliver(p, { release: true }, 'reopened');
    const w = this.syncEnabled() && this.windowFor(s.cwd);
    if (w) {
      this.toast('Opening the session in VS Code…');
      const waiting = this.waitForTap(t => t.sessionId === key);
      await w.openSession(key);
      return waiting;
    }
    return this.startOwned({ cwd: s.cwd, resume: key, ...opts });
  }

  // ================================================================ phone sessions (bridge-run)
  async startOwned({ cwd, resume, text, model, effort, permissionMode }) {
    const key = resume || 'new-' + rid();
    const o = new OwnedSession({ claudePath: this.claudePath, cwd, resume, model, effort, permissionMode, allowBypass: this.opts.allowBypass, log: this.log });
    o.firstText = text;
    o.startKey = key;
    this.owned.set(key, o);
    this.attachOwned(o, resume ? null : key);
    if (resume) { const s = this.session(resume, { cwd }); s.kind = 'phone'; s.live = true; s.lastEvent = Date.now(); this.dropTail(resume); }
    this.broadcastState();
    try { await o.start(); }
    catch (e) { this.owned.delete(key); o.close(); throw new Error(`Could not start Claude: ${e.message}${o.stderr ? ' — ' + o.stderr.trim().split('\n').pop() : ''}`); }
    if (text) o.send(text);
    return o;
  }

  attachOwned(o, startKey) {
    o.on('session', (id, prev) => {
      if (startKey) this.owned.delete(startKey);
      if (prev) this.owned.delete(prev);
      this.owned.set(id, o);
      this.dropTail(id);
      const s = this.session(id, { cwd: o.cwd });
      s.kind = 'phone'; s.live = true; s.lastEvent = Date.now();
      if (!s.title && o.firstText) s.title = o.firstText.replace(/\s+/g, ' ').slice(0, 120);
      if (startKey && o.firstText) this.echoUser(id, o.firstText, false);
      if (prev) this.broadcast('redirect', { from: prev, to: id });
      if (startKey) this.broadcast('started', { key: startKey, sessionId: id });
      this.broadcastState();
    });
    o.on('change', () => this.broadcastState());
    o.on('notice', t => this.toast(t));
    o.on('system', m => { if (o.sessionId) this.trackAgents(o.sessionId, m); });
    o.on('entry', m => {
      if (m.parent_tool_use_id && o.sessionId) { this.trackAgents(o.sessionId, m); return; }
      if (m.type === 'assistant' && o.sessionId) this.noteUsage(o.sessionId, m);
      if (m.parent_tool_use_id || !o.sessionId) return;
      const isToolResult = m.type === 'user' && Array.isArray(m.message && m.message.content) && m.message.content.some(c => c.type === 'tool_result');
      if (m.type === 'user' && !isToolResult) return;   // we echo the user's own messages ourselves
      const e = T.normalize({ ...m, uuid: m.uuid || 'o-' + rid(), timestamp: m.timestamp || new Date().toISOString() });
      if (e) this.pushEntries(o.sessionId, [e]);
    });
    o.on('delta', ev => { if (o.sessionId) this.forwardDelta(o.sessionId, ev); });
    o.on('permission', (requestId, req) => {
      const sid = o.sessionId;
      if (!sid) { o.respond(requestId, { behavior: 'deny', message: 'Session not ready' }); return; }
      const kind = req.tool_name === 'AskUserQuestion' ? 'question' : 'permission';
      this.addPending(kind, sid, { ...this.permissionFields(req), ownedReq: requestId, noTimeout: true }, decision => {
        if (o.state === 'exited') return;
        try { o.respond(requestId, decision || { behavior: 'deny', message: 'The request was cancelled.' }); } catch { /* exited */ }
      });
    });
    o.on('cancel', requestId => { for (const p of [...this.pending.values()]) if (p.ownedReq === requestId) this.dropPending(p, 'withdrawn'); });
    o.on('result', m => {
      const s = o.sessionId && this.sessions.get(o.sessionId);
      if (o.sessionId) this.refreshApplied(o.sessionId);
      this.refreshTitle(s);
      if (m.is_error && m.subtype !== 'error_during_execution' && m.result) this.toast(`Claude: ${String(m.result).slice(0, 300)}`, 'error');
      if (o.sessionId) this.broadcast('turn-end', { sessionId: o.sessionId, cost: o.cost, duration: m.duration_ms, ok: !m.is_error, title: s && s.title });
      this.broadcastState();
    });
    o.on('error', err => this.toast(`Could not start claude (${this.claudePath}): ${err.message}`, 'error'));
    o.on('exit', (code, stderr) => {
      for (const [k, v] of this.owned) if (v === o) this.owned.delete(k);
      for (const p of [...this.pending.values()]) if (p.ownedReq && p.sessionId === o.sessionId) this.dropPending(p, 'session exited');
      if (o.sessionId) { const s = this.sessions.get(o.sessionId); if (s && !this.tapFor(o.sessionId)) { s.state = 'idle'; s.live = false; } this.broadcast('turn-end', { sessionId: o.sessionId }); }
      if (code && code !== 143 && code !== 130) this.toast(`claude exited (${code})${stderr ? ': ' + stderr.trim().split('\n').slice(-2).join(' ').slice(0, 300) : ''}`, 'error');
      this.broadcastState();
    });
  }

  // ================================================================ phone actions
  async startNew({ cwd, text, model, effort, permissionMode }) {
    let st;
    try { st = fs.statSync(cwd); } catch { st = null; }
    if (!cwd || !path.isAbsolute(cwd) || !st || !st.isDirectory()) throw new Error(`Folder not found: ${cwd}`);
    if (permissionMode && !MODES.includes(permissionMode)) throw new Error('Unknown permission mode');
    if (permissionMode === 'bypassPermissions' && !this.opts.allowBypass) throw new Error('Bypass permissions mode is turned off in VS Code settings');
    if (effort && !EFFORTS.includes(effort)) throw new Error('Unknown effort level');
    const w = this.syncEnabled() && this.windowFor(cwd);
    if (w) {
      const since = Date.now();
      const waiting = this.waitForTap(t => !t.sessionId && sameDir(t.state.cwd, cwd) && t.createdAt >= since - 500);
      await w.newSession();
      const tap = await waiting;
      try {
        if (model && model !== 'default') await tap.control('apply_flag_settings', { settings: { model } });
        if (effort) { await tap.control('apply_flag_settings', { settings: { effortLevel: effort } }); this.session(tap.key).effort = effort; }
        if (permissionMode && permissionMode !== 'default') await tap.control('set_permission_mode', { mode: permissionMode });
      } catch (e) { this.toast(`Started, but a setting failed: ${e.message}`, 'error'); }
      const s = this.session(tap.key);
      if (text) { s.title = s.title || text.replace(/\s+/g, ' ').slice(0, 120); await tap.send(text); }
      // Hand the phone the real session id (assigned on the first turn), not the temporary key.
      for (let i = 0; i < 50 && !tap.sessionId && tap.alive; i++) await new Promise(r => setTimeout(r, 100));
      this.broadcastState();
      return { sessionId: tap.key, where: 'vscode' };
    }
    const o = await this.startOwned({ cwd, text, model: model === 'default' ? undefined : model, effort, permissionMode });
    return { key: o.startKey, where: 'phone' };
  }

  async sendMessage(key, text, images) {
    const content = buildContent(text, images);
    const tap = this.tapFor(key);
    if (tap) {
      const r = await tap.send(text, content);
      const s = this.session(key);
      if (r && r.uuid) { s.sent = s.sent || new Map(); s.sent.set(r.uuid, text || '[image]'); if (s.sent.size > 50) s.sent.delete(s.sent.keys().next().value); }
      if (s.suggestion) { s.suggestion = null; this.toWatchers('suggestion', { sessionId: key, text: null }); }
      this.broadcastState(); return 'sent';
    }
    const o = this.ownedFor(key);
    if (o) { o.send(content); this.echoUser(key, text || '[image]', false); this.broadcastState(); return 'sent'; }
    const s = this.session(key);
    const waiting = [...this.pending.values()].find(p => p.sessionId === key && p.kind === 'waiting');
    // A terminal session is reached through Claude Code's hooks, which carry text only: say so instead of
    // dropping the photos and reporting the message as delivered.
    if (images && images.length && (waiting || (s.kind === 'terminal' && s.live && (s.state === 'running' || s.state === 'needs-you')))) {
      throw Object.assign(new Error("Photos can't reach a session running in a terminal. Send the text alone, or attach the photo in the terminal."), { status: 400 });
    }
    if (waiting && text) { this.resolvePending(waiting.id, { action: 'message', text }); return 'delivered'; }
    if (s.kind === 'terminal' && s.live && (s.state === 'running' || s.state === 'needs-you') && text) {
      s.queue.push(text); this.echoUser(key, text); this.broadcastState(); return 'queued';
    }
    const d = await this.ensureLive(key);
    if (d.kind === 'tap') { await d.send(text, content); return 'opened'; }
    d.send(content); this.echoUser(key, text || '[image]', false);
    return 'resumed';
  }

  async control(key, action, value) {
    if (action === 'interrupt') return this.stopSession(key);
    const d = await this.ensureLive(key);
    const s = this.session(key);
    const isTap = d.kind === 'tap';
    switch (action) {
      case 'model': {
        const model = !value || value === 'default' ? null : String(value).slice(0, 100);
        if (isTap) { await d.control('apply_flag_settings', { settings: { model } }); if (model) d.state.model = model; }
        else await d.setModel(model);
        s.model = model; this.refreshApplied(key); return { model };
      }
      case 'effort': {
        const level = value ? String(value) : null;
        if (level && !EFFORTS.includes(level)) throw new Error('Unknown effort level');
        // Changing effort without the ultracode key turns ultracode off, so carry it along (like the panel).
        const keepUltra = s.applied && s.applied.ultracodeRequested;
        await d.control('apply_flag_settings', { settings: { effortLevel: level, ...(keepUltra ? { ultracode: true } : {}) } });
        s.effort = level; if (!isTap) d.effort = level;
        this.refreshApplied(key); return { effort: level };
      }
      case 'ultracode': {
        await d.control('apply_flag_settings', { settings: { ultracode: value ? true : null } });
        s.applied = { ...(s.applied || {}), ultracodeRequested: !!value, ultracode: !!value };
        this.refreshApplied(key); return { ultracode: !!value };
      }
      case 'thinking': {
        await d.control('set_max_thinking_tokens', value ? { max_thinking_tokens: 31999, thinking_display: 'summarized' } : { max_thinking_tokens: 0 }, 10000);
        s.thinkingOff = !value; this.broadcastState(); return { thinking: !!value };
      }
      case 'fast': {
        if (isTap) await d.send('/fast'); else d.send('/fast');
        return { ok: true };
      }
      case 'outputStyle': {
        const style = String(value || '').slice(0, 100);
        if (!style) throw new Error('Pick a style');
        await d.control('update_settings', { source: 'localSettings', settings: { outputStyle: style } }, 10000);
        s.outputStyle = style; this.broadcastState(); return { outputStyle: style };
      }
      case 'mode': {
        if (!MODES.includes(value)) throw new Error('Unknown mode');
        if (value === 'bypassPermissions' && !this.opts.allowBypass) throw new Error('Bypass permissions mode is turned off in VS Code settings');
        const r = await d.control('set_permission_mode', { mode: value });
        const mode = (r && r.mode) || value;
        if (isTap) d.state.permissionMode = mode; else d.permissionMode = mode;
        this.broadcastState(); return { permissionMode: mode };
      }
      case 'context': return d.control('get_context_usage', {}, 20000);
      case 'mcp': return d.control('mcp_status', {}, 20000);
      case 'mcp_toggle': {
        if (!value || typeof value.name !== 'string') throw new Error('Missing server name');
        return d.control('mcp_toggle', { serverName: value.name.slice(0, 200), enabled: !!value.enabled }, 30000);
      }
      case 'background': return d.control('background_tasks', {}, 10000);
      case 'rename': {
        const title = String(value || '').trim().slice(0, 200);
        if (!title) throw new Error('Empty title');
        await d.control('rename_session', { title, source: 'remote' }, 10000).catch(() => null);
        s.title = title; this.broadcastState(); return { title };
      }
      // ---- what the VS Code panel can do, from the phone (Claude Code control requests)
      case 'rewind': {
        const v = value || {};
        if (typeof v.messageId !== 'string' || !/^[\w-]{8,80}$/.test(v.messageId)) throw new Error('Pick a message to rewind to');
        return d.control('rewind_files', { user_message_id: v.messageId, dry_run: !!v.dryRun }, 60000);
      }
      case 'stop_task': return d.control('stop_task', { task_id: taskId(value) }, 15000);
      case 'task_output': return d.control('get_task_output', { task_id: taskId(value) }, 15000);
      case 'side_question': {
        const q = String(value || '').trim().slice(0, 4000);
        if (!q) throw new Error('Ask something first');
        return d.control('side_question', { question: q }, 180000);
      }
      case 'queue_cancel': {
        const id = String(value || '');
        if (!/^[\w-]{8,80}$/.test(id)) throw new Error('Unknown message');
        const r = await d.control('cancel_async_message', { message_uuid: id }, 10000);
        if (r && r.cancelled) { s.cmdQueue = (s.cmdQueue || []).filter(q => q.uuid !== id); this.toWatchers('queue', { sessionId: key, items: s.cmdQueue }); }
        return r;
      }
      case 'usage': return d.control('get_usage', {}, 20000);
      case 'plan': return d.control('get_plan', {}, 15000);
      case 'rules': return d.control('list_permission_rules', {}, 15000);
      case 'hooks': return d.control('get_hooks_listing', {}, 15000);
      case 'skills': return d.control('get_skills_dialog', {}, 15000);
      case 'memory': return d.control('get_memory_dialog', {}, 15000);
      case 'status': return d.control('get_status', {}, 15000);
      case 'export': return d.control('export_conversation', {}, 30000);
      case 'mcp_reconnect': {
        if (!value || typeof value.name !== 'string') throw new Error('Missing server name');
        return d.control('mcp_reconnect', { serverName: value.name.slice(0, 200) }, 60000);
      }
      case 'mcp_auth': {
        if (!value || typeof value.name !== 'string') throw new Error('Missing server name');
        return d.control('mcp_authenticate', { serverName: value.name.slice(0, 200) }, 60000);
      }
      case 'release':
        if (isTap) throw new Error('This session lives in VS Code. Close its tab there.');
        d.close(); return { ok: true };
      default: throw new Error('Unknown action');
    }
  }

  controls(key) {
    const tap = this.tapFor(key);
    const o = !tap && this.ownedFor(key);
    const s = this.sessions.get(key) || {};
    const info = tap ? tap.init : o && o.info ? { models: o.info.models, commands: o.commands, agents: o.info.agents, claude_code_version: o.info.claude_code_version, output_styles: o.info.available_output_styles } : null;
    const base = {
      controllable: !!(tap || o),
      where: tap ? 'vscode' : o ? 'phone' : (s.kind === 'terminal' && s.live ? 'terminal' : null),
      canOpenInVSCode: !!(s.cwd && this.syncEnabled() && this.windowFor(s.cwd)),
      modes: MODES.filter(m => m !== 'bypassPermissions' || this.opts.allowBypass),
      model: tap ? tap.state.model : o ? o.model : null, effort: s.effort || (o && o.effort) || null,
      permissionMode: tap ? tap.state.permissionMode : o ? o.permissionMode : null, cost: o ? o.cost : s.cost,
    };
    if (!info) return base;
    return {
      ...base,
      models: (info.models || []).map(m => ({ value: m.value, resolved: m.resolvedModel || null, name: m.displayName, description: m.description, efforts: m.supportedEffortLevels || [], effort: m.supportsEffort !== false, fast: !!m.supportsFastMode, auto: !!m.supportsAutoMode })),
      styles: info.output_styles || [], outputStyle: s.outputStyle || null, applied: s.applied || null, fastMode: s.fastMode || null, thinkingOff: !!s.thinkingOff,
      commands: (info.commands || []).map(c => ({ name: c.name, description: c.description, hint: c.argumentHint || '' })),
      agents: info.agents || [],
      version: info.claude_code_version || null,
    };
  }

  stopSession(key) {
    const d = this.driverFor(key);
    if (d) (d.kind === 'tap' ? d.control('interrupt', {}, 10000) : d.interrupt()).catch(e => this.toast('Stop failed: ' + e.message, 'error'));
    const s = this.sessions.get(key);
    if (s && !d && (s.state === 'running' || s.state === 'needs-you')) s.stopRequested = true;
    for (const p of [...this.pending.values()]) {
      if (p.sessionId !== key) continue;
      if (p.kind === 'waiting') this.deliver(p, { release: true });
      else if (!p.tapId) this.resolvePending(p.id, { action: 'deny', interrupt: true, message: 'Stop' });
    }
    this.broadcastState();
    return { ok: true };
  }

  // ================================================================ hooks (terminal sessions)
  hookHold(kind, id, fields, res, convert) {
    return new Promise(resolve => {
      const p = this.addPending(kind, id, fields, decision => resolve(decision ? convert(decision) : null));
      res.on('close', () => { if (this.pending.has(p.id)) this.cancelPending(p, 'hook ended'); });
    });
  }

  async onHook(ev, res) {
    const id = ev.session_id;
    if (!id || typeof id !== 'string' || !KEY_RE.test(id)) return null;
    // VS Code sessions run through the tap, bridge-run ones through the control channel.
    if (this.driverFor(id)) return null;
    // Sessions from the official VS Code extension that are not wrapped (sync off) are not ours to steer.
    if (ev.cwd && !path.isAbsolute(String(ev.cwd))) return null;
    const route = this.away;
    const s = this.session(id, { cwd: ev.cwd, transcriptPath: ev.transcript_path, permissionMode: ev.permission_mode, lastEvent: Date.now() });
    s.kind = 'terminal'; s.live = true;
    this.ensureTail(s);

    switch (ev.hook_event_name) {
      case 'SessionStart':
        s.state = 'idle';
        if (ev.session_title) s.title = ev.session_title;
        this.broadcastState();
        return null;
      case 'UserPromptSubmit':
        s.state = 'running'; s.stopRequested = false;
        if (ev.session_title) s.title = ev.session_title;
        else if (!s.title && ev.prompt) s.title = String(ev.prompt).replace(/\s+/g, ' ').slice(0, 120);
        this.broadcastState();
        return null;
      case 'PreToolUse': {
        s.state = 'running';
        if (s.stopRequested) { s.stopRequested = false; this.broadcastState(); return { continue: false, stopReason: 'Stopped from phone (Tetherline)' }; }
        if (ev.tool_name === 'AskUserQuestion' && route) {
          return this.hookHold('question', id, this.permissionFields(ev), res, d => ({
            hookSpecificOutput: d.behavior === 'allow'
              ? { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: d.updatedInput }
              : { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: d.message },
          }));
        }
        if (s.queue.length) {
          const msgs = s.queue.splice(0);
          this.broadcastState();
          return { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: `The user sent ${msgs.length > 1 ? 'these messages' : 'this message'} from their phone while you were working. Take it into account now:\n\n${msgs.join('\n\n---\n\n')}` } };
        }
        this.broadcastState();
        return null;
      }
      case 'PermissionRequest':
        if (!route) { s.state = 'needs-you'; this.broadcastState(); return null; }
        return this.hookHold('permission', id, this.permissionFields(ev), res, d => ({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: d } }));
      case 'PostToolUse':
        s.state = 'running'; this.broadcastState(); return null;
      case 'Notification':
        this.toast(ev.message ? String(ev.message).slice(0, 300) : 'Claude needs your attention', 'attention');
        return null;
      case 'Stop': {
        s.state = 'idle';
        if (s.queue.length) {
          const msgs = s.queue.splice(0);
          s.state = 'running'; this.broadcastState();
          return { decision: 'block', reason: `New message from the user (sent from their phone):\n\n${msgs.join('\n\n---\n\n')}` };
        }
        this.broadcast('turn-end', { sessionId: id, title: s.title, ok: true });
        if (route) {
          return this.hookHold('waiting', id, { message: ev.last_assistant_message ? String(ev.last_assistant_message).slice(0, 2000) : null }, res,
            d => d.text ? { decision: 'block', reason: `New message from the user (sent from their phone):\n\n${d.text}` } : {});
        }
        this.broadcastState();
        return null;
      }
      case 'SessionEnd':
        s.state = 'ended'; s.live = false;
        for (const p of [...this.pending.values()]) if (p.sessionId === id) this.cancelPending(p, 'session ended');
        this.broadcastState();
        return null;
    }
    return null;
  }

  // ================================================================ http
  json(res, code, obj, extra = {}) {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...(res.cors ? CORS : {}), ...extra });
    res.end(obj == null ? '' : JSON.stringify(obj));
  }

  readBody(req, limit = 1024 * 1024) {
    if (req._body !== undefined) {
      if (JSON.stringify(req._body).length > limit) return Promise.reject(Object.assign(new Error('Request too large'), { status: 413 }));
      return Promise.resolve(req._body);
    }
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', c => { size += c.length; if (size > limit) { reject(Object.assign(new Error('Request too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (!raw) return resolve({});
        try { const v = JSON.parse(raw); resolve(v && typeof v === 'object' ? v : {}); } catch { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
      });
      req.on('error', reject);
    });
  }

  async route(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;

    if (p === '/hook' && req.method === 'POST') {
      if (!isLoopback(req.socket.remoteAddress) || !eq(req.headers['x-tetherline'] || '', this.auth.hookToken)) return this.json(res, 403, { error: 'forbidden' });
      const ev = await this.readBody(req, 32 * 1024 * 1024);
      const out = req.headers['x-tetherline-owned'] === '1' ? null : await this.onHook(ev, res);
      if (res.destroyed) return;
      if (out) this.json(res, 200, out); else { res.writeHead(200); res.end(); }
      return;
    }

    if (p.startsWith('/api/')) {
      res.cors = true;
      if (req.method === 'OPTIONS') { res.writeHead(204, { ...CORS, ...SECURITY_HEADERS }); res.end(); return; }
      // `id` tells a VS Code window whether this bridge is its own computer's (same ~/.tetherline) or one
      // reached through a forwarded port, like a dev container's. A one-way hash: it reveals nothing.
      if (p === '/api/ping') return this.json(res, 200, { ok: true, app: 'tetherline', version: 2, id: bridgeId(this.auth.localToken) });
      const ip = clean(req.socket.remoteAddress);
      if (p === '/api/pair' && req.method === 'POST') {
        const b = await this.readBody(req, 4096);
        try {
          const r = this.auth.pair(b.code, b.name, ip);
          this.log(`paired device "${r.device.name}" from ${ip}`);
          this.emit('devices'); this.emit('paired', r.device);
          return this.json(res, 200, r);
        } catch (e) { return this.json(res, e.status || 400, { error: e.message }); }
      }
      const h = req.headers.authorization || '';
      const tok = h.startsWith('Bearer ') ? h.slice(7) : url.searchParams.get('token');
      const who = this.auth.check(tok || '', ip, isLoopback(req.socket.remoteAddress));
      if (!who) {
        if (this.auth.isBlocked(ip)) return this.json(res, 429, { error: 'Too many failed attempts. Try again later.' });
        this.auth.failed(ip);
        return this.json(res, 401, { error: 'Not paired' });
      }
      req.who = who;
      try { return await this.api(req, res, url); }
      catch (e) { return this.json(res, e.status || 400, { error: e.message }); }
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return this.json(res, 405, { error: 'method not allowed' });
    const rel = p === '/' ? '/index.html' : p;
    let file;
    try { file = path.normalize(path.join(WEB_DIR, decodeURIComponent(rel))); } catch { return this.json(res, 400, { error: 'bad path' }); }
    if (!file.startsWith(WEB_DIR + path.sep)) return this.json(res, 404, { error: 'not found' });
    fs.readFile(file, (err, data) => {
      if (err) return this.json(res, 404, { error: 'not found' });
      const ext = path.extname(file);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...SECURITY_HEADERS, ...(ext === '.html' ? { 'Content-Security-Policy': PAGE_CSP } : {}) });
      res.end(req.method === 'HEAD' ? undefined : data);
    });
  }

  async api(req, res, url) {
    const p = url.pathname, m = req.method;
    let mm;
    if (p === '/api/stream' && m === 'GET') {
      if (!res.setHeader) return this.json(res, 400, { error: 'use /api/ws' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no', ...SECURITY_HEADERS, ...CORS });
      res.write('retry: 2000\n\n');
      const c = {
        transport: 'sse',
        push: (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
        ping: () => res.write(': ping\n\n'),
        end: () => res.end(),
      };
      res.on('close', () => this.removeClient(c));
      this.addClient(c, req.who, url.searchParams.get('watch'));
      return;
    }
    if ((mm = p.match(/^\/api\/media\/([a-f0-9]{32})$/)) && m === 'GET') {
      const item = this.media.get(mm[1]);
      if (!item) return this.json(res, 404, { error: 'Image expired. Reopen the session.' });
      if (!res.setHeader) return this.json(res, 400, { error: 'use http' });
      res.writeHead(200, { 'Content-Type': item.type, 'Content-Length': item.buf.length, 'Cache-Control': 'private, max-age=86400, immutable', ...SECURITY_HEADERS, ...CORS });
      res.end(item.buf);
      return;
    }
    if (p === '/api/state' && m === 'GET') return this.json(res, 200, this.snapshot());
    if (p === '/api/watch' && m === 'POST') {
      const b = await this.readBody(req, 4096);
      const c = [...this.clients].find(x => x.clientId === b.clientId);
      if (!c) return this.json(res, 404, { error: 'stream not found' });
      if (b.sessionId !== null && (typeof b.sessionId !== 'string' || !/^[\w*-]{1,80}$/.test(b.sessionId))) return this.json(res, 400, { error: 'bad session' });
      c.watch = b.sessionId;
      return this.json(res, 200, { ok: true });
    }
    if (p === '/api/me' && m === 'GET') return this.json(res, 200, { kind: req.who.kind, device: req.who.kind === 'device' || req.who.kind === 'relay' ? { id: req.who.device.id, name: req.who.device.name } : null });
    if (p === '/api/file' && m === 'POST') {
      const b = await this.readBody(req);
      const r = this.previewFile(b.sessionId, b.path);
      return this.json(res, r.error ? r.status : 200, r.error ? { error: r.error } : r);
    }
    if (p === '/api/recent' && m === 'GET') return this.json(res, 200, { sessions: T.listRecent(40) });
    if (p === '/api/folders' && m === 'GET') {
      const set = new Set();
      for (const w of this.windowAgents.values()) for (const f of w.folders || []) set.add(f);
      for (const f of (this.opts.workspaceFolders ? this.opts.workspaceFolders() : [])) set.add(f);
      for (const r of T.listRecent(60)) if (r.cwd) set.add(r.cwd);
      const out = [...set].filter(f => { try { return fs.statSync(f).isDirectory(); } catch { return false; } })
        .map(f => ({ path: f, vscode: !!(this.syncEnabled() && this.windowFor(f)) }))
        .sort((a, b) => (b.vscode ? 1 : 0) - (a.vscode ? 1 : 0));
      return this.json(res, 200, { folders: out });
    }
    if (p === '/api/away' && m === 'POST') { const b = await this.readBody(req); this.setAway(!!b.on); return this.json(res, 200, { away: this.away }); }
    if (p === '/api/pairing-code' && m === 'POST') {
      if (req.who.kind !== 'local') return this.json(res, 403, { error: 'Only this computer can create pairing codes' });
      return this.json(res, 200, this.auth.newPairingCode());
    }
    if (p === '/api/relay/decide' && m === 'POST') {
      // Any trusted client (a paired or approved phone, or this computer) can answer a new phone's request,
      // after comparing the safety code. A phone that is still waiting is not a client yet, so it can't approve itself.
      const b = await this.readBody(req);
      if (typeof b.phoneId !== 'string' || typeof b.requestId !== 'string') return this.json(res, 400, { error: 'bad request' });
      const by = req.who.kind === 'local' ? 'this computer' : req.who.device ? `"${req.who.device.name}"` : 'a device';
      const ok = b.allow === true ? this.relay.approve(b.phoneId, b.requestId) : this.relay.deny(b.phoneId, b.requestId);
      if (!ok) return this.json(res, 409, { error: 'That request is no longer waiting. Ask the phone to try again.' });
      this.log(`relay: ${b.allow === true ? 'approved' : 'denied'} by ${by}`);
      return this.json(res, 200, { ok: true });
    }
    if (p === '/api/devices' && m === 'GET') return this.json(res, 200, { devices: this.auth.devices(), me: req.who.kind === 'device' ? req.who.device.id : null });
    if ((mm = p.match(/^\/api\/devices\/(\w{1,40})$/)) && m === 'DELETE') {
      const ok = this.auth.revoke(mm[1]);
      if (ok) { this.dropDevice(mm[1]); this.emit('devices'); }
      return this.json(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'not found' });
    }

    if ((mm = p.match(/^\/api\/sessions\/([A-Za-z0-9][\w-]{0,79})\/transcript$/)) && m === 'GET') {
      const key = mm[1];
      const s = this.session(key);
      if (!s.transcriptPath && !key.startsWith('tap-') && !key.startsWith('new-')) s.transcriptPath = T.findTranscript(key);
      this.ensureTail(s);
      const limit = Math.min(parseInt(url.searchParams.get('limit') || '300', 10) || 300, 2000);
      let { entries } = s.transcriptPath ? T.readTranscript(s.transcriptPath, limit) : { entries: [] };
      entries = this.mergeBuffered(key, this.media.externalize(entries));
      return this.json(res, 200, { session: this.publicSession(s), entries, controls: this.controls(key), pending: [...this.pending.values()].filter(x => x.sessionId === key).map(x => this.publicPending(x)) });
    }
    if ((mm = p.match(/^\/api\/sessions\/([A-Za-z0-9][\w-]{0,79})\/agents$/)) && m === 'GET') {
      const s = this.session(mm[1]);
      const a = this.agentsOf(mm[1]);
      const l = a ? a.list(s.transcriptPath, { all: url.searchParams.get('all') === '1' }) : { agents: [], earlier: 0 };
      return this.json(res, 200, l);
    }
    if ((mm = p.match(/^\/api\/sessions\/([A-Za-z0-9][\w-]{0,79})\/agents\/([\w:.-]{1,120})\/transcript$/)) && m === 'GET') {
      const s = this.session(mm[1]);
      const a = this.agentsOf(mm[1]);
      return this.json(res, 200, { entries: a ? this.media.externalize(a.transcript(s.transcriptPath, mm[2])) : [] });
    }
    if ((mm = p.match(/^\/api\/sessions\/([A-Za-z0-9][\w-]{0,79})\/controls$/)) && m === 'GET') return this.json(res, 200, this.controls(mm[1]));
    if ((mm = p.match(/^\/api\/sessions\/([A-Za-z0-9][\w-]{0,79})\/message$/)) && m === 'POST') {
      const b = await this.readBody(req, 30 * 1024 * 1024);
      const text = typeof b.text === 'string' ? b.text.slice(0, 200000) : '';
      if (!text.trim() && !(Array.isArray(b.images) && b.images.length)) return this.json(res, 400, { error: 'Empty message' });
      return this.json(res, 200, { result: await this.sendMessage(mm[1], text, b.images) });
    }
    if ((mm = p.match(/^\/api\/sessions\/([A-Za-z0-9][\w-]{0,79})\/open$/)) && m === 'POST') {
      const d = await this.ensureLive(mm[1]);
      return this.json(res, 200, { where: d.kind === 'tap' ? 'vscode' : 'phone', controls: this.controls(mm[1]) });
    }
    if ((mm = p.match(/^\/api\/sessions\/([A-Za-z0-9][\w-]{0,79})\/control$/)) && m === 'POST') {
      const b = await this.readBody(req);
      const r = await this.control(mm[1], String(b.action || ''), b.value);
      return this.json(res, 200, r || { ok: true });
    }
    if ((mm = p.match(/^\/api\/sessions\/([A-Za-z0-9][\w-]{0,79})\/stop$/)) && m === 'POST') return this.json(res, 200, this.stopSession(mm[1]));
    if (p === '/api/sessions' && m === 'POST') {
      const b = await this.readBody(req);
      if (!b.cwd || typeof b.cwd !== 'string') return this.json(res, 400, { error: 'Pick a folder' });
      return this.json(res, 200, await this.startNew({ cwd: b.cwd, text: typeof b.text === 'string' ? b.text.slice(0, 200000) : '', model: typeof b.model === 'string' ? b.model.slice(0, 100) : undefined, effort: b.effort || undefined, permissionMode: b.permissionMode || undefined }));
    }
    if ((mm = p.match(/^\/api\/pending\/(\w{1,40})$/)) && m === 'POST') {
      const ok = this.resolvePending(mm[1], await this.readBody(req, 4 * 1024 * 1024));
      return this.json(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'Already answered' });
    }
    return this.json(res, 404, { error: 'not found' });
  }

  dropDevice(id) {
    for (const c of [...this.clients]) if (c.deviceId === id) { try { c.end(); } catch { /* ignore */ } this.clients.delete(c); }
  }
  revokeAllDevices() {
    this.auth.revokeAll();
    // LAN-paired devices only: relay phones are approved and revoked through this.relay.
    for (const c of [...this.clients]) if (c.kind === 'device') { try { c.end(); } catch { /* ignore */ } this.clients.delete(c); }
    this.emit('devices');
  }
}

function sanitizeAnswers(a) {
  const out = {};
  if (!a || typeof a !== 'object') return out;
  for (const [k, v] of Object.entries(a).slice(0, 20)) out[String(k).slice(0, 2000)] = String(v).slice(0, 4000);
  return out;
}

function buildContent(text, images) {
  const content = [];
  for (const img of (Array.isArray(images) ? images : []).slice(0, 6)) {
    if (!img || !IMAGE_TYPES.has(img.media_type) || typeof img.data !== 'string') throw Object.assign(new Error('Unsupported image'), { status: 400 });
    if (img.data.length > 7 * 1024 * 1024) throw Object.assign(new Error('Image too large (max 5 MB)'), { status: 413 });
    if (!/^[A-Za-z0-9+/]+=*$/.test(img.data)) throw Object.assign(new Error('Bad image data'), { status: 400 });
    content.push({ type: 'image', source: { type: 'base64', media_type: img.media_type, data: img.data } });
  }
  if (text) content.push({ type: 'text', text });
  return content.length === 1 && content[0].type === 'text' ? text : content;
}

module.exports = { bridgeId, Bridge };

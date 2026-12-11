'use strict';
// Claude Remote bridge. One small HTTP server that
//   * runs "owned" Claude Code sessions with full control (model, effort, mode,
//     slash commands, interrupt, approvals) over the CLI's stream-json channel
//   * mirrors every other Claude Code session (VS Code extension, terminal) through
//     hooks on /hook: live transcript, approvals, questions, plan review, replies
//   * serves the phone app on / and its API on /api, pushing updates over SSE
// Node built-ins only, no npm dependencies.

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const T = require('./transcript');
const { OwnedSession } = require('./owned');

const WEB_DIR = path.join(__dirname, '..', 'web');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
};
const MODES = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'];

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a), bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}
function isLoopback(addr) { return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1'; }
function rid() { return crypto.randomBytes(8).toString('hex'); }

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
  /** opts: { port, host, token, hookToken, claudePath, holdSeconds, ownedIdleMinutes, allowBypass, away, workspaceFolders(), log } */
  constructor(opts) {
    super();
    this.opts = opts;
    this.away = !!opts.away;
    this.sessions = new Map();   // id -> session record
    this.owned = new Map();      // id or startKey -> OwnedSession
    this.pending = new Map();    // id -> pending item
    this.clients = new Set();    // SSE responses
    this.tailers = new Map();    // sessionId -> { tailer, touched }
    this.log = opts.log || (() => {});
    this.claudePath = findClaude(opts.claudePath);
    this.holdMs = Math.max(60, Math.min(opts.holdSeconds || 3300, 3500)) * 1000;
    this.ownedIdleMs = (opts.ownedIdleMinutes || 30) * 60 * 1000;
  }

  // ================================================================ lifecycle
  start() {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => this.route(req, res).catch(err => {
        this.log(`error ${req.method} ${req.url}: ${err.stack || err}`);
        if (!res.headersSent) this.json(res, 500, { error: String(err.message || err) });
        else try { res.end(); } catch { /* ignore */ }
      }));
      this.server.requestTimeout = 0;   // hook calls are long polls
      this.server.headersTimeout = 30000;
      this.server.keepAliveTimeout = 5000;
      this.server.on('error', reject);
      this.server.listen(this.opts.port, this.opts.host || '0.0.0.0', () => {
        this.server.removeListener('error', reject);
        this.heartbeat = setInterval(() => this.ping(), 20000);
        this.gc = setInterval(() => this.collect(), 60000);
        resolve();
      });
    });
  }

  stop() {
    clearInterval(this.heartbeat); clearInterval(this.gc);
    for (const p of [...this.pending.values()]) this.cancelPending(p, 'bridge stopped');
    for (const t of this.tailers.values()) t.tailer.close();
    for (const c of this.clients) try { c.end(); } catch { /* ignore */ }
    for (const o of new Set(this.owned.values())) o.close();
    return new Promise(r => this.server ? this.server.close(() => r()) : r());
  }

  // ================================================================ sessions
  session(id, patch = {}) {
    let s = this.sessions.get(id);
    if (!s) {
      s = { id, cwd: null, transcriptPath: null, title: null, state: 'idle', live: false, lastEvent: Date.now(), permissionMode: null, queue: [], stopRequested: false };
      this.sessions.set(id, s);
    }
    for (const [k, v] of Object.entries(patch)) if (v !== undefined && v !== null) s[k] = v;
    if (!s.transcriptPath) s.transcriptPath = T.findTranscript(id);
    if (!s.title && s.transcriptPath) {
      const m = T.peekMeta(s.transcriptPath);
      s.title = m.customTitle || m.title;
      if (!s.cwd) s.cwd = m.cwd;
    }
    return s;
  }

  ownedFor(id) { const o = this.owned.get(id); return o && o.state !== 'exited' ? o : null; }

  publicSession(s) {
    const o = this.ownedFor(s.id);
    const hasPending = [...this.pending.values()].some(p => p.sessionId === s.id && p.kind !== 'waiting');
    let state = s.state;
    if (o) state = hasPending ? 'needs-you' : (o.state === 'running' ? 'running' : 'idle');
    return {
      id: s.id, cwd: s.cwd, title: s.title, state, live: s.live || !!o, lastEvent: s.lastEvent,
      owned: !!o, model: o ? o.model : null, effort: o ? o.effort : null,
      permissionMode: o ? o.permissionMode : s.permissionMode, cost: o ? o.cost : null, queued: s.queue.length,
    };
  }

  publicPending(p) {
    return { id: p.id, sessionId: p.sessionId, kind: p.kind, tool: p.tool, input: p.input, suggestions: p.suggestions, reason: p.reason, createdAt: p.createdAt, message: p.message };
  }

  snapshot() {
    return {
      away: this.away,
      host: os.hostname(),
      hooks: this.hookStatus ? this.hookStatus() : 'unknown',
      allowBypass: !!this.opts.allowBypass,
      sessions: [...this.sessions.values()].sort((a, b) => b.lastEvent - a.lastEvent).slice(0, 40).map(s => this.publicSession(s)),
      pending: [...this.pending.values()].map(p => this.publicPending(p)),
      phones: this.clients.size,
    };
  }

  setAway(on) {
    this.away = !!on;
    if (!this.away) for (const p of [...this.pending.values()]) if (p.kind === 'waiting') this.deliver(p, { release: true });
    this.toast(this.away ? 'Away mode on: desktop sessions send approvals and replies to your phone' : 'Away mode off: the desktop is in control of its sessions');
    this.broadcastState();
    this.emit('away', this.away);
  }

  // ================================================================ broadcast
  send(res, event, data) { try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* gone */ } }
  broadcast(event, data) { for (const c of this.clients) this.send(c, event, data); }
  broadcastState() {
    clearTimeout(this._stateTimer);
    this._stateTimer = setTimeout(() => { const s = this.snapshot(); this.broadcast('state', s); this.emit('state', s); }, 40);
  }
  toast(text, level = 'info') { this.broadcast('toast', { text, level }); }
  ping() { for (const c of this.clients) try { c.write(': ping\n\n'); } catch { /* ignore */ } }

  ensureTail(s) {
    if (!s.transcriptPath || this.ownedFor(s.id)) return;
    const t = this.tailers.get(s.id);
    if (t) { t.touched = Date.now(); return; }
    const tailer = new T.Tailer(s.transcriptPath, entries => {
      if (this.ownedFor(s.id)) return;   // owned sessions stream directly
      const cur = this.tailers.get(s.id); if (cur) cur.touched = Date.now();
      this.broadcast('entries', { sessionId: s.id, entries });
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
      const hasPending = [...this.pending.values()].some(p => p.sessionId === id);
      if (o.state === 'idle' && !hasPending && now - o.lastActive > this.ownedIdleMs) {
        this.log(`closing idle owned session ${id}`);
        o.close();
      }
    }
    for (const [id, s] of this.sessions) if (s.state === 'ended' && now - s.lastEvent > 6 * 3600 * 1000) this.sessions.delete(id);
  }

  echoUser(sessionId, text, remote = true) {
    const e = { uuid: 'local-' + rid(), ts: new Date().toISOString(), role: 'user', remote, blocks: [{ t: 'text', text }] };
    this.bufferEntry(sessionId, e);
    this.broadcast('entries', { sessionId, entries: [e] });
  }

  /** Owned sessions keep recent entries in memory: the transcript file can lag behind the stream. */
  bufferEntry(sessionId, e) {
    const o = this.ownedFor(sessionId);
    if (!o) return;
    o.buffer = o.buffer || [];
    o.buffer.push(e);
    if (o.buffer.length > 600) o.buffer.splice(0, o.buffer.length - 600);
  }

  mergeBuffered(sessionId, entries) {
    const o = this.ownedFor(sessionId);
    if (!o || !o.buffer || !o.buffer.length) return entries;
    const uuids = new Set(entries.map(e => e.uuid));
    const userTexts = new Set(entries.filter(e => e.role === 'user').map(e => e.blocks.filter(b => b.t === 'text').map(b => b.text).join('\n').trim()));
    const extra = o.buffer.filter(e => {
      if (uuids.has(e.uuid)) return false;
      if (String(e.uuid).startsWith('local-')) return !userTexts.has(e.blocks.map(b => b.text).join('\n').trim());
      return true;
    });
    return entries.concat(extra);
  }

  // ================================================================ pending items
  /** deliver(decision|null) is called exactly once. */
  addPending(kind, sessionId, fields, deliver) {
    const p = { id: rid(), kind, sessionId, createdAt: Date.now(), ...fields, _deliver: deliver };
    p._timer = setTimeout(() => {
      if (kind === 'waiting') this.deliver(p, { release: true }, 'timed out');
      else this.cancelPending(p, 'timed out');
    }, this.holdMs);
    this.pending.set(p.id, p);
    const s = this.sessions.get(sessionId);
    if (s && !this.ownedFor(sessionId)) { s.state = kind === 'waiting' ? 'waiting' : 'needs-you'; s.lastEvent = Date.now(); }
    this.broadcast('pending', this.publicPending(p));
    this.broadcastState();
    this.emit('pending', this.publicPending(p));
    return p;
  }

  deliver(p, decision, why) {
    if (!this.pending.has(p.id)) return;
    this.pending.delete(p.id);
    clearTimeout(p._timer);
    const s = this.sessions.get(p.sessionId);
    if (s && s.state !== 'ended' && !this.ownedFor(p.sessionId)) {
      s.state = p.kind === 'waiting' ? (decision && decision.text ? 'running' : 'idle') : 'running';
    }
    if (why) this.log(`pending ${p.kind} ${p.id}: ${why}`);
    this.broadcast('resolved', { id: p.id, why: why || 'answered' });
    this.broadcastState();
    this.emit('resolved', p.id);
    try { p._deliver(decision); } catch (e) { this.log(`deliver failed: ${e.message}`); }
  }
  cancelPending(p, why) { this.deliver(p, null, why); }

  /** Answer a pending item. body.action: allow | always | deny | answer | message | release */
  resolvePending(id, body = {}) {
    const p = this.pending.get(id);
    if (!p) return false;
    const a = body.action;
    if (p.kind === 'waiting') {
      if (a === 'message' && body.text) { this.echoUser(p.sessionId, body.text); this.deliver(p, { text: body.text }); }
      else this.deliver(p, { release: true });
      return true;
    }
    let decision;
    if (a === 'allow' || a === 'always' || a === 'answer') {
      const input = a === 'answer' ? { ...p.rawInput, answers: body.answers || {} } : p.rawInput;
      decision = { behavior: 'allow', updatedInput: input };
      if (a === 'always' && Array.isArray(p.rawSuggestions) && p.rawSuggestions.length) decision.updatedPermissions = p.rawSuggestions;
    } else {
      const who = body.from === 'desktop' ? 'in VS Code' : 'from their phone';
      decision = { behavior: 'deny', message: body.message ? `The user denied this ${who}: ${body.message}` : `The user denied this ${who}.` };
      if (body.interrupt) decision.interrupt = true;
    }
    this.deliver(p, decision);
    return true;
  }

  // ================================================================ owned sessions (full control)
  attachOwned(o, startKey) {
    const ready = (id, prev) => {
      if (startKey) { this.owned.delete(startKey); }
      if (prev) this.owned.delete(prev);
      this.owned.set(id, o);
      this.dropTail(id);
      const s = this.session(id, { cwd: o.cwd, live: true, lastEvent: Date.now() });
      if (!s.title && o.firstText) s.title = o.firstText.replace(/\s+/g, ' ').slice(0, 120);
      if (startKey && o.firstText) this.echoUser(id, o.firstText, false);
      if (prev) this.broadcast('redirect', { from: prev, to: id });
      if (startKey) this.broadcast('started', { key: startKey, sessionId: id });
      this.broadcastState();
    };
    o.on('session', (id, prev) => ready(id, prev || null));
    o.on('change', () => this.broadcastState());
    o.on('notice', t => this.toast(t));
    o.on('entry', m => {
      if (m.parent_tool_use_id || !o.sessionId) return;
      const e = T.normalize({ ...m, uuid: m.uuid || 'o-' + rid(), timestamp: m.timestamp || new Date().toISOString() });
      if (e) { this.bufferEntry(o.sessionId, e); this.broadcast('entries', { sessionId: o.sessionId, entries: [e] }); }
      const s = this.sessions.get(o.sessionId); if (s) s.lastEvent = Date.now();
    });
    o.on('delta', ev => {
      if (!o.sessionId || !ev) return;
      if (ev.type === 'message_start') this.broadcast('delta', { sessionId: o.sessionId, k: 'reset' });
      else if (ev.type === 'content_block_delta' && ev.delta) {
        if (ev.delta.type === 'text_delta') this.broadcast('delta', { sessionId: o.sessionId, k: 'text', text: ev.delta.text });
        else if (ev.delta.type === 'thinking_delta') this.broadcast('delta', { sessionId: o.sessionId, k: 'thinking', text: ev.delta.thinking });
      }
    });
    o.on('permission', (requestId, req) => {
      const sid = o.sessionId;
      if (!sid) { o.respond(requestId, { behavior: 'deny', message: 'Session not ready' }); return; }
      const kind = req.tool_name === 'AskUserQuestion' ? 'question' : 'permission';
      this.addPending(kind, sid, {
        tool: req.tool_name, rawInput: req.input || {}, input: T.clipInput(req.input || {}),
        rawSuggestions: req.permission_suggestions || null,
        suggestions: (req.permission_suggestions || []).map(describeSuggestion),
        reason: req.decision_reason || null, ownedReq: requestId,
      }, decision => {
        if (o.state === 'exited') return;
        try { o.respond(requestId, decision || { behavior: 'deny', message: 'The request was cancelled.' }); } catch { /* exited */ }
      });
    });
    o.on('cancel', requestId => {
      for (const p of [...this.pending.values()]) if (p.ownedReq === requestId) { this.pending.delete(p.id); clearTimeout(p._timer); this.broadcast('resolved', { id: p.id, why: 'withdrawn' }); }
      this.broadcastState();
    });
    o.on('result', m => {
      if (m.is_error && m.subtype !== 'error_during_execution') this.toast(`Claude: ${m.result || m.subtype}`, 'error');
      if (o.sessionId) this.broadcast('turn-end', { sessionId: o.sessionId, cost: o.cost, usage: m.usage || null, duration: m.duration_ms });
      this.broadcastState();
    });
    o.on('error', err => this.toast(`Could not start claude (${this.claudePath}): ${err.message}`, 'error'));
    o.on('exit', (code, stderr) => {
      for (const [k, v] of this.owned) if (v === o) this.owned.delete(k);
      for (const p of [...this.pending.values()]) if (p.ownedReq && p.sessionId === o.sessionId) this.cancelPending(p, 'session exited');
      if (o.sessionId) {
        const s = this.sessions.get(o.sessionId);
        if (s) { s.state = 'idle'; s.live = false; }
        this.broadcast('turn-end', { sessionId: o.sessionId });
      }
      if (code && code !== 143 && code !== 130) this.toast(`claude exited (${code})${stderr ? ': ' + stderr.trim().split('\n').slice(-2).join(' ').slice(0, 300) : ''}`, 'error');
      this.broadcastState();
    });
  }

  async ensureOwned(sessionId, opts = {}) {
    const existing = this.ownedFor(sessionId);
    if (existing) return existing;
    const s = this.session(sessionId);
    if (!s.cwd || !fs.existsSync(s.cwd)) throw new Error(`Can't find the folder for this session (${s.cwd || 'unknown'})`);
    // If the desktop session is parked waiting for a reply, let it finish first.
    for (const p of [...this.pending.values()]) if (p.sessionId === sessionId && p.kind === 'waiting') this.deliver(p, { release: true }, 'taken over');
    const o = new OwnedSession({ claudePath: this.claudePath, cwd: s.cwd, resume: sessionId, model: opts.model, effort: opts.effort, permissionMode: opts.permissionMode, allowBypass: this.opts.allowBypass, log: this.log });
    this.owned.set(sessionId, o);
    this.attachOwned(o, null);
    this.dropTail(sessionId);
    this.broadcastState();
    try { await o.start(); }
    catch (e) { this.owned.delete(sessionId); o.close(); throw new Error(`Could not start Claude: ${e.message}${o.stderr ? ' — ' + o.stderr.trim().split('\n').pop() : ''}`); }
    s.live = true;
    this.broadcastState();
    return o;
  }

  async startNew({ cwd, text, model, effort, permissionMode }) {
    if (!cwd || !fs.existsSync(cwd)) throw new Error(`Folder not found: ${cwd}`);
    const key = 'new-' + rid();
    const o = new OwnedSession({ claudePath: this.claudePath, cwd, model, effort, permissionMode, allowBypass: this.opts.allowBypass, log: this.log });
    o.firstText = text;
    this.owned.set(key, o);
    this.attachOwned(o, key);
    try { await o.start(); }
    catch (e) { this.owned.delete(key); o.close(); throw new Error(`Could not start Claude: ${e.message}${o.stderr ? ' — ' + o.stderr.trim().split('\n').pop() : ''}`); }
    if (text) o.send(text);
    return key;
  }

  async sendMessage(sessionId, text, opts = {}) {
    const o = this.ownedFor(sessionId);
    if (o) { o.send(text); this.echoUser(sessionId, text, false); this.broadcastState(); return 'sent'; }
    const s = this.session(sessionId);
    const waiting = [...this.pending.values()].find(p => p.sessionId === sessionId && p.kind === 'waiting');
    if (waiting) { this.resolvePending(waiting.id, { action: 'message', text }); return 'delivered'; }
    if (s.live && (s.state === 'running' || s.state === 'needs-you')) {
      s.queue.push(text);
      this.echoUser(sessionId, text);
      this.broadcastState();
      return 'queued';
    }
    const owned = await this.ensureOwned(sessionId, opts);
    owned.send(text);
    this.echoUser(sessionId, text, false);
    return 'resumed';
  }

  async control(sessionId, action, value) {
    if (action === 'interrupt') return this.stopSession(sessionId);
    const o = this.ownedFor(sessionId) || await this.ensureOwned(sessionId);
    switch (action) {
      case 'model': await o.setModel(value); return { model: o.model };
      case 'effort': await o.setEffort(value); return { effort: o.effort };
      case 'mode':
        if (!MODES.includes(value)) throw new Error('unknown mode');
        await o.setPermissionMode(value); return { permissionMode: o.permissionMode };
      case 'context': return o.contextUsage();
      case 'release': o.close(); return { ok: true };
      default: throw new Error('unknown action');
    }
  }

  controls(sessionId) {
    const o = this.ownedFor(sessionId);
    if (!o || !o.info) return { owned: false };
    return {
      owned: true,
      model: o.model, effort: o.effort, permissionMode: o.permissionMode, cost: o.cost,
      models: (o.info.models || []).map(m => ({ value: m.value, resolved: m.resolvedModel || null, name: m.displayName, description: m.description, efforts: m.supportedEffortLevels || [], auto: !!m.supportsAutoMode })),
      commands: (o.commands || []).map(c => ({ name: c.name, description: c.description, hint: c.argumentHint || '' })),
      agents: (o.info.agents || []).map(a => a.name || a),
      modes: MODES.filter(m => m !== 'bypassPermissions' || this.opts.allowBypass),
      account: o.info.account || null,
      version: o.info.claude_code_version || null,
    };
  }

  stopSession(sessionId) {
    const o = this.ownedFor(sessionId);
    if (o) o.interrupt().catch(e => this.toast('Interrupt failed: ' + e.message, 'error'));
    const s = this.sessions.get(sessionId);
    if (s && !o && (s.state === 'running' || s.state === 'needs-you')) s.stopRequested = true;
    for (const p of [...this.pending.values()]) {
      if (p.sessionId !== sessionId) continue;
      if (p.kind === 'waiting') this.deliver(p, { release: true });
      else this.resolvePending(p.id, { action: 'deny', interrupt: true, message: 'Stop' });
    }
    this.broadcastState();
    return { ok: true };
  }

  // ================================================================ hooks (mirrored sessions)
  hookHold(kind, id, fields, res, convert) {
    return new Promise(resolve => {
      const p = this.addPending(kind, id, fields, decision => resolve(decision ? convert(decision) : null));
      res.on('close', () => { if (this.pending.has(p.id)) this.cancelPending(p, 'hook ended'); });
    });
  }

  async onHook(ev, res) {
    const id = ev.session_id;
    if (!id || this.ownedFor(id)) return null;
    const route = this.away;
    const s = this.session(id, {
      cwd: ev.cwd, transcriptPath: ev.transcript_path, permissionMode: ev.permission_mode,
      lastEvent: Date.now(), live: true,
    });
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
        if (s.stopRequested) { s.stopRequested = false; this.broadcastState(); return { continue: false, stopReason: 'Stopped from phone (Claude Remote)' }; }
        if (ev.tool_name === 'AskUserQuestion' && route) {
          return this.hookHold('question', id, { tool: ev.tool_name, rawInput: ev.tool_input || {}, input: ev.tool_input }, res, d => ({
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

      case 'PermissionRequest': {
        if (!route) { s.state = 'needs-you'; this.broadcastState(); return null; }   // normal dialog at the desk
        const input = ev.tool_input || {};
        return this.hookHold('permission', id, {
          tool: ev.tool_name, rawInput: input, input: T.clipInput(input),
          rawSuggestions: ev.permission_suggestions || null,
          suggestions: (ev.permission_suggestions || []).map(describeSuggestion),
        }, res, d => ({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: d } }));
      }

      case 'PostToolUse':
        s.state = 'running';
        this.broadcastState();
        return null;

      case 'Notification':
        this.toast(ev.message || 'Claude needs your attention', 'attention');
        this.emit('notification', { sessionId: id, message: ev.message });
        return null;

      case 'Stop': {
        s.state = 'idle';
        if (s.queue.length) {
          const msgs = s.queue.splice(0);
          s.state = 'running';
          this.broadcastState();
          return { decision: 'block', reason: `New message from the user (sent from their phone):\n\n${msgs.join('\n\n---\n\n')}` };
        }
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
  json(res, code, obj) {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(obj == null ? '' : JSON.stringify(obj));
  }

  readBody(req, limit = 2 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (!raw) return resolve({});
        try { resolve(JSON.parse(raw)); } catch { reject(new Error('invalid JSON')); }
      });
      req.on('error', reject);
    });
  }

  authed(req, url) {
    const h = req.headers.authorization || '';
    const tok = h.startsWith('Bearer ') ? h.slice(7) : url.searchParams.get('token');
    return safeEqual(tok || '', this.opts.token);
  }

  async route(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;

    if (p === '/hook' && req.method === 'POST') {
      if (!isLoopback(req.socket.remoteAddress) || !safeEqual(req.headers['x-claude-remote'] || '', this.opts.hookToken)) return this.json(res, 403, { error: 'forbidden' });
      const ev = await this.readBody(req, 32 * 1024 * 1024);
      const out = req.headers['x-claude-remote-owned'] === '1' ? null : await this.onHook(ev, res);
      if (res.destroyed) return;
      if (out) this.json(res, 200, out); else { res.writeHead(200); res.end(); }
      return;
    }

    if (p.startsWith('/api/')) {
      if (p === '/api/ping') return this.json(res, 200, { ok: true, app: 'claude-remote' });
      if (!this.authed(req, url)) return this.json(res, 401, { error: 'bad token' });
      try { return await this.api(req, res, url); }
      catch (e) { return this.json(res, 400, { error: e.message }); }
    }

    const rel = p === '/' ? '/index.html' : p;
    const file = path.normalize(path.join(WEB_DIR, rel));
    if (!file.startsWith(WEB_DIR + path.sep)) return this.json(res, 404, { error: 'not found' });
    fs.readFile(file, (err, data) => {
      if (err) return this.json(res, 404, { error: 'not found' });
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  }

  async api(req, res, url) {
    const p = url.pathname, m = req.method;
    let mm;
    if (p === '/api/stream' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write('retry: 2000\n\n');
      this.clients.add(res);
      this.send(res, 'state', this.snapshot());
      res.on('close', () => { this.clients.delete(res); this.broadcastState(); });
      this.broadcastState();
      return;
    }
    if (p === '/api/state' && m === 'GET') return this.json(res, 200, this.snapshot());
    if (p === '/api/recent' && m === 'GET') return this.json(res, 200, { sessions: T.listRecent(40) });
    if (p === '/api/folders' && m === 'GET') {
      const set = new Set(this.opts.workspaceFolders ? this.opts.workspaceFolders() : []);
      for (const r of T.listRecent(60)) if (r.cwd) set.add(r.cwd);
      return this.json(res, 200, { folders: [...set].filter(f => { try { return fs.statSync(f).isDirectory(); } catch { return false; } }) });
    }
    if (p === '/api/away' && m === 'POST') { const b = await this.readBody(req); this.setAway(!!b.on); return this.json(res, 200, { away: this.away }); }

    if ((mm = p.match(/^\/api\/sessions\/([\w-]+)\/transcript$/)) && m === 'GET') {
      const s = this.session(mm[1]);
      if (!s.transcriptPath) s.transcriptPath = T.findTranscript(s.id);
      this.ensureTail(s);
      const limit = Math.min(parseInt(url.searchParams.get('limit') || '300', 10) || 300, 2000);
      let { entries } = s.transcriptPath ? T.readTranscript(s.transcriptPath, limit) : { entries: [] };
      entries = this.mergeBuffered(s.id, entries);
      return this.json(res, 200, { session: this.publicSession(s), entries, controls: this.controls(s.id), pending: [...this.pending.values()].filter(x => x.sessionId === s.id).map(x => this.publicPending(x)) });
    }
    if ((mm = p.match(/^\/api\/sessions\/([\w-]+)\/controls$/)) && m === 'GET') return this.json(res, 200, this.controls(mm[1]));
    if ((mm = p.match(/^\/api\/sessions\/([\w-]+)\/message$/)) && m === 'POST') {
      const b = await this.readBody(req);
      if (!b.text || !String(b.text).trim()) return this.json(res, 400, { error: 'empty message' });
      return this.json(res, 200, { result: await this.sendMessage(mm[1], String(b.text), b) });
    }
    if ((mm = p.match(/^\/api\/sessions\/([\w-]+)\/takeover$/)) && m === 'POST') {
      const b = await this.readBody(req);
      await this.ensureOwned(mm[1], b);
      return this.json(res, 200, this.controls(mm[1]));
    }
    if ((mm = p.match(/^\/api\/sessions\/([\w-]+)\/control$/)) && m === 'POST') {
      const b = await this.readBody(req);
      const r = await this.control(mm[1], b.action, b.value);
      this.broadcastState();
      return this.json(res, 200, r || { ok: true });
    }
    if ((mm = p.match(/^\/api\/sessions\/([\w-]+)\/stop$/)) && m === 'POST') return this.json(res, 200, this.stopSession(mm[1]));
    if (p === '/api/sessions' && m === 'POST') {
      const b = await this.readBody(req);
      if (!b.cwd) return this.json(res, 400, { error: 'Pick a folder' });
      return this.json(res, 200, { key: await this.startNew({ cwd: b.cwd, text: b.text ? String(b.text) : '', model: b.model, effort: b.effort, permissionMode: b.permissionMode }) });
    }
    if ((mm = p.match(/^\/api\/pending\/(\w+)$/)) && m === 'POST') {
      const ok = this.resolvePending(mm[1], await this.readBody(req));
      return this.json(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'Already answered' });
    }
    return this.json(res, 404, { error: 'not found' });
  }
}

module.exports = { Bridge };

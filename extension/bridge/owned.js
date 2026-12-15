'use strict';
// A Claude Code session run by the bridge itself, giving the phone full control.
// It is the same `claude` binary, settings, CLAUDE.md, MCP servers, skills and
// provider (Bedrock / Vertex / API) you use everywhere, driven over the CLI's
// stream-json control channel (the protocol the official Agent SDK uses):
//   user messages and slash commands, interrupt, set_model, set_permission_mode,
//   effort (apply_flag_settings), context usage, and can_use_tool approvals.

const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const crypto = require('crypto');

const SESSION_ENV = /^(CLAUDECODE$|CLAUDE_CODE_(SESSION|HOST|CHILD|MESSAGING|ENTRYPOINT|SDK|EXECPATH|DESKTOP|ACCOUNT|ORGANIZATION|USER_EMAIL|EMIT|EAGER|DISABLE_CRON|SIMPLE|STARTUP|TERMINAL|SESSION_ATTENDED))/;

class OwnedSession extends EventEmitter {
  /**
   * opts: { claudePath, cwd, resume?, model?, effort?, permissionMode?, allowBypass?, log }
   */
  constructor(opts) {
    super();
    this.opts = opts;
    this.kind = 'owned';
    this.sessionId = opts.resume || null;
    this.cwd = opts.cwd;
    this.state = 'starting';       // starting | idle | running | exited
    this.model = opts.model || null;
    this.effort = opts.effort || null;
    this.permissionMode = opts.permissionMode || 'default';
    this.info = null;              // initialize response: models, commands, agents, account...
    this.commands = [];
    this.cost = 0;
    this.lastUsage = null;
    this.pendingCtl = new Map();   // request_id -> {resolve, reject}
    this.stderr = '';
    this.lastActive = Date.now();
  }

  start() {
    const o = this.opts;
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json',
      '--permission-prompt-tool=stdio', '--include-partial-messages', '--thinking-display', 'summarized', '--replay-user-messages'];
    if (o.resume) args.push(`--resume=${o.resume}`);
    if (o.model) args.push(`--model=${o.model}`);
    if (o.effort) args.push(`--effort=${o.effort}`);
    if (o.permissionMode && o.permissionMode !== 'default') args.push(`--permission-mode=${o.permissionMode}`);
    if (o.allowBypass) args.push('--allow-dangerously-skip-permissions');
    const env = {};
    for (const [k, v] of Object.entries(process.env)) if (!SESSION_ENV.test(k)) env[k] = v;
    env.TETHERLINE_OWNED = '1';   // our hooks ignore this process (it is driven directly)
    env.CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING = env.CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING || '1';   // rewind from the phone
    (o.log || (() => {}))(`owned: ${o.claudePath} ${args.join(' ')} (cwd ${this.cwd})`);
    this.proc = spawn(o.claudePath, args, { cwd: this.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });

    let buf = '';
    this.proc.stdout.on('data', d => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        let msg; try { msg = JSON.parse(line); } catch { continue; }
        try { this.onMessage(msg); } catch (e) { (o.log || (() => {}))(`owned: handler error ${e.stack}`); }
      }
    });
    this.proc.stderr.on('data', d => { this.stderr = (this.stderr + d.toString()).slice(-6000); });
    this.proc.on('error', err => this.emit('error', err));
    this.proc.on('close', code => {
      this.state = 'exited';
      for (const p of this.pendingCtl.values()) p.reject(new Error('session exited'));
      this.pendingCtl.clear();
      this.emit('exit', code, this.stderr);
    });
    this.proc.stdin.on('error', () => { /* process gone */ });

    return this.control('initialize', {}, 60000).then(info => {
      this.info = info || {};
      this.commands = this.info.commands || [];
      if (this.info.current_permission_mode) this.permissionMode = this.info.current_permission_mode;
      if (this.state === 'starting') this.state = 'idle';
      this.emit('ready', this.info);
      return this.info;
    });
  }

  write(obj) {
    if (!this.proc || this.state === 'exited') throw new Error('Session is not running');
    this.proc.stdin.write(JSON.stringify(obj) + '\n');
  }

  control(subtype, extra = {}, timeout = 20000) {
    const request_id = crypto.randomBytes(8).toString('hex');
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pendingCtl.delete(request_id); reject(new Error(`${subtype} timed out`)); }, timeout);
      this.pendingCtl.set(request_id, {
        resolve: v => { clearTimeout(t); resolve(v); },
        reject: e => { clearTimeout(t); reject(e); },
      });
      try { this.write({ type: 'control_request', request_id, request: { subtype, ...extra } }); }
      catch (e) { clearTimeout(t); this.pendingCtl.delete(request_id); reject(e); }
    });
  }

  respond(request_id, response) {
    this.write({ type: 'control_response', response: { subtype: 'success', request_id, response } });
  }
  respondError(request_id, error) {
    this.write({ type: 'control_response', response: { subtype: 'error', request_id, error } });
  }

  onMessage(m) {
    this.lastActive = Date.now();
    switch (m.type) {
      case 'control_response': {
        const r = m.response || {};
        const p = this.pendingCtl.get(r.request_id);
        if (!p) return;
        this.pendingCtl.delete(r.request_id);
        if (r.subtype === 'error') p.reject(new Error(r.error || 'control request failed'));
        else p.resolve(r.response || {});
        return;
      }
      case 'control_request': {
        const req = m.request || {};
        if (req.subtype === 'can_use_tool') { this.emit('permission', m.request_id, req); return; }
        // Anything else (hook callbacks, SDK MCP servers) we don't host.
        this.respondError(m.request_id, `unsupported by Tetherline: ${req.subtype}`);
        return;
      }
      case 'control_cancel_request':
        this.emit('cancel', m.request_id);
        return;
      case 'system':
        if (m.subtype === 'init') {
          if (m.session_id && m.session_id !== this.sessionId) { const prev = this.sessionId; this.sessionId = m.session_id; this.emit('session', m.session_id, prev); }
          if (m.model) this.model = m.model;
          if (m.permissionMode) this.permissionMode = m.permissionMode;
          if (m.cwd) this.cwd = m.cwd;
          this.tools = m.tools;
          this.emit('change');
        } else if (m.subtype === 'commands_changed' && Array.isArray(m.commands)) {
          this.commands = m.commands; this.emit('change');
        } else if (m.subtype === 'status') {
          if (m.permissionMode) { this.permissionMode = m.permissionMode; this.emit('change'); }
        } else if (m.subtype === 'compact_boundary') {
          this.emit('notice', 'Conversation compacted');
        }
        this.emit('system', m);
        return;
      case 'stream_event':
        if (!m.parent_tool_use_id) this.emit('delta', m.event);
        return;
      case 'assistant':
      case 'user':
        if (m.type === 'assistant' && m.message && m.message.model && m.message.model !== '<synthetic>') this.model = m.message.model;
        this.emit('entry', m);
        return;
      case 'result':
        this.state = 'idle';
        if (typeof m.total_cost_usd === 'number') this.cost = m.total_cost_usd;
        this.lastUsage = m.usage || null;
        this.emit('result', m);
        return;
      default:
        this.emit('other', m);
    }
  }

  send(text) {
    this.state = 'running';
    this.lastActive = Date.now();
    this.write({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: this.sessionId || '' });
    this.emit('change');
  }

  interrupt() { return this.control('interrupt', { cancel_queued: true }); }

  async setModel(model) {
    await this.control('set_model', { model: model || 'default' });
    this.model = model || null;
    this.emit('change');
  }

  async setPermissionMode(mode) {
    const r = await this.control('set_permission_mode', { mode });
    this.permissionMode = (r && r.mode) || mode;
    this.emit('change');
  }

  async setEffort(level) {
    await this.control('apply_flag_settings', { settings: { effortLevel: level || null } });
    this.effort = level || null;
    this.emit('change');
  }

  contextUsage() { return this.control('get_context_usage', {}, 15000); }

  close() {
    if (!this.proc || this.state === 'exited') return;
    try { this.proc.stdin.end(); } catch { /* ignore */ }
    const p = this.proc;
    setTimeout(() => { try { p.kill('SIGTERM'); } catch { /* ignore */ } }, 4000);
  }
}

module.exports = { OwnedSession };

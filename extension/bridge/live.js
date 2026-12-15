'use strict';
// Local control plane: a Unix socket (owner-only permissions) that
//   * process taps connect to (one per Claude Code tab in VS Code), and
//   * VS Code windows connect to, so the bridge can open sessions in the right window.
// Every connection must present the hook token from ~/.tetherline/config.json.

const net = require('net');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

function eqStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a), bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

let seq = 0;

/** A Claude process running inside a VS Code tab, reached through its tap. */
class TapConn extends EventEmitter {
  constructor(sock, hello) {
    super();
    this.kind = 'tap';
    this.id = 't' + (++seq);
    this.sock = sock;
    this.state = hello.state || {};
    this.init = hello.init || null;
    this.createdAt = Date.now();
    this.waiters = new Map();   // cid -> { resolve, reject, timer }
    this.alive = true;
  }
  get sessionId() { return this.state.sessionId || null; }
  get key() { return this.state.sessionId || 'tap-' + this.id; }

  write(obj) { if (this.alive) try { this.sock.write(JSON.stringify(obj) + '\n'); } catch { /* closed */ } }

  call(obj, timeout = 35000) {
    const cid = crypto.randomBytes(6).toString('hex');
    return new Promise((resolve, reject) => {
      if (!this.alive) return reject(new Error('That VS Code session has closed'));
      const timer = setTimeout(() => { this.waiters.delete(cid); reject(new Error('VS Code session did not respond')); }, timeout);
      this.waiters.set(cid, { resolve, reject, timer });
      this.write({ ...obj, cid });
    });
  }
  settle(cid, err, value) {
    const w = this.waiters.get(cid);
    if (!w) return;
    this.waiters.delete(cid); clearTimeout(w.timer);
    if (err) w.reject(new Error(err)); else w.resolve(value);
  }

  send(text, content) { return this.call({ op: 'send', text, content }); }
  answer(id, decision) { return this.call({ op: 'answer', id, decision }); }
  control(subtype, payload = {}, timeout = 30000) { return this.call({ op: 'control', subtype, payload, timeout }, timeout + 5000); }

  onMessage(m) {
    switch (m.t) {
      case 'ack': this.settle(m.cid, m.error, m); return;
      case 'ctl_result': this.settle(m.cid, m.ok ? null : (m.error || 'request failed'), m.response || {}); return;
      case 'state': { const prev = this.key; this.state = { ...this.state, ...m.state }; this.emit('state', prev); return; }
      case 'init': this.init = m.init; if (m.state) this.state = { ...this.state, ...m.state }; this.emit('init'); return;
      case 'snapshot': this.state = { ...this.state, ...m.state }; if (m.init) this.init = m.init; return;
      default: this.emit('event', m);
    }
  }
  closed() {
    this.alive = false;
    for (const [, w] of this.waiters) { clearTimeout(w.timer); w.reject(new Error('That VS Code session has closed')); }
    this.waiters.clear();
    this.emit('close');
  }
}

/** A VS Code window that can open Claude tabs (secondary windows connect over the socket). */
class WindowConn {
  constructor(sock, hello) {
    this.kind = 'window'; this.id = 'w' + (++seq); this.sock = sock;
    this.folders = (hello.folders || []).map(String); this.label = hello.label || 'VS Code';
    this.canHost = hello.canHost === true;   // this window would rather host the bridge itself (see service.js)
    this.waiters = new Map();
  }
  call(op, extra = {}) {
    const cid = crypto.randomBytes(6).toString('hex');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiters.delete(cid); reject(new Error('VS Code window did not respond')); }, 15000);
      this.waiters.set(cid, { resolve, reject, timer });
      try { this.sock.write(JSON.stringify({ op, cid, ...extra }) + '\n'); } catch (e) { clearTimeout(timer); reject(e); }
    });
  }
  onMessage(m) {
    if (m.t === 'ack') { const w = this.waiters.get(m.cid); if (w) { this.waiters.delete(m.cid); clearTimeout(w.timer); m.error ? w.reject(new Error(m.error)) : w.resolve(m); } }
    if (m.t === 'folders') this.folders = (m.folders || []).map(String);
  }
  openSession(sessionId) { return this.call('open', { sessionId }); }
  newSession() { return this.call('new'); }
}

class LiveServer extends EventEmitter {
  constructor({ socketPath, hookToken, log }) {
    super();
    this.socketPath = socketPath; this.hookToken = hookToken; this.log = log || (() => {});
    this.taps = new Map();
    this.windows = new Map();
  }

  async start() {
    const dir = path.dirname(this.socketPath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(dir, 0o700); } catch { /* not ours: checked below */ }
    if (!require('./auth').socketDirSafe(this.socketPath)) throw new Error(`Refusing to use ${dir}: it must be a private directory owned by you`);
    if (fs.existsSync(this.socketPath)) {
      // A live socket means another bridge owns it; a dead one is a leftover from a crash.
      const alive = await new Promise(res => { const c = net.connect(this.socketPath); c.on('connect', () => { c.destroy(); res(true); }); c.on('error', () => res(false)); });
      if (alive) throw Object.assign(new Error('Another Tetherline bridge is running'), { code: 'EADDRINUSE' });
      try { fs.unlinkSync(this.socketPath); } catch { /* ignore */ }
    }
    this.server = net.createServer(sock => this.accept(sock));
    await new Promise((res, rej) => { this.server.once('error', rej); this.server.listen(this.socketPath, () => { this.server.removeListener('error', rej); res(); }); });
    try { fs.chmodSync(this.socketPath, 0o600); } catch { /* ignore */ }
  }

  stop() {
    for (const t of this.taps.values()) try { t.sock.destroy(); } catch { /* ignore */ }
    for (const w of this.windows.values()) try { w.sock.destroy(); } catch { /* ignore */ }
    return new Promise(res => { if (!this.server) return res(); this.server.close(() => { try { fs.unlinkSync(this.socketPath); } catch { /* ignore */ } res(); }); });
  }

  accept(sock) {
    sock.setEncoding('utf8');
    let buf = '', conn = null;
    const helloTimer = setTimeout(() => { if (!conn) sock.destroy(); }, 5000);
    sock.on('data', d => {
      const from = buf.length;
      buf += d;
      if (buf.length > 128 * 1024 * 1024) { sock.destroy(); return; }
      let start = 0, nl = buf.indexOf('\n', from);
      const lines = [];
      while (nl >= 0) { lines.push(buf.slice(start, nl)); start = nl + 1; nl = buf.indexOf('\n', start); }
      if (start) buf = buf.slice(start);
      for (const line of lines) {
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (!conn) {
          if (m.t !== 'hello' || !eqStr(m.token || '', this.hookToken)) { sock.destroy(); return; }
          clearTimeout(helloTimer);
          if (m.kind === 'tap') {
            conn = new TapConn(sock, m);
            this.taps.set(conn.id, conn);
            this.emit('tap', conn, m);
          } else if (m.kind === 'window') {
            conn = new WindowConn(sock, m);
            this.windows.set(conn.id, conn);
            this.emit('window', conn);
          } else { sock.destroy(); return; }
          continue;
        }
        try { conn.onMessage(m); } catch (e) { this.log(`live: handler error ${e.stack || e}`); }
      }
    });
    sock.on('error', () => { /* close follows */ });
    sock.on('close', () => {
      clearTimeout(helloTimer);
      if (!conn) return;
      if (conn.kind === 'tap') { this.taps.delete(conn.id); conn.closed(); }
      else { this.windows.delete(conn.id); this.emit('window-close', conn); }
    });
  }
}

module.exports = { LiveServer, TapConn, WindowConn };

'use strict';
// Minimal RFC 6455 WebSocket server side (text frames, ping/pong, close) using Node built-ins.
// Used for the phone's live channel: one persistent connection that carries server pushes and
// request/response calls, so taps and approvals don't pay per-request HTTP overhead.

const crypto = require('crypto');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 40 * 1024 * 1024;

/** Completes the handshake. Returns a WsConn, or null after rejecting the socket. */
function accept(req, socket, protocol) {
  const key = req.headers['sec-websocket-key'];
  if (!key || (req.headers.upgrade || '').toLowerCase() !== 'websocket') { reject(socket, 400); return null; }
  const acceptKey = crypto.createHash('sha1').update(key + GUID).digest('base64');
  const lines = ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${acceptKey}`];
  if (protocol) lines.push(`Sec-WebSocket-Protocol: ${protocol}`);
  socket.write(lines.join('\r\n') + '\r\n\r\n');
  return new WsConn(socket);
}

function reject(socket, code) {
  const text = { 400: 'Bad Request', 401: 'Unauthorized', 429: 'Too Many Requests' }[code] || 'Error';
  try { socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); } catch { /* ignore */ }
}

class WsConn {
  constructor(socket) {
    this.socket = socket;
    this.open = true;
    this.buf = Buffer.alloc(0);
    this.frags = [];
    this.onmessage = null; this.onclose = null;
    this.lastSeen = Date.now();
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 30000);
    socket.on('data', d => this.onData(d));
    socket.on('close', () => this.closed());
    socket.on('error', () => this.closed());
  }

  onData(d) {
    if (!this.open) { this.buf = Buffer.alloc(0); return; }   // closed (rate limit, revoked): nothing more is handled
    this.lastSeen = Date.now();
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    for (;;) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0], b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0, op = b0 & 0x0f, masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f, off = 2;
      if (len === 126) { if (this.buf.length < 4) return; len = this.buf.readUInt16BE(2); off = 4; }
      else if (len === 127) {
        if (this.buf.length < 10) return;
        const hi = this.buf.readUInt32BE(2), lo = this.buf.readUInt32BE(6);
        if (hi !== 0) return this.close(1009);
        len = lo; off = 10;
      }
      if (!masked) return this.close(1002);           // clients must mask
      if (len > MAX_MESSAGE) return this.close(1009);
      if (this.buf.length < off + 4 + len) return;
      const mask = this.buf.subarray(off, off + 4);
      const payload = Buffer.from(this.buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      this.buf = this.buf.subarray(off + 4 + len);
      if (op === 0x8) return this.close(1000);
      if (op === 0x9) { this.frame(0xA, payload); continue; }
      if (op === 0xA) continue;
      if (op === 0x1 || op === 0x2 || op === 0x0) {
        this.frags.push(payload);
        const total = this.frags.reduce((n, b) => n + b.length, 0);
        if (total > MAX_MESSAGE) return this.close(1009);
        if (fin) {
          const msg = Buffer.concat(this.frags).toString('utf8');
          this.frags = [];
          if (this.onmessage) { try { this.onmessage(msg); } catch { /* handler errors stay local */ } }
        }
      }
    }
  }

  frame(op, payload) {
    if (!this.open) return;
    const len = payload.length;
    let head;
    if (len < 126) head = Buffer.from([0x80 | op, len]);
    else if (len < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | op; head[1] = 126; head.writeUInt16BE(len, 2); }
    else { head = Buffer.alloc(10); head[0] = 0x80 | op; head[1] = 127; head.writeUInt32BE(0, 2); head.writeUInt32BE(len, 6); }
    try { this.socket.write(Buffer.concat([head, payload])); } catch { this.closed(); }
  }

  send(text) {
    // A phone that stopped reading must not grow our memory: drop it and let it reconnect.
    if (this.socket.writableLength > 32 * 1024 * 1024) { this.close(1013); return; }
    this.frame(0x1, Buffer.from(text, 'utf8'));
  }
  ping() { this.frame(0x9, Buffer.alloc(0)); }

  close(code = 1000) {
    if (!this.open) return;
    const p = Buffer.alloc(2); p.writeUInt16BE(code, 0);
    this.frame(0x8, p);
    this.open = false;
    try { this.socket.end(); } catch { /* ignore */ }
    setTimeout(() => { try { this.socket.destroy(); } catch { /* ignore */ } }, 2000).unref();
    this.closed();
  }

  closed() {
    if (this._done) return;
    this._done = true; this.open = false;
    if (this.onclose) this.onclose();
  }
}

module.exports = { accept, reject };

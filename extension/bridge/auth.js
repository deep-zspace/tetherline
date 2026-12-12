'use strict';
// Authentication for Tetherline.
//
//  * Each paired phone/browser gets its own random 256-bit device token. Only its SHA-256 is
//    stored, so the config file never contains a usable credential. Devices can be revoked
//    one by one.
//  * Pairing uses a short-lived one-time code shown in VS Code (typed or scanned as a QR code):
//    8 characters of Crockford base32, "XXXX-XXXX" (40 bits; a 6-digit code was only 20 bits).
//    Codes expire after 5 minutes, are single use, allow 5 wrong guesses in total, and pairing
//    attempts are rate limited per IP. Typed codes are normalized (case, O/0, I/L/1, dashes).
//  * A separate local token (loopback only) lets the VS Code panel embed the UI.
//  * Failed authentication is rate limited per IP.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { randomCode, normalizeCode } = require('../web/e2e.js');

const HOME = process.env.TETHERLINE_HOME || path.join(os.homedir(), '.tetherline');
migrateLegacyHome();

/** Before 0.5 the project was called Claude Remote and kept its data in ~/.claude-remote.
 *  Copy the paired devices and keys over once, so existing phones stay paired. */
function migrateLegacyHome() {
  if (process.env.TETHERLINE_HOME) return;
  const old = path.join(os.homedir(), '.claude-remote');
  try {
    if (fs.existsSync(path.join(HOME, 'config.json')) || !fs.existsSync(path.join(old, 'config.json'))) return;
    fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
    fs.copyFileSync(path.join(old, 'config.json'), path.join(HOME, 'config.json'));
    fs.chmodSync(path.join(HOME, 'config.json'), 0o600);
  } catch { /* start fresh */ }
}
const CONFIG = path.join(HOME, 'config.json');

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


const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');
function eqHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}
function eqStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a), bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

function ensureHome() {
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(HOME, 0o700); } catch { /* ignore */ }
}

function loadConfig(file = CONFIG) {
  ensureHome();
  let c = {};
  try { c = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run */ }
  let changed = false;
  if (!c.hookToken) { c.hookToken = crypto.randomBytes(32).toString('base64url'); changed = true; }
  if (!c.localToken) { c.localToken = crypto.randomBytes(32).toString('base64url'); changed = true; }
  if (c.token) { delete c.token; changed = true; }   // legacy shared token from v0.1: retired
  if (!Array.isArray(c.devices)) { c.devices = []; changed = true; }
  if (changed) saveConfig(c, file);
  return c;
}

function saveConfig(c, file = CONFIG) {
  ensureHome();
  const tmp = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex');
  fs.writeFileSync(tmp, JSON.stringify(c, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

class RateLimiter {
  constructor(max, windowMs) { this.max = max; this.windowMs = windowMs; this.hits = new Map(); }
  hit(key) {
    const now = Date.now();
    let h = this.hits.get(key);
    if (!h || now - h.start > this.windowMs) { h = { start: now, n: 0 }; this.hits.set(key, h); }
    h.n++;
    if (this.hits.size > 5000) for (const [k, v] of this.hits) if (now - v.start > this.windowMs) this.hits.delete(k);
    return h.n <= this.max;
  }
  blocked(key) {
    const h = this.hits.get(key);
    return !!h && Date.now() - h.start <= this.windowMs && h.n > this.max;
  }
}

class Auth {
  constructor(opts = {}) {
    this.file = opts.configFile || CONFIG;
    this.config = loadConfig(this.file);
    this.codes = new Map();                          // code -> { expires, tries }
    this.failLimiter = new RateLimiter(30, 10 * 60 * 1000);
    this.pairLimiter = new RateLimiter(10, 10 * 60 * 1000);
    this.onChange = opts.onChange || (() => {});
  }
  reload() { this.config = loadConfig(this.file); }
  get hookToken() { return this.config.hookToken; }
  get localToken() { return this.config.localToken; }
  save() { saveConfig(this.config, this.file); this.onChange(); }

  /** Returns { kind: 'local' } | { kind: 'device', device } | null. */
  check(token, ip, loopback) {
    if (!token || typeof token !== 'string' || token.length > 200) return null;
    if (loopback && eqStr(token, this.config.localToken)) return { kind: 'local' };
    const h = sha256(token);
    for (const d of this.config.devices) {
      if (eqHex(h, d.hash)) {
        const now = Date.now();
        if (!d.lastSeen || now - d.lastSeen > 60000 || d.lastIp !== ip) { d.lastSeen = now; d.lastIp = ip; this.saveQuietly(); }
        return { kind: 'device', device: d };
      }
    }
    return null;
  }
  saveQuietly() { clearTimeout(this._t); this._t = setTimeout(() => { try { saveConfig(this.config, this.file); } catch { /* ignore */ } }, 2000); }

  failed(ip) { return this.failLimiter.hit(ip); }
  isBlocked(ip) { return this.failLimiter.blocked(ip); }

  newPairingCode() {
    const now = Date.now();
    this.codes.clear();   // only the code on screen is valid
    const code = randomCode(8);   // "XXXX-XXXX", uniform over the 32-letter Crockford alphabet
    this.codes.set(normalizeCode(code), { expires: now + 5 * 60 * 1000, tries: 0 });
    return { code, expires: now + 5 * 60 * 1000 };
  }

  /** Exchange a pairing code for a device token. Throws on failure. */
  pair(code, name, ip) {
    if (!this.pairLimiter.hit(ip)) throw Object.assign(new Error('Too many pairing attempts. Wait a few minutes.'), { status: 429 });
    const typed = normalizeCode(typeof code === 'string' ? code.slice(0, 64) : '');
    const now = Date.now();
    // Constant-time comparison against the live code(s); never a Map lookup keyed by the guess.
    let key = null, entry = null;
    for (const [c, v] of this.codes) if (eqStr(typed, c)) { key = c; entry = v; }
    if (!entry || entry.expires < now) {
      // Count a wrong guess against every live code so codes can't be brute forced in parallel.
      for (const [c, v] of this.codes) { v.tries++; if (v.tries >= 5) this.codes.delete(c); }
      throw Object.assign(new Error('That code is wrong or expired. Get a new one in VS Code.'), { status: 401 });
    }
    this.codes.delete(key);
    const token = crypto.randomBytes(32).toString('base64url');
    const device = {
      id: crypto.randomBytes(6).toString('hex'),
      name: String(name || 'Phone').replace(/[^\w .\-()'’]/g, '').slice(0, 60) || 'Phone',
      hash: sha256(token), created: now, lastSeen: now, lastIp: ip,
    };
    this.config.devices.push(device);
    this.save();
    return { token, device: publicDevice(device) };
  }

  clearPairingCodes() { this.codes.clear(); }
  devices() { return this.config.devices.map(publicDevice); }
  revoke(id) {
    const before = this.config.devices.length;
    this.config.devices = this.config.devices.filter(d => d.id !== id);
    if (this.config.devices.length !== before) { this.save(); return true; }
    return false;
  }
  revokeAll() { this.config.devices = []; this.save(); }
}

function publicDevice(d) { return { id: d.id, name: d.name, created: d.created, lastSeen: d.lastSeen, lastIp: d.lastIp }; }

module.exports = { Auth, loadConfig, saveConfig, HOME, CONFIG, sha256, socketPath, socketDirSafe };

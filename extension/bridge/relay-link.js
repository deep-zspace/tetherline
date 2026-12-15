'use strict';
// Computer side of the Tetherline relay (see docs/relay-protocol.md).
//
// The bridge dials OUT to a relay over WSS and signs in with GitHub, so a phone can reach it
// from anywhere without open ports. The relay only forwards end-to-end encrypted frames
// (extension/web/e2e.js); it never sees messages, code or approvals.
//
// Being signed in to the same GitHub account is NOT enough to control this computer: every phone
// is approved here once, after the user checks that both screens show the same safety code. The
// code comes from both keys plus two fresh nonces exchanged with commit/reveal (E2E.sasCode), so a
// relay in the middle gets one blind guess per attempt instead of an offline collision search.
// Each approval request has its own id, and Allow/Deny only act on that exact request: a phone
// whose key or session changes while the dialog is open gets a new request, never the old answer.
// The approved phone's public key is pinned, so a phone id that shows up with a different key (for
// example a relay trying to slip its own key in) is a stranger again.
//
// Signing in uses GitHub's device flow with the relay's own OAuth app (the relay never accepts a
// GitHub token minted for some other app).
//
// State lives in <TETHERLINE_HOME>/relay.json, mode 0600, written atomically:
//   { url, token, deviceId, accountId, account, key: { privateJwk, publicKey }, trusted: { [phoneId]: { publicKey, name, login, approvedAt } } }
// The relay token and private key never leave that file except as the WebSocket subprotocol /
// Authorization header to the relay itself. Nothing secret is ever logged or put in a URL.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const E2E = require('../web/e2e.js');

const PING_MS = 25000;
const DEAD_MS = 75000;               // no frame (not even a pong) for this long: the socket is dead
const BACKOFF_MIN = 1000, BACKOFF_MAX = 60000;
const MAX_FRAME = 24 * 1024 * 1024;  // the relay drops anything bigger
const SAFE_FRAME = MAX_FRAME - 64 * 1024;
const MAX_PENDING = 3;
const PENDING_MS = 5 * 60 * 1000;
const DENY_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_INBOUND_QUEUE = 256;       // per phone: frames waiting to be decrypted
const HTTP_TIMEOUT = 15000;

const ID_RE = /^[A-Za-z0-9_-]{8,40}$/;
const KEY_RE = /^[A-Za-z0-9_-]{80,100}$/;
const TOKEN_RE = /^gh\d{1,15}\.[A-Za-z0-9_-]{8,40}\.[A-Za-z0-9_-]{20,80}$/;
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REF_RE = /^[a-f0-9]{32}$/;
const ACCOUNT_RE = /^gh\d{1,15}$/;
const NONCE_RE = /^[A-Za-z0-9_-]{16,64}$/;
const USER_CODE_RE = /^[A-Z0-9-]{4,16}$/;
// The only page a device code may send the user to (the relay can't redirect the user elsewhere).
const DEVICE_PAGE_RE = /^https:\/\/github\.com\/login\/device$/;
const DEVICE_MAX_MS = 15 * 60 * 1000;

/** Display names come from other devices: strip control and bidi characters, keep it short. */
function cleanName(s, fallback) {
  const v = String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '').trim().slice(0, 60);
  return v || fallback;
}

/** Accepts https:// relays anywhere, and http:// only on loopback (local testing). Returns the base URL or null. */
function normalizeUrl(input) {
  let u;
  try { u = new URL(String(input || '').trim()); } catch { return null; }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) return null;
  if (u.username || u.password || u.search || u.hash) return null;
  return (u.origin + u.pathname).replace(/\/+$/, '');
}

function constEq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a), bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

/** Raw (uncompressed) public key from the stored JWK, so the published key always matches the private one. */
function publicFromJwk(jwk) {
  const x = E2E.b64u.dec(jwk.x), y = E2E.b64u.dec(jwk.y);
  if (x.length !== 32 || y.length !== 32) throw new Error('bad key');
  const raw = new Uint8Array(65); raw[0] = 4; raw.set(x, 1); raw.set(y, 33);
  return E2E.b64u.enc(raw);
}

class RelayLink extends EventEmitter {
  /** opts: { bridge, home, log, WebSocket?, fetch?, now? } (the last three are for tests) */
  constructor(opts) {
    super();
    this.bridge = opts.bridge;
    this.home = opts.home;
    this.file = path.join(opts.home, 'relay.json');
    this.log = opts.log || (() => {});
    this.WS = opts.WebSocket || globalThis.WebSocket;
    this.fetch = opts.fetch || ((...a) => globalThis.fetch(...a));
    this.now = opts.now || Date.now;
    this.devicePollMs = opts.devicePollMs;   // tests only: poll the device sign-in this often
    this.phones = new Map();    // phoneId -> peer record (see onPresence)
    this.pending = new Map();   // phoneId -> { requestId, code, publicKey, gen, expires, timer }
    this.denied = new Map();    // phoneId -> deniedAt
    this.ws = null; this.connected = false; this.stopped = true;
    this.attempt = 0; this.retryTimer = null; this.pingTimer = null; this.lastRx = 0;
    this._priv = null;
    this.cfg = this.load();
  }

  // ================================================================ state file
  load() {
    let c = {};
    try {
      // A copy that others could read is fixed before we trust anything in it.
      const st = fs.statSync(this.file);
      if ((st.mode & 0o077) !== 0) fs.chmodSync(this.file, 0o600);
      c = JSON.parse(fs.readFileSync(this.file, 'utf8')) || {};
    } catch { c = {}; }
    const out = { url: normalizeUrl(c.url) || '', token: null, deviceId: null, accountId: null, account: null, key: null, trusted: {} };
    if (c.key && c.key.privateJwk && typeof c.key.privateJwk === 'object') {
      try { out.key = { privateJwk: c.key.privateJwk, publicKey: publicFromJwk(c.key.privateJwk) }; } catch { out.key = null; }
    }
    if (out.key && typeof c.token === 'string' && TOKEN_RE.test(c.token) && typeof c.deviceId === 'string' && c.token.split('.')[1] === c.deviceId && out.url) {
      out.token = c.token; out.deviceId = c.deviceId; out.accountId = c.token.split('.')[0];
    } else if (out.key && out.url && typeof c.accountId === 'string' && ACCOUNT_RE.test(c.accountId)) {
      // Signed out by the relay: the key and approved phones are kept for the next sign-in to this account.
      out.accountId = c.accountId;
    }
    if (out.accountId) out.account = cleanAccount(c.account);
    if (out.accountId && c.trusted && typeof c.trusted === 'object') {
      for (const [id, t] of Object.entries(c.trusted)) {
        if (ID_RE.test(id) && t && KEY_RE.test(String(t.publicKey))) out.trusted[id] = { publicKey: t.publicKey, name: cleanName(t.name, 'Phone'), login: cleanLogin(t.login), approvedAt: Number(t.approvedAt) || 0 };
      }
    }
    return out;
  }

  save() {
    fs.mkdirSync(this.home, { recursive: true, mode: 0o700 });
    const tmp = this.file + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
    fs.writeFileSync(tmp, JSON.stringify(this.cfg, null, 2), { mode: 0o600 });
    try { fs.chmodSync(tmp, 0o600); } catch { /* best effort on odd filesystems */ }
    fs.renameSync(tmp, this.file);
  }

  get signedIn() { return !!(this.cfg.token && this.cfg.key); }
  get accountId() { return this.cfg.accountId || null; }
  /** Signed out by the relay, but still holding a key and approved phones (kept until the user signs out). */
  get remembered() { return !this.signedIn && !!this.cfg.key && !!this.cfg.accountId; }

  status() {
    return {
      signedIn: this.signedIn,
      url: this.cfg.url || null,
      login: this.cfg.account ? this.cfg.account.login : null,
      account: this.cfg.account,
      deviceId: this.cfg.deviceId,
      connected: this.connected,
      phones: [...this.phones.values()].map(p => ({ id: p.id, name: p.name, online: p.online, trusted: this.isTrusted(p.id), connected: !!p.client })),
      trusted: Object.keys(this.cfg.trusted).length,
      pending: this.pending.size,
      remembered: this.remembered,
    };
  }

  emitStatus() { this.emit('status', this.status()); }

  // ================================================================ sign in / out
  /**
   * Signs this computer in with GitHub's device flow, run by the relay with its own OAuth app:
   * the relay hands out a user code, `onCode({ userCode, verificationUri, expiresIn })` shows it
   * (it may throw to cancel), and we poll until the user has entered it on github.com. No GitHub
   * token ever passes through this computer. `signal` (AbortSignal) cancels.
   */
  async signIn({ url, name, onCode, signal }) {
    const base = normalizeUrl(url);
    if (!base) throw new Error('The relay address must start with https://');
    const start = await this.http(base, 'POST', '/api/login/device', null, {});
    if (start.status !== 200) throw new Error(relayError(start, 'start the sign-in'));
    const s = start.body || {};
    if (typeof s.handle !== 'string' || s.handle.length > 2048 || !USER_CODE_RE.test(String(s.userCode)) || !DEVICE_PAGE_RE.test(String(s.verificationUri))) throw new Error('The relay sent an unexpected answer');
    const expiresIn = Math.min(Math.max(Number(s.expiresIn) || 900, 60), 900) * 1000;
    if (onCode) await onCode({ userCode: s.userCode, verificationUri: s.verificationUri, expiresIn });
    if (!this.cfg.key) {
      const kp = await E2E.generateKeyPair(true);
      const jwk = await E2E.exportPrivate(kp.privateKey);
      this.cfg.key = { privateJwk: jwk, publicKey: publicFromJwk(jwk) };
      this._priv = null;
    }
    // Our current token (if any) is the only proof that lets the relay keep this computer's device id.
    const prevToken = this.cfg.token && this.cfg.url === base ? this.cfg.token : undefined;
    let wait = this.devicePollMs != null ? this.devicePollMs : Math.min(Math.max((Number(s.interval) || 5) * 1000, 1000), 60000);
    const deadline = Date.now() + Math.min(expiresIn, DEVICE_MAX_MS);
    let r;
    for (;;) {
      await sleep(wait, signal);
      if (Date.now() > deadline) throw new Error('The sign-in code expired. Try again.');
      r = await this.http(base, 'POST', '/api/login/device/poll', null, { handle: s.handle, kind: 'computer', name: cleanName(name, 'Computer'), publicKey: this.cfg.key.publicKey, token: prevToken });
      if (r.status === 202) {
        // GitHub asked us to slow down: honour it (tests keep their fixed interval).
        if (this.devicePollMs == null && r.body && Number(r.body.interval) > 0) wait = Math.min(Math.max(Number(r.body.interval) * 1000, wait), 60000);
        continue;
      }
      break;
    }
    if (r.status !== 200) throw new Error(relayError(r, 'finish the sign-in'));
    const b = r.body || {};
    const token = b.token, dev = b.device || {};
    if (typeof token !== 'string' || !TOKEN_RE.test(token) || !ID_RE.test(String(dev.id)) || token.split('.')[1] !== dev.id || dev.publicKey !== this.cfg.key.publicKey) throw new Error('The relay sent an unexpected answer');
    const account = cleanAccount(b.account);
    if (!account) throw new Error('The relay sent an unexpected answer');
    // A different GitHub account (or relay) must never inherit phones approved for the old one.
    const prevAccount = this.accountId, prevUrl = this.cfg.url;
    this.close();
    if (prevAccount !== token.split('.')[0] || prevUrl !== base) { this.cfg.trusted = {}; this.phones.clear(); this.denied.clear(); }
    Object.assign(this.cfg, { url: base, token, deviceId: dev.id, accountId: token.split('.')[0], account });
    this.save();
    this.log(`relay: signed in as @${account.login} (${base})`);
    this.connect();
    this.emitStatus();
    return this.status();
  }

  /** Removes this computer from the relay account and forgets the token, key and approved phones. */
  async signOut() {
    const { url, token } = this.cfg;
    this.close();
    if (url && token) {
      try { await this.http(url, 'DELETE', '/api/devices/self', token); }
      catch (e) { this.log(`relay: sign-out request failed (${e.message}); forgetting the token anyway`); }
    }
    this.forget();
    this.log('relay: signed out');
    this.emit('signed-out', { reason: 'user' });
    this.emitStatus();
  }

  forget() {
    // The relay address isn't secret; everything else is.
    this.cfg = { url: this.cfg.url || '', token: null, deviceId: null, accountId: null, account: null, key: null, trusted: {} };
    this._priv = null;
    this.phones.clear();
    this.denied.clear();
    try { this.save(); } catch (e) { this.log(`relay: could not write relay.json: ${e.message}`); }
  }

  /**
   * The relay says our token is no longer valid (device removed, or a rejected handshake). Only the
   * token goes: the relay (or anyone it lets in) must not be able to wipe this computer's key and
   * approved phones from afar. They stay until the user signs in again (same account and relay:
   * kept; anything else: dropped) or signs out here.
   */
  signedOutRemotely(reason) {
    this.log(`relay: signed out by the relay (${reason})`);
    this.close();
    this.cfg.token = null; this.cfg.deviceId = null;
    this.phones.clear();
    this.denied.clear();
    try { this.save(); } catch (e) { this.log(`relay: could not write relay.json: ${e.message}`); }
    this.emit('signed-out', { reason });
    this.emitStatus();
  }

  async http(base, method, p, token, body) {
    const headers = { Accept: 'application/json' };
    if (body) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = 'Bearer ' + token;
    // redirect:'error': a relay must answer itself, never bounce our token or GitHub token elsewhere.
    const res = await this.fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'error', signal: AbortSignal.timeout(HTTP_TIMEOUT) });
    const text = await res.text();
    let parsed = null;
    if (text.length <= 65536) { try { parsed = JSON.parse(text); } catch { parsed = null; } }
    return { status: res.status, body: parsed && typeof parsed === 'object' ? parsed : null };
  }

  // ================================================================ socket
  connect() {
    if (!this.signedIn || this.ws) return;
    if (typeof this.WS !== 'function') { this.log('relay: this runtime has no WebSocket client'); return; }
    this.stopped = false;
    clearTimeout(this.retryTimer); this.retryTimer = null;
    const url = this.cfg.url.replace(/^http/, 'ws') + '/ws';
    let ws;
    // The token rides in the subprotocol header, never in the URL.
    try { ws = new this.WS(url, ['tetherline-relay', 'rt.' + this.cfg.token]); }
    catch (e) { this.log(`relay: ${e.message}`); this.scheduleReconnect(); return; }
    this.ws = ws;
    let opened = false;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      opened = true; this.connected = true; this.attempt = 0; this.lastRx = this.now();
      this.log('relay: connected');
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.heartbeat(ws), PING_MS);
      if (this.pingTimer.unref) this.pingTimer.unref();
      this.emitStatus();
    };
    ws.onmessage = ev => { if (this.ws === ws) { this.lastRx = this.now(); this.onRelayMessage(ev.data); } };
    // Some WebSocket clients (Node 22's) report a rejected handshake as an error with no close event,
    // so treat an error before open as a close. onSocketClose ignores a socket it already handled.
    ws.onerror = () => { if (!opened) this.onSocketClose(ws, 1006, false); };
    ws.onclose = ev => this.onSocketClose(ws, ev && ev.code, opened);
    const handshake = setTimeout(() => {
      if (opened || this.ws !== ws) return;
      try { ws.close(); } catch { /* ignore */ }
      this.onSocketClose(ws, 1006, false);
    }, 15000);
    if (handshake.unref) handshake.unref();
  }

  heartbeat(ws) {
    if (this.ws !== ws) return;
    if (this.now() - this.lastRx > DEAD_MS) { try { ws.close(); } catch { /* ignore */ } this.onSocketClose(ws, 1006, true); return; }
    this.sendRaw({ t: 'ping' });
  }

  async onSocketClose(ws, code, opened) {
    if (this.ws !== ws) return;
    this.ws = null; this.connected = false;
    clearInterval(this.pingTimer); this.pingTimer = null;
    // Everyone is offline until the relay tells us otherwise. The crypto sessions survive: the relay
    // may never report us offline (it can still hold our old socket), so a phone that keeps using
    // its approved session is picked up again by onData instead of being silently ignored.
    for (const p of this.phones.values()) { p.online = false; this.endSession(p); }
    this.emitStatus();
    if (this.stopped) return;
    if (code === 4001) return this.signedOutRemotely('this computer was removed from the account');
    // 4002: our token was replaced by a newer sign-in of this computer; reconnecting sorts it out.
    if (!opened) {
      // Browsers' WebSocket API hides the HTTP status of a rejected handshake: ask the relay directly.
      try {
        const r = await this.http(this.cfg.url, 'GET', '/api/me', this.cfg.token);
        if (r.status === 401) return this.signedOutRemotely('the relay no longer accepts this sign-in');
      } catch { /* relay unreachable: just retry */ }
      if (this.stopped || this.ws) return;
    }
    this.scheduleReconnect();
  }

  scheduleReconnect() {
    if (this.stopped || !this.signedIn || this.retryTimer) return;
    const base = Math.min(BACKOFF_MAX, BACKOFF_MIN * 2 ** Math.min(this.attempt, 10));
    const delay = Math.round(base * (0.5 + Math.random() * 0.5));
    this.attempt++;
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this.connect(); }, delay);
    if (this.retryTimer.unref) this.retryTimer.unref();
  }

  close() {
    this.stopped = true;
    clearTimeout(this.retryTimer); this.retryTimer = null;
    clearInterval(this.pingTimer); this.pingTimer = null;
    const ws = this.ws; this.ws = null; this.connected = false;
    if (ws) try { ws.close(1000); } catch { /* ignore */ }
    for (const p of this.phones.values()) { p.online = false; this.endSession(p); }
    for (const [id, p] of this.pending) { clearTimeout(p.timer); this.emit('approval-ended', { phoneId: id, result: 'closed' }); }
    this.pending.clear();
  }

  /**
   * Asks the relay to wake phones that are offline (Web Push). The message carries nothing: the relay
   * sends an empty push and the phone shows a generic "Claude needs you". At most one per 15 seconds.
   */
  nudge() {
    const now = this.now();
    if (!this.signedIn || now - (this.lastNudge || 0) < 15000) return false;
    this.lastNudge = now;
    return this.sendRaw({ t: 'push' });
  }

  sendRaw(obj) {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return false;
    const text = JSON.stringify(obj);
    if (text.length > MAX_FRAME) { this.log('relay: dropped a frame that is too large for the relay'); return false; }
    // A relay that stopped reading must not grow our memory: reconnect instead.
    if (ws.bufferedAmount > 64 * 1024 * 1024) { try { ws.close(); } catch { /* ignore */ } this.onSocketClose(ws, 1013, true); return false; }
    try { ws.send(text); return true; } catch { return false; }
  }

  // ================================================================ relay frames
  onRelayMessage(text) {
    if (typeof text !== 'string' || text.length > MAX_FRAME + 1024) return;
    let m; try { m = JSON.parse(text); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'presence' && Array.isArray(m.devices)) this.onPresence(m.devices);
    else if (m.t === 'msg' && typeof m.from === 'string' && typeof m.data === 'string') this.onFrame(m.from, m.data);
    else if (m.t === 'offline' && typeof m.to === 'string') { const p = this.phones.get(m.to); if (p) { p.online = false; this.endSession(p); this.emitStatus(); } }
  }

  onPresence(devices) {
    const seen = new Set();
    for (const d of devices.slice(0, 200)) {
      if (!d || d.kind !== 'phone' || !ID_RE.test(String(d.id)) || !KEY_RE.test(String(d.publicKey)) || d.id === this.cfg.deviceId) continue;
      seen.add(d.id);
      let p = this.phones.get(d.id);
      if (!p) { p = { id: d.id, name: 'Phone', publicKey: d.publicKey, online: false, ch: null, chKey: null, client: null, gen: 0, sas: null, liveSid: null, inQ: Promise.resolve(), inN: 0, outQ: Promise.resolve() }; this.phones.set(d.id, p); }
      if (p.publicKey !== d.publicKey) {
        // Same id, new key: whatever we had with the old key is over (and the pin no longer matches).
        // A request waiting for approval is cancelled, never carried over to the new key: the code
        // on screen belongs to the old one.
        if (this.pending.has(d.id)) this.log(`relay: "${cleanName(d.name, 'Phone')}" changed its key while waiting for approval; that request was cancelled`);
        this.endSession(p); p.ch = null; p.chKey = null; p.sas = null; p.liveSid = null; p.publicKey = d.publicKey;
        this.dropPending(d.id, 'key changed');
      }
      p.name = cleanName(d.name, 'Phone');
      p.online = !!d.online;
      if (!p.online) this.endSession(p);
    }
    for (const [id, p] of this.phones) {
      if (!seen.has(id)) { this.endSession(p); this.dropPending(id, 'removed'); this.phones.delete(id); }
    }
    this.emitStatus();
  }

  onFrame(from, data) {
    const p = this.phones.get(from);
    if (!p || data.length > MAX_FRAME) return;   // only phones of this account talk to us
    if (p.inN >= MAX_INBOUND_QUEUE) return;
    p.inN++;
    // Decrypt strictly in arrival order: Channel counters must see frames in sequence.
    p.inQ = p.inQ.then(() => this.handleFrame(p, data)).catch(e => this.log(`relay: frame from a phone failed: ${e.message}`)).finally(() => { p.inN--; });
  }

  async privateKey() {
    if (!this._priv) this._priv = E2E.importPrivate(this.cfg.key.privateJwk);
    return this._priv;
  }

  /** The Channel for this phone's CURRENT public key (a new key gets a new channel). */
  async channel(p) {
    if (p.ch && p.chKey === p.publicKey) return p.ch;
    const pub = p.publicKey;
    const key = await E2E.deriveKey(await this.privateKey(), pub, this.cfg.deviceId, p.id);
    if (p.publicKey !== pub) return null;   // changed while we were deriving
    if (!p.ch || p.chKey !== pub) { p.ch = new E2E.Channel({ role: 'computer', myId: this.cfg.deviceId, theirId: p.id, key }); p.chKey = pub; }
    return p.ch;
  }

  async handleFrame(p, data) {
    if (!this.signedIn || this.phones.get(p.id) !== p) return;
    const ch = await this.channel(p);
    if (!ch) return;
    const f = await ch.open(data);
    if (!f || p.ch !== ch) return;   // tampered, replayed, from an older session, or the key changed meanwhile
    if (f.type === 'hello') return this.onHello(p, ch);
    if (f.type === 'data') return this.onData(p, ch, f.m);
  }

  // ================================================================ approval
  isTrusted(phoneId) {
    const t = this.cfg.trusted[phoneId];
    const p = this.phones.get(phoneId);
    return !!(t && p && constEq(t.publicKey, p.publicKey));
  }

  async onHello(p, ch) {
    // Every hello starts a new session: the old virtual client (if any) is finished.
    this.endSession(p);
    p.gen++; p.sas = null; p.liveSid = null;
    const gen = p.gen, pub = p.publicKey;
    const now = this.now();
    // A safety code belongs to one session's nonces: a request still open from an earlier session
    // is cancelled (its dialog can no longer approve anything) and this session asks afresh.
    this.dropPending(p.id, 'replaced');
    const deniedAt = this.denied.get(p.id);
    if (deniedAt && now - deniedAt < DENY_COOLDOWN_MS) { this.enqueue(p, gen, () => ch.welcome('denied')); return; }
    if (deniedAt) this.denied.delete(p.id);
    if (this.isTrusted(p.id)) { this.enqueue(p, gen, () => ch.welcome('approved')); this.attach(p, gen); return; }
    if (this.busy(p)) return;
    // Step 1 of the safety code: commit to our nonce before seeing the phone's (see E2E.sasCode).
    const nonce = E2E.randomId(16);
    const commitment = await E2E.commit(nonce);
    if (p.gen !== gen || p.publicKey !== pub || p.ch !== ch) return;
    p.sas = { sid: ch.sid, gen, pub, nonce, phoneNonce: null };
    this.enqueue(p, gen, () => ch.welcome('pending', { commit: commitment }));
  }

  /** Too many requests already waiting: tell the phone (no cooldown) instead of leaving it hanging. */
  busy(p) {
    this.sweepPending();
    if (this.pending.size < MAX_PENDING) return false;
    this.log(`relay: turned away a request from "${p.name}" (too many waiting for approval)`);
    const ch = p.ch;
    if (ch && ch.sid) this.enqueue(p, p.gen, () => ch.welcome('denied', { reason: 'busy' }));
    return true;
  }

  /** Step 2: the phone's nonce arrived. Reveal ours, and only now is there a code to show the user. */
  async onSas(p, ch, m) {
    const s = p.sas;
    // One phone nonce per session, for the session and key the commitment was made in.
    if (!s || s.phoneNonce || s.sid !== ch.sid || s.gen !== p.gen || s.pub !== p.publicKey) return;
    if (typeof m.nonce !== 'string' || !NONCE_RE.test(m.nonce)) return;
    s.phoneNonce = m.nonce;
    if (this.busy(p)) return;
    const gen = p.gen, pub = p.publicKey, now = this.now();
    const code = await E2E.sasCode(pub, this.cfg.key.publicKey, s.phoneNonce, s.nonce);
    if (p.gen !== gen || p.publicKey !== pub || p.ch !== ch || p.sas !== s || this.pending.has(p.id)) return;
    if (this.busy(p)) return;
    const requestId = E2E.randomId(16);
    const timer = setTimeout(() => this.expirePending(p.id), PENDING_MS);
    if (timer.unref) timer.unref();
    this.pending.set(p.id, { requestId, code, publicKey: pub, gen, expires: now + PENDING_MS, timer });
    this.enqueue(p, gen, () => ch.welcome('pending', { nonce: s.nonce, code }));
    const login = this.cfg.account ? this.cfg.account.login : '';
    this.log(`relay: "${p.name}" asks to control this computer (safety code ${code})`);
    this.emit('approval', { phoneId: p.id, requestId, publicKey: pub, name: p.name, login, code, expires: now + PENDING_MS });
    this.emitStatus();
  }

  sweepPending() { const now = this.now(); for (const [id, x] of this.pending) if (x.expires <= now) this.expirePending(id); }
  expirePending(id) { if (this.pending.has(id)) { this.dropPending(id, 'expired'); this.emitStatus(); } }
  dropPending(id, result) {
    const x = this.pending.get(id);
    if (!x) return;
    clearTimeout(x.timer); this.pending.delete(id);
    this.emit('approval-ended', { phoneId: id, result });
  }

  /**
   * The user allowed this phone, for the request they saw (`requestId` from the 'approval' event).
   * Returns false if that request is gone, expired, was replaced, or the phone's key changed: the
   * answer is bound to the exact key and code that were on screen, never to the phone id alone.
   */
  approve(phoneId, requestId) {
    const x = this.pending.get(phoneId), p = this.phones.get(phoneId);
    if (!x || !constEq(x.requestId, requestId)) return false;
    if (x.expires <= this.now() || !p || !constEq(p.publicKey, x.publicKey)) { this.dropPending(phoneId, 'expired'); this.emitStatus(); return false; }
    clearTimeout(x.timer); this.pending.delete(phoneId);
    this.cfg.trusted[phoneId] = { publicKey: x.publicKey, name: p.name, login: this.cfg.account ? this.cfg.account.login : '', approvedAt: this.now() };
    this.save();
    this.log(`relay: approved "${p.name}"`);
    if (p.online && p.ch && p.ch.sid && p.chKey === x.publicKey && p.gen === x.gen && !p.client) {
      const ch = p.ch, gen = p.gen;
      this.enqueue(p, gen, () => ch.welcome('approved'));
      this.attach(p, gen);
    }
    this.emit('approval-ended', { phoneId, result: 'approved' });
    this.emitStatus();
    return true;
  }

  /** The user refused that request. With cooldown (the default), the phone's requests are ignored for 10 minutes. */
  deny(phoneId, requestId, opts = {}) {
    const x = this.pending.get(phoneId);
    if (!x || !constEq(x.requestId, requestId)) return false;
    clearTimeout(x.timer); this.pending.delete(phoneId);
    if (opts.cooldown !== false) this.denied.set(phoneId, this.now());
    const p = this.phones.get(phoneId);
    if (p && p.ch && p.ch.sid && p.chKey === x.publicKey) { const ch = p.ch; this.enqueue(p, p.gen, () => ch.welcome('denied')); }
    this.log(`relay: denied "${p ? p.name : phoneId}"`);
    this.emit('approval-ended', { phoneId, result: 'denied' });
    this.emitStatus();
    return true;
  }

  /** Forget an approved phone and end its session right away. */
  revoke(phoneId) {
    if (!Object.prototype.hasOwnProperty.call(this.cfg.trusted, phoneId)) return false;
    delete this.cfg.trusted[phoneId];
    this.save();
    const p = this.phones.get(phoneId);
    if (p) {
      const had = !!p.client;
      this.endSession(p);
      p.gen++; p.liveSid = null;
      if (had && p.ch && p.ch.sid) { const ch = p.ch; this.enqueue(p, p.gen, () => ch.welcome('denied')); }
    }
    this.log(`relay: revoked phone ${phoneId}`);
    this.emitStatus();
    return true;
  }

  trustedPhones() {
    return Object.entries(this.cfg.trusted).map(([id, t]) => {
      const p = this.phones.get(id);
      return { id, name: (p && p.name) || t.name, login: t.login, approvedAt: t.approvedAt, online: !!(p && p.online), connected: !!(p && p.client), keyChanged: !!(p && p.publicKey !== t.publicKey) };
    }).sort((a, b) => b.approvedAt - a.approvedAt);
  }

  pendingRequests() {
    return [...this.pending.entries()].map(([id, x]) => { const p = this.phones.get(id); return { phoneId: id, requestId: x.requestId, name: p ? p.name : 'Phone', code: x.code, expires: x.expires }; });
  }

  // ================================================================ approved sessions
  /** Hands an approved phone to the bridge as a live client, like a phone on the local WebSocket. */
  attach(p, gen) {
    const link = this;
    const c = {
      transport: 'relay',
      push(event, data) { link.sendData(p, gen, { e: event, d: data }); },
      ping() { /* the relay socket has its own heartbeat */ },
      // The bridge ending this client on purpose: don't resume the session from onData.
      end() { if (p.client === c) { p.liveSid = null; link.endSession(p); } },
    };
    p.client = c;
    p.liveSid = p.ch && p.ch.sid;   // the approved session onData may resume after a relay reconnect
    this.bridge.addClient(c, { kind: 'relay', device: { id: p.id, name: p.name } }, null);
    this.log(`relay: "${p.name}" connected`);
    this.emitStatus();
  }

  endSession(p) {
    const c = p.client;
    if (!c) return;
    p.client = null;
    p.gen++;   // anything still queued for that session is dropped
    try { this.bridge.removeClient(c); } catch { /* ignore */ }
  }

  /** Serializes outgoing frames per phone: seal() is async, and counters must reach the phone in order. */
  enqueue(p, gen, make) {
    // A hello resets the channel's session id the moment it is decrypted, before onHello runs:
    // pinning the session id here keeps a frame queued for the old session out of the new one.
    const ch = p.ch, sid = ch && ch.sid;
    p.outQ = p.outQ.then(async () => {
      if (p.gen !== gen || this.phones.get(p.id) !== p || !ch || p.ch !== ch || ch.sid !== sid) return;
      const data = await make();
      if (data && p.gen === gen && ch.sid === sid) this.sendRaw({ t: 'msg', to: p.id, data });
    }).catch(e => this.log(`relay: could not send to a phone: ${e.message}`));
  }

  sendData(p, gen, payload) {
    if (p.gen !== gen || !p.client) return;
    const ch = p.ch;
    this.enqueue(p, gen, async () => {
      let data = await ch.seal(payload);
      if (data.length > SAFE_FRAME) {
        // Too big for the relay: answer requests with an error instead of silently dropping them.
        if (payload.e !== 'res' || !payload.d) { this.log(`relay: dropped a ${payload.e} event too large for the relay`); return null; }
        data = await ch.seal({ e: 'res', d: { id: payload.d.id, status: 413, body: { error: 'Too large to send through the relay' } } });
      }
      return data;
    });
  }

  async onData(p, ch, m) {
    if (!m || typeof m !== 'object' || Array.isArray(m)) return;
    let c = p.client;
    if (!c) {
      if (m.op === 'sas') return this.onSas(p, ch, m);
      // Our relay socket dropped and came back, but the phone never saw us go offline (the relay
      // still held the old socket), so it keeps using the session we approved. Pick it up again.
      if (p.liveSid && ch.sid === p.liveSid && p.ch === ch && this.isTrusted(p.id)) { this.attach(p, p.gen); c = p.client; }
      else return;
    }
    // Only an approved session whose key still matches the pin may do anything.
    if (!this.isTrusted(p.id)) { this.endSession(p); return; }
    if (m.op === 'media') {
      const id = m.id;
      if (typeof m.ref !== 'string' || !REF_RE.test(m.ref)) { c.push('res', { id, status: 400, body: { error: 'bad reference' } }); return; }
      const item = this.bridge.media.get(m.ref);
      if (!item) { c.push('res', { id, status: 404, body: { error: 'Image expired. Reopen the session.' } }); return; }
      c.push('res', { id, status: 200, body: { type: item.type, data: item.buf.toString('base64') } });
      return;
    }
    let text;
    try { text = JSON.stringify(m); } catch { return; }
    // Not awaited, like the local WebSocket: a slow request (opening a session, waiting for the
    // terminal) must not hold up this phone's later frames. Decryption stays in order; replies are
    // sealed in order by enqueue().
    new Promise(resolve => resolve(this.bridge.onWsMessage(c, { kind: 'relay', device: { id: p.id, name: p.name } }, text)))
      .catch(e => this.log(`relay: request from a phone failed: ${e && e.message}`));
  }
}

/** The relay's own error text (shown to the user), or a generic line with the HTTP status. */
function relayError(r, what) {
  const text = r.body && typeof r.body.error === 'string' ? r.body.error.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 200) : '';
  return text || `The relay couldn't ${what} (HTTP ${r.status})`;
}

/** Resolves after `ms`, or rejects at once when `signal` aborts (the user cancelled the sign-in). */
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error('Sign-in cancelled'));
    const t = setTimeout(() => { if (signal) signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    function onAbort() { clearTimeout(t); reject(new Error('Sign-in cancelled')); }
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function cleanLogin(s) { return typeof s === 'string' && LOGIN_RE.test(s) ? s : ''; }
function cleanAccount(a) {
  if (!a || typeof a !== 'object' || !cleanLogin(a.login)) return null;
  return { login: a.login, name: cleanName(a.name, ''), avatar: typeof a.avatar === 'string' && /^https:\/\//.test(a.avatar) ? a.avatar.slice(0, 500) : '' };
}

module.exports = { RelayLink, normalizeUrl, cleanName };

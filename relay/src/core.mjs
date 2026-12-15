// Tetherline Relay core: accounts, devices and message routing for one GitHub account.
//
// The relay lets a phone reach its owner's computers without Tailscale or open ports:
// computers dial out to the relay, phones sign in with GitHub, and the relay forwards frames
// between devices of the same account. Frames are end-to-end encrypted by the devices
// (ECDH P-256 + AES-GCM), so the relay only ever sees ciphertext plus routing metadata.
// The binding spec is docs/relay-protocol.md.
//
// Web-standard APIs only (fetch, crypto.subtle, TextEncoder, Request/Response), so the same
// code runs in Node (src/node.mjs, self-hosting) and in Cloudflare Workers / Durable Objects
// (src/worker.mjs). No Node built-ins here.

export const VERSION = '0.9.0';
export const MAX_DEVICES = 50;
export const MAX_FRAME = 24 * 1024 * 1024;
/** Live sockets one device may hold at once (reconnect overlaps; the web app keeps one tab connected). */
export const MAX_SOCKETS_PER_DEVICE = 5;
const LOGIN_CODE_TTL = 2 * 60 * 1000;
const STATE_TTL = 10 * 60 * 1000;
const MAX_LOGIN_CODES = 10;           // outstanding sign-in codes per account
const MIN_STATE_SECRET = 32;

const te = new TextEncoder();
const td = new TextDecoder();

export const b64u = {
  enc(buf) {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  dec(str) {
    const s = atob(String(str).replace(/-/g, '+').replace(/_/g, '/'));
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  },
};

/** Random base64url string (alphanumeric plus - and _): `bytes` of entropy, e.g. 32 -> 256 bits. */
export function randomId(bytes = 16) { return b64u.enc(crypto.getRandomValues(new Uint8Array(bytes))); }

export async function sha256(str) { return b64u.enc(await crypto.subtle.digest('SHA-256', te.encode(str))); }

/** Constant-time string comparison (inputs are our own fixed-length hashes or signatures). */
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

// The HMAC key is imported once per secret: sign-in pages call this on every request.
let hmacCache = { secret: null, key: null };
async function hmac(secret, data) {
  if (hmacCache.secret !== secret) {
    hmacCache = { secret, key: await crypto.subtle.importKey('raw', te.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']) };
  }
  return b64u.enc(await crypto.subtle.sign('HMAC', hmacCache.key, te.encode(data)));
}

/** OAuth state: signed and short-lived, so the relay needs no session storage for sign-in. */
export async function signState(secret, payload, ttl = STATE_TTL) {
  const body = b64u.enc(te.encode(JSON.stringify({ ...payload, v: 1, exp: Date.now() + ttl, n: randomId(8) })));
  return `${body}.${await hmac(secret, body)}`;
}
export async function verifyState(secret, state) {
  if (typeof state !== 'string' || state.length > 2048) return null;
  const parts = state.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  if (!safeEqual(parts[1], await hmac(secret, parts[0]))) return null;
  try {
    const p = JSON.parse(td.decode(b64u.dec(parts[0])));
    return p && p.v === 1 && typeof p.exp === 'number' && p.exp > Date.now() ? p : null;
  } catch { return null; }
}

/**
 * Where sign-in may send the user back to: configured prefixes only (no open redirects).
 * The URL must already be in its normalized form (so "../" or "%2e%2e" can't walk out of the
 * prefix), carry no fragment (we append our own) and no credentials, and the prefix must end
 * on a boundary ("https://a.example/app" never matches "https://a.example/app.evil/").
 */
export function allowedReturn(url, allowList) {
  if (typeof url !== 'string' || !url || url.length > 500) return false;
  if (/[\s\\#<>"'`\x00-\x1f\x7f]/.test(url)) return false;
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.href !== url || u.username || u.password) return false;
  return allowList.some(prefix => {
    if (!prefix || !url.startsWith(prefix)) return false;
    if (prefix.endsWith('/') || url.length === prefix.length) return true;
    return url[prefix.length] === '/' || url[prefix.length] === '?';
  });
}

/** Return-URL prefixes from config: https, a custom app scheme, or plain http on localhost only. */
export function parseReturnUrls(value) {
  return String(value || '').split(',').map(s => s.trim()).filter(s => {
    let u;
    try { u = new URL(s); } catch { return false; }
    if (u.username || u.password || u.hash || s.length > 300) return false;
    if (['javascript:', 'data:', 'vbscript:', 'file:', 'blob:', 'about:', 'ws:', 'wss:', 'ftp:'].includes(u.protocol)) return false;
    if (u.protocol === 'http:') return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';
    return true;
  });
}

const ACCOUNT_RE = /^gh[1-9]\d{0,14}$/;
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{8,40}$/;
export function isAccountId(id) { return typeof id === 'string' && ACCOUNT_RE.test(id); }

export function parseToken(tok) {
  const m = /^(gh[1-9]\d{0,14})\.([A-Za-z0-9_-]{8,40})\.([A-Za-z0-9_-]{40,80})$/.exec(typeof tok === 'string' ? tok : '');
  return m ? { accountId: m[1], deviceId: m[2], secret: m[3] } : null;
}
export function parseLoginCode(code) {
  const m = /^(gh[1-9]\d{0,14})\.([A-Za-z0-9_-]{32,80})$/.exec(typeof code === 'string' ? code : '');
  return m ? { accountId: m[1], secret: m[2] } : null;
}
/** The device token from a Sec-WebSocket-Protocol header ("tetherline-relay, rt.<token>"). */
export function tokenFromProtocols(header) {
  const p = String(header || '').split(',').map(s => s.trim()).find(s => s.startsWith('rt.'));
  return p ? p.slice(3) : '';
}

const GH_HEADERS = { Accept: 'application/vnd.github+json', 'User-Agent': 'tetherline-relay', 'X-GitHub-Api-Version': '2022-11-28' };

/** The GitHub user behind an access token the relay itself just obtained for its own OAuth app. Never stored. */
export async function githubUser(token, fetchFn = fetch) {
  if (typeof token !== 'string' || token.length < 10 || token.length > 400 || /[^\x21-\x7e]/.test(token)) throw httpError(400, 'Missing GitHub token');
  const r = await fetchFn('https://api.github.com/user', { headers: { ...GH_HEADERS, Authorization: `Bearer ${token}` } });
  if (r.status === 401 || r.status === 403) throw httpError(401, 'GitHub did not accept that sign-in. Try again.');
  if (!r.ok) throw httpError(502, `GitHub returned ${r.status}`);
  const u = await r.json().catch(() => null);
  if (!u || !Number.isSafeInteger(u.id) || u.id <= 0) throw httpError(502, 'Unexpected answer from GitHub');
  // Everything below ends up on phone screens: keep only well-formed values.
  const login = /^[A-Za-z0-9-]{1,39}$/.test(u.login) ? u.login : '';
  const avatar = typeof u.avatar_url === 'string' && /^https:\/\/avatars\.githubusercontent\.com\/[^\s"'<>\\]{1,300}$/.test(u.avatar_url) ? u.avatar_url : '';
  const name = String(u.name || login).replace(/[\x00-\x1f\x7f<>]/g, '').trim().slice(0, 100) || login;
  return { id: u.id, login, name, avatar };
}

export async function githubExchange(code, { clientId, clientSecret, redirectUri }, fetchFn = fetch) {
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(code)) throw httpError(400, 'GitHub sign-in failed');
  const r = await fetchFn('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'tetherline-relay' },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri }),
  });
  const j = await r.json().catch(() => ({}));
  if (!j || typeof j.access_token !== 'string') {
    // GitHub's error code (e.g. incorrect_client_credentials, bad_verification_code) is safe to show and
    // tells the user or the relay owner what to fix.
    const code = j && typeof j.error === 'string' && /^[a-z_]{1,60}$/.test(j.error) ? j.error : `http_${r.status}`;
    throw Object.assign(httpError(400, 'GitHub sign-in failed or expired. Try again.'), { reason: code });
  }
  return j.access_token;
}

const GH_DEVICE_PAGE = 'https://github.com/login/device';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const clampInt = (v, lo, hi, dflt) => { const n = Number(v); return Number.isFinite(n) ? Math.min(Math.max(Math.round(n), lo), hi) : dflt; };

/**
 * Starts GitHub's device flow for the relay's own OAuth app (computers sign in this way). Only the
 * user code and GitHub's fixed device page go back to the computer: never a URL GitHub sent us.
 */
export async function githubDeviceCode(clientId, fetchFn = fetch) {
  const r = await fetchFn('https://github.com/login/device/code', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'tetherline-relay' },
    body: JSON.stringify({ client_id: clientId, scope: '' }),
  });
  const j = await r.json().catch(() => null);
  if (!j || typeof j.device_code !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(j.device_code) || typeof j.user_code !== 'string' || !/^[A-Z0-9-]{4,16}$/.test(j.user_code)) {
    throw httpError(502, j && j.error === 'device_flow_disabled' ? 'Device sign-in is not enabled for this relay\'s GitHub app.' : 'GitHub did not start the sign-in. Try again.');
  }
  return { deviceCode: j.device_code, userCode: j.user_code, verificationUri: GH_DEVICE_PAGE, interval: clampInt(j.interval, 1, 60, 5), expiresIn: clampInt(j.expires_in, 60, 900, 900) };
}

/** One poll of the device flow: {token} once the user entered the code, {pending, interval?} before. */
export async function githubDevicePoll(deviceCode, clientId, fetchFn = fetch) {
  const r = await fetchFn('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'tetherline-relay' },
    body: JSON.stringify({ client_id: clientId, device_code: deviceCode, grant_type: DEVICE_GRANT }),
  });
  const j = await r.json().catch(() => ({})) || {};
  if (typeof j.access_token === 'string' && j.access_token) return { token: j.access_token };
  if (j.error === 'authorization_pending') return { pending: true };
  if (j.error === 'slow_down') return { pending: true, interval: clampInt(j.interval, 1, 60, 10) };
  if (j.error === 'expired_token' || j.error === 'token_expired') throw httpError(410, 'That sign-in code expired. Try again.');
  if (j.error === 'access_denied') throw httpError(403, 'GitHub sign-in was cancelled.');
  if (j.error === 'device_flow_disabled') throw httpError(503, 'Device sign-in is not enabled for this relay\'s GitHub app.');
  throw httpError(400, 'GitHub sign-in failed. Try again.');
}

/**
 * Revokes the OAuth token we just used, so the relay never leaves a live GitHub token behind
 * (it only needed it once, to learn who signed in). Best effort.
 */
export async function githubRevoke(token, { clientId, clientSecret }, fetchFn = fetch) {
  await fetchFn(`https://api.github.com/applications/${encodeURIComponent(clientId)}/token`, {
    method: 'DELETE',
    headers: { ...GH_HEADERS, 'Content-Type': 'application/json', Authorization: 'Basic ' + btoa(`${clientId}:${clientSecret}`) },
    body: JSON.stringify({ access_token: token }),
  });
}

export function httpError(status, message) { return Object.assign(new Error(message), { status }); }

const cleanName = n => String(n || '').replace(/[^\p{L}\p{N}\p{M} .\-()'’@_]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 60);

/** Validates what a device sends when it signs in. The public key must be a real P-256 point. */
export async function checkDevice({ kind, name, publicKey } = {}) {
  if (kind !== 'phone' && kind !== 'computer') throw httpError(400, 'Unknown device kind');
  if (typeof publicKey !== 'string' || !/^[A-Za-z0-9_-]{87}$/.test(publicKey)) throw httpError(400, 'Missing or invalid public key');
  try {
    const raw = b64u.dec(publicKey);
    if (raw.length !== 65 || raw[0] !== 4) throw new Error('not uncompressed');
    await crypto.subtle.importKey('raw', raw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  } catch { throw httpError(400, 'Missing or invalid public key'); }
  return { kind, publicKey, name: cleanName(name) || (kind === 'phone' ? 'Phone' : 'Computer') };
}

/** Per-connection budget: plenty for a person, too little to abuse the relay as a free pipe. */
export class Budget {
  constructor(msgs = 3000, bytes = 200 * 1024 * 1024, windowMs = 60000) { this.maxMsgs = msgs; this.maxBytes = bytes; this.windowMs = windowMs; this.start = Date.now(); this.msgs = 0; this.bytes = 0; }
  take(len) {
    const now = Date.now();
    if (now - this.start > this.windowMs) { this.start = now; this.msgs = 0; this.bytes = 0; }
    this.msgs++; this.bytes += len;
    return this.msgs <= this.maxMsgs && this.bytes <= this.maxBytes;
  }
}

/**
 * All state of one account. `store` is async key/value:
 *   {get(k), put(k, v), delete(k), take(k) (get + delete, atomically), list(prefix) -> [[k, v]]}
 * `net` lists this account's live sockets:
 *   {sockets(deviceId?) -> [{ws, deviceId}] (open ones only), send(ws, text), close(ws, code)}
 * Nothing here can reach another account: every lookup goes through this account's store/net.
 */
// ------------------------------------------------------------------ Web Push (wake offline phones)
// Pushes carry no payload at all: the phone shows a generic "Claude needs you" and opens the app,
// which fetches the details end-to-end encrypted as usual. So the relay never needs the phone's
// push encryption keys, and a push service learns nothing but "something happened".
// Each account has its own VAPID key pair, made on first use and kept in that account's storage.
/** Push services the relay will call. Anything else is refused, so the relay can't be aimed at other hosts. */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^(.+\.)?push\.apple\.com$/, /^(.+\.)?notify\.windows\.com$/];
export const PUSH_GAP_MS = 15000;     // at most one push per phone per 15 s
export const PUSH_SUBJECT = 'https://github.com/deep-zspace/tetherline';

export function pushEndpointOk(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 1024) return false;
  let u; try { u = new URL(endpoint); } catch { return false; }
  return u.protocol === 'https:' && !u.username && !u.password && (!u.port || u.port === '443') && PUSH_HOSTS.some(re => re.test(u.hostname));
}

/** VAPID JWT (RFC 8292): ES256 over {aud, exp, sub}. WebCrypto's ECDSA signature is already JOSE's r||s form. */
export async function vapidAuth(endpoint, jwk, publicKey, subject = PUSH_SUBJECT, now = Date.now()) {
  const enc = o => b64u.enc(te.encode(JSON.stringify(o)));
  const unsigned = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })}`;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(unsigned));
  return `vapid t=${unsigned}.${b64u.enc(sig)}, k=${publicKey}`;
}

export class Room {
  constructor(accountId, store, net, opts = {}) {
    if (!isAccountId(accountId)) throw httpError(400, 'Invalid account');
    this.accountId = accountId; this.store = store; this.net = net;
    this.maxDevices = opts.maxDevices || MAX_DEVICES;
    this.fetch = opts.fetch || ((u, i) => fetch(u, i));
    // Runtimes that make a Room per call (node.mjs) share push state across them; a Durable Object keeps its Room.
    this.shared = opts.shared || { lastPush: new Map(), vapid: new Map() };
  }

  // ---------------------------------------------------------------- Web Push
  vapid() {
    // One key per account, ever: concurrent first calls share one generation.
    const m = this.shared.vapid;
    if (!m.has(this.accountId)) m.set(this.accountId, this.makeVapid().catch(e => { m.delete(this.accountId); throw e; }));
    return m.get(this.accountId);
  }
  async makeVapid() {
    let v = await this.store.get('vapid');
    if (!v) {
      const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
      const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
      const raw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
      v = { jwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }, publicKey: b64u.enc(raw) };
      await this.store.put('vapid', v);
    }
    return v;
  }
  /** The account's application server key, for PushManager.subscribe(). */
  async pushKey() { return (await this.vapid()).publicKey; }
  async setPush(deviceId, endpoint) {
    const d = await this.store.get('device:' + deviceId);
    if (!d || d.kind !== 'phone') throw httpError(403, 'Only phones receive pushes');
    if (!pushEndpointOk(endpoint)) throw httpError(400, 'Unsupported push service');
    await this.store.put('push:' + deviceId, { endpoint, created: Date.now() });
    return true;
  }
  async clearPush(deviceId) { await this.store.delete('push:' + deviceId); return true; }

  /** A computer asked to wake its phones: an empty push to each subscribed phone that is offline right now. */
  async pushOffline(now = Date.now()) {
    const subs = await this.store.list('push:');
    if (!subs.length) return 0;
    const v = await this.vapid();
    let sent = 0;
    for (const [k, sub] of subs) {
      const id = k.slice(5);
      if (this.net.sockets(id).length) continue;             // online: it already got the message
      const last = this.shared.lastPush;
      if (now - (last.get(id) || 0) < PUSH_GAP_MS) continue;
      last.set(id, now);
      try {
        const res = await this.fetch(sub.endpoint, { method: 'POST', headers: { TTL: '3600', Urgency: 'high', Authorization: await vapidAuth(sub.endpoint, v.jwk, v.publicKey, PUSH_SUBJECT, now) } });
        if (res.status === 404 || res.status === 410) await this.store.delete(k);   // unsubscribed or expired
        else if (res.ok) sent++;
      } catch { /* the push service is unreachable: try next time */ }
    }
    return sent;
  }

  async account() { return (await this.store.get('account')) || null; }

  async setAccount(profile) {
    const prev = await this.account();
    const a = { id: this.accountId, githubId: profile.id, login: profile.login, name: profile.name, avatar: profile.avatar, created: prev ? prev.created : Date.now() };
    await this.store.put('account', a);
    return a;
  }

  /**
   * One-time code handed back to the browser after GitHub sign-in (exchanged for a device token).
   * 192 random bits; only its hash is stored. `challenge` (optional, PKCE S256) binds the code to
   * the app instance that started the sign-in, so an intercepted code is useless on its own.
   */
  async newLoginCode(challenge) {
    const now = Date.now();
    const live = [];
    for (const [k, v] of await this.store.list('code:')) {
      if (!v || !(v.expires > now)) await this.store.delete(k); else live.push([k, v]);
    }
    live.sort((a, b) => a[1].expires - b[1].expires);
    while (live.length >= MAX_LOGIN_CODES) await this.store.delete(live.shift()[0]);
    const secret = randomId(24);
    await this.store.put('code:' + await sha256(secret), { expires: now + LOGIN_CODE_TTL, challenge: typeof challenge === 'string' ? challenge : null });
    return `${this.accountId}.${secret}`;
  }

  /** Single use: the code is gone after the first attempt, right or wrong. */
  async redeemLoginCode(secret, verifier) {
    const c = await this.store.take('code:' + await sha256(String(secret)));
    if (!c || !(c.expires > Date.now())) return false;
    if (!c.challenge) return true;
    if (typeof verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
    return safeEqual(await sha256(verifier), c.challenge);
  }

  /**
   * Adds a signed-in device. It keeps an existing device id only with proof: `prevToken`, that
   * device's current token, for the same kind and public key. A public key alone proves nothing
   * (every device of the account sees every key in presence), so without the token this is always
   * a new device and nobody can take over another device's id.
   */
  async addDevice(info, prevToken) {
    const { kind, name, publicKey } = await checkDevice(info);
    let d = null;
    const prev = parseToken(prevToken);
    if (prev && prev.accountId === this.accountId) {
      const cur = await this.store.get('device:' + prev.deviceId);
      const ok = safeEqual(cur ? cur.secretHash : '', await sha256(prev.secret));
      if (cur && ok && cur.kind === kind && cur.publicKey === publicKey) d = cur;
    }
    const rotated = !!d;
    if (!d) {
      if ((await this.deviceRecords()).length >= this.maxDevices) throw httpError(409, `This account already has ${this.maxDevices} devices. Remove some first.`);
      d = { id: randomId(12), kind, publicKey, created: Date.now() };
    }
    d.name = name;
    const secret = randomId(32);           // 256 bits; only the hash is kept
    d.secretHash = await sha256(secret);
    d.lastSeen = Date.now();
    await this.store.put('device:' + d.id, d);
    // Sockets opened with the old token must not outlive it (4002: token replaced, reconnect).
    if (rotated) for (const s of this.net.sockets(d.id)) this.net.close(s.ws, 4002);
    await this.presence();
    return { device: this.publicDevice(d), token: `${this.accountId}.${d.id}.${secret}` };
  }

  /** The device behind a token, or null. Never returns the stored hash. */
  async authenticate(deviceId, secret) {
    if (!DEVICE_ID_RE.test(String(deviceId)) || typeof secret !== 'string') return null;
    const d = await this.store.get('device:' + deviceId);
    const ok = safeEqual(d ? d.secretHash : '', await sha256(secret));
    if (!d || !ok) return null;
    const { secretHash, ...rest } = d;
    return rest;
  }

  async deviceRecords() { return (await this.store.list('device:')).map(([, v]) => v); }

  async devices() { return (await this.deviceRecords()).map(d => this.publicDevice(d)).sort((a, b) => a.created - b.created); }

  publicDevice(d) {
    const online = this.net.sockets(d.id).length > 0;
    return { id: d.id, kind: d.kind, name: d.name, publicKey: d.publicKey, created: d.created, lastSeen: online ? Date.now() : d.lastSeen, online };
  }

  async removeDevice(id) {
    if (!DEVICE_ID_RE.test(String(id))) return false;
    const d = await this.store.get('device:' + id);
    if (!d) return false;
    await this.store.delete('device:' + id);
    await this.store.delete('push:' + id);
    for (const s of this.net.sockets(id)) this.net.close(s.ws, 4001);
    await this.presence();
    return true;
  }

  async touch(deviceId) {
    const d = await this.store.get('device:' + deviceId);
    if (d) { d.lastSeen = Date.now(); await this.store.put('device:' + deviceId, d); }
  }

  async onOpen(deviceId) { await this.touch(deviceId); await this.presence(); }
  async onClose(deviceId) { await this.touch(deviceId); await this.presence(); }

  /** Forward an (encrypted) frame to another device of this account. Anything malformed is dropped. */
  async onMessage(deviceId, ws, text) {
    if (typeof text !== 'string' || text.length > MAX_FRAME) return;
    let m; try { m = JSON.parse(text); } catch { return; }
    if (!m || typeof m !== 'object' || Array.isArray(m)) return;
    if (m.t === 'ping') { this.net.send(ws, '{"t":"pong"}'); return; }
    if (m.t === 'push') {
      // Only a computer wakes phones (it has something waiting for them). The push carries nothing.
      const d = await this.store.get('device:' + deviceId);
      if (d && d.kind === 'computer') await this.pushOffline();
      return;
    }
    if (m.t !== 'msg' || typeof m.to !== 'string' || !DEVICE_ID_RE.test(m.to) || typeof m.data !== 'string' || m.to === deviceId) return;
    const targets = this.net.sockets(m.to);
    if (!targets.length) { this.net.send(ws, JSON.stringify({ t: 'offline', to: m.to })); return; }
    const out = JSON.stringify({ t: 'msg', from: deviceId, data: m.data });
    for (const s of targets) this.net.send(s.ws, out);
  }

  async presence() {
    const devices = await this.devices();
    const out = JSON.stringify({ t: 'presence', devices });
    for (const s of this.net.sockets()) this.net.send(s.ws, out);
  }
}

// ------------------------------------------------------------------ HTTP routes (shared)
// CORS is open on purpose: auth is a bearer token, never a cookie, so other origins gain nothing.
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS', 'Access-Control-Max-Age': '600' };
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Strict-Transport-Security': 'max-age=31536000' };
export const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...CORS, ...SEC } });
const html = (status, body) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'", ...SEC } });
// Response.redirect() gives immutable headers without our security headers; build it by hand.
const redirect = location => new Response(null, { status: 302, headers: { Location: location, ...SEC } });
export const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * The relay's HTTP API.
 *   ctx = { config, room(accountId) -> Room-like (async methods), fetch, ip(request),
 *           limit(key) -> bool (counts a hit), blocked(key) -> bool (peeks), waitUntil?(promise) }
 * WebSocket upgrades (/ws) are handled by each runtime adapter.
 */
export async function routeHttp(request, ctx) {
  const url = new URL(request.url);
  const p = url.pathname;
  const cfg = ctx.config;
  const ip = ctx.ip(request);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...CORS, ...SEC } });
  try {
    if ((p === '/' || p === '/api/info') && request.method === 'GET') {
      return json(200, { app: 'tetherline-relay', version: VERSION, github: githubReady(cfg), pkce: true, deviceFlow: true, push: true });
    }

    // 1. Phone / web app: "Sign in with GitHub" (OAuth web flow).
    if (p === '/auth/github' && request.method === 'GET') {
      if (!githubReady(cfg)) return json(503, { error: 'GitHub sign-in is not configured on this relay' });
      const ret = url.searchParams.get('return') || '';
      if (!allowedReturn(ret, cfg.returnUrls)) return json(400, { error: 'That return address is not allowed' });
      const challenge = url.searchParams.get('challenge');
      if (challenge !== null && !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return json(400, { error: 'Invalid challenge' });
      // App links (tetherline://…) can be claimed by any installed app, so their codes must be
      // bound to the app instance that asked (PKCE); only https returns may skip it.
      if (!challenge && !/^https:\/\//.test(ret)) return json(400, { error: 'This return address needs a PKCE challenge' });
      const state = await signState(cfg.stateSecret, challenge ? { ret, ch: challenge } : { ret });
      const gh = new URL('https://github.com/login/oauth/authorize');
      gh.searchParams.set('client_id', cfg.githubClientId);
      gh.searchParams.set('redirect_uri', `${cfg.publicUrl}/auth/github/callback`);
      gh.searchParams.set('scope', '');    // no scopes: public profile only
      gh.searchParams.set('state', state);
      gh.searchParams.set('allow_signup', 'true');
      return redirect(gh.toString());
    }
    if (p === '/auth/github/callback' && request.method === 'GET') {
      return await githubCallback(url, ctx);
    }

    // 2. Exchange the one-time login code for this phone's device token.
    if (p === '/api/login' && request.method === 'POST') {
      if (!ctx.limit('login:' + ip)) return json(429, { error: 'Too many attempts. Wait a minute.' });
      const b = await body(request);
      const lc = parseLoginCode(b.code);
      if (!lc) return json(400, { error: 'Invalid sign-in code' });
      const dev = await checkDevice({ kind: 'phone', name: b.name, publicKey: b.publicKey });   // before the code is spent
      const room = ctx.room(lc.accountId);
      if (!(await room.redeemLoginCode(lc.secret, b.verifier))) return json(401, { error: 'That sign-in expired. Try again.' });
      const r = await room.addDevice(dev);
      return json(200, { ...r, account: publicAccount(await room.account()) });
    }

    // 3. Computers (VS Code): GitHub device flow with the relay's own OAuth app. Only tokens the
    //    relay obtains itself count; a GitHub token from any other app (or a PAT) is never accepted.
    if (p === '/api/login/device' && request.method === 'POST') {
      if (!githubReady(cfg)) return json(503, { error: 'GitHub sign-in is not configured on this relay' });
      if (!ctx.limit('login:' + ip)) return json(429, { error: 'Too many attempts. Wait a minute.' });
      const d = await githubDeviceCode(cfg.githubClientId, ctx.fetch);
      // The device code goes back signed, so the relay needs no storage and only polls codes it issued.
      const handle = await signState(cfg.stateSecret, { typ: 'device', dc: d.deviceCode }, d.expiresIn * 1000);
      return json(200, { handle, userCode: d.userCode, verificationUri: d.verificationUri, interval: d.interval, expiresIn: d.expiresIn });
    }
    if (p === '/api/login/device/poll' && request.method === 'POST') {
      if (!githubReady(cfg)) return json(503, { error: 'GitHub sign-in is not configured on this relay' });
      if (!ctx.limit('poll:' + ip)) return json(429, { error: 'Too many attempts. Wait a minute.' });
      const b = await body(request);
      const st = await verifyState(cfg.stateSecret, b.handle);
      if (!st || st.typ !== 'device' || typeof st.dc !== 'string') return json(410, { error: 'That sign-in expired. Try again.' });
      const dev = await checkDevice({ kind: 'computer', name: b.name, publicKey: b.publicKey });
      const res = await githubDevicePoll(st.dc, cfg.githubClientId, ctx.fetch);
      if (res.pending) return json(202, res.interval ? { pending: true, interval: res.interval } : { pending: true });
      const gh = { clientId: cfg.githubClientId, clientSecret: cfg.githubClientSecret };
      let user;
      try { user = await githubUser(res.token, ctx.fetch); }
      finally {
        const revoke = githubRevoke(res.token, gh, ctx.fetch).catch(() => {});
        if (ctx.waitUntil) ctx.waitUntil(revoke); else await revoke;
      }
      const room = ctx.room('gh' + user.id);
      await room.setAccount(user);
      const r = await room.addDevice(dev, typeof b.token === 'string' ? b.token : undefined);
      return json(200, { ...r, account: publicAccount(await room.account()) });
    }
    if (p === '/api/login/github-token') return json(410, { error: 'This relay no longer accepts GitHub tokens from VS Code. Update Tetherline and sign in again.' });

    // 4. Authenticated device API.
    if (p.startsWith('/api/')) {
      if (ctx.blocked && ctx.blocked('fail:' + ip)) return json(429, { error: 'Too many attempts. Wait a few minutes.' });
      const auth = request.headers.get('authorization') || '';
      const t = parseToken(auth.startsWith('Bearer ') ? auth.slice(7).trim() : '');
      const room = t && ctx.room(t.accountId);
      const me = room && await room.authenticate(t.deviceId, t.secret);
      if (!me) { ctx.limit('fail:' + ip); return json(401, { error: 'Signed out' }); }
      if (p === '/api/me' && request.method === 'GET') return json(200, { id: me.id, kind: me.kind, name: me.name, account: publicAccount(await room.account()) });
      if (p === '/api/devices' && request.method === 'GET') return json(200, { devices: await room.devices(), you: me.id });
      if (p === '/api/devices/self' && request.method === 'DELETE') return json(200, { ok: await room.removeDevice(me.id) });
      if (p === '/api/push/key' && request.method === 'GET') return json(200, { key: await room.pushKey() });
      if (p === '/api/push' && request.method === 'POST') { const b = await body(request); return json(200, { ok: await room.setPush(me.id, b.endpoint) }); }
      if (p === '/api/push' && request.method === 'DELETE') return json(200, { ok: await room.clearPush(me.id) });
      const dm = /^\/api\/devices\/([A-Za-z0-9_-]{8,40})$/.exec(p);
      if (dm && request.method === 'DELETE') {
        // Any device may remove itself; removing another one takes a computer (phones never manage the account).
        if (dm[1] !== me.id && me.kind !== 'computer') return json(403, { error: 'Only a computer can remove other devices' });
        return json(200, { ok: await room.removeDevice(dm[1]) });
      }
    }
    return json(404, { error: 'Not found' });
  } catch (e) {
    return json(e.status || 500, { error: e.status ? e.message : 'Relay error' });
  }
}

function githubReady(cfg) { return !!(cfg.githubClientId && cfg.githubClientSecret && cfg.stateSecret && cfg.stateSecret.length >= MIN_STATE_SECRET && cfg.publicUrl); }

// The browser lands here, so every answer is a small HTML page (never JSON, never a stack trace).
async function githubCallback(url, ctx) {
  const cfg = ctx.config;
  if (!githubReady(cfg)) return html(503, page('Sign-in unavailable', 'GitHub sign-in is not configured on this relay.'));
  const st = await verifyState(cfg.stateSecret, url.searchParams.get('state'));
  if (!st || !allowedReturn(st.ret, cfg.returnUrls)) return html(400, page('Sign-in expired', 'Go back to Tetherline and try again.'));
  if (url.searchParams.get('error')) return html(400, page('Sign-in cancelled', 'Go back to Tetherline and try again.'));
  const gh = { clientId: cfg.githubClientId, clientSecret: cfg.githubClientSecret, redirectUri: `${cfg.publicUrl}/auth/github/callback` };
  let user;
  try {
    const token = await githubExchange(url.searchParams.get('code'), gh, ctx.fetch);
    try { user = await githubUser(token, ctx.fetch); }
    finally {
      const revoke = githubRevoke(token, gh, ctx.fetch).catch(() => {});
      if (ctx.waitUntil) ctx.waitUntil(revoke); else await revoke;
    }
  } catch (e) {
    const reason = e.reason || (e.status ? `profile_${e.status}` : 'relay_error');
    return html(e.status && e.status < 500 ? 400 : 502, page('Sign-in failed', `GitHub did not complete the sign-in. Go back to Tetherline and try again.<br><small style="opacity:.6">Reason: ${esc(reason)}</small>`));
  }
  const room = ctx.room('gh' + user.id);
  await room.setAccount(user);
  const code = await room.newLoginCode(typeof st.ch === 'string' ? st.ch : undefined);
  // The code travels in the fragment: browsers never send it to any server or in a Referer.
  const back = `${st.ret}#relay_login=${encodeURIComponent(code)}&relay=${encodeURIComponent(cfg.publicUrl)}`;
  if (/^https:\/\//.test(st.ret) || /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(st.ret)) return redirect(back);
  // App deep links: browsers may need a tap to leave the page for an app.
  return html(200, page(`Signed in as @${esc(user.login)}`, `<a href="${esc(back)}" style="display:inline-block;padding:12px 22px;border-radius:12px;background:#f9bb1f;color:#1d1503;font-weight:600;text-decoration:none">Open Tetherline</a>`, back));
}

function publicAccount(a) { return a ? { login: a.login, name: a.name, avatar: a.avatar } : null; }

async function body(request) {
  const text = await request.text();
  if (text.length > 16384) throw httpError(413, 'Too large');
  let j;
  try { j = JSON.parse(text || '{}'); } catch { throw httpError(400, 'Invalid JSON'); }
  return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
}

/** `title` and `inner` must already be escaped HTML; `redirect` is escaped here. */
function page(title, inner, redirectTo) {
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${redirectTo ? `<meta http-equiv="refresh" content="0;url=${esc(redirectTo)}">` : ''}<title>Tetherline</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0b120f;color:#e9f3ee;font:16px/1.5 system-ui,sans-serif;text-align:center"><div style="padding:24px"><h1 style="font-size:22px;font-weight:600">${title}</h1><p>${inner}</p></div></body>`;
}

/** Fixed-window limiter (per process / per isolate; good enough to blunt abuse). */
export class Limiter {
  constructor(max, windowMs) { this.max = max; this.windowMs = windowMs; this.hits = new Map(); }
  #get(key, create) {
    const now = Date.now();
    let h = this.hits.get(key);
    if (h && now - h.start > this.windowMs) { this.hits.delete(key); h = null; }
    if (!h && create) {
      if (this.hits.size >= 10000) for (const [k, v] of this.hits) if (now - v.start > this.windowMs) this.hits.delete(k);
      h = { start: now, n: 0 }; this.hits.set(key, h);
    }
    return h;
  }
  hit(key) { return ++this.#get(key, true).n <= this.max; }
  blocked(key) { const h = this.#get(key, false); return !!h && h.n >= this.max; }
}

/** Reads relay settings from environment variables (Node) or Worker bindings. */
export function loadConfig(env) {
  const publicUrl = String(env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  return {
    publicUrl,
    githubClientId: String(env.GITHUB_CLIENT_ID || '').trim(),
    githubClientSecret: String(env.GITHUB_CLIENT_SECRET || '').trim(),
    stateSecret: String(env.STATE_SECRET || ''),
    returnUrls: parseReturnUrls(env.RETURN_URLS || 'https://deep-zspace.github.io/tetherline/,tetherline://auth'),
    maxDevices: Math.min(Math.max(parseInt(env.MAX_DEVICES, 10) || MAX_DEVICES, 1), 500),
    loginPerMinute: Math.min(Math.max(parseInt(env.LOGIN_PER_MINUTE, 10) || 20, 1), 1000),
  };
}

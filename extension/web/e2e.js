/* Tetherline end-to-end encryption between a phone and a computer, over the relay.
 * One file for both sides: the web app loads it with <script>, the bridge with require().
 *
 *  - Every device has an ECDH P-256 key pair. The relay only routes ciphertext.
 *  - Each phone/computer pair derives an AES-GCM-256 key: HKDF-SHA256 over the ECDH secret,
 *    salt "tetherline-e2e-v1", info = the two device ids sorted and joined with ":".
 *  - Each frame: base64url(iv[12] || ciphertext), AAD = "<from>><to>" (binds routing).
 *  - Sessions stop replays: the phone opens with a random session id, the computer answers
 *    with a fresh nonce, and every later frame (welcomes included) carries both plus a strictly
 *    increasing counter. A frame the relay recorded earlier can never be accepted again.
 *  - Safety code: 12 characters (60 bits, Crockford base32, e.g. "K7QF-9XWM-H3RD") derived from
 *    both public keys and two fresh nonces exchanged with commit/reveal (sasCode). Both screens
 *    show it during approval; if they match, nobody (the relay included) is in the middle.
 */
(function (root) {
  'use strict';
  const subtle = (root.crypto || {}).subtle;
  const te = new TextEncoder(), td = new TextDecoder();
  const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

  const b64u = {
    enc(buf) {
      const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    },
    dec(str) {
      const s = atob(String(str).replace(/-/g, '+').replace(/_/g, '/'));
      const out = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
      return out;
    },
  };
  const randomId = (n = 16) => b64u.enc(root.crypto.getRandomValues(new Uint8Array(n)));

  function available() { return !!(subtle && subtle.deriveKey); }

  /** New key pair. `extractable` only for the bridge (it stores the JWK in a 0600 file). */
  async function generateKeyPair(extractable) {
    const kp = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, !!extractable, ['deriveBits']);
    return { privateKey: kp.privateKey, publicKey: b64u.enc(await subtle.exportKey('raw', kp.publicKey)) };
  }
  async function exportPrivate(privateKey) { return subtle.exportKey('jwk', privateKey); }
  async function importPrivate(jwk) { return subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']); }

  async function deriveKey(myPrivate, theirPublicB64, myId, theirId) {
    const theirs = await subtle.importKey('raw', b64u.dec(theirPublicB64), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const bits = await subtle.deriveBits({ name: 'ECDH', public: theirs }, myPrivate, 256);
    const hk = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    return subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: te.encode('tetherline-e2e-v1'), info: te.encode([myId, theirId].sort().join(':')) },
      hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  async function seal(key, from, to, obj) {
    const iv = root.crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(from + '>' + to) }, key, te.encode(JSON.stringify(obj))));
    const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
    return b64u.enc(out);
  }
  /** Returns the decrypted object, or null if it was tampered with or not meant for us. */
  async function open(key, from, to, data) {
    try {
      const raw = b64u.dec(data);
      if (raw.length < 29) return null;
      const pt = await subtle.decrypt({ name: 'AES-GCM', iv: raw.subarray(0, 12), additionalData: te.encode(from + '>' + to) }, key, raw.subarray(12));
      return JSON.parse(td.decode(pt));
    } catch { return null; }
  }

  /** 60-bit safety code from both public keys: "XXXX-XXXX-XXXX". Same on both devices.
   *  Static keys only: a relay that picks both keys can search for a collision (~2^30 work), so
   *  approvals use sasCode() below, which adds commit/reveal nonces. Kept for compatibility. */
  async function safetyCode(pubA, pubB) {
    return codeFromHash(await subtle.digest('SHA-256', te.encode('tetherline-safety-v1|' + [pubA, pubB].sort().join('|'))));
  }

  /** Commitment to a nonce: base64url(SHA-256("tetherline-commit-v1|" + nonce)), 43 characters. */
  async function commit(nonce) {
    return b64u.enc(await subtle.digest('SHA-256', te.encode('tetherline-commit-v1|' + String(nonce))));
  }

  /**
   * Safety code for one approval (short authentication string with commit/reveal):
   *   computer -> phone: commit(computerNonce)   phone -> computer: phoneNonce   computer -> phone: computerNonce
   * The phone checks the reveal against the commitment, then both compute this code. Whoever sits in
   * the middle has to fix its nonce on each side before it learns the other side's, so each attempt
   * is a single blind guess (1 in 2^60) instead of an offline collision search over keys.
   */
  async function sasCode(phonePub, computerPub, phoneNonce, computerNonce) {
    const parts = ['tetherline-sas-v1', phonePub, computerPub, phoneNonce, computerNonce].map(String);
    return codeFromHash(await subtle.digest('SHA-256', te.encode(parts.join('|'))));
  }

  function codeFromHash(digest) {
    const h = new Uint8Array(digest);
    let bits = 0n;
    for (let i = 0; i < 8; i++) bits = (bits << 8n) | BigInt(h[i]);
    bits >>= 4n;   // keep 60 bits
    let s = '';
    for (let i = 11; i >= 0; i--) s += CROCKFORD[Number((bits >> BigInt(i * 5)) & 31n)];
    return s.slice(0, 4) + '-' + s.slice(4, 8) + '-' + s.slice(8);
  }

  /**
   * One encrypted, replay-protected conversation between a phone and a computer.
   *   phone:    const ch = new Channel({ role: 'phone', ... }); send(await ch.hello({ name }))
   *   computer: const ch = new Channel({ role: 'computer', ... }); on hello -> send(await ch.welcome(status, extra))
   *   both:     send(await ch.seal(payload));  const msg = await ch.open(data)  // -> {type, ...} or {type:'data', m}
   * `send` is up to the caller (the relay socket); data strings go in {t:'msg', to, data}.
   */
  class Channel {
    constructor({ role, myId, theirId, key }) {
      this.role = role; this.myId = myId; this.theirId = theirId; this.key = key;
      this.sid = null; this.cn = null; this.out = 0; this.inn = 0;
    }
    /** Phone: start a new session (call again after every reconnect). */
    async hello(info) {
      this.sid = randomId(16); this.cn = null; this.out = 0; this.inn = 0;
      return seal(this.key, this.myId, this.theirId, { type: 'hello', sid: this.sid, info: info || {} });
    }
    /** Computer: accept a hello with a fresh nonce; the session restarts from zero. */
    async welcome(status, extra) {
      if (!this.sid) throw new Error('no hello');
      if (!this.cn) this.cn = randomId(16);
      // Welcomes take a counter from the same sequence as data frames, so a welcome recorded
      // earlier in this session ('pending', 'approved', 'denied') can't be replayed or reordered.
      // Protocol fields go last: `extra` can never overwrite them.
      return seal(this.key, this.myId, this.theirId, Object.assign({}, extra || {}, { type: 'welcome', sid: this.sid, cn: this.cn, n: ++this.out, status }));
    }
    get ready() { return !!(this.sid && this.cn); }
    async seal(m) {
      if (!this.ready) throw new Error('session not ready');
      return seal(this.key, this.myId, this.theirId, { type: 'data', sid: this.sid, cn: this.cn, n: ++this.out, m });
    }
    /** Decrypts and checks a frame. Returns {type:'hello'|'welcome'|'data', ...} or null to drop it. */
    async open(data) {
      const f = await open(this.key, this.theirId, this.myId, data);
      if (!f || typeof f !== 'object' || typeof f.sid !== 'string') return null;
      if (f.type === 'hello' && this.role === 'computer') {
        // A new session from the phone: forget the old one (its frames stop being accepted).
        this.sid = f.sid; this.cn = null; this.out = 0; this.inn = 0;
        return f;
      }
      if (f.type === 'welcome' && this.role === 'phone') {
        if (f.sid !== this.sid || typeof f.cn !== 'string' || !Number.isSafeInteger(f.n) || f.n < 1) return null;
        // One computer nonce per session. The computer only picks a new one when it sees our hello
        // again, which never happens legitimately (every retry is a fresh hello with a new sid), only
        // when the relay replays it. Accepting the switch would let the relay replay that older
        // session's frames to us, so it is refused; the next hello starts cleanly.
        if (this.cn && (f.cn !== this.cn || f.n <= this.inn)) return null;
        this.cn = f.cn; this.inn = f.n;
        return f;
      }
      if (f.type === 'data') {
        if (!this.ready || f.sid !== this.sid || f.cn !== this.cn || !Number.isSafeInteger(f.n) || f.n <= this.inn) return null;
        this.inn = f.n;
        return f;
      }
      return null;
    }
  }

  /** Normalizes a typed code: uppercase, Crockford look-alikes fixed (O→0, I/L→1), separators dropped. */
  function normalizeCode(s) { return String(s || '').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, ''); }
  /** Random code from the Crockford alphabet, grouped by 4 ("XXXX-XXXX"). */
  function randomCode(len) {
    const bytes = root.crypto.getRandomValues(new Uint8Array(len));
    let s = '';
    for (let i = 0; i < len; i++) s += CROCKFORD[bytes[i] & 31];
    return s.replace(/(.{4})(?=.)/g, '$1-');
  }

  const api = { available, generateKeyPair, exportPrivate, importPrivate, deriveKey, seal, open, safetyCode, commit, sasCode, Channel, normalizeCode, randomCode, b64u, randomId, CROCKFORD };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TetherlineE2E = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

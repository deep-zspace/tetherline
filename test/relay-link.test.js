'use strict';
// RelayLink (computer side of the relay) against a tiny in-test relay, with phones simulated
// here using the same e2e.js the web app uses. No network beyond 127.0.0.1.
// Run: node --test test/relay-link.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-relay-'));
process.env.TETHERLINE_HOME = HOME;

const E2E = require('../extension/web/e2e.js');
const WS = require('../extension/bridge/ws');
const { RelayLink, normalizeUrl } = require('../extension/bridge/relay-link');
const { MediaStore } = require('../extension/bridge/media');

// The fake relay's device flow: this user code is "entered on GitHub" (polls succeed), others are refused.
const GOOD_CODE = 'WDJB-MJHT';
let nextUserCode = GOOD_CODE;

test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

async function waitFor(fn, ms = 4000, what = 'condition') {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting for ' + what);
    await new Promise(r => setTimeout(r, 10));
  }
}

// ------------------------------------------------------------------ fake relay
async function fakeRelay() {
  const R = {
    computer: null,        // { id, publicKey, name, token }
    conn: null,            // the computer's socket
    phones: new Map(),     // id -> FakePhone
    validTokens: new Set(),
    deleted: [], requests: [], handles: new Map(), polledTokens: [],
    presence() {
      if (!R.conn) return;
      const devices = [];
      if (R.computer) devices.push({ id: R.computer.id, kind: 'computer', name: R.computer.name, publicKey: R.computer.publicKey, online: true });
      for (const p of R.phones.values()) devices.push({ id: p.id, kind: 'phone', name: p.name, publicKey: p.publicKey, online: p.online });
      R.conn.send(JSON.stringify({ t: 'presence', devices }));
    },
    fromPhone(phone, data) { if (R.conn) R.conn.send(JSON.stringify({ t: 'msg', from: phone.id, data })); },
  };
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => body += d);
    req.on('end', () => {
      R.requests.push({ method: req.method, url: req.url, auth: req.headers.authorization || '' });
      const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');
      if (req.url === '/api/login/device' && req.method === 'POST') {
        const handle = 'h-' + crypto.randomBytes(8).toString('hex');
        R.handles.set(handle, { code: nextUserCode, polls: 0 });
        return send(200, { handle, userCode: nextUserCode, verificationUri: R.verificationUri || 'https://github.com/login/device', interval: 5, expiresIn: 900 });
      }
      if (req.url === '/api/login/device/poll' && req.method === 'POST') {
        const b = JSON.parse(body);
        const h = R.handles.get(b.handle);
        if (!h) return send(410, { error: 'That sign-in expired. Try again.' });
        if (h.code !== GOOD_CODE) return send(403, { error: 'GitHub sign-in was cancelled.' });
        if (++h.polls < 2) return send(202, { pending: true });   // the user is still typing the code
        if (b.kind !== 'computer') return send(400, { error: 'kind' });
        R.polledTokens.push(b.token || null);
        // Same rule as the real relay: the id is kept only with the device's current token.
        const keep = R.computer && R.computer.publicKey === b.publicKey && b.token === R.computer.token && R.validTokens.has(b.token);
        const id = keep ? R.computer.id : 'comp' + crypto.randomBytes(6).toString('hex');
        const token = `gh4242.${id}.${crypto.randomBytes(24).toString('base64url')}`;
        R.computer = { id, publicKey: b.publicKey, name: b.name, token };
        R.validTokens.add(token);
        return send(200, { device: { id, kind: 'computer', name: b.name, publicKey: b.publicKey }, token, account: { login: 'octocat', name: 'Octo Cat', avatar: 'https://avatars.example/1' } });
      }
      if (!R.validTokens.has(bearer)) return send(401, { error: 'Signed out' });
      if (req.url === '/api/me' && req.method === 'GET') return send(200, { id: R.computer.id });
      if (req.url === '/api/devices/self' && req.method === 'DELETE') { R.deleted.push(bearer); R.validTokens.delete(bearer); return send(200, { ok: true }); }
      send(404, { error: 'Not found' });
    });
  });
  srv.on('upgrade', (req, socket) => {
    const protos = String(req.headers['sec-websocket-protocol'] || '').split(',').map(s => s.trim());
    const tok = (protos.find(p => p.startsWith('rt.')) || '').slice(3);
    R.lastUpgradeUrl = req.url;
    if (req.url !== '/ws' || !R.validTokens.has(tok)) return WS.reject(socket, 401);
    const ws = WS.accept(req, socket, 'tetherline-relay');
    R.conn = ws;
    ws.onmessage = text => {
      const m = JSON.parse(text);
      if (m.t === 'ping') return ws.send('{"t":"pong"}');
      if (m.t === 'msg') {
        const p = R.phones.get(m.to);
        if (!p || !p.online) return ws.send(JSON.stringify({ t: 'offline', to: m.to }));
        p.receive(m.data);
      }
    };
    ws.onclose = () => { if (R.conn === ws) R.conn = null; };
    R.presence();
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  R.url = `http://127.0.0.1:${srv.address().port}`;
  R.close = () => new Promise(r => { if (R.conn) R.conn.close(1001); srv.close(() => r()); srv.closeAllConnections(); });
  return R;
}

class FakePhone {
  static async create(relay, id, name) {
    const p = new FakePhone(); p.relay = relay; p.id = id; p.name = name; p.online = true; p.got = []; p.raw = []; p.q = Promise.resolve(); p.autoSas = true;
    const kp = await E2E.generateKeyPair(false);
    p.priv = kp.privateKey; p.publicKey = kp.publicKey;
    relay.phones.set(id, p);
    return p;
  }
  async newKey() { const kp = await E2E.generateKeyPair(false); this.priv = kp.privateKey; this.publicKey = kp.publicKey; this.ch = null; }
  async channel() {
    if (!this.ch) {
      const c = this.relay.computer;
      this.ch = new E2E.Channel({ role: 'phone', myId: this.id, theirId: c.id, key: await E2E.deriveKey(this.priv, c.publicKey, this.id, c.id) });
    }
    return this.ch;
  }
  receive(data) {
    this.raw.push(data);
    this.q = this.q.then(async () => {
      const ch = await this.channel();
      const f = await ch.open(data);
      if (!f) return;
      this.got.push(f);
      // The safety code exchange, the way app.js runs it: answer a commitment with our nonce once
      // per session, then check the reveal against the commitment and compute the code.
      if (f.type === 'welcome' && f.status === 'pending' && typeof f.commit === 'string' && this.autoSas && !this.sas) {
        this.sas = { commit: f.commit, nonce: E2E.randomId(16) };
        this.relay.fromPhone(this, await ch.seal({ op: 'sas', nonce: this.sas.nonce }));
      } else if (f.type === 'welcome' && f.status === 'pending' && typeof f.nonce === 'string' && this.sas) {
        this.revealOk = (await E2E.commit(f.nonce)) === this.sas.commit;
        this.code = await E2E.sasCode(this.publicKey, this.relay.computer.publicKey, this.sas.nonce, f.nonce);
      }
    });
  }
  async hello() { this.sas = null; this.code = null; this.relay.fromPhone(this, await (await this.channel()).hello({ name: this.name, login: 'octocat' })); }
  async send(m) { const d = await (await this.channel()).seal(m); this.relay.fromPhone(this, d); return d; }
  welcomes() { return this.got.filter(f => f.type === 'welcome'); }
  lastWelcome() { const w = this.welcomes(); return w[w.length - 1]; }
  events(e) { return this.got.filter(f => f.type === 'data' && f.m && f.m.e === e).map(f => f.m.d); }
}

function stubBridge() {
  const b = {
    clients: new Set(), msgs: [], media: new MediaStore(),
    addClient(c, who) { c.who = who; b.clients.add(c); c.push('hello', { clientId: 'x', transport: c.transport }); },
    removeClient(c) { b.clients.delete(c); },
    async onWsMessage(c, who, text) {
      const m = JSON.parse(text);
      b.msgs.push({ who, m });
      if (m.op === 'req') c.push('res', { id: m.id, status: 200, body: { path: m.path } });
    },
  };
  return b;
}

let homeN = 0;
async function setup(t, opts = {}) {
  const relay = await fakeRelay();
  const home = path.join(HOME, 'h' + (++homeN));
  const bridge = opts.bridge || stubBridge();
  const logs = [];
  const clock = { t: Date.now() };
  const link = new RelayLink({ bridge, home, log: m => logs.push(m), now: () => clock.t, devicePollMs: 5 });
  const events = { approval: [], ended: [], signedOut: [] };
  link.on('approval', a => events.approval.push(a));
  link.on('approval-ended', a => events.ended.push(a));
  link.on('signed-out', a => events.signedOut.push(a));
  t.after(async () => { link.close(); await relay.close(); });
  const codes = [];
  await link.signIn({ url: relay.url, name: 'Test box', onCode: c => codes.push(c) });
  assert.deepEqual(codes.map(c => [c.userCode, c.verificationUri]), [[GOOD_CODE, 'https://github.com/login/device']]);
  await waitFor(() => link.connected, 4000, 'relay connection');
  return { relay, link, bridge, logs, events, clock, home };
}

/** A phone that has been approved (and is connected) on this link. */
async function approvedPhone(env, id = 'phoneAAAA1', name = 'Pixel 8') {
  const phone = await FakePhone.create(env.relay, id, name);
  env.relay.presence();
  await waitFor(() => env.link.phones.has(id), 2000, 'presence');
  await phone.hello();
  const req = await waitFor(() => env.events.approval.find(a => a.phoneId === id), 2000, 'approval request');
  assert.ok(env.link.approve(id, req.requestId));
  await waitFor(() => phone.lastWelcome() && phone.lastWelcome().status === 'approved', 2000, 'approved welcome');
  return phone;
}

// ------------------------------------------------------------------ tests
test('relay url: https anywhere, http only on loopback, no credentials or query', () => {
  assert.equal(normalizeUrl('https://relay.example.com/'), 'https://relay.example.com');
  assert.equal(normalizeUrl('https://relay.example.com/tl/'), 'https://relay.example.com/tl');
  assert.equal(normalizeUrl('http://127.0.0.1:8787'), 'http://127.0.0.1:8787');
  assert.equal(normalizeUrl('http://relay.example.com'), null);
  assert.equal(normalizeUrl('https://user:pw@relay.example.com'), null);
  assert.equal(normalizeUrl('https://relay.example.com/?token=x'), null);
  assert.equal(normalizeUrl('javascript:alert(1)'), null);
  assert.equal(normalizeUrl(''), null);
});

test('sign in: state file is 0600, token never in URLs or logs, GitHub token not stored', async t => {
  const { relay, link, logs, home } = await setup(t);
  const file = path.join(home, 'relay.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.token, relay.computer.token);
  assert.equal(saved.deviceId, relay.computer.id);
  assert.equal(saved.account.login, 'octocat');
  assert.equal(saved.key.publicKey, relay.computer.publicKey);
  assert.ok(saved.key.privateJwk.d);
  assert.equal(relay.lastUpgradeUrl, '/ws');
  for (const r of relay.requests) assert.ok(!r.url.includes(saved.token.split('.')[2]));
  for (const l of logs) assert.ok(!l.includes(saved.token));
  // A first sign-in has no token to prove an existing device id with.
  assert.deepEqual(relay.polledTokens, [null]);
  const st = link.status();
  assert.deepEqual([st.signedIn, st.connected, st.login], [true, true, 'octocat']);
  // A new link on the same home picks the sign-in up again.
  const again = new RelayLink({ bridge: stubBridge(), home, log() {} });
  assert.equal(again.signedIn, true);
  assert.equal(again.status().deviceId, relay.computer.id);
});

test('sign in: a refused device code, a foreign verification page, cancelling or a non-https relay fail cleanly', async t => {
  const relay = await fakeRelay();
  t.after(() => { nextUserCode = GOOD_CODE; relay.close(); });
  const link = new RelayLink({ bridge: stubBridge(), home: path.join(HOME, 'bad'), log() {}, devicePollMs: 5 });
  nextUserCode = 'NOPE-NOPE';
  await assert.rejects(link.signIn({ url: relay.url, name: 'x' }), /cancelled/);
  nextUserCode = GOOD_CODE;
  // The relay can't send the user to a page of its choosing.
  relay.verificationUri = 'https://evil.example/login/device';
  await assert.rejects(link.signIn({ url: relay.url, name: 'x', onCode: () => assert.fail('must not show a foreign page') }), /unexpected answer/);
  relay.verificationUri = null;
  // onCode may cancel (the user closed the dialog), and so may the AbortSignal.
  await assert.rejects(link.signIn({ url: relay.url, name: 'x', onCode: () => { throw new Error('Sign-in cancelled'); } }), /cancelled/);
  const ac = new AbortController();
  await assert.rejects(link.signIn({ url: relay.url, name: 'x', signal: ac.signal, onCode: () => ac.abort() }), /cancelled/);
  await assert.rejects(link.signIn({ url: 'http://relay.example.com', name: 'x' }), /https/);
  assert.equal(link.signedIn, false);
});

test('signing in again proves the old device id with the current token', async t => {
  const env = await setup(t);
  const id = env.relay.computer.id, token = env.relay.computer.token;
  await env.link.signIn({ url: env.relay.url, name: 'Test box' });
  assert.deepEqual(env.relay.polledTokens, [null, token]);
  assert.equal(env.link.status().deviceId, id);
});

test('untrusted phone: pending with the safety code both sides compute; approve opens the session', async t => {
  const env = await setup(t);
  const phone = await FakePhone.create(env.relay, 'phoneAAAA1', 'Pixel 8');
  env.relay.presence();
  await waitFor(() => env.link.phones.has('phoneAAAA1'));
  await phone.hello();
  const req = await waitFor(() => env.events.approval[0], 2000, 'approval');
  await waitFor(() => phone.code, 2000, 'phone computes the code');
  // Commit first (no code yet), then the reveal with the code: both sides agree.
  const [w1, w2] = phone.welcomes();
  assert.equal(w1.status, 'pending'); assert.match(w1.commit, /^[A-Za-z0-9_-]{43}$/); assert.equal(w1.code, undefined);
  assert.equal(w2.status, 'pending'); assert.equal(w2.code, phone.code);
  assert.equal(phone.revealOk, true, 'the reveal matches the commitment');
  assert.match(req.code, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.equal(req.code, phone.code);
  assert.notEqual(req.code, await E2E.safetyCode(phone.publicKey, env.relay.computer.publicKey), 'not the static-key code');
  assert.deepEqual([req.phoneId, req.name, req.login, req.publicKey], ['phoneAAAA1', 'Pixel 8', 'octocat', phone.publicKey]);
  assert.match(req.requestId, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(env.bridge.clients.size, 0);
  // A second nonce in the same session is ignored (one blind guess per session).
  await phone.send({ op: 'sas', nonce: E2E.randomId(16) });
  await new Promise(r => setTimeout(r, 100));
  assert.equal(phone.welcomes().length, 2);
  assert.equal(env.events.approval.length, 1);

  // Data before approval goes nowhere, even though the channel has a nonce.
  await phone.send({ op: 'req', id: 1, method: 'GET', path: '/api/state' });
  await new Promise(r => setTimeout(r, 100));
  assert.equal(env.bridge.msgs.length, 0);

  assert.equal(env.link.approve('phoneAAAA1'), false, 'needs the request id');
  assert.equal(env.link.approve('phoneAAAA1', E2E.randomId(16)), false, 'needs the right request id');
  assert.ok(env.link.approve('phoneAAAA1', req.requestId));
  assert.equal(env.link.approve('phoneAAAA1', req.requestId), false);   // already answered
  await waitFor(() => phone.lastWelcome().status === 'approved');
  await waitFor(() => phone.events('hello').length === 1, 2000, 'hello event');
  const [c] = [...env.bridge.clients];
  assert.equal(c.transport, 'relay');
  assert.deepEqual(c.who, { kind: 'relay', device: { id: 'phoneAAAA1', name: 'Pixel 8' } });
  await phone.send({ op: 'req', id: 2, method: 'GET', path: '/api/state' });
  await waitFor(() => phone.events('res').find(r => r.id === 2), 2000, 'res');
  const trusted = JSON.parse(fs.readFileSync(path.join(env.home, 'relay.json'), 'utf8')).trusted.phoneAAAA1;
  assert.equal(trusted.publicKey, phone.publicKey);
  assert.equal(trusted.login, 'octocat');
});

test('trusted phone: a new hello is approved at once and replaces the old session', async t => {
  const env = await setup(t);
  const phone = await approvedPhone(env);
  const first = [...env.bridge.clients][0];
  const before = env.events.approval.length, n = phone.welcomes().length;
  await phone.hello();   // e.g. the phone reconnected
  await waitFor(() => phone.welcomes().length === n + 1 && phone.lastWelcome().status === 'approved');
  await waitFor(() => env.bridge.clients.size === 1 && ![...env.bridge.clients].includes(first), 2000, 'replaced client');
  assert.equal(env.events.approval.length, before);
  // A phone going offline ends its session.
  phone.online = false; env.relay.presence();
  await waitFor(() => env.bridge.clients.size === 0, 2000, 'session ended');
});

test('deny: the phone is told, and its requests are ignored for 10 minutes', async t => {
  const env = await setup(t);
  const phone = await FakePhone.create(env.relay, 'phoneBBBB1', 'Unknown');
  env.relay.presence();
  await waitFor(() => env.link.phones.has('phoneBBBB1'));
  await phone.hello();
  await waitFor(() => env.events.approval.length === 1);
  assert.equal(env.link.deny('phoneBBBB1', 'wrong'), false);
  assert.ok(env.link.deny('phoneBBBB1', env.events.approval[0].requestId));
  await waitFor(() => phone.lastWelcome() && phone.lastWelcome().status === 'denied');
  await phone.hello();
  await waitFor(() => phone.welcomes().filter(w => w.status === 'denied').length === 2);
  assert.equal(env.events.approval.length, 1);
  env.clock.t += 11 * 60 * 1000;
  await phone.hello();
  await waitFor(() => env.events.approval.length === 2, 2000, 'second approval after cooldown');
  assert.equal(env.link.approve('phoneBBBB1', env.events.approval[1].requestId), true);
});

test('approval requests: at most 3 pending (a 4th is told "busy"), and they expire after 5 minutes', async t => {
  const env = await setup(t);
  const phones = [];
  for (let i = 0; i < 4; i++) phones.push(await FakePhone.create(env.relay, 'phoneCCCC' + i, 'P' + i));
  env.relay.presence();
  await waitFor(() => env.link.phones.size === 4);
  for (const p of phones) await p.hello();
  await waitFor(() => env.events.approval.length === 3);
  await new Promise(r => setTimeout(r, 150));
  assert.equal(env.events.approval.length, 3);
  assert.equal(env.link.status().pending, 3);
  // Not prompted, but told why (and no cooldown).
  await waitFor(() => phones[3].lastWelcome() && phones[3].lastWelcome().status === 'denied', 2000, 'busy');
  assert.equal(phones[3].lastWelcome().reason, 'busy');
  assert.equal(env.link.denied.has(phones[3].id), false);
  env.clock.t += 5 * 60 * 1000 + 1;
  assert.equal(env.link.approve(phones[0].id, env.events.approval.find(a => a.phoneId === phones[0].id).requestId), false);   // expired
  await phones[3].hello();
  await waitFor(() => env.events.approval.find(a => a.phoneId === phones[3].id), 2000, 'room freed by expiry');
});

test('replayed frames are dropped', async t => {
  const env = await setup(t);
  const phone = await approvedPhone(env);
  const data = await phone.send({ op: 'req', id: 10, method: 'GET', path: '/api/state' });
  await waitFor(() => env.bridge.msgs.length === 1);
  env.relay.fromPhone(phone, data);   // the relay replays it
  env.relay.fromPhone(phone, data);
  await new Promise(r => setTimeout(r, 150));
  assert.equal(env.bridge.msgs.length, 1);
  // Tampered frames are dropped too.
  const bad = data.slice(0, -4) + (data.endsWith('AAAA') ? 'BBBB' : 'AAAA');
  env.relay.fromPhone(phone, bad);
  await new Promise(r => setTimeout(r, 100));
  assert.equal(env.bridge.msgs.length, 1);
  // A frame from an earlier session is dropped after the phone says hello again.
  const old = await phone.send({ op: 'req', id: 11, method: 'GET', path: '/api/state' });
  await waitFor(() => env.bridge.msgs.length === 2);
  const n = phone.welcomes().length;
  await phone.hello();
  await waitFor(() => phone.welcomes().length === n + 1);
  env.relay.fromPhone(phone, old);
  await new Promise(r => setTimeout(r, 100));
  assert.equal(env.bridge.msgs.length, 2);
});

test('a trusted phone id with a different key is a stranger again', async t => {
  const env = await setup(t);
  const phone = await approvedPhone(env);
  assert.ok(env.link.isTrusted(phone.id));
  const approvals = env.events.approval.length;
  await phone.newKey();
  env.relay.presence();
  await waitFor(() => env.bridge.clients.size === 0, 2000, 'old session ended');
  assert.equal(env.link.isTrusted(phone.id), false);
  phone.got = [];
  await phone.hello();
  await waitFor(() => env.events.approval.length === approvals + 1, 2000, 'new approval');
  const req = env.events.approval[env.events.approval.length - 1];
  await waitFor(() => phone.code, 2000, 'phone code');
  assert.equal(req.code, phone.code);
  assert.equal(req.publicKey, phone.publicKey);
  assert.equal(phone.lastWelcome().status, 'pending');
  assert.equal(env.bridge.clients.size, 0);
  assert.equal(env.link.trustedPhones()[0].keyChanged, true);
});

test('revoke ends the session immediately and stops serving the phone', async t => {
  const env = await setup(t);
  const phone = await approvedPhone(env);
  assert.equal(env.bridge.clients.size, 1);
  assert.ok(env.link.revoke(phone.id));
  assert.equal(env.bridge.clients.size, 0);
  assert.equal(env.link.revoke(phone.id), false);
  await waitFor(() => phone.lastWelcome().status === 'denied');
  await phone.send({ op: 'req', id: 20, method: 'GET', path: '/api/state' }).catch(() => {});
  await new Promise(r => setTimeout(r, 100));
  assert.equal(env.bridge.msgs.length, 0);
  assert.deepEqual(env.link.trustedPhones(), []);
  // Saying hello again needs a new approval.
  await phone.hello();
  await waitFor(() => env.events.approval.length === 2);
});

test('media op: images come back as base64 over the encrypted channel', async t => {
  const env = await setup(t);
  const phone = await approvedPhone(env);
  const png = Buffer.from('not really a png').toString('base64');
  const ref = env.bridge.media.put('image/png', png);
  await phone.send({ op: 'media', id: 30, ref });
  await phone.send({ op: 'media', id: 31, ref: 'f'.repeat(32) });
  await phone.send({ op: 'media', id: 32, ref: '../../etc/passwd' });
  await waitFor(() => phone.events('res').length === 3, 2000, 'media replies');
  const res = Object.fromEntries(phone.events('res').map(r => [r.id, r]));
  assert.deepEqual(res[30], { id: 30, status: 200, body: { type: 'image/png', data: png } });
  assert.equal(res[31].status, 404);
  assert.equal(res[32].status, 400);
  assert.equal(env.bridge.msgs.length, 0);   // media never reaches the generic handler
});

test('close code 4001 means signed out: the token goes, the key and approved phones stay until the user decides', async t => {
  const env = await setup(t);
  const phone = await approvedPhone(env);
  const before = JSON.parse(fs.readFileSync(path.join(env.home, 'relay.json'), 'utf8'));
  env.relay.conn.close(4001);
  await waitFor(() => env.events.signedOut.length === 1, 3000, 'signed-out');
  assert.equal(env.link.signedIn, false);
  assert.equal(env.link.remembered, true);
  assert.equal(env.bridge.clients.size, 0);
  const saved = JSON.parse(fs.readFileSync(path.join(env.home, 'relay.json'), 'utf8'));
  assert.deepEqual([saved.token, saved.deviceId], [null, null]);
  assert.deepEqual(saved.key, before.key, 'the relay cannot wipe the private key');
  assert.equal(saved.trusted[phone.id].publicKey, phone.publicKey, 'nor the approved phones');
  assert.equal(saved.url, env.relay.url);
  // Reloaded from disk, it is still "remembered"; signing in to the same account keeps the phones.
  assert.equal(new RelayLink({ bridge: stubBridge(), home: env.home, log() {} }).remembered, true);
  await env.link.signIn({ url: env.relay.url, name: 'Test box' });
  assert.ok(env.link.cfg.trusted[phone.id]);
  // Only the user's own sign-out forgets everything.
  await env.link.signOut();
  const gone = JSON.parse(fs.readFileSync(path.join(env.home, 'relay.json'), 'utf8'));
  assert.deepEqual([gone.token, gone.key, gone.trusted], [null, null, {}]);
});

test('a handshake rejected with 401 means signed out', async t => {
  const env = await setup(t);
  env.relay.validTokens.clear();   // the relay forgot this device
  env.link.close();
  env.link.connect();
  await waitFor(() => env.events.signedOut.length === 1, 3000, 'signed-out');
  assert.equal(env.link.signedIn, false);
});

test('approval is bound to the request: a key swapped in while the dialog is open is never approved', async t => {
  const env = await setup(t);
  const phone = await FakePhone.create(env.relay, 'phoneEEEE1', 'Pixel 8');
  env.relay.presence();
  await waitFor(() => env.link.phones.has(phone.id));
  await phone.hello();
  const shown = await waitFor(() => env.events.approval[0], 2000, 'dialog 1');
  await waitFor(() => phone.code === shown.code, 2000, 'codes match');
  // A malicious relay lists the same phone id with its own key and says hello with it.
  await phone.newKey();
  env.relay.presence();
  await waitFor(() => env.events.ended.find(e => e.phoneId === phone.id && e.result === 'key changed'), 2000, 'request cancelled');
  await phone.hello();
  const evil = await waitFor(() => env.events.approval[1], 2000, 'dialog 2');
  assert.notEqual(evil.requestId, shown.requestId);
  // The user answers dialog 1, whose code matched the real phone: nothing is approved.
  assert.equal(env.link.approve(phone.id, shown.requestId), false);
  assert.equal(env.link.isTrusted(phone.id), false);
  assert.equal(env.bridge.clients.size, 0);
  assert.ok(!phone.welcomes().some(w => w.status === 'approved'));
  // A new hello (new session, new nonces) also cancels the open request.
  await phone.hello();
  await waitFor(() => env.events.ended.find(e => e.phoneId === phone.id && e.result === 'replaced'), 2000, 'replaced');
  assert.equal(env.link.approve(phone.id, evil.requestId), false);
  assert.equal(env.link.deny(phone.id, evil.requestId), false);
});

test('a nonce before any commitment, or for an old session, is ignored', async t => {
  const env = await setup(t);
  const phone = await FakePhone.create(env.relay, 'phoneFFFF1', 'Pixel 8');
  phone.autoSas = false;
  env.relay.presence();
  await waitFor(() => env.link.phones.has(phone.id));
  await phone.hello();
  await waitFor(() => phone.lastWelcome() && phone.lastWelcome().commit, 2000, 'commit');
  const ch = await phone.channel();
  const stale = await ch.seal({ op: 'sas', nonce: E2E.randomId(16) });   // sealed for this session...
  await phone.hello();                                                  // ...which the phone then replaces
  await waitFor(() => phone.welcomes().length === 2, 2000, 'second commit');
  env.relay.fromPhone(phone, stale);
  await phone.send({ op: 'sas', nonce: 'short' });
  await new Promise(r => setTimeout(r, 150));
  assert.equal(env.events.approval.length, 0);
});

test('bridge-side reconnect: an approved phone that keeps its session is picked up again', async t => {
  const env = await setup(t);
  const phone = await approvedPhone(env);
  // Our relay socket drops; the phone never hears about it (its relay still had our old socket).
  env.relay.conn.close(1012);
  await waitFor(() => !env.link.connected, 2000, 'dropped');
  assert.equal(env.bridge.clients.size, 0);
  await waitFor(() => env.link.connected, 5000, 'reconnected');
  await phone.send({ op: 'req', id: 40, method: 'GET', path: '/api/state' });
  const r = await waitFor(() => phone.events('res').find(x => x.id === 40), 2000, 'answered on the old session');
  assert.equal(r.status, 200);
  assert.equal(env.bridge.clients.size, 1);
  // A revoked phone is not picked up again.
  env.link.revoke(phone.id);
  await phone.send({ op: 'req', id: 41, method: 'GET', path: '/api/state' }).catch(() => {});
  await new Promise(r => setTimeout(r, 150));
  assert.equal(phone.events('res').find(x => x.id === 41), undefined);
  assert.equal(env.bridge.clients.size, 0);
});

test('a slow request does not hold up later frames from the same phone', async t => {
  const bridge = stubBridge();
  const inner = bridge.onWsMessage;
  bridge.onWsMessage = async (c, who, text) => {
    if (JSON.parse(text).path === '/slow') await new Promise(r => setTimeout(r, 800));
    return inner(c, who, text);
  };
  const env = await setup(t, { bridge });
  const phone = await approvedPhone(env);
  await phone.send({ op: 'req', id: 50, method: 'GET', path: '/slow' });
  await phone.send({ op: 'req', id: 51, method: 'GET', path: '/api/state' });
  await waitFor(() => phone.events('res').find(x => x.id === 51), 500, 'fast answer while the slow one runs');
  assert.equal(phone.events('res').find(x => x.id === 50), undefined);
  await waitFor(() => phone.events('res').find(x => x.id === 50), 2000, 'slow answer');
});

test('sign out removes this computer from the relay and forgets everything secret', async t => {
  const env = await setup(t);
  await approvedPhone(env);
  const token = env.relay.computer.token;
  await env.link.signOut();
  assert.deepEqual(env.relay.deleted, [token]);
  assert.equal(env.bridge.clients.size, 0);
  const text = fs.readFileSync(path.join(env.home, 'relay.json'), 'utf8');
  assert.ok(!text.includes(token.split('.')[2]));
  assert.ok(!text.includes('"d"'));
  assert.equal(env.events.signedOut[0].reason, 'user');
});

test('real bridge: an approved relay phone uses the local protocol; revocation is enforced', async t => {
  const { Bridge } = require('../extension/bridge/server');
  const relay = await fakeRelay();
  const b = new Bridge({ port: 0, host: '127.0.0.1', claudePath: '/nonexistent/claude', workspaceFolders: () => [HOME], relayHome: path.join(HOME, 'bridge-relay') });
  await b.start();
  t.after(async () => { await b.stop(); await relay.close(); });
  const approvals = [];
  b.relay.on('approval', a => approvals.push(a));
  b.relay.devicePollMs = 5;
  await b.relay.signIn({ url: relay.url, name: 'Bridge box' });
  await waitFor(() => b.relay.connected);
  const phone = await FakePhone.create(relay, 'phoneDDDD1', 'Galaxy');
  relay.presence();
  await waitFor(() => b.relay.phones.has(phone.id));
  await phone.hello();
  await waitFor(() => approvals.length === 1);
  assert.ok(b.relay.approve(phone.id, approvals[0].requestId));
  await waitFor(() => phone.events('state').length >= 1, 3000, 'state snapshot');
  assert.equal(phone.events('hello')[0].transport, 'relay');
  await phone.send({ op: 'req', id: 1, method: 'GET', path: '/api/me' });
  const me = await waitFor(() => phone.events('res').find(r => r.id === 1), 3000, '/api/me');
  assert.deepEqual(me.body, { kind: 'relay', device: { id: phone.id, name: 'Galaxy' } });
  await phone.send({ op: 'req', id: 2, method: 'POST', path: '/api/pairing-code' });
  const pc = await waitFor(() => phone.events('res').find(r => r.id === 2), 3000, '/api/pairing-code');
  assert.equal(pc.status, 403);   // only this computer itself may mint LAN pairing codes
  assert.equal(b.snapshot().phones, 1);
  // Revoked behind the link's back (trust file edited): the bridge itself refuses and ends the client.
  delete b.relay.cfg.trusted[phone.id];
  const c = [...b.clients].find(x => x.kind === 'relay');
  await b.onWsMessage(c, { kind: 'relay', device: { id: phone.id, name: 'Galaxy' } }, JSON.stringify({ op: 'req', id: 3, method: 'GET', path: '/api/state' }));
  assert.equal([...b.clients].filter(x => x.kind === 'relay').length, 0);
  assert.equal(phone.events('res').find(r => r.id === 3), undefined);
});

test('real bridge: a phone you already approved approves the next one (no VS Code needed)', async t => {
  const { Bridge } = require('../extension/bridge/server');
  const relay = await fakeRelay();
  const b = new Bridge({ port: 0, host: '127.0.0.1', claudePath: '/nonexistent/claude', workspaceFolders: () => [HOME], relayHome: path.join(HOME, 'bridge-relay2'), service: true });
  await b.start();
  t.after(async () => { await b.stop(); await relay.close(); });
  const approvals = [];
  b.relay.on('approval', a => approvals.push(a));
  b.relay.devicePollMs = 5;
  await b.relay.signIn({ url: relay.url, name: 'Service box' });
  await waitFor(() => b.relay.connected);
  const first = await FakePhone.create(relay, 'phoneEEEE1', 'Pixel');
  relay.presence();
  await waitFor(() => b.relay.phones.has(first.id));
  await first.hello();
  await waitFor(() => approvals.length === 1);
  assert.ok(b.relay.approve(first.id, approvals[0].requestId));
  await waitFor(() => first.events('state').length >= 1, 3000, 'state for the first phone');

  const second = await FakePhone.create(relay, 'phoneFFFF1', 'Tablet');
  relay.presence();
  await waitFor(() => b.relay.phones.has(second.id));
  await second.hello();
  await waitFor(() => approvals.length === 2);
  const shown = await waitFor(() => { const s = first.events('state').slice(-1)[0]; return s && s.phoneRequests && s.phoneRequests.find(r => r.phoneId === second.id); }, 3000, 'request shown to the approved phone');
  assert.equal(shown.code, approvals[1].code, 'the approved phone sees the same safety code');
  assert.equal(first.events('state').slice(-1)[0].service, true);
  assert.ok(first.events('phone-request').length >= 1, 'approved phones are told');
  // A stale or guessed request id is refused.
  await first.send({ op: 'req', id: 1, method: 'POST', path: '/api/relay/decide', body: { phoneId: second.id, requestId: 'x'.repeat(22), allow: true } });
  assert.equal((await waitFor(() => first.events('res').find(r => r.id === 1), 3000, 'wrong id')).status, 409);
  assert.ok(!b.relay.cfg.trusted[second.id]);
  await first.send({ op: 'req', id: 2, method: 'POST', path: '/api/relay/decide', body: { phoneId: second.id, requestId: shown.requestId, allow: true } });
  assert.equal((await waitFor(() => first.events('res').find(r => r.id === 2), 3000, 'decide')).status, 200);
  assert.ok(b.relay.cfg.trusted[second.id], 'second phone approved');
  await waitFor(() => second.events('state').length >= 1, 3000, 'second phone gets state');
  await waitFor(() => (first.events('state').slice(-1)[0].phoneRequests || []).length === 0, 3000, 'request cleared');
  assert.equal(b.canYield(), true);
});

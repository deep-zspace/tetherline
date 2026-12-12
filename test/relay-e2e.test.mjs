// End to end through the real pieces: the Node relay (relay/src/node.mjs) with a fake GitHub,
// a real Bridge (extension/bridge/server.js) whose RelayLink signs in with the GitHub device flow
// (/api/login/device), and phones simulated here exactly the way extension/web/app.js does it
// (OAuth web flow with PKCE -> relay_login code in the fragment -> /api/login -> one relay
// WebSocket -> e2e.js Channel per computer, safety code by commit/reveal). Everything binds
// 127.0.0.1; nothing reaches the network.
//   node --test test/relay-e2e.test.mjs
// TETHERLINE_TEST_DIR (optional) puts the scratch home somewhere specific.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startRelay } from '../relay/src/node.mjs';

const require = createRequire(import.meta.url);

// ------------------------------------------------------------------ scratch home (before the bridge loads)
if (process.env.TETHERLINE_TEST_DIR) fs.mkdirSync(process.env.TETHERLINE_TEST_DIR, { recursive: true });
const SCRATCH = fs.mkdtempSync(path.join(process.env.TETHERLINE_TEST_DIR || os.tmpdir(), 'tl-e2e-'));
const HOME = path.join(SCRATCH, 'home');
fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
// auth.js reads TETHERLINE_HOME when it is first required: set it before requiring the bridge.
process.env.TETHERLINE_HOME = HOME;
// Unix socket paths are limited to ~104 bytes and the scratch path can be long: use a short private dir.
const SOCK_DIR = fs.mkdtempSync(path.join(Buffer.byteLength(os.tmpdir()) < 80 ? os.tmpdir() : '/tmp', 'tl-'));

const E2E = require('../extension/web/e2e.js');
const { Bridge } = require('../extension/bridge/server.js');

const CLIENT_SECRET = 'client-secret-ZZZZZZZZZZZZZZZZZZZZ';
const STATE_SECRET = 'state-secret-QQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQ';
const RETURN = 'https://app.example/tetherline/';
const DEVICE_USER = 1001;                             // who "enters the code on github.com" for the computer
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitFor(fn, ms = 4000, what = 'condition') {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting for ' + what);
    await sleep(10);
  }
}

// ------------------------------------------------------------------ fake GitHub (OAuth + API)
const USERS = {
  1001: { id: 1001, login: 'alice', name: 'Alice', avatar_url: 'https://avatars.githubusercontent.com/u/1001?v=4' },
  2002: { id: 2002, login: 'mallory', name: 'Mallory', avatar_url: 'https://avatars.githubusercontent.com/u/2002' },
};
const ghSeen = [];   // every Authorization / body the relay sent to "GitHub", to check what leaks where
async function fakeGitHub(url, init = {}) {
  url = String(url);
  ghSeen.push({ url, init });
  if (url === 'https://github.com/login/device/code' && init.method === 'POST') {
    return Response.json({ device_code: 'dc-' + DEVICE_USER + '-' + E2E.randomId(8), user_code: 'WDJB-MJHT', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 });
  }
  if (url === 'https://github.com/login/oauth/access_token' && init.method === 'POST' && JSON.parse(init.body).device_code) {
    const b = JSON.parse(init.body);
    const m = /^dc-(\d+)-/.exec(b.device_code);
    if (b.client_id !== 'x' || b.client_secret !== undefined || !m) return Response.json({ error: 'expired_token' });
    return Response.json({ access_token: `oauth-${m[1]}-${E2E.randomId(12)}`, token_type: 'bearer', scope: '' });
  }
  if (url === 'https://github.com/login/oauth/access_token' && init.method === 'POST') {
    const b = JSON.parse(init.body);
    if (b.client_id !== 'x' || b.client_secret !== CLIENT_SECRET) return Response.json({ error: 'incorrect_client_credentials' });
    const m = /^good-(\d+)$/.exec(b.code);
    if (!m) return Response.json({ error: 'bad_verification_code' });
    return Response.json({ access_token: `oauth-${m[1]}-${E2E.randomId(12)}`, token_type: 'bearer', scope: '' });
  }
  if (url === 'https://api.github.com/user') {
    const m = /^Bearer oauth-(\d+)-/.exec(init.headers.Authorization || '');
    return m && USERS[m[1]] ? Response.json(USERS[m[1]]) : new Response('{"message":"Bad credentials"}', { status: 401 });
  }
  if (url === 'https://api.github.com/applications/x/token' && init.method === 'DELETE') return new Response(null, { status: 204 });
  throw new Error('unexpected fetch ' + url);
}

/** What GitHub's authorize page does after the user clicks "Authorize": back to redirect_uri with code + state. */
function githubAuthorize(authorizeUrl, userId) {
  const u = new URL(authorizeUrl);
  assert.equal(u.origin + u.pathname, 'https://github.com/login/oauth/authorize');
  assert.equal(u.searchParams.get('client_id'), 'x');
  assert.equal(u.searchParams.get('client_secret'), null);
  const cb = new URL(u.searchParams.get('redirect_uri'));
  cb.searchParams.set('code', 'good-' + userId);
  cb.searchParams.set('state', u.searchParams.get('state'));
  return cb.toString();
}

// ------------------------------------------------------------------ phone, as app.js does it
// Same checks app.js applies (RELAY_TOKEN_RE, LOGIN_CODE_RE, fragParam).
const RELAY_TOKEN_RE = /^gh\d{1,15}\.([A-Za-z0-9_-]{8,40})\.[A-Za-z0-9_-]{20,80}$/;
const LOGIN_CODE_RE = /^gh\d{1,15}\.[A-Za-z0-9_-]{20,80}$/;
function fragParam(raw, k) {
  const m = String(raw || '').replace(/^#/, '').match(new RegExp('(?:^|&)' + k + '=([^&]*)'));
  return m ? decodeURIComponent(m[1]) : null;
}

class Phone {
  constructor(relayUrl, userId, name) {
    this.relayUrl = relayUrl; this.userId = userId; this.name = name;
    this.frames = []; this.got = new Map(); this.rawIn = []; this.recvQ = Promise.resolve(); this.sendQ = Promise.resolve();
    this.channels = new Map();   // computerId -> { ch, code, publicKey }
  }

  /** "Sign in with GitHub": /auth/github (PKCE) -> GitHub -> callback -> #relay_login -> POST /api/login + verifier. */
  async signIn() {
    const verifier = E2E.randomId(32);
    const challenge = E2E.b64u.enc(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const start = await fetch(`${this.relayUrl}/auth/github?return=${encodeURIComponent(RETURN)}&challenge=${challenge}`, { redirect: 'manual' });
    assert.equal(start.status, 302);
    const cb = await fetch(githubAuthorize(start.headers.get('location'), this.userId), { redirect: 'manual' });
    assert.equal(cb.status, 302);
    const back = cb.headers.get('location');
    assert.ok(back.startsWith(RETURN + '#'), 'code comes back in the fragment of the return address');
    const frag = back.slice(back.indexOf('#') + 1);
    const code = fragParam(frag, 'relay_login');
    assert.match(code, LOGIN_CODE_RE);
    assert.equal(fragParam(frag, 'relay'), this.relayUrl);
    const kp = await E2E.generateKeyPair(false);   // non-extractable, like the browser's IndexedDB key
    this.priv = kp.privateKey; this.publicKey = kp.publicKey;
    // Without the verifier the code is useless (what an app intercepting tetherline:// would hold).
    const stolen = await fetch(this.relayUrl + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: 'Thief', publicKey: kp.publicKey }) });
    assert.equal(stolen.status, 401, 'a PKCE-bound code needs the verifier');
    const code2 = await this.freshCode(challenge);
    const body = JSON.stringify({ code: code2, name: this.name, publicKey: kp.publicKey, verifier });
    const r = await fetch(this.relayUrl + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    const j = await r.json();
    assert.equal(r.status, 200, JSON.stringify(j));
    const m = RELAY_TOKEN_RE.exec(String(j.token));
    assert.ok(m && j.device.id === m[1] && j.device.publicKey === kp.publicKey, 'well-formed answer');
    this.token = j.token; this.id = j.device.id; this.account = j.account;
    // The code is single use: a second exchange (a replayed link) fails.
    const again = await fetch(this.relayUrl + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    assert.equal(again.status, 401);
    return this;
  }

  async freshCode(challenge) {
    const start = await fetch(`${this.relayUrl}/auth/github?return=${encodeURIComponent(RETURN)}&challenge=${challenge}`, { redirect: 'manual' });
    const back = (await fetch(githubAuthorize(start.headers.get('location'), this.userId), { redirect: 'manual' })).headers.get('location');
    return fragParam(back.slice(back.indexOf('#') + 1), 'relay_login');
  }

  connect() {
    this.ws = new WebSocket(this.relayUrl.replace(/^http/, 'ws') + '/ws', ['tetherline-relay', 'rt.' + this.token]);
    this.ws.addEventListener('message', ev => {
      const m = JSON.parse(ev.data);
      this.frames.push(m);
      if (m.t === 'msg') {
        this.rawIn.push(m);
        // Decrypt strictly in arrival order (counters), like RelayChannel.recvQ.
        this.recvQ = this.recvQ.then(async () => {
          const c = this.channels.get(m.from);
          if (!c) return;
          const f = await c.ch.open(m.data);
          if (f) { if (!this.got.has(m.from)) this.got.set(m.from, []); this.got.get(m.from).push(f); }
          // Safety code (RelayChannel.onPending): one nonce per commitment, then check the reveal.
          if (f && f.type === 'welcome' && f.status === 'pending' && typeof f.commit === 'string' && (!c.sas || c.sas.sid !== c.ch.sid)) {
            c.sas = { sid: c.ch.sid, commit: f.commit, nonce: E2E.randomId(16) };
            this.send(m.from, { op: 'sas', nonce: c.sas.nonce });
          } else if (f && f.type === 'welcome' && f.status === 'pending' && typeof f.nonce === 'string' && c.sas && c.sas.sid === c.ch.sid) {
            c.revealOk = (await E2E.commit(f.nonce)) === c.sas.commit;
            c.code = await E2E.sasCode(this.publicKey, c.publicKey, c.sas.nonce, f.nonce);
          }
        });
      }
    });
    this.closed = new Promise(res => this.ws.addEventListener('close', e => res(e.code)));
    return new Promise((res, rej) => { this.ws.addEventListener('open', () => res()); this.ws.addEventListener('error', () => rej(new Error('ws error'))); });
  }

  raw(obj) { this.ws.send(JSON.stringify(obj)); }
  presence() { const p = this.frames.filter(f => f.t === 'presence'); return p.length ? p[p.length - 1].devices : []; }

  /** Pair key for a computer from the presence list (what RelayChannel.start does); the code comes later. */
  async channelFor(comp) {
    const key = await E2E.deriveKey(this.priv, comp.publicKey, this.id, comp.id);
    const c = { ch: new E2E.Channel({ role: 'phone', myId: this.id, theirId: comp.id, key }), code: null, sas: null, publicKey: comp.publicKey };
    this.channels.set(comp.id, c);
    return c;
  }
  enqueue(fn) { const p = this.sendQ.then(fn); this.sendQ = p.catch(() => {}); return p; }
  hello(compId) {
    return this.enqueue(async () => { const data = await this.channels.get(compId).ch.hello({ name: this.name, login: this.account.login }); this.raw({ t: 'msg', to: compId, data }); return data; });
  }
  send(compId, payload) {
    return this.enqueue(async () => { const data = await this.channels.get(compId).ch.seal(payload); this.raw({ t: 'msg', to: compId, data }); return data; });
  }
  frames$(compId) { return this.got.get(compId) || []; }
  welcomes(compId) { return this.frames$(compId).filter(f => f.type === 'welcome'); }
  lastWelcome(compId) { const w = this.welcomes(compId); return w[w.length - 1]; }
  events(compId, e) { return this.frames$(compId).filter(f => f.type === 'data' && f.m && f.m.e === e).map(f => f.m.d); }
  res(compId, id) { return this.events(compId, 'res').find(r => r && r.id === id); }
  close() { try { this.ws.close(); } catch { /* already closed */ } }
}

// ------------------------------------------------------------------ the world
let relay, relayUrl, bridge, comp;
const logs = [], approvals = [], ended = [];
const phones = [];

before(async () => {
  relay = await startRelay({
    port: 0, host: '127.0.0.1', dataFile: path.join(SCRATCH, 'relay-data.json'), fetch: fakeGitHub,
    env: { GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: CLIENT_SECRET, STATE_SECRET, RETURN_URLS: `${RETURN},tetherline://auth`, PUBLIC_URL: '', LOGIN_PER_MINUTE: '200', TRUST_PROXY: '' },
  });
  relayUrl = `http://127.0.0.1:${relay.port}`;
  bridge = new Bridge({
    port: 0, host: '127.0.0.1', claudePath: '/nonexistent/claude', workspaceFolders: () => [HOME],
    socketPath: path.join(SOCK_DIR, 'b.sock'), relayHome: HOME, log: m => logs.push(String(m)),
  });
  await bridge.start();
  bridge.relay.on('approval', a => approvals.push(a));
  bridge.relay.on('approval-ended', a => ended.push(a));
  bridge.relay.devicePollMs = 5;
  const codes = [];
  await bridge.relay.signIn({ url: relayUrl, name: 'Work laptop', onCode: c => codes.push(c.userCode) });
  assert.deepEqual(codes, ['WDJB-MJHT']);
  await waitFor(() => bridge.relay.connected, 4000, 'bridge relay connection');
  comp = { id: bridge.relay.cfg.deviceId, publicKey: bridge.relay.cfg.key.publicKey };
  // A session the phone can list and watch ('tap-' ids never look for transcripts under ~/.claude).
  bridge.session('tap-e2e-1', { title: 'E2E session', cwd: HOME, kind: 'terminal' });
});

after(async () => {
  for (const p of phones) p.close();
  if (bridge) await bridge.stop();
  if (relay) await relay.close();
  fs.rmSync(SOCK_DIR, { recursive: true, force: true });
  fs.rmSync(SCRATCH, { recursive: true, force: true });   // our own mkdtemp dir, also inside TETHERLINE_TEST_DIR
});

async function newPhone(userId, name) {
  const p = await new Phone(relayUrl, userId, name).signIn();
  phones.push(p);
  await p.connect();
  return p;
}

// ------------------------------------------------------------------ tests (in order; they share the world)
let alice, pixel, helloData;

test('computer signs in with the GitHub device flow; relay.json is private and holds no GitHub token', async () => {
  const st = bridge.relay.status();
  assert.deepEqual([st.signedIn, st.connected, st.login], [true, true, 'alice']);
  const file = path.join(HOME, 'relay.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(!/oauth-1001-/.test(text));
  assert.match(bridge.relay.cfg.token, /^gh1001\./);
});

test('phone signs in through GitHub OAuth and sees the computer online in presence', async () => {
  alice = await newPhone(1001, 'Pixel 8');
  assert.equal(alice.account.login, 'alice');
  const devs = await waitFor(() => { const d = alice.presence(); return d.some(x => x.id === comp.id && x.online) && d; }, 3000, 'presence');
  const c = devs.find(x => x.id === comp.id);
  assert.equal(c.kind, 'computer');
  assert.equal(c.publicKey, comp.publicKey, 'the relay publishes the key the bridge holds');
  assert.equal(c.name, 'Work laptop');
  // The computer learns about the phone from presence, too.
  await waitFor(() => bridge.relay.phones.has(alice.id), 3000, 'bridge sees phone');
  // The relay never received the phone's token in a URL: it only travels in headers.
  for (const g of ghSeen) assert.ok(!g.url.includes(alice.token.split('.')[2]));
});

test('hello -> pending with the same safety code on both sides -> approve -> approved', async () => {
  pixel = await alice.channelFor(comp);
  helloData = await alice.hello(comp.id);
  await waitFor(() => pixel.code, 3000, 'safety code');
  const [w1, w] = alice.welcomes(comp.id);
  assert.equal(w1.status, 'pending'); assert.ok(w1.commit && !w1.code, 'commitment first, no code yet');
  assert.equal(w.status, 'pending');
  assert.equal(pixel.revealOk, true, 'the reveal matches the commitment');
  assert.match(pixel.code, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.equal(w.code, pixel.code, 'computer and phone computed the same safety code');
  const a = await waitFor(() => approvals.find(x => x.phoneId === alice.id), 2000, 'approval request');
  assert.equal(a.code, pixel.code);
  assert.equal(a.name, 'Pixel 8');
  assert.equal(a.login, 'alice');
  // Pending is not approved: data is refused until the user allows it.
  await alice.send(comp.id, { op: 'req', id: 1, method: 'GET', path: '/api/state' });
  await sleep(300);
  assert.equal(alice.res(comp.id, 1), undefined);
  assert.equal([...bridge.clients].filter(c => c.kind === 'relay').length, 0);

  assert.ok(bridge.relay.approve(alice.id, a.requestId));
  await waitFor(() => alice.lastWelcome(comp.id).status === 'approved', 3000, 'approved');
  const hello = await waitFor(() => alice.events(comp.id, 'hello')[0], 3000, 'bridge hello');
  assert.equal(hello.transport, 'relay');
  await waitFor(() => alice.events(comp.id, 'state')[0], 3000, 'state snapshot');
  const trusted = JSON.parse(fs.readFileSync(path.join(HOME, 'relay.json'), 'utf8')).trusted[alice.id];
  assert.equal(trusted.publicKey, alice.publicKey, 'the computer pinned the phone key');
});

test('encrypted requests: GET /api/state, watch, entries and an image over op:media', async () => {
  await alice.send(comp.id, { op: 'req', id: 2, method: 'GET', path: '/api/state' });
  const st = await waitFor(() => alice.res(comp.id, 2), 3000, '/api/state');
  assert.equal(st.status, 200);
  assert.ok(Array.isArray(st.body.sessions));
  assert.ok(st.body.sessions.some(s => s.id === 'tap-e2e-1' && s.title === 'E2E session'));

  await alice.send(comp.id, { op: 'req', id: 3, method: 'GET', path: '/api/me' });
  const me = await waitFor(() => alice.res(comp.id, 3), 3000, '/api/me');
  assert.deepEqual(me.body, { kind: 'relay', device: { id: alice.id, name: 'Pixel 8' } });

  await alice.send(comp.id, { op: 'watch', sessionId: 'tap-e2e-1' });
  const client = await waitFor(() => [...bridge.clients].find(c => c.kind === 'relay' && c.watch === 'tap-e2e-1'), 3000, 'watch');
  assert.ok(client);
  // A 1x1 PNG, the way an image in a transcript reaches the phone: entries carry a ref, op:media fetches it.
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const ref = bridge.media.put('image/png', png);
  bridge.toWatchers('entries', { sessionId: 'tap-e2e-1', entries: [{ role: 'user', blocks: [{ t: 'image', ref, media_type: 'image/png' }] }] });
  const ent = await waitFor(() => alice.events(comp.id, 'entries')[0], 3000, 'entries');
  assert.equal(ent.entries[0].blocks[0].ref, ref);
  await alice.send(comp.id, { op: 'media', id: 4, ref });
  const img = await waitFor(() => alice.res(comp.id, 4), 3000, 'media');
  assert.equal(img.status, 200);
  assert.deepEqual(img.body, { type: 'image/png', data: png });
  await alice.send(comp.id, { op: 'media', id: 5, ref: 'f'.repeat(32) });
  assert.equal((await waitFor(() => alice.res(comp.id, 5), 3000, 'media 404')).status, 404);
  await alice.send(comp.id, { op: 'media', id: 6, ref: '../../etc/passwd' });
  assert.equal((await waitFor(() => alice.res(comp.id, 6), 3000, 'media 400')).status, 400);
  // Relay phones can't mint LAN pairing codes.
  await alice.send(comp.id, { op: 'req', id: 7, method: 'POST', path: '/api/pairing-code' });
  assert.equal((await waitFor(() => alice.res(comp.id, 7), 3000, 'pairing-code')).status, 403);
});

test('replayed and tampered frames are dropped (both directions)', async () => {
  const data = await alice.send(comp.id, { op: 'req', id: 8, method: 'GET', path: '/api/me' });
  await waitFor(() => alice.res(comp.id, 8), 3000, 'first answer');
  // The relay (or anyone on the path) sends the same ciphertext again: the computer ignores it.
  alice.raw({ t: 'msg', to: comp.id, data });
  // Flip one character of a fresh frame: authentication fails, nothing happens.
  const fresh = await alice.enqueue(() => pixel.ch.seal({ op: 'req', id: 9, method: 'GET', path: '/api/me' }));
  const bad = fresh.slice(0, 40) + (fresh[40] === 'A' ? 'B' : 'A') + fresh.slice(41);
  alice.raw({ t: 'msg', to: comp.id, data: bad });
  await sleep(400);
  assert.equal(alice.events(comp.id, 'res').filter(r => r.id === 8).length, 1, 'replay was not answered');
  assert.equal(alice.res(comp.id, 9), undefined, 'tampered frame was not answered');
  // The session still works afterwards (a later counter than the burned id 9).
  await alice.send(comp.id, { op: 'req', id: 10, method: 'GET', path: '/api/me' });
  assert.equal((await waitFor(() => alice.res(comp.id, 10), 3000, 'after replay')).status, 200);
  // Phone side: a computer frame recorded earlier opens to null on the phone's channel.
  // Every computer frame of this session so far, welcomes included ('pending' then 'approved'),
  // opens to null when the relay replays it to the phone.
  const recorded = alice.rawIn.filter(m => m.from === comp.id);
  assert.ok(recorded.length >= 4);
  for (const m of recorded) assert.equal(await pixel.ch.open(m.data), null);

  // The relay replays the phone's hello: the computer restarts the session with a new nonce, and
  // the phone refuses to switch (that switch is what would let older frames be replayed to it).
  const got = alice.frames$(comp.id).length, seen = alice.rawIn.length;
  alice.raw({ t: 'msg', to: comp.id, data: helloData });
  await waitFor(() => alice.rawIn.length > seen, 3000, 'computer answers the replayed hello');
  await sleep(200);
  assert.equal(alice.frames$(comp.id).length, got, 'nothing from the restarted session is accepted');
  // A fresh hello (what app.js sends on every reconnect) recovers; the phone is still approved.
  await alice.hello(comp.id);
  await waitFor(() => alice.lastWelcome(comp.id).status === 'approved' && alice.frames$(comp.id).length > got, 3000, 'approved again');
  await alice.send(comp.id, { op: 'req', id: 13, method: 'GET', path: '/api/me' });
  assert.equal((await waitFor(() => alice.res(comp.id, 13), 3000, 'after fresh hello')).status, 200);
});

test('revoking the phone on the computer ends its session; later requests fail', async () => {
  const before = alice.welcomes(comp.id).length;
  assert.ok(bridge.relay.revoke(alice.id));
  assert.equal([...bridge.clients].filter(c => c.kind === 'relay').length, 0);
  assert.equal(bridge.relay.isTrusted(alice.id), false);
  await waitFor(() => alice.welcomes(comp.id).length > before && alice.lastWelcome(comp.id).status === 'denied', 3000, 'denied after revoke');
  await alice.send(comp.id, { op: 'req', id: 11, method: 'GET', path: '/api/state' });
  await sleep(400);
  assert.equal(alice.res(comp.id, 11), undefined);
  assert.equal(JSON.parse(fs.readFileSync(path.join(HOME, 'relay.json'), 'utf8')).trusted[alice.id], undefined);
  // Saying hello again starts over: approval is needed again.
  const n = approvals.length;
  await alice.hello(comp.id);
  await waitFor(() => alice.lastWelcome(comp.id).status === 'pending', 3000, 'pending again');
  await waitFor(() => approvals.length === n + 1, 2000, 'new approval request');
  await alice.send(comp.id, { op: 'req', id: 12, method: 'GET', path: '/api/state' });
  await sleep(300);
  assert.equal(alice.res(comp.id, 12), undefined);
});

test('deny: phone gets denied, then a 10-minute cooldown with no new prompt; after it, asking works again', async () => {
  assert.ok(bridge.relay.deny(alice.id, approvals[approvals.length - 1].requestId));
  await waitFor(() => alice.lastWelcome(comp.id).status === 'denied', 3000, 'denied');
  assert.equal(bridge.relay.pending.size, 0);
  const n = approvals.length;
  await alice.hello(comp.id);
  await waitFor(() => alice.welcomes(comp.id).filter(w => w.status === 'denied').length >= 3, 3000, 'denied during cooldown');
  await sleep(200);
  assert.equal(approvals.length, n, 'no prompt during the cooldown');
  assert.equal(bridge.relay.pending.size, 0);
  // 11 minutes later the phone may ask again.
  const realNow = bridge.relay.now;
  bridge.relay.now = () => realNow() + 11 * 60 * 1000;
  try {
    await alice.hello(comp.id);
    await waitFor(() => alice.lastWelcome(comp.id).status === 'pending', 3000, 'pending after cooldown');
    await waitFor(() => approvals.length === n + 1, 2000, 'prompt after cooldown');
    assert.ok(bridge.relay.deny(alice.id, approvals[n].requestId, { cooldown: false }));
  } finally { bridge.relay.now = realNow; }
});

test('a phone on ANOTHER GitHub account never reaches this computer', async () => {
  const mallory = await newPhone(2002, 'Evil phone');
  assert.equal(mallory.account.login, 'mallory');
  await waitFor(() => mallory.presence().length > 0, 3000, 'own presence');
  assert.ok(!mallory.presence().some(d => d.id === comp.id), 'other accounts are invisible');
  assert.ok(mallory.presence().every(d => d.id === mallory.id));
  assert.ok(!alice.presence().some(d => d.id === mallory.id));
  // Even knowing the computer's id and public key, a hello can't be routed across accounts.
  const n = approvals.length;
  await mallory.channelFor(comp);
  await mallory.hello(comp.id);
  const off = await waitFor(() => mallory.frames.find(f => f.t === 'offline' && f.to === comp.id), 3000, 'offline');
  assert.ok(off);
  await sleep(300);
  assert.equal(approvals.length, n);
  assert.ok(!bridge.relay.phones.has(mallory.id));
  assert.equal(mallory.welcomes(comp.id).length, 0);
  // Nor can it remove the computer from someone else's account (a phone can't remove other devices at all).
  const del = await fetch(`${relayUrl}/api/devices/${comp.id}`, { method: 'DELETE', headers: { Authorization: 'Bearer ' + mallory.token } });
  assert.equal(del.status, 403);
  await sleep(200);
  assert.ok(bridge.relay.connected && bridge.relay.signedIn);
  // A wrong token is refused outright.
  const forged = mallory.token.replace(/^gh2002\./, 'gh1001.');
  const me = await fetch(`${relayUrl}/api/me`, { headers: { Authorization: 'Bearer ' + forged } });
  assert.equal(me.status, 401);
});

test('signing the phone out removes it from the computer; nothing secret was logged or stored', async () => {
  const r = await fetch(`${relayUrl}/api/devices/self`, { method: 'DELETE', headers: { Authorization: 'Bearer ' + alice.token } });
  assert.deepEqual(await r.json(), { ok: true });
  assert.equal(await alice.closed, 4001);
  await waitFor(() => !bridge.relay.phones.has(alice.id), 3000, 'phone gone from the computer');
  const secrets = [bridge.relay.cfg.token, bridge.relay.cfg.token.split('.')[2], alice.token, alice.token.split('.')[2], CLIENT_SECRET];
  for (const l of logs) for (const s of secrets) assert.ok(!l.includes(s), 'log line leaks a secret: ' + l);
  await relay.close(); relay = null;   // flushes the data file
  const data = fs.readFileSync(path.join(SCRATCH, 'relay-data.json'), 'utf8');
  for (const s of [bridge.relay.cfg.token.split('.')[2], alice.token.split('.')[2], CLIENT_SECRET, STATE_SECRET]) assert.ok(!data.includes(s));
});

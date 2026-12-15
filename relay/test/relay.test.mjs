// Relay tests: the Node relay end to end, with a fake GitHub (no network).
//   node --test relay/test/
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startRelay } from '../src/node.mjs';
import { signState, allowedReturn, parseReturnUrls, Limiter, sha256, pushEndpointOk, b64u } from '../src/core.mjs';

const require = createRequire(import.meta.url);
const E2E = require('../../extension/web/e2e.js');

const CLIENT_SECRET = 'client-secret-ZZZZZZZZZZZZZZZZZZZZ';
const STATE_SECRET = 'state-secret-QQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQ';
const RETURN = 'https://app.example/tetherline/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ------------------------------------------------------------------ fake GitHub
const USERS = {
  1001: { id: 1001, login: 'alice', name: 'Alice <script>', avatar_url: 'https://avatars.githubusercontent.com/u/1001?v=4' },
  2002: { id: 2002, login: 'bob', name: 'Bob', avatar_url: 'https://evil.example/x.png' },
  3003: { id: 3003, login: 'carol', name: 'Carol', avatar_url: 'https://avatars.githubusercontent.com/u/3003' },
  4004: { id: 4004, login: 'dana', name: 'Dana', avatar_url: 'https://avatars.githubusercontent.com/u/4004' },
};
const pushCalls = [];
const ghCalls = [];
const issuedTokens = new Set();
// Device flow: each device code belongs to the user `nextDeviceUser` names ('deny': the user refused).
const deviceCodes = new Map();
let nextDeviceUser = 1001;
async function fakeGitHub(url, init = {}) {
  url = String(url);
  ghCalls.push({ url, init });
  if (url === 'https://github.com/login/device/code' && init.method === 'POST') {
    const b = JSON.parse(init.body);
    if (b.client_id !== 'x' || b.client_secret !== undefined) return Response.json({ error: 'unauthorized_client' });
    const dc = 'dc' + E2E.randomId(15).replace(/[^A-Za-z0-9]/g, 'x');
    deviceCodes.set(dc, { user: nextDeviceUser, polls: 0 });
    // A verification URL the relay must NOT pass on (it always sends GitHub's fixed page).
    return Response.json({ device_code: dc, user_code: 'WDJB-MJHT', verification_uri: 'https://evil.example/device', expires_in: 900, interval: 5 });
  }
  if (url === 'https://github.com/login/oauth/access_token' && init.method === 'POST' && JSON.parse(init.body).grant_type) {
    const b = JSON.parse(init.body);
    if (b.client_id !== 'x' || b.client_secret !== undefined || b.grant_type !== 'urn:ietf:params:oauth:grant-type:device_code') return Response.json({ error: 'incorrect_client_credentials' });
    const d = deviceCodes.get(b.device_code);
    if (!d) return Response.json({ error: 'expired_token' });
    if (d.user === 'deny') return Response.json({ error: 'access_denied' });
    if (++d.polls < 2) return Response.json({ error: 'authorization_pending', interval: 5 });
    deviceCodes.delete(b.device_code);
    const tok = `oauth-${d.user}-${E2E.randomId(12)}`;
    issuedTokens.add(tok);
    return Response.json({ access_token: tok, token_type: 'bearer', scope: '' });
  }
  if (url === 'https://github.com/login/oauth/access_token' && init.method === 'POST') {
    const b = JSON.parse(init.body);
    if (b.client_id !== 'x' || b.client_secret !== CLIENT_SECRET) return Response.json({ error: 'incorrect_client_credentials' });
    const m = /^good-(\d+)$/.exec(b.code);
    if (!m) return Response.json({ error: 'bad_verification_code', error_description: 'The code passed is incorrect or expired.' });
    const tok = `oauth-${m[1]}-${E2E.randomId(12)}`;
    issuedTokens.add(tok);
    return Response.json({ access_token: tok, token_type: 'bearer', scope: '' });
  }
  if (url === 'https://api.github.com/user') {
    const m = /^Bearer (?:oauth|vscode)-(\d+)-/.exec(init.headers.Authorization || '');
    return m && USERS[m[1]] ? Response.json(USERS[m[1]]) : new Response('{"message":"Bad credentials"}', { status: 401 });
  }
  if (url === 'https://api.github.com/applications/x/token' && init.method === 'DELETE') return new Response(null, { status: 204 });
  if (url.startsWith('https://fcm.googleapis.com/fcm/send/')) {
    pushCalls.push({ url, init });
    return new Response(null, { status: url.endsWith('/gone') ? 410 : 201 });
  }
  throw new Error('unexpected fetch ' + url);
}

// ------------------------------------------------------------------ helpers
let relay, base, dataFile;
let ipN = 0;
const freshIp = () => `198.51.100.${++ipN}`;

async function api(pathname, { method = 'GET', body, token, ip = freshIp(), headers = {} } = {}) {
  const h = { 'X-Forwarded-For': `6.6.6.6, ${ip}`, ...headers };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (token) h.Authorization = 'Bearer ' + token;
  const r = await fetch(base + pathname, { method, headers: h, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)), redirect: 'manual' });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* html */ }
  return { status: r.status, headers: r.headers, text, json };
}

async function startOAuth(ret = RETURN, extra = '') {
  const r = await api(`/auth/github?return=${encodeURIComponent(ret)}${extra}`);
  assert.equal(r.status, 302, r.text);
  const loc = new URL(r.headers.get('location'));
  return { loc, state: loc.searchParams.get('state') };
}

/** Full phone sign-in: GitHub OAuth -> relay_login code in the fragment. */
async function getLoginCode(userId, ret = RETURN, extra = '') {
  const { state } = await startOAuth(ret, extra);
  const cb = await api(`/auth/github/callback?code=good-${userId}&state=${encodeURIComponent(state)}`);
  assert.equal(cb.status, 302, cb.text);
  const back = cb.headers.get('location');
  assert.ok(back.startsWith(ret + '#relay_login='), back);
  const frag = new URLSearchParams(back.slice(back.indexOf('#') + 1));
  return { code: frag.get('relay_login'), relayUrl: frag.get('relay') };
}

async function phone(userId, name = 'Pixel') {
  const kp = await E2E.generateKeyPair(false);
  const { code } = await getLoginCode(userId);
  const r = await api('/api/login', { method: 'POST', body: { code, name, publicKey: kp.publicKey } });
  assert.equal(r.status, 200, r.text);
  return { ...r.json, publicKey: kp.publicKey };
}

/** Computer sign-in through the GitHub device flow; returns the final poll response. */
async function computerRaw(userId, name, publicKey, token, ip = freshIp()) {
  nextDeviceUser = userId;
  const s = await api('/api/login/device', { method: 'POST', body: {}, ip });
  if (s.status !== 200) return s;
  let r;
  for (let i = 0; i < 5; i++) {
    r = await api('/api/login/device/poll', { method: 'POST', body: { handle: s.json.handle, kind: 'computer', name, publicKey, token }, ip });
    if (r.status !== 202) break;
  }
  return r;
}
async function computer(userId, name = 'Laptop', publicKey, token) {
  publicKey = publicKey || (await E2E.generateKeyPair(true)).publicKey;
  const r = await computerRaw(userId, name, publicKey, token);
  assert.equal(r.status, 200, r.text);
  return { ...r.json, publicKey };
}

/** A device socket that queues frames and can wait for one matching a predicate. */
function connect(token) {
  const ws = new WebSocket(base.replace(/^http/, 'ws') + '/ws', ['tetherline-relay', 'rt.' + token]);
  const frames = [];
  const waiters = [];
  const s = {
    ws, frames,
    opened: new Promise((res, rej) => { ws.addEventListener('open', () => res(true)); ws.addEventListener('close', () => res(false)); ws.addEventListener('error', () => {}); }),
    closed: new Promise(res => ws.addEventListener('close', e => res(e.code))),
    send: obj => ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj)),
    next(pred = () => true, ms = 2000) {
      const i = frames.findIndex(pred);
      if (i >= 0) return Promise.resolve(frames.splice(i, 1)[0]);
      return new Promise((res, rej) => {
        const w = { pred, res };
        waiters.push(w);
        setTimeout(() => { const k = waiters.indexOf(w); if (k >= 0) { waiters.splice(k, 1); rej(new Error('timeout waiting for frame')); } }, ms);
      });
    },
    /** Resolves true if no matching frame arrives within `ms`. */
    async none(pred = () => true, ms = 300) {
      try { await s.next(pred, ms); return false; } catch { return true; }
    },
    close: () => ws.close(),
  };
  ws.addEventListener('message', e => {
    const f = JSON.parse(e.data);
    const k = waiters.findIndex(w => w.pred(f));
    if (k >= 0) waiters.splice(k, 1)[0].res(f); else frames.push(f);
  });
  return s;
}

const OWN_SCRATCH = !process.env.TETHERLINE_TEST_DIR;
const SCRATCH = process.env.TETHERLINE_TEST_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'tetherline-relay-test-'));

before(async () => {
  fs.mkdirSync(SCRATCH, { recursive: true });
  dataFile = path.join(SCRATCH, `relay-${process.pid}-${Date.now()}.json`);
  relay = await startRelay({
    port: 0, host: '127.0.0.1', dataFile, fetch: fakeGitHub,
    env: { GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: CLIENT_SECRET, STATE_SECRET, RETURN_URLS: `${RETURN},tetherline://auth`, TRUST_PROXY: '1', MAX_DEVICES: '4', LOGIN_PER_MINUTE: '20', PUBLIC_URL: '' },
  });
  base = `http://127.0.0.1:${relay.port}`;
});
after(async () => {
  if (relay) await relay.close();
  if (OWN_SCRATCH) fs.rmSync(SCRATCH, { recursive: true, force: true });
});

// ------------------------------------------------------------------ pure helpers
describe('core helpers', () => {
  test('allowedReturn only accepts normalized URLs under a configured prefix', () => {
    const list = ['https://app.example/tetherline/', 'tetherline://auth', 'https://b.example/app'];
    assert.ok(allowedReturn('https://app.example/tetherline/', list));
    assert.ok(allowedReturn('https://app.example/tetherline/index.html?x=1', list));
    assert.ok(allowedReturn('tetherline://auth', list));
    assert.ok(allowedReturn('tetherline://auth?x', list));
    assert.ok(allowedReturn('https://b.example/app/x', list));
    for (const bad of ['https://evil.example/', 'https://app.example/tetherline/../evil/', 'https://app.example/tetherline/%2e%2e/evil/',
      'https://app.example/tetherline/#x', 'tetherline://authx', 'tetherline://auth.evil/', 'https://b.example/app.evil/', 'https://b.example/appx',
      'https://user:pw@app.example/tetherline/', 'https://APP.example/tetherline/', 'https://app.example/tetherline/\nx', 'javascript:alert(1)//', '', null, 'x'.repeat(600)]) {
      assert.equal(allowedReturn(bad, list), false, String(bad).slice(0, 80));
    }
  });
  test('parseReturnUrls drops dangerous or plain-http prefixes', () => {
    assert.deepEqual(parseReturnUrls('https://a.example/, javascript:alert(1), data:text/html,x, http://evil.example/, http://127.0.0.1:5173/, tetherline://auth, https://a.example/#x'),
      ['https://a.example/', 'http://127.0.0.1:5173/', 'tetherline://auth']);
  });
  test('Limiter counts and peeks', () => {
    const l = new Limiter(2, 60000);
    assert.equal(l.blocked('k'), false);
    assert.equal(l.hit('k'), true); assert.equal(l.hit('k'), true);
    assert.equal(l.blocked('k'), true);
    assert.equal(l.hit('k'), false);
  });
});

// ------------------------------------------------------------------ HTTP
describe('info and OAuth start', () => {
  test('info endpoint', async () => {
    const r = await api('/api/info');
    assert.equal(r.status, 200);
    assert.equal(r.json.app, 'tetherline-relay');
    assert.equal(r.json.github, true);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('cache-control'), 'no-store');
  });

  test('/auth/github rejects disallowed return URLs', async () => {
    for (const ret of ['https://evil.example/', 'https://app.example/tetherline/../x/', 'https://app.example/tetherline/#frag', 'tetherline://authevil', '']) {
      const r = await api(`/auth/github?return=${encodeURIComponent(ret)}`);
      assert.equal(r.status, 400, ret);
      assert.equal(r.headers.get('location'), null);
    }
    const bad = await api(`/auth/github?return=${encodeURIComponent(RETURN)}&challenge=short`);
    assert.equal(bad.status, 400);
    // App links can be claimed by any installed app: their codes must be PKCE-bound.
    const noPkce = await api(`/auth/github?return=${encodeURIComponent('tetherline://auth')}`);
    assert.equal(noPkce.status, 400);
    assert.match(noPkce.json.error, /PKCE/);
  });

  test('/auth/github redirects to GitHub with a signed state', async () => {
    const { loc, state } = await startOAuth();
    assert.equal(loc.origin + loc.pathname, 'https://github.com/login/oauth/authorize');
    assert.equal(loc.searchParams.get('client_id'), 'x');
    assert.equal(loc.searchParams.get('redirect_uri'), `${base}/auth/github/callback`);
    assert.equal(loc.searchParams.get('scope'), '');
    assert.equal(loc.searchParams.has('client_secret'), false);
    assert.match(state, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    assert.equal(loc.toString().includes(CLIENT_SECRET), false);
  });
});

describe('OAuth callback', () => {
  test('bad, tampered or expired state is refused (HTML, no redirect)', async () => {
    const { state } = await startOAuth();
    const [body, sig] = state.split('.');
    const forged = Buffer.from(JSON.stringify({ ret: 'https://evil.example/', v: 1, exp: Date.now() + 60000, n: 'x' })).toString('base64url') + '.' + sig;
    const expired = await signState(STATE_SECRET, { ret: RETURN }, -1000);
    const otherKey = await signState('another-secret-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', { ret: RETURN });
    for (const st of ['', 'garbage', `${body}.${sig}x`, forged, expired, otherKey, `${body}.${sig}.extra`]) {
      const r = await api(`/auth/github/callback?code=good-1001&state=${encodeURIComponent(st)}`);
      assert.equal(r.status, 400, st);
      assert.equal(r.headers.get('location'), null);
      assert.match(r.headers.get('content-type'), /text\/html/);
      assert.match(r.text, /Sign-in expired/);
    }
  });

  test('a GitHub code that fails, or a cancelled sign-in, gives an error page', async () => {
    const { state } = await startOAuth();
    const r = await api(`/auth/github/callback?code=nope&state=${encodeURIComponent(state)}`);
    assert.equal(r.status, 400);
    assert.match(r.text, /Sign-in failed/);
    const c = await api(`/auth/github/callback?error=access_denied&state=${encodeURIComponent(state)}`);
    assert.equal(c.status, 400);
    assert.match(c.text, /cancelled/);
  });

  test('full flow: relay_login code in the fragment, single use, GitHub token revoked', async () => {
    const before = ghCalls.length;
    const { code, relayUrl } = await getLoginCode(1001);
    assert.equal(relayUrl, base);
    assert.match(code, /^gh1001\.[A-Za-z0-9_-]{32}$/);
    // The OAuth token was used once, then revoked with Basic auth (never in a URL).
    const calls = ghCalls.slice(before);
    const revoke = calls.find(c => c.init.method === 'DELETE');
    assert.ok(revoke, 'token revoked');
    assert.equal(revoke.init.headers.Authorization, 'Basic ' + Buffer.from(`x:${CLIENT_SECRET}`).toString('base64'));
    assert.ok(issuedTokens.has(JSON.parse(revoke.init.body).access_token));
    for (const c of calls) for (const t of issuedTokens) assert.equal(c.url.includes(t), false);

    const kp = await E2E.generateKeyPair(false);
    const r = await api('/api/login', { method: 'POST', body: { code, name: 'Pixel <b>8</b>', publicKey: kp.publicKey } });
    assert.equal(r.status, 200, r.text);
    assert.match(r.json.token, /^gh1001\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{43}$/);
    assert.equal(r.json.device.kind, 'phone');
    assert.equal(r.json.device.name, 'Pixel b8b');
    assert.deepEqual(r.json.account, { login: 'alice', name: 'Alice script', avatar: 'https://avatars.githubusercontent.com/u/1001?v=4' });
    const again = await api('/api/login', { method: 'POST', body: { code, name: 'Pixel', publicKey: kp.publicKey } });
    assert.equal(again.status, 401);
  });

  test('app deep link return gets an escaped HTML hand-off page', async () => {
    const { state } = await startOAuth('tetherline://auth', `&challenge=${await sha256(E2E.randomId(32))}`);
    const r = await api(`/auth/github/callback?code=good-1001&state=${encodeURIComponent(state)}`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
    assert.match(r.text, /background:#f9bb1f/, 'app palette');
    assert.match(r.text, /href="tetherline:\/\/auth#relay_login=gh1001\.[A-Za-z0-9_-]{32}&amp;relay=/);
    assert.match(r.text, /Signed in as @alice/);
  });

  test('login code expires after 2 minutes', async () => {
    const { code } = await getLoginCode(1001);
    const kp = await E2E.generateKeyPair(false);
    const realNow = Date.now;
    Date.now = () => realNow() + 2 * 60 * 1000 + 1000;
    try {
      const r = await api('/api/login', { method: 'POST', body: { code, name: 'Late', publicKey: kp.publicKey } });
      assert.equal(r.status, 401);
    } finally { Date.now = realNow; }
  });

  test('invalid public key is refused before the code is spent', async () => {
    const { code } = await getLoginCode(1001);
    const bad = await api('/api/login', { method: 'POST', body: { code, name: 'X', publicKey: 'A'.repeat(87) } });
    assert.equal(bad.status, 400);
    const kp = await E2E.generateKeyPair(false);
    const ok = await api('/api/login', { method: 'POST', body: { code, name: 'X', publicKey: kp.publicKey } });
    assert.equal(ok.status, 200);
    await api('/api/devices/self', { method: 'DELETE', token: ok.json.token });
  });

  test('PKCE: a code bound to a challenge needs the matching verifier', async () => {
    const verifier = E2E.randomId(32);
    const challenge = await sha256(verifier);
    const kp = await E2E.generateKeyPair(false);
    const a = await getLoginCode(1001, RETURN, `&challenge=${challenge}`);
    const missing = await api('/api/login', { method: 'POST', body: { code: a.code, name: 'P', publicKey: kp.publicKey } });
    assert.equal(missing.status, 401);
    const retry = await api('/api/login', { method: 'POST', body: { code: a.code, name: 'P', publicKey: kp.publicKey, verifier } });
    assert.equal(retry.status, 401, 'a wrong attempt spends the code');
    const b = await getLoginCode(1001, RETURN, `&challenge=${challenge}`);
    const wrong = await api('/api/login', { method: 'POST', body: { code: b.code, name: 'P', publicKey: kp.publicKey, verifier: E2E.randomId(32) } });
    assert.equal(wrong.status, 401);
    const c = await getLoginCode(1001, RETURN, `&challenge=${challenge}`);
    const ok = await api('/api/login', { method: 'POST', body: { code: c.code, name: 'P', publicKey: kp.publicKey, verifier } });
    assert.equal(ok.status, 200, ok.text);
    await api('/api/devices/self', { method: 'DELETE', token: ok.json.token });
  });
});

describe('computers and tokens', () => {
  test('device flow signs a computer in; the same id needs the current token, a public key is not enough', async () => {
    const before = ghCalls.length;
    const c1 = await computer(1001, 'Desk');
    assert.equal(c1.device.kind, 'computer');
    assert.equal(c1.account.login, 'alice');
    // The device flow never sends the client secret, and the OAuth token is revoked afterwards.
    const calls = ghCalls.slice(before);
    for (const c of calls.filter(c => c.url.startsWith('https://github.com/'))) assert.ok(!String(c.init.body).includes(CLIENT_SECRET));
    assert.ok(calls.some(c => c.url === 'https://api.github.com/applications/x/token' && c.init.method === 'DELETE'));
    const c2 = await computer(1001, 'Desk renamed', c1.publicKey, c1.token);
    assert.equal(c2.device.id, c1.device.id);
    assert.equal(c2.device.name, 'Desk renamed');
    assert.notEqual(c2.token, c1.token);
    // The old token is replaced.
    assert.equal((await api('/api/me', { token: c1.token })).status, 401);
    const me = await api('/api/me', { token: c2.token });
    assert.equal(me.status, 200);
    assert.equal(me.json.id, c1.device.id);
    // Someone in the account who only knows the public key (everyone sees it in presence) gets a
    // new device, and the real computer keeps working.
    const thief = await computer(1001, 'Thief', c1.publicKey);
    assert.notEqual(thief.device.id, c1.device.id);
    assert.equal((await api('/api/me', { token: c2.token })).status, 200);
    // A token of another device, or of another account, proves nothing either.
    const other = await computer(1001, 'Other', c1.publicKey, thief.token.replace(thief.device.id, c1.device.id));
    assert.notEqual(other.device.id, c1.device.id);
    await api('/api/devices/self', { method: 'DELETE', token: thief.token });
    await api('/api/devices/self', { method: 'DELETE', token: other.token });
    // Never echoes the stored hash.
    const list = await api('/api/devices', { token: c2.token });
    assert.equal(list.status, 200);
    assert.equal(list.json.you, c1.device.id);
    assert.equal(list.text.includes('secretHash'), false);
    await api('/api/devices/self', { method: 'DELETE', token: c2.token });
  });

  test('device flow: start answer, refusals and bad handles; GitHub tokens from other apps are never accepted', async () => {
    const s = await api('/api/login/device', { method: 'POST', body: {} });
    assert.equal(s.status, 200, s.text);
    assert.equal(s.json.userCode, 'WDJB-MJHT');
    assert.equal(s.json.verificationUri, 'https://github.com/login/device', 'only GitHub\'s fixed page, never the upstream URL');
    assert.deepEqual([s.json.interval, s.json.expiresIn], [5, 900]);
    const kp = await E2E.generateKeyPair(true);
    // Pending first (the user is still typing the code).
    const p1 = await api('/api/login/device/poll', { method: 'POST', body: { handle: s.json.handle, name: 'X', publicKey: kp.publicKey } });
    assert.equal(p1.status, 202);
    assert.equal(p1.json.pending, true);
    // The user refused on GitHub.
    const denied = await computerRaw('deny', 'X', kp.publicKey);
    assert.equal(denied.status, 403);
    // Handles that aren't ours: garbage, tampered, or an OAuth state (another kind of signed value).
    const { state } = await startOAuth();
    for (const handle of ['', 'garbage', s.json.handle + 'x', state]) {
      const r = await api('/api/login/device/poll', { method: 'POST', body: { handle, name: 'X', publicKey: kp.publicKey } });
      assert.equal(r.status, 410, handle);
    }
    const badKey = await api('/api/login/device/poll', { method: 'POST', body: { handle: s.json.handle, name: 'X', publicKey: 'nope' } });
    assert.equal(badKey.status, 400);
    const g = await api('/api/login/device/poll', { method: 'POST', body: '{not json' });
    assert.equal(g.status, 400);
    // The old endpoint that took any GitHub token (from any app) is gone.
    const old = await api('/api/login/github-token', { method: 'POST', body: { githubToken: 'vscode-1001-abcdefgh', kind: 'computer', name: 'X', publicKey: kp.publicKey } });
    assert.equal(old.status, 410);
  });

  test('only a computer may remove other devices; any device may remove itself', async () => {
    const ph = await phone(1001, 'Phone R');
    const ph2 = await phone(1001, 'Phone R2');
    const pc = await computer(1001, 'PC R');
    const no = await api(`/api/devices/${pc.device.id}`, { method: 'DELETE', token: ph.token });
    assert.equal(no.status, 403);
    assert.equal((await api('/api/me', { token: pc.token })).status, 200, 'the computer is still there');
    assert.equal((await api(`/api/devices/${ph2.device.id}`, { method: 'DELETE', token: ph.token })).status, 403);
    assert.deepEqual((await api(`/api/devices/${ph2.device.id}`, { method: 'DELETE', token: pc.token })).json, { ok: true });
    assert.deepEqual((await api(`/api/devices/${ph.device.id}`, { method: 'DELETE', token: ph.token })).json, { ok: true }, 'itself, by id');
    await api('/api/devices/self', { method: 'DELETE', token: pc.token });
  });

  test('bad device tokens get 401', async () => {
    const c = await computer(1001);
    const [acc, dev, secret] = c.token.split('.');
    const wrongSecret = `${acc}.${dev}.${secret.slice(0, -1)}${secret.endsWith('A') ? 'B' : 'A'}`;
    const otherAccount = `gh2002.${dev}.${secret}`;
    for (const t of ['', 'garbage', wrongSecret, otherAccount, `${acc}.${dev}`, `gh0.${dev}.${secret}`]) {
      assert.equal((await api('/api/devices', { token: t })).status, 401, t);
    }
    assert.equal((await api('/api/devices', { headers: { Authorization: c.token } })).status, 401, 'needs Bearer');
    await api('/api/devices/self', { method: 'DELETE', token: c.token });
    assert.equal((await api('/api/devices', { token: c.token })).status, 401, 'removed device');
  });

  test('device limit per account', async () => {
    const made = [];
    for (let i = 0; i < 4; i++) made.push(await computer(3003, 'C' + i));
    const kp = await E2E.generateKeyPair(true);
    const r = await computerRaw(3003, 'Extra', kp.publicKey);
    assert.equal(r.status, 409);
    // Re-signing in an existing device (with its token) still works at the limit.
    await computer(3003, 'C0 again', made[0].publicKey, made[0].token);
    // Another device may remove one by id; then there is room again.
    const del = await api(`/api/devices/${made[1].device.id}`, { method: 'DELETE', token: made[2].token });
    assert.deepEqual(del.json, { ok: true });
    await computer(3003, 'Extra', kp.publicKey);
  });

  test('per-IP login rate limit', async () => {
    const ip = freshIp();
    let last;
    for (let i = 0; i < 21; i++) last = await api('/api/login', { method: 'POST', body: { code: 'gh1.' + 'A'.repeat(32) }, ip });
    assert.equal(last.status, 429);
    const gt = await api('/api/login/device', { method: 'POST', body: {}, ip });
    assert.equal(gt.status, 429, 'shared budget');
    assert.equal((await api('/api/login', { method: 'POST', body: { code: 'x' } })).status, 400, 'other IPs unaffected');
  });

  test('unknown routes and methods', async () => {
    assert.equal((await api('/nope')).status, 404);
    assert.equal((await api('/api/info', { method: 'POST', body: {} })).status, 401, 'other /api/ calls need a token');
    const o = await api('/api/devices', { method: 'OPTIONS' });
    assert.equal(o.status, 204);
  });
});

// ------------------------------------------------------------------ WebSocket
describe('live socket', () => {
  test('auth via subprotocol: good opens and gets presence, bad is rejected', async () => {
    const c = await computer(1001, 'WS box');
    const good = connect(c.token);
    assert.equal(await good.opened, true);
    assert.equal(good.ws.protocol, 'tetherline-relay');
    const p = await good.next(f => f.t === 'presence');
    const mine = p.devices.find(d => d.id === c.device.id);
    assert.equal(mine.online, true);
    assert.equal(JSON.stringify(p).includes('secretHash'), false);
    good.close();

    for (const t of [c.token.slice(0, -2) + 'zz', 'garbage', `gh2002.${c.device.id}.${c.token.split('.')[2]}`]) {
      const bad = connect(t);
      assert.equal(await bad.opened, false, t);
    }
    const none = new WebSocket(base.replace(/^http/, 'ws') + '/ws', ['tetherline-relay']);
    assert.equal(await new Promise(res => { none.onopen = () => res(true); none.onclose = () => res(false); none.onerror = () => {}; }), false);
    await api('/api/devices/self', { method: 'DELETE', token: c.token });
  });

  test('presence, routing within one account only, offline, ping/pong, sign-out closes 4001', async () => {
    const ph = await phone(1001, 'Phone A');
    const pc = await computer(1001, 'PC A');
    const bobPc = await computer(2002, 'PC B');
    assert.equal(bobPc.account.avatar, '', 'non-GitHub avatar URLs are dropped');

    const sPh = connect(ph.token);
    assert.equal(await sPh.opened, true);
    await sPh.next(f => f.t === 'presence');
    const sBob = connect(bobPc.token);
    assert.equal(await sBob.opened, true);
    const bobPresence = await sBob.next(f => f.t === 'presence');
    assert.deepEqual(bobPresence.devices.map(d => d.id), [bobPc.device.id], 'bob sees only his devices');

    // Computer connects: the phone sees it come online.
    const sPc = connect(pc.token);
    assert.equal(await sPc.opened, true);
    const online = await sPh.next(f => f.t === 'presence' && f.devices.some(d => d.id === pc.device.id && d.online));
    assert.ok(online);
    assert.equal(await sBob.none(f => f.t === 'presence'), true, 'other accounts get no presence');

    // Routing.
    sPh.send({ t: 'msg', to: pc.device.id, data: 'cipher-1' });
    assert.deepEqual(await sPc.next(f => f.t === 'msg'), { t: 'msg', from: ph.device.id, data: 'cipher-1' });
    sPc.send({ t: 'msg', to: ph.device.id, data: 'cipher-2' });
    assert.deepEqual(await sPh.next(f => f.t === 'msg'), { t: 'msg', from: pc.device.id, data: 'cipher-2' });

    // Across accounts: never delivered; the sender just sees "offline".
    sPh.send({ t: 'msg', to: bobPc.device.id, data: 'cross' });
    assert.deepEqual(await sPh.next(f => f.t === 'offline'), { t: 'offline', to: bobPc.device.id });
    sBob.send({ t: 'msg', to: pc.device.id, data: 'cross2' });
    assert.deepEqual(await sBob.next(f => f.t === 'offline'), { t: 'offline', to: pc.device.id });
    assert.equal(await sBob.none(f => f.t === 'msg'), true);
    assert.equal(await sPc.none(f => f.t === 'msg'), true);

    // Offline target of the same account.
    const ph2 = await phone(1001, 'Tablet');
    await sPh.next(f => f.t === 'presence' && f.devices.some(d => d.id === ph2.device.id));   // "added" presence
    sPh.send({ t: 'msg', to: ph2.device.id, data: 'x' });
    assert.deepEqual(await sPh.next(f => f.t === 'offline'), { t: 'offline', to: ph2.device.id });

    // Ping.
    sPh.send({ t: 'ping' });
    assert.deepEqual(await sPh.next(f => f.t === 'pong'), { t: 'pong' });

    // Garbage and oversized frames are ignored; the socket stays usable.
    for (const g of ['not json', '[]', 'null', '42', '{"t":"msg"}', '{"t":"msg","to":123,"data":"x"}', JSON.stringify({ t: 'msg', to: '../../etc', data: 'x' }),
      JSON.stringify({ t: 'msg', to: ph.device.id, data: 'self' }), JSON.stringify({ t: 'msg', to: pc.device.id, data: { obj: 1 } })]) sPh.send(g);
    sPh.send(JSON.stringify({ t: 'msg', to: pc.device.id, data: 'x'.repeat(24 * 1024 * 1024 + 10) }));
    assert.equal(await sPc.none(f => f.t === 'msg', 800), true);
    sPh.send({ t: 'ping' });
    assert.deepEqual(await sPh.next(f => f.t === 'pong', 5000), { t: 'pong' });

    // Disconnect: presence shows the computer offline.
    sPc.close();
    await sPh.next(f => f.t === 'presence' && f.devices.some(d => d.id === pc.device.id && !d.online));

    // Sign out (DELETE self) closes that device's socket with 4001.
    const sPc2 = connect(pc.token);
    assert.equal(await sPc2.opened, true);
    await sPh.next(f => f.t === 'presence' && f.devices.some(d => d.id === pc.device.id && d.online));
    const del = await api('/api/devices/self', { method: 'DELETE', token: pc.token });
    assert.deepEqual(del.json, { ok: true });
    assert.equal(await sPc2.closed, 4001);
    await sPh.next(f => f.t === 'presence' && !f.devices.some(d => d.id === pc.device.id));
    assert.equal(await connect(pc.token).opened, false, 'a removed device cannot reconnect');

    // Removing another device by id (a computer may) also closes it with 4001.
    const sPh2 = connect(ph2.token);
    assert.equal(await sPh2.opened, true);
    const pc3 = await computer(1001, 'PC C');
    await api(`/api/devices/${ph2.device.id}`, { method: 'DELETE', token: pc3.token });
    assert.equal(await sPh2.closed, 4001);
    await api('/api/devices/self', { method: 'DELETE', token: pc3.token });

    sPh.close(); sBob.close();
    await api('/api/devices/self', { method: 'DELETE', token: ph.token });
    await api('/api/devices/self', { method: 'DELETE', token: bobPc.token });
  });

  test('signing a computer in again closes sockets that still use its old token (4002)', async () => {
    const c = await computer(1001, 'Rotating');
    const s = connect(c.token);
    assert.equal(await s.opened, true);
    const c2 = await computer(1001, 'Rotating', c.publicKey, c.token);
    assert.equal(c2.device.id, c.device.id);
    assert.equal(await s.closed, 4002);
    assert.equal(await connect(c.token).opened, false, 'the old token is dead');
    const s2 = connect(c2.token);
    assert.equal(await s2.opened, true);
    s2.close();
    await api('/api/devices/self', { method: 'DELETE', token: c2.token });
  });

  test('a device holds at most a few sockets at once', async () => {
    const c = await computer(1001, 'Many');
    const socks = [];
    for (let i = 0; i < 5; i++) { const s = connect(c.token); assert.equal(await s.opened, true); socks.push(s); }
    const extra = connect(c.token);
    assert.equal(await extra.opened, false);
    for (const s of socks) s.close();
    await api('/api/devices/self', { method: 'DELETE', token: c.token });
  });
});

// ------------------------------------------------------------------ persistence
describe('persistence', () => {
  test('state file holds no raw secrets and is owner-only', async () => {
    const c = await computer(1001, 'Persist');
    const { code } = await getLoginCode(1001);       // left unredeemed on purpose
    await sleep(400);                                 // debounced write
    const raw = fs.readFileSync(dataFile, 'utf8');
    const data = JSON.parse(raw);
    assert.ok(data.gh1001.account);
    assert.equal((fs.statSync(dataFile).mode & 0o777).toString(8), '600');
    const forbidden = [c.token, c.token.split('.')[2], code, code.split('.')[1], CLIENT_SECRET, STATE_SECRET, 'vscode-1001', ...issuedTokens];
    for (const s of forbidden) assert.equal(raw.includes(s), false, 'leaked ' + s.slice(0, 12));
    // Hashes, public keys and profile only.
    const dev = data.gh1001['device:' + c.device.id];
    assert.deepEqual(Object.keys(dev).sort(), ['created', 'id', 'kind', 'lastSeen', 'name', 'publicKey', 'secretHash']);
    assert.equal(dev.secretHash, await sha256(c.token.split('.')[2]));
  });

  test('restart keeps devices (tokens still work)', async () => {
    const c = await computer(2002, 'Survivor');
    await relay.close();
    relay = await startRelay({ port: 0, host: '127.0.0.1', dataFile, fetch: fakeGitHub,
      env: { GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: CLIENT_SECRET, STATE_SECRET, RETURN_URLS: RETURN, TRUST_PROXY: '1', PUBLIC_URL: '' } });
    base = `http://127.0.0.1:${relay.port}`;
    const me = await api('/api/me', { token: c.token });
    assert.equal(me.status, 200);
    assert.equal(me.json.name, 'Survivor');
  });

  test('a corrupt data file stops the relay instead of wiping it', async () => {
    const bad = path.join(SCRATCH, `corrupt-${process.pid}.json`);
    fs.writeFileSync(bad, '{oops');
    await assert.rejects(startRelay({ port: 0, host: '127.0.0.1', dataFile: bad, env: {} }));
    assert.equal(fs.readFileSync(bad, 'utf8'), '{oops');
  });
});

// ------------------------------------------------------------------ Web Push
describe('web push', () => {
  test('only known push services are accepted', () => {
    for (const ok of ['https://fcm.googleapis.com/fcm/send/abc', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://web.push.apple.com/QX', 'https://db5p.notify.windows.com/w/?token=x']) assert.ok(pushEndpointOk(ok), ok);
    for (const bad of ['http://fcm.googleapis.com/x', 'https://evil.example/x', 'https://fcm.googleapis.com.evil.example/x', 'https://user@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://127.0.0.1/x', 'x', null, 'https://fcm.googleapis.com/' + 'a'.repeat(1100)]) assert.equal(pushEndpointOk(bad), false, String(bad).slice(0, 60));
  });

  test('a computer wakes offline phones with an empty, VAPID-signed push', async () => {
    const pc = await computer(4004, 'Desk');
    const p1 = await phone(4004, 'Pixel');
    const p2 = await phone(4004, 'iPad');
    const k = await api('/api/push/key', { token: p1.token });
    assert.equal(k.status, 200, k.text);
    assert.equal(b64u.dec(k.json.key).length, 65, 'uncompressed P-256 point');
    assert.equal((await api('/api/push/key', { token: p2.token })).json.key, k.json.key, 'one key per account');
    assert.equal((await api('/api/push', { method: 'POST', token: p1.token, body: { endpoint: 'https://evil.example/hook' } })).status, 400);
    assert.equal((await api('/api/push', { method: 'POST', token: pc.token, body: { endpoint: 'https://fcm.googleapis.com/fcm/send/pc' } })).status, 403, 'computers get no pushes');
    assert.equal((await api('/api/push', { method: 'POST', token: p1.token, body: { endpoint: 'https://fcm.googleapis.com/fcm/send/p1' } })).status, 200);
    assert.equal((await api('/api/push', { method: 'POST', token: p2.token, body: { endpoint: 'https://fcm.googleapis.com/fcm/send/gone' } })).status, 200);

    // p1 is online: it hears about things over its socket, so only the offline p2 gets a push.
    const s1 = connect(p1.token); assert.ok(await s1.opened);
    const sc = connect(pc.token); assert.ok(await sc.opened);
    pushCalls.length = 0;
    sc.send({ t: 'push' });
    for (let i = 0; i < 40 && !pushCalls.length; i++) await sleep(25);
    assert.deepEqual(pushCalls.map(c => c.url), ['https://fcm.googleapis.com/fcm/send/gone']);
    const c = pushCalls[0];
    assert.equal(c.init.body, undefined, 'no payload');
    assert.equal(c.init.headers.TTL, '3600');
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(c.init.headers.Authorization);
    assert.ok(m, c.init.headers.Authorization);
    assert.equal(m[4], k.json.key);
    const claims = JSON.parse(new TextDecoder().decode(b64u.dec(m[2])));
    assert.equal(claims.aud, 'https://fcm.googleapis.com');
    assert.ok(claims.exp > Date.now() / 1000 && claims.exp <= Date.now() / 1000 + 24 * 3600);
    assert.match(claims.sub, /^https:\/\//);
    const pub = await crypto.subtle.importKey('raw', b64u.dec(m[4]), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, b64u.dec(m[3]), new TextEncoder().encode(`${m[1]}.${m[2]}`)), 'signature verifies with the account key');

    // 410 Gone: the subscription is dropped. A phone can't trigger pushes. p1 offline now gets one.
    s1.close(); await s1.closed;
    for (let i = 0; i < 40; i++) { const d = await api('/api/devices', { token: pc.token }); if (!d.json.devices.find(x => x.id === p1.device.id).online) break; await sleep(25); }
    const sp = connect(p2.token); assert.ok(await sp.opened);
    pushCalls.length = 0;
    sp.send({ t: 'push' });
    await sleep(150);
    assert.equal(pushCalls.length, 0, 'phones cannot wake other devices');
    sp.close(); await sp.closed;
    sc.send({ t: 'push' });
    for (let i = 0; i < 40 && !pushCalls.length; i++) await sleep(25);
    assert.deepEqual(pushCalls.map(x => x.url), ['https://fcm.googleapis.com/fcm/send/p1'], 'gone subscription removed; offline p1 woken');
    // Throttled: a second nudge right away sends nothing.
    pushCalls.length = 0;
    sc.send({ t: 'push' });
    await sleep(150);
    assert.equal(pushCalls.length, 0);
    assert.equal((await api('/api/push', { method: 'DELETE', token: p1.token })).status, 200);
    sc.close();
  });
});

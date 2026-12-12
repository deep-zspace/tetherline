// Cloudflare adapter tests: runs src/worker.mjs against a small in-memory imitation of the
// Workers runtime (Durable Object storage, hibernatable sockets, RPC stubs). It checks the
// wiring (RPC error mapping, account binding, socket tags, 4001 on removal); the real runtime
// is exercised by `wrangler deploy --dry-run` in CI and by the deployed relay.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks, createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const E2E = require('../../extension/web/e2e.js');

// ---- fake runtime ------------------------------------------------------------------------
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'cloudflare:workers') return { url: 'data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }', shortCircuit: true };
    return next(spec, ctx);
  },
});

// Node's Response refuses status 101; Workers uses it (with `webSocket`) to finish an upgrade.
const NodeResponse = globalThis.Response;
globalThis.Response = class extends NodeResponse {
  constructor(body, init = {}) {
    if (init.status === 101) { super(null, { ...init, status: 200 }); Object.defineProperty(this, 'status', { value: 101 }); this.webSocket = init.webSocket; }
    else super(body, init);
  }
  static json(...a) { return NodeResponse.json(...a); }
};

class FakeWS {
  constructor() { this.readyState = 1; this.frames = []; this.att = null; this.code = null; this.tags = []; }
  send(t) { if (this.readyState !== 1) throw new Error('closed'); this.frames.push(JSON.parse(t)); }
  close(code) { if (this.readyState === 3) throw new Error('already closed'); if (this.code === null) this.code = code; this.readyState = 2; }
  serializeAttachment(v) { this.att = structuredClone(v); }
  deserializeAttachment() { return structuredClone(this.att); }
  take(pred) { const i = this.frames.findIndex(pred); return i < 0 ? null : this.frames.splice(i, 1)[0]; }
}
globalThis.WebSocketPair = class { constructor() { this[0] = new FakeWS(); this[1] = new FakeWS(); } };
globalThis.WebSocketRequestResponsePair = class { constructor(req, res) { this.req = req; this.res = res; } };

function fakeStorage() {
  const m = new Map();
  return {
    m,
    async get(k) { return m.has(k) ? structuredClone(m.get(k)) : undefined; },
    async put(k, v) { m.set(k, structuredClone(v)); },
    async delete(k) { return m.delete(k); },
    async list({ prefix = '' } = {}) { return new Map([...m].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, structuredClone(v)])); },
    alarm: null,
    async getAlarm() { return this.alarm; },
    async setAlarm(t) { this.alarm = t; },
  };
}

const { default: worker, AccountRoom } = await import('../src/worker.mjs');

const objects = new Map();   // name -> AccountRoom
const env = {
  GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'worker-client-secret', STATE_SECRET: 'worker-state-secret-0123456789abcdefghij',
  RETURN_URLS: 'https://app.example/tetherline/', MAX_DEVICES: '3',
  ROOMS: {
    idFromName: name => ({ name, equals(o) { return !!o && o.name === name; }, toString() { return 'id-' + name; } }),
    get(id) {
      if (!objects.has(id.name)) {
        const sockets = [];
        const ctx = {
          id, storage: fakeStorage(), sockets, autoResponse: null,
          setWebSocketAutoResponse(p) { this.autoResponse = p; },
          acceptWebSocket(ws, tags) { ws.tags = tags; sockets.push(ws); },
          getWebSockets(tag) { return sockets.filter(w => w.readyState !== 3 && (!tag || w.tags.includes(tag))); },
          getWebSocketAutoResponseTimestamp(ws) { return ws.autoAt || null; },
        };
        objects.set(id.name, new AccountRoom(ctx, env));
      }
      return objects.get(id.name);
    },
  },
};
const execCtx = { waitUntil() {} };

const USERS = { 11: { id: 11, login: 'wally', name: 'Wally', avatar_url: 'https://avatars.githubusercontent.com/u/11' }, 22: { id: 22, login: 'zed', name: 'Zed', avatar_url: '' }, 33: { id: 33, login: 'yan', name: 'Yan', avatar_url: '' } };
let deviceUser = 22;
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  if (url === 'https://github.com/login/device/code') return NodeResponse.json({ device_code: 'dc-' + deviceUser, user_code: 'ABCD-EFGH', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 });
  if (url === 'https://github.com/login/oauth/access_token' && JSON.parse(init.body).device_code) return NodeResponse.json({ access_token: 'oauth-' + JSON.parse(init.body).device_code.slice(3) + '-tok' });
  if (url === 'https://github.com/login/oauth/access_token') { const b = JSON.parse(init.body); return NodeResponse.json(b.client_secret === 'worker-client-secret' && /^good-\d+$/.test(b.code) ? { access_token: 'oauth-' + b.code.slice(5) + '-tok' } : { error: 'bad' }); }
  if (url === 'https://api.github.com/user') { const m = /^Bearer (?:oauth|vscode)-(\d+)-/.exec(init.headers.Authorization); return m && USERS[m[1]] ? NodeResponse.json(USERS[m[1]]) : new NodeResponse('{}', { status: 401 }); }
  if (url.startsWith('https://api.github.com/applications/')) return new NodeResponse(null, { status: 204 });
  throw new Error('unexpected fetch ' + url);
};

const BASE = 'https://relay.example.workers.dev';
async function call(path, { method = 'GET', body, token, headers = {} } = {}) {
  const h = new Headers({ 'CF-Connecting-IP': '203.0.113.9', ...headers });
  if (token) h.set('Authorization', 'Bearer ' + token);
  if (body !== undefined) h.set('Content-Type', 'application/json');
  const r = await worker.fetch(new Request(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }), env, execCtx);
  const text = r.status === 101 ? '' : await r.text();
  let j = null; try { j = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, headers: r.headers, json: j, text, webSocket: r.webSocket };
}
/** Computer sign-in with the GitHub device flow (the fake GitHub approves at once). */
async function computerRaw(uid, name, publicKey) {
  deviceUser = uid;
  const s = await call('/api/login/device', { method: 'POST', body: {} });
  assert.equal(s.status, 200, s.text);
  return call('/api/login/device/poll', { method: 'POST', body: { handle: s.json.handle, name, publicKey } });
}
async function computer(uid, name) {
  const { publicKey } = await E2E.generateKeyPair(true);
  const r = await computerRaw(uid, name, publicKey);
  assert.equal(r.status, 200, r.text);
  return r.json;
}
/** Upgrade, and return the object-side socket (frames the device would receive land in .frames). */
async function connect(token) {
  const r = await call('/ws', { headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': `tetherline-relay, rt.${token}` } });
  if (r.status !== 101) return { status: r.status };
  const obj = objects.get(token.split('.')[0]);
  const server = obj.ctx.sockets[obj.ctx.sockets.length - 1];
  await new Promise(res => setTimeout(res, 10));   // onOpen runs after the upgrade returns
  return { status: 101, server, obj, protocol: r.headers.get('sec-websocket-protocol'), send: async t => obj.webSocketMessage(server, typeof t === 'string' ? t : JSON.stringify(t)) };
}

test('info, and PUBLIC_URL defaults to the request origin', async () => {
  const r = await call('/api/info');
  assert.equal(r.status, 200);
  assert.equal(r.json.github, true);
  const a = await call('/auth/github?return=' + encodeURIComponent('https://app.example/tetherline/'));
  assert.equal(a.status, 302);
  assert.equal(new URL(a.headers.get('location')).searchParams.get('redirect_uri'), BASE + '/auth/github/callback');
});

test('OAuth sign-in through RPC into the account object', async () => {
  const a = await call('/auth/github?return=' + encodeURIComponent('https://app.example/tetherline/'));
  const state = new URL(a.headers.get('location')).searchParams.get('state');
  const cb = await call(`/auth/github/callback?code=good-11&state=${encodeURIComponent(state)}`);
  assert.equal(cb.status, 302);
  const code = new URLSearchParams(cb.headers.get('location').split('#')[1]).get('relay_login');
  const { publicKey } = await E2E.generateKeyPair(false);
  const r = await call('/api/login', { method: 'POST', body: { code, name: 'Phone', publicKey } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.account.login, 'wally');
  assert.equal((await call('/api/login', { method: 'POST', body: { code, name: 'Phone', publicKey } })).status, 401);
  // State lives in the account's own object only, hashed.
  const stored = JSON.stringify([...objects.get('gh11').ctx.storage.m]);
  assert.equal(stored.includes(r.json.token.split('.')[2]), false);
  assert.equal(stored.includes(code.split('.')[1]), false);
});

test('RPC errors keep their HTTP status; unknown ops and wrong accounts are refused', async () => {
  const made = [];
  for (let i = 0; i < 2; i++) made.push(await computer(22, 'Z' + i));
  const { publicKey } = await E2E.generateKeyPair(true);
  // Third device fits (limit 3), fourth gets 409 from inside the object.
  assert.equal((await computerRaw(22, 'Z2', publicKey)).status, 200);
  const k2 = (await E2E.generateKeyPair(true)).publicKey;
  const full = await computerRaw(22, 'Z3', k2);
  assert.equal(full.status, 409);
  assert.match(full.json.error, /already has 3 devices/);
  const obj = objects.get('gh22');
  assert.deepEqual(await obj.op('gh22', 'constructor', []), { ok: false, status: 400, message: 'Unknown operation' });
  assert.equal((await obj.op('gh11', 'devices', [])).status, 400, 'an object only serves its own account');
  assert.equal((await call('/api/devices', { token: made[0].token.replace(/^gh22/, 'gh11') })).status, 401);
});

test('sockets: auth, auto ping, routing per account, offline, 4001 on removal', async () => {
  const a1 = await computer(11, 'A1');
  const a2 = await computer(11, 'A2');
  const z = await computer(33, 'Yx');

  assert.equal((await connect(a1.token.slice(0, -1) + (a1.token.endsWith('A') ? 'B' : 'A'))).status, 401);
  assert.equal((await connect('garbage')).status, 401);
  const plain = await call('/ws');
  assert.equal(plain.status, 426);

  const s1 = await connect(a1.token);
  assert.equal(s1.status, 101);
  assert.equal(s1.protocol, 'tetherline-relay');
  assert.deepEqual(s1.server.tags, [a1.device.id]);
  assert.equal(s1.obj.ctx.autoResponse.req, '{"t":"ping"}');
  assert.ok(s1.server.take(f => f.t === 'presence' && f.devices.find(d => d.id === a1.device.id).online));

  const s2 = await connect(a2.token);
  assert.ok(s1.server.take(f => f.t === 'presence' && f.devices.find(d => d.id === a2.device.id).online));
  const sz = await connect(z.token);
  assert.notEqual(sz.obj, s1.obj, 'different accounts live in different objects');

  await s1.send({ t: 'msg', to: a2.device.id, data: 'c1' });
  assert.deepEqual(s2.server.take(f => f.t === 'msg'), { t: 'msg', from: a1.device.id, data: 'c1' });
  await s1.send({ t: 'msg', to: z.device.id, data: 'cross' });
  assert.deepEqual(s1.server.take(f => f.t === 'offline'), { t: 'offline', to: z.device.id });
  assert.equal(sz.server.take(f => f.t === 'msg'), null);
  await s1.send({ t: 'ping', extra: 1 });
  assert.ok(s1.server.take(f => f.t === 'pong'));
  await s1.send('garbage'); await s1.obj.webSocketMessage(s1.server, new ArrayBuffer(4));

  // Disconnect -> presence offline.
  s2.server.readyState = 3;
  await s2.obj.webSocketClose(s2.server, 1000, '', true);
  assert.ok(s1.server.take(f => f.t === 'presence' && !f.devices.find(d => d.id === a2.device.id).online));

  // Remove a1 from a2's token: a1's socket closes with 4001.
  const del = await call(`/api/devices/${a1.device.id}`, { method: 'DELETE', token: a2.token });
  assert.deepEqual(del.json, { ok: true });
  assert.equal(s1.server.code, 4001);
  assert.equal((await connect(a1.token)).status, 401);
});

test('silent sockets are closed by the alarm (and before the per-device limit), so presence stays true', async () => {
  const c = await computer(33, 'Sleepy');
  const watcher = await computer(33, 'Watcher');
  const w = await connect(watcher.token);
  const s = await connect(c.token);
  assert.equal(s.status, 101);
  assert.ok(s.obj.ctx.storage.alarm > Date.now(), 'an alarm is set while sockets are open');
  // Recent auto-answered pings count as life even with no real frame for a while.
  const realNow = Date.now;
  try {
    const t0 = realNow();
    s.server.autoAt = new Date(t0 + 60000); w.server.autoAt = new Date(t0 + 60000);
    Date.now = () => t0 + 100000;
    await s.obj.alarm();
    assert.equal(s.server.code, null, 'pinged 40 s ago: alive');
    // Then the phone vanishes without a FIN: no pings any more.
    w.server.autoAt = new Date(t0 + 190000);
    Date.now = () => t0 + 200000;
    w.server.take(() => true); while (w.server.take(() => true)) { /* drain */ }
    await s.obj.alarm();
    assert.equal(s.server.code, 1001);
    assert.ok(w.server.take(f => f.t === 'presence' && !f.devices.find(d => d.id === c.device.id).online), 'others see it go offline');
    assert.equal(w.server.code, null);
    assert.ok(s.obj.ctx.storage.alarm > t0 + 200000, 're-armed while a socket is still open');
    // Five dead sockets don't lock the device out: they are reaped before the limit is checked.
    const dead = [];
    for (let i = 0; i < 5; i++) { const d = await connect(c.token); assert.equal(d.status, 101); dead.push(d); }
    Date.now = () => t0 + 400000;
    w.server.autoAt = new Date(t0 + 399000);
    const fresh = await connect(c.token);
    assert.equal(fresh.status, 101);
    for (const d of dead) assert.equal(d.server.code, 1001);
  } finally { Date.now = realNow; }
});

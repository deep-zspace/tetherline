// Tetherline Relay on Cloudflare Workers (free plan friendly).
//
//  - One Durable Object per GitHub account (class AccountRoom, SQLite-backed). It owns that
//    account's devices, sign-in codes and live sockets, so routing can never cross accounts:
//    a socket only ever lives in its own account's object.
//  - Sockets use the WebSocket Hibernation API: an idle account costs nothing, and pings are
//    answered by the runtime without waking the object. Because those pings never reach us, an
//    alarm (only while sockets are open) closes sockets that have gone silent, the way node.mjs
//    does: otherwise a phone that vanished without a FIN would stay "online" and use up its
//    device's socket slots.
//  - The Worker runs the shared HTTP routes (core.mjs) and reaches each account's Room through
//    Durable Object RPC; /ws upgrades go to the object named by the token's account id.
//
// Config (wrangler.toml vars / secrets): PUBLIC_URL, RETURN_URLS, GITHUB_CLIENT_ID,
// GITHUB_CLIENT_SECRET (secret), STATE_SECRET (secret), optional MAX_DEVICES, LOGIN_PER_MINUTE.
import { DurableObject } from 'cloudflare:workers';
import { Room, routeHttp, loadConfig, parseToken, tokenFromProtocols, isAccountId, Limiter, Budget, json, httpError, MAX_SOCKETS_PER_DEVICE } from './core.mjs';

/** Room methods the Worker may call over RPC (everything else on the object stays private). */
const ROOM_OPS = ['account', 'setAccount', 'newLoginCode', 'redeemLoginCode', 'addDevice', 'authenticate', 'devices', 'removeDevice', 'pushKey', 'setPush', 'clearPush'];
const OPEN = 1;
const SILENT_MS = 75000;        // no frame and no auto-answered ping for this long: the socket is dead
const REAP_EVERY_MS = 60000;    // alarm period while any socket is open
const TOUCH_MS = 20000;         // how often a socket's attachment records real traffic

export class AccountRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.rooms = new Map();
    this.closing = new WeakSet();   // sockets whose close we're handling (may still be listed)
    this.budgets = new WeakMap();   // per-socket message budget (resets when the object hibernates: that means it was idle)
    // '{"t":"ping"}' is exactly what devices send every 25 s; the runtime answers it without waking us.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
  }

  /** The Room for `accountId`, after checking this object really is that account's object. */
  room(accountId) {
    let r = this.rooms.get(accountId);
    if (r) return r;
    if (!isAccountId(accountId) || !this.ctx.id.equals(this.env.ROOMS.idFromName(accountId))) throw httpError(400, 'Wrong account');
    const storage = this.ctx.storage;
    const store = {
      get: k => storage.get(k),
      put: (k, v) => storage.put(k, v),
      delete: k => storage.delete(k),
      // Durable Object input gates keep other events out between these two storage calls,
      // so a sign-in code can only be taken once.
      async take(k) { const v = await storage.get(k); if (v !== undefined) await storage.delete(k); return v; },
      async list(prefix) { return [...(await storage.list({ prefix })).entries()]; },
    };
    const net = {
      sockets: deviceId => (deviceId ? this.ctx.getWebSockets(deviceId) : this.ctx.getWebSockets())
        .filter(ws => ws.readyState === OPEN && !this.closing.has(ws))
        .map(ws => ({ ws, deviceId: (ws.deserializeAttachment() || {}).deviceId })),
      send: (ws, text) => { try { ws.send(text); } catch { /* socket already gone */ } },
      close: (ws, code) => { try { ws.close(code, code === 4001 ? 'removed' : ''); } catch { /* already closed */ } },
    };
    r = new Room(accountId, store, net, { maxDevices: loadConfig(this.env).maxDevices });
    this.rooms.set(accountId, r);
    return r;
  }

  /**
   * RPC entry point for the Worker. Errors come back as values: RPC keeps only an error's
   * message, and the HTTP status matters to the caller. Unexpected errors stay generic.
   */
  async op(accountId, name, args) {
    if (!ROOM_OPS.includes(name) || !Array.isArray(args)) return { ok: false, status: 400, message: 'Unknown operation' };
    try {
      return { ok: true, value: await this.room(accountId)[name](...args) };
    } catch (e) {
      return e && e.status ? { ok: false, status: e.status, message: e.message } : { ok: false, status: 500, message: 'Relay error' };
    }
  }

  /** WebSocket upgrade, forwarded by the Worker. The token is checked here, against this account. */
  async fetch(request) {
    if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') return json(426, { error: 'Expected a WebSocket' });
    const t = parseToken(tokenFromProtocols(request.headers.get('Sec-WebSocket-Protocol')));
    let room = null;
    try { room = t && this.room(t.accountId); } catch { room = null; }
    const me = room && await room.authenticate(t.deviceId, t.secret);
    if (!me) return new Response(null, { status: 401 });
    // Dead sockets left by network changes must not count against the limit.
    await this.reap();
    if (room.net.sockets(me.id).length >= MAX_SOCKETS_PER_DEVICE) return new Response(null, { status: 429 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [me.id]);          // tag = device id, for getWebSockets(deviceId)
    server.serializeAttachment({ accountId: t.accountId, deviceId: me.id, last: Date.now() });
    room.onOpen(me.id).catch(() => {});
    await this.armAlarm();
    return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': 'tetherline-relay' } });
  }

  async webSocketMessage(ws, message) {
    const a = ws.deserializeAttachment();
    if (!a || typeof message !== 'string') return;      // binary frames aren't part of the protocol
    // Record real traffic now and then (writing the attachment on every frame would cost more).
    if (Date.now() - (a.last || 0) > TOUCH_MS) { a.last = Date.now(); try { ws.serializeAttachment(a); } catch { /* closing */ } }
    let b = this.budgets.get(ws);
    if (!b) this.budgets.set(ws, b = new Budget());
    if (!b.take(message.length)) { try { ws.close(4008, 'rate limit'); } catch { /* already closed */ } return; }
    try { await this.room(a.accountId).onMessage(a.deviceId, ws, message); } catch { /* malformed frames are dropped */ }
  }

  async webSocketClose(ws) { await this.gone(ws); }
  async webSocketError(ws) { await this.gone(ws); }

  /** When we last heard from a socket: its last real frame or the last ping the runtime answered. */
  lastHeard(ws) {
    let t = (ws.deserializeAttachment() || {}).last || 0;
    try {
      const auto = typeof this.ctx.getWebSocketAutoResponseTimestamp === 'function' ? this.ctx.getWebSocketAutoResponseTimestamp(ws) : null;
      if (auto) t = Math.max(t, auto.getTime());
    } catch { /* unknown socket */ }
    return t;
  }

  /** Closes sockets that went silent (devices ping every 25 s); presence is broadcast again by gone(). */
  async reap() {
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== OPEN || this.closing.has(ws)) continue;
      if (now - this.lastHeard(ws) > SILENT_MS) await this.gone(ws, 1001);
    }
  }

  async armAlarm() {
    try { if ((await this.ctx.storage.getAlarm()) == null) await this.ctx.storage.setAlarm(Date.now() + REAP_EVERY_MS); } catch { /* best effort */ }
  }

  async alarm() {
    await this.reap();
    // Only keep waking up while there is something to watch: an idle account costs nothing.
    if (this.ctx.getWebSockets().some(ws => ws.readyState === OPEN && !this.closing.has(ws))) {
      try { await this.ctx.storage.setAlarm(Date.now() + REAP_EVERY_MS); } catch { /* best effort */ }
    }
  }

  async gone(ws, code = 1000) {
    if (this.closing.has(ws)) return;
    this.closing.add(ws);
    try { ws.close(code, code === 1001 ? 'silent' : 'bye'); } catch { /* already closed (auto-reply) */ }
    const a = ws.deserializeAttachment();
    if (a) { try { await this.room(a.accountId).onClose(a.deviceId); } catch { /* best effort */ } }
  }
}

/** The Worker-side view of one account's Room: each call is one RPC into that account's object. */
function roomProxy(env, accountId) {
  if (!isAccountId(accountId)) throw httpError(400, 'Invalid account');
  const stub = env.ROOMS.get(env.ROOMS.idFromName(accountId));
  const proxy = {};
  for (const name of ROOM_OPS) {
    proxy[name] = async (...args) => {
      const r = await stub.op(accountId, name, args);
      if (!r.ok) throw httpError(r.status, r.message);
      return r.value;
    };
  }
  return proxy;
}

// Per-isolate limiters: they blunt abuse from one address. For hard limits add a Cloudflare
// rate limiting rule in front (see docs/relay.md).
let limiters = null;

export default {
  async fetch(request, env, ctx) {
    const config = loadConfig(env);
    // On Workers the request URL is the routed hostname, so it is a safe default.
    if (!config.publicUrl) config.publicUrl = new URL(request.url).origin;
    if (!limiters) limiters = { login: new Limiter(config.loginPerMinute, 60 * 1000), fail: new Limiter(60, 10 * 60 * 1000) };
    const ip = request.headers.get('CF-Connecting-IP') || '';
    const pick = key => (key.startsWith('fail:') ? limiters.fail : limiters.login);
    const url = new URL(request.url);

    if (url.pathname === '/ws') {
      if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') return json(426, { error: 'Expected a WebSocket' });
      if (limiters.fail.blocked('fail:' + ip)) return new Response(null, { status: 429 });
      const t = parseToken(tokenFromProtocols(request.headers.get('Sec-WebSocket-Protocol')));
      if (!t) { limiters.fail.hit('fail:' + ip); return new Response(null, { status: 401 }); }
      const res = await env.ROOMS.get(env.ROOMS.idFromName(t.accountId)).fetch(request);
      if (res.status === 401) limiters.fail.hit('fail:' + ip);
      return res;
    }

    return routeHttp(request, {
      config,
      room: accountId => roomProxy(env, accountId),
      fetch: (u, init) => fetch(u, init),
      ip: () => ip,
      limit: key => pick(key).hit(key),
      blocked: key => pick(key).blocked(key),
      waitUntil: p => ctx.waitUntil(p),
    });
  },
};

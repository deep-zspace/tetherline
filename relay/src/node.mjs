// Tetherline Relay for Node (self-hosting, Docker, tests). No dependencies.
//   PUBLIC_URL=https://relay.example.com GITHUB_CLIENT_ID=… GITHUB_CLIENT_SECRET=… STATE_SECRET=… node relay/src/node.mjs
// State is a small JSON file (accounts, device public keys and token hashes; never messages,
// never GitHub tokens, never device tokens or sign-in codes in the clear).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Room, routeHttp, loadConfig, parseToken, tokenFromProtocols, Limiter, Budget, randomId, VERSION, MAX_SOCKETS_PER_DEVICE } from './core.mjs';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
// The Docker image copies the bridge's WebSocket server next to us; in the repo we use it in place.
const WS = require(fs.existsSync(path.join(here, 'ws.cjs')) ? './ws.cjs' : '../../extension/bridge/ws.js');

class FileStore {
  constructor(file) {
    this.file = file; this.data = {};
    if (!file) return;
    let text = null;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    // A corrupt file must stop the relay, not be silently replaced with an empty one (that would
    // sign everyone out on the next write).
    if (text !== null) this.data = JSON.parse(text);
    if (!this.data || typeof this.data !== 'object' || Array.isArray(this.data)) throw new Error(`${file} is not a relay data file`);
    delete this.data._relay;   // an earlier draft kept a signing secret here; secrets don't belong on disk
  }
  room(id) {
    const self = this;
    const has = k => Object.hasOwn(self.data, id) && Object.hasOwn(self.data[id], k);
    return {
      async get(k) { return has(k) ? structuredClone(self.data[id][k]) : undefined; },
      async put(k, v) { (Object.hasOwn(self.data, id) ? self.data[id] : (self.data[id] = {}))[k] = structuredClone(v); self.save(); },
      async delete(k) { if (has(k)) { delete self.data[id][k]; if (!Object.keys(self.data[id]).length) delete self.data[id]; self.save(); } },
      // Synchronous inside: two requests can't both redeem the same sign-in code.
      async take(k) { if (!has(k)) return undefined; const v = self.data[id][k]; this.delete(k); return structuredClone(v); },
      async list(prefix) { return Object.hasOwn(self.data, id) ? Object.entries(self.data[id]).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)]) : []; },
    };
  }
  save() {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; this.write(); }, 200);
  }
  write() {
    // Atomic replace, owner-only permissions: the file holds token hashes and public keys.
    const tmp = `${this.file}.tmp-${process.pid}`;
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
  flush() {
    if (!this.timer) return;
    clearTimeout(this.timer); this.timer = null;
    this.write();
  }
}

export async function startRelay(opts = {}) {
  const env = { ...process.env, ...(opts.env || {}) };
  const store = new FileStore(opts.dataFile === undefined ? (env.DATA_FILE || path.join(process.cwd(), 'relay-data.json')) : opts.dataFile);
  const config = loadConfig(env);
  if (!config.stateSecret) {
    // Kept in memory only. A restart just makes sign-ins started in the last 10 minutes fail
    // with "try again"; set STATE_SECRET to avoid even that.
    config.stateSecret = randomId(32);
  }
  const trustProxy = env.TRUST_PROXY === '1';
  const socketsByRoom = new Map();   // accountId -> Map(ws -> deviceId); only accounts with live sockets
  // Push state, filled only by signed-in devices (bounded by their number), never by anonymous requests.
  const shared = { lastPush: new Map(), vapid: new Map() };
  const pushFetch = opts.fetch || ((u, i) => fetch(u, i));

  // Rooms are cheap views over the store and the socket map, made per call: nothing is cached
  // per account id, so unauthenticated requests naming random accounts can't grow memory.
  function room(accountId) {
    return new Room(accountId, store.room(accountId), {
      sockets(deviceId) {
        const socks = socketsByRoom.get(accountId);
        if (!socks) return [];
        const out = [];
        for (const [ws, d] of socks) if (ws.open && (!deviceId || d === deviceId)) out.push({ ws, deviceId: d });
        return out;
      },
      send: (ws, text) => { try { ws.send(text); } catch { /* socket already gone */ } },
      close: (ws, code) => { try { ws.close(code); } catch { /* socket already gone */ } },
    }, { maxDevices: config.maxDevices, shared, fetch: pushFetch });
  }

  const loginLimit = new Limiter(config.loginPerMinute, 60 * 1000);
  const failLimit = new Limiter(60, 10 * 60 * 1000);
  // Behind one reverse proxy, the proxy appends the real client address as the LAST entry;
  // earlier entries are whatever the client sent, so they can't be trusted.
  const ipOf = req => (trustProxy && String(req.headers['x-forwarded-for'] || '').split(',').pop().trim()) || req.socket.remoteAddress || '';
  const ips = new WeakMap();
  const fetchFn = opts.fetch || ((u, i) => fetch(u, i));
  const ctx = {
    config, room, fetch: fetchFn,
    ip: request => ips.get(request) || '',
    limit: key => (key.startsWith('fail:') ? failLimit : loginLimit).hit(key),
    blocked: key => (key.startsWith('fail:') ? failLimit : loginLimit).blocked(key),
  };

  const server = http.createServer(async (req, res) => {
    try {
      const chunks = []; let size = 0;
      for await (const c of req) { size += c.length; if (size > 65536) { res.writeHead(413, { Connection: 'close' }).end(); req.destroy(); return; } chunks.push(c); }
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
      const request = new Request(new URL(req.url, 'http://relay'), { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
      ips.set(request, ipOf(req));
      const response = await routeHttp(request, ctx);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end('{"error":"Relay error"}');
    }
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 15000;
  server.maxConnections = opts.maxConnections || 20000;

  server.on('upgrade', async (req, socket) => {
    socket.on('error', () => {});
    try {
      const url = new URL(req.url, 'http://relay');
      if (url.pathname !== '/ws') return WS.reject(socket, 400);
      const ip = ipOf(req);
      if (failLimit.blocked('fail:' + ip)) return WS.reject(socket, 429);
      const t = parseToken(tokenFromProtocols(req.headers['sec-websocket-protocol']));
      const r = t && room(t.accountId);
      const me = r && await r.authenticate(t.deviceId, t.secret);
      if (!me) { failLimit.hit('fail:' + ip); return WS.reject(socket, 401); }
      if (r.net.sockets(me.id).length >= MAX_SOCKETS_PER_DEVICE) return WS.reject(socket, 429);
      const ws = WS.accept(req, socket, 'tetherline-relay');
      if (!ws) return;
      let socks = socketsByRoom.get(t.accountId);
      if (!socks) socketsByRoom.set(t.accountId, socks = new Map());
      socks.set(ws, me.id);
      const budget = new Budget();
      ws.onmessage = text => {
        if (!budget.take(text.length)) { ws.close(4008); return; }
        r.onMessage(me.id, ws, text).catch(() => {});
      };
      ws.onclose = () => {
        socks.delete(ws);
        if (!socks.size && socketsByRoom.get(t.accountId) === socks) socketsByRoom.delete(t.accountId);
        r.onClose(me.id).catch(() => {});
      };
      r.onOpen(me.id).catch(() => {});
    } catch {
      WS.reject(socket, 400);
    }
  });

  // Server-side keepalive: drop sockets that stopped answering (phones vanish without a FIN).
  const pinger = setInterval(() => {
    for (const socks of socketsByRoom.values()) for (const ws of socks.keys()) {
      if (Date.now() - ws.lastSeen > 75000) ws.close(1001); else ws.ping();
    }
  }, 25000);
  pinger.unref();

  const port = opts.port ?? (parseInt(env.PORT, 10) || 8787);
  const host = opts.host ?? (env.HOST || '0.0.0.0');
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
  const actual = server.address().port;
  if (!config.publicUrl) config.publicUrl = `http://${host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host}:${actual}`;
  return {
    port: actual, config,
    async close() {
      clearInterval(pinger);
      for (const socks of socketsByRoom.values()) for (const ws of socks.keys()) ws.close(1001);
      server.closeAllConnections?.();
      await new Promise(r => server.close(() => r()));
      store.flush();
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  startRelay().then(r => {
    // Configuration only; never tokens or secrets.
    console.log(`Tetherline relay ${VERSION} on port ${r.port}, public URL ${r.config.publicUrl}`);
    if (!r.config.githubClientId || !r.config.githubClientSecret) console.log('  GitHub sign-in is off: set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET');
    if (!/^https:\/\//.test(r.config.publicUrl)) console.log('  Warning: PUBLIC_URL is not https. Put the relay behind HTTPS before using it over the internet.');
    if (!process.env.STATE_SECRET) console.log('  Note: STATE_SECRET is not set; using a random one until restart.');
  }).catch(e => { console.error(e.message); process.exit(1); });
}

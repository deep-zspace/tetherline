'use strict';
/* Tetherline phone app. Plain JS, no build step. */

const $ = s => document.querySelector(s);
const NATIVE = window.TetherlineNative || null;     // injected by the Android app
const E2E = window.TetherlineE2E || null;           // e2e.js: keys, Channel, safety codes (loaded first)
if (/[?&]embed=1/.test(location.search)) document.documentElement.classList.add('embed');

// ================================================================== codes
// Wi-Fi pairing codes are 8 Crockford base32 characters ("K7QF-9XWM", 40 bits). Typed codes are
// normalized like e2e.js does (O→0, I/L→1, separators dropped) so look-alikes never fail.
const CODE_RE = /^[0-9A-HJKMNP-TV-Z]{8}$/;
const normCode = s => (E2E ? E2E.normalizeCode(s) : String(s || '').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, ''));
const codeChars = s => normCode(s).replace(/[^0-9A-HJKMNP-TV-Z]/g, '');
/** Reads `k` from a "#a=1&b=2" style string without URLSearchParams turning '+' into spaces. */
function fragParam(raw, k) {
  const m = String(raw || '').replace(/^#/, '').match(new RegExp('(?:^|&)' + k + '=([^&]*)'));
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}

// ================================================================== icons (one consistent stroke set)
const ICON_PATHS = {
  back: '<path d="M15 18l-6-6 6-6"/>',
  more: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
  settings: '<path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34H9a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87V9a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.55 1z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  slash: '<path d="M15 4L9 20"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  send: '<path d="M12 19V5M5 12l7-7 7 7"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="2"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.5"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 16l-5-5-9 9"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
  computer: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  chevron: '<path d="M9 6l6 6-6 6"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  bell: '<path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
  bellOff: '<path d="M8.7 3.6A6 6 0 0 1 18 8c0 2.8.5 4.8 1.1 6.2M17 17H3s3-2 3-9c0-.6.1-1.2.2-1.7M10.3 21a1.9 1.9 0 0 0 3.4 0M3 3l18 18"/>',
  theme: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  refresh: '<path d="M21 12a9 9 0 0 1-15.4 6.4L3 16M3 12a9 9 0 0 1 15.4-6.4L21 8"/><path d="M21 3v5h-5M3 21v-5h5"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  agents: '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M8 7.5l2.6 8.3M16 7.5l-2.6 8.3M8.5 6h7"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  gauge: '<path d="M12 3a9 9 0 1 0 9 9"/><path d="M12 12l6-6M21 3l-3 3"/>',
  compact: '<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/>',
  sparkle: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  hand: '<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V11M11 10V4.5a1.5 1.5 0 0 1 3 0V11M14 10.5V6a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-7 7h-.6a6 6 0 0 1-4.6-2.2L3.6 15.6a1.6 1.6 0 0 1 2.4-2.1L8 15"/>',
  fastForward: '<path d="M4 6l8 6-8 6zM12 6l8 6-8 6z"/>',
  plan: '<path d="M9 4h6a1 1 0 0 1 1 1v1H8V5a1 1 0 0 1 1-1z"/><path d="M16 5h2a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h2M9 12h6M9 16h4"/>',
  zap: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
  alert: '<path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01"/>',
  ban: '<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>',
  plug: '<path d="M9 2v6M15 2v6M6 8h12v3a6 6 0 0 1-12 0zM12 17v5"/>',
  terminal: '<path d="M4 17l6-5-6-5M12 19h8"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  toBg: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>',
  power: '<path d="M12 3v9"/><path d="M6.4 6.4a8 8 0 1 0 11.2 0"/>',
  phone: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  reply: '<path d="M9 14l-5-5 5-5"/><path d="M4 9h11a5 5 0 0 1 5 5v6"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  away: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5h4"/>',
  link: '<path d="M10 14a5 5 0 0 0 7.1 0l3-3a5 5 0 0 0-7.1-7.1l-1 1M14 10a5 5 0 0 0-7.1 0l-3 3a5 5 0 0 0 7.1 7.1l1-1"/>',
  ultra: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/><path d="M20 3v4M22 5h-4"/>',
  brain: '<path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 3 3h0a3 3 0 0 0 3-3V7a3 3 0 0 0-3-3zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-3 3h0a3 3 0 0 1-3-3"/>',
  // GitHub mark drawn as an outline so it matches the rest of this stroke set.
  github: '<path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21"/>',
  shield: '<path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
  logout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l-5-5 5-5M5 12h11"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
};
function icon(name, cls) {
  return `<svg class="ico ${cls || ''}" viewBox="0 0 24 24" aria-hidden="true">${ICON_PATHS[name] || ICON_PATHS.info}</svg>`;
}

// ================================================================== storage
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};
// Served by a bridge (browser) vs bundled in the Android app (file://) or hosted on its own
// (GitHub Pages build, marked with <meta name="tetherline-hosted">): then every computer is remote.
const HOSTED = !!document.querySelector('meta[name="tetherline-hosted"]');
const SAME_ORIGIN = /^https?:$/.test(location.protocol) && !HOSTED;

// ================================================================== theme
function applyTheme() {
  const t = store.get('cr.theme') || 'dark';
  document.documentElement.dataset.theme = t;
  const dark = t === 'dark' || (t === 'system' && !(window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches));
  if (NATIVE && NATIVE.setDarkBars) NATIVE.setDarkBars(dark);
}
applyTheme();

// ================================================================== computers (hosts)
// Each paired computer: { id, name, base ('' = this page's own bridge), token } (Wi-Fi / Tailscale),
// or { id: 'r:<deviceId>', name, relay: { deviceId } } for a computer reached through the relay.
const DEV_ID_RE = /^[A-Za-z0-9_-]{8,40}$/;
function loadHosts() {
  try {
    const h = JSON.parse(store.get('cr.hosts') || '[]');
    if (!Array.isArray(h)) return [];
    return h.filter(x => x && typeof x.id === 'string' && (x.relay ? DEV_ID_RE.test(x.relay.deviceId) && x.id === 'r:' + x.relay.deviceId : typeof x.token === 'string'));
  } catch { return []; }
}
function saveHosts() {
  store.set('cr.hosts', JSON.stringify(HOSTS.map(h => h.relay
    ? { id: h.id, name: h.name, relay: { deviceId: h.relay.deviceId } }
    : { id: h.id, name: h.name, base: h.base, token: h.token })));
  if (NATIVE && NATIVE.setHasHosts) NATIVE.setHasHosts(hasAny());
}
let HOSTS = loadHosts();
let Relay = null;       // the RelayHub, created once its class is defined (below)
/** Anything to show on the home screen: a paired computer, or a GitHub sign-in (computers may follow). */
const hasAny = () => HOSTS.length > 0 || !!(Relay && Relay.signedIn);
const RT = new Map();   // id -> runtime { es, state, recent, clientId, connected }
let PENDING_PAIR = null, PENDING_ADD = null, PENDING_LOGIN = null, PENDING_ERR = null;
(function readHash() {
  const h = location.hash.replace(/^#/, '');
  const t = fragParam(h, 'token');
  const c = fragParam(h, 'pair') || fragParam(h, 'code');
  const a = fragParam(h, 'add');
  // Back from GitHub sign-in: the one-time code rides in the fragment (never sent to a server).
  if (fragParam(h, 'relay_login')) PENDING_LOGIN = h;
  if (t && SAME_ORIGIN) upsertHost({ base: '', token: t, name: location.hostname });
  // v0.2 single-computer storage
  const legacy = store.get('cr.token');
  if (legacy && SAME_ORIGIN && !HOSTS.length) upsertHost({ base: '', token: legacy, name: location.hostname });
  store.del('cr.token');
  const code = c ? normCode(c) : '';
  if (c && !CODE_RE.test(code)) PENDING_ERR = "That pairing link has an old or broken code. Get a new one in VS Code.";
  else if (a && code) PENDING_ADD = { base: a, code };
  else if (code && SAME_ORIGIN) PENDING_PAIR = code;
  // Codes and keys leave the address bar (and history) right away.
  if (t || c || a || PENDING_LOGIN) history.replaceState(null, '', location.pathname + location.search);
})();

function upsertHost(h) {
  const ex = HOSTS.find(x => x.base === h.base);
  if (ex) { ex.token = h.token; if (h.name) ex.name = h.name; saveHosts(); return ex; }
  const n = { id: 'h' + Math.random().toString(36).slice(2, 9), name: h.name || 'Computer', base: h.base, token: h.token };
  HOSTS.push(n); saveHosts(); return n;
}
function hostById(id) { return HOSTS.find(h => h.id === id) || null; }
function rt(id) { let r = RT.get(id); if (!r) { r = { es: null, state: null, recent: [], clientId: null, connected: false }; RT.set(id, r); } return r; }
function normalizeBase(input) {
  let b = String(input || '').trim();
  if (!b) return null;
  if (!/^https?:\/\//i.test(b)) b = (location.protocol === 'https:' ? 'https://' : 'http://') + b;
  try {
    const u = new URL(b);
    if (!u.hostname) return null;
    const port = u.port || (u.protocol === 'http:' ? '8765' : '');
    return `${u.protocol}//${u.hostname.includes(':') ? '[' + u.hostname + ']' : u.hostname}${port ? ':' + port : ''}`;
  } catch { return null; }
}

// ================================================================== state
const S = {
  loading: false, queued: [], loadToken: 0,
  view: 'home', hostId: null, sid: null,
  controls: null, seen: new Set(), toolResults: new Map(), answers: {},
  draft: null, turnStart: 0, prevState: null, awaiting: null, images: [], addMode: false,
};

const MODES = {   // same names and meanings as the VS Code panel
  default: { label: 'Manual', icon: 'hand', desc: 'Asks before edits and most commands' },
  acceptEdits: { label: 'Accept edits', icon: 'edit', desc: 'Edits and deletes project files without asking' },
  plan: { label: 'Plan', icon: 'plan', desc: 'Explores and presents a plan before editing' },
  auto: { label: 'Auto', icon: 'zap', desc: 'Runs what it judges lower-risk, blocks the rest, rarely asks' },
  dontAsk: { label: "Don't ask", icon: 'ban', desc: 'Denies actions that need approval' },
  bypassPermissions: { label: 'Bypass permissions', icon: 'alert', desc: 'Runs even dangerous commands without asking' },
};
const EFFORT_LABEL = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const FALLBACK_MODELS = [
  { value: 'default', name: 'Default', efforts: EFFORTS },
  { value: 'opus', name: 'Opus', efforts: EFFORTS },
  { value: 'sonnet', name: 'Sonnet', efforts: EFFORTS },
  { value: 'haiku', name: 'Haiku', efforts: EFFORTS },
];
const WHERE = { vscode: 'VS Code', phone: 'Running here', terminal: 'Terminal' };

// ================================================================== api
async function hostApi(h, method, path, body) {
  if (!h) throw new Error('No computer selected');
  if (h.relay) {
    // Relay computers are only reachable over their end-to-end encrypted channel: no HTTP fallback.
    const c = Relay && Relay.channels.get(h.relay.deviceId);
    if (!c || !c.ready) throw new Error(relayBlocked(h, c));
    let res;
    try { res = await c.request(method, path, body); }
    catch (e) { throw new Error(e.message === 'timeout' ? `${h.name} didn't answer in time. Try again.` : relayBlocked(h, c)); }
    if (!res || typeof res.status !== 'number') throw new Error(`${h.name} sent an unexpected answer`);
    if (res.status >= 400) throw new Error((res.body && typeof res.body.error === 'string' && res.body.error) || `HTTP ${res.status}`);
    return res.body || {};
  }
  const live = RT.get(h.id);
  if (live && live.es && live.es.ready && path !== '/api/watch') {
    try {
      const res = await live.es.request(method, path, body);
      if (res.status === 401) { removeHost(h.id, true); throw new Error(`${h.name} no longer accepts this phone. Pair it again.`); }
      if (res.status >= 400) throw new Error((res.body && res.body.error) || `HTTP ${res.status}`);
      return res.body || {};
    } catch (e) { if (e.message !== 'reconnecting' && e.message !== 'timeout') throw e; /* fall through to HTTP */ }
  }
  let r;
  try { r = await fetch(h.base + path, { method, headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); }
  catch { throw new Error(`Can't reach ${h.name}. Is VS Code running and the phone on the same network or Tailscale?`); }
  let j = {};
  try { j = await r.json(); } catch { /* empty */ }
  if (r.status === 401) { removeHost(h.id, true); throw new Error(`${h.name} no longer accepts this phone. Pair it again.`); }
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
const api = (method, path, body) => hostApi(hostById(S.hostId), method, path, body);

function deviceName() {
  if (NATIVE && NATIVE.deviceName) { try { const n = NATIVE.deviceName(); if (n) return n; } catch { /* ignore */ } }
  const ua = navigator.userAgent;
  const m = ua.match(/Android [\d.]+; ([^;)]+?)(?: Build|\))/);
  if (m && m[1] && m[1] !== 'K') return m[1].trim();
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/Android/.test(ua)) return 'Android phone';
  if (/Mac OS X/.test(ua)) return 'Mac browser';
  if (/Windows/.test(ua)) return 'Windows browser';
  return 'Browser';
}

/** Pair with a computer: exchange its one-time code for this device's own key. */
async function pairHost(base, code) {
  let r;
  try { r = await fetch(base + '/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: deviceName() }) }); }
  catch { throw new Error("Can't reach that address. Check it, and that the phone is on the same network or Tailscale."); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Pairing failed');
  let name = 'Computer';
  try { const st = await (await fetch(base + '/api/state', { headers: { Authorization: 'Bearer ' + j.token } })).json(); name = st.host || name; } catch { /* keep default */ }
  const h = upsertHost({ base, token: j.token, name });
  connectHost(h);
  return h;
}
window.onNativePair = async (base, code) => {
  try {
    const c = normCode(code), b = normalizeBase(base);
    if (!CODE_RE.test(c)) throw new Error('That pairing code is not valid. Get a new one in VS Code.');
    if (!b) throw new Error("That address doesn't look right");
    const h = await pairHost(b, c); S.addMode = false; toast(`Paired with ${h.name}`); show('home');
  } catch (e) { toast(e.message, 'error'); }
};

function removeHost(id, revoked) {
  const r = RT.get(id); if (r && r.es) r.es.close(); RT.delete(id);
  HOSTS = HOSTS.filter(h => h.id !== id); saveHosts();
  if (S.hostId === id) { S.hostId = null; if (S.view === 'session') show('home'); }
  if (!hasAny()) show('setup'); else if (S.view === 'home') renderHome();
  if (revoked) toast('A computer removed this phone. Pair again to reconnect.', 'error');
}

// ================================================================== live streams (one per computer)
/** Server-Sent Events over fetch, so the device key travels in a header (never in a URL or log). */
class AuthStream {
  constructor(url, token, on) { this.url = url; this.token = token; this.on = on; this.closed = false; this.delay = 1000; this.connect(); }
  async connect() {
    if (this.closed) return;
    this.ctrl = new AbortController();
    let res;
    try { res = await fetch(this.url, { headers: { Authorization: 'Bearer ' + this.token, Accept: 'text/event-stream' }, signal: this.ctrl.signal, cache: 'no-store' }); }
    catch { return this.retry(); }
    if (res.status === 401) { this.on.unauthorized && this.on.unauthorized(); return; }
    if (!res.ok || !res.body) return this.retry();
    this.delay = 1000;
    this.on.open && this.on.open();
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          let ev = 'message', data = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event: ')) ev = line.slice(7);
            else if (line.startsWith('data: ')) data += (data ? '\n' : '') + line.slice(6);
          }
          if (data && this.on[ev]) { try { this.on[ev](JSON.parse(data)); } catch (e) { console.error(e); } }
        }
      }
    } catch { /* dropped */ }
    this.retry();
  }
  retry() {
    if (this.closed) return;
    this.on.error && this.on.error();
    setTimeout(() => this.connect(), this.delay);
    this.delay = Math.min(this.delay * 2, 15000);
  }
  close() { this.closed = true; try { this.ctrl && this.ctrl.abort(); } catch { /* ignore */ } }
}

/** One live channel per computer: WebSocket first (push + requests), authenticated SSE as fallback. */
class LiveSocket {
  constructor(h, on) {
    this.h = h; this.on = on; this.closed = false; this.delay = 800; this.pending = new Map(); this.seq = 0; this.fails = 0;
    this.connect();
  }
  get ready() { return !!(this.ws && this.ws.readyState === 1); }
  connect() {
    if (this.closed) return;
    if (this.fails >= 2 || typeof WebSocket === 'undefined') return this.fallback();
    const base = this.h.base || location.origin;
    const url = base.replace(/^http/, 'ws') + '/api/ws' + (this.on.watchQuery ? this.on.watchQuery() : '');
    let ws;
    try { ws = new WebSocket(url, ['tetherline', 'cr.' + this.h.token]); } catch { this.fails++; return this.retry(); }
    this.ws = ws;
    let opened = false;
    ws.onopen = () => { opened = true; this.fails = 0; this.delay = 800; this.on.open && this.on.open(); this.lastMsg = Date.now(); };
    ws.onmessage = ev => {
      this.lastMsg = Date.now();
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.e === 'res') { const p = this.pending.get(m.d.id); if (p) { this.pending.delete(m.d.id); clearTimeout(p.t); p.resolve(m.d); } return; }
      const fn = this.on[m.e]; if (fn) { try { fn(m.d); } catch (e) { console.error(e); } }
    };
    ws.onclose = ev => {
      for (const [, p] of this.pending) { clearTimeout(p.t); p.reject(new Error('reconnecting')); }
      this.pending.clear();
      if (this.closed) return;
      if (!opened) this.fails++;
      // 401 during the handshake shows up as a close before open: confirm over HTTP.
      if (!opened && this.on.checkAuth) this.on.checkAuth();
      this.on.error && this.on.error();
      this.retry();
    };
    ws.onerror = () => { /* close follows */ };
    clearInterval(this.watchdog);
    this.watchdog = setInterval(() => { if (this.ready && Date.now() - this.lastMsg > 50000) { try { ws.close(); } catch { /* ignore */ } } }, 10000);
  }
  fallback() {
    if (this.sse) return;
    const base = this.h.base;
    this.sse = new AuthStream(base + '/api/stream' + (this.on.watchQuery ? this.on.watchQuery() : ''), this.h.token, this.on);
  }
  retry() { if (this.closed) return; setTimeout(() => this.connect(), this.delay); this.delay = Math.min(this.delay * 2, 15000); }
  request(method, path, body) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error('timeout')); }, 45000);
      this.pending.set(id, { resolve, reject, t });
      this.ws.send(JSON.stringify({ op: 'req', id, method, path, body }));
    });
  }
  watch(sessionId) { if (this.ready) this.ws.send(JSON.stringify({ op: 'watch', sessionId })); }
  close() { this.closed = true; clearInterval(this.watchdog); try { this.ws && this.ws.close(); } catch { /* ignore */ } if (this.sse) this.sse.close(); }
}

// ================================================================== relay (Sign in with GitHub)
// See docs/relay-protocol.md. The relay only routes ciphertext between devices of one GitHub
// account; every computer still approves this phone once (safety code, built from both keys and
// commit/reveal nonces), the user confirms the code on this phone too, and this phone pins each
// computer's public key on first approval. Pins are only reset by signing out.
const RELAY_TOKEN_RE = /^gh\d{1,15}\.([A-Za-z0-9_-]{8,40})\.[A-Za-z0-9_-]{20,80}$/;
const LOGIN_CODE_RE = /^gh\d{1,15}\.[A-Za-z0-9_-]{20,80}$/;
const PUBKEY_RE = /^[A-Za-z0-9_-]{80,100}$/;          // raw P-256 point, base64url (87 chars)
const MAX_RELAY_FRAME = 32 * 1024 * 1024;
const MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
// Handler names a computer must never trigger by sending an event with that name.
const INTERNAL_HANDLERS = new Set(['open', 'error', 'checkAuth', 'unauthorized', 'watchQuery', 'watchSid']);

/** https only (plain http just for a relay on this machine); no credentials, query or fragment. */
function normalizeRelayUrl(input) {
  const s = String(input || '').trim();
  if (!s || s.length > 300) return null;
  let u;
  try { u = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s); } catch { return null; }
  const loopback = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) return null;
  if (u.username || u.password || u.search || u.hash) return null;
  return (u.origin + u.pathname).replace(/\/+$/, '');
}
const RELAY_DEFAULT = normalizeRelayUrl((document.querySelector('meta[name="tetherline-relay"]') || {}).content);
const relayUrl = () => normalizeRelayUrl(store.get('cr.relayCustom')) || RELAY_DEFAULT;
/** GitHub sign-in needs a relay, WebCrypto (secure pages only) and a way back into the app. */
function canRelaySignIn() {
  if (!relayUrl() || !E2E || !E2E.available()) return false;
  return NATIVE ? typeof NATIVE.openExternal === 'function' : /^https?:$/.test(location.protocol);
}
const cleanName = s => String(s || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60);
/** Only GitHub's avatar host: anything else would let the relay make this phone fetch arbitrary URLs. */
function safeAvatar(u) {
  try { const x = new URL(String(u || '')); return x.protocol === 'https:' && x.hostname === 'avatars.githubusercontent.com' ? x.href : ''; } catch { return ''; }
}
function cleanAccount(a) {
  a = a && typeof a === 'object' ? a : {};
  const login = /^[A-Za-z0-9-]{1,39}$/.test(String(a.login || '')) ? String(a.login) : '';
  return { login, name: cleanName(a.name), avatar: safeAvatar(a.avatar) };
}
function loadRelayState() {
  try {
    const s = JSON.parse(store.get('cr.relay') || 'null');
    const m = s && RELAY_TOKEN_RE.exec(String(s.token || ''));
    if (m && normalizeRelayUrl(s.url) === s.url && m[1] === s.deviceId) return { url: s.url, token: s.token, deviceId: s.deviceId, account: cleanAccount(s.account) };
  } catch { /* corrupt: signed out */ }
  return null;
}
function readMap(k) { try { const m = JSON.parse(store.get(k) || '{}'); return m && typeof m === 'object' && !Array.isArray(m) ? m : {}; } catch { return {}; } }
/** deviceId -> pinned public key of each computer that approved this phone. */
const relayPins = () => readMap('cr.relayPins');
/** deviceId -> public key whose safety code the user confirmed on this phone (pinning requires that tap). */
const relaySeen = () => readMap('cr.relaySeen');
function setMapKey(k, id, v) { const m = readMap(k); if (v == null) delete m[id]; else m[id] = v; store.set(k, JSON.stringify(m)); }

/** This phone's relay key pair. The private key is non-extractable and lives in IndexedDB. */
const PhoneKey = {
  mem: null,
  open() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('no IndexedDB'));
      const r = indexedDB.open('tetherline', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('keys');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error || new Error('IndexedDB failed'));
      r.onblocked = () => reject(new Error('IndexedDB blocked'));
    });
  },
  async tx(mode, fn) {
    const db = await this.open();
    try {
      return await new Promise((resolve, reject) => {
        const t = db.transaction('keys', mode);
        const req = fn(t.objectStore('keys'));
        t.oncomplete = () => resolve(req && req.result);
        t.onerror = t.onabort = () => reject(t.error || new Error('IndexedDB failed'));
      });
    } finally { db.close(); }
  },
  async load() {
    if (this.mem) return this.mem;
    try {
      const v = await this.tx('readonly', s => s.get('phone'));
      if (v && v.privateKey && typeof v.publicKey === 'string' && PUBKEY_RE.test(v.publicKey)) this.mem = v;
    } catch { /* unavailable */ }
    return this.mem;
  },
  /** A fresh key for every sign-in, so each sign-in is a new identity every computer approves. */
  async create() {
    const kp = await E2E.generateKeyPair(false);
    this.mem = { privateKey: kp.privateKey, publicKey: kp.publicKey };
    let persisted = false;
    try { await this.tx('readwrite', s => s.put(this.mem, 'phone')); persisted = true; } catch { /* in memory only */ }
    return { kp: this.mem, persisted };
  },
  async clear() { this.mem = null; try { await this.tx('readwrite', s => s.delete('phone')); } catch { /* nothing stored */ } },
};

const RELAY_STATUS = {
  offline: 'Offline', connecting: 'Connecting', pending: 'Waiting for approval', approved: 'Connected',
  denied: 'Denied', busy: 'Busy', 'key-changed': 'Key changed', unverified: 'Not verified',
};

/**
 * One end-to-end encrypted conversation with one computer. Offers the same interface as
 * LiveSocket (ready, request, watch, close + the handlers connectHost passes), plus `status`:
 * 'offline' | 'connecting' | 'pending' (with `code` once the nonces are exchanged) | 'approved' |
 * 'denied' | 'busy' (too many requests waiting on that computer) | 'key-changed' |
 * 'unverified' (claimed approval without the user confirming a safety code here, or a nonce reveal
 * that didn't match its commitment).
 */
class RelayChannel {
  constructor(hub, deviceId) {
    this.hub = hub; this.deviceId = deviceId; this.name = 'Computer';
    this.publicKey = null; this.online = false; this.status = 'offline'; this.code = null; this.mismatch = false;
    this.on = null; this.ch = null; this.keyFor = null; this.pending = new Map(); this.seq = 0; this.gen = 0; this.tries = 0;
    // Safety code exchange for the current session: { sid, commit, nonce, code }. `approvedWaiting`:
    // the computer said yes, but the user hasn't confirmed the code on this phone yet.
    this.sas = null; this.approvedWaiting = false; this.tampered = false; this.lastHello = 0;
    // seal/open are async: both directions go through queues so counters stay strictly ordered.
    this.sendQ = Promise.resolve(); this.recvQ = Promise.resolve();
  }
  get ready() { return this.status === 'approved' && !!this.ch && this.ch.ready && this.hub.conn === 'open'; }
  attach(on) { this.on = on; if (this.online) this.start(); }
  close() { this.on = null; this.failPending('reconnecting'); }
  blocked() { return this.status === 'key-changed' || this.status === 'unverified'; }

  /** New presence info for this computer. */
  update(d) {
    let pin = relayPins()[this.deviceId];
    // A computer that signed in again gets a new id but keeps its key: that key was already verified.
    if (!pin && Object.values(relayPins()).includes(d.publicKey)) { setMapKey('cr.relayPins', this.deviceId, d.publicKey); pin = d.publicKey; }
    const keyMoved = this.publicKey && this.publicKey !== d.publicKey;
    this.publicKey = d.publicKey;
    if (pin && pin !== d.publicKey) { this.online = !!d.online; this.gen++; clearTimeout(this.helloT); this.setStatus('key-changed'); return; }
    if (this.status === 'key-changed') this.status = 'offline';   // the pinned key is back
    if (d.online && (!this.online || keyMoved)) { this.online = true; this.tries = 0; this.start(); }
    else if (!d.online && this.online) this.setOffline();
  }

  /** (Re)starts the session: derive the pair key if needed, then send a fresh hello. */
  async start() {
    if (this.blocked() && this.status !== 'unverified') return;
    const hub = this.hub;
    if (!this.online || hub.conn !== 'open' || !this.publicKey || !hub.key || !hub.state) { this.setStatus('offline'); return; }
    const gen = ++this.gen;
    clearTimeout(this.helloT); clearTimeout(this.busyT);
    // A new session: the safety code (if any) belonged to the old one's nonces.
    this.sas = null; this.code = null; this.mismatch = false; this.approvedWaiting = false; this.tampered = false;
    this.lastHello = Date.now();
    this.setStatus('connecting');
    try {
      if (this.keyFor !== this.publicKey) {
        const pub = this.publicKey;
        const key = await E2E.deriveKey(hub.key.privateKey, pub, hub.state.deviceId, this.deviceId);
        if (gen !== this.gen) return;
        this.ch = new E2E.Channel({ role: 'phone', myId: hub.state.deviceId, theirId: this.deviceId, key });
        this.keyFor = pub;
      }
      const info = { name: deviceName(), login: (hub.state.account || {}).login || '' };
      await this.enqueue(async () => {
        if (gen !== this.gen) return;
        const data = await this.ch.hello(info);
        if (gen === this.gen) hub.raw({ t: 'msg', to: this.deviceId, data });
      });
      // No answer (computer busy or an older version): ask again, backing off.
      const wait = Math.min(20000 * 2 ** this.tries++, 160000);
      this.helloT = setTimeout(() => { if (gen === this.gen && this.status === 'connecting') this.start(); }, wait);
    } catch (e) { console.error(e); if (gen === this.gen) this.setStatus('offline'); }
  }

  setOffline() {
    this.online = false; this.gen++; clearTimeout(this.helloT);
    if (!this.blocked()) this.setStatus('offline'); else this.failPending('reconnecting');
  }

  setStatus(s) {
    const was = this.status;
    this.status = s;
    if (s !== 'approved') this.failPending('reconnecting');
    if (was !== s) {
      if (s === 'approved' && this.on && this.on.open) this.on.open();
      else if (was === 'approved' && this.on && this.on.error) this.on.error();
    }
    this.hub.changed();
  }

  enqueue(fn) { const p = this.sendQ.then(fn); this.sendQ = p.catch(() => {}); return p; }
  send(m) {
    const gen = this.gen;
    return this.enqueue(async () => {
      if (gen !== this.gen || !this.ready) throw new Error('reconnecting');
      const data = await this.ch.seal(m);
      if (gen !== this.gen || !this.hub.raw({ t: 'msg', to: this.deviceId, data })) throw new Error('reconnecting');
    });
  }
  rpc(payload) {
    if (!this.ready) return Promise.reject(new Error('reconnecting'));
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error('timeout')); this.resync(); }, 45000);
      this.pending.set(id, { resolve, reject, t });
      this.send({ ...payload, id }).catch(e => { const p = this.pending.get(id); if (p) { this.pending.delete(id); clearTimeout(p.t); reject(e); } });
    });
  }
  request(method, path, body) { return this.rpc({ op: 'req', method, path, body }); }
  media(ref) { return this.rpc({ op: 'media', ref }); }
  watch(sessionId) { if (this.ready) this.send({ op: 'watch', sessionId }).catch(() => {}); }
  failPending(why) {
    for (const [, p] of this.pending) { clearTimeout(p.t); p.reject(new Error(why)); }
    this.pending.clear();
  }
  /**
   * An approved session stopped answering. The computer may have restarted its side (its relay
   * socket reconnected without the relay ever reporting it offline, or the relay replayed an old
   * hello): a fresh hello puts both ends back on one session. At most every 10 s.
   */
  resync() {
    if (this.status === 'approved' && this.online && Date.now() - this.lastHello > 10000) this.start();
  }

  recv(data) {
    if (data.length > MAX_RELAY_FRAME) return;
    this.recvQ = this.recvQ.then(async () => {
      if (!this.ch) return;
      const f = await this.ch.open(data);   // null: forged, replayed, stale session or not for us
      if (!f) return;
      if (f.type === 'welcome') await this.onWelcome(f);
      else if (f.type === 'data') this.onData(f.m);
    }).catch(e => console.error(e));
  }

  async onWelcome(f) {
    clearTimeout(this.helloT);
    if (f.status === 'approved') {
      const pin = relayPins()[this.deviceId];
      if (pin && pin !== this.keyFor) { this.setStatus('key-changed'); return; }
      if (!pin) {
        // First approval: only trust a key whose safety code the user confirmed on this phone. A
        // computer (or a relay posing as one) that claims "approved" without that step is refused.
        if (relaySeen()[this.deviceId] !== this.keyFor) {
          // Allowed on the computer before the tap here: wait for the user to confirm the code.
          if (this.code && !this.mismatch && this.sas && this.ch && this.sas.sid === this.ch.sid) { this.approvedWaiting = true; this.setStatus('pending'); return; }
          this.setStatus('unverified'); return;
        }
        setMapKey('cr.relayPins', this.deviceId, this.keyFor);
      }
      this.tries = 0; this.approvedWaiting = false;
      this.setStatus('approved');
    } else if (f.status === 'pending') await this.onPending(f);
    else if (f.status === 'denied') {
      if (f.reason === 'busy') {
        // Too many phones waiting on that computer: no cooldown, so ask again in a while.
        this.setStatus('busy');
        const gen = this.gen;
        clearTimeout(this.busyT);
        this.busyT = setTimeout(() => { if (gen === this.gen && this.status === 'busy') this.start(); }, 60000);
      } else this.setStatus('denied');
    }
  }

  /**
   * Safety code, commit/reveal (E2E.sasCode): the computer first commits to its nonce, we answer
   * with ours, then it reveals its nonce and we check it against the commitment. Only one
   * commitment and one reveal per session are accepted, so a relay in the middle gets one blind
   * guess per session.
   */
  async onPending(f) {
    const ch = this.ch, sid = ch && ch.sid, gen = this.gen;
    if (!sid) return;
    if (typeof f.commit === 'string') {
      if (!/^[A-Za-z0-9_-]{43}$/.test(f.commit) || (this.sas && this.sas.sid === sid)) return;
      const nonce = E2E.randomId(16);
      this.sas = { sid, commit: f.commit, nonce, code: null };
      this.code = null; this.mismatch = false; this.approvedWaiting = false;
      this.setStatus('pending');
      // Not awaited: sending goes through sendQ while we're still inside recvQ.
      this.enqueue(async () => {
        if (gen !== this.gen || this.ch !== ch || ch.sid !== sid) return;
        const data = await ch.seal({ op: 'sas', nonce });
        if (gen === this.gen) this.hub.raw({ t: 'msg', to: this.deviceId, data });
      }).catch(e => console.error(e));
      return;
    }
    if (typeof f.nonce === 'string') {
      const s = this.sas;
      if (!s || s.sid !== sid || s.code || !/^[A-Za-z0-9_-]{16,64}$/.test(f.nonce)) return;
      if (await E2E.commit(f.nonce) !== s.commit) {
        // The reveal doesn't match what was promised: someone changed it on the way.
        this.tampered = true; this.setStatus('unverified'); return;
      }
      const code = await E2E.sasCode(this.hub.key.publicKey, this.keyFor, s.nonce, f.nonce);
      if (this.sas !== s || gen !== this.gen) return;
      s.code = code; this.code = code;
      // The phone shows its own code; the computer's copy is only a cross-check.
      this.mismatch = typeof f.code === 'string' && normCode(f.code) !== normCode(code);
      this.setStatus('pending');
    }
  }

  /** The user tapped "the codes match": only now may this computer's key be pinned. */
  confirmCode() {
    if (this.status !== 'pending' || !this.code || this.mismatch || !this.keyFor) return;
    setMapKey('cr.relaySeen', this.deviceId, this.keyFor);
    if (this.approvedWaiting) {
      setMapKey('cr.relayPins', this.deviceId, this.keyFor);
      this.approvedWaiting = false; this.tries = 0;
      this.setStatus('approved');
    } else this.hub.changed();
  }
  get confirmed() { return !!this.keyFor && relaySeen()[this.deviceId] === this.keyFor; }

  onData(m) {
    if (!m || typeof m !== 'object' || typeof m.e !== 'string') return;
    if (m.e === 'res') {
      const d = m.d && typeof m.d === 'object' ? m.d : {};
      const p = this.pending.get(d.id);
      if (p) { this.pending.delete(d.id); clearTimeout(p.t); p.resolve(d); }
      return;
    }
    if (!this.on || this.status !== 'approved' || INTERNAL_HANDLERS.has(m.e)) return;
    // A new bridge client: tell it which session this phone is looking at (LiveSocket does this in its URL).
    if (m.e === 'hello' && this.on.watchSid) { const w = this.on.watchSid(); if (w) this.watch(w); }
    const fn = Object.prototype.hasOwnProperty.call(this.on, m.e) ? this.on[m.e] : null;
    if (typeof fn === 'function') { try { fn(m.d); } catch (e) { console.error(e); } }
  }
}

/** One WebSocket to the relay for the whole account; one RelayChannel per computer. */
class RelayHub {
  constructor() {
    this.state = loadRelayState(); this.key = null;
    this.ws = null; this.conn = 'off'; this.closed = true; this.delay = 1000;
    this.channels = new Map();
  }
  get signedIn() { return !!this.state; }
  channel(id) { let c = this.channels.get(id); if (!c) { c = new RelayChannel(this, id); this.channels.set(id, c); } return c; }
  attach(h, on) { const c = this.channel(h.relay.deviceId); c.name = h.name; c.attach(on); return c; }

  async start() {
    if (!this.state || !this.closed) return;
    this.key = await PhoneKey.load();
    if (!this.state) return;
    if (!this.key) {
      await relaySignOut({ msg: "This phone's sign-in key wasn't saved (app storage was cleared or isn't available). Sign in with GitHub again." });
      return;
    }
    this.closed = false;
    // One tab per browser talks to the relay. Tabs share this phone's device id and key, and the
    // computer keeps one session per phone, so a second tab's hello would silently cut off the
    // first. Other tabs wait for the lock and show that Tetherline is open elsewhere.
    if (navigator.locks && navigator.locks.request) {
      const run = (this.lockRun || 0) + 1;
      this.lockRun = run;
      this.conn = 'elsewhere'; this.changed();
      navigator.locks.request('tetherline-relay', () => {
        if (this.closed || this.lockRun !== run) return undefined;   // signed out while waiting: let go at once
        return new Promise(release => { this.releaseLock = release; this.connect(); });
      }).catch(e => { console.error(e); if (!this.closed && this.lockRun === run && !this.ws) this.connect(); });
      return;
    }
    this.connect();
  }
  stop() {
    this.closed = true; clearTimeout(this.retryT); clearInterval(this.pingT);
    this.lockRun = (this.lockRun || 0) + 1;
    if (this.releaseLock) { this.releaseLock(); this.releaseLock = null; }
    const ws = this.ws; this.ws = null; this.conn = 'off';
    try { ws && ws.close(1000); } catch { /* ignore */ }
    for (const c of this.channels.values()) c.setOffline();
  }

  connect() {
    if (this.closed || !this.state) return;
    clearTimeout(this.retryT);
    this.conn = 'connecting'; this.changed();
    let ws;
    // The token rides in the subprotocol header, never in the URL.
    try { ws = new WebSocket(this.state.url.replace(/^http/, 'ws') + '/ws', ['tetherline-relay', 'rt.' + this.state.token]); }
    catch { this.conn = 'off'; this.retry(); return; }
    this.ws = ws;
    let opened = false;
    ws.onopen = () => {
      if (ws !== this.ws) return;
      opened = true; this.delay = 1000; this.conn = 'open'; this.lastMsg = Date.now(); this.changed();
      clearInterval(this.pingT);
      this.pingT = setInterval(() => {
        if (ws !== this.ws) return;
        if (Date.now() - this.lastMsg > 60000) { try { ws.close(); } catch { /* ignore */ } return; }   // dead link
        this.raw({ t: 'ping' });
      }, 25000);
      // Computers get a hello once the presence list (with their keys) arrives.
    };
    ws.onmessage = ev => {
      if (ws !== this.ws) return;
      this.lastMsg = Date.now();
      if (typeof ev.data !== 'string' || ev.data.length > MAX_RELAY_FRAME) return;
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m && typeof m === 'object') this.onFrame(m);
    };
    ws.onclose = ev => {
      if (ws !== this.ws) return;
      this.ws = null; clearInterval(this.pingT); this.conn = 'off';
      for (const c of this.channels.values()) c.setOffline();
      this.changed();
      if (this.closed) return;
      if (ev.code === 4001) { relaySignOut({ msg: 'This phone was removed from your Tetherline account. Sign in again to reconnect.' }); return; }
      // A 401 handshake shows up as a close before open: confirm over HTTP.
      if (!opened) this.checkAuth();
      this.retry(ev.code === 4008);
    };
    ws.onerror = () => { /* close follows */ };
  }
  retry(slow) {
    if (this.closed) return;
    clearTimeout(this.retryT);
    const d = slow ? Math.max(this.delay, 15000) : this.delay;
    this.retryT = setTimeout(() => this.connect(), d + Math.random() * 500);
    this.delay = Math.min(this.delay * 2, 30000);
  }
  async checkAuth() {
    if (Date.now() - (this.lastCheck || 0) < 30000 || !this.state) return;
    this.lastCheck = Date.now();
    const st = this.state;
    try {
      const r = await fetch(st.url + '/api/me', { headers: { Authorization: 'Bearer ' + st.token }, cache: 'no-store', credentials: 'omit' });
      if (r.status === 401 && this.state === st) relaySignOut({ msg: 'Your Tetherline sign-in ended. Sign in with GitHub again.' });
    } catch { /* offline: keep retrying */ }
  }
  raw(obj) { if (this.ws && this.ws.readyState === 1) { this.ws.send(JSON.stringify(obj)); return true; } return false; }

  onFrame(m) {
    if (m.t === 'presence' && Array.isArray(m.devices)) this.onPresence(m.devices);
    else if (m.t === 'msg' && typeof m.from === 'string' && typeof m.data === 'string') { const c = this.channels.get(m.from); if (c) c.recv(m.data); }
    else if (m.t === 'offline' && typeof m.to === 'string') { const c = this.channels.get(m.to); if (c) c.setOffline(); }
  }

  onPresence(list) {
    if (!this.state || !this.key) return;
    const me = list.find(d => d && d.id === this.state.deviceId);
    if (me && me.publicKey !== this.key.publicKey) { relaySignOut({ msg: "The relay has a different key for this phone. You've been signed out to be safe." }); return; }
    const comps = list.filter(d => d && d.kind === 'computer' && DEV_ID_RE.test(String(d.id)) && PUBKEY_RE.test(String(d.publicKey))).slice(0, 50);
    const ids = new Set(comps.map(d => d.id));
    let changed = false;
    // Computers missing from the list: drop their cards and channels, but keep their pins. The
    // relay writes this list, so a computer left out once and then listed again with another key
    // must hit the pin ("key changed"), not be trusted afresh. Pins go only when you sign out.
    for (const h of HOSTS.filter(x => x.relay && !ids.has(x.relay.deviceId))) {
      const id = h.relay.deviceId;
      const c = this.channels.get(id); if (c) { c.setOffline(); this.channels.delete(id); }
      removeHost(h.id);
    }
    for (const d of comps) {
      const name = cleanName(d.name) || 'Computer';
      let h = hostById('r:' + d.id);
      if (!h) { h = { id: 'r:' + d.id, name, relay: { deviceId: d.id } }; HOSTS.push(h); changed = true; }
      else if (h.name !== name) { h.name = name; changed = true; }
      if (!(RT.get(h.id) || {}).es) connectHost(h);
      const c = this.channel(d.id); c.name = name;
      c.update({ publicKey: d.publicKey, online: !!d.online });
    }
    if (changed) saveHosts();
    this.changed();
  }

  /** Repaint whatever shows relay state (coalesced: presence can touch many computers at once). */
  changed() {
    if (this.paint) return;
    this.paint = requestAnimationFrame(() => {
      this.paint = null;
      renderConn();
      if (S.view === 'home') renderHome();
      if (S.view === 'setup') renderSetup(true);
    });
  }
}
Relay = new RelayHub();
// Relay computers left over from a sign-in that is gone.
if (!Relay.signedIn && HOSTS.some(h => h.relay)) { HOSTS = HOSTS.filter(h => !h.relay); saveHosts(); }

/** Why a relay computer can't take a request right now, in words the user can act on. */
function relayBlocked(h, c) {
  if (!Relay || !Relay.signedIn) return `Sign in with GitHub to reach ${h.name}`;
  if (Relay.conn === 'elsewhere') return 'Tetherline is open in another tab. Close it to use this one.';
  if (Relay.conn !== 'open') return "Can't reach the Tetherline relay. Check your internet connection.";
  switch (c && c.status) {
    case 'pending': return c.code ? `Approve this phone on ${h.name} first (code ${c.code})` : `Approve this phone on ${h.name} first`;
    case 'connecting': return `Still connecting to ${h.name}…`;
    case 'denied': return `${h.name} denied this phone`;
    case 'busy': return `Too many requests waiting on ${h.name}, try again shortly`;
    case 'key-changed': return `${h.name}'s security key changed, so Tetherline won't talk to it`;
    case 'unverified': return `${h.name} couldn't be verified, so Tetherline won't talk to it`;
    default: return `${h.name} is offline`;
  }
}

/** Starts GitHub sign-in on the relay. The code comes back in the URL fragment of the return address. */
function relaySignIn() {
  const url = relayUrl();
  if (!url || !canRelaySignIn()) { toast('GitHub sign-in needs a relay server and a secure (https) page.', 'error'); return; }
  // PKCE: the relay binds the sign-in code to S256(verifier), and only this app instance knows the
  // verifier, so a code intercepted on the way back (another app claiming tetherline://) is useless.
  const verifier = E2E.randomId(32);
  const go = challenge => {
    // Remember that this app started a sign-in, so a crafted link can't sign it into someone else's account.
    store.set('cr.relayPending', JSON.stringify({ url, at: Date.now(), v: verifier }));
    const ret = NATIVE ? 'tetherline://auth' : location.origin + location.pathname;
    const target = url + '/auth/github?return=' + encodeURIComponent(ret) + '&challenge=' + challenge;
    if (NATIVE) { NATIVE.openExternal(target); toast('Continue in your browser, then come back here'); }
    else location.assign(target);
  };
  crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
    .then(h => go(E2E.b64u.enc(h)))
    .catch(() => toast("This browser can't start a secure sign-in here.", 'error'));
}
window.onNativeAuth = fragment => completeRelayLogin(String(fragment || ''));

/** Back from GitHub: make this phone's key pair and exchange the one-time code for a device token. */
async function completeRelayLogin(raw) {
  const fail = msg => {
    if (!hasAny()) { show('setup'); $('#gh-err').textContent = msg; } else toast(msg, 'error');
    return false;
  };
  const code = fragParam(raw, 'relay_login'), relay = normalizeRelayUrl(fragParam(raw, 'relay'));
  let pend = null; try { pend = JSON.parse(store.get('cr.relayPending') || 'null'); } catch { /* none */ }
  store.del('cr.relayPending');
  if (!code || !LOGIN_CODE_RE.test(code) || !relay) return fail('That sign-in link is broken. Try signing in again.');
  if (!pend || pend.url !== relay || !(Date.now() - pend.at < 15 * 60 * 1000) || typeof pend.v !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(pend.v)) return fail("That sign-in wasn't started from this app, so it was ignored. Tap Sign in with GitHub to try again.");
  if (!E2E || !E2E.available()) return fail('This browser has no WebCrypto here, so it cannot encrypt. Use the https web app or the Android app.');
  try {
    if (Relay.signedIn) await relaySignOut({ quiet: true });
    const { kp, persisted } = await PhoneKey.create();
    let r;
    try {
      r = await fetch(relay + '/api/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', credentials: 'omit',
        body: JSON.stringify({ code, name: deviceName(), publicKey: kp.publicKey, verifier: pend.v }),
      });
    } catch { throw new Error("Can't reach the Tetherline relay. Check your internet connection and try again."); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(typeof j.error === 'string' ? j.error.slice(0, 200) : 'Sign-in failed. Try again.');
    const m = RELAY_TOKEN_RE.exec(String(j.token || ''));
    if (!m || !j.device || j.device.id !== m[1] || (j.device.publicKey && j.device.publicKey !== kp.publicKey)) throw new Error('The relay sent an unexpected answer. Sign-in cancelled.');
    Relay.state = { url: relay, token: j.token, deviceId: m[1], account: cleanAccount(j.account) };
    store.set('cr.relay', JSON.stringify(Relay.state));
    store.del('cr.relayPins'); store.del('cr.relaySeen');   // a new identity: every computer approves it again
    saveHosts();
    await Relay.start();
    const who = Relay.state && Relay.state.account.login ? ' as @' + Relay.state.account.login : '';
    toast(`Signed in${who}` + (persisted ? '' : ". This app can't store keys, so you'll sign in again after it restarts."));
    S.addMode = false; S.showPairForm = false;
    show('home');
    return true;
  } catch (e) {
    if (!Relay.signedIn) await PhoneKey.clear();
    fail(e.message);
    return false;
  }
}

/** Signs out of the relay: forget the token, key, pins and relay computers. `remote` also removes the device there. */
async function relaySignOut({ remote = true, msg = '', quiet = false } = {}) {
  const st = Relay.state;
  Relay.stop();
  Relay.state = null;
  store.del('cr.relay'); store.del('cr.relayPins'); store.del('cr.relaySeen');
  if (remote && st) {
    try { await fetch(st.url + '/api/devices/self', { method: 'DELETE', headers: { Authorization: 'Bearer ' + st.token }, cache: 'no-store', credentials: 'omit' }); }
    catch { /* offline: the token is gone from this phone anyway */ }
  }
  await PhoneKey.clear();
  for (const h of HOSTS.filter(x => x.relay)) { const r = RT.get(h.id); if (r && r.es) r.es.close(); RT.delete(h.id); }
  Relay.channels.clear();
  HOSTS = HOSTS.filter(h => !h.relay);
  saveHosts();
  if (quiet) return;
  if (msg) toast(msg, 'error');
  if (!HOSTS.length) show('setup');
  else if (S.view !== 'session' || !hostById(S.hostId)) show('home');
}

function connectHost(h) {
  const r = rt(h.id);
  if (r.es) r.es.close();
  r.watching = undefined;
  const mine = d => S.hostId === h.id && d.sessionId === S.sid;
  const on = {
    watchQuery: () => (S.hostId === h.id && S.sid ? '?watch=' + encodeURIComponent(S.sid) : ''),
    watchSid: () => (S.hostId === h.id ? S.sid : null),
    open: () => { r.connected = true; renderConn(); },
    error: () => {
      r.connected = false;
      // A relay computer that is now refused (key changed, denied…): drop its stale sessions too.
      if (h.relay) { const c = Relay.channels.get(h.relay.deviceId); if (c && c.status !== 'offline' && c.status !== 'connecting') { r.state = null; r.recent = []; } }
      renderConn(); if (S.view === 'home') renderHome();
    },
    checkAuth: () => { fetch(h.base + '/api/me', { headers: { Authorization: 'Bearer ' + h.token } }).then(x => { if (x.status === 401) removeHost(h.id, true); }).catch(() => {}); },
    unauthorized: () => removeHost(h.id, true),
    hello: d => {
      d = d || {};
      r.clientId = d.clientId; r.transport = d.transport;
      r.watching = S.hostId === h.id ? S.sid : null;
      // Relay computers keep the name their owner signed in with (the relay's device list).
      if (!h.relay && typeof d.host === 'string' && d.host && d.host !== h.name) { h.name = cleanName(d.host) || h.name; saveHosts(); }
      if (h.relay) hostApi(h, 'GET', '/api/recent').then(x => { r.recent = (x && x.sessions) || []; if (S.view === 'home') renderHome(); }).catch(() => {});
      if (S.hostId === h.id && S.sid) openSession(h.id, S.sid, true);   // catch up on anything missed while offline
    },
    state: d => { r.state = d; onState(h.id); },
    entries: d => { if (mine(d)) addEntries(d.entries, true); },
    delta: d => { if (mine(d)) onDelta(d); },
    controls: d => { if (mine(d)) refreshControls(); },
    agents: d => { if (mine(d)) onAgents(d); },
    'turn-end': d => { if (mine(d)) { clearDraft(); refreshControls(); } notifyFinished(h, d); },
    pending: d => alertPending(h, d),
    toast: d => toast(HOSTS.length > 1 ? `${h.name}: ${d.text}` : d.text, d.level),
    redirect: d => { if (S.hostId === h.id && S.sid === d.from) openSession(h.id, d.to, true); },
    started: d => { if (S.awaiting && S.awaiting.hostId === h.id && S.awaiting.key === d.key) { S.awaiting = null; openSession(h.id, d.sessionId); } },
  };
  r.connected = false;
  r.es = h.relay ? Relay.attach(h, on) : new LiveSocket(h, on);
}

function watchSession() {
  for (const h of HOSTS) {
    const r = RT.get(h.id);
    if (!r || !r.clientId) continue;
    const want = S.hostId === h.id ? S.sid : null;
    if (r.watching === want) continue;
    if (r.es && r.es.ready) { r.watching = want; r.es.watch(want); }
    else if (!h.relay) { r.watching = want; hostApi(h, 'POST', '/api/watch', { clientId: r.clientId, sessionId: want }).catch(() => { r.watching = undefined; }); }
    // Relay: not connected right now; the next bridge hello re-sends the watch.
  }
}

/** Short status of one computer for headers and lists. */
function hostStatus(h) {
  const r = RT.get(h.id) || {};
  if (r.connected) return 'Online';
  if (h.relay) { const c = Relay.channels.get(h.relay.deviceId); return RELAY_STATUS[(c && c.status) || 'offline']; }
  return 'Offline';
}
function renderConn() {
  const on = HOSTS.filter(h => (RT.get(h.id) || {}).connected);
  $('#conn').classList.toggle('on', on.length > 0 && on.length === HOSTS.length);
  let text;
  if (!HOSTS.length) text = Relay.signedIn ? (Relay.conn === 'open' ? 'No computers yet' : 'connecting…') : '';
  else if (HOSTS.length === 1) text = on.length ? HOSTS[0].name : HOSTS[0].relay ? `${HOSTS[0].name} · ${hostStatus(HOSTS[0]).toLowerCase()}` : 'reconnecting…';
  else text = `${on.length} of ${HOSTS.length} computers online`;
  $('#host').textContent = text;
}

function onState(hostId) {
  if (S.view === 'home') renderHome();
  if (S.view === 'session' && hostId === S.hostId) {
    const s = sessionInfo(S.hostId, S.sid) || {};
    if (s.state === 'running' && S.prevState !== 'running') S.turnStart = Date.now();
    if (s.controllable && (!S.controls || !S.controls.models)) refreshControls();
    if (S.controls) Object.assign(S.controls, { model: s.model, permissionMode: s.permissionMode, controllable: s.controllable, where: s.kind }, s.effort ? { effort: s.effort } : {});
    S.prevState = s.state;
    renderSession();
  }
}

// ================================================================== views
function show(v) {
  S.view = v;
  for (const id of ['setup', 'home', 'session']) $('#v-' + id).hidden = id !== v;
  if (v === 'home') { S.sid = null; S.hostId = null; S.controls = null; clearDraft(); watchSession(); loadRecent(); renderHome(); renderConn(); }
  if (v === 'setup') renderSetup();
  closeSheet();
}
function sessionInfo(hostId, id) {
  const r = RT.get(hostId); if (!r) return null;
  return (r.state && r.state.sessions.find(s => s.id === id)) || r.recent.find(s => s.id === id) || null;
}
function allPending() { return HOSTS.flatMap(h => ((RT.get(h.id) || {}).state || { pending: [] }).pending.map(p => ({ ...p, hostId: h.id }))); }
function hostName(id) {
  const h = hostById(id); if (!h) return '';
  // Two computers with the same name: tell them apart by address.
  if (HOSTS.some(o => o !== h && o.name === h.name)) return `${h.name} (${h.relay ? 'via relay' : (h.base || location.host).replace(/^https?:\/\//, '')})`;
  return h.name;
}
const multi = () => HOSTS.length > 1;
const STATE_LABEL = { running: 'Working', 'needs-you': 'Needs you', waiting: 'Your turn', idle: 'Idle', ended: 'Ended' };
function ago(t) { const s = Math.max(0, (Date.now() - t) / 1000); if (s < 60) return 'now'; if (s < 3600) return Math.floor(s / 60) + 'm'; if (s < 86400) return Math.floor(s / 3600) + 'h'; return Math.floor(s / 86400) + 'd'; }
const base = p => (p || '').split('/').filter(Boolean).pop() || p || '';
function modelName(v) {
  if (!v) return 'Model';
  const c = S.controls && S.controls.models && S.controls.models.find(m => m.value === v || m.resolved === v);
  if (c && c.value !== 'default') return c.name.replace(/^Claude /, '').replace(/ \(.*\)$/, '');
  const m = String(v).match(/(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d+))?/i);
  if (m) return `${m[1][0].toUpperCase() + m[1].slice(1)} ${m[2]}${m[3] && m[3].length < 3 ? '.' + m[3] : ''}`;
  return String(v).replace(/^claude-/, '');
}

// ================================================================== home
function renderHome() {
  renderConn();
  renderCompChip();
  const states = visibleHosts().map(h => ({ h, r: rt(h.id) }));
  $('#sync-warn').hidden = !states.some(x => x.r.state && (x.r.state.sync === 'off' || x.r.state.sync === 'broken'));
  const vis = new Set(visibleHosts().map(h => h.id));
  const pend = allPending().filter(p => vis.has(p.hostId));
  $('#needs-sec').hidden = !pend.length;
  syncCards($('#needs'), pend, true);

  const live = $('#live'); live.innerHTML = '';
  const sessions = states.flatMap(({ h, r }) => (r.state ? r.state.sessions : []).filter(s => s.live && s.state !== 'ended').map(s => ({ ...s, hostId: h.id })))
    .sort((a, b) => rank(a) - rank(b) || b.lastEvent - a.lastEvent);
  for (const s of sessions) live.appendChild(sessionRow(s));
  renderRelayCards();
  // Relay computers explain themselves in their own cards above.
  const lan = states.filter(x => !x.h.relay);
  const offline = lan.filter(x => !x.r.connected).map(x => x.h.name);
  $('#live-empty').hidden = !!sessions.length;
  $('#live-empty').textContent = offline.length && offline.length === states.length ? `Can't reach ${offline.join(', ')}. Is VS Code running?` : 'No active sessions. Start one below, or open Claude in VS Code.';

  const rec = $('#recent'); rec.innerHTML = '';
  const ids = new Set(sessions.map(s => s.hostId + s.id));
  const recent = states.flatMap(({ h, r }) => r.recent.map(x => ({ ...x, hostId: h.id, lastEvent: x.mtime, state: null })))
    .filter(x => !ids.has(x.hostId + x.id)).sort((a, b) => b.lastEvent - a.lastEvent).slice(0, 30);
  for (const x of recent) rec.appendChild(sessionRow(x));
}
function visibleHosts() { const f = store.get('cr.hostFilter'); return f && hostById(f) ? HOSTS.filter(h => h.id === f) : HOSTS; }

/** Home cards for relay computers that aren't usable yet: offline, waiting for approval (with the safety code), refused. */
function renderRelayCards() {
  const box = $('#relay-cards'); box.innerHTML = '';
  if (!Relay.signedIn) { $('#relay-sec').hidden = true; return; }
  const login = Relay.state.account.login;
  if (Relay.conn === 'elsewhere') {
    box.appendChild(relayNote('globe', 'Open in another tab', 'Tetherline is already connected in another tab of this browser. Close that tab to use this one.'));
  } else if (Relay.conn !== 'open') {
    box.appendChild(relayNote('globe', 'Connecting to the relay…', "Your computers appear here once the phone is online."));
  } else if (!HOSTS.some(h => h.relay)) {
    box.appendChild(relayNote('computer', 'No computers yet', `In VS Code, open Tetherline and sign in with GitHub${login ? ' as @' + login : ''}. Your computers show up here.`));
  } else {
    const vis = new Set(visibleHosts().map(h => h.id));
    for (const h of HOSTS) {
      if (!h.relay || !vis.has(h.id)) continue;
      const c = Relay.channels.get(h.relay.deviceId);
      if (!c || c.status !== 'approved') box.appendChild(relayCard(h, c));
    }
  }
  $('#relay-sec').hidden = !box.children.length;
}
function relayNote(ico, title, text) {
  const n = document.createElement('div'); n.className = 'card relay-card note-card';
  n.innerHTML = `<div class="ch"><span class="rc-ico">${icon(ico)}</span><b></b></div><p class="rc-sub"></p>`;
  n.querySelector('b').textContent = title; n.querySelector('.rc-sub').textContent = text;
  return n;
}
function relayCard(h, c) {
  const st = (c && c.status) || 'offline';
  const card = document.createElement('div');
  card.className = 'card relay-card ' + st;
  const bad = st === 'key-changed' || st === 'unverified' || st === 'denied';
  // Pending: the title already says it all, and the code needs the room.
  card.innerHTML = `<div class="ch"><span class="rc-ico">${icon(bad ? 'alert' : st === 'pending' ? 'shield' : 'computer')}</span><b></b>${st === 'pending' ? '' : `<span class="rbadge ${bad ? 'bad' : ''}"></span>`}</div><p class="rc-sub"></p>`;
  const title = card.querySelector('b'), sub = card.querySelector('.rc-sub');
  if (card.querySelector('.rbadge')) card.querySelector('.rbadge').textContent = RELAY_STATUS[st];
  const again = label => {
    const b = document.createElement('button'); b.className = 'btn soft'; b.textContent = label;
    b.onclick = () => { if (c) { c.tries = 0; c.start(); } };
    const a = document.createElement('div'); a.className = 'actions'; a.appendChild(b); card.appendChild(a);
  };
  if (st === 'pending') {
    title.textContent = `Approve on ${h.name}`;
    const code = document.createElement('div'); code.className = 'safety'; code.setAttribute('aria-label', 'Safety code'); code.textContent = c.code || '…';
    card.insertBefore(code, sub);
    if (!c.code) sub.textContent = 'Getting the safety code…';
    else if (c.confirmed) sub.textContent = `Confirmed. Now click Allow in VS Code on ${h.name}.`;
    else sub.textContent = `VS Code on ${h.name} asks whether to allow this phone. Check that it shows this same code, then confirm here and click Allow there.${c.approvedWaiting ? ` ${h.name} already allowed this phone.` : ''}`;
    if (c.mismatch) { const w = document.createElement('p'); w.className = 'warnline'; w.textContent = `${h.name} reported a different code. Don't approve: someone may be in the middle.`; card.appendChild(w); }
    if (c.code && !c.mismatch && !c.confirmed) {
      // Pinning a new computer key needs this explicit tap: a code that only flashed by proves nothing.
      const ok = document.createElement('button'); ok.className = 'btn primary'; ok.textContent = `The code on ${h.name} matches`;
      ok.onclick = () => c.confirmCode();
      const a = document.createElement('div'); a.className = 'actions'; a.appendChild(ok); card.appendChild(a);
    }
    again('Ask again');
  } else if (st === 'connecting') {
    title.textContent = `Connecting to ${h.name}…`;
    sub.textContent = 'Setting up an end-to-end encrypted link.';
  } else if (st === 'denied') {
    title.textContent = `${h.name} denied this phone`;
    sub.textContent = 'If that was a mistake, ask again and click Allow in VS Code.';
    again('Ask again');
  } else if (st === 'busy') {
    title.textContent = `${h.name} is busy`;
    sub.textContent = `Too many requests are waiting on ${h.name}. Tetherline asks again in a minute.`;
    again('Ask again');
  } else if (st === 'key-changed') {
    title.textContent = `${h.name}'s security key changed`;
    sub.textContent = "Tetherline stopped talking to it, because this could mean someone is intercepting. If you reinstalled VS Code or Tetherline on it, sign out on this phone and sign in again to trust its new key.";
  } else if (st === 'unverified') {
    title.textContent = `${h.name} wasn't verified`;
    sub.textContent = c && c.tampered
      ? `The safety code exchange with ${h.name} was tampered with on the way, so Tetherline won't connect. Someone may be in the middle. Ask again, and don't approve if the codes differ.`
      : `It says it already trusts this phone, but you never confirmed a safety code for it on this phone, so Tetherline won't connect. In VS Code, revoke this phone, then ask again and compare the codes.`;
    again('Ask again');
  } else {
    title.textContent = `${h.name} is offline`;
    sub.textContent = 'Open VS Code on it, signed in to Tetherline with GitHub.';
  }
  return card;
}
function renderCompChip() {
  const f = store.get('cr.hostFilter'); const h = f && hostById(f);
  $('#comp-name').textContent = h ? h.name : HOSTS.length === 1 ? HOSTS[0].name : 'All computers';
  const on = (h ? [h] : HOSTS).every(x => (RT.get(x.id) || {}).connected);
  $('#comp-dot').className = 'cdot' + (on && HOSTS.length ? ' on' : '');
}
function openComputerPicker() {
  openSheet(b => {
    const item = sheetList(b, 'Computers', 'Show sessions from');
    const f = store.get('cr.hostFilter');
    if (HOSTS.length > 1) { const r = item('computer', 'All computers', `${HOSTS.length} computers`, () => { store.del('cr.hostFilter'); closeSheet(); renderHome(); }); r.classList.toggle('sel', !f); }
    for (const h of HOSTS) {
      const rt0 = RT.get(h.id) || {};
      const n = rt0.state ? rt0.state.sessions.filter(x => x.live).length : 0;
      const r = item('computer', h.name, `${hostStatus(h)} · ${n} active session${n === 1 ? '' : 's'}`, () => { store.set('cr.hostFilter', h.id); closeSheet(); renderHome(); });
      r.classList.toggle('sel', f === h.id);
      r.querySelector('.ico').insertAdjacentHTML('beforeend', `<i class="cdot ${rt0.connected ? 'on' : ''}"></i>`);
    }
    item('plus', 'Add a computer', 'Pair another machine', () => { closeSheet(); S.addMode = true; show('setup'); });
  });
}
function rank(s) { return s.state === 'needs-you' ? 0 : s.state === 'waiting' ? 1 : s.state === 'running' ? 2 : 3; }

function sessionRow(s) {
  const el = document.createElement('div');
  el.className = 'row';
  el.innerHTML = `<div class="ic ${s.state || ''}"></div><div class="main"><b></b><small></small></div><div class="side"></div>`;
  el.querySelector('.ic').textContent = s.state === 'running' ? '✻' : (base(s.cwd) || '?').slice(0, 2).toUpperCase();
  el.querySelector('b').textContent = s.title || 'New session';
  const small = el.querySelector('small');
  if (multi()) { const chip = document.createElement('span'); chip.className = 'host-chip'; chip.textContent = hostName(s.hostId); small.appendChild(chip); }
  small.appendChild(document.createTextNode([base(s.cwd), s.kind ? WHERE[s.kind] : null, s.live && s.model ? modelName(s.model) : null, s.state && s.state !== 'idle' ? STATE_LABEL[s.state] : null].filter(Boolean).join(' · ')));
  el.querySelector('.side').textContent = ago(s.lastEvent);
  el.onclick = () => openSession(s.hostId, s.id);
  return el;
}

async function loadRecent() {
  await Promise.all(HOSTS.map(async h => { try { rt(h.id).recent = (await hostApi(h, 'GET', '/api/recent')).sessions; } catch { /* offline */ } }));
  if (S.view === 'home') renderHome();
}

// ================================================================== session
async function openSession(hostId, id, keepFeed) {
  const sameSession = keepFeed && S.sid && S.hostId === hostId;
  S.hostId = hostId; S.sid = id; S.prevState = null;
  if (!sameSession) {
    S.seen = new Set(); S.toolResults = new Map(); S.controls = null; S.images = []; renderAttachments();
    clearDraft();
    $('#feed').innerHTML = '<div class="sys">Loading…</div>';
    $('#s-pending').innerHTML = ''; $('#s-pending').dataset.ids = '';
  }
  S.view = 'session';
  for (const v of ['setup', 'home', 'session']) $('#v-' + v).hidden = v !== 'session';
  closeSheet();
  watchSession();
  renderSession();
  const token = S.loadToken = (S.loadToken || 0) + 1;
  S.loading = true; S.queued = [];
  try {
    const d = await api('GET', `/api/sessions/${id}/transcript?limit=400`);
    if (token !== S.loadToken || S.sid !== id || S.hostId !== hostId) return;
    if (!sameSession) $('#feed').innerHTML = '';
    S.controls = d.controls;
    if (!d.entries.length && !sameSession && !S.queued.length) $('#feed').innerHTML = '<div class="sys">New conversation</div>';
    S.loading = false;
    S.agents = []; S.agentsAll = false; S.agentsEarlier = 0; loadAgents();
    addEntries(d.entries, false);
    const q = S.queued; S.queued = [];
    if (q.length) addEntries(q, true);
    const s = sessionInfo(hostId, id); if (s && s.state === 'running') S.turnStart = S.turnStart || Date.now();
    renderSession();
    if (!sameSession) scrollFeed(true);
  } catch (e) {
    if (token !== S.loadToken) return;
    S.loading = false;
    const q = S.queued; S.queued = [];
    if (!sameSession) $('#feed').innerHTML = `<div class="sys">${esc(e.message)}</div>`;
    if (q.length) addEntries(q, true);
  }
}

async function refreshControls() {
  if (!S.sid) return;
  const hostId = S.hostId, sid = S.sid;
  try {
    const c = await api('GET', `/api/sessions/${sid}/controls`);
    if (S.hostId !== hostId || S.sid !== sid) return;
    S.controls = c;
    if (c.models && c.models.length) store.set('cr.models', JSON.stringify(c.models));
    renderSession();
  } catch { /* ignore */ }
}

function renderSession() {
  if (!S.sid) return;
  const s = sessionInfo(S.hostId, S.sid) || {};
  const c = S.controls || {};
  const where = s.kind || c.where;
  $('#s-title').textContent = s.title || 'New session';
  $('#s-sub').textContent = [multi() ? hostName(S.hostId) : null, base(s.cwd), where ? WHERE[where] : null, s.model || c.model ? modelName(s.model || c.model) : null, s.cost || c.cost ? '$' + Number(s.cost || c.cost).toFixed(2) : null].filter(Boolean).join(' · ');

  const mine = allPending().filter(p => p.hostId === S.hostId && p.sessionId === S.sid);
  const waiting = mine.find(p => p.kind === 'waiting');
  const cards = mine.filter(p => p.kind !== 'waiting');
  $('#waiting-bar').hidden = !waiting;
  if (syncCards($('#s-pending'), cards, false)) scrollFeed(true);

  const running = s.state === 'running' && !cards.length;
  $('#statusline').hidden = !running;
  updateStatusText();

  const terminal = where === 'terminal';
  const mode = s.permissionMode || c.permissionMode || 'default';
  const mi = MODES[mode] || { label: mode, icon: '' };
  $('#mode-icon').innerHTML = icon(mi.icon || 'hand');
  $('#mode-label').textContent = mi.label;
  const mb = $('#mode-btn');
  mb.classList.toggle('on', mode === 'acceptEdits' || mode === 'auto' || mode === 'bypassPermissions');
  mb.classList.toggle('plan', mode === 'plan');
  const model = s.model || c.model;
  const applied = s.applied || c.applied || {};
  const eff = applied.effort || c.effort || s.effort;
  $('#model-label').textContent = model ? `${modelName(model)}${eff ? ' ' + (EFFORT_LABEL[eff] || eff) : ''}${applied.ultracodeRequested ? ' · Ultracode' : ''}` : 'Model';
  renderStrip(s);
  for (const id of ['#mode-btn', '#model-btn', '#cmd-btn']) $(id).disabled = terminal;
  updateSendButton();
  $('#input').placeholder = waiting ? 'Reply to Claude…' : running ? 'Add to the current task…' : 'Reply to Claude…';
}

/** Context gauge, prompt-cache clock and agents chip above the composer (like the VS Code footer). */
function renderStrip(s) {
  const ctx = $('#s-ctx'), age = $('#s-age');
  if (s.context && s.context.pct) {
    ctx.hidden = false; ctx.innerHTML = icon('gauge') + `<span>${s.context.pct}% context</span>`;
    ctx.title = `${fmtTok(s.context.used)} of ${fmtTok(s.context.max)} tokens`;
    ctx.classList.toggle('warn', s.context.pct >= 80);
  } else ctx.hidden = true;
  if (s.cache && s.cache.ttl) {
    const left = s.cache.at + s.cache.ttl - Date.now();
    age.hidden = false;
    age.innerHTML = icon('clock') + `<span>${left > 0 ? Math.ceil(left / 60000) + 'm' : 'cache cold'}</span>`;
    age.title = left > 0 ? `Prompt cache warm, about ${Math.ceil(left / 60000)} min left` : 'Prompt cache likely expired: the next message can be slower and cost more';
    age.classList.toggle('warn', left <= 0);
  } else age.hidden = true;
  renderAgentChip();
}

function updateStatusText() {
  const el = $('#status-text'); if (!el || $('#statusline').hidden) return;
  const secs = S.turnStart ? Math.floor((Date.now() - S.turnStart) / 1000) : 0;
  const verb = S.draft && S.draft.thinking && !S.draft.text ? 'Thinking' : S.draft && S.draft.text ? 'Writing' : 'Working';
  el.textContent = `${verb}… ${secs ? (secs >= 60 ? Math.floor(secs / 60) + 'm ' : '') + (secs % 60) + 's' : ''}`;
}
setInterval(updateStatusText, 1000);
setInterval(() => { if (S.view === 'session') renderStrip(sessionInfo(S.hostId, S.sid) || {}); }, 30000);

function updateSendButton() {
  const s = sessionInfo(S.hostId, S.sid) || {};
  const hasText = !!$('#input').value.trim() || S.images.length > 0;
  const btn = $('#send');
  const canStop = (s.state === 'running' || s.state === 'needs-you') && !hasText;
  btn.classList.toggle('stop', canStop);
  btn.setAttribute('aria-label', canStop ? 'Stop' : 'Send');
  btn.disabled = !hasText && !canStop;
}

function scrollFeed(force) {
  const f = $('#feed');
  const near = f.scrollHeight - f.scrollTop - f.clientHeight < 280;
  if (force || near) requestAnimationFrame(() => { f.scrollTop = f.scrollHeight; });
}

// ---------------------------------------------------------------- entries
function addEntries(entries, live) {
  if (live && S.loading) { S.queued.push(...entries); return; }
  const feed = $('#feed');
  const sys = feed.querySelector('.sys:only-child'); if (sys && entries.length) sys.remove();
  for (const e of entries) {
    if (e.uuid && S.seen.has(e.uuid)) continue;
    if (e.uuid) S.seen.add(e.uuid);
    if (e.role === 'user' && !String(e.uuid).startsWith('local-')) {
      const txt = e.blocks.filter(b => b.t === 'text').map(b => b.text).join('\n').trim();
      const echo = [...feed.querySelectorAll('.m.user[data-echo]')].find(n => n.dataset.text === txt);
      if (echo) echo.remove();
    }
    if (e.role === 'assistant' && live) {
      S.draftDone = S.draftDone || {};
      if (e.blocks.some(b => b.t === 'text')) { dropDraft('text'); S.draftDone.text = true; }
      if (e.blocks.some(b => b.t === 'thinking')) { dropDraft('thinking'); S.draftDone.thinking = true; }
    }
    for (const b of e.blocks) {
      if (b.t === 'tool_result') {
        S.toolResults.set(b.id, b);
        const node = feed.querySelector(`[data-tool="${CSS.escape(b.id)}"]`);
        if (node) fillToolResult(node, b);
        continue;
      }
      const n = renderBlock(e, b);
      if (n) insertBeforeDraft(n);
    }
  }
  trimFeed();
  scrollFeed(!live);
}

const FEED_MAX = 1500;
function trimFeed() {
  const feed = $('#feed');
  let extra = feed.children.length - FEED_MAX;
  if (extra <= 0) return;
  while (extra-- > 0 && feed.firstElementChild && !feed.firstElementChild.classList.contains('draft-wrap')) feed.firstElementChild.remove();
  if (!feed.querySelector('.sys.trimmed')) { const n = document.createElement('div'); n.className = 'sys trimmed'; n.textContent = 'Earlier messages are hidden on the phone'; feed.prepend(n); }
}

function insertBeforeDraft(n) {
  const feed = $('#feed');
  const d = feed.querySelector('.draft-wrap');
  if (d) feed.insertBefore(n, d); else feed.appendChild(n);
}

const imgCache = new Map();
/** Images come as references: fetch the bytes once with the device key, show from a blob URL. */
function imageEl(ref, cls) {
  const img = document.createElement('img');
  img.className = cls || 'shot';
  img.alt = 'image';
  img.loading = 'lazy';
  const h = hostById(S.hostId);
  const key = S.hostId + ':' + ref;
  const show = url => { img.src = url; img.onclick = () => viewImage(url); };
  const missing = () => img.replaceWith(Object.assign(document.createElement('div'), { className: 'img-missing', textContent: 'Image unavailable' }));
  if (imgCache.has(key)) show(imgCache.get(key));
  else if (h && h.relay) {
    // Over the relay the bytes come back inside the encrypted channel as base64.
    const c = Relay.channels.get(h.relay.deviceId);
    (c && c.ready && /^[\w-]{1,128}$/.test(String(ref)) ? c.media(String(ref)) : Promise.reject(new Error('offline')))
      .then(res => {
        const b = res && res.status === 200 && res.body;
        if (!b || !MEDIA_TYPES.has(b.type) || typeof b.data !== 'string') throw new Error('expired');
        const u = URL.createObjectURL(new Blob([E2E.b64u.dec(b.data)], { type: b.type }));
        imgCache.set(key, u); show(u);
      })
      .catch(missing);
  } else if (h) fetch(h.base + '/api/media/' + ref, { headers: { Authorization: 'Bearer ' + h.token } })
    .then(r => r.ok ? r.blob() : Promise.reject(new Error('expired')))
    .then(b => { const u = URL.createObjectURL(b); imgCache.set(key, u); show(u); })
    .catch(missing);
  return img;
}
function viewImage(url) {
  const v = document.createElement('div'); v.className = 'viewer';
  const i = document.createElement('img'); i.src = url; v.appendChild(i);
  v.onclick = () => v.remove();
  document.querySelector('#app').appendChild(v);
}

function eventRow(b) {
  const el = document.createElement(b.kind === 'peer' || b.kind === 'compact' ? 'details' : 'div');
  el.className = 'evt evt-' + b.kind;
  const head = document.createElement(el.tagName === 'DETAILS' ? 'summary' : 'div');
  head.className = 'evt-h';
  const ico = { peer: 'reply', task: b.status === 'failed' ? 'x' : b.status === 'stopped' ? 'stop' : 'check', stdout: 'terminal', stderr: 'alert', compact: 'compact' }[b.kind] || 'info';
  const label = b.kind === 'peer' ? `Message from ${b.name ? '@' + b.name : agentLabel(b.from)}` : b.kind === 'task' ? b.text : b.kind === 'compact' ? 'Conversation compacted' : b.text;
  head.innerHTML = '<span class="evt-i"></span><span class="evt-t"></span>';
  head.querySelector('.evt-i').innerHTML = icon(ico);
  head.querySelector('.evt-t').textContent = label;
  if (b.kind === 'peer' && !b.name) { el.dataset.from = b.from; }
  el.appendChild(head);
  if (b.kind === 'peer' || b.kind === 'compact') { const body = document.createElement('div'); body.className = 'md evt-b'; body.innerHTML = md(b.text); el.appendChild(body); if (b.kind === 'peer') el.open = true; }
  if (b.kind === 'task' && b.toolUseId) { el.classList.add('tappable'); el.onclick = () => openAgent(b.toolUseId); }
  if (b.kind === 'stdout' || b.kind === 'stderr') el.classList.add('mono');
  return el;
}
function agentLabel(id) {
  const a = (S.agents || []).find(x => x.agentId === id || x.id === id || x.toolUseId === id);
  return a ? (a.subagentType ? '@' + a.subagentType : a.description) : '@agent';
}

function renderBlock(e, b) {
  if (b.t === 'event') return eventRow(b);
  if (b.t === 'image') {
    const wrap = document.createElement('div');
    wrap.className = 'm ' + (e.role === 'user' ? 'user img-msg' : 'img-msg');
    if (b.ref) wrap.appendChild(imageEl(b.ref)); else wrap.textContent = '[image]';
    return wrap;
  }
  if (e.role === 'user') {
    if (b.t !== 'text') return null;
    if (/^\[Request interrupted/.test(b.text.trim())) { const n = document.createElement('div'); n.className = 'sys'; n.textContent = 'Interrupted'; return n; }
    const el = document.createElement('div');
    el.className = 'm user' + (e.remote ? ' remote' : '');
    el.dataset.text = b.text.trim();
    if (String(e.uuid).startsWith('local-')) el.dataset.echo = '1';
    const bub = document.createElement('div'); bub.className = 'bubble';
    if (/^\/\S+/.test(b.text.trim())) { const sp = document.createElement('span'); sp.className = 'cmd'; sp.textContent = b.text.trim(); bub.appendChild(sp); }
    else if (/<pasted_content[\s>]/.test(b.text)) renderPasted(bub, b.text);
    else bub.textContent = b.text;
    el.appendChild(bub);
    return el;
  }
  if (b.t === 'text') { const el = document.createElement('div'); el.className = 'm md'; el.innerHTML = md(b.text); return el; }
  if (b.t === 'thinking') {
    const el = document.createElement(b.text ? 'details' : 'div'); el.className = 'think';
    const label = b.ms ? `Thought for ${Math.max(1, Math.round(b.ms / 1000))}s` : 'Thought process';
    el.innerHTML = b.text ? `<summary>${label}</summary><div class="md"></div>` : `<span class="think-l">${label}</span>`;
    if (b.text) el.querySelector('.md').innerHTML = md(b.text);
    return el;
  }
  if (b.t === 'tool_use') return toolNode(b);
  return null;
}

/** "<pasted_content>…</pasted_content>" in a prompt shows as a collapsible chip, like the VS Code panel. */
function renderPasted(bub, text) {
  const re = /<pasted_content[^>]*>([\s\S]*?)(?:<\/pasted_content>|$)/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    const before = text.slice(last, m.index).replace(/^\s*\n|\n\s*$/g, '');
    if (before.trim()) bub.appendChild(document.createTextNode(before));
    const body = m[1].replace(/^\n+|\n+$/g, '');
    const d = document.createElement('details'); d.className = 'pasted';
    const n = body ? body.split('\n').length : 0;
    d.innerHTML = `<summary>${icon('file')}<span>Pasted text · ${n} line${n === 1 ? '' : 's'}</span></summary><pre></pre>`;
    d.querySelector('pre').textContent = body;
    bub.appendChild(d);
    last = re.lastIndex;
  }
  const after = text.slice(last).replace(/^\s*\n|\n\s*$/g, '');
  if (after.trim()) bub.appendChild(document.createTextNode(after));
}

// ---------------------------------------------------------------- live drafts
function onDelta(d) {
  if (d.k === 'reset') { clearDraft(); S.draftDone = {}; return; }
  // The finished message already arrived for this stream: ignore any late pieces of it.
  if (S.draftDone && S.draftDone[d.k]) return;
  S.draft = S.draft || { text: '', thinking: '' };
  S.draft[d.k] += d.text || '';
  const feed = $('#feed');
  let w = feed.querySelector('.draft-wrap');
  if (!w) { w = document.createElement('div'); w.className = 'draft-wrap'; feed.appendChild(w); }
  if (d.k === 'thinking') {
    let t = w.querySelector('.think');
    if (!t) { t = document.createElement('details'); t.className = 'think'; t.innerHTML = '<summary>Thinking…</summary><div class="md"></div>'; w.prepend(t); }
    t.querySelector('.md').textContent = S.draft.thinking.slice(-1500);
  } else {
    let t = w.querySelector('.draft');
    if (!t) { t = document.createElement('div'); t.className = 'm md draft'; w.appendChild(t); }
    t.innerHTML = md(S.draft.text) + '<span class="caret"></span>';
    const last = t.lastElementChild && t.lastElementChild.previousElementSibling;
    if (last && last.tagName === 'P') last.appendChild(t.querySelector('.caret'));
  }
  updateStatusText();
  scrollFeed(false);
}
function dropDraft(kind) {
  const w = $('#feed .draft-wrap'); if (!w) return;
  if (kind === 'text') { const t = w.querySelector('.draft'); if (t) t.remove(); if (S.draft) S.draft.text = ''; }
  if (kind === 'thinking') { const t = w.querySelector('.think'); if (t) t.remove(); if (S.draft) S.draft.thinking = ''; }
  if (!w.children.length) w.remove();
}
function clearDraft() { S.draft = null; document.querySelectorAll('#feed .draft-wrap').forEach(w => w.remove()); }

// ---------------------------------------------------------------- tools
function toolSummary(name, i) {
  i = i || {};
  switch (name) {
    case 'Bash': return i.description || i.command;
    case 'Read': case 'Write': case 'Edit': case 'MultiEdit': case 'NotebookEdit': return short(i.file_path || i.notebook_path);
    case 'Grep': return `"${i.pattern}"${i.path ? ' in ' + short(i.path) : ''}`;
    case 'Glob': return i.pattern;
    case 'WebFetch': return i.url;
    case 'WebSearch': return i.query;
    case 'Task': case 'Agent': return i.description || i.prompt;
    case 'TodoWrite': return `${(i.todos || []).filter(t => t.status === 'completed').length}/${(i.todos || []).length} done`;
    case 'ExitPlanMode': return 'Plan ready';
    case 'AskUserQuestion': return (i.questions || []).map(q => q.question).join(' · ');
    case 'Skill': return i.skill || i.command;
    default: { const v = Object.values(i).find(x => typeof x === 'string'); return v || ''; }
  }
}
function short(p) { if (!p) return ''; const parts = String(p).split('/'); return parts.length > 3 ? '…/' + parts.slice(-2).join('/') : p; }
function prettyTool(n) { const m = String(n).match(/^mcp__(.+?)__(.+)$/); return m ? `${m[2]} (${m[1].replace(/^plugin_/, '').slice(0, 18)})` : n; }

function agentCard(b) {
  const i = b.input || {};
  const el = document.createElement('div');
  el.className = 'agent-card tappable';
  el.dataset.tool = b.id; el.dataset.agent = b.id;
  el.innerHTML = '<span class="bullet"></span><div class="ac-main"><b></b><small></small></div><span class="ac-st"></span>';
  el.querySelector('b').textContent = i.description || 'Agent';
  el.querySelector('small').textContent = [i.subagent_type || 'agent', i.model ? modelName(i.model) : null, i.run_in_background ? 'background' : null].filter(Boolean).join(' · ');
  el.onclick = () => openAgent(b.id);
  paintAgentCard(el);
  return el;
}
function paintAgentCard(el) {
  const a = (S.agents || []).find(x => x.toolUseId === el.dataset.agent);
  const st = a ? a.status : (S.toolResults.has(el.dataset.agent) ? 'completed' : 'running');
  el.classList.toggle('run', st === 'running'); el.classList.toggle('ok', st === 'completed'); el.classList.toggle('err', st === 'failed' || st === 'killed');
  const usage = a && a.usage ? ` · ${fmtTok(a.usage.total_tokens)} tok · ${a.usage.tool_uses} tools` : '';
  el.querySelector('.ac-st').textContent = (a ? statusLabel(a) : st === 'running' ? 'Working' : 'Finished') + usage;
}

function toolNode(b) {
  if (b.name === 'Agent' || b.name === 'Task') return agentCard(b);
  const el = document.createElement('details');
  el.className = 'tool run';
  el.dataset.tool = b.id;
  el.innerHTML = `<summary><span class="bullet"></span><span class="tn"></span><span class="ta"></span><span class="chev"><svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></span></summary><div class="tb"></div>`;
  el.querySelector('.tn').textContent = prettyTool(b.name);
  const ta = el.querySelector('.ta');
  ta.textContent = toolSummary(b.name, b.input) || '';
  // Like the VS Code panel: a Bash call is titled by what it does, in plain text; the command is inside.
  if (b.name === 'Bash' && b.input && b.input.description) ta.classList.add('plain');
  const delta = editDelta(b.name, b.input);
  if (delta) { const d = document.createElement('span'); d.className = 'tdelta'; d.innerHTML = `${delta.add ? `<i class="a">+${delta.add}</i>` : ''}${delta.del ? `<i class="d">−${delta.del}</i>` : ''}`; ta.after(d); }
  el.querySelector('.tb').appendChild(toolInputView(b.name, b.input));
  if (b.name === 'TodoWrite') el.open = true;
  const r = S.toolResults.get(b.id);
  if (r) fillToolResult(el, r);
  return el;
}
function fillToolResult(node, r) {
  if (node.classList.contains('agent-card')) { paintAgentCard(node); return; }
  node.classList.remove('run');
  node.classList.add(r.isError ? 'err' : 'ok');
  const body = node.querySelector('.tb');
  const old = body.querySelector('pre.out.result'); if (old) old.remove();
  if (r.images && r.images.length && !body.querySelector('.tool-imgs')) {
    const box = document.createElement('div'); box.className = 'tool-imgs';
    for (const im of r.images) box.appendChild(imageEl(im.ref));
    body.appendChild(box);
    node.open = true;   // images are worth seeing right away, like in VS Code
  }
  const io = body.querySelector('.io');
  if (io) {
    const old2 = io.querySelector('.io-out'); if (old2) old2.remove();
    if (r.text && r.text.trim()) {
      const row = document.createElement('div'); row.className = 'io-row io-out' + (r.isError ? ' err' : '');
      row.innerHTML = '<span class="io-l">OUT</span><pre></pre>'; row.querySelector('pre').textContent = r.text;
      io.appendChild(row);
    }
    return;
  }
  if (r.text && r.text.trim()) { const pre = document.createElement('pre'); pre.className = 'out result' + (r.isError ? ' err' : ''); pre.textContent = r.text; body.appendChild(pre); }
}
/** Lines added/removed by an edit, for the tool title (VS Code shows "Added 10 lines"). */
function editDelta(name, i) {
  i = i || {};
  const lines = t => (t ? String(t).split('\n').length : 0);
  if (name === 'Edit') return { add: lines(i.new_string), del: lines(i.old_string) };
  if (name === 'MultiEdit') return (i.edits || []).reduce((a, e) => ({ add: a.add + lines(e.new_string), del: a.del + lines(e.old_string) }), { add: 0, del: 0 });
  if (name === 'Write') return { add: lines(i.content), del: 0 };
  return null;
}
function toolInputView(name, i) {
  i = i || {};
  const wrap = document.createElement('div');
  if (name === 'Bash' || name === 'BashOutput' || name === 'PowerShell') {
    // IN / OUT box, as in the VS Code panel. OUT is added when the result arrives.
    const io = document.createElement('div'); io.className = 'io';
    const row = document.createElement('div'); row.className = 'io-row';
    row.innerHTML = '<span class="io-l">IN</span><pre></pre>';
    row.querySelector('pre').textContent = i.command || i.bash_id || '';
    io.appendChild(row); wrap.appendChild(io);
    return wrap;
  }
  if (name === 'Edit') { wrap.appendChild(diffView(i.file_path, i.old_string, i.new_string)); return wrap; }
  if (name === 'MultiEdit') { for (const ed of i.edits || []) wrap.appendChild(diffView(i.file_path, ed.old_string, ed.new_string)); return wrap; }
  if (name === 'Write') { wrap.appendChild(diffView(i.file_path, '', i.content || '')); return wrap; }
  if (name === 'TodoWrite') {
    const ul = document.createElement('ul'); ul.className = 'todos';
    for (const t of i.todos || []) { const li = document.createElement('li'); li.className = t.status; li.textContent = (t.status === 'completed' ? '✓ ' : t.status === 'in_progress' ? '› ' : '○ ') + (t.content || t.activeForm || ''); ul.appendChild(li); }
    wrap.appendChild(ul); return wrap;
  }
  if (name === 'ExitPlanMode' && i.plan) { wrap.className = 'md'; wrap.innerHTML = md(i.plan); return wrap; }
  const pre = document.createElement('pre'); pre.className = 'out'; pre.textContent = JSON.stringify(i, null, 2); wrap.appendChild(pre);
  return wrap;
}
function diffView(file, a, b) {
  const el = document.createElement('div'); el.className = 'diff';
  const add = (cls, text) => { const d = document.createElement('div'); d.className = cls; d.textContent = text; el.appendChild(d); };
  add('hdr', short(file || ''));
  const A = (a || '').split('\n'), B = (b || '').split('\n');
  let s = 0; while (s < A.length && s < B.length && A[s] === B[s]) s++;
  let ea = A.length - 1, eb = B.length - 1;
  while (ea >= s && eb >= s && A[ea] === B[eb]) { ea--; eb--; }
  for (let k = Math.max(0, s - 2); k < s; k++) add('', '  ' + A[k]);
  if (a) for (let k = s; k <= ea; k++) add('del', '- ' + A[k]);
  for (let k = s; k <= eb; k++) add('add', '+ ' + B[k]);
  for (let k = ea + 1; k <= Math.min(A.length - 1, ea + 2); k++) add('', '  ' + A[k]);
  return el;
}

// ================================================================== agents
async function loadAgents(all) {
  if (!S.sid) return;
  const hostId = S.hostId, sid = S.sid;
  if (all) S.agentsAll = true;
  try {
    const r = await api('GET', `/api/sessions/${sid}/agents${S.agentsAll ? '?all=1' : ''}`);
    if (S.hostId === hostId && S.sid === sid) onAgents({ agents: r.agents, earlier: r.earlier, all: S.agentsAll });
  } catch { /* ignore */ }
}
function onAgents(d) {
  // Live pushes carry the current stretch only: while "show earlier" is on, refetch the full list instead.
  if (S.agentsAll && !d.all) { clearTimeout(S.agentsAllT); S.agentsAllT = setTimeout(() => loadAgents(true), 400); return; }
  S.agents = d.agents || [];
  S.agentsEarlier = d.earlier || 0;
  document.querySelectorAll('#feed .evt-peer[data-from]').forEach(n => { const t = n.querySelector('.evt-t'); if (t) t.textContent = 'Message from ' + agentLabel(n.dataset.from); });
  document.querySelectorAll('#feed .agent-card').forEach(paintAgentCard);
  renderAgentChip();
  if (S.agentSheet === 'map') openAgentMap(true);
  else if (S.agentSheet && S.agentSheet.startsWith('agent:')) openAgent(S.agentSheet.slice(6), true);
}
function renderAgentChip() {
  const chip = $('#agents-btn'); if (!chip) return;
  const list = S.agents || [];
  const running = list.filter(a => a.status === 'running').length;
  const failed = list.filter(a => a.status === 'failed').length;
  chip.hidden = !list.length;
  chip.innerHTML = icon('agents') + `<span>${running ? `${running} agent${running === 1 ? '' : 's'} working` : failed ? `${failed} failed` : `${list.length} agent${list.length === 1 ? '' : 's'}`}</span>`;
  chip.classList.toggle('live', running > 0);
  chip.classList.toggle('warn', !running && failed > 0);
}
function agentMeta(a) {
  const dur = a.usage && a.usage.duration_ms ? fmtDur(a.usage.duration_ms) : a.endedAt && a.startedAt ? fmtDur(a.endedAt - a.startedAt) : a.status === 'running' && a.startedAt ? fmtDur(Date.now() - a.startedAt) : null;
  return [a.subagentType || TASK_TYPES[a.taskType] || a.taskType, a.model ? modelName(a.model) : null, dur, a.usage ? fmtTok(a.usage.total_tokens) + ' tokens' : null].filter(Boolean).join(' · ');
}
function fmtDur(ms) { const s = Math.round(ms / 1000); return s < 60 ? s + 's' : s < 3600 ? Math.floor(s / 60) + 'm ' + (s % 60) + 's' : Math.floor(s / 3600) + 'h ' + Math.floor(s % 3600 / 60) + 'm'; }
function statusDot(st) { return st === 'running' ? 'run' : st === 'completed' ? 'ok' : st === 'pending' ? '' : 'err'; }
const TASK_TYPES = { local_agent: 'subagent', agent: 'subagent', local_workflow: 'workflow', local_bash: 'shell', monitor_mcp: 'monitor', monitor_ws: 'monitor', mcp_task: 'MCP task', in_process_teammate: 'teammate', dream: 'dream' };
function statusLabel(a) {
  if (a.status === 'running') return a.parked ? 'Waiting on background work' : 'Working';
  return { completed: 'Finished', failed: 'Failed', stopped: 'Stopped', killed: 'Stopped', paused: 'Paused', pending: 'Pending' }[a.status] || a.status;
}

function openAgentMap(refresh) {
  const s = sessionInfo(S.hostId, S.sid) || {};
  const list = S.agents || [];
  const agents = list.filter(a => !a.taskType || a.taskType === 'agent' || a.taskType === 'local_agent' || a.subagentType);
  const tasks = list.filter(a => !agents.includes(a));
  const working = agents.filter(a => a.status === 'running').length;
  S.agentSheet = 'map';
  openSheet(b => {
    const sub = [`${agents.length} agent${agents.length === 1 ? '' : 's'}`, working ? `${working} working` : null, tasks.length ? `${tasks.length} running in the background` : null].filter(Boolean).join(' · ');
    b.innerHTML = `<h2>Agent map</h2><p class="sub">${sub}${S.agentsAll ? ' · whole session' : ' · since the last compaction'}</p><div class="opt-list" id="am"></div>`;
    const box = b.querySelector('#am');
    const row = (dot, title, sub, fn, indent) => {
      const r = document.createElement('div'); r.className = 'opt-row';
      r.innerHTML = `<span class="sdot ${dot}"></span><div class="main"><b></b><small></small></div>${fn ? '<span class="check" style="visibility:visible">›</span>' : ''}`;
      if (indent) r.style.paddingLeft = (14 + indent * 18) + 'px';
      r.querySelector('b').textContent = title; r.querySelector('small').textContent = sub;
      if (fn) r.onclick = fn;
      box.appendChild(r);
    };
    row(s.state === 'running' ? 'run' : 'ok', s.title || 'Main agent', [modelName(s.model), 'main agent'].filter(Boolean).join(' · '));
    for (const a of agents) row(statusDot(a.status), a.description, agentMeta(a), () => openAgent(a.toolUseId || a.id), Math.min(a.depth || 1, 3));
    if (S.agentsEarlier && !S.agentsAll) {
      const more = document.createElement('button'); more.className = 'btn soft wide'; more.style.marginTop = '10px';
      more.textContent = `Show ${S.agentsEarlier} earlier agent${S.agentsEarlier === 1 ? '' : 's'}`;
      more.onclick = () => { more.disabled = true; more.textContent = 'Loading…'; loadAgents(true); };
      b.appendChild(more);
    } else if (S.agentsAll) {
      const less = document.createElement('button'); less.className = 'btn soft wide'; less.style.marginTop = '10px';
      less.textContent = 'Show only the current part of the conversation';
      less.onclick = () => { S.agentsAll = false; loadAgents(false); };
      b.appendChild(less);
    }
    if (tasks.length) {
      const h = document.createElement('h4'); h.textContent = 'Running in the background'; b.appendChild(h);
      const tb = document.createElement('div'); tb.className = 'opt-list'; b.appendChild(tb);
      for (const t of tasks) {
        const r = document.createElement('div'); r.className = 'opt-row';
        r.innerHTML = `<span class="sdot ${statusDot(t.status)}"></span><div class="main"><b></b><small></small></div>`;
        r.querySelector('b').textContent = t.description; r.querySelector('small').textContent = [TASK_TYPES[t.taskType] || t.taskType || 'task', statusLabel(t), t.usage ? fmtDur(t.usage.duration_ms) : null].filter(Boolean).join(' · ');
        tb.appendChild(r);
      }
    }
    if (!list.length) { const e = document.createElement('p'); e.className = 'sub'; e.textContent = 'Agents and tasks show here while they run.'; b.appendChild(e); }
  });
}

function openAgent(key, refresh) {
  const a = (S.agents || []).find(x => x.toolUseId === key || x.id === key);
  if (!a) { if (!refresh) { loadAgents(true).then(() => { if ((S.agents || []).some(x => x.toolUseId === key || x.id === key)) openAgent(key, true); else toast('Agent details are not available yet'); }); } return; }
  S.agentSheet = 'agent:' + key;
  openSheet(b => {
    b.innerHTML = `<div class="sheet-back"><button class="iconbtn" aria-label="Back"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></button><h2></h2></div><p class="sub" id="ag-sub"></p><div id="ag-sum" class="md"></div><details class="think" id="ag-prompt"><summary>Prompt</summary><div class="md"></div></details><div class="actions"><button class="btn primary" id="ag-open">Open transcript</button></div>`;
    b.querySelector('h2').textContent = a.description;
    b.querySelector('.sheet-back button').onclick = () => openAgentMap();
    b.querySelector('#ag-sub').textContent = [statusLabel(a), a.subagentType, a.model ? modelName(a.model) : null, a.background ? 'background' : null, a.depth > 1 ? 'spawned by an agent' : 'spawned by the main agent', a.usage ? `${fmtTok(a.usage.total_tokens)} tokens · ${a.usage.tool_uses} tool uses · ${fmtDur(a.usage.duration_ms)}` : null, a.lastTool ? 'last: ' + a.lastTool : null].filter(Boolean).join(' · ');
    if (a.summary) b.querySelector('#ag-sum').innerHTML = md(a.summary);
    if (a.error) b.querySelector('#ag-sum').innerHTML += `<p class="err">${esc(a.error)}</p>`;
    const pr = b.querySelector('#ag-prompt');
    if (a.prompt) pr.querySelector('.md').innerHTML = md(a.prompt); else pr.hidden = true;
    b.querySelector('#ag-open').onclick = () => openAgentTranscript(a);
  });
}

async function openAgentTranscript(a) {
  closeSheet();
  const v = document.createElement('section');
  v.className = 'view sub-view';
  v.innerHTML = `<header class="topbar session-bar"><button class="iconbtn" aria-label="Back"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></button><div class="s-head"><b></b><small></small></div><span style="width:40px"></span></header><main class="scroll sub-feed"><div class="sys">Loading…</div></main>`;
  v.querySelector('b').textContent = a.description;
  v.querySelector('small').textContent = agentMeta(a);
  const close = () => { v.remove(); S.subView = null; };
  v.querySelector('button').onclick = close;
  S.subView = close;
  $('#app').appendChild(v);
  try {
    const r = await api('GET', `/api/sessions/${S.sid}/agents/${encodeURIComponent(a.toolUseId || a.agentId || a.id)}/transcript`);
    const feed = v.querySelector('.sub-feed'); feed.innerHTML = '';
    if (!r.entries.length) feed.innerHTML = '<div class="sys">No messages yet</div>';
    const results = new Map();
    for (const e of r.entries) for (const b of e.blocks) if (b.t === 'tool_result') results.set(b.id, b);
    const saved = S.toolResults; S.toolResults = results;
    for (const e of r.entries) for (const b of e.blocks) { if (b.t === 'tool_result') continue; const n = renderBlock(e, b); if (n) feed.appendChild(n); }
    S.toolResults = saved;
  } catch (e) { v.querySelector('.sub-feed').innerHTML = `<div class="sys">${esc(e.message)}</div>`; }
}

// ================================================================== pending cards
/** Adds new cards and removes answered ones, leaving cards you're typing in untouched. Returns true if any were added. */
function syncCards(box, items, withWhere) {
  const want = new Map(items.map(p => [p.hostId + ':' + p.id, p]));
  for (const el of [...box.children]) if (!want.has(el.dataset.key)) el.remove();
  const have = new Set([...box.children].map(el => el.dataset.key));
  let added = false;
  for (const [k, p] of want) if (!have.has(k)) { const c = pendingCard(p, withWhere); c.dataset.key = k; box.appendChild(c); added = true; }
  return added;
}
function pendingCard(p, withWhere) {
  const card = document.createElement('div');
  card.className = 'card';
  const s = sessionInfo(p.hostId, p.sessionId);
  const whereHtml = withWhere ? `<div class="where">${multi() ? esc(hostName(p.hostId)) + ' · ' : ''}${esc((s && s.title) || 'Session')} · ${esc(base(s && s.cwd))} ›</div>` : '';
  const answer = body => resolve(p.hostId, p.id, body, card);

  if (p.kind === 'waiting') {
    card.innerHTML = `<div class="ch"><b>Your turn</b><span class="badge waiting">Waiting</span></div>${whereHtml}<div class="md"></div><div class="actions"><button class="btn primary">Reply</button></div>`;
    card.querySelector('.md').innerHTML = p.message ? md(p.message.length > 500 ? p.message.slice(0, 500) + '…' : p.message) : '';
    card.querySelector('.btn').onclick = () => openSession(p.hostId, p.sessionId);
  } else if (p.kind === 'permission') {
    const plan = p.tool === 'ExitPlanMode';
    card.innerHTML = `<div class="ch"><b>${plan ? 'Accept this plan?' : 'Allow ' + esc(prettyTool(p.tool)) + '?'}</b><span class="badge needs-you">${plan ? 'Plan' : 'Permission'}</span></div>${whereHtml}<div class="detail"></div><div class="choices"></div><div class="instead"><input placeholder="Tell Claude what to do instead"><button class="iconbtn sendi" aria-label="Send">${icon('send')}</button></div>`;
    const detail = card.querySelector('.detail');
    if (p.reason) { const r = document.createElement('div'); r.className = 'reason'; r.textContent = p.reason; detail.appendChild(r); }
    if (plan) { const d = document.createElement('div'); d.className = 'plan md'; d.innerHTML = md((p.input && p.input.plan) || ''); detail.appendChild(d); }
    else detail.appendChild(toolInputView(p.tool, p.input));
    const box = card.querySelector('.choices');
    let n = 0;
    const choice = (label, fn, primary) => {
      const b = document.createElement('button'); b.className = 'choice' + (primary ? ' primary' : '');
      b.innerHTML = `<span class="num">${++n}</span><span class="lbl"></span>`;
      b.querySelector('.lbl').textContent = label; b.onclick = fn; box.appendChild(b);
    };
    const opts = p.options || [];
    if (plan) {
      const modeName = { acceptEdits: 'auto-accept edits', auto: 'auto mode', default: 'manual approval', bypassPermissions: 'bypass permissions' };
      const modeOpts = opts.filter(o => o.type === 'setMode' && o.mode && o.mode !== 'plan');
      modeOpts.forEach((o, i) => choice(`Yes, and use ${modeName[o.mode] || o.mode}`, () => answer({ action: 'allow', apply: [o.index] }), i === 0));
      choice('Yes, and manually approve edits', () => answer({ action: 'allow', apply: [] }), !modeOpts.length);
      choice('No, keep planning', () => answer({ action: 'deny', message: 'Keep planning.' }));
    } else {
      choice('Yes', () => answer({ action: 'allow', apply: [] }), true);
      opts.forEach(o => choice(`Yes, ${o.label.charAt(0).toLowerCase() + o.label.slice(1)}`, () => answer({ action: 'allow', apply: [o.index] })));
      choice('No', () => answer({ action: 'deny', message: '' }));
    }
    const inp = card.querySelector('.instead input');
    const instead = () => { const v = inp.value.trim(); if (!v) { inp.focus(); return; } answer({ action: 'deny', message: v }); };
    card.querySelector('.sendi').onclick = instead;
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') instead(); });
  } else if (p.kind === 'question') {
    const qs = (p.input && p.input.questions) || [];
    const ans = S.answers[p.id] = S.answers[p.id] || {};
    card.innerHTML = `<div class="ch"><b>Claude has ${qs.length > 1 ? 'questions' : 'a question'}</b><span class="badge needs-you">Question</span></div>${whereHtml}<div class="qs"></div><div class="actions two"><button class="btn soft">Skip</button><button class="btn primary">Submit</button></div>`;
    const box = card.querySelector('.qs');
    qs.forEach((q, qi) => {
      const el = document.createElement('div'); el.className = 'q';
      el.innerHTML = `<div class="qh"></div><div class="qq"></div><div class="opts"></div><input class="other" placeholder="Something else…">`;
      el.querySelector('.qh').textContent = q.header || '';
      el.querySelector('.qq').textContent = q.question;
      const opts = el.querySelector('.opts'), other = el.querySelector('.other'), chosen = new Set();
      const sync = () => { const l = [...chosen]; if (other.value.trim()) l.push(other.value.trim()); ans[q.question] = l.join(', '); };
      (q.options || []).forEach(o => {
        const row = document.createElement('label'); row.className = 'opt';
        row.innerHTML = `<input type="${q.multiSelect ? 'checkbox' : 'radio'}" name="q${p.id}${qi}"><span><b></b><small></small></span>`;
        row.querySelector('b').textContent = o.label; row.querySelector('small').textContent = o.description || '';
        const inp = row.querySelector('input');
        inp.onchange = () => {
          if (!q.multiSelect) { chosen.clear(); opts.querySelectorAll('.opt').forEach(n => n.classList.remove('sel')); other.value = ''; }
          if (inp.checked) { chosen.add(o.label); row.classList.add('sel'); } else { chosen.delete(o.label); row.classList.remove('sel'); }
          sync();
        };
        opts.appendChild(row);
      });
      other.oninput = () => { if (!q.multiSelect && other.value) { chosen.clear(); opts.querySelectorAll('input').forEach(i => { i.checked = false; }); opts.querySelectorAll('.opt').forEach(n => n.classList.remove('sel')); } sync(); };
      box.appendChild(el);
    });
    const [skip, send] = card.querySelectorAll('.actions .btn');
    send.onclick = () => { if (qs.some(q => !ans[q.question])) return toast('Answer each question first', 'error'); answer({ action: 'answer', answers: ans }); };
    skip.onclick = () => answer({ action: 'deny', message: 'The user skipped the question.' });
  }
  const w = card.querySelector('.where'); if (w) w.onclick = () => openSession(p.hostId, p.sessionId);
  return card;
}

async function resolve(hostId, id, body, card) {
  card.querySelectorAll('button').forEach(b => { b.disabled = true; });
  try { await hostApi(hostById(hostId), 'POST', `/api/pending/${id}`, body); card.remove(); if (NATIVE && NATIVE.clearNotification) NATIVE.clearNotification(); }
  catch (e) { toast(e.message, 'error'); card.querySelectorAll('button').forEach(b => { b.disabled = false; }); }
}

function notify(title, body) {
  if (NATIVE && NATIVE.notify) { NATIVE.notify(title, String(body || '').slice(0, 240)); return; }
  try { navigator.vibrate && navigator.vibrate([60, 50, 60]); } catch { /* ignore */ }
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted') { try { new Notification(title, { body, tag: 'tetherline' }); } catch { /* ignore */ } }
}

function alertPending(h, p) {
  const s = sessionInfo(h.id, p.sessionId);
  const title = p.kind === 'waiting' ? 'Claude is waiting for you' : p.kind === 'question' ? 'Claude has a question' : p.tool === 'ExitPlanMode' ? 'Plan ready for review' : `Allow ${prettyTool(p.tool)}?`;
  notify(title, (multi() ? h.name + ' · ' : '') + (s && s.title ? s.title + ': ' : '') + (p.kind === 'permission' ? toolSummary(p.tool, p.input) || '' : p.message || ''));
}

function notifyFinished(h, d) {
  if (store.get('cr.notifyDone') === '0' || !d || d.ok === undefined) return;
  const hidden = document.hidden || (NATIVE && NATIVE.isForeground && !NATIVE.isForeground());
  if (!hidden && S.hostId === h.id && S.sid === d.sessionId) return;
  notify(d.ok === false ? 'Claude stopped with an error' : 'Claude finished', (multi() ? h.name + ' · ' : '') + (d.title || 'Your session is ready for the next step'));
}

// ================================================================== composer
async function sendMessage() {
  const ta = $('#input');
  const text = ta.value.trim();
  if ((!text && !S.images.length) || !S.sid) return;
  if (text === '/model' || text === '/effort') { ta.value = ''; autosize(ta); return openModelSheet(); }
  if (text === '/permissions' || text === '/mode') { ta.value = ''; autosize(ta); return openModeSheet(); }
  hidePalette();
  const images = S.images.map(i => ({ media_type: i.media_type, data: i.data }));
  ta.value = ''; S.images = []; renderAttachments(); autosize(ta); updateSendButton();
  try {
    const r = await api('POST', `/api/sessions/${S.sid}/message`, { text, images });
    if (r.result === 'resumed') toast('No VS Code window has this folder open, so the session runs here on the bridge');
    if (r.result === 'queued') toast('Claude will see this at its next step');
    S.turnStart = S.turnStart || Date.now();
  } catch (e) { ta.value = text; autosize(ta); updateSendButton(); toast(e.message, 'error'); }
}
function interrupt() { if (S.sid) api('POST', `/api/sessions/${S.sid}/stop`).catch(e => toast(e.message, 'error')); }
function autosize(ta) { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 260) + 'px'; }

// ---------------------------------------------------------------- photos
async function addImages(files) {
  for (const f of [...files].slice(0, 6 - S.images.length)) {
    try { S.images.push(await shrinkImage(f)); } catch (e) { toast(`Couldn't add ${f.name}: ${e.message}`, 'error'); }
  }
  renderAttachments(); updateSendButton();
}
function shrinkImage(file) {
  // Phone photos are huge: scale to at most 1600px and re-encode as JPEG (~300 KB).
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const max = 1600, k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      const dataUrl = c.toDataURL('image/jpeg', 0.85);
      res({ media_type: 'image/jpeg', data: dataUrl.split(',')[1], preview: dataUrl });
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('not an image')); };
    img.src = url;
  });
}
function renderAttachments() {
  const box = $('#attachments');
  box.innerHTML = '';
  box.hidden = !S.images.length;
  S.images.forEach((im, i) => {
    const d = document.createElement('div'); d.className = 'thumb';
    d.innerHTML = '<img alt=""><button aria-label="Remove">×</button>';
    d.querySelector('img').src = im.preview;
    d.querySelector('button').onclick = () => { S.images.splice(i, 1); renderAttachments(); updateSendButton(); };
    box.appendChild(d);
  });
}

// ---------------------------------------------------------------- slash palette
let palIndex = 0;
function updatePalette() {
  const v = $('#input').value;
  const pal = $('#palette');
  if (!/^\/[^\s]*$/.test(v)) return hidePalette();
  const q = v.slice(1).toLowerCase();
  const local = [{ name: 'model', description: 'Choose the model and effort' }, { name: 'mode', description: 'Permission mode: ask, accept edits, plan…' }];
  const cmds = (S.controls && S.controls.commands) || [];
  const all = [...local, ...cmds.filter(c => c.name !== 'model' && c.name !== 'effort')];
  const list = all.filter(c => c.name.toLowerCase().includes(q)).sort((a, b) => (a.name.toLowerCase().startsWith(q) ? 0 : 1) - (b.name.toLowerCase().startsWith(q) ? 0 : 1)).slice(0, 40);
  if (!list.length) { pal.innerHTML = `<div class="pal-item"><small>${cmds.length ? 'No matching command' : 'Commands appear once the session is running'}</small></div>`; pal.hidden = false; return; }
  palIndex = Math.min(palIndex, list.length - 1);
  pal.innerHTML = '';
  list.forEach((c, i) => {
    const it = document.createElement('div'); it.className = 'pal-item' + (i === palIndex ? ' sel' : '');
    it.innerHTML = '<b></b><small></small>';
    it.querySelector('b').innerHTML = '/' + esc(c.name) + (c.hint ? ` <i>${esc(c.hint)}</i>` : '');
    it.querySelector('small').textContent = c.description || '';
    it.onclick = () => pickCommand(c);
    pal.appendChild(it);
  });
  pal.hidden = false;
}
function pickCommand(c) {
  hidePalette();
  if (c.name === 'model') { $('#input').value = ''; return openModelSheet(); }
  if (c.name === 'mode') { $('#input').value = ''; return openModeSheet(); }
  const ta = $('#input'); ta.value = '/' + c.name + ' '; ta.focus(); autosize(ta); updateSendButton();
}
function hidePalette() { $('#palette').hidden = true; palIndex = 0; }

// ================================================================== sheets
function openSheet(build) { const body = $('#sheet-body'); body.innerHTML = ''; build(body); $('#sheet').hidden = false; }
function closeSheet() { $('#sheet').hidden = true; S.agentSheet = null; }

async function ensureRunning() {
  const s = sessionInfo(S.hostId, S.sid) || {};
  if (s.controllable) return true;
  if (s.kind === 'terminal') { toast('This session runs in a terminal. Change its model or mode there.', 'error'); return false; }
  try {
    toast(S.controls && S.controls.canOpenInVSCode ? 'Opening in VS Code…' : 'Starting the session…');
    const r = await api('POST', `/api/sessions/${S.sid}/open`);
    S.controls = r.controls; renderSession(); return true;
  } catch (e) { toast(e.message, 'error'); return false; }
}

async function control(action, value) {
  const hostId = S.hostId, sid = S.sid;
  try {
    const r = await api('POST', `/api/sessions/${sid}/control`, { action, value });
    if (S.hostId === hostId && S.sid === sid && S.controls && r && typeof r === 'object' && !Array.isArray(r)) { for (const k of ['model', 'effort', 'permissionMode', 'title']) if (k in r) S.controls[k] = r[k]; renderSession(); }
    return r;
  }
  catch (e) { toast(e.message, 'error'); throw e; }
}

async function openModelSheet() {
  if (!(await ensureRunning())) return;
  await refreshControls();
  const c = S.controls || {};
  const sess = sessionInfo(S.hostId, S.sid) || {};
  const applied = sess.applied || c.applied || {};
  const models = c.models && c.models.length ? c.models : FALLBACK_MODELS;
  const curModel = sess.model || c.model;
  const cur = models.find(m => m.value === curModel || m.resolved === curModel) || models.find(m => m.value === 'default');
  openSheet(b => {
    b.innerHTML = `<h2>Model</h2><p class="sub">Changes apply to this session from the next message, in VS Code too.</p><div class="opt-list" id="ml"></div>
      <h4>Effort</h4><div class="seg" id="ef"></div><p class="sub" id="ef-note" style="margin-top:8px"></p>
      <div class="opt-list" id="tg"></div>
      <div id="st-wrap"><h4>Output style</h4><div class="opt-list" id="st"></div></div>`;
    const ml = b.querySelector('#ml');
    for (const m of models) {
      const row = document.createElement('div');
      row.className = 'opt-row' + (cur && cur.value === m.value ? ' sel' : '');
      row.innerHTML = `<span class="ico">${icon('sparkle')}</span><div class="main"><b></b><small></small></div><span class="check">${icon('check')}</span>`;
      row.querySelector('b').textContent = m.name || m.value;
      row.querySelector('small').textContent = m.description || m.value;
      row.onclick = async () => { try { await control('model', m.value); ml.querySelectorAll('.opt-row').forEach(r => r.classList.remove('sel')); row.classList.add('sel'); renderEfforts(m); } catch { /* toasted */ } };
      ml.appendChild(row);
    }
    const ef = b.querySelector('#ef');
    function renderEfforts(m) {
      ef.innerHTML = '';
      const levels = (m && m.efforts && m.efforts.length) ? m.efforts : ['low', 'medium', 'high'];
      const curEff = applied.effort || c.effort || sess.effort;
      for (const l of levels) {
        const bt = document.createElement('button'); bt.textContent = EFFORT_LABEL[l] || l;
        if (curEff === l) bt.classList.add('sel');
        bt.onclick = async () => { try { await control('effort', l); ef.querySelectorAll('button').forEach(x => x.classList.remove('sel')); bt.classList.add('sel'); } catch { /* toasted */ } };
        ef.appendChild(bt);
      }
      b.querySelector('#ef-note').textContent = 'Higher effort thinks longer and works more thoroughly; lower is faster and cheaper.' + (levels.includes('max') ? ' Max applies to this session only.' : '');
    }
    renderEfforts(cur);
    const tg = b.querySelector('#tg');
    const toggle = (ic, label, sub, on, fn) => {
      const row = document.createElement('div'); row.className = 'opt-row';
      row.innerHTML = `<span class="ico">${icon(ic)}</span><div class="main"><b></b><small></small></div><span class="switch ${on ? 'on' : ''}"><i></i></span>`;
      row.querySelector('b').textContent = label; row.querySelector('small').textContent = sub;
      row.onclick = async () => { const sw = row.querySelector('.switch'); const next = !sw.classList.contains('on'); try { await fn(next); sw.classList.toggle('on', next); } catch { /* toasted */ } };
      tg.appendChild(row);
    };
    if (applied.ultracodeAvailable) toggle('ultra', 'Ultracode', 'Run dynamic workflows on every task (this session only)', !!applied.ultracodeRequested, v => control('ultracode', v));
    toggle('brain', 'Thinking', 'Extended thinking before answering', !c.thinkingOff, v => control('thinking', v));
    if (cur && cur.fast) toggle('zap', 'Fast mode', 'Faster responses on supported models', sess.fastMode === 'on' || c.fastMode === 'on', () => control('fast'));
    const styles = c.styles || [];
    const stWrap = b.querySelector('#st-wrap'); stWrap.hidden = styles.length < 2;
    const st = b.querySelector('#st');
    for (const name of styles) {
      const row = document.createElement('div'); row.className = 'opt-row' + ((sess.outputStyle || c.outputStyle || 'default').toLowerCase() === String(name).toLowerCase() ? ' sel' : '');
      row.innerHTML = `<span class="ico">${icon('edit')}</span><div class="main"><b></b></div><span class="check">${icon('check')}</span>`;
      row.querySelector('b').textContent = name;
      row.onclick = async () => { try { await control('outputStyle', name); st.querySelectorAll('.opt-row').forEach(r => r.classList.remove('sel')); row.classList.add('sel'); } catch { /* toasted */ } };
      st.appendChild(row);
    }
  });
}

async function openModeSheet() {
  if (!(await ensureRunning())) return;
  const c = S.controls || {};
  const s = sessionInfo(S.hostId, S.sid) || {};
  const current = s.permissionMode || c.permissionMode;
  const modelInfo = (c.models || []).find(m => m.value === c.model || m.resolved === c.model);
  const modes = (c.modes || ['default', 'acceptEdits', 'plan', 'auto']).filter(m => m !== 'dontAsk' || current === 'dontAsk').filter(m => m !== 'auto' || !modelInfo || modelInfo.auto !== false || current === 'auto');
  openSheet(b => {
    b.innerHTML = `<h2>Mode</h2><p class="sub">How much Claude can do without asking.</p><div class="opt-list"></div>`;
    const list = b.querySelector('.opt-list');
    for (const m of modes) {
      const info = MODES[m] || { label: m, desc: '' };
      const row = document.createElement('div');
      row.className = 'opt-row' + (current === m ? ' sel' : '');
      row.innerHTML = `<span class="ico"></span><div class="main"><b></b><small></small></div><span class="check">${icon('check')}</span>`;
      row.querySelector('.ico').innerHTML = icon(info.icon || 'hand');
      row.querySelector('b').textContent = info.label;
      row.querySelector('small').textContent = info.desc;
      row.onclick = async () => { try { await control('mode', m); closeSheet(); toast(`${info.label} mode`); } catch { /* toasted */ } };
      list.appendChild(row);
    }
  });
}

function sheetList(b, title, sub) {
  b.innerHTML = `<h2></h2><p class="sub"></p><div class="opt-list"></div>`;
  b.querySelector('h2').textContent = title;
  b.querySelector('.sub').textContent = sub || '';
  const list = b.querySelector('.opt-list');
  return (ico, label, small, fn, cls = '') => {
    const row = document.createElement('div'); row.className = 'opt-row ' + cls;
    row.innerHTML = `<span class="ico"></span><div class="main"><b></b><small></small></div>`;
    row.querySelector('.ico').innerHTML = ICON_PATHS[ico] ? icon(ico) : ''; if (!ICON_PATHS[ico]) row.querySelector('.ico').textContent = ico;
    row.querySelector('b').textContent = label; row.querySelector('small').textContent = small || '';
    if (fn) row.onclick = fn;
    list.appendChild(row);
    return row;
  };
}

function openSessionMenu() {
  const s = sessionInfo(S.hostId, S.sid) || {};
  const where = s.kind || (S.controls && S.controls.where);
  const terminal = where === 'terminal';
  openSheet(b => {
    const item = sheetList(b, s.title || 'Session', [s.cwd, where ? WHERE[where] : null].filter(Boolean).join(' · '));
    if (!terminal) {
      item('agents', 'Agent map', `${(S.agents || []).length} agent${(S.agents || []).length === 1 ? '' : 's'} and tasks`, () => openAgentMap());
      item('gauge', 'Context usage', 'How full the context window is', showContext);
      item('compact', 'Compact conversation', 'Summarize history to free up context', () => { closeSheet(); quickSend('/compact'); });
      item('sparkle', 'Model & effort', '', () => openModelSheet());
      item('plan', 'Permission mode', '', () => openModeSheet());
      item('plug', 'MCP servers', 'See status, turn servers on or off', showMcp);
      item('slash', 'Commands & skills', 'Browse slash commands', () => { closeSheet(); $('#cmd-btn').click(); });
      item('edit', 'Rename', '', renameSession);
    }
    if (s.state === 'running' && !terminal) item('toBg', 'Move running command to background', 'Like Ctrl+B in the terminal', async () => { closeSheet(); try { await control('background'); toast('Moved to background'); } catch { /* toasted */ } });
    if (s.state === 'running' || s.state === 'needs-you') item('stop', 'Stop Claude', 'Interrupt the current turn', () => { closeSheet(); interrupt(); }, 'danger');
    if (where === 'phone') item('power', 'Close session', 'Stop the Claude process on the bridge', async () => { closeSheet(); try { await control('release'); toast('Closed'); } catch { /* toasted */ } });
    item('copy', 'Copy session id', S.sid, () => { closeSheet(); copyText(S.sid); });
  });
}

function copyText(t) {
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(t).then(() => toast('Copied')).catch(() => toast(t));
  else { const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); toast('Copied'); } catch { toast(t); } ta.remove(); }
}

async function quickSend(text) {
  try { await api('POST', `/api/sessions/${S.sid}/message`, { text }); } catch (e) { toast(e.message, 'error'); }
}

function renameSession() {
  const s = sessionInfo(S.hostId, S.sid) || {};
  openSheet(b => {
    b.innerHTML = `<h2>Rename</h2><label class="field"><span>Title</span><input id="rn" maxlength="200"></label><div class="actions"><button class="btn soft">Cancel</button><button class="btn primary">Save</button></div>`;
    const inp = b.querySelector('#rn'); inp.value = s.title || ''; setTimeout(() => inp.focus(), 50);
    const [cancel, save] = b.querySelectorAll('.btn');
    cancel.onclick = closeSheet;
    save.onclick = async () => { try { await control('rename', inp.value); closeSheet(); } catch { /* toasted */ } };
  });
}

async function showMcp() {
  if (!(await ensureRunning())) return;
  openSheet(b => { b.innerHTML = '<h2>MCP servers</h2><p class="sub">Loading…</p>'; });
  try {
    const r = await control('mcp');
    const servers = (r && r.mcpServers) || [];
    openSheet(b => {
      const item = sheetList(b, 'MCP servers', servers.length ? 'Tap a server to turn it on or off for this session.' : 'No MCP servers configured.');
      for (const sv of servers) {
        const on = sv.status !== 'disabled';
        const label = { connected: 'Connected', failed: 'Failed', 'needs-auth': 'Needs sign-in', pending: 'Connecting', disabled: 'Off' }[sv.status] || sv.status;
        item(sv.status === 'connected' ? 'check' : sv.status === 'failed' ? 'x' : 'plug', sv.name, label + (sv.serverInfo ? ` · ${sv.serverInfo.name} ${sv.serverInfo.version}` : ''), async () => {
          try { await control('mcp_toggle', { name: sv.name, enabled: !on }); toast(`${sv.name} turned ${on ? 'off' : 'on'}`); showMcp(); } catch { /* toasted */ }
        });
      }
    });
  } catch { closeSheet(); }
}

async function showContext() {
  if (!(await ensureRunning())) return;
  openSheet(b => { b.innerHTML = '<h2>Context</h2><p class="sub">Loading…</p>'; });
  try {
    const u = await control('context');
    openSheet(b => {
      const pct = Math.round(u.percentage || (u.totalTokens / u.maxTokens * 100) || 0);
      b.innerHTML = `<h2>Context ${pct}% full</h2><p class="sub">${fmtTok(u.totalTokens)} of ${fmtTok(u.maxTokens)} tokens · ${esc(modelName(u.model))}</p><div class="meter"><i style="width:${Math.min(100, pct)}%"></i></div><div id="cats"></div><div class="actions"><button class="btn soft">Close</button><button class="btn primary">Compact now</button></div>`;
      const cats = b.querySelector('#cats');
      for (const c of (u.categories || []).filter(c => c.tokens > 0 && c.kind !== 'deferred')) {
        const r = document.createElement('div'); r.className = 'kv'; r.innerHTML = '<span></span><span></span>';
        r.firstChild.textContent = c.name; r.lastChild.textContent = fmtTok(c.tokens); cats.appendChild(r);
      }
      const [close, compact] = b.querySelectorAll('.btn');
      close.onclick = closeSheet;
      compact.onclick = () => { closeSheet(); quickSend('/compact'); };
    });
  } catch { closeSheet(); }
}
function fmtTok(n) { n = n || 0; return n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(n); }

async function openSettings() {
  openSheet(b => {
    const one = HOSTS.length === 1 && HOSTS[0];
    const item = sheetList(b, 'Settings', one ? ((RT.get(one.id) || {}).connected ? `Connected to ${one.name}` : `${one.name} · ${hostStatus(one).toLowerCase()}`) : HOSTS.length ? `${HOSTS.length} computers` : Relay.signedIn ? 'No computers yet' : '');
    const theme = store.get('cr.theme') || 'dark';
    item('theme', 'Appearance', { dark: 'Dark', light: 'Light', system: 'Match phone' }[theme], () => {
      const next = { dark: 'light', light: 'system', system: 'dark' }[theme];
      store.set('cr.theme', next); applyTheme(); openSettings();
    });
    const notifyOn = store.get('cr.notifyDone') !== '0';
    item(notifyOn ? 'bell' : 'bellOff', 'Notify when Claude finishes', notifyOn ? 'On' : 'Off', () => { store.set('cr.notifyDone', notifyOn ? '0' : '1'); openSettings(); });

    renderAccountSection(b);

    const h4 = document.createElement('h4'); h4.textContent = 'Computers'; b.appendChild(h4);
    const list = document.createElement('div'); list.className = 'opt-list'; b.appendChild(list);
    for (const h of HOSTS) {
      const r = rt(h.id);
      const row = document.createElement('div'); row.className = 'opt-row';
      row.innerHTML = `<span class="ico"></span><div class="main"><b></b><small></small></div><span class="check" style="visibility:visible">›</span>`;
      row.querySelector('.ico').innerHTML = icon('computer') + `<i class="cdot ${r.connected ? 'on' : ''}"></i>`;
      row.querySelector('b').textContent = h.name;
      row.querySelector('small').textContent = h.relay ? `Through the relay · ${hostStatus(h).toLowerCase()}` : `${h.base || location.host}${r.connected ? '' : ' · offline'}`;
      row.onclick = () => openComputer(h);
      list.appendChild(row);
    }
    const add = document.createElement('div'); add.className = 'opt-row';
    add.innerHTML = `<span class="ico">${icon('plus')}</span><div class="main"><b>Add a computer</b><small>Sign in with GitHub, or pair one on the same network</small></div>`;
    add.onclick = () => { closeSheet(); S.addMode = true; show('setup'); };
    list.appendChild(add);
  });
}

/** Settings: the GitHub account this phone is signed in with, and which relay it uses. */
function renderAccountSection(b) {
  // Pages without WebCrypto (plain http on the LAN) can't use the relay at all.
  if (!Relay.signedIn && !(E2E && E2E.available())) return;
  const h4 = document.createElement('h4'); h4.textContent = 'Account'; b.appendChild(h4);
  const list = document.createElement('div'); list.className = 'opt-list'; b.appendChild(list);
  const row = (ico, label, small, fn, cls = '') => {
    const r = document.createElement('div'); r.className = 'opt-row ' + cls;
    r.innerHTML = `<span class="ico"></span><div class="main"><b></b><small></small></div>`;
    if (ico) r.querySelector('.ico').innerHTML = icon(ico);
    r.querySelector('b').textContent = label; r.querySelector('small').textContent = small || '';
    if (fn) r.onclick = fn; else r.classList.add('static');
    list.appendChild(r); return r;
  };
  if (Relay.signedIn) {
    const a = Relay.state.account;
    const r = row(null, a.name || (a.login ? '@' + a.login : 'Signed in'), `${a.login ? '@' + a.login + ' · ' : ''}signed in with GitHub`);
    const ico = r.querySelector('.ico'); ico.classList.add('avatar');
    const initials = () => { ico.textContent = (a.name || a.login || '?').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 2).toUpperCase() || '?'; };
    if (a.avatar) {
      const img = document.createElement('img');
      img.alt = ''; img.referrerPolicy = 'no-referrer'; img.decoding = 'async';
      img.onerror = () => { img.remove(); initials(); };   // offline or blocked by the page's CSP
      img.src = a.avatar;                                    // validated: https://avatars.githubusercontent.com only
      ico.appendChild(img);
    } else initials();
    row('logout', 'Sign out', 'Removes this phone from your account and forgets its keys', async () => {
      if (!confirm('Sign out of GitHub on this phone? Each computer will ask you to approve it again next time.')) return;
      closeSheet();
      await relaySignOut();
      toast('Signed out');
    }, 'danger');
  } else if (canRelaySignIn()) {
    row('github', 'Sign in with GitHub', 'Reach your computers from anywhere, end-to-end encrypted', () => { closeSheet(); relaySignIn(); });
  }
  const cur = Relay.signedIn ? Relay.state.url : relayUrl();
  row('globe', 'Relay server', cur ? cur.replace(/^https:\/\//, '') : 'Not set', openRelaySheet);
}

function openRelaySheet() {
  openSheet(b => {
    b.innerHTML = `<h2>Relay server</h2><p class="sub">The server that forwards encrypted messages between this phone and your computers. It can't read them.</p>
      <label class="field"><span>Relay address</span><input id="relay-url" class="relay-url" type="url" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="300" placeholder="https://relay.example.com"></label>
      <p class="err" id="relay-err"></p>
      <div class="actions"><button class="btn soft" id="relay-reset">Use default</button><button class="btn primary" id="relay-save">Save</button></div>`;
    const inp = b.querySelector('#relay-url'), err = b.querySelector('#relay-err');
    inp.value = Relay.signedIn ? Relay.state.url : (relayUrl() || '');
    b.querySelector('#relay-reset').hidden = !RELAY_DEFAULT || !store.get('cr.relayCustom');
    const apply = async value => {
      const cur = Relay.signedIn ? Relay.state.url : relayUrl();
      if (value === cur) { closeSheet(); return; }
      if (Relay.signedIn) {
        if (!confirm('Changing the relay signs this phone out. Continue?')) return;
        await relaySignOut({ quiet: true });
      }
      if (value && value !== RELAY_DEFAULT) store.set('cr.relayCustom', value); else store.del('cr.relayCustom');
      closeSheet();
      toast(value ? 'Relay saved' : 'Relay cleared');
      if (!hasAny()) show('setup'); else if (S.view === 'home') renderHome();
    };
    b.querySelector('#relay-save').onclick = () => {
      const raw = inp.value.trim();
      const v = raw ? normalizeRelayUrl(raw) : null;
      if (raw && !v) { err.textContent = 'Use an https:// address without anything after a ? or #.'; return; }
      apply(v || RELAY_DEFAULT || null);
    };
    b.querySelector('#relay-reset').onclick = () => apply(RELAY_DEFAULT);
    setTimeout(() => inp.focus(), 50);
  });
}

async function openComputer(h) {
  if (h.relay) return openRelayComputer(h);
  const r = rt(h.id);
  let devs = { devices: [], me: null };
  try { devs = await hostApi(h, 'GET', '/api/devices'); } catch { /* offline */ }
  openSheet(b => {
    const st = r.state || {};
    const item = sheetList(b, h.name, h.base || location.host);
    if (st.hooks === 'current') {
      item('away', 'Away mode for terminal sessions', st.away ? 'On: terminal sessions wait for your phone' : 'Off', async () => { try { await hostApi(h, 'POST', '/api/away', { on: !st.away }); closeSheet(); } catch (e) { toast(e.message, 'error'); } });
    }
    item('refresh', 'Reconnect', r.connected ? 'Connected' : 'Offline', () => { connectHost(h); closeSheet(); });
    item('trash', 'Remove this computer', 'Revokes this phone on it and forgets it here', async () => {
      if (!confirm(`Remove ${h.name}?`)) return;
      try { if (devs.me) await hostApi(h, 'DELETE', `/api/devices/${devs.me}`); } catch { /* offline: forget locally */ }
      closeSheet(); removeHost(h.id);
    }, 'danger');
    const h4 = document.createElement('h4'); h4.textContent = 'Phones paired with this computer'; b.appendChild(h4);
    const list = document.createElement('div'); list.className = 'opt-list'; b.appendChild(list);
    for (const d of devs.devices) {
      const row = document.createElement('div'); row.className = 'opt-row';
      row.innerHTML = `<span class="ico">${icon('phone')}</span><div class="main"><b></b><small></small></div><button class="link">Revoke</button>`;
      row.querySelector('b').textContent = d.name + (d.id === devs.me ? ' (this phone)' : '');
      row.querySelector('small').textContent = `Last seen ${d.lastSeen ? ago(d.lastSeen) + ' ago' : 'never'}${d.lastIp ? ' · ' + d.lastIp : ''}`;
      row.querySelector('button').onclick = async () => {
        if (!confirm(`Revoke ${d.name}?`)) return;
        try { await hostApi(h, 'DELETE', `/api/devices/${d.id}`); if (d.id === devs.me) removeHost(h.id); else openComputer(h); } catch (e) { toast(e.message, 'error'); }
      };
      list.appendChild(row);
    }
    if (!devs.devices.length) { const e = document.createElement('div'); e.className = 'opt-row'; e.innerHTML = '<div class="main"><small>Not reachable right now</small></div>'; list.appendChild(e); }
  });
}

/** A computer reached through the relay: its link status, safety code, and account-level removal. */
function openRelayComputer(h) {
  const r = rt(h.id);
  const c = Relay.channels.get(h.relay.deviceId);
  const status = (c && c.status) || 'offline';
  openSheet(b => {
    const st = r.state || {};
    const item = sheetList(b, h.name, `Through the relay · ${RELAY_STATUS[status].toLowerCase()}`);
    if (status === 'pending' && c.code) {
      const code = document.createElement('div'); code.className = 'safety'; code.textContent = c.code;
      b.querySelector('.sub').after(code);
      item('shield', 'Approve this phone in VS Code', `Allow it on ${h.name} only if it shows the same code`);
    } else if (status === 'approved') {
      item('shield', 'End-to-end encrypted', 'This computer approved this phone; its key is pinned');
    } else if (status !== 'offline' && status !== 'connecting') {
      item('alert', RELAY_STATUS[status], relayBlocked(h, c));
    }
    if (status === 'approved' && st.hooks === 'current') {
      item('away', 'Away mode for terminal sessions', st.away ? 'On: terminal sessions wait for your phone' : 'Off', async () => { try { await hostApi(h, 'POST', '/api/away', { on: !st.away }); closeSheet(); } catch (e) { toast(e.message, 'error'); } });
    }
    if (status !== 'key-changed') item('refresh', 'Reconnect', 'Start a fresh encrypted session', () => { connectHost(h); closeSheet(); });
    item('trash', 'Remove from your account', 'Signs this computer out of the relay; it can sign in again in VS Code', async () => {
      if (!confirm(`Remove ${h.name} from your Tetherline account? It will need to sign in again in VS Code.`)) return;
      const s = Relay.state; if (!s) return;
      try {
        const res = await fetch(`${s.url}/api/devices/${encodeURIComponent(h.relay.deviceId)}`, { method: 'DELETE', headers: { Authorization: 'Bearer ' + s.token }, cache: 'no-store', credentials: 'omit' });
        if (res.status === 401) { closeSheet(); relaySignOut({ remote: false, msg: 'Your Tetherline sign-in ended. Sign in with GitHub again.' }); return; }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        closeSheet(); toast(`Removed ${h.name}`);
      } catch (e) { toast(`Couldn't remove ${h.name}: ${e.message}`, 'error'); }
    }, 'danger');
  });
}

async function openNewSheet() {
  let models = FALLBACK_MODELS;
  try { const m = JSON.parse(store.get('cr.models') || 'null'); if (m && m.length) models = m; } catch { /* ignore */ }
  openSheet(b => {
    b.innerHTML = `<h2>New session</h2>
      <label class="field" id="ns-host-f"><span>Computer</span><select id="ns-host"></select></label>
      <label class="field"><span>Project folder</span><select id="ns-folder"><option>Loading…</option></select></label>
      <p class="sub" id="ns-where"></p>
      <label class="field"><span>What should Claude do?</span><textarea id="ns-text" rows="4" placeholder="Describe the task…"></textarea></label>
      <div style="display:flex;gap:8px">
        <label class="field" style="flex:1.3"><span>Model</span><select id="ns-model"></select></label>
        <label class="field" style="flex:1"><span>Effort</span><select id="ns-effort"><option value="">Default</option>${EFFORTS.map(e => `<option value="${e}">${e === 'xhigh' ? 'x-high' : e}</option>`).join('')}</select></label>
      </div>
      <div class="field"><span>Mode</span><div class="seg" id="ns-mode"></div></div>
      <div class="actions"><button class="btn soft" id="ns-mic">${icon('mic')} Speak</button><button class="btn primary" id="ns-go">Start</button></div>`;
    const ms = b.querySelector('#ns-model');
    for (const m of models) { const o = document.createElement('option'); o.value = m.value; o.textContent = m.name || m.value; ms.appendChild(o); }
    const last = store.get('cr.lastModel'); if (last && models.some(m => m.value === last)) ms.value = last;
    const seg = b.querySelector('#ns-mode'); let mode = store.get('cr.lastMode') || 'default';
    for (const m of ['default', 'acceptEdits', 'plan', 'auto']) {
      const bt = document.createElement('button'); bt.textContent = MODES[m].label; if (m === mode) bt.classList.add('sel');
      bt.onclick = e => { e.preventDefault(); mode = m; seg.querySelectorAll('button').forEach(x => x.classList.remove('sel')); bt.classList.add('sel'); };
      seg.appendChild(bt);
    }
    const sel = b.querySelector('#ns-folder'), whereNote = b.querySelector('#ns-where');
    const hs = b.querySelector('#ns-host');
    for (const h of HOSTS) { const o = document.createElement('option'); o.value = h.id; o.textContent = h.name + ((RT.get(h.id) || {}).connected ? '' : ' (offline)'); hs.appendChild(o); }
    const lastHost = store.get('cr.lastHost'); if (lastHost && hostById(lastHost)) hs.value = lastHost;
    b.querySelector('#ns-host-f').hidden = HOSTS.length < 2;
    let folderInfo = [];
    const updateWhere = () => { const f = folderInfo.find(x => x.path === sel.value); whereNote.textContent = f ? (f.vscode ? 'Opens as a Claude tab in VS Code, synced with this phone.' : 'No VS Code window has this folder open, so it runs on the bridge.') : ''; };
    sel.onchange = updateWhere;
    b.querySelector('#ns-mic').onclick = () => startVoice(b.querySelector('#ns-text'), b.querySelector('#ns-mic'));
    b.querySelector('#ns-go').onclick = async () => {
      const cwd = sel.value, text = b.querySelector('#ns-text').value.trim();
      if (!cwd || !text) return toast('Pick a folder and describe the task', 'error');
      const go = b.querySelector('#ns-go'); go.disabled = true; go.textContent = 'Starting…';
      try {
        const h = hostById(hs.value);
        store.set('cr.lastFolder', cwd); store.set('cr.lastModel', ms.value); store.set('cr.lastMode', mode); store.set('cr.lastHost', h.id);
        const r = await hostApi(h, 'POST', '/api/sessions', { cwd, text, model: ms.value === 'default' ? undefined : ms.value, effort: b.querySelector('#ns-effort').value || undefined, permissionMode: mode });
        closeSheet();
        if (r.sessionId) openSession(h.id, r.sessionId); else { S.awaiting = { hostId: h.id, key: r.key }; toast('Starting Claude…'); }
      } catch (e) { toast(e.message, 'error'); go.disabled = false; go.textContent = 'Start'; }
    };
    const loadFolders = () => hostApi(hostById(hs.value), 'GET', '/api/folders').then(({ folders }) => {
      folderInfo = folders;
      sel.innerHTML = '';
      for (const f of folders) { const o = document.createElement('option'); o.value = f.path; o.textContent = `${f.vscode ? '● ' : ''}${base(f.path)}  —  ${f.path}`; sel.appendChild(o); }
      const lf = store.get('cr.lastFolder'); if (lf && folders.some(f => f.path === lf)) sel.value = lf;
      updateWhere();
    }).catch(e => { sel.innerHTML = ''; toast(e.message, 'error'); });
    hs.onchange = loadFolders;
    loadFolders();
  });
}

// ================================================================== voice
let voiceTarget = null, rec = null, voiceBtn = null;
function startVoice(target, btn) {
  voiceTarget = target; voiceBtn = btn;
  if (NATIVE && NATIVE.startVoice) { NATIVE.startVoice(); return; }
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { toast('Use the mic on your keyboard, or the Android app for built-in voice (browsers only allow speech on HTTPS).', 'error'); target.focus(); return; }
  if (rec) { rec.stop(); return; }
  rec = new SR(); rec.lang = navigator.language || 'en-US'; rec.interimResults = true;
  const before = target.value ? target.value.replace(/\s*$/, ' ') : '';
  btn.classList.add('on');
  rec.onresult = ev => { let t = ''; for (const r of ev.results) t += r[0].transcript; target.value = before + t; autosize(target); updateSendButton(); };
  rec.onend = () => { btn.classList.remove('on'); rec = null; };
  rec.onerror = ev => toast('Voice: ' + ev.error, 'error');
  rec.start();
}
window.onNativeVoice = text => {
  const t = voiceTarget || $('#input');
  t.value = (t.value ? t.value.replace(/\s*$/, ' ') : '') + text;
  if (t.id === 'input') { autosize(t); updateSendButton(); }
  t.focus();
};
window.onNativeVoiceState = on => { if (voiceBtn) voiceBtn.classList.toggle('on', !!on); };

// ================================================================== markdown (small and safe)
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function inline(s) {
  const codes = [];
  s = s.replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/__([^_]+)__/g, '<b>$1</b>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*/g, '$1<i>$2</i>').replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, '$1<i>$2</i>')
    .replace(/~~([^~]+)~~/g, '<s>$1</s>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s"]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\[([^\]]+)\]\(((?:\/|~\/|\.\.?\/)[^)\s"]*)\)/g, '<span class="flink" title="$2">$1</span>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}
function md(src) {
  const lines = esc(src || '').split('\n');
  let html = '', i = 0;
  const listRe = /^(\s*)([-*+]|\d+[.)]) (.*)$/;
  function list(indent) {
    const first = lines[i].match(listRe);
    const ordered = /\d/.test(first[2]);
    const start = ordered ? parseInt(first[2], 10) : 1;
    let out = ordered ? `<ol${start !== 1 ? ` start="${start}"` : ''}>` : '<ul>';
    while (i < lines.length) {
      const m = lines[i].match(listRe);
      if (!m) {
        // continuation line of the previous item
        if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && !listRe.test(lines[i])) { out = out.replace(/<\/li>$/, ' ' + inline(lines[i].trim()) + '</li>'); i++; continue; }
        break;
      }
      const ind = m[1].length;
      if (ind < indent) break;
      if (ind > indent) { out = out.replace(/<\/li>$/, '') + list(ind) + '</li>'; continue; }
      let t = m[3];
      let cls = '';
      const task = t.match(/^\[( |x|X)\] (.*)$/);
      if (task) { cls = ' class="task"'; t = `<span class="cb ${task[1].trim() ? 'on' : ''}"></span>${inline(task[2])}`; } else t = inline(t);
      out += `<li${cls}>${t}</li>`;
      i++;
    }
    return out + (ordered ? '</ol>' : '</ul>');
  }
  while (i < lines.length) {
    const l = lines[i];
    const fence = l.match(/^\s*```\s*([\w+#.-]*)/);
    if (fence) {
      const lang = fence[1]; const buf = []; i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      html += `<div class="code"><div class="code-h"><span>${lang || 'text'}</span><button class="copy" data-copy>Copy</button></div><pre><code>${buf.join('\n')}</code></pre></div>`;
      continue;
    }
    if (/^#{1,6} /.test(l)) { const n = l.match(/^#+/)[0].length; const tagN = Math.min(n + 1, 5); html += `<h${tagN}>${inline(l.replace(/^#+ /, ''))}</h${tagN}>`; i++; continue; }
    if (/^&gt; ?/.test(l)) { const buf = []; while (i < lines.length && /^&gt; ?/.test(lines[i])) buf.push(lines[i++].replace(/^&gt; ?/, '')); html += `<blockquote>${md(buf.join('\n').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'"))}</blockquote>`; continue; }
    if (listRe.test(l)) { html += list(l.match(listRe)[1].length); continue; }
    if (/^\s*\|.*\|\s*$/.test(l)) {
      const rows = []; while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(lines[i++]);
      const sepIdx = rows.findIndex(r => /^\s*\|(\s*:?-{2,}:?\s*\|)+\s*$/.test(r));
      const aligns = sepIdx >= 0 ? rows[sepIdx].trim().replace(/^\||\|$/g, '').split('|').map(c => { c = c.trim(); return c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''; }) : [];
      const body = rows.filter((_, k) => k !== sepIdx);
      const cells = r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => inline(c.trim()));
      html += '<div class="tbl"><table>' + body.map((r, k) => `<tr>${cells(r).map((c, j) => { const a = aligns[j] ? ` style="text-align:${aligns[j]}"` : ''; return k === 0 && sepIdx === 1 ? `<th${a}>${c}</th>` : `<td${a}>${c}</td>`; }).join('')}</tr>`).join('') + '</table></div>';
      continue;
    }
    if (/^\s*(---|\*\*\*|___)\s*$/.test(l)) { html += '<hr>'; i++; continue; }
    if (!l.trim()) { i++; continue; }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(\s*```|#{1,6} |\s*([-*+]|\d+[.)]) |\s*\||&gt; |\s*(---|\*\*\*|___)\s*$)/.test(lines[i])) para.push(lines[i++]);
    html += `<p>${inline(para.join('<br>'))}</p>`;
  }
  return html;
}
// Copy buttons on code blocks (event delegation; works for every rendered message).
document.addEventListener('click', e => {
  const b = e.target.closest && e.target.closest('[data-copy]');
  if (!b) return;
  const code = b.closest('.code').querySelector('code').textContent;
  copyText(code);
});

// ================================================================== toasts
function toast(text, level = 'info') {
  const el = document.createElement('div'); el.className = 'toast ' + level; el.textContent = text;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), level === 'error' ? 6000 : 3000);
  el.onclick = () => el.remove();
}

// ================================================================== wiring
/** `quiet`: a repaint from relay status changes; keep focus and any error text. */
function renderSetup(quiet) {
  const signedIn = Relay.signedIn;
  const gh = !signedIn && canRelaySignIn();
  $('#gh-wrap').hidden = !gh;
  $('#gh-note').hidden = !signedIn;
  if (signedIn) {
    const login = Relay.state.account.login;
    $('#gh-note').textContent = `Signed in${login ? ' as @' + login : ''}. To add a computer from anywhere, sign in to Tetherline in VS Code with the same GitHub account. Or pair one on this network:`;
  }
  // GitHub first when it's available; the code form is the secondary path.
  const showForm = !gh || !!S.showPairForm;
  $('#pair-form').hidden = !showForm;
  $('#pair-toggle').hidden = showForm;
  const needAddr = S.addMode || !SAME_ORIGIN || (HOSTS.some(h => h.base === '') && S.addMode);
  $('#pair-addr').hidden = !needAddr;
  $('#pair-cancel').hidden = !hasAny();
  if (quiet) return;
  if (needAddr && !$('#pair-addr').value) $('#pair-addr').value = store.get('cr.lastAddr') || '';
  $('#pair-err').textContent = ''; $('#gh-err').textContent = '';
  if (showForm) setTimeout(() => (needAddr && !$('#pair-addr').value ? $('#pair-addr') : $('#pair-code')).focus(), 50);
}

/** Keeps the code field as "XXXX-XXXX": Crockford characters only, uppercase, caret kept in place. */
function formatCodeInput(el) {
  const pos = el.selectionStart == null ? el.value.length : el.selectionStart;
  const before = codeChars(el.value.slice(0, pos)).length;
  const clean = codeChars(el.value).slice(0, 8);
  const out = clean.length > 4 ? clean.slice(0, 4) + '-' + clean.slice(4) : clean;
  if (out === el.value) return;
  el.value = out;
  const p = Math.min(before, clean.length);
  const caret = p > 4 ? p + 1 : p;
  try { el.setSelectionRange(caret, caret); } catch { /* not focused */ }
}

function init() {
  document.querySelectorAll('[data-icon]').forEach(el => { el.innerHTML = icon(el.dataset.icon) + el.innerHTML; });
  if (location.protocol === 'https:' && !SAME_ORIGIN) $('#pair-addr').placeholder = 'HTTPS address, e.g. https://pc.tailnet.ts.net';
  const code = $('#pair-code');
  code.addEventListener('input', () => { formatCodeInput(code); $('#pair-err').textContent = ''; });
  const doPair = async () => {
    const d = normCode(code.value);
    const useAddr = !$('#pair-addr').hidden;
    const base = useAddr ? normalizeBase($('#pair-addr').value) : '';
    if (useAddr && !base) { $('#pair-err').textContent = 'Enter the computer address shown in VS Code.'; return; }
    if (!CODE_RE.test(d)) { $('#pair-err').textContent = 'Enter the 8-character code from VS Code (letters and numbers, like K7QF-9XWM).'; return; }
    if (base && location.protocol === 'https:' && base.startsWith('http:')) {
      // Browsers block http:// requests from an https:// page (mixed content).
      $('#pair-err').textContent = 'This web app is served over HTTPS, so it can only reach computers over HTTPS (for example with tailscale serve). Or open the http:// address directly.';
      return;
    }
    $('#pair-btn').disabled = true;
    try {
      if (useAddr) store.set('cr.lastAddr', $('#pair-addr').value.trim());
      const h = await pairHost(base, d);
      code.value = ''; S.addMode = false;
      toast(`Paired with ${h.name}`);
      show('home');
    } catch (e) { $('#pair-err').textContent = e.message; }
    finally { $('#pair-btn').disabled = false; }
  };
  $('#pair-btn').onclick = doPair;
  $('#pair-cancel').onclick = () => { S.addMode = false; S.showPairForm = false; show('home'); };
  $('#gh-btn').onclick = relaySignIn;
  $('#pair-toggle').onclick = () => { S.showPairForm = true; renderSetup(); };
  code.addEventListener('keydown', e => { if (e.key === 'Enter') doPair(); });

  $('#settings-btn').onclick = openSettings;
  $('#comp-btn').onclick = openComputerPicker;
  $('#new-btn').onclick = () => { if (!HOSTS.length) { S.addMode = hasAny(); return show('setup'); } openNewSheet(); };
  $('#back').onclick = () => show('home');
  $('#agents-btn').onclick = () => openAgentMap();
  $('#s-menu').onclick = openSessionMenu;
  $('#mode-btn').onclick = openModeSheet;
  $('#model-btn').onclick = openModelSheet;
  $('#cmd-btn').onclick = async () => { if (!S.controls || !S.controls.commands) { if (!(await ensureRunning())) return; await refreshControls(); } const ta = $('#input'); if (!ta.value.startsWith('/')) ta.value = '/'; ta.focus(); updatePalette(); };
  $('#attach-btn').onclick = () => openSheet(b => {
    const item = sheetList(b, 'Add to message', '');
    item('camera', 'Take a photo', 'Use the camera', () => { closeSheet(); $('#cam').click(); });
    item('image', 'Choose photos', 'From your gallery', () => { closeSheet(); $('#file').click(); });
  });
  $('#file').onchange = e => { addImages(e.target.files); e.target.value = ''; };
  $('#cam').onchange = e => { addImages(e.target.files); e.target.value = ''; };
  $('#mic').onclick = () => startVoice($('#input'), $('#mic'));
  $('#esc').onclick = interrupt;
  $('#send').onclick = () => { if ($('#send').classList.contains('stop')) interrupt(); else sendMessage(); };
  const ta = $('#input');
  ta.addEventListener('input', () => { autosize(ta); updateSendButton(); updatePalette(); });
  ta.addEventListener('paste', e => { const files = [...((e.clipboardData && e.clipboardData.files) || [])].filter(f => f.type.startsWith('image/')); if (files.length) { e.preventDefault(); addImages(files); } });
  ta.addEventListener('keydown', e => {
    const pal = $('#palette');
    if (!pal.hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); palIndex = Math.max(0, palIndex + (e.key === 'ArrowDown' ? 1 : -1)); updatePalette(); return; }
    if (!pal.hidden && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey))) { const sel = pal.querySelector('.pal-item.sel'); if (sel && sel.onclick) { e.preventDefault(); sel.onclick(); return; } }
    if (e.key === 'Escape') hidePalette();
    // Enter sends on desktop keyboards; on phones Enter is a newline and the arrow sends.
    if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) { e.preventDefault(); sendMessage(); }
  });
  $('#release').onclick = () => { const p = allPending().find(x => x.hostId === S.hostId && x.sessionId === S.sid && x.kind === 'waiting'); if (p) api('POST', `/api/pending/${p.id}`, { action: 'release' }).catch(e => toast(e.message, 'error')); };
  $('#sheet').onclick = e => { if (e.target.id === 'sheet') closeSheet(); };
  window.onNativeBack = () => {
    if (!$('#sheet').hidden) { closeSheet(); return true; }
    if (S.subView) { S.subView(); return true; }
    if (!$('#palette').hidden) { hidePalette(); return true; }
    if (S.view === 'session') { show('home'); return true; }
    if (S.view === 'setup' && S.showPairForm && canRelaySignIn() && !Relay.signedIn) { S.showPairForm = false; renderSetup(); return true; }
    if (S.view === 'setup' && hasAny()) { S.addMode = false; show('home'); return true; }
    return false;
  };
  if (window.matchMedia) matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyTheme);
  setInterval(() => { if (S.view === 'home') renderHome(); }, 30000);
  setInterval(() => { if (S.view === 'home') loadRecent(); }, 120000);
  if (!NATIVE && 'Notification' in window && window.isSecureContext && Notification.permission === 'default') document.addEventListener('click', () => Notification.requestPermission().catch(() => {}), { once: true });
  boot();
}

async function boot() {
  if (PENDING_LOGIN) {
    const f = PENDING_LOGIN; PENDING_LOGIN = null;
    if (!(await completeRelayLogin(f)) && !hasAny()) return;   // the setup screen shows why
  }
  if (Relay.signedIn) await Relay.start();
  if (PENDING_PAIR) {
    const c = PENDING_PAIR; PENDING_PAIR = null;
    try { await pairHost('', c); }
    catch (e) { if (!hasAny()) { show('setup'); $('#pair-err').textContent = e.message; return; } toast(e.message, 'error'); }
  }
  if (PENDING_ADD) {
    const a = PENDING_ADD; PENDING_ADD = null;
    const base = normalizeBase(a.base);
    try { if (!base) throw new Error('Bad address in the pairing link'); const h = await pairHost(base, a.code); toast(`Paired with ${h.name}`); }
    catch (e) {
      if (!hasAny()) { S.addMode = true; S.showPairForm = true; show('setup'); $('#pair-addr').value = a.base; $('#pair-err').textContent = e.message; return; }
      toast(e.message, 'error');
    }
  }
  if (NATIVE && NATIVE.setHasHosts) NATIVE.setHasHosts(hasAny());
  if (PENDING_ERR && !hasAny()) { S.showPairForm = true; show('setup'); $('#pair-err').textContent = PENDING_ERR; return; }
  if (PENDING_ERR) toast(PENDING_ERR, 'error');
  if (!hasAny()) { show('setup'); return; }
  for (const h of HOSTS) if (!(RT.get(h.id) || {}).es) connectHost(h);
  show('home');
}
init();

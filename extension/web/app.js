'use strict';
/* Claude Remote phone app. Plain JS, no build step. */

const $ = s => document.querySelector(s);
const NATIVE = window.ClaudeRemoteNative || null;     // injected by the Android app
if (/[?&]embed=1/.test(location.search)) document.documentElement.classList.add('embed');

// ================================================================== storage
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};
// Served by a bridge (browser) vs bundled in the Android app (file://).
const SAME_ORIGIN = /^https?:$/.test(location.protocol);

// ================================================================== theme
function applyTheme() {
  const t = store.get('cr.theme') || 'dark';
  document.documentElement.dataset.theme = t;
  const dark = t === 'dark' || (t === 'system' && !(window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches));
  if (NATIVE && NATIVE.setDarkBars) NATIVE.setDarkBars(dark);
}
applyTheme();

// ================================================================== computers (hosts)
// Each paired computer: { id, name, base ('' = this page's own bridge), token }.
function loadHosts() { try { const h = JSON.parse(store.get('cr.hosts') || '[]'); return Array.isArray(h) ? h : []; } catch { return []; } }
function saveHosts() {
  store.set('cr.hosts', JSON.stringify(HOSTS.map(h => ({ id: h.id, name: h.name, base: h.base, token: h.token }))));
  if (NATIVE && NATIVE.setHasHosts) NATIVE.setHasHosts(HOSTS.length > 0);
}
let HOSTS = loadHosts();
const RT = new Map();   // id -> runtime { es, state, recent, clientId, connected }
let PENDING_PAIR = null, PENDING_ADD = null;
(function readHash() {
  const h = location.hash;
  const t = h.match(/token=([^&]+)/);
  const c = h.match(/(?:pair|code)=(\d{6})/);
  const a = h.match(/add=([^&]+)/);
  if (t && SAME_ORIGIN) upsertHost({ base: '', token: decodeURIComponent(t[1]), name: location.hostname });
  // v0.2 single-computer storage
  const legacy = store.get('cr.token');
  if (legacy && SAME_ORIGIN && !HOSTS.length) upsertHost({ base: '', token: legacy, name: location.hostname });
  store.del('cr.token');
  if (a && c) PENDING_ADD = { base: decodeURIComponent(a[1]), code: c[1] };
  else if (c && SAME_ORIGIN) PENDING_PAIR = c[1];
  if (t || c || a) history.replaceState(null, '', location.pathname + location.search);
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
  if (!/^https?:\/\//i.test(b)) b = 'http://' + b;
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

const MODES = {
  default: { label: 'Ask', icon: '', desc: 'Ask before editing files or running commands' },
  acceptEdits: { label: 'Accept edits', icon: '⏵⏵', desc: 'Edit files without asking; still asks for commands' },
  plan: { label: 'Plan', icon: '⏸', desc: 'Research and propose a plan. No changes until you approve' },
  auto: { label: 'Auto', icon: '⏵', desc: 'A safety classifier approves routine actions' },
  dontAsk: { label: "Don't ask", icon: '⊘', desc: 'Deny anything that is not already allowed' },
  bypassPermissions: { label: 'Bypass', icon: '⚠', desc: 'Skip every permission check' },
};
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
  try { const h = await pairHost(normalizeBase(base), code); toast(`Paired with ${h.name}`); show('home'); }
  catch (e) { toast(e.message, 'error'); }
};

function removeHost(id, revoked) {
  const r = RT.get(id); if (r && r.es) r.es.close(); RT.delete(id);
  HOSTS = HOSTS.filter(h => h.id !== id); saveHosts();
  if (S.hostId === id) S.hostId = null;
  if (!HOSTS.length) show('setup'); else if (S.view === 'home') renderHome();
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

function connectHost(h) {
  const r = rt(h.id);
  if (r.es) r.es.close();
  r.watching = undefined;
  const mine = d => S.hostId === h.id && d.sessionId === S.sid;
  const watch = S.hostId === h.id && S.sid ? '?watch=' + encodeURIComponent(S.sid) : '';
  r.es = new AuthStream(h.base + '/api/stream' + watch, h.token, {
    open: () => { r.connected = true; renderConn(); },
    error: () => { r.connected = false; renderConn(); if (S.view === 'home') renderHome(); },
    unauthorized: () => removeHost(h.id, true),
    hello: d => {
      r.clientId = d.clientId;
      r.watching = S.hostId === h.id ? S.sid : null;
      if (d.host && d.host !== h.name) { h.name = d.host; saveHosts(); }
      if (S.hostId === h.id && S.sid) openSession(h.id, S.sid, true);   // catch up on anything missed while offline
    },
    state: d => { r.state = d; onState(h.id); },
    entries: d => { if (mine(d)) addEntries(d.entries, true); },
    delta: d => { if (mine(d)) onDelta(d); },
    controls: d => { if (mine(d)) refreshControls(); },
    'turn-end': d => { if (mine(d)) { clearDraft(); refreshControls(); } notifyFinished(h, d); },
    pending: d => alertPending(h, d),
    toast: d => toast(HOSTS.length > 1 ? `${h.name}: ${d.text}` : d.text, d.level),
    redirect: d => { if (S.hostId === h.id && S.sid === d.from) openSession(h.id, d.to, true); },
    started: d => { if (S.awaiting && S.awaiting.hostId === h.id && S.awaiting.key === d.key) { S.awaiting = null; openSession(h.id, d.sessionId); } },
  });
}

function watchSession() {
  for (const h of HOSTS) {
    const r = RT.get(h.id);
    if (!r || !r.clientId) continue;
    const want = S.hostId === h.id ? S.sid : null;
    if (r.watching === want) continue;
    r.watching = want;
    hostApi(h, 'POST', '/api/watch', { clientId: r.clientId, sessionId: want }).catch(() => { r.watching = undefined; });
  }
}

function renderConn() {
  const on = HOSTS.filter(h => (RT.get(h.id) || {}).connected);
  $('#conn').classList.toggle('on', on.length > 0 && on.length === HOSTS.length);
  $('#host').textContent = HOSTS.length === 1 ? (on.length ? HOSTS[0].name : 'reconnecting…') : `${on.length} of ${HOSTS.length} computers online`;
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
  if (HOSTS.some(o => o !== h && o.name === h.name)) return `${h.name} (${(h.base || location.host).replace(/^https?:\/\//, '')})`;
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
  const states = HOSTS.map(h => ({ h, r: rt(h.id) }));
  $('#sync-warn').hidden = !states.some(x => x.r.state && (x.r.state.sync === 'off' || x.r.state.sync === 'broken'));
  const pend = allPending();
  $('#needs-sec').hidden = !pend.length;
  syncCards($('#needs'), pend, true);

  const live = $('#live'); live.innerHTML = '';
  const sessions = states.flatMap(({ h, r }) => (r.state ? r.state.sessions : []).filter(s => s.live && s.state !== 'ended').map(s => ({ ...s, hostId: h.id })))
    .sort((a, b) => rank(a) - rank(b) || b.lastEvent - a.lastEvent);
  for (const s of sessions) live.appendChild(sessionRow(s));
  const offline = states.filter(x => !x.r.connected).map(x => x.h.name);
  $('#live-empty').hidden = !!sessions.length;
  $('#live-empty').textContent = offline.length === HOSTS.length && HOSTS.length ? `Can't reach ${offline.join(', ')}. Is VS Code running?` : 'No active sessions. Start one below, or open Claude in VS Code.';

  const rec = $('#recent'); rec.innerHTML = '';
  const ids = new Set(sessions.map(s => s.hostId + s.id));
  const recent = states.flatMap(({ h, r }) => r.recent.map(x => ({ ...x, hostId: h.id, lastEvent: x.mtime, state: null })))
    .filter(x => !ids.has(x.hostId + x.id)).sort((a, b) => b.lastEvent - a.lastEvent).slice(0, 30);
  for (const x of recent) rec.appendChild(sessionRow(x));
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
  $('#mode-icon').textContent = mi.icon;
  $('#mode-label').textContent = mi.label;
  const mb = $('#mode-btn');
  mb.classList.toggle('on', mode === 'acceptEdits' || mode === 'auto' || mode === 'bypassPermissions');
  mb.classList.toggle('plan', mode === 'plan');
  const model = s.model || c.model;
  $('#model-label').textContent = model ? `${modelName(model)}${c.effort || s.effort ? ' · ' + (c.effort || s.effort) : ''}` : 'Model';
  for (const id of ['#mode-btn', '#model-btn', '#cmd-btn']) $(id).disabled = terminal;
  updateSendButton();
  $('#input').placeholder = waiting ? 'Reply to Claude…' : running ? 'Add to the current task…' : 'Reply to Claude…';
}

function updateStatusText() {
  const el = $('#status-text'); if (!el || $('#statusline').hidden) return;
  const secs = S.turnStart ? Math.floor((Date.now() - S.turnStart) / 1000) : 0;
  const verb = S.draft && S.draft.thinking && !S.draft.text ? 'Thinking' : S.draft && S.draft.text ? 'Writing' : 'Working';
  el.textContent = `${verb}… ${secs ? (secs >= 60 ? Math.floor(secs / 60) + 'm ' : '') + (secs % 60) + 's' : ''}`;
}
setInterval(updateStatusText, 1000);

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
      if (e.blocks.some(b => b.t === 'text')) dropDraft('text');
      if (e.blocks.some(b => b.t === 'thinking')) dropDraft('thinking');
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

function renderBlock(e, b) {
  if (e.role === 'user') {
    if (b.t !== 'text') return null;
    if (/^\[Request interrupted/.test(b.text.trim())) { const n = document.createElement('div'); n.className = 'sys'; n.textContent = 'Interrupted'; return n; }
    const el = document.createElement('div');
    el.className = 'm user' + (e.remote ? ' remote' : '');
    el.dataset.text = b.text.trim();
    if (String(e.uuid).startsWith('local-')) el.dataset.echo = '1';
    const bub = document.createElement('div'); bub.className = 'bubble';
    if (/^\/\S+/.test(b.text.trim())) { const sp = document.createElement('span'); sp.className = 'cmd'; sp.textContent = b.text.trim(); bub.appendChild(sp); }
    else bub.textContent = b.text;
    el.appendChild(bub);
    return el;
  }
  if (b.t === 'text') { const el = document.createElement('div'); el.className = 'm md'; el.innerHTML = md(b.text); return el; }
  if (b.t === 'thinking') {
    const el = document.createElement('details'); el.className = 'think';
    el.innerHTML = '<summary>Thought process</summary><div class="md"></div>';
    el.querySelector('.md').innerHTML = md(b.text);
    return el;
  }
  if (b.t === 'tool_use') return toolNode(b);
  return null;
}

// ---------------------------------------------------------------- live drafts
function onDelta(d) {
  if (d.k === 'reset') { clearDraft(); return; }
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
function clearDraft() { S.draft = null; const w = document.querySelector('#feed .draft-wrap'); if (w) w.remove(); }

// ---------------------------------------------------------------- tools
function toolSummary(name, i) {
  i = i || {};
  switch (name) {
    case 'Bash': return i.command;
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

function toolNode(b) {
  const el = document.createElement('details');
  el.className = 'tool run';
  el.dataset.tool = b.id;
  el.innerHTML = `<summary><span class="bullet"></span><span class="tn"></span><span class="ta"></span><span class="chev"><svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></span></summary><div class="tb"></div>`;
  el.querySelector('.tn').textContent = prettyTool(b.name);
  el.querySelector('.ta').textContent = toolSummary(b.name, b.input) || '';
  el.querySelector('.tb').appendChild(toolInputView(b.name, b.input));
  if (b.name === 'TodoWrite') el.open = true;
  const r = S.toolResults.get(b.id);
  if (r) fillToolResult(el, r);
  return el;
}
function fillToolResult(node, r) {
  node.classList.remove('run');
  node.classList.add(r.isError ? 'err' : 'ok');
  const body = node.querySelector('.tb');
  const old = body.querySelector('pre.out.result'); if (old) old.remove();
  if (r.text && r.text.trim()) { const pre = document.createElement('pre'); pre.className = 'out result' + (r.isError ? ' err' : ''); pre.textContent = r.text; body.appendChild(pre); }
}
function toolInputView(name, i) {
  i = i || {};
  const wrap = document.createElement('div');
  if (name === 'Bash') {
    if (i.description) { const d = document.createElement('div'); d.className = 'tdesc'; d.textContent = i.description; wrap.appendChild(d); }
    const pre = document.createElement('pre'); pre.className = 'out'; pre.textContent = '$ ' + (i.command || ''); wrap.appendChild(pre);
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
    card.innerHTML = `<div class="ch"><b>${plan ? 'Ready to code?' : 'Allow ' + esc(prettyTool(p.tool)) + '?'}</b><span class="badge needs-you">${plan ? 'Plan' : 'Permission'}</span></div>${whereHtml}<div class="detail"></div><textarea rows="2" hidden></textarea><div class="actions"></div>`;
    const detail = card.querySelector('.detail');
    if (p.reason) { const r = document.createElement('div'); r.className = 'reason'; r.textContent = p.reason; detail.appendChild(r); }
    if (plan) { const d = document.createElement('div'); d.className = 'plan md'; d.innerHTML = md((p.input && p.input.plan) || ''); detail.appendChild(d); }
    else detail.appendChild(toolInputView(p.tool, p.input));
    const ta = card.querySelector('textarea');
    const acts = card.querySelector('.actions');
    const btn = (label, cls, fn) => { const b = document.createElement('button'); b.className = 'btn ' + cls; b.textContent = label; b.onclick = fn; acts.appendChild(b); };
    if (plan) {
      ta.placeholder = 'Tell Claude what to change in the plan…';
      const auto = (p.suggestions || []).some(x => /edits/i.test(x));
      if (auto) btn('Yes, and auto-accept edits', 'primary', () => answer({ action: 'always' }));
      btn(auto ? 'Yes, and approve each edit' : 'Yes, start coding', auto ? 'soft' : 'primary', () => answer({ action: 'allow' }));
      btn('No, keep planning', 'soft', () => { if (ta.hidden) { ta.hidden = false; ta.focus(); return; } answer({ action: 'deny', message: ta.value.trim() || 'Keep planning.' }); });
    } else {
      ta.placeholder = 'Tell Claude what to do instead (optional)';
      btn('Allow', 'primary', () => answer({ action: 'allow' }));
      if (p.suggestions && p.suggestions.length) btn(p.suggestions.join(' + '), 'soft', () => answer({ action: 'always' }));
      btn('Deny', 'soft danger', () => { if (ta.hidden) { ta.hidden = false; ta.focus(); return; } answer({ action: 'deny', message: ta.value.trim() }); });
    }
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
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted') { try { new Notification(title, { body, tag: 'claude-remote' }); } catch { /* ignore */ } }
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
function closeSheet() { $('#sheet').hidden = true; }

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
  if (!S.controls || !S.controls.models) await refreshControls();
  const c = S.controls || {};
  const models = c.models && c.models.length ? c.models : FALLBACK_MODELS;
  const cur = models.find(m => m.value === c.model || m.resolved === c.model);
  openSheet(b => {
    b.innerHTML = `<h2>Model</h2><p class="sub">Applies from the next message, in VS Code too.</p><div class="opt-list" id="ml"></div><h4>Effort</h4><div class="seg" id="ef"></div><p class="sub" style="margin-top:8px">Higher effort thinks longer and works more thoroughly; lower is faster and cheaper.</p>`;
    const ml = b.querySelector('#ml');
    for (const m of models) {
      const row = document.createElement('div');
      row.className = 'opt-row' + (cur && cur.value === m.value ? ' sel' : '');
      row.innerHTML = `<div class="main"><b></b><small></small></div><span class="check">✓</span>`;
      row.querySelector('b').textContent = m.name || m.value;
      row.querySelector('small').textContent = m.description || m.value;
      row.onclick = async () => { try { await control('model', m.value); ml.querySelectorAll('.opt-row').forEach(r => r.classList.remove('sel')); row.classList.add('sel'); renderEfforts(m); } catch { /* toasted */ } };
      ml.appendChild(row);
    }
    const ef = b.querySelector('#ef');
    function renderEfforts(m) {
      ef.innerHTML = '';
      const levels = (m && m.efforts && m.efforts.length) ? m.efforts : EFFORTS;
      for (const l of levels) {
        const bt = document.createElement('button'); bt.textContent = l === 'xhigh' ? 'x-high' : l;
        if ((S.controls && S.controls.effort) === l) bt.classList.add('sel');
        bt.onclick = async () => { try { await control('effort', l); ef.querySelectorAll('button').forEach(x => x.classList.remove('sel')); bt.classList.add('sel'); } catch { /* toasted */ } };
        ef.appendChild(bt);
      }
    }
    renderEfforts(cur);
  });
}

async function openModeSheet() {
  if (!(await ensureRunning())) return;
  const c = S.controls || {};
  const s = sessionInfo(S.hostId, S.sid) || {};
  const current = s.permissionMode || c.permissionMode;
  const modes = c.modes || ['default', 'acceptEdits', 'plan', 'auto'];
  openSheet(b => {
    b.innerHTML = `<h2>Permission mode</h2><p class="sub">How much Claude can do without asking.</p><div class="opt-list"></div>`;
    const list = b.querySelector('.opt-list');
    for (const m of modes) {
      const info = MODES[m] || { label: m, desc: '' };
      const row = document.createElement('div');
      row.className = 'opt-row' + (current === m ? ' sel' : '');
      row.innerHTML = `<span class="ico"></span><div class="main"><b></b><small></small></div><span class="check">✓</span>`;
      row.querySelector('.ico').textContent = info.icon || '•';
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
    row.querySelector('.ico').textContent = ico; row.querySelector('b').textContent = label; row.querySelector('small').textContent = small || '';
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
      item('◔', 'Context usage', 'How full the context window is', showContext);
      item('⇣', 'Compact conversation', 'Summarize history to free up context', () => { closeSheet(); quickSend('/compact'); });
      item('✦', 'Model & effort', '', () => openModelSheet());
      item('⏸', 'Permission mode', '', () => openModeSheet());
      item('⚙', 'MCP servers', 'See status, turn servers on or off', showMcp);
      item('⌘', 'Commands & skills', 'Browse slash commands', () => { closeSheet(); $('#cmd-btn').click(); });
      item('✎', 'Rename', '', renameSession);
    }
    if (s.state === 'running' && !terminal) item('↧', 'Move running command to background', 'Like Ctrl+B in the terminal', async () => { closeSheet(); try { await control('background'); toast('Moved to background'); } catch { /* toasted */ } });
    if (s.state === 'running' || s.state === 'needs-you') item('■', 'Stop Claude', 'Interrupt the current turn', () => { closeSheet(); interrupt(); }, 'danger');
    if (where === 'phone') item('⏻', 'Close session', 'Stop the Claude process on the bridge', async () => { closeSheet(); try { await control('release'); toast('Closed'); } catch { /* toasted */ } });
    item('⧉', 'Copy session id', S.sid, () => { closeSheet(); copyText(S.sid); });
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
        item(sv.status === 'connected' ? '●' : sv.status === 'failed' ? '✕' : '○', sv.name, label + (sv.serverInfo ? ` · ${sv.serverInfo.name} ${sv.serverInfo.version}` : ''), async () => {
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
    const item = sheetList(b, 'Settings', HOSTS.length === 1 ? `Connected to ${HOSTS[0].name}` : `${HOSTS.length} computers`);
    const theme = store.get('cr.theme') || 'dark';
    item('◐', 'Appearance', { dark: 'Dark', light: 'Light', system: 'Match phone' }[theme], () => {
      const next = { dark: 'light', light: 'system', system: 'dark' }[theme];
      store.set('cr.theme', next); applyTheme(); openSettings();
    });
    const notifyOn = store.get('cr.notifyDone') !== '0';
    item(notifyOn ? '🔔' : '🔕', 'Notify when Claude finishes', notifyOn ? 'On' : 'Off', () => { store.set('cr.notifyDone', notifyOn ? '0' : '1'); openSettings(); });

    const h4 = document.createElement('h4'); h4.textContent = 'Computers'; b.appendChild(h4);
    const list = document.createElement('div'); list.className = 'opt-list'; b.appendChild(list);
    for (const h of HOSTS) {
      const r = rt(h.id);
      const row = document.createElement('div'); row.className = 'opt-row';
      row.innerHTML = `<span class="ico"></span><div class="main"><b></b><small></small></div><span class="check" style="visibility:visible">›</span>`;
      row.querySelector('.ico').textContent = r.connected ? '🟢' : '⚪';
      row.querySelector('b').textContent = h.name;
      row.querySelector('small').textContent = `${h.base || location.host}${r.connected ? '' : ' · offline'}`;
      row.onclick = () => openComputer(h);
      list.appendChild(row);
    }
    const add = document.createElement('div'); add.className = 'opt-row';
    add.innerHTML = '<span class="ico">＋</span><div class="main"><b>Add a computer</b><small>Pair another machine running Claude Remote</small></div>';
    add.onclick = () => { closeSheet(); S.addMode = true; show('setup'); };
    list.appendChild(add);
  });
}

async function openComputer(h) {
  const r = rt(h.id);
  let devs = { devices: [], me: null };
  try { devs = await hostApi(h, 'GET', '/api/devices'); } catch { /* offline */ }
  openSheet(b => {
    const st = r.state || {};
    const item = sheetList(b, h.name, h.base || location.host);
    if (st.hooks === 'current') {
      item(st.away ? '◉' : '○', 'Away mode for terminal sessions', st.away ? 'On: terminal sessions wait for your phone' : 'Off', async () => { try { await hostApi(h, 'POST', '/api/away', { on: !st.away }); closeSheet(); } catch (e) { toast(e.message, 'error'); } });
    }
    item('⟳', 'Reconnect', r.connected ? 'Connected' : 'Offline', () => { connectHost(h); closeSheet(); });
    item('⨯', 'Remove this computer', 'Revokes this phone on it and forgets it here', async () => {
      if (!confirm(`Remove ${h.name}?`)) return;
      try { if (devs.me) await hostApi(h, 'DELETE', `/api/devices/${devs.me}`); } catch { /* offline: forget locally */ }
      closeSheet(); removeHost(h.id);
    }, 'danger');
    const h4 = document.createElement('h4'); h4.textContent = 'Phones paired with this computer'; b.appendChild(h4);
    const list = document.createElement('div'); list.className = 'opt-list'; b.appendChild(list);
    for (const d of devs.devices) {
      const row = document.createElement('div'); row.className = 'opt-row';
      row.innerHTML = `<span class="ico">📱</span><div class="main"><b></b><small></small></div><button class="link">Revoke</button>`;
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
      <div class="actions"><button class="btn soft" id="ns-mic">🎙 Speak</button><button class="btn primary" id="ns-go">Start</button></div>`;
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
  s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*\w])\*([^*\n]+)\*/g, '$1<i>$2</i>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s"]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}
function md(src) {
  const lines = esc(src || '').split('\n');
  let html = '', i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (/^\s*```/.test(l)) { const buf = []; i++; while (i < lines.length && !/^\s*```/.test(lines[i])) buf.push(lines[i++]); i++; html += `<pre><code>${buf.join('\n')}</code></pre>`; continue; }
    if (/^#{1,6} /.test(l)) { const n = Math.min(l.match(/^#+/)[0].length + 1, 4); html += `<h${n}>${inline(l.replace(/^#+ /, ''))}</h${n}>`; i++; continue; }
    if (/^&gt; ?/.test(l)) { const buf = []; while (i < lines.length && /^&gt; ?/.test(lines[i])) buf.push(lines[i++].replace(/^&gt; ?/, '')); html += `<blockquote>${inline(buf.join('<br>'))}</blockquote>`; continue; }
    if (/^\s*([-*+]|\d+\.) /.test(l)) {
      const ordered = /^\s*\d+\./.test(l); const items = [];
      while (i < lines.length && /^\s*([-*+]|\d+\.) /.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*+]|\d+\.) /, '').replace(/^\[( |x)\] /i, (_, x) => x.trim() ? '☑ ' : '☐ '));
      html += `<${ordered ? 'ol' : 'ul'}>${items.map(x => `<li>${inline(x)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`; continue;
    }
    if (/^\s*\|.*\|\s*$/.test(l)) {
      const rows = []; while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(lines[i++]);
      const body = rows.filter(r => !/^\s*\|(\s*:?-{2,}:?\s*\|)+\s*$/.test(r));
      const cells = r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => inline(c.trim()));
      html += '<table>' + body.map((r, k) => `<tr>${cells(r).map(c => k ? `<td>${c}</td>` : `<th>${c}</th>`).join('')}</tr>`).join('') + '</table>'; continue;
    }
    if (/^\s*(---|\*\*\*)\s*$/.test(l)) { html += '<hr>'; i++; continue; }
    if (!l.trim()) { i++; continue; }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(\s*```|#{1,6} |\s*([-*+]|\d+\.) |\s*\||&gt; )/.test(lines[i])) para.push(lines[i++]);
    html += `<p>${inline(para.join('<br>'))}</p>`;
  }
  return html;
}

// ================================================================== toasts
function toast(text, level = 'info') {
  const el = document.createElement('div'); el.className = 'toast ' + level; el.textContent = text;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), level === 'error' ? 6000 : 3000);
  el.onclick = () => el.remove();
}

// ================================================================== wiring
function renderSetup() {
  const needAddr = S.addMode || !SAME_ORIGIN || (HOSTS.some(h => h.base === '') && S.addMode);
  $('#pair-addr').hidden = !needAddr;
  $('#pair-cancel').hidden = !HOSTS.length;
  if (needAddr && !$('#pair-addr').value) $('#pair-addr').value = store.get('cr.lastAddr') || '';
  $('#pair-err').textContent = '';
  setTimeout(() => (needAddr && !$('#pair-addr').value ? $('#pair-addr') : $('#pair-code')).focus(), 50);
}

function init() {
  const code = $('#pair-code');
  code.addEventListener('input', () => { const d = code.value.replace(/\D/g, '').slice(0, 6); code.value = d.length > 3 ? d.slice(0, 3) + ' ' + d.slice(3) : d; $('#pair-err').textContent = ''; });
  const doPair = async () => {
    const d = code.value.replace(/\D/g, '');
    const useAddr = !$('#pair-addr').hidden;
    const base = useAddr ? normalizeBase($('#pair-addr').value) : '';
    if (useAddr && !base) { $('#pair-err').textContent = 'Enter the computer address shown in VS Code.'; return; }
    if (d.length !== 6) { $('#pair-err').textContent = 'Enter the 6-digit code from VS Code.'; return; }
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
  $('#pair-cancel').onclick = () => { S.addMode = false; show('home'); };
  code.addEventListener('keydown', e => { if (e.key === 'Enter') doPair(); });

  $('#settings-btn').onclick = openSettings;
  $('#new-btn').onclick = () => { if (!HOSTS.length) return show('setup'); openNewSheet(); };
  $('#back').onclick = () => show('home');
  $('#s-menu').onclick = openSessionMenu;
  $('#mode-btn').onclick = openModeSheet;
  $('#model-btn').onclick = openModelSheet;
  $('#cmd-btn').onclick = async () => { if (!S.controls || !S.controls.commands) { if (!(await ensureRunning())) return; await refreshControls(); } const ta = $('#input'); if (!ta.value.startsWith('/')) ta.value = '/'; ta.focus(); updatePalette(); };
  $('#attach-btn').onclick = () => $('#file').click();
  $('#file').onchange = e => { addImages(e.target.files); e.target.value = ''; };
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
    if (!$('#palette').hidden) { hidePalette(); return true; }
    if (S.view === 'session') { show('home'); return true; }
    if (S.view === 'setup' && S.addMode && HOSTS.length) { S.addMode = false; show('home'); return true; }
    return false;
  };
  if (window.matchMedia) matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyTheme);
  setInterval(() => { if (S.view === 'home') renderHome(); }, 30000);
  setInterval(() => { if (S.view === 'home') loadRecent(); }, 120000);
  if (!NATIVE && 'Notification' in window && window.isSecureContext && Notification.permission === 'default') document.addEventListener('click', () => Notification.requestPermission().catch(() => {}), { once: true });
  boot();
}

async function boot() {
  if (PENDING_PAIR) {
    const c = PENDING_PAIR; PENDING_PAIR = null;
    try { await pairHost('', c); }
    catch (e) { if (!HOSTS.length) { show('setup'); $('#pair-err').textContent = e.message; return; } toast(e.message, 'error'); }
  }
  if (PENDING_ADD) {
    const a = PENDING_ADD; PENDING_ADD = null;
    const base = normalizeBase(a.base);
    try { if (!base) throw new Error('Bad address in the pairing link'); const h = await pairHost(base, a.code); toast(`Paired with ${h.name}`); }
    catch (e) {
      if (!HOSTS.length) { S.addMode = true; show('setup'); $('#pair-addr').value = a.base; $('#pair-err').textContent = e.message; return; }
      toast(e.message, 'error');
    }
  }
  if (NATIVE && NATIVE.setHasHosts) NATIVE.setHasHosts(HOSTS.length > 0);
  if (!HOSTS.length) { show('setup'); return; }
  for (const h of HOSTS) connectHost(h);
  show('home');
}
init();

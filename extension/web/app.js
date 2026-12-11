'use strict';
/* Claude Remote phone app. Plain JS, no build step. */

const $ = s => document.querySelector(s);
const NATIVE = window.ClaudeRemoteNative || null;     // injected by the Android app
if (/[?&]embed=1/.test(location.search)) document.documentElement.classList.add('embed');

// ================================================================== token
function readToken() {
  const m = location.hash.match(/token=([^&]+)/);
  if (m) {
    const t = decodeURIComponent(m[1]);
    try { localStorage.setItem('cr.token', t); } catch { /* ignore */ }
    history.replaceState(null, '', location.pathname + location.search);
    return t;
  }
  try { return localStorage.getItem('cr.token'); } catch { return null; }
}
let TOKEN = readToken();

// ================================================================== state
const S = {
  state: null, recent: [], view: 'home',
  sid: null, controls: null, seen: new Set(), toolResults: new Map(), answers: {},
  draft: null, turnStart: 0, prevState: null, awaitingKey: null,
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

// ================================================================== api
async function api(method, path, body) {
  const r = await fetch(path, { method, headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  let j = {};
  try { j = await r.json(); } catch { /* empty */ }
  if (r.status === 401) { forgetToken(); throw new Error('Pairing expired. Scan the QR code again.'); }
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
function forgetToken() {
  try { localStorage.removeItem('cr.token'); } catch { /* ignore */ }
  TOKEN = null; if (es) es.close(); show('setup');
}

// ================================================================== stream
let es = null;
function connect() {
  if (es) es.close();
  es = new EventSource('/api/stream?token=' + encodeURIComponent(TOKEN));
  es.addEventListener('open', () => setConn(true));
  es.addEventListener('error', () => {
    setConn(false);
    if (es.readyState === EventSource.CLOSED) setTimeout(() => api('GET', '/api/state').then(connect).catch(() => setTimeout(connect, 4000)), 2500);
  });
  es.addEventListener('state', e => { S.state = JSON.parse(e.data); onState(); });
  es.addEventListener('entries', e => { const d = JSON.parse(e.data); if (d.sessionId === S.sid) addEntries(d.entries, true); });
  es.addEventListener('delta', e => { const d = JSON.parse(e.data); if (d.sessionId === S.sid) onDelta(d); });
  es.addEventListener('turn-end', e => { const d = JSON.parse(e.data); if (d.sessionId === S.sid) { clearDraft(); refreshControls(); } });
  es.addEventListener('pending', e => alertPending(JSON.parse(e.data)));
  es.addEventListener('toast', e => { const d = JSON.parse(e.data); toast(d.text, d.level); });
  es.addEventListener('redirect', e => { const d = JSON.parse(e.data); if (S.sid === d.from) openSession(d.to); });
  es.addEventListener('started', e => { const d = JSON.parse(e.data); if (S.awaitingKey === d.key) { S.awaitingKey = null; openSession(d.sessionId); } });
}
function setConn(on) { $('#conn').classList.toggle('on', on); if (S.state) $('#host').textContent = on ? S.state.host : 'reconnecting…'; }

function onState() {
  if (S.view === 'home') renderHome();
  if (S.view === 'session') {
    const s = sessionInfo(S.sid) || {};
    if (s.state === 'running' && S.prevState !== 'running') S.turnStart = Date.now();
    if (s.owned && (!S.controls || !S.controls.owned)) refreshControls();
    if (!s.owned && S.controls && S.controls.owned) S.controls = { owned: false };
    if (S.controls && S.controls.owned) Object.assign(S.controls, { model: s.model, effort: s.effort, permissionMode: s.permissionMode, cost: s.cost });
    S.prevState = s.state;
    renderSession();
  }
}

// ================================================================== views
function show(v) {
  S.view = v;
  for (const id of ['setup', 'home', 'session']) $('#v-' + id).hidden = id !== v;
  if (v === 'home') { S.sid = null; S.controls = null; clearDraft(); loadRecent(); renderHome(); }
  closeSheet();
}
function sessionInfo(id) { return (S.state && S.state.sessions.find(s => s.id === id)) || S.recent.find(s => s.id === id) || null; }
const STATE_LABEL = { running: 'Working', 'needs-you': 'Needs you', waiting: 'Your turn', idle: 'Idle', ended: 'Ended' };
function ago(t) { const s = Math.max(0, (Date.now() - t) / 1000); if (s < 60) return 'now'; if (s < 3600) return Math.floor(s / 60) + 'm'; if (s < 86400) return Math.floor(s / 3600) + 'h'; return Math.floor(s / 86400) + 'd'; }
const base = p => (p || '').split('/').filter(Boolean).pop() || p || '';
function modelName(v) {
  if (!v) return 'Model';
  const c = S.controls && S.controls.models && S.controls.models.find(m => m.value === v || m.resolved === v);
  if (c && c.value !== 'default') return c.name.replace(/^Claude /, '').replace(/ \(.*\)$/, '');
  const m = String(v).match(/claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d+))?/i);
  if (m) return `${m[1][0].toUpperCase() + m[1].slice(1)} ${m[2]}${m[3] && m[3].length < 3 ? '.' + m[3] : ''}`;
  return String(v).replace(/^claude-/, '');
}

// ================================================================== home
function renderHome() {
  const st = S.state;
  $('#host').textContent = st ? st.host : 'connecting…';
  $('#away-btn').classList.toggle('on', !!(st && st.away));
  $('#hooks-warn').hidden = !st || st.hooks === 'current' || st.hooks === 'unknown';
  const pend = st ? st.pending : [];
  $('#needs-sec').hidden = !pend.length;
  const needs = $('#needs');
  const want = pend.map(p => p.id).join(',');
  if (needs.dataset.ids !== want) { needs.dataset.ids = want; needs.innerHTML = ''; for (const p of pend) needs.appendChild(pendingCard(p, true)); }

  const live = $('#live'); live.innerHTML = '';
  const sessions = st ? st.sessions.filter(s => s.state !== 'ended' && (s.live || s.owned)) : [];
  for (const s of sessions) live.appendChild(sessionRow(s));
  $('#live-empty').hidden = !!sessions.length;

  const rec = $('#recent'); rec.innerHTML = '';
  const ids = new Set(sessions.map(s => s.id));
  for (const r of S.recent.filter(r => !ids.has(r.id)).slice(0, 25)) rec.appendChild(sessionRow({ ...r, lastEvent: r.mtime, state: null }));
}

function sessionRow(s) {
  const el = document.createElement('div');
  el.className = 'row';
  const initials = (base(s.cwd) || '?').slice(0, 2).toUpperCase();
  el.innerHTML = `<div class="ic ${s.state || ''}"></div><div class="main"><b></b><small></small></div><div class="side"></div>`;
  el.querySelector('.ic').textContent = s.state === 'running' ? '✻' : initials;
  el.querySelector('b').textContent = s.title || '(untitled)';
  el.querySelector('small').textContent = [base(s.cwd), s.owned && s.model ? modelName(s.model) : null, s.state && s.state !== 'idle' ? STATE_LABEL[s.state] : null].filter(Boolean).join(' · ');
  el.querySelector('.side').textContent = ago(s.lastEvent);
  el.onclick = () => openSession(s.id);
  return el;
}

async function loadRecent() { try { S.recent = (await api('GET', '/api/recent')).sessions; if (S.view === 'home') renderHome(); } catch { /* offline */ } }

// ================================================================== session
async function openSession(id) {
  S.sid = id; S.seen = new Set(); S.toolResults = new Map(); S.controls = null; S.prevState = null;
  clearDraft();
  $('#feed').innerHTML = '<div class="sys">Loading…</div>';
  $('#s-pending').innerHTML = ''; $('#s-pending').dataset.ids = '';
  S.view = 'session';
  for (const v of ['setup', 'home', 'session']) $('#v-' + v).hidden = v !== 'session';
  closeSheet();
  renderSession();
  try {
    const d = await api('GET', `/api/sessions/${id}/transcript?limit=400`);
    if (S.sid !== id) return;
    $('#feed').innerHTML = '';
    S.controls = d.controls;
    if (!d.entries.length) $('#feed').innerHTML = '<div class="sys">New conversation</div>';
    addEntries(d.entries, false);
    const s = sessionInfo(id); if (s && s.state === 'running') S.turnStart = Date.now();
    renderSession();
    scrollFeed(true);
  } catch (e) { $('#feed').innerHTML = `<div class="sys">${esc(e.message)}</div>`; }
}

async function refreshControls() {
  if (!S.sid) return;
  try { const c = await api('GET', `/api/sessions/${S.sid}/controls`); if (c) { S.controls = c; if (c.models) try { localStorage.setItem('cr.models', JSON.stringify(c.models)); } catch { /* ignore */ } } renderSession(); } catch { /* ignore */ }
}

function renderSession() {
  if (!S.sid) return;
  const s = sessionInfo(S.sid) || {};
  const c = S.controls || {};
  const owned = !!(c.owned || s.owned);
  $('#s-title').textContent = s.title || 'New session';
  $('#s-sub').textContent = [base(s.cwd), owned && s.model ? modelName(s.model) : null, owned && s.cost ? '$' + s.cost.toFixed(2) : null].filter(Boolean).join(' · ');
  $('#mirror-note').hidden = owned || !s.live || s.state === 'ended';

  const mine = (S.state ? S.state.pending : []).filter(p => p.sessionId === S.sid);
  const waiting = mine.find(p => p.kind === 'waiting');
  const cards = mine.filter(p => p.kind !== 'waiting');
  $('#waiting-bar').hidden = !waiting;
  const box = $('#s-pending');
  const want = cards.map(p => p.id).join(',');
  if (box.dataset.ids !== want) { box.dataset.ids = want; box.innerHTML = ''; for (const p of cards) box.appendChild(pendingCard(p, false)); if (cards.length) scrollFeed(true); }

  const running = s.state === 'running' && !cards.length;
  $('#statusline').hidden = !running;
  updateStatusText();

  // controls
  const mode = (owned ? c.permissionMode : s.permissionMode) || 'default';
  const mi = MODES[mode] || { label: mode, icon: '' };
  $('#mode-icon').textContent = mi.icon;
  $('#mode-label').textContent = mi.label;
  const mb = $('#mode-btn');
  mb.classList.toggle('on', mode === 'acceptEdits' || mode === 'auto' || mode === 'bypassPermissions');
  mb.classList.toggle('plan', mode === 'plan');
  $('#model-label').textContent = owned ? `${modelName(c.model || s.model)}${c.effort ? ' · ' + c.effort : ''}` : 'Model';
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
  const s = sessionInfo(S.sid) || {};
  const hasText = !!$('#input').value.trim();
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
  const feed = $('#feed');
  const sys = feed.querySelector('.sys'); if (sys && entries.length) sys.remove();
  for (const e of entries) {
    if (e.uuid && S.seen.has(e.uuid)) continue;
    if (e.uuid) S.seen.add(e.uuid);
    if (e.role === 'user' && !String(e.uuid).startsWith('local-')) {
      // The transcript's copy of a message we echoed replaces the echo.
      const txt = e.blocks.filter(b => b.t === 'text').map(b => b.text).join('\n').trim();
      const echo = [...feed.querySelectorAll('.m.user[data-echo]')].find(n => n.dataset.text === txt);
      if (echo) { echo.remove(); }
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
  scrollFeed(!live);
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
  if (r.text && r.text.trim()) {
    const pre = document.createElement('pre'); pre.className = 'out result' + (r.isError ? ' err' : '');
    pre.textContent = r.text; body.appendChild(pre);
  }
  if (r.isError) node.open = false;
}
function toolInputView(name, i) {
  i = i || {};
  const wrap = document.createElement('div');
  if (name === 'Bash') { const pre = document.createElement('pre'); pre.className = 'out'; pre.textContent = '$ ' + (i.command || ''); if (i.description) { const d = document.createElement('div'); d.className = 'sub'; d.style.cssText = 'color:var(--dim);font-size:13px'; d.textContent = i.description; wrap.appendChild(d); } wrap.appendChild(pre); return wrap; }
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
function pendingCard(p, withWhere) {
  const card = document.createElement('div');
  card.className = 'card';
  const s = sessionInfo(p.sessionId);
  const whereHtml = withWhere ? `<div class="where">${esc((s && s.title) || 'Session')} · ${esc(base(s && s.cwd))} ›</div>` : '';
  const answer = body => resolve(p.id, body, card);

  if (p.kind === 'waiting') {
    card.innerHTML = `<div class="ch"><b>Your turn</b><span class="badge waiting">Waiting</span></div>${whereHtml}<div class="md"></div><div class="actions"><button class="btn primary">Reply</button></div>`;
    card.querySelector('.md').innerHTML = p.message ? md(p.message.length > 500 ? p.message.slice(0, 500) + '…' : p.message) : '';
    card.querySelector('.btn').onclick = () => openSession(p.sessionId);
  } else if (p.kind === 'permission') {
    const plan = p.tool === 'ExitPlanMode';
    card.innerHTML = `<div class="ch"><b>${plan ? 'Ready to code?' : 'Allow ' + esc(prettyTool(p.tool)) + '?'}</b><span class="badge needs-you">${plan ? 'Plan' : 'Permission'}</span></div>${whereHtml}<div class="detail"></div><textarea rows="2" hidden></textarea><div class="actions"></div>`;
    const detail = card.querySelector('.detail');
    if (p.reason) { const r = document.createElement('div'); r.className = 'reason'; r.textContent = p.reason.replace(/\x1b\[[0-9;]*m/g, ''); detail.appendChild(r); }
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
      if (p.suggestions && p.suggestions.length) btn(p.suggestions[0], 'soft', () => answer({ action: 'always' }));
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
  const w = card.querySelector('.where'); if (w) w.onclick = () => openSession(p.sessionId);
  return card;
}

async function resolve(id, body, card) {
  card.querySelectorAll('button').forEach(b => { b.disabled = true; });
  try { await api('POST', `/api/pending/${id}`, body); card.remove(); if (NATIVE && NATIVE.clearNotification) NATIVE.clearNotification(); }
  catch (e) { toast(e.message, 'error'); card.querySelectorAll('button').forEach(b => { b.disabled = false; }); }
}

function alertPending(p) {
  const s = sessionInfo(p.sessionId);
  const title = p.kind === 'waiting' ? 'Claude is waiting for you' : p.kind === 'question' ? 'Claude has a question' : p.tool === 'ExitPlanMode' ? 'Plan ready for review' : `Allow ${prettyTool(p.tool)}?`;
  const body = (s && s.title ? s.title + ': ' : '') + (p.kind === 'permission' ? toolSummary(p.tool, p.input) || '' : p.message || '');
  if (NATIVE && NATIVE.notify) { NATIVE.notify(title, String(body).slice(0, 240)); return; }
  try { navigator.vibrate && navigator.vibrate([60, 50, 60]); } catch { /* ignore */ }
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted') { try { new Notification(title, { body, tag: 'claude-remote' }); } catch { /* ignore */ } }
}

// ================================================================== composer
async function sendMessage() {
  const ta = $('#input');
  const text = ta.value.trim();
  if (!text || !S.sid) return;
  if (text === '/model' || text === '/effort') { ta.value = ''; autosize(ta); return openModelSheet(); }
  if (text === '/permissions' || text === '/mode') { ta.value = ''; autosize(ta); return openModeSheet(); }
  hidePalette();
  ta.value = ''; autosize(ta); updateSendButton();
  try {
    const r = await api('POST', `/api/sessions/${S.sid}/message`, { text });
    if (r.result === 'resumed') toast('Took over the session. You have full control now.');
    if (r.result === 'queued') toast('Claude will see this at its next step');
    S.turnStart = S.turnStart || Date.now();
  } catch (e) { ta.value = text; autosize(ta); updateSendButton(); toast(e.message, 'error'); }
}
function interrupt() { if (S.sid) api('POST', `/api/sessions/${S.sid}/stop`).catch(e => toast(e.message, 'error')); }
function autosize(ta) { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 260) + 'px'; }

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
  if (!list.length) {
    pal.innerHTML = `<div class="pal-item"><small>${cmds.length ? 'No matching command' : 'Take full control of this session to see its commands'}</small></div>`;
    pal.hidden = false; return;
  }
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
function openSheet(build) {
  const body = $('#sheet-body'); body.innerHTML = '';
  build(body);
  $('#sheet').hidden = false;
}
function closeSheet() { $('#sheet').hidden = true; }

function isOwned() { const s = sessionInfo(S.sid) || {}; return !!((S.controls && S.controls.owned) || s.owned); }

async function needControl() {
  if (isOwned()) return true;
  return new Promise(res => openSheet(b => {
    b.innerHTML = `<h2>Take full control?</h2><p class="sub">This runs the session from Claude Remote, so you can change the model, effort and mode, and use slash commands. It's the same session and history. If the session is open in VS Code's Claude panel, that panel won't show new messages until you reopen the session there.</p><div class="actions"><button class="btn soft">Cancel</button><button class="btn primary">Take control</button></div>`;
    const [no, yes] = b.querySelectorAll('.btn');
    no.onclick = () => { closeSheet(); res(false); };
    yes.onclick = async () => {
      yes.disabled = true; yes.textContent = 'Starting…';
      try { S.controls = await api('POST', `/api/sessions/${S.sid}/takeover`, {}); closeSheet(); renderSession(); res(true); }
      catch (e) { toast(e.message, 'error'); yes.disabled = false; yes.textContent = 'Take control'; res(false); }
    };
  }));
}

async function control(action, value) {
  try { const r = await api('POST', `/api/sessions/${S.sid}/control`, { action, value }); Object.assign(S.controls || {}, r); renderSession(); return r; }
  catch (e) { toast(e.message, 'error'); throw e; }
}

async function openModelSheet() {
  if (!(await needControl())) return;
  const c = S.controls || {};
  const models = c.models && c.models.length ? c.models : FALLBACK_MODELS;
  const cur = models.find(m => m.value === c.model || m.resolved === c.model);
  openSheet(b => {
    b.innerHTML = `<h2>Model</h2><p class="sub">Applies from the next message.</p><div class="opt-list" id="ml"></div><h4>Effort</h4><div class="seg" id="ef"></div><p class="sub" style="margin-top:8px">Higher effort thinks longer and works more thoroughly; lower is faster and cheaper.</p>`;
    const ml = b.querySelector('#ml');
    for (const m of models) {
      const row = document.createElement('div');
      row.className = 'opt-row' + (cur && cur.value === m.value ? ' sel' : '');
      row.innerHTML = `<div class="main"><b></b><small></small></div><span class="check">✓</span>`;
      row.querySelector('b').textContent = m.name || m.value;
      row.querySelector('small').textContent = m.description || m.value;
      row.onclick = async () => { await control('model', m.value).catch(() => {}); ml.querySelectorAll('.opt-row').forEach(r => r.classList.remove('sel')); row.classList.add('sel'); renderEfforts(m); };
      ml.appendChild(row);
    }
    const ef = b.querySelector('#ef');
    function renderEfforts(m) {
      ef.innerHTML = '';
      const levels = (m && m.efforts && m.efforts.length) ? m.efforts : EFFORTS;
      for (const l of levels) {
        const bt = document.createElement('button'); bt.textContent = l === 'xhigh' ? 'x-high' : l;
        if ((S.controls && S.controls.effort) === l) bt.classList.add('sel');
        bt.onclick = async () => { await control('effort', l).catch(() => {}); ef.querySelectorAll('button').forEach(x => x.classList.remove('sel')); bt.classList.add('sel'); };
        ef.appendChild(bt);
      }
    }
    renderEfforts(cur);
  });
}

async function openModeSheet() {
  if (!(await needControl())) return;
  const c = S.controls || {};
  const modes = c.modes || ['default', 'acceptEdits', 'plan', 'auto'];
  openSheet(b => {
    b.innerHTML = `<h2>Permission mode</h2><p class="sub">How much Claude can do without asking.</p><div class="opt-list"></div>`;
    const list = b.querySelector('.opt-list');
    for (const m of modes) {
      const info = MODES[m] || { label: m, desc: '' };
      const row = document.createElement('div');
      row.className = 'opt-row' + (c.permissionMode === m ? ' sel' : '');
      row.innerHTML = `<span class="ico"></span><div class="main"><b></b><small></small></div><span class="check">✓</span>`;
      row.querySelector('.ico').textContent = info.icon || '•';
      row.querySelector('b').textContent = info.label;
      row.querySelector('small').textContent = info.desc;
      row.onclick = async () => { try { await control('mode', m); closeSheet(); toast(`${info.label} mode`); } catch { /* toasted */ } };
      list.appendChild(row);
    }
  });
}

function openSessionMenu() {
  const s = sessionInfo(S.sid) || {};
  const owned = isOwned();
  openSheet(b => {
    b.innerHTML = `<h2></h2><p class="sub"></p><div class="opt-list"></div>`;
    b.querySelector('h2').textContent = s.title || 'Session';
    b.querySelector('.sub').textContent = `${s.cwd || ''}${owned ? ' · controlled from here' : s.live ? ' · mirrored from desktop' : ''}`;
    const list = b.querySelector('.opt-list');
    const item = (ico, label, sub, fn, cls = '') => {
      const row = document.createElement('div'); row.className = 'opt-row ' + cls;
      row.innerHTML = `<span class="ico"></span><div class="main"><b></b><small></small></div>`;
      row.querySelector('.ico').textContent = ico; row.querySelector('b').textContent = label; row.querySelector('small').textContent = sub || '';
      row.onclick = fn; list.appendChild(row);
    };
    if (!owned) item('⇄', 'Take full control', 'Model, effort, mode and slash commands', async () => { closeSheet(); await needControl(); });
    item('◔', 'Context usage', 'How full the context window is', showContext);
    item('⇣', 'Compact conversation', 'Summarize history to free up context', () => { closeSheet(); quickSend('/compact'); });
    item('✦', 'Model & effort', '', () => openModelSheet());
    item('⏸', 'Permission mode', '', () => openModeSheet());
    item('⌘', 'All commands & skills', 'Browse slash commands', () => { closeSheet(); const ta = $('#input'); ta.value = '/'; ta.focus(); updatePalette(); });
    if (s.state === 'running' || s.state === 'needs-you') item('■', 'Stop Claude', 'Interrupt the current turn', () => { closeSheet(); interrupt(); }, 'danger');
    if (owned) item('↩', 'Hand back to desktop', 'Close it here; continue in VS Code or the terminal', async () => { closeSheet(); await control('release').catch(() => {}); toast('Released. Resume it in VS Code with this session id.'); }, '');
    item('⧉', 'Copy session id', S.sid, () => { navigator.clipboard && navigator.clipboard.writeText(S.sid).then(() => toast('Copied')).catch(() => toast(S.sid)); closeSheet(); });
  });
}

async function quickSend(text) {
  if (!(await needControl())) return;
  try { await api('POST', `/api/sessions/${S.sid}/message`, { text }); } catch (e) { toast(e.message, 'error'); }
}

async function showContext() {
  if (!(await needControl())) return;
  openSheet(b => { b.innerHTML = '<h2>Context</h2><p class="sub">Loading…</p>'; });
  try {
    const u = await control('context');
    openSheet(b => {
      const pct = Math.round(u.percentage || (u.totalTokens / u.maxTokens * 100) || 0);
      b.innerHTML = `<h2>Context ${pct}% full</h2><p class="sub">${fmtTok(u.totalTokens)} of ${fmtTok(u.maxTokens)} tokens · ${esc(modelName(u.model))}</p><div class="meter"><i style="width:${pct}%"></i></div><div id="cats"></div><div class="actions"><button class="btn soft">Close</button><button class="btn primary">Compact now</button></div>`;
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

async function openNewSheet() {
  let models = FALLBACK_MODELS;
  try { const m = JSON.parse(localStorage.getItem('cr.models') || 'null'); if (m && m.length) models = m; } catch { /* ignore */ }
  openSheet(b => {
    b.innerHTML = `<h2>New session</h2>
      <label class="field"><span>Project folder</span><select id="ns-folder"><option>Loading…</option></select></label>
      <label class="field"><span>What should Claude do?</span><textarea id="ns-text" rows="4" placeholder="Describe the task…"></textarea></label>
      <div class="row2" style="display:flex;gap:8px">
        <label class="field" style="flex:1.3"><span>Model</span><select id="ns-model"></select></label>
        <label class="field" style="flex:1"><span>Effort</span><select id="ns-effort"><option value="">Default</option>${EFFORTS.map(e => `<option>${e}</option>`).join('')}</select></label>
      </div>
      <label class="field"><span>Mode</span><div class="seg" id="ns-mode"></div></label>
      <div class="actions"><button class="btn soft" id="ns-mic">🎙 Speak</button><button class="btn primary" id="ns-go">Start</button></div>`;
    const ms = b.querySelector('#ns-model');
    for (const m of models) { const o = document.createElement('option'); o.value = m.value; o.textContent = m.name || m.value; ms.appendChild(o); }
    const last = localStorage.getItem('cr.lastModel'); if (last) ms.value = last;
    const seg = b.querySelector('#ns-mode'); let mode = localStorage.getItem('cr.lastMode') || 'default';
    for (const m of ['default', 'acceptEdits', 'plan', 'auto']) {
      const bt = document.createElement('button'); bt.textContent = MODES[m].label; if (m === mode) bt.classList.add('sel');
      bt.onclick = e => { e.preventDefault(); mode = m; seg.querySelectorAll('button').forEach(x => x.classList.remove('sel')); bt.classList.add('sel'); };
      seg.appendChild(bt);
    }
    b.querySelector('#ns-mic').onclick = () => startVoice(b.querySelector('#ns-text'), b.querySelector('#ns-mic'));
    b.querySelector('#ns-go').onclick = async () => {
      const cwd = b.querySelector('#ns-folder').value, text = b.querySelector('#ns-text').value.trim();
      if (!cwd || !text) return toast('Pick a folder and describe the task', 'error');
      const go = b.querySelector('#ns-go'); go.disabled = true; go.textContent = 'Starting…';
      try {
        localStorage.setItem('cr.lastFolder', cwd); localStorage.setItem('cr.lastModel', ms.value); localStorage.setItem('cr.lastMode', mode);
        const r = await api('POST', '/api/sessions', { cwd, text, model: ms.value === 'default' ? undefined : ms.value, effort: b.querySelector('#ns-effort').value || undefined, permissionMode: mode });
        S.awaitingKey = r.key; closeSheet(); toast('Starting Claude…');
      } catch (e) { toast(e.message, 'error'); go.disabled = false; go.textContent = 'Start'; }
    };
    api('GET', '/api/folders').then(({ folders }) => {
      const sel = b.querySelector('#ns-folder'); if (!sel) return;
      sel.innerHTML = '';
      for (const f of folders) { const o = document.createElement('option'); o.value = f; o.textContent = base(f) + '  —  ' + f; sel.appendChild(o); }
      const lf = localStorage.getItem('cr.lastFolder'); if (lf && folders.includes(lf)) sel.value = lf;
    }).catch(e => toast(e.message, 'error'));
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
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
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
function init() {
  $('#pair-btn').onclick = () => {
    const v = $('#pair-input').value.trim();
    const m = v.match(/token=([^&\s]+)/) || v.match(/[?&]t=([^&\s]+)/);
    if (!m) { $('#pair-err').textContent = 'That link has no token in it.'; return; }
    let origin = location.origin;
    const u = v.match(/[?&]u=([^&\s]+)/);
    try { origin = new URL(u ? decodeURIComponent(u[1]) : v).origin; } catch { /* same origin */ }
    const tok = decodeURIComponent(m[1]);
    if (origin !== location.origin) { location.href = `${origin}/#token=${encodeURIComponent(tok)}`; return; }
    localStorage.setItem('cr.token', tok); TOKEN = tok; boot();
  };
  $('#away-btn').onclick = () => { const on = !(S.state && S.state.away); api('POST', '/api/away', { on }).catch(e => toast(e.message, 'error')); };
  $('#new-btn').onclick = openNewSheet;
  $('#back').onclick = () => show('home');
  $('#s-menu').onclick = openSessionMenu;
  $('#takeover').onclick = () => needControl();
  $('#mode-btn').onclick = openModeSheet;
  $('#model-btn').onclick = openModelSheet;
  $('#cmd-btn').onclick = () => { const ta = $('#input'); if (!ta.value.startsWith('/')) ta.value = '/'; ta.focus(); updatePalette(); };
  $('#mic').onclick = () => startVoice($('#input'), $('#mic'));
  $('#esc').onclick = interrupt;
  $('#send').onclick = () => { if ($('#send').classList.contains('stop')) interrupt(); else sendMessage(); };
  const ta = $('#input');
  ta.addEventListener('input', () => { autosize(ta); updateSendButton(); updatePalette(); });
  ta.addEventListener('keydown', e => {
    const pal = $('#palette');
    if (!pal.hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); palIndex = Math.max(0, palIndex + (e.key === 'ArrowDown' ? 1 : -1)); updatePalette(); return; }
    if (!pal.hidden && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey))) { const sel = pal.querySelector('.pal-item.sel'); if (sel && sel.onclick) { e.preventDefault(); sel.onclick(); return; } }
    if (e.key === 'Escape') { hidePalette(); }
    // Enter sends on desktop keyboards; on phones Enter is a newline and the arrow sends.
    if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) { e.preventDefault(); sendMessage(); }
  });
  $('#release').onclick = () => { const p = S.state && S.state.pending.find(x => x.sessionId === S.sid && x.kind === 'waiting'); if (p) api('POST', `/api/pending/${p.id}`, { action: 'release' }).catch(e => toast(e.message, 'error')); };
  $('#sheet').onclick = e => { if (e.target.id === 'sheet') closeSheet(); };
  window.onNativeBack = () => {
    if (!$('#sheet').hidden) { closeSheet(); return true; }
    if (!$('#palette').hidden) { hidePalette(); return true; }
    if (S.view === 'session') { show('home'); return true; }
    return false;
  };
  setInterval(() => { if (S.view === 'home') renderHome(); }, 30000);
  if (!NATIVE && 'Notification' in window && window.isSecureContext && Notification.permission === 'default') document.addEventListener('click', () => Notification.requestPermission().catch(() => {}), { once: true });
  boot();
}
function boot() { if (!TOKEN) { show('setup'); return; } show('home'); connect(); }
init();

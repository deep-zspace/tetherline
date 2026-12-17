/* Tetherline: everything the VS Code panel can do, from the phone.
 * Session menu, usage and limits, plan / rules / hooks / skills / memory / status, export, side questions,
 * rewind, stopping agents and tasks, queued messages, suggested prompts and the changes panel.
 * Loaded after render.js and before app.js; uses app.js helpers at call time. */
'use strict';

// ================================================================== session menu
function openSessionMenu() {
  const s = sessionInfo(S.hostId, S.sid) || {};
  const where = s.kind || (S.controls && S.controls.where);
  const terminal = where === 'terminal';
  const changes = sessionChanges();
  openSheet(b => {
    b.innerHTML = `<div class="menu-head"><span class="mh-ico">${icon(sourceIcon(s.source || where))}</span><div class="mh-main"><b></b><small></small></div></div><div id="menu-groups"></div>`;
    b.querySelector('.mh-main b').textContent = s.title || 'Session';
    b.querySelector('.mh-main small').textContent = [base(s.cwd), SOURCE_LABEL[s.source || where] || null, s.model ? modelName(s.model) : null, s.cost ? '$' + Number(s.cost).toFixed(2) : null].filter(Boolean).join(' · ');
    const groups = b.querySelector('#menu-groups');
    const group = title => {
      const h = document.createElement('h4'); h.textContent = title; groups.appendChild(h);
      const list = document.createElement('div'); list.className = 'opt-list'; groups.appendChild(list);
      return (ico, label, small, fn, cls = '') => {
        const row = document.createElement('div'); row.className = 'opt-row ' + cls;
        row.innerHTML = `<span class="ico">${icon(ico)}</span><div class="main"><b></b><small></small></div>${fn ? `<span class="go">${icon('chevron')}</span>` : ''}`;
        row.querySelector('b').textContent = label; row.querySelector('small').textContent = small || '';
        if (ICON_HUE[ico]) row.style.setProperty('--hue', `var(--c-${ICON_HUE[ico]})`);
        if (fn) row.onclick = fn;
        list.appendChild(row);
      };
    };
    const see = group('This session');
    see('agents', 'Agent map', `${(S.agents || []).length} agent${(S.agents || []).length === 1 ? '' : 's'} and tasks`, () => openAgentMap());
    see('fileDiff', 'Changes', changes.length ? `${changes.length} file${changes.length === 1 ? '' : 's'} changed` : 'Files Claude edited', () => openChanges());
    if (!terminal) {
      see('gauge', 'Usage & limits', 'Cost, plan limits and when they reset', showUsage);
      see('brain', 'Context', 'How full the context window is', showContext);
      see('plan', 'Plan', 'The current plan, if there is one', showPlan);
      see('history', 'Rewind files', 'Undo Claude\'s edits back to one of your messages', openRewindPicker);
      see('external', 'Export conversation', 'Share or copy it as text', exportConversation);
    }
    if (!terminal) {
      const ctl = group('Controls');
      ctl('sparkle', 'Model & effort', s.model ? modelName(s.model) : '', () => openModelSheet());
      ctl('hand', 'Permission mode', (MODES[s.permissionMode] || {}).label || '', () => openModeSheet());
      ctl('message', 'Ask on the side', 'A quick question that doesn\'t interrupt Claude', () => askSide());
      ctl('compact', 'Compact conversation', 'Summarize history to free up context', () => { closeSheet(); quickSend('/compact'); });
      ctl('edit', 'Rename', '', renameSession);
      const insp = group('Setup');
      insp('plug', 'MCP servers', 'Status, reconnect, turn on or off', showMcp);
      insp('slash', 'Skills', 'What Claude can use in this project', showSkills);
      insp('shield', 'Permission rules', 'What Claude may do without asking', showRules);
      insp('zap', 'Hooks', 'Scripts that run on Claude\'s events', showHooks);
      insp('file', 'Memory', 'CLAUDE.md files Claude reads', showMemory);
      insp('info', 'Status', 'Version, account and connection', showStatus);
    }
    const act = group('Session');
    if (s.state === 'running' && !terminal) act('toBg', 'Move running command to background', 'Like Ctrl+B in the terminal', async () => { closeSheet(); try { await control('background'); toast('Moved to background'); } catch { /* toasted */ } });
    if (s.state === 'running' || s.state === 'needs-you') act('stop', 'Stop Claude', 'Interrupt the current turn', () => { closeSheet(); interrupt(); }, 'danger');
    if (where === 'phone') act('power', 'Close session', 'Stop the Claude process on the bridge', async () => { closeSheet(); try { await control('release'); toast('Closed'); } catch { /* toasted */ } });
    act(isPinned(S.hostId, S.sid) ? 'x' : 'plus', isPinned(S.hostId, S.sid) ? 'Unpin from home' : 'Pin to home', '', () => { togglePin(S.hostId, S.sid); closeSheet(); });
    act('copy', 'Copy session id', S.sid, () => { closeSheet(); copyText(S.sid); });
  });
}

const SOURCE_LABEL = { vscode: 'VS Code', terminal: 'Terminal', desktop: 'Claude app', phone: 'Phone', sdk: 'SDK', other: 'Other' };
function sourceIcon(src) { return { vscode: 'computer', terminal: 'terminal', desktop: 'sparkle', phone: 'phone', sdk: 'zap' }[src] || 'message'; }

/** A sheet that loads data from a control, with a loading state and a friendly error. */
async function infoSheet(title, sub, action, what, render) {
  if (!(await ensureRunning(what))) return;
  openSheet(b => { b.innerHTML = `<h2></h2><p class="sub"></p><div class="info-body"><div class="skeleton"></div><div class="skeleton short"></div></div>`; b.querySelector('h2').textContent = title; b.querySelector('.sub').textContent = sub; });
  try {
    const r = await control(action);
    const body = $('#sheet-body .info-body'); if (!body) return;
    body.innerHTML = ''; render(body, r || {});
  } catch (e) { const body = $('#sheet-body .info-body'); if (body) body.innerHTML = `<p class="sub err">${esc(e.message)}</p>`; }
}

// ---------------------------------------------------------------- usage & limits
function showUsage() {
  infoSheet('Usage & limits', 'This session and your plan', 'usage', 'read usage', (b, u) => {
    const ses = u.session || {};
    const tiles = [
      ['Cost', ses.total_cost_usd != null ? '$' + Number(ses.total_cost_usd).toFixed(2) : '—'],
      ['Time working', ses.total_api_duration_ms ? fmtDur(ses.total_api_duration_ms) : '—'],
      ['Lines changed', ses.total_lines_added != null ? `+${ses.total_lines_added} −${ses.total_lines_removed || 0}` : '—'],
    ];
    b.insertAdjacentHTML('beforeend', `<div class="tiles">${tiles.map(([k, v]) => `<div class="tile"><small>${esc(k)}</small><b>${esc(v)}</b></div>`).join('')}</div>`);
    const lim = u.rate_limits || {};
    const names = { five_hour: '5-hour limit', seven_day: 'Weekly limit', seven_day_opus: 'Weekly (Opus)', seven_day_sonnet: 'Weekly (Sonnet)' };
    const rows = Object.entries(lim).filter(([, v]) => v && typeof v.utilization === 'number');
    if (rows.length) {
      b.insertAdjacentHTML('beforeend', `<h4>Plan limits${u.subscription_type ? ' · ' + esc(String(u.subscription_type)) : ''}</h4>`);
      for (const [k, v] of rows) {
        const pct = Math.max(0, Math.min(100, Math.round(v.utilization)));
        const reset = v.resets_at ? new Date(v.resets_at) : null;
        b.insertAdjacentHTML('beforeend', `<div class="limit"><div class="limit-h"><b>${esc(names[k] || k.replace(/_/g, ' '))}</b><span>${pct}% used</span></div><div class="meter ${pct >= 90 ? 'hot' : pct >= 70 ? 'warm' : ''}"><i style="width:${pct}%"></i></div><small>${reset ? 'Resets ' + esc(reset.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })) : ''}${v.locked_reason ? ' · ' + esc(v.locked_reason) : ''}</small></div>`);
      }
    } else if (u.rate_limits_available === false) b.insertAdjacentHTML('beforeend', '<p class="sub">Plan limits aren\'t reported for this provider (API key, Bedrock or Vertex).</p>');
    const mu = Object.entries(ses.model_usage || {});
    if (mu.length) {
      b.insertAdjacentHTML('beforeend', '<h4>By model</h4>');
      b.insertAdjacentHTML('beforeend', `<div class="opt-list">${mu.map(([m, x]) => `<div class="opt-row static"><div class="main"><b>${esc(modelName(m))}</b><small>${esc([x.inputTokens != null ? fmtTok(x.inputTokens) + ' in' : null, x.outputTokens != null ? fmtTok(x.outputTokens) + ' out' : null, x.costUSD != null ? '$' + Number(x.costUSD).toFixed(2) : null].filter(Boolean).join(' · '))}</small></div></div>`).join('')}</div>`);
    }
  });
}

// ---------------------------------------------------------------- plan, rules, hooks, skills, memory, status
function showPlan() {
  infoSheet('Plan', 'What Claude plans to do', 'plan', 'read the plan', (b, p) => {
    const text = p.content || p.plan || p.text || '';
    if (!p.exists || !text) { b.innerHTML = '<p class="sub">No plan yet. Switch to Plan mode and ask Claude to plan before it edits.</p>'; return; }
    b.innerHTML = `<div class="md plan-body">${md(text)}</div>${p.path ? `<p class="sub mono-s">${esc(p.path)}</p>` : ''}`;
  });
}
function showRules() {
  infoSheet('Permission rules', 'What Claude may do without asking', 'rules', 'read permission rules', (b, r) => {
    const rules = (r.state && r.state.rules) || r.rules || [];
    if (!rules.length) { b.innerHTML = '<p class="sub">No rules yet. Choosing "Yes, don\'t ask again" on an approval adds one.</p>'; return; }
    const by = { allow: 'Allowed without asking', ask: 'Always ask', deny: 'Never allowed' };
    for (const kind of ['deny', 'ask', 'allow']) {
      const list = rules.filter(x => x.behavior === kind);
      if (!list.length) continue;
      b.insertAdjacentHTML('beforeend', `<h4>${by[kind]} · ${list.length}</h4><div class="rule-list">${list.map(x => `<div class="rule ${kind}"><code>${esc(x.rule || '')}</code><small>${esc(String(x.source || '').replace(/Settings$/, ' settings'))}</small></div>`).join('')}</div>`);
    }
  });
}
function showHooks() {
  infoSheet('Hooks', 'Scripts that run on Claude\'s events', 'hooks', 'read hooks', (b, r) => {
    const ev = (r.events || []).filter(e => e.hookCount > 0);
    if (!ev.length) { b.innerHTML = '<p class="sub">No hooks are set up.</p>'; return; }
    b.innerHTML = `<div class="opt-list">${ev.map(e => `<div class="opt-row static"><span class="ico">${icon('zap')}</span><div class="main"><b>${esc(e.name)}</b><small>${esc(e.summary || '')}</small></div><span class="count">${e.hookCount}</span></div>`).join('')}</div>`;
  });
}
function showSkills() {
  infoSheet('Skills', 'Tap one to use it in your next message', 'skills', 'list skills', (b, r) => {
    const skills = r.skills || [];
    if (!skills.length) { b.innerHTML = '<p class="sub">No skills available.</p>'; return; }
    const list = document.createElement('div'); list.className = 'opt-list'; b.appendChild(list);
    for (const k of skills) {
      const row = document.createElement('div'); row.className = 'opt-row';
      row.innerHTML = `<span class="ico">${icon('sparkle')}</span><div class="main"><b></b><small></small></div>${k.state === 'off' ? '<span class="count">off</span>' : ''}`;
      row.querySelector('b').textContent = k.display_name || k.name;
      row.querySelector('small').textContent = String(k.description || '').slice(0, 160);
      row.onclick = () => { closeSheet(); const ta = $('#input'); ta.value = '/' + k.name + ' '; ta.focus(); autosize(ta); updateSendButton(); };
      list.appendChild(row);
    }
  });
}
function showMemory() {
  infoSheet('Memory', 'Instructions Claude reads every time', 'memory', 'read memory files', (b, r) => {
    const files = r.files || [];
    b.innerHTML = `<div class="opt-list">${files.map(f => `<div class="opt-row static"><span class="ico">${icon('file')}</span><div class="main"><b>${esc(f.label || f.kind)}</b><small>${esc(f.path || '')}</small></div><span class="count">${f.exists ? 'in use' : 'none'}</span></div>`).join('')}</div>`;
    const mem = r.memories || [];
    if (Array.isArray(mem) && mem.length) b.insertAdjacentHTML('beforeend', `<h4>Auto memory · ${mem.length}</h4><div class="opt-list">${mem.slice(0, 50).map(m => `<div class="opt-row static"><div class="main"><b>${esc(m.title || m.name || m.path || 'Memory')}</b><small>${esc(m.description || '')}</small></div></div>`).join('')}</div>`);
  });
}
function showStatus() {
  infoSheet('Status', 'Claude Code on this computer', 'status', 'read the status', (b, r) => {
    for (const sec of r.sections || []) {
      b.insertAdjacentHTML('beforeend', `<h4>${esc(sec.title || '')}</h4><div class="kvs">${(sec.rows || []).map(x => `<div class="kv"><span>${esc(x.label)}</span><span>${esc(String(x.value))}</span></div>`).join('')}</div>`);
    }
  });
}

// ---------------------------------------------------------------- export
async function exportConversation() {
  if (!(await ensureRunning('export the conversation'))) return;
  try {
    const r = await control('export');
    const text = r.text || '';
    if (!text.trim()) return toast('Nothing to export yet');
    const name = r.default_filename || 'conversation.txt';
    if (navigator.share && !NATIVE) { try { await navigator.share({ title: name, text }); return; } catch { /* cancelled: fall through */ } }
    if (!NATIVE) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); toast('Downloaded ' + name); return; }
    copyText(text);
  } catch (e) { toast(e.message, 'error'); }
}

// ---------------------------------------------------------------- ask on the side
async function askSide(prefill) {
  if (!(await ensureRunning('ask on the side'))) return;
  openSheet(b => {
    b.innerHTML = `<h2>Ask on the side</h2><p class="sub">Claude answers from the conversation so far, without stopping what it's doing. The answer isn't added to the session.</p><label class="field"><textarea id="side-q" rows="3" placeholder="What does the retry loop do on a 401?"></textarea></label><div class="actions"><button class="btn primary" id="side-go">Ask</button></div><div id="side-a"></div>`;
    const ta = b.querySelector('#side-q'); ta.value = prefill || ''; setTimeout(() => ta.focus(), 60);
    b.querySelector('#side-go').onclick = async () => {
      const q = ta.value.trim(); if (!q) return ta.focus();
      const go = b.querySelector('#side-go'); go.disabled = true; go.textContent = 'Thinking…';
      const out = b.querySelector('#side-a'); out.innerHTML = '<div class="skeleton"></div><div class="skeleton short"></div>';
      try {
        const r = await control('side_question', q);
        out.innerHTML = r && r.response ? `<div class="side-answer md">${md(String(r.response))}</div>` : '<p class="sub">Claude couldn\'t answer that on the side. Ask it in the conversation instead.</p>';
      } catch (e) { out.innerHTML = `<p class="sub err">${esc(e.message)}</p>`; }
      go.disabled = false; go.textContent = 'Ask again';
    };
  });
}

// ---------------------------------------------------------------- rewind
/** Your messages in this session, newest first: rewind restores files to just before one of them. */
function openRewindPicker() {
  const mine = [...document.querySelectorAll('#feed .m.user[data-uuid]')].reverse();
  openSheet(b => {
    b.innerHTML = '<h2>Rewind files</h2><p class="sub">Restore the files Claude changed back to how they were before one of your messages. The conversation stays as it is.</p><div class="opt-list" id="rw-list"></div>';
    const list = b.querySelector('#rw-list');
    if (!mine.length) { list.outerHTML = '<p class="sub">None of your messages in this view can be rewound to.</p>'; return; }
    for (const n of mine.slice(0, 40)) {
      const row = document.createElement('div'); row.className = 'opt-row';
      row.innerHTML = `<span class="ico">${icon('history')}</span><div class="main"><b></b><small></small></div><span class="go">${icon('chevron')}</span>`;
      row.querySelector('b').textContent = (n.dataset.text || '').slice(0, 90) || '(message)';
      row.querySelector('small').textContent = n.dataset.ts ? new Date(n.dataset.ts).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
      row.onclick = () => rewindTo(n.dataset.uuid, n.dataset.text);
      list.appendChild(row);
    }
  });
}
async function rewindTo(uuid, text) {
  if (!(await ensureRunning('rewind files'))) return;
  openSheet(b => { b.innerHTML = '<h2>Rewind files</h2><p class="sub">Checking what would change…</p><div class="skeleton"></div>'; });
  let preview;
  try { preview = await control('rewind', { messageId: uuid, dryRun: true }); }
  catch (e) { openSheet(b => { b.innerHTML = `<h2>Rewind files</h2><p class="sub err">${esc(e.message)}</p>`; }); return; }
  openSheet(b => {
    if (!preview || preview.canRewind === false) {
      b.innerHTML = `<h2>Can't rewind here</h2><p class="sub">${esc((preview && preview.error) || 'There is no checkpoint for this message.')}</p><p class="sub">Checkpoints exist for messages sent while file checkpointing is on (the VS Code panel turns it on).</p>`;
      return;
    }
    const files = preview.filesChanged || preview.files_changed || preview.files || [];
    const stat = [preview.insertions != null ? `+${preview.insertions}` : null, preview.deletions != null ? `−${preview.deletions}` : null].filter(Boolean).join(' ');
    b.innerHTML = `<h2>Rewind files?</h2><p class="sub">Back to before: <b></b></p><div class="rw-files">${(Array.isArray(files) ? files : []).slice(0, 40).map(f => `<div><code>${esc(short(typeof f === 'string' ? f : f.path || ''))}</code></div>`).join('') || '<p class="sub">Files Claude changed after this message will be restored.</p>'}</div>${stat ? `<p class="sub">${esc(stat)} lines</p>` : ''}<div class="actions"><button class="btn soft">Cancel</button><button class="btn warn">Rewind files</button></div>`;
    b.querySelector('.sub b').textContent = (text || '').slice(0, 120);
    const [cancel, go] = b.querySelectorAll('.actions .btn');
    cancel.onclick = closeSheet;
    go.onclick = async () => {
      go.disabled = true; go.textContent = 'Rewinding…';
      try { const r = await control('rewind', { messageId: uuid, dryRun: false }); closeSheet(); toast(r && r.canRewind === false ? (r.error || 'Could not rewind') : 'Files restored'); }
      catch (e) { toast(e.message, 'error'); go.disabled = false; go.textContent = 'Rewind files'; }
    };
  });
}
// Tap one of your messages: copy, edit and resend, rewind to here.
document.addEventListener('click', e => {
  const bub = e.target.closest && e.target.closest('#feed .m.user .bubble');
  if (!bub || e.target.closest('summary, a, button')) return;
  const m = bub.closest('.m.user');
  openSheet(b => {
    const item = sheetList(b, 'Your message', (m.dataset.text || '').slice(0, 100));
    item('copy', 'Copy', '', () => { closeSheet(); copyText(m.dataset.text || ''); });
    item('edit', 'Edit and send again', 'Puts it back in the box', () => { closeSheet(); const ta = $('#input'); ta.value = m.dataset.text || ''; ta.focus(); autosize(ta); updateSendButton(); });
    if (m.dataset.uuid) item('history', 'Rewind files to here', 'Undo Claude\'s edits made after this message', () => rewindTo(m.dataset.uuid, m.dataset.text));
  });
});

// ---------------------------------------------------------------- agents & background tasks: stop, output
async function stopTask(a) {
  try { await control('stop_task', a.id.replace(/^disk:/, '')); toast('Stopping ' + (a.description || 'task')); loadAgents(); }
  catch (e) { toast(e.message, 'error'); }
}
async function showTaskOutput(a) {
  openSheet(b => { b.innerHTML = `<div class="sheet-back"><button class="iconbtn" aria-label="Back">${icon('back')}</button><h2></h2></div><p class="sub" id="to-sub"></p><div id="to-body"><div class="skeleton"></div></div><div class="actions" id="to-act"></div>`; b.querySelector('h2').textContent = a.description || 'Task'; b.querySelector('.sheet-back button').onclick = () => openAgentMap(); });
  const sub = $('#to-sub'); if (sub) sub.textContent = [TASK_TYPES[a.taskType] || a.taskType || 'task', statusLabel(a)].filter(Boolean).join(' · ');
  const act = $('#to-act');
  if (a.status === 'running' && act) { const bt = document.createElement('button'); bt.className = 'btn warn'; bt.textContent = 'Stop'; bt.onclick = () => stopTask(a); act.appendChild(bt); }
  const rf = document.createElement('button'); rf.className = 'btn soft'; rf.textContent = 'Refresh'; rf.onclick = () => showTaskOutput(a); act && act.appendChild(rf);
  try {
    const r = await control('task_output', a.id);
    const text = r.output || r.stdout || r.text || (typeof r === 'string' ? r : JSON.stringify(r, null, 2));
    const box = $('#to-body'); if (box) box.innerHTML = codeHtml(text || '(no output yet)', 'text', { title: 'Output', nums: false });
  } catch (e) { const box = $('#to-body'); if (box) box.innerHTML = `<p class="sub err">${esc(e.message)}</p>`; }
}

// ---------------------------------------------------------------- queued messages & suggested prompts
function renderComposerExtras() {
  const s = sessionInfo(S.hostId, S.sid) || {};
  const box = $('#composer-extras'); if (!box) return;
  const queued = S.queueItems !== undefined ? S.queueItems : (s.pendingMessages || []);
  const sugg = S.suggestion !== undefined ? S.suggestion : s.suggestion;
  let html = '';
  for (const q of (queued || []).filter(x => !x.state || x.state === 'queued')) {
    html += `<div class="qchip" data-uuid="${esc(q.uuid)}">${icon('hourglass')}<span>${esc(q.text || 'Queued message')}</span><button class="qx" aria-label="Cancel" title="Don't send">${icon('x')}</button></div>`;
  }
  const running = s.state === 'running';
  if (sugg && !running && !$('#input').value) html += `<button class="sugg" data-sugg>${icon('sparkle')}<span>${esc(sugg)}</span></button>`;
  box.innerHTML = html; box.hidden = !html;
}
document.addEventListener('click', async e => {
  const x = e.target.closest && e.target.closest('.qchip .qx');
  if (x) {
    const uuid = x.closest('.qchip').dataset.uuid;
    try { const r = await control('queue_cancel', uuid); toast(r && r.cancelled ? 'Won\'t be sent' : 'Claude already read it'); } catch { /* toasted */ }
    return;
  }
  const sg = e.target.closest && e.target.closest('[data-sugg]');
  if (sg) { const ta = $('#input'); ta.value = sg.querySelector('span').textContent; ta.focus(); autosize(ta); updateSendButton(); renderComposerExtras(); }
});

// ================================================================== changes panel
/** Files Claude changed in the loaded part of the conversation, with their edits in order. */
function sessionChanges() {
  const files = new Map();
  document.querySelectorAll('#feed .step.tool[data-name="Edit"], #feed .step.tool[data-name="Write"], #feed .step.tool[data-name="MultiEdit"]').forEach(el => {
    const file = (S.toolInputs && S.toolInputs.get(el.dataset.tool)) || '';
    if (!file) return;
    const f = files.get(file) || { file, edits: [], add: 0, del: 0, failed: 0 };
    const meta = el.querySelector('.meta');
    const a = meta && meta.querySelector('.a'), d = meta && meta.querySelector('.d');
    f.add += a ? +a.textContent.replace(/\D/g, '') || 0 : 0;
    f.del += d ? +d.textContent.replace(/\D/g, '') || 0 : 0;
    if (el.classList.contains('err')) f.failed++;
    f.edits.push(el);
    files.set(file, f);
  });
  return [...files.values()];
}
function openChanges() {
  const list = sessionChanges();
  openSheet(b => {
    const add = list.reduce((n, f) => n + f.add, 0), del = list.reduce((n, f) => n + f.del, 0);
    b.innerHTML = `<h2>Changes</h2><p class="sub">${list.length ? `${list.length} file${list.length === 1 ? '' : 's'} · <span class="a">+${add}</span> <span class="d">−${del}</span> in this part of the conversation` : 'Claude hasn\'t edited any files in this part of the conversation.'}</p><div class="chg-list"></div>`;
    const box = b.querySelector('.chg-list');
    for (const f of list) {
      const d = document.createElement('details'); d.className = 'chg';
      d.innerHTML = `<summary>${icon('fileDiff')}<span class="chg-f"><b></b><small></small></span><span class="dv-stat"><i class="a">+${f.add}</i><i class="d">−${f.del}</i></span></summary><div class="chg-body"></div>`;
      d.querySelector('b').textContent = String(f.file).split('/').pop();
      d.querySelector('small').textContent = f.file;
      d.addEventListener('toggle', () => {
        if (!d.open || d.dataset.built) return;
        d.dataset.built = '1';
        const body = d.querySelector('.chg-body');
        if (PREVIEW_EXT.test(f.file)) body.insertAdjacentHTML('beforeend', `<div class="pv-row">${previewBtn(f.file, 'Preview the current file')}</div>`);
        for (const el of f.edits) {
          const dv = el.querySelector('.dv');
          if (dv) body.appendChild(dv.cloneNode(true));
          const jump = document.createElement('button'); jump.className = 'link'; jump.textContent = 'Show in conversation';
          jump.onclick = () => { closeSheet(); el.open = true; el.scrollIntoView({ block: 'center' }); };
          body.appendChild(jump);
        }
      });
      box.appendChild(d);
    }
  });
}

// ================================================================== pins (home)
function pinKey(h, id) { return h + ':' + id; }
function pinned() { try { return new Set(JSON.parse(store.get('cr.pins') || '[]')); } catch { return new Set(); } }
function isPinned(h, id) { return pinned().has(pinKey(h, id)); }
function togglePin(h, id) {
  const p = pinned(); const k = pinKey(h, id);
  if (p.has(k)) p.delete(k); else p.add(k);
  store.set('cr.pins', JSON.stringify([...p].slice(-50)));
  toast(p.has(k) ? 'Pinned to home' : 'Unpinned');
  if (S.view === 'home') renderHome();
}

// ================================================================== new task
async function openNewSheet(hostId) {
  let models = FALLBACK_MODELS;
  try { const m = JSON.parse(store.get('cr.models') || 'null'); if (m && m.length) models = m; } catch { /* ignore */ }
  let host = hostById(hostId) || hostById(store.get('cr.lastHost')) || HOSTS.find(h => (RT.get(h.id) || {}).connected) || HOSTS[0];
  let folders = [], folder = null, mode = store.get('cr.lastMode') || 'default';
  const online = h => !!(RT.get(h.id) || {}).connected;
  openSheet(b => {
    b.innerHTML = `<div class="nt">
      <h2>New task</h2>
      <div class="nt-prompt"><textarea id="nt-text" rows="4" placeholder="What should Claude do?"></textarea><button class="iconbtn nt-mic" id="nt-mic" aria-label="Speak">${icon('mic')}</button></div>
      <div class="nt-sec" id="nt-host-sec"><span class="nt-l">Computer</span><div class="chips" id="nt-hosts"></div></div>
      <div class="nt-sec"><span class="nt-l">Folder</span><div class="chips" id="nt-folders"><span class="sub">Loading…</span></div><select id="nt-all" class="nt-all" hidden></select><p class="nt-note" id="nt-where"></p></div>
      <div class="nt-opts">
        <label><span>Model</span><select id="nt-model"></select></label>
        <label><span>Effort</span><select id="nt-effort"><option value="">Default</option>${EFFORTS.map(e => `<option value="${e}">${EFFORT_LABEL[e] || e}</option>`).join('')}</select></label>
        <label><span>Mode</span><select id="nt-mode">${['default', 'acceptEdits', 'plan', 'auto'].map(m => `<option value="${m}">${MODES[m].label}</option>`).join('')}</select></label>
      </div>
      <button class="btn accent wide nt-go" id="nt-go">Start task</button>
    </div>`;
    const ta = b.querySelector('#nt-text'); setTimeout(() => ta.focus(), 80);
    const ms = b.querySelector('#nt-model');
    for (const m of models) { const o = document.createElement('option'); o.value = m.value; o.textContent = m.name || m.value; ms.appendChild(o); }
    const last = store.get('cr.lastModel'); if (last && models.some(m => m.value === last)) ms.value = last;
    b.querySelector('#nt-mode').value = mode;
    b.querySelector('#nt-mic').onclick = () => startVoice(ta, b.querySelector('#nt-mic'));

    const hostsBox = b.querySelector('#nt-hosts');
    b.querySelector('#nt-host-sec').hidden = HOSTS.length < 2;
    const drawHosts = () => {
      hostsBox.innerHTML = HOSTS.map(h => `<button class="chip-btn ${h === host ? 'sel' : ''}" data-h="${esc(h.id)}"><i class="cdot ${online(h) ? 'on' : ''}"></i>${esc(h.name)}${online(h) ? '' : ' <small>offline</small>'}</button>`).join('');
      hostsBox.querySelectorAll('button').forEach(x => { x.onclick = () => { host = hostById(x.dataset.h); drawHosts(); loadFolders(); }; });
    };
    const fbox = b.querySelector('#nt-folders'), all = b.querySelector('#nt-all'), where = b.querySelector('#nt-where'), go = b.querySelector('#nt-go');
    const drawFolders = () => {
      const lastF = store.get('cr.lastFolder');
      const ranked = folders.slice().sort((x, y) => (y.vscode - x.vscode) || ((y.path === lastF) - (x.path === lastF)));
      const top = ranked.slice(0, 6);
      if (!folder || !folders.some(f => f.path === folder)) folder = (folders.find(f => f.path === lastF) || ranked[0] || {}).path || null;
      if (folder && !top.some(f => f.path === folder)) { const f = folders.find(x => x.path === folder); if (f) top.push(f); }
      fbox.innerHTML = top.length ? top.map(f => `<button class="chip-btn ${f.path === folder ? 'sel' : ''}" data-f="${esc(f.path)}" title="${esc(f.path)}">${f.vscode ? '<i class="cdot on"></i>' : icon('folder')}${esc(base(f.path))}</button>`).join('') : '<span class="sub">No folders found on this computer yet.</span>';
      fbox.querySelectorAll('button').forEach(x => { x.onclick = () => { folder = x.dataset.f; drawFolders(); }; });
      all.hidden = folders.length <= top.length;
      all.innerHTML = '<option value="">All folders…</option>' + folders.map(f => `<option value="${esc(f.path)}">${esc(f.path)}</option>`).join('');
      all.onchange = () => { if (all.value) { folder = all.value; drawFolders(); } };
      const f = folders.find(x => x.path === folder);
      const off = !online(host);
      where.textContent = off ? `${host.name} is offline. Your task waits here and starts when it's back.` : f ? (f.vscode ? 'Opens as a Claude tab in VS Code, synced with this phone.' : 'No VS Code window has this folder open, so Claude runs on the bridge. It opens in VS Code if you open the folder there.') : '';
      go.textContent = off ? `Queue for ${host.name}` : 'Start task';
      go.classList.toggle('accent', !off); go.classList.toggle('soft', off);
    };
    const loadFolders = async () => {
      fbox.innerHTML = '<span class="sub">Loading…</span>';
      if (!online(host)) { try { folders = JSON.parse(store.get('cr.folders:' + host.id) || '[]'); } catch { folders = []; } drawFolders(); return; }
      try {
        folders = (await hostApi(host, 'GET', '/api/folders')).folders || [];
        store.set('cr.folders:' + host.id, JSON.stringify(folders.slice(0, 40)));
      } catch (e) { folders = []; toast(e.message, 'error'); }
      drawFolders();
    };
    go.onclick = async () => {
      const text = ta.value.trim();
      if (!text) { ta.focus(); return toast('Describe the task first', 'error'); }
      if (!folder) return toast('Pick a folder', 'error');
      const opts = { cwd: folder, text, model: ms.value === 'default' ? undefined : ms.value, effort: b.querySelector('#nt-effort').value || undefined, permissionMode: b.querySelector('#nt-mode').value };
      store.set('cr.lastFolder', folder); store.set('cr.lastModel', ms.value); store.set('cr.lastMode', opts.permissionMode); store.set('cr.lastHost', host.id);
      if (!online(host)) { queueLater({ hostId: host.id, ...opts }); closeSheet(); toast(`Queued. It starts when ${host.name} is back online.`); renderHome(); return; }
      go.disabled = true; go.textContent = 'Starting…';
      try {
        const r = await hostApi(host, 'POST', '/api/sessions', opts);
        closeSheet();
        if (r.sessionId) openSession(host.id, r.sessionId); else { S.awaiting = { hostId: host.id, key: r.key }; toast('Starting Claude…'); }
      } catch (e) { toast(e.message, 'error'); go.disabled = false; go.textContent = 'Start task'; }
    };
    drawHosts(); loadFolders();
  });
}

// ================================================================== update notices
const APP_VERSION = (document.querySelector('meta[name="tetherline-version"]') || {}).content || null;
const RELEASES = 'https://github.com/deep-zspace/tetherline/releases/latest';
function newerVersion(a, b) {
  const p = v => String(v || '').replace(/^v/, '').split('-')[0].split('.').map(n => parseInt(n, 10) || 0);
  const x = p(a), y = p(b);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
  return false;
}
/** Once a day: is there a newer release? Remembered so the home screen can say so. */
async function checkUpdates() {
  const last = +(store.get('cr.updAt') || 0);
  if (Date.now() - last > 24 * 3600e3) {
    try {
      const r = await fetch('https://api.github.com/repos/deep-zspace/tetherline/releases/latest', { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' });
      if (r.ok) { const j = await r.json(); if (j && j.tag_name) store.set('cr.latest', String(j.tag_name).replace(/^v/, '')); }
      store.set('cr.updAt', String(Date.now()));
    } catch { /* offline: try again later */ }
  }
  renderUpdateNote();
}
function latestVersion() { return store.get('cr.latest') || null; }
/** A note on the home screen: this app, or a computer's extension, is behind the latest release. */
function renderUpdateNote() {
  const box = $('#update-note'); if (!box) return;
  const latest = latestVersion();
  const lines = [];
  if (latest && APP_VERSION && newerVersion(latest, APP_VERSION) && store.get('cr.updSkip') !== latest) lines.push(`This app is ${APP_VERSION}; Tetherline ${latest} is out.`);
  for (const h of S.updHidden ? [] : HOSTS) {   // dismissed: quiet until the app restarts
    const st = (RT.get(h.id) || {}).state; if (!st) continue;
    const v = st.version;
    // Bridges before 0.8 don't say their version at all: those are the oldest, flag them too.
    if (!v) lines.push(`${h.name} runs a Tetherline extension older than 0.8: update it there (in a dev container, install it inside the container too).`);
    else if (latest && newerVersion(latest, v)) lines.push(`${h.name} runs ${v}: update the VS Code extension there (in a dev container, inside the container too).`);
  }
  box.hidden = !lines.length;
  if (!lines.length) return;
  box.innerHTML = `<span class="un-ico">${icon('arrowDown')}</span><div class="un-main"><b>Update available</b>${lines.map(l => `<small>${esc(l)}</small>`).join('')}</div><button class="link" data-upd>Get it</button><button class="un-x" aria-label="Dismiss" data-upd-x>${icon('x')}</button>`;
  box.querySelector('[data-upd]').onclick = () => { if (NATIVE && NATIVE.openExternal) NATIVE.openExternal(RELEASES); else window.open(RELEASES, '_blank', 'noopener'); };
  box.querySelector('[data-upd-x]').onclick = () => { store.set('cr.updSkip', latest || 'old'); S.updHidden = true; box.hidden = true; };
}

// ================================================================== Web Push (app closed)
/**
 * When the hosted web app is closed (or the phone locked), the relay can wake it with an empty push.
 * Only for the hosted app signed in to a relay: the Android app has its own notifications, and a
 * bridge served over plain http can't use service workers.
 */
function pushSupported() {
  return !NATIVE && Relay.signedIn && window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}
function relayCall(method, p, body) {
  const st = Relay.state;
  return fetch(st.url + p, { method, headers: { Authorization: 'Bearer ' + st.token, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store', credentials: 'omit' })
    .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `Relay error ${r.status}`); return j; });
}
async function pushRegistration() { return navigator.serviceWorker.register('sw.js', { scope: './' }); }
async function pushState() {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  try { const reg = await navigator.serviceWorker.getRegistration('./'); const sub = reg && await reg.pushManager.getSubscription(); return sub && store.get('cr.push') === '1' ? 'on' : 'off'; }
  catch { return 'off'; }
}
async function enablePush() {
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked for this site. Allow them in the browser settings.');
  const reg = await pushRegistration();
  await navigator.serviceWorker.ready;
  const { key } = await relayCall('GET', '/api/push/key');
  let sub = await reg.pushManager.getSubscription();
  // A subscription made for another relay key can't be reused.
  const cur = sub && sub.options && sub.options.applicationServerKey;
  if (sub && cur && b64uOf(cur) !== key) { await sub.unsubscribe(); sub = null; }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uBytes(key) });
  await relayCall('POST', '/api/push', { endpoint: sub.endpoint });
  store.set('cr.push', '1');
}
async function disablePush() {
  store.set('cr.push', '0');
  try { await relayCall('DELETE', '/api/push'); } catch { /* signed out or offline: the subscription expires on its own */ }
  try { const reg = await navigator.serviceWorker.getRegistration('./'); const sub = reg && await reg.pushManager.getSubscription(); if (sub) await sub.unsubscribe(); } catch { /* ignore */ }
}
function b64uBytes(s) { const b = atob(s.replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(b, c => c.charCodeAt(0)); }
function b64uOf(buf) { return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }

/** The Settings row: "Notify when the app is closed". */
async function pushSettingRow(item) {
  if (!pushSupported()) return;
  const st = await pushState();
  const label = { on: 'On', off: 'Off', blocked: 'Blocked in browser settings' }[st];
  item('phone', 'Notify when the app is closed', label, async () => {
    try {
      if (st === 'on') { await disablePush(); toast('Closed-app notifications off'); }
      else { await enablePush(); toast("You'll get a notification when Claude needs you, even with the app closed"); }
    } catch (e) { toast(e.message, 'error'); }
    openSettings();
  });
}
/** Keeps the relay's copy of this phone's push address current (browsers rotate them now and then). */
async function refreshPush() {
  if (store.get('cr.push') !== '1' || !pushSupported() || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker.getRegistration('./');
    const sub = reg && await reg.pushManager.getSubscription();
    if (sub) await relayCall('POST', '/api/push', { endpoint: sub.endpoint }); else await enablePush();
  } catch { /* try again next start */ }
}

// ================================================================== file previews
/**
 * Preview a file Claude made (HTML, SVG, Markdown, images) without leaving the app. The computer
 * sends the bytes (POST /api/file, end-to-end encrypted over the relay) and the phone renders them:
 *  - images and SVG as <img> (an SVG in an <img> can't run scripts or load anything);
 *  - Markdown with the app's own safe renderer;
 *  - HTML in an iframe sandboxed with no permissions at all: no scripts, no forms, no popups, no
 *    navigation, an opaque origin (it can't see the app, its keys or your sessions), plus a CSP that
 *    blocks the network, so a page can't phone home. Relative images and stylesheets are fetched the
 *    same way and inlined.
 */
const pvCache = new Map();
async function fetchPreview(hostId, sessionId, p) {
  const key = `${hostId}|${sessionId}|${p}`;
  const hit = pvCache.get(key);
  if (hit && Date.now() - hit.at < 5000) return hit.v;
  const v = await hostApi(hostById(hostId), 'POST', '/api/file', { sessionId, path: p });
  pvCache.set(key, { v, at: Date.now() });
  if (pvCache.size > 40) pvCache.delete(pvCache.keys().next().value);
  return v;
}
function b64Text(b64) { return new TextDecoder().decode(b64uBytes(b64.replace(/\+/g, '-').replace(/\//g, '_'))); }
const dirOf = p => String(p).replace(/\\/g, '/').replace(/[^/]*$/, '');
/** A relative reference inside the previewed file, as a path the computer can resolve. Anything with a scheme stays out. */
function relRef(base, ref) {
  ref = String(ref || '').trim();
  if (!ref || /^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith('//') || ref.startsWith('#')) return null;
  return ref.startsWith('/') ? ref.split(/[?#]/)[0] : dirOf(base) + ref.split(/[?#]/)[0];
}

async function previewHtml(hostId, sessionId, file, html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const hadScripts = doc.querySelectorAll('script').length > 0;
  doc.querySelectorAll('script, iframe, frame, object, embed, base, meta[http-equiv], form').forEach(n => n.remove());
  for (const el of doc.querySelectorAll('*')) for (const a of [...el.attributes]) if (/^on/i.test(a.name) || /^\s*javascript:/i.test(a.value)) el.removeAttribute(a.name);
  // Links can't go anywhere: a sandboxed frame may still navigate itself, so take the targets away.
  for (const a of doc.querySelectorAll('a[href], area[href]')) { a.setAttribute('title', a.getAttribute('href')); a.removeAttribute('href'); }
  // Inline relative assets so the page looks right with the network blocked: at most 24 files and
  // 12 MB in all, three at a time, so a page full of big screenshots can't flood the connection.
  const refs = [
    ...[...doc.querySelectorAll('img[src]')].map(el => ({ el, ref: el.getAttribute('src'), css: false })),
    ...[...doc.querySelectorAll('link[rel~="stylesheet"][href]')].map(el => ({ el, ref: el.getAttribute('href'), css: true })),
  ];
  doc.querySelectorAll('link').forEach(l => { if (!refs.some(r => r.el === l)) l.remove(); });
  let files = 24, bytes = 12 * 1024 * 1024;
  const one = async ({ el, ref, css }) => {
    const p = relRef(file, ref);
    let r = null;
    if (p && files-- > 0 && bytes > 0) { try { r = await fetchPreview(hostId, sessionId, p); bytes -= r.size; if (bytes < 0) r = null; } catch { r = null; } }
    if (css) { if (r) { const st = doc.createElement('style'); st.textContent = b64Text(r.data); el.replaceWith(st); } else el.remove(); }
    else if (r) el.setAttribute('src', `data:${r.type};base64,${r.data}`);
    else el.removeAttribute('src');
  };
  for (let i = 0; i < refs.length; i += 3) await Promise.all(refs.slice(i, i + 3).map(one));
  const csp = doc.createElement('meta');
  csp.setAttribute('http-equiv', 'Content-Security-Policy');
  csp.setAttribute('content', "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; media-src data:");
  doc.head.prepend(csp);
  return { html: '<!doctype html>' + doc.documentElement.outerHTML, hadScripts };
}

async function openPreview(hostId, sessionId, p) {
  if (!hostId || !sessionId || !p) return;
  const name = p.split('/').pop();
  openSheet(b => {
    b.closest('.sheet-card').classList.add('tall');
    b.innerHTML = `<div class="pv-head"><span class="pv-ico">${icon('eye')}</span><div class="pv-t"><h2></h2><small class="pv-sub">Loading…</small></div><button class="code-btn pv-src" hidden aria-label="Show source">${icon('fileCode')}</button></div><div class="pv-note" hidden></div><div class="pv-body"></div>`;
    b.querySelector('h2').textContent = name;
  });
  const sheet = $('#sheet-body');
  const body = sheet.querySelector('.pv-body'), sub = sheet.querySelector('.pv-sub'), note = sheet.querySelector('.pv-note'), srcBtn = sheet.querySelector('.pv-src');
  let r;
  try { r = await fetchPreview(hostId, sessionId, p); }
  catch (e) { sub.textContent = ''; body.innerHTML = `<div class="pv-err">${icon('warnCircle')}<span></span></div>`; body.querySelector('span').textContent = e.message; return; }
  if (!sheet.isConnected || sheet.querySelector('.pv-body') !== body) return;   // the sheet moved on
  sub.textContent = `${r.rel} · ${r.size < 1024 ? r.size + ' B' : r.size < 1048576 ? Math.round(r.size / 1024) + ' KB' : (r.size / 1048576).toFixed(1) + ' MB'}`;
  const showSource = (text, lang) => { body.innerHTML = codeHtml(text, lang, { nums: true, title: r.name }); };
  if (r.type.startsWith('image/')) {
    const img = document.createElement('img'); img.className = 'pv-img'; img.alt = r.name;
    img.src = `data:${r.type};base64,${r.data}`;
    body.appendChild(img);
    if (r.type === 'image/svg+xml') { srcBtn.hidden = false; srcBtn.onclick = () => showSource(b64Text(r.data), 'xml'); }
  } else if (r.type === 'text/markdown') {
    const text = b64Text(r.data);
    body.innerHTML = `<div class="md pv-md">${md(text)}</div>`;
    // Links in this file are relative to it, not to the session's folder.
    body.querySelectorAll('[data-path]').forEach(n => { const p2 = relRef(r.path, n.dataset.path); if (p2) n.dataset.path = p2; else n.removeAttribute('data-path'); });
    srcBtn.hidden = false; srcBtn.onclick = () => showSource(text, 'markdown');
  } else if (r.type === 'text/html') {
    const text = b64Text(r.data);
    const out = await previewHtml(hostId, sessionId, r.path, text);
    const fr = document.createElement('iframe');
    fr.className = 'pv-frame';
    fr.setAttribute('sandbox', '');                 // no scripts, forms, popups, navigation; opaque origin
    fr.setAttribute('referrerpolicy', 'no-referrer');
    fr.setAttribute('title', 'Preview of ' + r.name);
    fr.srcdoc = out.html;
    body.appendChild(fr);
    if (out.hadScripts) { note.hidden = false; note.textContent = "Scripts are turned off in previews, so interactive parts of this page won't run. Open it on your computer for the full page."; }
    srcBtn.hidden = false; srcBtn.onclick = () => { note.hidden = true; showSource(text, 'html'); };
  } else showSource(b64Text(r.data), 'text');
}

/** Taps on file names in replies (`out/report.html`) and on Preview buttons. */
document.addEventListener('click', e => {
  const t = e.target.closest && e.target.closest('.pv-path, .flink[data-path], [data-preview]');
  if (!t) return;
  const p = t.dataset.preview || t.dataset.path;
  if (!p || !PREVIEW_EXT.test(p) || !S.hostId || !S.sid) return;
  e.preventDefault(); e.stopPropagation();
  openPreview(S.hostId, S.sid, p);
}, true);

/* Tetherline renderers: the conversation timeline, tool cards, code blocks and the diff viewer.
 * Loaded before app.js; uses its helpers (icon, esc, md, S, …) at call time. See docs/design.md. */
'use strict';

// ================================================================== code blocks
const WRAP_KEY = 'cr.codeWrap';
const LANG_NAMES = { js: 'JavaScript', json: 'JSON', python: 'Python', bash: 'Shell', c: 'C/C++', go: 'Go', rust: 'Rust', java: 'Java/Kotlin', ruby: 'Ruby', php: 'PHP', lua: 'Lua', sql: 'SQL', yaml: 'YAML', toml: 'TOML / INI', html: 'HTML / XML', css: 'CSS', dockerfile: 'Dockerfile', makefile: 'Makefile', cmake: 'CMake', proto: 'Protobuf', diff: 'Diff', markdown: 'Markdown' };
function langLabel(lang) {
  const r = window.Syntax && Syntax.resolve(lang);
  if (lang && /^(ts|tsx|typescript)$/i.test(lang)) return 'TypeScript';
  return (r && LANG_NAMES[r]) || (lang ? String(lang) : 'Text');
}

/** Splits highlighted HTML into lines, closing and reopening spans that cross a line break. */
function splitHtmlLines(html) {
  const lines = []; let cur = ''; const open = [];
  const re = /(<span[^>]*>)|(<\/span>)|([^<]+)/g; let m;
  while ((m = re.exec(html))) {
    if (m[1]) { open.push(m[1]); cur += m[1]; }
    else if (m[2]) { open.pop(); cur += m[2]; }
    else {
      const parts = m[3].split('\n');
      for (let i = 0; i < parts.length; i++) {
        if (i > 0) { cur += '</span>'.repeat(open.length); lines.push(cur); cur = open.join(''); }
        cur += parts[i];
      }
    }
  }
  lines.push(cur);
  return lines;
}

/**
 * A code block: language, wrap toggle and copy in a header; line numbers once it's longer than 3 lines.
 * `start` numbers the first line (Read results keep the file's own numbers); `nums` forces them.
 */
function codeHtml(raw, lang, opts = {}) {
  raw = String(raw == null ? '' : raw).replace(/\n$/, '');
  const lines = splitHtmlLines(window.Syntax ? Syntax.highlight(raw, lang) : esc(raw));
  const numbered = opts.nums !== undefined ? opts.nums : lines.length > 3;
  const start = opts.start || 1;
  const width = String(start + lines.length - 1).length;
  const body = lines.map((l, i) => `<span class="ln"${numbered ? ` data-n="${opts.numbers ? opts.numbers[i] : start + i}"` : ''}>${l || ' '}</span>`).join('');
  const wrap = store.get(WRAP_KEY) === '1';
  const head = opts.bare ? '' : `<div class="code-h"><span class="code-lang">${esc(opts.title || langLabel(lang))}</span><span class="grow"></span>` +
    `<button class="code-btn" data-wrap aria-label="Wrap lines" title="Wrap lines">${icon('wrap')}</button>` +
    `<button class="code-btn" data-copy aria-label="Copy" title="Copy">${icon('copy')}</button></div>`;
  return `<div class="code${wrap ? ' wrapped' : ''}${numbered ? ' numbered' : ''}" style="--lnw:${width}ch">${head}<pre><code>${body}</code></pre><textarea class="code-raw" hidden>${esc(raw)}</textarea></div>`;
}

document.addEventListener('click', e => {
  const t = e.target.closest && e.target.closest('[data-wrap], [data-copy], [data-fold], [data-split]');
  if (!t) return;
  if (t.hasAttribute('data-copy')) {
    const box = t.closest('.code');
    const raw = box && box.querySelector('.code-raw');
    copyText(raw ? raw.value : (box ? box.querySelector('code').textContent : ''));
    t.classList.add('done'); setTimeout(() => t.classList.remove('done'), 1200);
  } else if (t.hasAttribute('data-wrap')) {
    const on = !t.closest('.code').classList.contains('wrapped');
    store.set(WRAP_KEY, on ? '1' : '0');
    document.querySelectorAll('.code').forEach(c => c.classList.toggle('wrapped', on));
  } else if (t.hasAttribute('data-fold')) {
    t.closest('.fold').classList.add('open'); t.remove();
  } else if (t.hasAttribute('data-split')) {
    const dv = t.closest('.dv');
    const split = !dv.classList.contains('split');
    store.set('cr.diffSplit', split ? '1' : '0');
    if (split && !dv.querySelector('.dv-split')) dv.querySelector('.dv-body').insertAdjacentHTML('beforeend', diffSplitHtml(DIFFS.get(dv.dataset.diff)));
    dv.classList.toggle('split', split);
  }
});

/** Long output folds after `max` lines with a "Show all" button. */
function foldHtml(inner, lines, max = 14) {
  if (lines <= max) return inner;
  return `<div class="fold">${inner}<button class="fold-btn" data-fold>Show all ${lines} lines</button></div>`;
}

// ================================================================== diff viewer
const DIFFS = new Map(); let diffSeq = 0;
function lineDiff(A, B) {
  // Common prefix/suffix, then LCS on the middle (edits are small; cap the table size).
  let s = 0; while (s < A.length && s < B.length && A[s] === B[s]) s++;
  let ea = A.length, eb = B.length;
  while (ea > s && eb > s && A[ea - 1] === B[eb - 1]) { ea--; eb--; }
  const a = A.slice(s, ea), b = B.slice(s, eb), ops = [];
  for (let i = 0; i < s; i++) ops.push(['=', A[i], B[i]]);
  if (a.length * b.length > 4e6) { a.forEach(x => ops.push(['-', x])); b.forEach(x => ops.push(['+', x])); }
  else {
    const n = a.length, m = b.length, L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[i] === b[j]) { ops.push(['=', a[i], b[j]]); i++; j++; }
      else if (j < m && (i === n || L[i][j + 1] >= L[i + 1][j])) ops.push(['+', b[j++]]);
      else ops.push(['-', a[i++]]);
    }
  }
  for (let i = ea; i < A.length; i++) ops.push(['=', A[i], B[i - ea + eb]]);
  return ops;
}

/** Word-level emphasis for a changed line pair: returns [oldHtml, newHtml]. */
function wordDiff(x, y) {
  const tok = s => s.match(/\w+|\s+|[^\w\s]/g) || [];
  const a = tok(x), b = tok(y);
  if (a.length * b.length > 40000) return [esc(x), esc(y)];
  const n = a.length, m = b.length, L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  let i = 0, j = 0, o = '', p = '';
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { o += esc(a[i]); p += esc(b[j]); i++; j++; }
    else if (j < m && (i === n || L[i][j + 1] >= L[i + 1][j])) p += `<mark>${esc(b[j++])}</mark>`;
    else o += `<mark>${esc(a[i++])}</mark>`;
  }
  return [o, p];
}

/** Rows for a diff: { t: '='|'-'|'+'|'gap', o, n (line numbers), html }. Unchanged runs fold to 3 lines of context. */
function diffRows(file, oldText, newText) {
  const lang = window.Syntax ? Syntax.langForFile(file) : null;
  const hl = s => (window.Syntax && lang ? Syntax.highlight(s, lang) : esc(s));
  const A = oldText ? String(oldText).split('\n') : [], B = String(newText || '').split('\n');
  const ops = lineDiff(A, B);
  const rows = []; let o = 0, n = 0;
  for (let k = 0; k < ops.length; k++) {
    const [t] = ops[k];
    if (t === '=') { o++; n++; rows.push({ t, o, n, html: hl(ops[k][1]) }); continue; }
    // A change block: pair removed and added lines for word-level emphasis.
    const dels = [], adds = [];
    while (k < ops.length && ops[k][0] !== '=') { (ops[k][0] === '-' ? dels : adds).push(ops[k][1]); k++; }
    k--;
    const pairs = Math.min(dels.length, adds.length);
    const delRows = dels.map((x, i) => ({ t: '-', o: ++o, html: i < pairs ? null : hl(x), raw: x }));
    const addRows = adds.map((x, i) => ({ t: '+', n: ++n, html: i < pairs ? null : hl(x), raw: x }));
    for (let i = 0; i < pairs; i++) { const [x, y] = wordDiff(dels[i], adds[i]); delRows[i].html = x; addRows[i].html = y; delRows[i].pair = addRows[i]; }
    rows.push(...delRows, ...addRows);
  }
  // Fold long unchanged runs.
  const out = []; const CTX = 3;
  for (let i = 0; i < rows.length;) {
    if (rows[i].t !== '=') { out.push(rows[i++]); continue; }
    let j = i; while (j < rows.length && rows[j].t === '=') j++;
    const run = rows.slice(i, j), head = i === 0 ? 0 : CTX, tail = j === rows.length ? 0 : CTX;
    if (run.length > head + tail + 2) { out.push(...run.slice(0, head)); out.push({ t: 'gap', count: run.length - head - tail }); out.push(...run.slice(run.length - tail)); }
    else out.push(...run);
    i = j;
  }
  return out;
}

function diffHtml(file, oldText, newText, opts = {}) {
  const rows = diffRows(file, oldText, newText);
  const add = rows.filter(r => r.t === '+').length, del = rows.filter(r => r.t === '-').length;
  const id = 'd' + (++diffSeq);
  DIFFS.set(id, rows); if (DIFFS.size > 400) DIFFS.delete(DIFFS.keys().next().value);
  const split = store.get('cr.diffSplit') === '1';
  const unified = rows.map(r => r.t === 'gap'
    ? `<div class="dl gap"><span class="g"></span><span class="g"></span><span class="c">⋯ ${r.count} unchanged line${r.count === 1 ? '' : 's'}</span></div>`
    : `<div class="dl ${r.t === '+' ? 'add' : r.t === '-' ? 'del' : ''}"><span class="g">${r.t === '+' ? '' : r.o || ''}</span><span class="g">${r.t === '-' ? '' : r.n || ''}</span><span class="c"><i class="sg">${r.t === '=' ? ' ' : r.t === '+' ? '+' : '−'}</i>${r.html || ' '}</span></div>`).join('');
  const head = opts.bare ? '' : `<div class="dv-h">${icon(oldText ? 'fileDiff' : 'filePlus')}<span class="dv-file" title="${esc(file || '')}">${esc(short(file || '') || 'change')}</span><span class="dv-stat">${add ? `<i class="a">+${add}</i>` : ''}${del ? `<i class="d">−${del}</i>` : ''}</span><button class="code-btn" data-split title="Side by side" aria-label="Side by side">${icon('split')}</button></div>`;
  return `<div class="dv${split ? ' split' : ''}" data-diff="${id}">${head}<div class="dv-body"><div class="dv-uni">${unified}</div>${split ? diffSplitHtml(rows) : ''}</div></div>`;
}

function diffSplitHtml(rows) {
  if (!rows) return '';
  const L = [], R = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.t === '=') { L.push(r); R.push(r); }
    else if (r.t === 'gap') { L.push(r); R.push(r); }
    else {
      const dels = [], adds = [];
      while (i < rows.length && (rows[i].t === '-' || rows[i].t === '+')) { (rows[i].t === '-' ? dels : adds).push(rows[i]); i++; }
      i--;
      for (let k = 0; k < Math.max(dels.length, adds.length); k++) { L.push(dels[k] || { t: 'pad' }); R.push(adds[k] || { t: 'pad' }); }
    }
  }
  const side = (list, which) => list.map(r => r.t === 'gap' ? `<div class="dl gap"><span class="g"></span><span class="c">⋯ ${r.count}</span></div>`
    : r.t === 'pad' ? '<div class="dl pad"><span class="g"></span><span class="c"> </span></div>'
      : `<div class="dl ${r.t === '+' ? 'add' : r.t === '-' ? 'del' : ''}"><span class="g">${which === 'L' ? r.o || '' : r.n || ''}</span><span class="c">${r.html || ' '}</span></div>`).join('');
  return `<div class="dv-split"><div class="dv-side">${side(L, 'L')}</div><div class="dv-side">${side(R, 'R')}</div></div>`;
}

// ================================================================== timeline steps
/** Makes http(s) links in already-escaped text tappable (tool output, inputs). Nothing else becomes a link. */
function linkify(escaped) {
  return String(escaped).replace(/https?:\/\/(?:(?!&quot;|&#39;|&lt;|&gt;)[^\s<>"'])+/g, m => {
    const url = trimUrl(m);
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>${m.slice(url.length)}`;
  });
}
/** A file the phone can preview (see features.js openPreview). */
function previewBtn(p, label = 'Preview') {
  return p && PREVIEW_EXT.test(p) ? `<button class="pv-btn" data-preview="${esc(p)}">${icon('eye')}<span>${esc(label)}</span></button>` : '';
}

const TOOL_ICONS = { Bash: 'terminal', BashOutput: 'terminal', KillShell: 'terminal', KillBash: 'terminal', PowerShell: 'terminal', Read: 'file', Write: 'filePlus', Edit: 'fileDiff', MultiEdit: 'fileDiff', NotebookEdit: 'fileDiff', Grep: 'search', Glob: 'folder', WebFetch: 'globe', WebSearch: 'globe', TodoWrite: 'todo', Agent: 'bot', Task: 'bot', Skill: 'sparkle', SendMessage: 'message', ExitPlanMode: 'plan', EnterPlanMode: 'plan', AskUserQuestion: 'message', Workflow: 'tree', Monitor: 'eye', ToolSearch: 'search', Artifact: 'sparkle' };
/** Each kind of step has its own hue (docs/design.md): shell orange, reading sky, edits green, web teal, agents violet, MCP pink. */
function toolCat(name) {
  if (/^mcp__/.test(name)) return 'mcp';
  if (/^(Bash|BashOutput|KillShell|KillBash|PowerShell|Monitor)$/.test(name)) return 'shell';
  if (/^(Read|Grep|Glob|LS|NotebookRead|ToolSearch)$/.test(name)) return 'read';
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name)) return 'edit';
  if (/^(WebFetch|WebSearch)$/.test(name)) return 'web';
  if (/^(Agent|Task|SendMessage|Workflow|TaskStop)$/.test(name)) return 'agent';
  if (/^(TodoWrite|ExitPlanMode|EnterPlanMode)$/.test(name)) return 'plan';
  if (name === 'Skill') return 'skill';
  if (name === 'Artifact') return 'artifact';
  return 'other';
}
function toolIcon(name) { return /^mcp__/.test(name) ? 'plug' : TOOL_ICONS[name] || 'zap'; }

/** A step on the timeline rail: node (icon in a status ring), title row, optional expandable body. */
function stepEl(kind, iconName, expandable) {
  const el = document.createElement(expandable ? 'details' : 'div');
  el.className = 'step ' + kind;
  el.innerHTML = `${expandable ? '<summary class="st-h">' : '<div class="st-h">'}<span class="node">${icon(iconName)}</span><span class="tn"></span><span class="ta"></span><span class="meta"></span>${expandable ? `<span class="chev">${icon('chevron')}</span></summary>` : '</div>'}<div class="tb"></div>`;
  return el;
}

function toolNode(b) {
  if (b.name === 'Agent' || b.name === 'Task') return agentCard(b);
  if (b.name === 'Workflow') {
    const el = stepEl('tool workflow run', 'tree', true);
    el.dataset.tool = b.id; el.dataset.name = b.name; el.dataset.cat = 'agent';
    el.querySelector('.tn').textContent = 'Workflow';
    const i = b.input || {};
    const ta = el.querySelector('.ta'); ta.classList.add('plain');
    ta.textContent = i.name || (i.script ? (/name:\s*['"]([^'"]+)/.exec(i.script) || [])[1] : '') || 'Orchestrating agents';
    el.querySelector('.tb').innerHTML = '<div class="wf-live"></div>';
    el.open = true;
    paintWorkflowStep(el);
    return el;
  }
  const el = stepEl('tool run', toolIcon(b.name), true);
  el.dataset.tool = b.id; el.dataset.name = b.name; el.dataset.cat = toolCat(b.name);
  // Remember each call's file, so its result (e.g. a Read) can be highlighted by language.
  S.toolInputs = S.toolInputs || new Map();
  if (b.input && (b.input.file_path || b.input.notebook_path)) S.toolInputs.set(b.id, b.input.file_path || b.input.notebook_path);
  el.querySelector('.tn').textContent = prettyTool(b.name);
  const ta = el.querySelector('.ta');
  ta.textContent = toolSummary(b.name, b.input) || '';
  if ((b.name === 'Bash' && b.input && b.input.description) || b.name === 'TodoWrite' || b.name === 'ExitPlanMode') ta.classList.add('plain');
  const delta = editDelta(b.name, b.input);
  if (delta) el.querySelector('.meta').innerHTML = `${delta.add ? `<i class="a">+${delta.add}</i>` : ''}${delta.del ? `<i class="d">−${delta.del}</i>` : ''}`;
  if (b.name === 'Artifact' && (!b.input || ((!b.input.action || b.input.action === 'publish') && !b.input.asset))) {
    // A page Claude published: a card with its title and buttons, not the raw tool input.
    const i = b.input || {};
    const title = i.title || (i.file_path ? i.file_path.split('/').pop() : 'Artifact');
    ta.classList.add('plain'); ta.textContent = title;
    el.querySelector('.tb').innerHTML = `<div class="art-card"><div class="art-h"><span class="art-ico">${icon('sparkle')}</span><div><b></b><small></small></div></div><div class="art-actions"><a class="pv-btn art-open" target="_blank" rel="noopener noreferrer" hidden>${icon('external')}<span>Open</span></a>${previewBtn(i.file_path, 'Preview here')}</div></div>`;
    el.querySelector('.art-h b').textContent = title;
    el.querySelector('.art-h small').textContent = i.description || (i.url ? 'Updated' : 'Published page');
    if (i.url && /^https:\/\//.test(i.url)) { const a = el.querySelector('.art-open'); a.href = i.url; a.hidden = false; }
    el.open = true;
  } else {
    el.querySelector('.tb').appendChild(toolInputView(b.name, b.input));
    const fp = b.input && b.input.file_path;
    if (/^(Write|Edit|MultiEdit)$/.test(b.name) && fp && PREVIEW_EXT.test(fp)) el.querySelector('.tb').insertAdjacentHTML('afterbegin', `<div class="pv-row">${previewBtn(fp)}</div>`);
  }
  if (b.name === 'TodoWrite') el.open = true;
  const r = S.toolResults.get(b.id);
  if (r) fillToolResult(el, r);
  return el;
}

function fillToolResult(node, r) {
  if (node.classList.contains('agent-card')) { paintAgentCard(node); return; }
  node.classList.remove('run');
  node.classList.add(r.isError ? 'err' : 'ok');
  const name = node.dataset.name || '';
  const body = node.querySelector('.tb');
  body.querySelectorAll('.result').forEach(n => n.remove());
  if (r.images && r.images.length) {
    const box = document.createElement('div'); box.className = 'tool-imgs result';
    for (const im of r.images) box.appendChild(imageEl(im.ref));
    body.appendChild(box);
    node.open = true;   // images are worth seeing right away, like in VS Code
  }
  const text = r.text || '';
  const meta = node.querySelector('.meta');
  const art = body.querySelector('.art-card');
  if (art) {
    // The published page's own link (claude.ai/…/artifact/…), not whatever other link the result mentions.
    const url = (/https:\/\/claude\.ai\/(?:code\/)?artifact\/[\w-]+/.exec(text) || /https:\/\/[^\s"'<>)]+\/artifact\/[\w-]+/.exec(text) || [])[0];
    const a = art.querySelector('.art-open');
    if (url && !r.isError) { a.href = url.replace(/[.,;]+$/, ''); a.hidden = false; }
    if (r.isError) { const n = document.createElement('div'); n.className = 'tnote result err'; n.textContent = text.split('\n')[0]; body.appendChild(n); }
    return;
  }
  const exit = /^Exit code (\d+)/m.exec(text);
  if (exit && exit[1] !== '0' && !meta.textContent) meta.innerHTML = `<i class="d">exit ${exit[1]}</i>`;
  if (!text.trim()) return;
  const io = body.querySelector('.io');
  if (io) {
    const lines = text.split('\n').length;
    const row = document.createElement('div'); row.className = 'io-row io-out result' + (r.isError ? ' err' : '');
    row.innerHTML = `<span class="io-l">OUT</span>${foldHtml(`<pre>${linkify(esc(text))}</pre>`, lines)}`;
    io.appendChild(row);
    return;
  }
  const wrap = document.createElement('div'); wrap.className = 'result';
  if (name === 'Read' && !r.isError) {
    // Claude's Read output is `cat -n` style: "  12→code". Keep the file's own line numbers.
    const rows = text.split('\n'), nums = [], code = [];
    for (const l of rows) { const m = /^\s*(\d+)[→\t](.*)$/.exec(l); if (m) { nums.push(+m[1]); code.push(m[2]); } }
    if (code.length && code.length >= rows.filter(Boolean).length - 2) {
      const file = (S.toolInputs && S.toolInputs.get(node.dataset.tool)) || '';
      if (!meta.textContent) meta.textContent = nums.length > 1 ? `L${nums[0]}–${nums[nums.length - 1]}` : `${code.length} line`;
      wrap.innerHTML = foldHtml(codeHtml(code.join('\n'), Syntax.langForFile(file) || 'text', { numbers: nums, nums: true, title: short(file) }), code.length, 24);
      body.appendChild(wrap); return;
    }
  }
  if ((name === 'Edit' || name === 'Write' || name === 'MultiEdit') && !r.isError) {
    const note = document.createElement('div'); note.className = 'tnote result'; note.textContent = text.split('\n')[0].replace(/^The file .*? has been /, 'File ');
    body.appendChild(note); return;
  }
  if (name === 'Grep' || name === 'Glob') {
    const lines = text.split('\n').filter(Boolean);
    if (!meta.textContent) meta.textContent = `${lines.length} result${lines.length === 1 ? '' : 's'}`;
    wrap.innerHTML = foldHtml(`<div class="hits">${lines.map(l => { const m = /^([^:\n]+?)(:\d+)?(:.*)?$/.exec(l); return `<div><b>${esc(short(m ? m[1] : l))}</b>${m && m[2] ? `<span class="ln-no">${esc(m[2])}</span>` : ''}${m && m[3] ? `<span>${esc(m[3])}</span>` : ''}</div>`; }).join('')}</div>`, lines.length, 16);
    body.appendChild(wrap); return;
  }
  if (name === 'WebFetch' || name === 'WebSearch' || name === 'Skill' || /^mcp__/.test(name)) {
    wrap.innerHTML = foldHtml(`<div class="md small">${md(text)}</div>`, text.split('\n').length, 18);
    body.appendChild(wrap); return;
  }
  wrap.innerHTML = foldHtml(`<pre class="out${r.isError ? ' err' : ''}">${linkify(esc(text))}</pre>`, text.split('\n').length);
  body.appendChild(wrap);
}

/** Lines added/removed by an edit, for the step's meta (VS Code shows "Added 10 lines"). */
function editDelta(name, i) {
  i = i || {};
  if (name !== 'Edit' && name !== 'MultiEdit' && name !== 'Write') return null;
  const edits = name === 'MultiEdit' ? (i.edits || []) : name === 'Edit' ? [i] : [{ old_string: '', new_string: i.content || '' }];
  let add = 0, del = 0;
  for (const e of edits) {
    for (const r of lineDiff(e.old_string ? String(e.old_string).split('\n') : [], String(e.new_string || '').split('\n'))) { if (r[0] === '+') add++; else if (r[0] === '-') del++; }
  }
  return { add, del };
}

function toolInputView(name, i) {
  i = i || {};
  const wrap = document.createElement('div');
  if (name === 'Bash' || name === 'BashOutput' || name === 'PowerShell') {
    wrap.innerHTML = `<div class="io"><div class="io-row"><span class="io-l">IN</span><pre>${Syntax.highlight(i.command || i.bash_id || '', 'bash')}</pre></div></div>`;
    return wrap;
  }
  if (name === 'Edit') { wrap.innerHTML = diffHtml(i.file_path, i.old_string, i.new_string); return wrap; }
  if (name === 'MultiEdit') { wrap.innerHTML = (i.edits || []).map(ed => diffHtml(i.file_path, ed.old_string, ed.new_string)).join(''); return wrap; }
  if (name === 'Write') { wrap.innerHTML = diffHtml(i.file_path, '', i.content || ''); return wrap; }
  if (name === 'Read') {
    wrap.className = 'kv-list';
    wrap.innerHTML = `<div><span>File</span><code>${esc(i.file_path || '')}</code></div>${i.offset ? `<div><span>From line</span><code>${esc(String(i.offset))}</code></div>` : ''}${i.limit ? `<div><span>Lines</span><code>${esc(String(i.limit))}</code></div>` : ''}`;
    return wrap;
  }
  if (name === 'TodoWrite') {
    const todos = i.todos || [], done = todos.filter(t => t.status === 'completed').length;
    wrap.innerHTML = `<div class="todo-card"><div class="todo-bar"><i style="width:${todos.length ? Math.round(done / todos.length * 100) : 0}%"></i></div><ul class="todos">${todos.map(t => `<li class="${esc(t.status || '')}">${icon(t.status === 'completed' ? 'ok' : t.status === 'in_progress' ? 'spinner' : 'hourglass')}<span>${esc(t.status === 'in_progress' ? t.activeForm || t.content || '' : t.content || t.activeForm || '')}</span></li>`).join('')}</ul></div>`;
    return wrap;
  }
  if (name === 'ExitPlanMode' && i.plan) { wrap.className = 'md plan-body'; wrap.innerHTML = md(i.plan); return wrap; }
  if (name === 'Grep' || name === 'Glob' || name === 'WebSearch' || name === 'WebFetch') {
    wrap.className = 'kv-list';
    const rows = Object.entries(i).filter(([, v]) => v !== undefined && v !== '' && typeof v !== 'object');
    wrap.innerHTML = rows.map(([k, v]) => `<div><span>${esc(k.replace(/_/g, ' '))}</span><code>${linkify(esc(String(v)))}</code></div>`).join('');
    return wrap;
  }
  // Anything else: readable key/value rows; nested values as highlighted JSON.
  const entries = Object.entries(i);
  if (entries.length && entries.every(([, v]) => v == null || typeof v !== 'object') && entries.length <= 8) {
    wrap.className = 'kv-list';
    wrap.innerHTML = entries.map(([k, v]) => `<div><span>${esc(k.replace(/_/g, ' '))}</span><code>${linkify(esc(String(v)))}</code></div>`).join('');
    return wrap;
  }
  wrap.innerHTML = codeHtml(JSON.stringify(i, null, 2), 'json', { nums: false, title: 'Input' });
  return wrap;
}

// ================================================================== agent map (tree)
const isAgentTask = a => !a.taskType || a.taskType === 'agent' || a.taskType === 'local_agent' || !!a.subagentType;
const isWorkflowTask = a => a.taskType === 'local_workflow';

/** Agents and workflows as a tree: orchestrator → workflows / agents → subagents. */
function agentTree(list) {
  const nodes = list.filter(a => isAgentTask(a) || isWorkflowTask(a));
  const byKey = new Map();
  for (const a of nodes) { byKey.set(a.id, a); if (a.agentId) byKey.set(a.agentId, a); if (a.toolUseId) byKey.set(a.toolUseId, a); }
  const kids = new Map(), roots = [];
  const wfByName = new Map(nodes.filter(isWorkflowTask).map(w => [w.workflow || w.description, w]));
  const parent = new Map();
  for (const a of nodes) {
    let p = a.parentTaskId ? byKey.get(a.parentTaskId) : null;
    if (!p && a.workflow && !isWorkflowTask(a)) p = wfByName.get(a.workflow) || null;
    if (p && p !== a) parent.set(a, p);
  }
  // Parent links come from the CLI's ids: a loop (A under B under A) would never end, so it is cut.
  // Only a node that is itself on the loop loses its parent; one that merely points into a loop keeps it.
  const loops = a => { const seen = new Set(); for (let p = parent.get(a); p && !seen.has(p); p = parent.get(p)) { if (p === a) return true; seen.add(p); } return false; };
  for (const a of nodes) if (parent.has(a) && loops(a)) parent.delete(a);
  for (const a of nodes) {
    const p = parent.get(a);
    if (p) { if (!kids.has(p)) kids.set(p, []); kids.get(p).push(a); } else roots.push(a);
  }
  return { roots, kids, count: nodes.length };
}

function agentNodeHtml(a, kids, depth) {
  const wf = isWorkflowTask(a);
  const children = kids.get(a) || [];
  const done = children.filter(c => c.status === 'completed').length;
  const st = a.status === 'running' ? 'run' : a.status === 'completed' ? 'ok' : a.status === 'pending' ? '' : 'err';
  const sub = wf ? [children.length ? `${done} of ${children.length} agents done` : 'workflow', a.status === 'running' ? 'running' : null].filter(Boolean).join(' · ')
    : [a.subagentType || (a.taskType === 'local_agent' ? 'subagent' : 'agent'), a.model ? modelName(a.model) : null, a.background ? 'background' : null].filter(Boolean).join(' · ');
  const dur = a.usage && a.usage.duration_ms ? fmtDur(a.usage.duration_ms) : a.endedAt && a.startedAt ? fmtDur(a.endedAt - a.startedAt) : a.status === 'running' && a.startedAt ? fmtDur(Date.now() - a.startedAt) : '';
  const tok = a.usage && a.usage.total_tokens ? fmtTok(a.usage.total_tokens) + ' tok' : '';
  const key = a.toolUseId || a.id;
  const card = `<button class="an ${st}${wf ? ' wf' : ''}" data-agent-key="${esc(key)}"><span class="node">${icon(wf ? 'tree' : 'bot')}</span><span class="an-main"><b>${esc(a.description || (wf ? 'Workflow' : 'Agent'))}</b>${a.activity ? `<span class="an-act">${esc(a.activity)}</span>` : ''}<small>${esc([sub, dur, tok].filter(Boolean).join(' · '))}</small></span>${wf ? '' : icon('chevron', 'an-chev')}</button>`;
  const sub2 = children.length ? `<ul class="tree">${children.sort((x, y) => (x.startedAt || 0) - (y.startedAt || 0)).map(c => `<li>${agentNodeHtml(c, kids, depth + 1)}</li>`).join('')}</ul>` : '';
  return card + sub2;
}

/** The whole map: the session's main agent at the root. */
function agentMapHtml(list, session) {
  const { roots, kids, count } = agentTree(list);
  const running = list.filter(a => isAgentTask(a) && a.status === 'running').length;
  const root = `<div class="an root ${session.state === 'running' ? 'run' : 'ok'}"><span class="node">${icon('sparkle')}</span><span class="an-main"><b>${esc(cleanTitle(session.title) || 'Main agent')}</b><small>${esc([session.model ? modelName(session.model) : null, 'orchestrator', running ? `${running} working` : null].filter(Boolean).join(' · '))}</small></span></div>`;
  if (!count) return `<div class="amap">${root}<p class="sub amap-empty">No agents in this part of the conversation yet. They appear here as Claude starts them.</p></div>`;
  // What's running first, then the newest (like the graph); inside a workflow, start order.
  const rank = a => (a.status === 'running' ? 1e15 : 0) + (a.lastActive || a.endedAt || a.startedAt || 0);
  return `<div class="amap">${root}<ul class="tree">${roots.sort((x, y) => rank(y) - rank(x)).map(a => `<li>${agentNodeHtml(a, kids, 1)}</li>`).join('')}</ul></div>`;
}

document.addEventListener('click', e => {
  const n = e.target.closest && e.target.closest('.an[data-agent-key]:not(.wf)');
  if (n) openAgent(n.dataset.agentKey);
});

/** A Workflow tool call shows its live agent tree inline. */
function paintWorkflowStep(el) {
  const list = S.agents || [];
  const wf = list.find(a => isWorkflowTask(a) && (a.toolUseId === el.dataset.tool));
  const box = el.querySelector('.wf-live');
  if (!box) return;
  if (!wf) { box.innerHTML = '<p class="sub">The workflow\'s agents appear here as it runs.</p>'; return; }
  const { kids } = agentTree(list);
  const children = kids.get(wf) || [];
  const done = children.filter(c => c.status === 'completed').length;
  el.querySelector('.meta').textContent = children.length ? `${done}/${children.length}` : '';
  el.classList.toggle('run', wf.status === 'running'); el.classList.toggle('ok', wf.status === 'completed'); el.classList.toggle('err', wf.status === 'failed');
  box.innerHTML = children.length ? `<ul class="tree flat">${children.map(c => `<li>${agentNodeHtml(c, kids, 1)}</li>`).join('')}</ul>` : '<p class="sub">Starting agents…</p>';
}

// ================================================================== agent map: graph view
const NODE_W = 236, NODE_H = 62, GAP_X = 44, GAP_Y = 12, PAD = 20, GRAPH_MAX = 24;
const svgEsc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clip = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

/** Left-to-right tidy tree: depth → x, leaves stack vertically (phones scroll down, not sideways). */
function layoutGraph(list, session) {
  const { roots, kids } = agentTree(list);
  const tasks = list.filter(a => !isAgentTask(a) && !isWorkflowTask(a));
  const root = { root: true, description: cleanTitle(session.title) || 'Main agent', status: session.state === 'running' ? 'running' : 'completed', model: session.model };
  // A long session can have hundreds of agents: draw what's running plus the most recent, up to
  // GRAPH_MAX boxes, and sum up the rest in one node (the list view and "Show earlier" have them all).
  const size = n => 1 + (kids.get(n) || []).reduce((t, c) => t + size(c), 0);
  const recent = a => (a.status === 'running' ? 1e15 : 0) + (a.lastActive || a.endedAt || a.startedAt || 0);
  let top = [...roots, ...tasks].sort((a, b) => recent(b) - recent(a)), budget = GRAPH_MAX, hidden = 0;
  const shown = [];
  for (const a of top) { const n = size(a); if (budget - n >= 0 || a.status === 'running') { shown.push(a); budget -= n; } else hidden += n; }
  if (hidden) shown.push({ isMore: true, description: `${hidden} more earlier`, status: 'completed', startedAt: -1 });
  const children = new Map([[root, shown]]);
  for (const [k, v] of kids) children.set(k, v);
  const nodes = [], edges = [];
  let leafY = 0;
  const place = (n, depth) => {
    // The orchestrator's column lists what's running first, then the newest; deeper levels keep start order.
    const ch = (children.get(n) || []).slice().sort((a, b) => (a.isMore ? 1 : 0) - (b.isMore ? 1 : 0) || (n.root ? recent(b) - recent(a) : (a.startedAt || 0) - (b.startedAt || 0)));
    const node = { n, x: PAD + depth * (NODE_W + GAP_X), y: 0, depth };
    nodes.push(node);
    if (!ch.length) { node.y = PAD + leafY; leafY += NODE_H + GAP_Y; }
    else {
      const placed = ch.map(c => place(c, depth + 1));
      // The root sits level with its first (most active) child, so the map opens on the work happening now.
      node.y = n.root ? placed[0].y : (placed[0].y + placed[placed.length - 1].y) / 2;
      for (const c of placed) edges.push({ from: node, to: c });
    }
    return node;
  };
  place(root, 0);
  const width = Math.max(...nodes.map(n => n.x + NODE_W)) + PAD;
  const height = Math.max(PAD * 2 + NODE_H, leafY + PAD);
  return { nodes, edges, width, height };
}

function nodeKind(a) {
  if (a.isMore) return { icon: 'history', hue: 'dim', sub: 'Open the list to see them' };
  if (a.root) return { icon: 'sparkle', hue: 'gold', sub: [a.model ? modelName(a.model) : null, 'orchestrator'].filter(Boolean).join(' · ') };
  if (isWorkflowTask(a)) return { icon: 'tree', hue: 'blue', sub: 'workflow' };
  if (!isAgentTask(a)) return { icon: a.taskType === 'local_bash' ? 'terminal' : 'eye', hue: 'orange', sub: TASK_TYPES[a.taskType] || a.taskType || 'task' };
  return { icon: 'bot', hue: 'violet', sub: [a.subagentType || 'agent', a.model ? modelName(a.model) : null].filter(Boolean).join(' · ') };
}

function agentGraphSvg(list, session) {
  const { nodes, edges, width, height } = layoutGraph(list, session);
  const stOf = a => a.status === 'running' ? 'run' : a.status === 'completed' ? 'ok' : (a.status === 'failed' || a.status === 'killed') ? 'err' : 'idle';
  const path = (a, b) => { const x1 = a.x + NODE_W, y1 = a.y + NODE_H / 2, x2 = b.x, y2 = b.y + NODE_H / 2, m = (x1 + x2) / 2; return `M${x1},${y1} C${m},${y1} ${m},${y2} ${x2},${y2}`; };
  const edgeSvg = edges.map(e => { const st = stOf(e.to.n); return `<path class="ge ${st}" d="${path(e.from, e.to)}"/>`; }).join('');
  const nodeSvg = nodes.map(g => {
    const a = g.n, k = nodeKind(a), st = a.root ? (a.status === 'running' ? 'run' : 'ok') : stOf(a);
    const dur = a.usage && a.usage.duration_ms ? fmtDur(a.usage.duration_ms) : a.endedAt && a.startedAt ? fmtDur(a.endedAt - a.startedAt) : a.status === 'running' && a.startedAt ? fmtDur(Date.now() - a.startedAt) : '';
    const tok = a.usage && a.usage.total_tokens ? fmtTok(a.usage.total_tokens) : '';
    const key = a.root ? '' : a.isMore ? '__more' : (a.toolUseId || a.id);
    return `<g class="gn ${st}${a.root ? ' root' : ''}" style="--hue:var(--c-${k.hue})" transform="translate(${g.x},${g.y})"${key ? ` data-key="${svgEsc(key)}" data-task="${isAgentTask(a) || isWorkflowTask(a) ? '' : '1'}" tabindex="0" role="button"` : ''}>
      <rect class="gn-bg" width="${NODE_W}" height="${NODE_H}" rx="14"/>
      <rect class="gn-bar" x="0" y="10" width="3.5" height="${NODE_H - 20}" rx="2"/>
      <circle class="gn-ic" cx="27" cy="${NODE_H / 2}" r="15"/>
      <g transform="translate(19,${NODE_H / 2 - 8}) scale(.6667)" class="gn-icon">${ICON_PATHS[k.icon] || ''}</g>
      <text class="gn-t" x="50" y="26">${svgEsc(clip(a.description || 'Agent', 29))}</text>
      <text class="gn-s${a.activity ? ' act' : ''}" x="50" y="44">${svgEsc(clip(a.activity || [k.sub, dur, tok].filter(Boolean).join(' · '), 36))}</text>
      ${st === 'run' ? `<circle class="gn-live" cx="${NODE_W - 13}" cy="13" r="4"/>` : st === 'err' ? `<circle class="gn-bad" cx="${NODE_W - 13}" cy="13" r="4"/>` : ''}
    </g>`;
  }).join('');
  const rootY = (nodes[0] || {}).y || 0;
  return { rootY, svg: `<svg class="agraph" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" style="width:${width}px;height:${height}px" xmlns="http://www.w3.org/2000/svg"><g class="ge-layer">${edgeSvg}</g><g>${nodeSvg}</g></svg>`, width, height };
}

/** The map with pan / pinch / wheel zoom, fit and zoom buttons. */
function agentGraphEl(list, session) {
  const { svg, width, height, rootY } = agentGraphSvg(list, session);
  const layoutRootY = rootY;
  const wrap = document.createElement('div'); wrap.className = 'graph';
  wrap.innerHTML = `<div class="graph-stage">${svg}</div><div class="graph-tools"><button class="code-btn" data-z="in" aria-label="Zoom in">${icon('plus')}</button><button class="code-btn" data-z="out" aria-label="Zoom out"><svg class="ico" viewBox="0 0 24 24"><path d="M5 12h14"/></svg></button><button class="code-btn" data-z="fit" aria-label="Fit">${icon('split')}</button></div>`;
  const stage = wrap.querySelector('.graph-stage'), el = wrap.querySelector('svg');
  let s = 1, tx = 0, ty = 0;
  // Pan and zoom move the viewBox, not a CSS transform: the vectors are redrawn at every zoom, so text stays sharp.
  el.style.width = '100%'; el.style.height = '100%';
  const apply = () => {
    const W = stage.clientWidth || 340, H = stage.clientHeight || 420;
    el.setAttribute('viewBox', `${(-tx / s).toFixed(2)} ${(-ty / s).toFixed(2)} ${(W / s).toFixed(2)} ${(H / s).toFixed(2)}`);
  };
  // Fit as soon as the map has a real size (also when it was opened in the background or with the screen off).
  let fitted = false;
  if (window.ResizeObserver) new ResizeObserver(() => { if (!fitted && stage.clientWidth) fit(); else apply(); }).observe(stage);
  // Fit the whole map when it stays readable; otherwise keep text legible (>= 0.72) and start at the orchestrator.
  const fit = () => {
    if (wrap.clientWidth) fitted = true;
    const W = wrap.clientWidth || 340, H = wrap.clientHeight || 420;
    const whole = Math.min(1, W / width, H / height);
    s = Math.max(whole, .8);   // never smaller than readable
    if (s === whole) { tx = (W - width * s) / 2; ty = (H - height * s) / 2; }
    else {
      // Start at the top, where the orchestrator and its running agents are. On a narrow phone keep the
      // agents' column whole and let the orchestrator (its title is in the header) slide off to the left.
      const col1Right = (PAD + NODE_W + GAP_X + NODE_W) * s;
      tx = col1Right + 8 > W ? W - 8 - col1Right : 8;
      ty = Math.min(8, Math.max(H - height * s - 8, 8 - (layoutRootY - PAD) * s));
    }
    apply();
  };
  const zoomAt = (f, cx, cy) => { const ns = Math.min(2.5, Math.max(.25, s * f)); tx = cx - (cx - tx) * (ns / s); ty = cy - (cy - ty) * (ns / s); s = ns; apply(); };
  wrap.querySelector('.graph-tools').onclick = e => { const b = e.target.closest('[data-z]'); if (!b) return; const r = wrap.getBoundingClientRect(); if (b.dataset.z === 'fit') fit(); else zoomAt(b.dataset.z === 'in' ? 1.25 : .8, r.width / 2, r.height / 2); };
  // Pointer pan & pinch
  // A tap is a touch that ends close to where it started (fingers jitter a few pixels), quickly.
  const pts = new Map(); let last = null, moved = 0, start = null;
  stage.addEventListener('pointerdown', e => {
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { stage.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    if (pts.size === 1) { moved = 0; start = { x: e.clientX, y: e.clientY, t: Date.now() }; } else moved = 99;
    last = null;
  });
  stage.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return;
    const prev = pts.get(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) { tx += e.clientX - prev.x; ty += e.clientY - prev.y; if (start) moved = Math.max(moved, Math.hypot(e.clientX - start.x, e.clientY - start.y)); apply(); }
    else if (pts.size === 2) {
      const [a, b] = [...pts.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y);
      const r = wrap.getBoundingClientRect();
      if (last) zoomAt(d / last, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
      last = d; moved += 10;
    }
  });
  const up = e => { pts.delete(e.pointerId); if (pts.size < 2) last = null; };
  const openNode = n => {
    if (n.dataset.key === '__more') { store.set('cr.mapView', 'list'); openAgentMap(true); return; }
    const a = (S.agents || []).find(x => (x.toolUseId || x.id) === n.dataset.key);
    if (n.dataset.task && a) showTaskOutput(a); else openAgent(n.dataset.key);
  };
  stage.addEventListener('pointerup', e => {
    const was = moved, quick = start && Date.now() - start.t < 700; up(e);
    if (was > 12 || !quick || pts.size) return;
    // Find the node under the finger from the layout itself (works whatever element the touch landed on).
    const g = document.elementFromPoint(e.clientX, e.clientY);
    let n = g && g.closest && g.closest('.gn[data-key]');
    if (!n) {
      const r = stage.getBoundingClientRect(), x = (e.clientX - r.left - tx) / s, y = (e.clientY - r.top - ty) / s;
      n = [...el.querySelectorAll('.gn[data-key]')].find(m => { const t = /translate\(([-\d.]+),([-\d.]+)\)/.exec(m.getAttribute('transform')); return t && x >= +t[1] && x <= +t[1] + NODE_W && y >= +t[2] && y <= +t[2] + NODE_H; });
    }
    if (!n) return;
    // The same touch still fires a click after this, at the same spot: by then the (shorter) agent
    // sheet is open and the spot is its backdrop, which would close it again. Swallow that click.
    const swallow = ev => { ev.stopPropagation(); ev.preventDefault(); };
    document.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => document.removeEventListener('click', swallow, { capture: true }), 600);
    openNode(n);
  });
  el.addEventListener('keydown', e => { const n = e.target.closest && e.target.closest('.gn[data-key]'); if (n && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openNode(n); } });
  stage.addEventListener('pointercancel', up);
  stage.addEventListener('wheel', e => { e.preventDefault(); const r = wrap.getBoundingClientRect(); zoomAt(e.deltaY < 0 ? 1.12 : .89, e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  requestAnimationFrame(fit);
  return wrap;
}

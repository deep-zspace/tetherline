'use strict';
// Reading Claude Code transcripts (~/.claude/projects/<project>/<session>.jsonl)
// and turning them into small, phone-friendly entries.

const fs = require('fs');
const path = require('path');
const os = require('os');

const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');

const MAX_TEXT = 12000;     // assistant / user text
const MAX_RESULT = 4000;    // tool results
const MAX_INPUT_STR = 20000; // tool input strings (edit diffs, file writes)

function clip(s, n) {
  if (typeof s !== 'string') return s;
  return s.length > n ? s.slice(0, n) + `\n… [${s.length - n} more chars]` : s;
}

function clipInput(input) {
  if (!input || typeof input !== 'object') return input;
  const out = Array.isArray(input) ? [] : {};
  for (const [k, v] of Object.entries(input)) {
    if (typeof v === 'string') out[k] = clip(v, MAX_INPUT_STR);
    else if (v && typeof v === 'object') out[k] = clipInput(v);
    else out[k] = v;
  }
  return out;
}

function imageOf(c) {
  const src = c && c.source;
  if (!src || src.type !== 'base64' || typeof src.data !== 'string') return null;
  return { media_type: src.media_type || 'image/png', data: src.data };
}

function resultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.filter(c => c.type !== 'image').map(c => {
      if (c.type === 'text') return c.text;
      if (c.type === 'tool_reference') return `[loaded tool ${c.tool_name}]`;
      return `[${c.type}]`;
    }).join('\n');
  }
  return content == null ? '' : JSON.stringify(content);
}

/** Normalize one raw JSONL object into a phone entry, or null to skip it. */
const tag = (text, name) => { const m = String(text).match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`)); return m ? m[1].trim() : null; };
const textOf = msg => typeof msg.content === 'string' ? msg.content : Array.isArray(msg.content) ? msg.content.filter(c => c.type === 'text').map(c => c.text).join('\n') : '';

/** User-role messages that weren't typed by a person become event rows, like in the VS Code panel. */
function classify(o) {
  const msg = o.message || {};
  const kind = o.origin && o.origin.kind;
  const text = textOf(msg);
  const base = { uuid: o.uuid, ts: o.timestamp, role: 'event', mid: null };
  if (kind === 'peer' || /^Another Claude session sent a message:/.test(text)) {
    const body = (o.origin && o.origin.body) || text.replace(/^Another Claude session sent a message:\s*/, '');
    const report = String(body).replace(/<\/?agent-message[^>]*>/g, '').replace(/^\s*\[Subagent hand-back\][^\n]*\n?/, '').trim();
    const name = o.origin && (o.origin.name || o.origin.fromName);
    return { ...base, blocks: [{ t: 'event', kind: 'peer', name: name || null, from: (o.origin && (o.origin.from || o.origin.senderTaskId)) || 'agent', text: clip(report, MAX_TEXT) }] };
  }
  if (kind === 'task-notification' || /^\s*<task-notification>/.test(text)) {
    return { ...base, blocks: [{ t: 'event', kind: 'task', taskId: tag(text, 'task-id'), toolUseId: tag(text, 'tool-use-id'), status: tag(text, 'status') || 'completed', text: tag(text, 'summary') || 'Task finished' }] };
  }
  if (o.isCompactSummary) return { ...base, blocks: [{ t: 'event', kind: 'compact', text: clip(text, MAX_TEXT) }] };
  const out = tag(text, 'local-command-stdout');
  if (out !== null && /^\s*<local-command-stdout>/.test(text)) return out ? { ...base, blocks: [{ t: 'event', kind: 'stdout', text: clip(out, MAX_RESULT) }] } : null;
  const err = tag(text, 'local-command-stderr');
  if (err !== null && /^\s*<local-command-stderr>/.test(text)) return err ? { ...base, blocks: [{ t: 'event', kind: 'stderr', text: clip(err, MAX_RESULT) }] } : null;
  return undefined;   // a normal message
}

function normalize(o, opts = {}) {
  if (!o || (o.type !== 'user' && o.type !== 'assistant')) return null;
  if (o.isSidechain && !opts.sidechain) return null;
  if (o.type === 'user' && o.message) {
    const ev = classify(o);
    if (ev !== undefined) return ev;
  }
  if (o.isMeta) return null;
  // Synthetic user turns (loop plumbing, reminders) are not shown, like in the VS Code panel.
  if (o.type === 'user' && o.isSynthetic && !(Array.isArray(o.message && o.message.content) && o.message.content.some(c => c.type === 'tool_result' || c.type === 'image'))) return null;
  const msg = o.message;
  if (!msg) return null;
  const blocks = [];
  const content = typeof msg.content === 'string' ? [{ type: 'text', text: msg.content }] : (msg.content || []);
  for (const c of content) {
    switch (c.type) {
      case 'text': {
        const t = c.text || '';
        if (!t.trim()) break;
        // Hide harness plumbing that the user never typed.
        if (o.type === 'user' && /^\s*<(system-reminder|local-command-stdout|local-command-caveat|command-name|command-message|command-args)/.test(t)) {
          const cmd = t.match(/<command-name>([^<]*)<\/command-name>/);
          const args = t.match(/<command-args>([\s\S]*?)<\/command-args>/);
          if (cmd) blocks.push({ t: 'text', text: cmd[1].trim() + (args && args[1].trim() ? ' ' + args[1].trim() : '') });
          break;
        }
        blocks.push({ t: 'text', text: clip(t, MAX_TEXT) });
        break;
      }
      case 'thinking': {
        const ms = o.thinking_duration_ms || (msg && msg.thinking_duration_ms) || null;
        if (c.thinking && c.thinking.trim()) blocks.push({ t: 'thinking', text: clip(c.thinking, MAX_TEXT), ms });
        else if (ms) blocks.push({ t: 'thinking', text: '', ms });
        break;
      }
      case 'tool_use':
        blocks.push({ t: 'tool_use', id: c.id, name: c.name, input: clipInput(c.input) });
        break;
      case 'tool_result': {
        const images = Array.isArray(c.content) ? c.content.filter(x => x.type === 'image').map(imageOf).filter(Boolean) : [];
        const b = { t: 'tool_result', id: c.tool_use_id, text: clip(resultText(c.content), MAX_RESULT), isError: !!c.is_error };
        if (images.length) b.images = images;
        blocks.push(b);
        break;
      }
      case 'image': {
        const img = imageOf(c);
        blocks.push(img ? { t: 'image', ...img } : { t: 'text', text: '[image]' });
        break;
      }
      // Everything else Claude Code records is still shown, never silently dropped.
      case 'redacted_thinking': blocks.push({ t: 'thinking', text: '', ms: null, redacted: true }); break;
      case 'server_tool_use': blocks.push({ t: 'tool_use', id: c.id, name: c.name === 'web_search' ? 'WebSearch' : c.name, input: clipInput(c.input), server: true }); break;
      case 'web_search_tool_result': {
        const list = Array.isArray(c.content) ? c.content.filter(x => x && x.url).map(x => `${x.title || x.url}\n${x.url}`).join('\n\n') : '';
        blocks.push({ t: 'tool_result', id: c.tool_use_id, text: clip(list || 'Search results', MAX_RESULT), isError: !!(c.content && c.content.type === 'web_search_tool_result_error') });
        break;
      }
      case 'document': blocks.push({ t: 'event', kind: 'doc', text: (c.title || (c.source && c.source.media_type) || 'Document') + ' attached' }); break;
      case 'tool_reference': break;
      default: if (c && c.type) blocks.push({ t: 'event', kind: 'other', text: c.type.replace(/_/g, ' ') }); break;
    }
  }
  if (!blocks.length) return null;
  if (o.isApiErrorMessage) return { uuid: o.uuid, ts: o.timestamp, role: 'event', mid: null, blocks: [{ t: 'event', kind: 'stderr', text: blocks.filter(x => x.t === 'text').map(x => x.text).join('\n') || 'API error' }] };
  return { uuid: o.uuid, ts: o.timestamp, role: o.type, mid: msg.id || null, blocks };
}

function parseLines(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* partial or corrupt line */ }
  }
  return out;
}

/** Read the last `limit` normalized entries of a transcript. */
function readTranscript(file, limit = 300, opts = {}) {
  let text;
  try {
    const st = fs.statSync(file);
    // Large transcripts: only read the tail (8 MB) to stay snappy.
    const MAX = 8 * 1024 * 1024;
    if (st.size > MAX) {
      const fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(MAX);
      fs.readSync(fd, buf, 0, MAX, st.size - MAX);
      fs.closeSync(fd);
      text = buf.toString('utf8');
      text = text.slice(text.indexOf('\n') + 1);
    } else {
      text = fs.readFileSync(file, 'utf8');
    }
  } catch { return { entries: [], size: 0 }; }
  const entries = parseLines(text).map(o => normalize(o, opts)).filter(Boolean);
  return { entries: entries.slice(-limit), size: Buffer.byteLength(text) };
}

/**
 * Time of the last compaction in a transcript (ms), or 0. The VS Code panel shows the conversation
 * from there on, so its agent map does too. Scans only bytes added since the last call.
 */
const compactCache = new Map();   // file -> { offset, rest, ts }
function lastCompactTs(file) {
  if (!file) return 0;
  let st;
  try { st = fs.statSync(file); } catch { return 0; }
  let c = compactCache.get(file);
  if (!c || st.size < c.offset) c = { offset: 0, rest: '', ts: 0 };
  if (st.size > c.offset) {
    try {
      const fd = fs.openSync(file, 'r');
      const CHUNK = 4 * 1024 * 1024;
      while (c.offset < st.size) {
        const len = Math.min(CHUNK, st.size - c.offset);
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, c.offset);
        c.offset += len;
        const text = c.rest + buf.toString('utf8');
        const nl = text.lastIndexOf('\n');
        c.rest = nl < 0 ? text : text.slice(nl + 1);
        if (nl < 0) continue;
        for (const line of text.slice(0, nl).split('\n')) {
          if (!line.includes('"compact_boundary"')) continue;
          try { const o = JSON.parse(line); if (o.subtype === 'compact_boundary') c.ts = Math.max(c.ts, Date.parse(o.timestamp) || 0); } catch { /* partial */ }
        }
      }
      fs.closeSync(fd);
    } catch { /* unreadable: keep what we had */ }
    if (c.rest.length > 1024 * 1024) c.rest = '';   // a giant unfinished line is never a boundary marker
  }
  compactCache.set(file, c);
  if (compactCache.size > 200) compactCache.delete(compactCache.keys().next().value);
  return c.ts;
}

/** Peek at the head of a transcript for title + cwd without reading it all. */
/** Where a session was started, from Claude Code's `entrypoint` (recorded on every transcript line). */
function sourceOf(entrypoint) {
  const e = String(entrypoint || '');
  if (e === 'claude-vscode' || e.includes('vscode') || e.includes('jetbrains') || e.includes('ide')) return 'vscode';
  if (e === 'cli' || e === 'terminal') return 'terminal';
  if (e.includes('desktop')) return 'desktop';
  if (e.startsWith('sdk')) return 'sdk';
  return e ? 'other' : null;
}

/** "<pasted_content …>…</pasted_content>" and similar wrappers read as a short label, like the VS Code panel shows them. */
/** IDE context blocks VS Code puts before your prompt (opened file, selection) and reminders: not part of a title. */
const CONTEXT_BLOCK = /<(ide_[\w-]+|system-reminder|local-command-[\w-]+|command-[\w-]+)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/g;
function cleanTitle(t) {
  return String(t || '')
    .replace(CONTEXT_BLOCK, ' ')
    .replace(/<pasted_content[^>]*>[\s\S]*?(<\/pasted_content>|$)/g, '[Pasted text] ')
    .replace(/<\/?[a-z][\w-]*[^>]*>/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 120);
}

/**
 * Title and cwd of a transcript, chosen the way the VS Code panel does it: a title you set, then the
 * AI-generated title (both appended to the end of the file over time), then the conversation summary,
 * then the first prompt. Reads only the first and last 256 KB.
 */
function peekMeta(file) {
  const meta = { title: null, cwd: null, customTitle: null, aiTitle: null, summary: null, lastPrompt: null, entrypoint: null };
  const scan = (text, fromTail) => {
    for (const o of parseLines(text)) {
      if (!meta.cwd && o.cwd) meta.cwd = o.cwd;
      if (!meta.entrypoint && typeof o.entrypoint === 'string') meta.entrypoint = o.entrypoint;
      if (o.type === 'custom-title' && o.customTitle) meta.customTitle = o.customTitle;
      if (o.type === 'ai-title' && o.aiTitle) meta.aiTitle = o.aiTitle;
      if (o.type === 'summary' && o.summary) meta.summary = o.summary;
      if (o.type === 'last-prompt' && o.lastPrompt) meta.lastPrompt = o.lastPrompt;
      if (!fromTail && !meta.title && o.type === 'user' && !o.isMeta && !o.isSidechain) {
        const c = o.message && o.message.content;
        const real = x => !!cleanTitle(x);   // text left once IDE context and reminders are taken out
        const t = typeof c === 'string' ? c : Array.isArray(c) ? (c.find(b => b.type === 'text' && real(b.text)) || {}).text : null;
        if (t && real(t)) meta.title = cleanTitle(t);
      }
    }
  };
  try {
    const st = fs.statSync(file);
    const fd = fs.openSync(file, 'r');
    const N = 256 * 1024;
    const head = Buffer.alloc(Math.min(N, st.size));
    fs.readSync(fd, head, 0, head.length, 0);
    scan(head.toString('utf8'), false);
    if (st.size > N) {
      const tail = Buffer.alloc(N);
      fs.readSync(fd, tail, 0, N, st.size - N);
      const t = tail.toString('utf8');
      scan(t.slice(t.indexOf('\n') + 1), true);
    }
    fs.closeSync(fd);
  } catch { /* ignore */ }
  meta.source = sourceOf(meta.entrypoint);
  meta.best = cleanTitle(meta.customTitle || meta.aiTitle || meta.summary || meta.title || meta.lastPrompt) || null;
  return meta;
}

/** Recently modified sessions across all projects. */
function listRecent(limit = 40) {
  const files = [];
  let dirs = [];
  try { dirs = fs.readdirSync(PROJECTS_DIR); } catch { return []; }
  for (const d of dirs) {
    const full = path.join(PROJECTS_DIR, d);
    let names = [];
    try { names = fs.readdirSync(full); } catch { continue; }
    for (const n of names) {
      if (!n.endsWith('.jsonl')) continue;
      const f = path.join(full, n);
      try {
        const st = fs.statSync(f);
        if (st.size < 200) continue;
        files.push({ f, id: n.slice(0, -6), mtime: st.mtimeMs });
      } catch { /* ignore */ }
    }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  return files.slice(0, limit).map(x => {
    const m = peekMeta(x.f);
    return { id: x.id, transcriptPath: x.f, cwd: m.cwd, title: m.best || '(untitled)', mtime: x.mtime, source: m.source };
  }).filter(x => x.title !== '(untitled)' || x.cwd);
}

function findTranscript(sessionId) {
  try {
    for (const d of fs.readdirSync(PROJECTS_DIR)) {
      const f = path.join(PROJECTS_DIR, d, sessionId + '.jsonl');
      if (fs.existsSync(f)) return f;
    }
  } catch { /* ignore */ }
  return null;
}

/** Follows a transcript file and calls onEntries(entries) with new normalized entries. */
class Tailer {
  constructor(file, onEntries) {
    this.file = file;
    this.onEntries = onEntries;
    this.offset = 0;
    this.rest = Buffer.alloc(0);   // bytes after the last newline: kept as bytes, so a character split across reads survives
    try { this.offset = fs.statSync(file).size; } catch { this.offset = 0; }
    this.timer = setInterval(() => this.poll(), 500);
  }
  poll() {
    let st;
    try { st = fs.statSync(this.file); } catch { return; }
    if (st.size < this.offset) { this.offset = 0; this.rest = Buffer.alloc(0); }
    if (st.size === this.offset) return;
    const len = Math.min(st.size - this.offset, 16 * 1024 * 1024);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(this.file, 'r');
    fs.readSync(fd, buf, 0, len, this.offset);
    fs.closeSync(fd);
    this.offset += len;
    const all = this.rest.length ? Buffer.concat([this.rest, buf]) : buf;
    const lastNl = all.lastIndexOf(10);
    if (lastNl < 0) { this.rest = all; return; }
    this.rest = Buffer.from(all.subarray(lastNl + 1));
    const entries = parseLines(all.subarray(0, lastNl).toString('utf8')).map(normalize).filter(Boolean);
    if (entries.length) this.onEntries(entries);
  }
  close() { clearInterval(this.timer); }
}

module.exports = { sourceOf, cleanTitle, readTranscript, listRecent, findTranscript, peekMeta, normalize, clipInput, Tailer, PROJECTS_DIR, lastCompactTs };

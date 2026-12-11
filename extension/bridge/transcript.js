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
    }
  }
  if (!blocks.length) return null;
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

/** Peek at the head of a transcript for title + cwd without reading it all. */
function peekMeta(file) {
  const meta = { title: null, cwd: null, customTitle: null };
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(256 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    for (const o of parseLines(buf.slice(0, n).toString('utf8'))) {
      if (!meta.cwd && o.cwd) meta.cwd = o.cwd;
      if (o.type === 'custom-title' && o.customTitle) meta.customTitle = o.customTitle;
      if (o.type === 'summary' && o.summary && !meta.customTitle) meta.customTitle = o.summary;
      if (!meta.title && o.type === 'user' && !o.isMeta && !o.isSidechain) {
        const c = o.message && o.message.content;
        const t = typeof c === 'string' ? c : Array.isArray(c) ? (c.find(b => b.type === 'text' && !/^\s*</.test(b.text || '')) || {}).text : null;
        if (t && !/^\s*</.test(t)) meta.title = t.replace(/\s+/g, ' ').trim().slice(0, 120);
      }
      if (meta.title && meta.cwd) break;
    }
  } catch { /* ignore */ }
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
    return { id: x.id, transcriptPath: x.f, cwd: m.cwd, title: m.customTitle || m.title || '(untitled)', mtime: x.mtime };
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
    this.rest = '';
    try { this.offset = fs.statSync(file).size; } catch { this.offset = 0; }
    this.timer = setInterval(() => this.poll(), 500);
  }
  poll() {
    let st;
    try { st = fs.statSync(this.file); } catch { return; }
    if (st.size < this.offset) { this.offset = 0; this.rest = ''; }
    if (st.size === this.offset) return;
    const len = Math.min(st.size - this.offset, 16 * 1024 * 1024);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(this.file, 'r');
    fs.readSync(fd, buf, 0, len, this.offset);
    fs.closeSync(fd);
    this.offset += len;
    const text = this.rest + buf.toString('utf8');
    const lastNl = text.lastIndexOf('\n');
    if (lastNl < 0) { this.rest = text; return; }
    this.rest = text.slice(lastNl + 1);
    const entries = parseLines(text.slice(0, lastNl)).map(normalize).filter(Boolean);
    if (entries.length) this.onEntries(entries);
  }
  close() { clearInterval(this.timer); }
}

module.exports = { readTranscript, listRecent, findTranscript, peekMeta, normalize, clipInput, Tailer, PROJECTS_DIR };

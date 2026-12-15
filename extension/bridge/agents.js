'use strict';
// Agent map for a session: subagents (Agent/Task tool), background shells, workflows and monitors.
// Live state comes from the CLI's task_* system messages and subagent turns (parent_tool_use_id);
// history comes from <session>/subagents/agent-*.jsonl and .meta.json written by Claude Code.

const fs = require('fs');
const path = require('path');
const T = require('./transcript');

const MAX_ENTRIES = 400;
const MAX_SHOWN = 60;

class AgentTracker {
  constructor() {
    this.tasks = new Map();     // task_id -> task
    this.byTool = new Map();    // tool_use_id -> task_id
    this.entries = new Map();   // tool_use_id -> normalized entries (live subagent turns)
  }

  task(id) {
    let t = this.tasks.get(id);
    if (!t) { t = { id, status: 'running', startedAt: Date.now(), usage: null }; this.tasks.set(id, t); }
    return t;
  }

  /** Feed a raw stream message. Returns true if the agent map changed. */
  onMessage(m) {
    if (m.type === 'system') {
      switch (m.subtype) {
        case 'task_started': {
          const t = this.task(m.task_id);
          Object.assign(t, {
            toolUseId: m.tool_use_id || t.toolUseId, description: m.description, subagentType: m.subagent_type || null,
            taskType: m.task_type || (m.subagent_type ? 'agent' : null), background: !!m.is_backgrounded, depth: m.spawn_depth || 1,
            parentTaskId: m.parent_task_id || null, workflow: m.workflow_name || null, prompt: m.prompt ? String(m.prompt).slice(0, 20000) : t.prompt,
            status: 'running', startedAt: Date.now(),
          });
          if (t.toolUseId) this.byTool.set(t.toolUseId, t.id);
          return true;
        }
        case 'task_progress': {
          const t = this.task(m.task_id);
          if (m.tool_use_id) { t.toolUseId = m.tool_use_id; this.byTool.set(m.tool_use_id, t.id); }
          // A progress description is what the agent is doing right now ("Running cd …"), not its name.
          if (m.description) { t.activity = m.description; if (!t.description) t.description = null; }
          if (m.subagent_type) t.subagentType = m.subagent_type;
          t.usage = m.usage || t.usage; t.lastTool = m.last_tool_name || t.lastTool; if (m.summary) t.summary = m.summary;
          return true;
        }
        case 'task_updated': {
          const t = this.task(m.task_id);
          const p = m.patch || {};
          if (p.status) t.status = p.status;
          if (p.description) t.description = p.description;
          if (p.is_backgrounded !== undefined) t.background = p.is_backgrounded;
          if (p.error) t.error = p.error;
          if (p.end_time) t.endedAt = p.end_time;
          return true;
        }
        case 'background_tasks_changed': {
          // Replace semantics: the CLI sends the full set of non-agent background tasks.
          const live = new Set((m.tasks || []).map(t => t.task_id));
          for (const t of this.tasks.values()) if (t.taskType && t.taskType !== 'local_agent' && t.taskType !== 'agent' && !live.has(t.id) && t.status === 'running') t.status = 'completed';
          for (const x of m.tasks || []) {
            const t = this.task(x.task_id);
            Object.assign(t, { taskType: x.task_type || t.taskType, description: x.description || t.description, subagentType: x.subagent_type || t.subagentType, parentTaskId: x.parent_task_id || t.parentTaskId });
            if (x.task_type === 'local_agent') t.background = true;
          }
          for (const id of m.waiting_task_ids || []) { const t = this.tasks.get(id); if (t) t.parked = true; }
          return true;
        }
        case 'task_notification': {
          const t = this.task(m.task_id);
          if (m.tool_use_id) { t.toolUseId = m.tool_use_id; this.byTool.set(m.tool_use_id, t.id); }
          t.status = m.status; t.summary = m.summary || t.summary; t.usage = m.usage || t.usage;
          t.endedAt = Date.now(); if (m.task_type) t.taskType = m.task_type;
          return true;
        }
      }
      return false;
    }
    if ((m.type === 'assistant' || m.type === 'user') && m.parent_tool_use_id) {
      const e = T.normalize({ ...m, isSidechain: false, uuid: m.uuid || 'sa-' + Math.random().toString(36).slice(2), timestamp: m.timestamp || new Date().toISOString() });
      if (!e) return false;
      const list = this.entries.get(m.parent_tool_use_id) || [];
      list.push(e);
      if (list.length > MAX_ENTRIES) list.splice(0, list.length - MAX_ENTRIES);
      this.entries.set(m.parent_tool_use_id, list);
      if (!this.byTool.has(m.parent_tool_use_id)) { const t = this.task('tool:' + m.parent_tool_use_id); t.toolUseId = m.parent_tool_use_id; t.taskType = 'agent'; this.byTool.set(m.parent_tool_use_id, t.id); }
      const t = this.tasks.get(this.byTool.get(m.parent_tool_use_id));
      if (t && m.type === 'assistant' && m.message && m.message.model && m.message.model !== '<synthetic>') t.model = m.message.model;
      return true;
    }
    return false;
  }

  /**
   * The session's agent map, like the VS Code panel's: agents from the current stretch of the conversation
   * (since the last compaction) plus anything still running. Shell commands are not agents: only the ones
   * running in the background are listed. `all: true` returns everything Claude Code has on disk.
   * Returns { agents, earlier } where `earlier` counts what was left out.
   */
  list(transcriptPath, opts = {}) {
    const merged = [];
    const byAgent = new Map(), byTool = new Map();
    for (const t of this.tasks.values()) {
      const p = publicTask(t, this.entries.get(t.toolUseId));
      merged.push(p);
      byAgent.set(p.id, p);                       // a subagent's task id is its agent id
      if (p.toolUseId) byTool.set(p.toolUseId, p);
    }
    for (const d of diskAgents(transcriptPath)) {
      // A resumed agent (SendMessage) runs under a new tool call but keeps its agent id: match on both.
      const cur = byAgent.get(d.agentId) || (d.toolUseId && byTool.get(d.toolUseId));
      if (cur) {
        cur.agentId = d.agentId; cur.model = cur.model || d.model; cur.subagentType = cur.subagentType || d.subagentType;
        cur.description = cur.description && !/^(Task|.* agent)$/.test(cur.description) ? cur.description : d.description || cur.description;
        if (!cur.background && d.background) cur.background = true;
        cur.firstStartedAt = Math.min(cur.startedAt || Infinity, d.startedAt || Infinity);
        cur.lastActive = Math.max(cur.lastActive || 0, d.lastActive || 0);
        if (!cur.toolUseId && d.toolUseId) cur.toolUseId = d.toolUseId;
      } else merged.push(d);
    }
    const shell = a => a.taskType === 'local_bash';
    const pool = merged.filter(a => !shell(a) || (a.status === 'running' && a.background));
    let keep = pool;
    if (!opts.all) {
      const since = T.lastCompactTs(transcriptPath);
      const active = a => a.status === 'running' || (a.lastActive || a.endedAt || a.startedAt || 0) >= since;
      keep = since ? pool.filter(active) : pool;
      // Never compacted but long-lived: show the most recent ones (the rest stay one tap away).
      if (keep.length > MAX_SHOWN) keep = keep.slice().sort((a, b) => (b.lastActive || b.startedAt || 0) - (a.lastActive || a.startedAt || 0)).slice(0, MAX_SHOWN);
    }
    keep = keep.slice().sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
    return { agents: keep, earlier: pool.length - keep.length };
  }

  transcript(transcriptPath, key) {
    const live = this.entries.get(key) || (this.tasks.get(key) && this.entries.get(this.tasks.get(key).toolUseId));
    const disk = diskAgents(transcriptPath).find(d => d.toolUseId === key || d.agentId === key || d.id === key);
    let entries = [];
    if (disk && disk.file) entries = T.readTranscript(disk.file, 1000, { sidechain: true }).entries;
    if (live && live.length) {
      const seen = new Set(entries.map(e => e.uuid));
      entries = entries.concat(live.filter(e => !seen.has(e.uuid)));
    }
    return entries;
  }
}

function publicTask(t, entries) {
  return {
    id: t.id, toolUseId: t.toolUseId || null, description: t.description || (t.subagentType ? `${t.subagentType} agent` : 'Task'),
    activity: t.status === 'running' && t.activity ? String(t.activity).slice(0, 200) : null,
    subagentType: t.subagentType || null, taskType: t.taskType || null, status: t.status, background: !!t.background,
    model: t.model || null, startedAt: t.startedAt, endedAt: t.endedAt || null, usage: t.usage || null,
    parked: !!t.parked, lastTool: t.lastTool || null, summary: t.summary ? String(t.summary).slice(0, 2000) : null, error: t.error || null,
    prompt: t.prompt || null, workflow: t.workflow || null, depth: t.depth || 1, parentTaskId: t.parentTaskId || null, live: true, messages: entries ? entries.length : 0,
    lastActive: t.status === 'running' ? Date.now() : (t.endedAt || t.startedAt || 0),
  };
}

/**
 * Subagents Claude Code saved for this session (<session>/subagents/agent-*.meta.json + .jsonl).
 * Cached per file and re-read only when a file changes: long sessions have hundreds of agents.
 */
const diskCache = new Map();   // meta file -> { mtime, size, jsonlMtime, value }
function diskAgents(transcriptPath) {
  if (!transcriptPath) return [];
  const dir = path.join(transcriptPath.replace(/\.jsonl$/, ''), 'subagents');
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const n of names) {
    const m = n.match(/^agent-([\w-]+)\.meta\.json$/);
    if (!m) continue;
    const metaFile = path.join(dir, n);
    const file = path.join(dir, `agent-${m[1]}.jsonl`);
    let mst, st = null;
    try { mst = fs.statSync(metaFile); } catch { continue; }
    try { st = fs.statSync(file); } catch { /* no transcript */ }
    const c = diskCache.get(metaFile);
    let base;
    if (c && c.mtime === mst.mtimeMs && c.size === mst.size && c.hasFile === !!st) base = c.value;
    else {
      let meta = {};
      try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch { continue; }
      let prompt = null;
      if (st) {
        try {
          const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(Math.min(st.size, 64 * 1024)); fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd);
          const first = JSON.parse(buf.toString('utf8').split('\n')[0]);
          const ct = first.message && first.message.content;
          prompt = typeof ct === 'string' ? ct : Array.isArray(ct) ? (ct.find(x => x.type === 'text') || {}).text : null;
        } catch { /* ignore */ }
      }
      base = {
        id: 'disk:' + m[1], agentId: m[1], toolUseId: meta.toolUseId || null, description: meta.description || `${meta.agentType || 'agent'}`,
        subagentType: meta.agentType || null, taskType: 'agent', finished: !!meta.finished,
        background: meta.requestShape === 'background', model: meta.model || null,
        startedAt: st ? st.birthtimeMs || st.ctimeMs : mst.ctimeMs, usage: null,
        prompt: prompt ? String(prompt).slice(0, 20000) : null, live: false, file: st ? file : null, messages: null,
      };
      diskCache.set(metaFile, { mtime: mst.mtimeMs, size: mst.size, hasFile: !!st, value: base });
      if (diskCache.size > 5000) diskCache.delete(diskCache.keys().next().value);
    }
    const lastActive = st ? st.mtimeMs : mst.mtimeMs;
    const status = base.finished ? 'completed' : (Date.now() - lastActive < 60000 ? 'running' : 'stopped');
    out.push({ ...base, status, lastActive, endedAt: base.finished ? lastActive : null });
  }
  return out;
}

module.exports = { AgentTracker };

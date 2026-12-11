'use strict';
// Spawns a subagent in a tapped session and checks the phone's agent map and agent transcript.
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');
const HOME = process.env.CLAUDE_REMOTE_HOME, BRIDGE = process.env.BRIDGE, CWD = process.env.CWD;
const CLAUDE = process.env.CLAUDE_BIN || path.join(process.env.HOME, '.local/bin/claude');
const TAP = path.join(__dirname, '..', 'extension', 'bridge', 'tap.js');
const token = JSON.parse(fs.readFileSync(path.join(HOME, 'config.json'), 'utf8')).localToken;
let failures = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) failures++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const api = (method, p, body) => new Promise((res, rej) => {
  const u = new URL(BRIDGE + p); const data = body ? JSON.stringify(body) : null;
  const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } }, r => { let s = ''; r.on('data', d => s += d); r.on('end', () => { let j = {}; try { j = JSON.parse(s); } catch { /* */ } res({ status: r.statusCode, body: j }); }); });
  req.on('error', rej); if (data) req.write(data); req.end();
});
const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' };
for (const k of Object.keys(env)) if (/^(CLAUDECODE$|CLAUDE_CODE_(SESSION|HOST|CHILD|MESSAGING|SDK|EXECPATH|DESKTOP|EMIT|EAGER|SIMPLE|STARTUP|TERMINAL|SESSION_ATTENDED))/.test(k)) delete env[k];
const ext = spawn(process.execPath, [TAP, CLAUDE, '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--permission-prompt-tool=stdio', '--include-partial-messages', '--replay-user-messages', '--model=haiku', '--permission-mode=acceptEdits'], { cwd: CWD, env, stdio: ['pipe', 'pipe', 'pipe'] });
const seen = []; let buf = '';
ext.stdout.setEncoding('utf8');
ext.stdout.on('data', d => { buf += d; let nl; while ((nl = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, nl); buf = buf.slice(nl + 1); try { const m = JSON.parse(l); seen.push(m); if (m.type === 'control_request' && m.request.subtype === 'can_use_tool') ext.stdin.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { behavior: 'allow', updatedInput: m.request.input } } }) + '\n'); } catch { /* */ } } });
const write = o => ext.stdin.write(JSON.stringify(o) + '\n');
(async () => {
  try {
    write({ type: 'control_request', request_id: 'init', request: { subtype: 'initialize' } });
    let key = null;
    for (let i = 0; i < 60 && !key; i++) { await sleep(500); const st = (await api('GET', '/api/state')).body; const s = st.sessions.find(x => x.kind === 'vscode' && x.cwd === CWD); if (s) key = s.id; }
    ok(!!key, 'tapped session registered');
    await api('POST', `/api/sessions/${key}/message`, { text: 'Use the Agent tool exactly once (subagent_type general-purpose, description "Say hi", run in the foreground) with the prompt "Reply with just: hi". Then reply "done".' });
    for (let i = 0; i < 240 && !seen.some(m => m.type === 'result'); i++) await sleep(500);
    ok(seen.some(m => m.type === 'result'), 'turn finished');
    const sid = (seen.find(m => m.type === 'system' && m.subtype === 'init') || {}).session_id || key;
    ok(seen.some(m => m.type === 'system' && /^task_/.test(m.subtype)), 'CLI emitted task_* events (' + [...new Set(seen.filter(m => m.type === 'system').map(m => m.subtype))].join(',') + ')');
    await sleep(800);
    const ag = (await api('GET', `/api/sessions/${sid}/agents`)).body.agents || [];
    ok(ag.length >= 1, 'agent map lists the agent: ' + JSON.stringify(ag.map(a => ({ d: a.description, s: a.status, t: a.subagentType, m: a.model, u: a.usage }))));
    const a = ag[0] || {};
    const tr = (await api('GET', `/api/sessions/${sid}/agents/${encodeURIComponent(a.toolUseId || a.id || 'x')}/transcript`)).body.entries || [];
    ok(tr.length >= 1, `agent transcript has ${tr.length} entries (${tr.map(e => e.role).join(',')})`);
    const main = (await api('GET', `/api/sessions/${sid}/transcript`)).body.entries || [];
    ok(main.some(e => e.blocks.some(b => b.t === 'tool_use' && (b.name === 'Agent' || b.name === 'Task'))), 'main transcript has the Agent card');
    ok(!main.some(e => e.role === 'user' && e.blocks.some(b => b.t === 'text' && /<task-notification>|<agent-message/.test(b.text))), 'no raw task/agent XML shows as a user bubble');
  } catch (e) { ok(false, 'exception: ' + e.message); }
  finally { ext.stdin.end(); setTimeout(() => { try { ext.kill(); } catch { /* */ } console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED'); process.exit(failures ? 1 : 0); }, 2500); }
})();

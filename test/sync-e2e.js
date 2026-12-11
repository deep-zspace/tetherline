'use strict';
// End-to-end test of live sync: a fake "VS Code extension" drives the real claude CLI through
// the real tap, while a "phone" uses the bridge HTTP API. Run with node (or VS Code's Electron
// with ELECTRON_RUN_AS_NODE=1). Needs: CLAUDE_REMOTE_HOME, BRIDGE (http://127.0.0.1:port), CWD.
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');

const HOME = process.env.CLAUDE_REMOTE_HOME;
const BRIDGE = process.env.BRIDGE;
const CWD = process.env.CWD;
const CLAUDE = process.env.CLAUDE_BIN || path.join(process.env.HOME, '.local/bin/claude');
const TAP = path.join(__dirname, '..', 'extension', 'bridge', 'tap.js');
const token = JSON.parse(fs.readFileSync(path.join(HOME, 'config.json'), 'utf8')).localToken;

let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) failures++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function api(method, p, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(BRIDGE + p);
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } }, res => {
      let s = ''; res.on('data', d => s += d); res.on('end', () => { let j = {}; try { j = JSON.parse(s || '{}'); } catch { /* */ } resolve({ status: res.statusCode, body: j }); });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

// ---- fake VS Code extension
const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' };
for (const k of Object.keys(env)) if (/^(CLAUDECODE$|CLAUDE_CODE_(SESSION|HOST|CHILD|MESSAGING|SDK|EXECPATH|DESKTOP|EMIT|EAGER|SIMPLE|STARTUP|TERMINAL|SESSION_ATTENDED))/.test(k)) delete env[k];
const args = [TAP, CLAUDE, '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--permission-prompt-tool=stdio',
  '--include-partial-messages', '--replay-user-messages', '--model=haiku', '--permission-mode=default', '--setting-sources=user,project,local'];
const ext = spawn(process.execPath, args, { cwd: CWD, env, stdio: ['pipe', 'pipe', 'pipe'] });
const seen = [];        // every message the "extension" received
let waiters = [];
let buf = '';
ext.stdout.setEncoding('utf8');
ext.stdout.on('data', d => {
  buf += d; let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
    let m; try { m = JSON.parse(line); } catch { continue; }
    seen.push(m);
    if (m.type === 'control_request' && m.request.subtype === 'can_use_tool' && autoAnswer) {
      writeExt({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { behavior: 'allow', updatedInput: m.request.input } } });
    }
    waiters = waiters.filter(w => { if (w.pred(m)) { w.resolve(m); return false; } return true; });
  }
});
let stderr = '';
ext.stderr.on('data', d => { stderr += d; });
const writeExt = o => ext.stdin.write(JSON.stringify(o) + '\n');
const waitFor = (pred, ms = 90000, label = '') => {
  const already = seen.find(pred); if (already) return Promise.resolve(already);
  return new Promise((resolve, reject) => {
    const w = { pred, resolve };
    waiters.push(w);
    setTimeout(() => { waiters = waiters.filter(x => x !== w); reject(new Error('timeout waiting for ' + label)); }, ms);
  });
};
let autoAnswer = false;

async function waitPending(sessionKey, ms = 90000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const st = (await api('GET', '/api/state')).body;
    const p = st.pending.find(x => x.sessionId === sessionKey);
    if (p) return p;
    await sleep(300);
  }
  throw new Error('no pending approval on the phone');
}
async function stateOf(key) { const st = (await api('GET', '/api/state')).body; return st.sessions.find(s => s.id === key); }

(async () => {
  try {
    writeExt({ type: 'control_request', request_id: 'ext-init', request: { subtype: 'initialize' } });
    const init = await waitFor(m => m.type === 'control_response' && m.response.request_id === 'ext-init', 60000, 'initialize');
    ok(init.response.subtype === 'success', 'extension initialize reaches the CLI and back through the tap');

    // The tap registers with the bridge.
    let key = null;
    for (let i = 0; i < 40 && !key; i++) { const st = (await api('GET', '/api/state')).body; const s = st.sessions.find(x => x.kind === 'vscode' && x.cwd === CWD); if (s) key = s.id; else await sleep(250); }
    ok(!!key, `bridge sees the VS Code session (${key})`);
    const ctl = (await api('GET', `/api/sessions/${key}/controls`)).body;
    ok(ctl.controllable && ctl.models && ctl.models.length > 0 && ctl.commands.length > 0, `phone gets models (${ctl.models && ctl.models.length}) and commands (${ctl.commands && ctl.commands.length}) from the extension's initialize`);

    // 1) Phone sends a message: VS Code must see it as a replayed user message.
    const phoneText = 'Create a file named phone.txt containing the word phone. Use the Write tool. Do nothing else.';
    const r1 = await api('POST', `/api/sessions/${key}/message`, { text: phoneText });
    ok(r1.status === 200 && r1.body.result === 'sent', 'phone message accepted (' + JSON.stringify(r1.body) + ')');
    const replay = await waitFor(m => m.type === 'user' && m.isReplay && JSON.stringify(m.message.content).includes('phone.txt'), 60000, 'replay');
    ok(!!replay, 'VS Code receives the phone message as a replayed user message (it shows in the chat)');

    // Session id assigned: key redirects from tap-... to the real id.
    const initMsg = await waitFor(m => m.type === 'system' && m.subtype === 'init', 60000, 'system init');
    await sleep(500);
    const sid = initMsg.session_id;
    const s1 = await stateOf(sid);
    ok(!!s1, `bridge re-keyed the session to its id ${sid}`);
    key = sid;

    // 2) Permission prompt: both sides see it; the phone answers first.
    const perm = await waitFor(m => m.type === 'control_request' && m.request.subtype === 'can_use_tool', 90000, 'can_use_tool');
    ok(perm.request.tool_name === 'Write', 'VS Code sees the Write permission prompt');
    const p = await waitPending(key);
    ok(p.tool === 'Write', 'phone sees the same permission prompt');
    const a = await api('POST', `/api/pending/${p.id}`, { action: 'allow' });
    ok(a.status === 200, 'phone allows it');
    const cancel = await waitFor(m => m.type === 'control_cancel_request' && m.request_id === perm.request_id, 10000, 'cancel');
    ok(!!cancel, 'VS Code gets a cancel for its dialog (the dialog closes)');
    // Behave like the SDK: answer the cancelled request with an error. The tap must swallow it.
    writeExt({ type: 'control_response', response: { subtype: 'error', request_id: perm.request_id, error: 'aborted' } });
    const res1 = await waitFor(m => m.type === 'result', 120000, 'result 1');
    ok(!res1.is_error, 'turn finishes without error');
    ok(fs.existsSync(path.join(CWD, 'phone.txt')), 'the phone-approved file was written');
    const leaked = seen.filter(m => m.type === 'control_response' && String(m.response.request_id).startsWith('claude-remote-'));
    ok(leaked.length === 0, 'no bridge control responses leaked to VS Code');
    const echoed = seen.filter(m => m.type === 'control_response' && m.response.request_id === perm.request_id);
    ok(echoed.length === 0, 'the phone answer echo was not shown to VS Code');

    // 3) Mode change from the phone: VS Code gets a status update with the new mode.
    const mc = await api('POST', `/api/sessions/${key}/control`, { action: 'mode', value: 'acceptEdits' });
    ok(mc.status === 200 && mc.body.permissionMode === 'acceptEdits', 'phone switches permission mode (' + JSON.stringify(mc.body) + ')');
    // 4) Effort from the phone.
    const ec = await api('POST', `/api/sessions/${key}/control`, { action: 'effort', value: 'low' });
    ok(ec.status === 200 && ec.body.effort === 'low', 'phone sets effort');
    // 5) Context usage.
    const cu = await api('POST', `/api/sessions/${key}/control`, { action: 'context' });
    ok(cu.status === 200 && cu.body.maxTokens > 0, 'phone reads context usage (' + (cu.body.percentage || 0) + '%)');

    // 5b) Applied settings (what VS Code's footer shows) come from the CLI itself.
    await sleep(1500);
    const st5 = (await api('GET', '/api/state')).body.sessions.find(x => x.id === key) || {};
    ok(st5.applied && st5.applied.effort === 'low', 'phone reads the applied effort from the CLI (' + JSON.stringify(st5.applied) + ')');
    ok(st5.applied && typeof st5.applied.ultracodeAvailable === 'boolean', 'phone knows whether ultracode is available (' + (st5.applied && st5.applied.ultracodeAvailable) + ')');
    const ag = await api('GET', `/api/sessions/${key}/agents`);
    ok(ag.status === 200 && Array.isArray(ag.body.agents), 'agent map endpoint answers (' + (ag.body.agents || []).length + ' agents)');
    const th = await api('POST', `/api/sessions/${key}/control`, { action: 'thinking', value: true });
    ok(th.status === 200, 'phone toggles thinking (' + JSON.stringify(th.body) + ')');

    // 6) VS Code answers a prompt itself: the phone card disappears.
    await api('POST', `/api/sessions/${key}/control`, { action: 'mode', value: 'default' });
    autoAnswer = true;
    const before = seen.length;
    writeExt({ type: 'user', message: { role: 'user', content: 'Run the shell command: echo synced > desk.txt  (use the Bash tool, nothing else)' }, parent_tool_use_id: null, session_id: '', uuid: '00000000-0000-4000-8000-000000000001' });
    const deskPerm = await waitFor(m => seen.indexOf(m) >= before && m.type === 'control_request' && m.request.subtype === 'can_use_tool', 90000, 'desk can_use_tool');
    ok(!!deskPerm, 'desktop-typed message triggers a prompt that VS Code answers');
    await waitFor(m => seen.indexOf(m) >= before && m.type === 'result', 120000, 'result 2');
    const st2 = (await api('GET', '/api/state')).body;
    ok(!st2.pending.some(x => x.sessionId === key), 'phone card cleared after VS Code answered');
    const tr = (await api('GET', `/api/sessions/${key}/transcript`)).body;
    const texts = tr.entries.filter(e => e.role === 'user').map(e => e.blocks.map(b => b.text || '').join(' ')).join(' | ');
    ok(texts.includes('phone.txt') && texts.includes('desk.txt'), 'phone transcript has both phone and desktop messages');

    // 7) Interrupt from the phone.
    autoAnswer = false;
    const b3 = seen.length;
    await api('POST', `/api/sessions/${key}/message`, { text: 'Count from 1 to 400, one number per line, no tools.' });
    await waitFor(m => seen.indexOf(m) >= b3 && m.type === 'stream_event', 60000, 'streaming');
    await api('POST', `/api/sessions/${key}/stop`);
    const r3 = await waitFor(m => seen.indexOf(m) >= b3 && m.type === 'result', 60000, 'result 3');
    ok(!!r3, 'phone Stop interrupts the turn (VS Code sees the result)');
  } catch (e) {
    ok(false, 'exception: ' + e.message);
    console.log(stderr.split('\n').filter(l => /error|claude-remote/i.test(l)).slice(-10).join('\n'));
  } finally {
    ext.stdin.end();
    setTimeout(() => { try { ext.kill(); } catch { /* */ } console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED'); process.exit(failures ? 1 : 0); }, 3000);
  }
})();

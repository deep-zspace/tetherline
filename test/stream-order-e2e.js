'use strict';
// Checks the live stream order: no streaming text may arrive after the finished message it belongs to.
const { spawn } = require('child_process');
const path = require('path'); const fs = require('fs'); const http = require('http');
const HOME = process.env.CLAUDE_REMOTE_HOME, BRIDGE = process.env.BRIDGE, CWD = process.env.CWD;
const CLAUDE = process.env.CLAUDE_BIN || path.join(process.env.HOME, '.local/bin/claude');
const TAP = path.join(__dirname, '..', 'extension', 'bridge', 'tap.js');
const token = JSON.parse(fs.readFileSync(path.join(HOME, 'config.json'), 'utf8')).localToken;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const api = (method, p, body) => new Promise((res, rej) => { const u = new URL(BRIDGE + p); const data = body ? JSON.stringify(body) : null;
  const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } }, r => { let s = ''; r.on('data', d => s += d); r.on('end', () => { let j = {}; try { j = JSON.parse(s); } catch { /* */ } res(j); }); });
  req.on('error', rej); if (data) req.write(data); req.end(); });
const events = [];
const u = new URL(BRIDGE + '/api/stream?watch=*');
http.get({ host: u.hostname, port: u.port, path: u.pathname + u.search, headers: { Authorization: 'Bearer ' + token } }, r => {
  let buf = ''; r.setEncoding('utf8');
  r.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const b = buf.slice(0, i); buf = buf.slice(i + 2); const ev = (b.match(/^event: (.*)$/m) || [])[1]; const data = (b.match(/^data: (.*)$/m) || [])[1]; if (ev && data) events.push({ ev, d: JSON.parse(data) }); } });
});
const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
for (const k of Object.keys(env)) if (/^(CLAUDECODE$|CLAUDE_CODE_(SESSION|HOST|CHILD|MESSAGING|SDK|EXECPATH|DESKTOP|EMIT|EAGER|SIMPLE|STARTUP|TERMINAL|SESSION_ATTENDED))/.test(k)) delete env[k];
const ext = spawn(process.execPath, [TAP, CLAUDE, '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--permission-prompt-tool=stdio', '--include-partial-messages', '--replay-user-messages', '--model=haiku'], { cwd: CWD, env, stdio: ['pipe', 'pipe', 'pipe'] });
let done = false; let ob = '';
ext.stdout.on('data', d => { ob += d; if (/"type":"result"/.test(ob)) done = true; });
(async () => {
  let fail = 0;
  ext.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'init', request: { subtype: 'initialize' } }) + '\n');
  let key = null;
  for (let i = 0; i < 60 && !key; i++) { await sleep(500); const st = await api('GET', '/api/state'); const s = (st.sessions || []).find(x => x.kind === 'vscode' && x.cwd === CWD); if (s) key = s.id; }
  for (let round = 1; round <= 2; round++) {
    done = false; ob = '';
    const before = events.length;
    await api('POST', `/api/sessions/${key}/message`, { text: round === 1 ? 'Write three short paragraphs about lanterns. No tools.' : 'Now one more paragraph about gulls. No tools.' });
    for (let i = 0; i < 240 && !done; i++) await sleep(250);
    await sleep(600);
    const evs = events.slice(before);
    // After an assistant text entry, no text delta may arrive until the next reset (new message).
    let finished = false, late = 0, deltas = 0;
    for (const e of evs) {
      if (e.ev === 'delta' && e.d.k === 'reset') finished = false;
      else if (e.ev === 'delta' && e.d.k === 'text') { deltas++; if (finished) late++; }
      else if (e.ev === 'entries' && e.d.entries.some(x => x.role === 'assistant' && x.blocks.some(b => b.t === 'text'))) finished = true;
    }
    const ok = late === 0 && deltas > 0;
    if (!ok) fail++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  round ${round}: ${deltas} streamed batches, ${late} arrived after the finished text`);
  }
  ext.stdin.end(); setTimeout(() => { try { ext.kill(); } catch { /* */ } console.log(fail ? `\n${fail} FAILED` : '\nALL PASSED'); process.exit(fail ? 1 : 0); }, 1500);
})();

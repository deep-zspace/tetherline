'use strict';
// Unit and integration tests that need no Claude binary (CI runs these).
// Run: node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-test-'));
process.env.TETHERLINE_HOME = HOME;

const { Auth } = require('../extension/bridge/auth');
const { MediaStore } = require('../extension/bridge/media');
const T = require('../extension/bridge/transcript');
const { Bridge } = require('../extension/bridge/server');

test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

// ------------------------------------------------------------------ auth
test('pairing: a code is single use and yields a working device token', () => {
  const a = new Auth({ configFile: path.join(HOME, 'auth1.json') });
  const { code } = a.newPairingCode();
  // 8 Crockford base32 characters (no I, L, O, U), shown as XXXX-XXXX.
  assert.match(code, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  const r = a.pair(code, 'Pixel', '10.0.0.5');
  assert.ok(r.token.length >= 40);
  assert.equal(a.check(r.token, '10.0.0.5', false).kind, 'device');
  assert.throws(() => a.pair(code, 'Again', '10.0.0.5'), /wrong or expired/);
  // Only the hash is stored.
  const saved = fs.readFileSync(path.join(HOME, 'auth1.json'), 'utf8');
  assert.ok(!saved.includes(r.token));
});

test('pairing: a new code invalidates the previous one; wrong guesses burn the code', () => {
  const a = new Auth({ configFile: path.join(HOME, 'auth2.json') });
  const first = a.newPairingCode().code;
  const second = a.newPairingCode().code;
  if (first !== second) assert.throws(() => a.pair(first, 'x', '1.1.1.1'));
  const wrong = second === '0000-0000' ? '1111-1111' : '0000-0000';
  for (let i = 0; i < 5; i++) assert.throws(() => a.pair(wrong, 'x', '1.1.1.2'));
  assert.throws(() => a.pair(second, 'x', '1.1.1.3'), /wrong or expired/);
});

test('pairing: typed codes are normalized (case, dashes, spaces, O/0 and I/L/1 look-alikes)', () => {
  const a = new Auth({ configFile: path.join(HOME, 'auth4.json') });
  for (const mangle of [c => c.toLowerCase(), c => c.replace('-', ''), c => c.replace('-', ' '), c => c.replace(/0/g, 'o').replace(/1/g, 'l')]) {
    const { code } = a.newPairingCode();
    assert.equal(a.pair(mangle(code), 'Phone', '10.0.0.' + code.charCodeAt(0)).device.name, 'Phone');
  }
  const { code } = a.newPairingCode();
  assert.throws(() => a.pair(code.slice(0, 8), 'x', '10.0.1.1'), /wrong or expired/);   // a prefix is not the code
  assert.throws(() => a.pair({ toString: () => code }, 'x', '10.0.1.2'), /wrong or expired/);   // only strings
  assert.throws(() => a.pair(code + 'X', 'x', '10.0.1.3'), /wrong or expired/);
});

test('pairing: codes are spread over the whole Crockford alphabet', () => {
  const a = new Auth({ configFile: path.join(HOME, 'auth5.json') });
  const seen = new Set();
  for (let i = 0; i < 400; i++) for (const ch of a.newPairingCode().code.replace('-', '')) seen.add(ch);
  assert.equal(seen.size, 32);
  for (const bad of 'ILOU') assert.ok(!seen.has(bad));
});

test('auth: the local token only works from loopback; revoked devices stop working', () => {
  const a = new Auth({ configFile: path.join(HOME, 'auth3.json') });
  assert.equal(a.check(a.localToken, '127.0.0.1', true).kind, 'local');
  assert.equal(a.check(a.localToken, '10.0.0.9', false), null);
  const r = a.pair(a.newPairingCode().code, 'Phone', '10.0.0.9');
  assert.ok(a.revoke(r.device.id));
  assert.equal(a.check(r.token, '10.0.0.9', false), null);
  assert.equal(a.check('x'.repeat(500), '10.0.0.9', false), null);
});

// ------------------------------------------------------------------ media
test('media: images are deduplicated and replaced by references', () => {
  const m = new MediaStore();
  const data = Buffer.from('fake png bytes').toString('base64');
  const out = m.externalize([{ uuid: 'u', role: 'user', blocks: [{ t: 'image', media_type: 'image/png', data }, { t: 'text', text: 'hi' }] }]);
  const img = out[0].blocks[0];
  assert.equal(img.data, undefined);
  assert.match(img.ref, /^[0-9a-f]{32}$/);
  assert.equal(m.put('image/png', data), img.ref);
  assert.equal(m.get(img.ref).buf.toString(), 'fake png bytes');
});

// ------------------------------------------------------------------ transcript
test('transcript: plumbing is hidden, agent and task messages become events', () => {
  assert.equal(T.normalize({ type: 'user', isMeta: true, uuid: '1', message: { content: 'x' } }), null);
  const cmd = T.normalize({ type: 'user', uuid: '2', message: { content: '<command-name>/model</command-name><command-args>opus</command-args>' } });
  assert.equal(cmd.blocks[0].text, '/model opus');
  const peer = T.normalize({ type: 'user', uuid: '3', origin: { kind: 'peer', name: 'Reviewer' }, message: { content: 'Another Claude session sent a message: <agent-message>done</agent-message>' } });
  assert.equal(peer.role, 'event');
  assert.equal(peer.blocks[0].kind, 'peer');
  assert.equal(peer.blocks[0].text, 'done');
  const task = T.normalize({ type: 'user', uuid: '4', message: { content: '<task-notification><task-id>t1</task-id><status>completed</status><summary>Build ok</summary></task-notification>' } });
  assert.deepEqual([task.blocks[0].kind, task.blocks[0].text, task.blocks[0].status], ['task', 'Build ok', 'completed']);
  const asst = T.normalize({ type: 'assistant', uuid: '5', message: { id: 'm1', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'Hello' }, { type: 'tool_use', id: 'tu', name: 'Read', input: { file_path: '/a' } }] } });
  assert.deepEqual(asst.blocks.map(b => b.t), ['thinking', 'text', 'tool_use']);
  assert.equal(T.normalize({ type: 'assistant', isSidechain: true, uuid: '6', message: { content: 'x' } }), null);
});

// ------------------------------------------------------------------ bridge over HTTP + WebSocket
test('bridge: pairing, bearer auth, rate limits and the live WebSocket', async () => {
  const b = new Bridge({ port: 0, host: '127.0.0.1', claudePath: '/nonexistent/claude', workspaceFolders: () => [HOME] });
  await b.start();
  const base = `http://127.0.0.1:${b.port}`;
  try {
    const ping = await (await fetch(base + '/api/ping')).json();
    assert.equal(ping.app, 'tetherline');
    assert.equal((await fetch(base + '/api/state')).status, 401);

    const { code } = b.auth.newPairingCode();
    const paired = await (await fetch(base + '/api/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'CI phone' }) })).json();
    assert.ok(paired.token);
    const state = await fetch(base + '/api/state', { headers: { authorization: 'Bearer ' + paired.token } });
    assert.equal(state.status, 200);
    assert.ok(Array.isArray((await state.json()).sessions));

    const res = await fetch(base + '/');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy') || '', /default-src/);

    if (typeof WebSocket === 'function') {
      for (const proto of ['tetherline', 'claude-remote']) {   // current and pre-0.5 apps
        const ws = new WebSocket(`ws://127.0.0.1:${b.port}/api/ws`, [proto, 'cr.' + paired.token]);
        const reply = await new Promise((resolve, reject) => {
          const t = setTimeout(() => reject(new Error('no reply')), 5000);
          ws.onopen = () => ws.send(JSON.stringify({ op: 'req', id: 7, method: 'GET', path: '/api/state' }));
          ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.e === 'res' && m.d.id === 7) { clearTimeout(t); resolve(m.d); } };
          ws.onerror = () => { clearTimeout(t); reject(new Error('ws error')); };
        });
        assert.equal(ws.protocol, proto);
        assert.equal(reply.status, 200);
        ws.close();
      }
      const bad = new WebSocket(`ws://127.0.0.1:${b.port}/api/ws`, ['tetherline', 'cr.nope']);
      await new Promise(resolve => { bad.onerror = resolve; bad.onopen = () => { bad.close(); resolve(); assert.fail('opened with a bad key'); }; });
    }
  } finally {
    await b.stop();
  }
});

// ------------------------------------------------------------------ history merge and agent map (deep-lumi regressions)
test('reopen: live entries merge into the transcript window by time; older ones are left out', async () => {
  const b = new Bridge({ port: 0, host: '127.0.0.1', claudePath: '/nonexistent/claude', workspaceFolders: () => [HOME] });
  b.driverFor = () => ({});
  const s = b.session('sess-merge');
  const at = m => new Date(Date.UTC(2026, 11, 15, 1, m)).toISOString();
  const file = [
    { uuid: 'f1', ts: at(10), role: 'assistant', blocks: [{ t: 'tool_use', id: 't1', name: 'Bash', input: {} }] },
    { uuid: 'f2', ts: at(12), role: 'assistant', blocks: [{ t: 'text', text: 'done' }] },
  ];
  s.buffer = [
    { uuid: 'old', ts: new Date(Date.UTC(2026, 11, 14, 19, 31)).toISOString(), role: 'assistant', blocks: [{ t: 'thinking', text: '', ms: 4800 }] },
    { uuid: 'th', ts: at(11), role: 'assistant', blocks: [{ t: 'thinking', text: '', ms: 3000 }] },   // file copy had no duration
    { uuid: 'f2', ts: at(12), role: 'assistant', blocks: [{ t: 'text', text: 'done' }] },
    { uuid: 'new', ts: at(13), role: 'assistant', blocks: [{ t: 'text', text: 'not in the file yet' }] },
  ];
  const out = b.mergeBuffered('sess-merge', file);
  assert.deepEqual(out.map(e => e.uuid), ['f1', 'th', 'f2', 'new']);
});

test('agent map: resumed agents merge, shell commands are not agents, and the view starts at the last compaction', () => {
  const { AgentTracker } = require('../extension/bridge/agents');
  const dir = fs.mkdtempSync(path.join(HOME, 'agents-'));
  const tp = path.join(dir, 'sess.jsonl');
  const boundary = Date.now() - 60 * 60 * 1000;
  fs.writeFileSync(tp, JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: new Date(boundary).toISOString() }) + '\n');
  const sub = path.join(dir, 'sess', 'subagents'); fs.mkdirSync(sub, { recursive: true });
  const disk = (id, desc, ageMs, tool) => {
    fs.writeFileSync(path.join(sub, `agent-${id}.meta.json`), JSON.stringify({ description: desc, agentType: 'lumi-coder', toolUseId: tool, finished: true, requestShape: 'background' }));
    const f = path.join(sub, `agent-${id}.jsonl`); fs.writeFileSync(f, '{}\n');
    const t = new Date(Date.now() - ageMs); fs.utimesSync(f, t, t);
  };
  disk('aold1', 'From last week', 7 * 24 * 3600e3, 'toolu_old');
  disk('a263d4', 'P1b-C1 x86 link service files', 10 * 60e3, 'toolu_first');
  const a = new AgentTracker();
  // The same agent resumed with SendMessage: new tool call, same agent id.
  a.onMessage({ type: 'system', subtype: 'task_started', task_id: 'a263d4', tool_use_id: 'toolu_resume', description: 'P1b-C1 x86 link service files', task_type: 'local_agent' });
  a.onMessage({ type: 'system', subtype: 'task_started', task_id: 'b1', tool_use_id: 'toolu_b1', description: 'ls -la', task_type: 'local_bash' });
  a.onMessage({ type: 'system', subtype: 'task_notification', task_id: 'b1', status: 'completed' });
  a.onMessage({ type: 'system', subtype: 'task_started', task_id: 'b2', tool_use_id: 'toolu_b2', description: 'Watch CI', task_type: 'local_bash', is_backgrounded: true });
  const l = a.list(tp);
  assert.deepEqual(l.agents.map(x => x.description).sort(), ['P1b-C1 x86 link service files', 'Watch CI']);
  assert.equal(l.earlier, 1);
  assert.equal(a.list(tp, { all: true }).agents.length, 3);
});

test('syntax highlighter never changes the text and colours common languages', () => {
  const H = require('../extension/web/highlight.js');
  const unhtml = h => h.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const samples = {
    js: 'const x = await fetch(`/a/${id}`); // c\nfunction f(a) { return a <= 1.5e3 && "s"; }',
    python: '@dataclass\ndef run(self, n: int) -> None:\n    """doc\n    more"""\n    print(f"{n}")  # c',
    bash: 'gh secret set RELAY_GITHUB_CLIENT_SECRET -R a/b # note\necho "$HOME" | grep -n foo && x=${Y:-z}',
    yaml: 'name: CI\non:\n  push: { branches: [main] } # c\nok: true',
    json: '{"a": 1, "b": [true, null, "s\\"q"]}',
    cpp: '#include <vector>\nint main() { std::vector<int> v{1,2}; /* c */ return 0; }',
    diff: '@@ -1,2 +1,2 @@\n-old\n+new\n same',
    html: '<div class="a" id=x>hi &amp; bye</div><!-- c -->',
    rust: 'fn main() { let v: Vec<u8> = vec![1]; println!("{}", v.len()); }',
    sql: "SELECT id, name FROM users WHERE id = 1 AND n = 'x'; -- c",
    unknown: '<script>alert(1)</script>',
  };
  for (const [lang, code] of Object.entries(samples)) {
    const out = H.highlight(code, lang);
    assert.equal(unhtml(out), code, lang);
    assert.ok(!/<script/i.test(out), lang + ' escapes markup');
  }
  assert.match(H.highlight('def f(): pass', 'python'), /tk-k">def</);
  assert.equal(H.langForFile('src/CMakeLists.txt'), 'cmake');
  assert.equal(H.langForFile('robot.launch'), 'html');
});

test('the web app declares the same version as the extension (update notices rely on it)', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'extension', 'web', 'index.html'), 'utf8');
  const v = /<meta name="tetherline-version" content="([^"]+)">/.exec(html);
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'extension', 'package.json'), 'utf8'));
  assert.ok(v, 'index.html has a tetherline-version meta tag');
  assert.equal(v[1], pkg.version);
});

test('background service: hosts the bridge, then hands it to a VS Code window that asks', async t => {
  const { spawn } = require('child_process');
  const net = require('net');
  const http = require('http');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-svc-'));
  const port = await new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'extension', 'bridge', 'service.js'), '--port', String(port), '--host', '127.0.0.1', '--claude', '/nonexistent/claude'],
    { env: { ...process.env, TETHERLINE_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { out += d; });
  t.after(() => { child.kill('SIGTERM'); });
  const ping = () => new Promise(r => { const q = http.get({ host: '127.0.0.1', port, path: '/api/ping', timeout: 1000 }, res => { let d = ''; res.on('data', c => { d += c; }); res.on('end', () => r(d.includes('tetherline'))); }); q.on('error', () => r(false)); q.on('timeout', () => { q.destroy(); r(false); }); });
  const until = async (fn, ms, what) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return; await new Promise(r => setTimeout(r, 100)); } assert.fail(`timed out: ${what}\n${out}`); };
  await until(ping, 8000, 'service hosts the bridge');
  const { hookToken } = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  const { socketPath } = require('../extension/bridge/auth');
  // A window that can't host (bridge stopped by the user) is just an agent: the service keeps hosting.
  const agent = net.connect(socketPath(home));
  await new Promise(r => agent.on('connect', r));
  agent.write(JSON.stringify({ t: 'hello', kind: 'window', token: hookToken, folders: [], canHost: false }) + '\n');
  await new Promise(r => setTimeout(r, 600));
  assert.equal(await ping(), true);
  // A window that wants to host gets the bridge.
  const win = net.connect(socketPath(home));
  const closed = new Promise(r => win.on('close', r));
  win.on('error', () => {});
  await new Promise(r => win.on('connect', r));
  win.write(JSON.stringify({ t: 'hello', kind: 'window', token: hookToken, folders: [], canHost: true }) + '\n');
  await closed;   // the service stopped hosting, which closes the window's link (the window then starts its own bridge)
  await until(async () => !(await ping()), 3000, 'port released');
  assert.match(out, /handing the bridge to VS Code/);
  agent.destroy();
});

test('background service: stays off after "Stop", skips another environment\'s port, restarts itself only when idle', async () => {
  const { spawn } = require('child_process');
  const net = require('net');
  const http = require('http');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-svc2-'));
  const free = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  let port = await free();
  // Another environment's Tetherline (a dev container's forwarded bridge) holds the base port.
  const otherHome = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-svc2-o-'));
  const other = new Bridge({ port, host: '127.0.0.1', claudePath: '/nonexistent/claude', workspaceFolders: () => [], configFile: path.join(otherHome, 'config.json'), socketPath: path.join(otherHome, 'b.sock'), relayHome: otherHome, noPortFile: true });
  try { await other.start(); } catch { port = await free(); }
  fs.writeFileSync(path.join(home, 'stopped'), '1');
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'extension', 'bridge', 'service.js'), '--port', String(port), '--host', '127.0.0.1', '--claude', '/nonexistent/claude'],
    { env: { ...process.env, TETHERLINE_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { out += d; });
  const exited = new Promise(r => child.on('exit', code => r(code)));
  try {
    const ping = p => new Promise(r => { const q = http.get({ host: '127.0.0.1', port: p, path: '/api/ping', timeout: 1000 }, res => { let d = ''; res.on('data', c => { d += c; }); res.on('end', () => { try { r(JSON.parse(d)); } catch { r(null); } }); }); q.on('error', () => r(null)); q.on('timeout', () => { q.destroy(); r(null); }); });
    await new Promise(r => setTimeout(r, 1500));
    assert.equal(await ping(port + 1), null, 'stopped: does not host');
    fs.rmSync(path.join(home, 'stopped'));
    const until = async (fn, ms, what) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return; await new Promise(r => setTimeout(r, 200)); } assert.fail(`timed out: ${what}\n${out}`); };
    await until(async () => !!(await ping(port + 1)), 9000, 'hosts on the next port');
    const { localToken } = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
    const { bridgeId } = require('../extension/bridge/server');
    assert.equal((await ping(port + 1)).id, bridgeId(localToken));
    assert.equal(fs.readFileSync(path.join(home, 'port'), 'utf8'), String(port + 1), 'hooks follow it');
    fs.writeFileSync(path.join(home, 'service-restart'), '1');
    assert.equal(await Promise.race([exited, new Promise(r => setTimeout(() => r('still running'), 9000))]), 0, 'restarts (exits for systemd) when idle');
  } finally { child.kill('SIGTERM'); await other.stop().catch(() => {}); }
});

test('background service files: quoted ExecStart (systemd) and escaped launch agent (macOS)', () => {
  const Module = require('module');
  const orig = Module._resolveFilename;
  Module._resolveFilename = function (req, ...rest) { return req === 'vscode' ? require.resolve('./unit.test.js') : orig.call(this, req, ...rest); };
  let ext;
  try { ext = require('../extension/extension.js'); } finally { Module._resolveFilename = orig; }
  const argv = ['/snap/code/current/usr/share/code/code', '/home/a b/.tetherline/service/bridge/service.js', '--port', '8765', '--host', '0.0.0.0', '--claude', 'cl"aude%x'];
  const unit = ext._test.serviceFileText('linux', argv, '/usr/bin:/home/a b/bin', '/x.log');
  assert.match(unit, /^ExecStart="\/snap\/code\/current\/usr\/share\/code\/code" "\/home\/a b\/\.tetherline\/service\/bridge\/service\.js" "--port" "8765"/m);
  assert.ok(unit.includes('"cl\\"aude%%x"'), 'quotes escaped and % doubled');
  assert.ok(unit.includes('Environment=ELECTRON_RUN_AS_NODE=1'));
  assert.ok(unit.includes('Environment="PATH=/usr/bin:/home/a b/bin"'));
  const plist = ext._test.serviceFileText('darwin', ['/A&B/<code>', 'x'], '/usr/bin', '/l.log');
  assert.ok(plist.includes('<string>/A&amp;B/&lt;code&gt;</string><string>x</string>'));
  assert.ok(plist.includes('<key>KeepAlive</key><true/>'));
  assert.throws(() => ext._test.serviceFileText('win32', argv, '', ''), /Linux or macOS/);
});

test('file previews: only allowed kinds, inside the session folder, no hidden files, no symlink escape', () => {
  const b = new Bridge({ port: 0, host: '127.0.0.1', claudePath: '/nonexistent/claude', workspaceFolders: () => [] });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-pv-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-pv-out-'));
  fs.mkdirSync(path.join(root, 'out')); fs.mkdirSync(path.join(root, '.git'));
  fs.writeFileSync(path.join(root, 'out', 'report.html'), '<h1>Hi</h1>');
  fs.writeFileSync(path.join(root, 'notes.md'), '# Notes');
  fs.writeFileSync(path.join(root, '.env'), 'SECRET=1');
  fs.writeFileSync(path.join(root, '.git', 'x.html'), 'x');
  fs.writeFileSync(path.join(root, 'secret.txt'), 'nope');
  fs.writeFileSync(path.join(outside, 'leak.html'), 'leak');
  fs.symlinkSync(path.join(outside, 'leak.html'), path.join(root, 'link.html'));
  fs.symlinkSync(path.join(root, 'secret.txt'), path.join(root, 'disguised.html'));
  b.session('pv-session-1', { cwd: root });
  const ok = b.previewFile('pv-session-1', 'out/report.html');
  assert.equal(ok.type, 'text/html'); assert.equal(Buffer.from(ok.data, 'base64').toString(), '<h1>Hi</h1>'); assert.equal(ok.rel, 'out/report.html');
  assert.equal(b.previewFile('pv-session-1', path.join(root, 'notes.md')).type, 'text/markdown', 'absolute paths inside the folder work');
  assert.equal(b.previewFile('pv-session-1', '../' + path.basename(outside) + '/leak.html').status, 403);
  assert.equal(b.previewFile('pv-session-1', path.join(outside, 'leak.html')).status, 403);
  assert.equal(b.previewFile('pv-session-1', 'link.html').status, 403, 'symlink out of the folder');
  assert.equal(b.previewFile('pv-session-1', 'disguised.html').status, 415, 'symlink to a file of another kind');
  assert.equal(b.previewFile('pv-session-1', 'secret.txt').status, 415);
  assert.equal(b.previewFile('pv-session-1', '.env').status, 415);
  assert.equal(b.previewFile('pv-session-1', '.git/x.html').status, 403, 'hidden folders');
  assert.equal(b.previewFile('pv-session-1', 'missing.html').status, 404);
  assert.equal(b.previewFile('nope-session', 'out/report.html').status, 404);
  assert.equal(b.previewFile('../etc', 'x.html').status, 400);
  assert.equal(b.previewFile('pv-session-1', 'a\0.html').status, 400);
  fs.writeFileSync(path.join(root, 'big.png'), Buffer.alloc(8 * 1024 * 1024 + 1));
  assert.equal(b.previewFile('pv-session-1', 'big.png').status, 413);
});

test('markdown: text from Claude or a tool can never add attributes or tags (no injected handlers)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'extension', 'web', 'app.js'), 'utf8');
  const code = src.slice(src.indexOf('const PREVIEW_EXT'), src.indexOf('function unesc'));
  const { inline, esc } = new Function(code + '; return { inline, esc };')();
  const TAG = /^<\/?(b|i|s|code|a|span)(?: (?:class|title|data-path|href|target|rel)="[^"<>]*")*>$/;
  const payloads = [
    '[a](/x(https://a/onclick=location=name+)', 'see (https://e.com/"onmouseover=alert(1)// x', '[t](https://a.b/x"onclick=alert(1))',
    '[x](./a.html"onclick=alert(1))', '`a" onclick="x`', '[`x`](https://a/`y`)', '**[a](https://b/c**d)**', '_https://a/_b_ __c__',
    '[a](javascript:alert(1))', '<img src=x onerror=alert(1)>', 'https://a/(b"c)', '[a](~/x.html)', '[a](/x.html) https://y/z.html',
  ];
  for (const p of payloads) {
    const out = inline(esc(p));
    for (const tag of out.match(/<[^>]*>/g) || []) assert.match(tag, TAG, `${p} -> ${out}`);
    assert.ok(!/href="(?!https?:\/\/)/.test(out), `only http(s) links: ${out}`);
  }
  assert.match(inline(esc('https://en.wikipedia.org/wiki/Mercury_(planet).')), /href="https:\/\/en\.wikipedia\.org\/wiki\/Mercury_\(planet\)"/);
});

test('file previews: the session\'s own Claude scratchpad is allowed, another session\'s is not', () => {
  const b = new Bridge({ port: 0, host: '127.0.0.1', claudePath: '/nonexistent/claude', workspaceFolders: () => [] });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-pv2-'));
  const uid = process.getuid();
  const proj = path.join(os.tmpdir(), `claude-${uid}`, 'tl-test-project');
  const mine = path.join(proj, 'pv-session-2', 'scratchpad'), theirs = path.join(proj, 'pv-session-3', 'scratchpad');
  fs.mkdirSync(mine, { recursive: true }); fs.mkdirSync(theirs, { recursive: true });
  fs.writeFileSync(path.join(mine, 'artifact.html'), '<p>mine</p>');
  fs.writeFileSync(path.join(theirs, 'artifact.html'), '<p>theirs</p>');
  try {
    b.session('pv-session-2', { cwd: root });
    const r = b.previewFile('pv-session-2', path.join(mine, 'artifact.html'));
    assert.equal(Buffer.from(r.data, 'base64').toString(), '<p>mine</p>');
    assert.equal(b.previewFile('pv-session-2', path.join(theirs, 'artifact.html')).status, 403);
  } finally { fs.rmSync(path.join(proj), { recursive: true, force: true }); }
});

test('titles drop IDE context; transcript tailing keeps characters split across reads', async () => {
  assert.equal(T.cleanTitle('<ide_opened_file>The user opened the file /w/.env in the IDE.</ide_opened_file> Fix the CAN bitrate'), 'Fix the CAN bitrate');
  assert.equal(T.cleanTitle('<ide_selection>x</ide_selection>'), '');
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tl-tail-')), 's.jsonl');
  fs.writeFileSync(f, '');
  const got = [];
  const tl = new T.Tailer(f, e => got.push(...e));
  const line = JSON.stringify({ type: 'assistant', uuid: 'u-1', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'héllo 🚀 世界' }] } }) + '\n';
  const buf = Buffer.from(line), cut = buf.indexOf(Buffer.from('🚀')) + 2;   // in the middle of the emoji
  fs.appendFileSync(f, buf.subarray(0, cut)); tl.poll();
  fs.appendFileSync(f, buf.subarray(cut)); tl.poll();
  tl.close();
  assert.equal(got.length, 1);
  assert.equal(got[0].blocks[0].text, 'héllo 🚀 世界');
});

test('VS Code: a bridge on the port from another environment (dev container) is not mistaken for this one', async () => {
  const Module = require('module');
  const orig = Module._resolveFilename;
  Module._resolveFilename = function (req, ...rest) { return req === 'vscode' ? require.resolve('./unit.test.js') : orig.call(this, req, ...rest); };
  let ext; try { ext = require('../extension/extension.js'); } finally { Module._resolveFilename = orig; }
  const otherHome = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-other-'));
  const other = new Bridge({ port: 0, host: '127.0.0.1', claudePath: '/nonexistent/claude', workspaceFolders: () => [], configFile: path.join(otherHome, 'config.json'), socketPath: path.join(otherHome, 'b.sock'), relayHome: otherHome });
  await other.start();
  const mine = new Bridge({ port: 0, host: '127.0.0.1', claudePath: '/nonexistent/claude', workspaceFolders: () => [], socketPath: path.join(otherHome, 'm.sock'), relayHome: path.join(otherHome, 'r2') });
  await mine.start();
  try {
    assert.equal(await ext._test.pingBridge(other.port), 'other');
    assert.equal(await ext._test.pingBridge(mine.port), 'mine');
  } finally { await other.stop(); await mine.stop(); }
});

test('hooks follow the port the bridge really got (port file), and terminal hooks stay current', () => {
  const hooks = require('../extension/bridge/hooks');
  const cmd = hooks.hookCommand(8765, 15);
  assert.ok(cmd.includes(hooks.PORT_FILE) && cmd.includes('|| echo 8765'), cmd);
  hooks.writePort(8771);
  assert.equal(fs.readFileSync(hooks.PORT_FILE, 'utf8'), '8771');
  hooks.writePort('8772; rm -rf /');   // never anything but a port number
  assert.equal(fs.readFileSync(hooks.PORT_FILE, 'utf8'), '8771');
  const { execFileSync } = require('child_process');
  const url = execFileSync('sh', ['-c', `echo "http://127.0.0.1:$(cat '${hooks.PORT_FILE}' 2>/dev/null || echo 8765)/hook"`]).toString().trim();
  assert.equal(url, 'http://127.0.0.1:8771/hook');
});

test('away mode is shared by every host of the bridge (VS Code windows and the background service)', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-away-'));
  const a = new Bridge({ port: 0, host: '127.0.0.1', claudePath: '/nonexistent/claude', workspaceFolders: () => [], relayHome: home, noPortFile: true });
  assert.equal(a.away, false);
  a.setAway(true);
  const b = new Bridge({ port: 0, host: '127.0.0.1', claudePath: '/nonexistent/claude', workspaceFolders: () => [], relayHome: home, noPortFile: true });
  assert.equal(b.away, true);
  b.setAway(false);
  assert.equal(new Bridge({ port: 0, host: '127.0.0.1', claudePath: '/nonexistent/claude', workspaceFolders: () => [], relayHome: home, noPortFile: true }).away, false);
});

test('agent map: parent loops in task ids are cut instead of recursing forever', () => {
  const vm = require('vm');
  const ctx = { document: { addEventListener() {} }, window: {}, S: {}, cleanTitle: t => t, modelName: m => m, fmtDur: () => '', fmtTok: () => '', TASK_TYPES: {}, ICON_PATHS: {}, icon: () => '', esc: x => String(x) };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'extension', 'web', 'render.js'), 'utf8') + '; this.agentTree = agentTree; this.layoutGraph = layoutGraph;', ctx);
  const A = { id: 'a', toolUseId: 'ta', agentId: 'ga', parentTaskId: 'tb', taskType: 'local_agent', status: 'completed' };
  const B = { id: 'b', toolUseId: 'tb', agentId: 'gb', parentTaskId: 'ga', taskType: 'local_agent', status: 'completed' };
  const C = { id: 'c', toolUseId: 'tc', parentTaskId: 'tb', taskType: 'local_agent', status: 'running' };
  // Whatever the order, the loop is cut once and C stays under B.
  for (const order of [[A, B, C], [C, A, B], [B, C, A]]) {
    const t = ctx.agentTree(order);
    assert.equal(t.roots.length, 1, order.map(x => x.id).join(''));
    assert.ok([...t.kids.values()].some(list => list.includes(C)), 'C keeps its parent');
  }
  const g = ctx.layoutGraph([C, A, B], { title: 'x', state: 'running' });
  assert.equal(g.nodes.length, 4);   // root + 3
});

test('background service: a staged update (<service>-next) is switched in before anything loads, then it exits to restart', () => {
  const { spawnSync } = require('child_process');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-stage-'));
  const dir = path.join(base, 'service'), next = dir + '-next';
  fs.mkdirSync(path.join(dir, 'bridge'), { recursive: true }); fs.mkdirSync(path.join(next, 'bridge'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, '..', 'extension', 'bridge', 'service.js'), path.join(dir, 'bridge', 'service.js'));
  fs.writeFileSync(path.join(next, 'bridge', 'service.js'), '// new version\n');
  const r = spawnSync(process.execPath, [path.join(dir, 'bridge', 'service.js')], { env: { ...process.env, TETHERLINE_HOME: base }, timeout: 10000 });
  assert.equal(r.status, 0, String(r.stderr));
  assert.equal(fs.readFileSync(path.join(dir, 'bridge', 'service.js'), 'utf8'), '// new version\n');
  assert.ok(!fs.existsSync(next));
});

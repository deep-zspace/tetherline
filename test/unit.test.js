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

#!/usr/bin/env node
'use strict';
// Run the bridge without VS Code:
//   node bridge/standalone.js [--port 8765] [--host 0.0.0.0] [--install-hooks] [--pair] [--allow-bypass]
//                             [--relay-url https://relay.example.com] [--relay-sign-out]
// VS Code tabs still sync if live sync was set up by the extension; otherwise sessions you start
// from the phone run on the bridge, and terminal sessions are mirrored through hooks.
//
// Use anywhere (relay): node bridge/standalone.js --relay-url https://…
// signs this computer in once with GitHub's device flow (it prints a code to enter at
// github.com/login/device; no GitHub token passes through here); later runs reconnect on their own.
// Every phone must be approved here: the request shows a safety code to compare with the phone, and
// only typing "y" allows it. Nothing is ever approved automatically.
const os = require('os');
const readline = require('readline');
const { Bridge } = require('./server');
const { normalizeUrl } = require('./relay-link');
const hooks = require('./hooks');

const args = process.argv.slice(2);
const arg = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const port = parseInt(arg('port', 8765), 10);
const host = arg('host', '0.0.0.0');
const relayUrl = arg('relay-url', '');

const b = new Bridge({
  port, host, claudePath: arg('claude', 'claude'), allowBypass: args.includes('--allow-bypass'),
  workspaceFolders: () => [process.cwd()],
  log: m => console.log(new Date().toISOString().slice(11, 19), m),
});
if (args.includes('--install-hooks')) { hooks.install(port, b.hookToken); console.log('hooks installed in', hooks.SETTINGS); }
b.hookStatus = () => hooks.status(port, b.hookToken);
b.on('paired', d => console.log(`paired: ${d.name}`));

// ------------------------------------------------------------------ relay approvals on stdin
// One question at a time; requests that expire (or get answered elsewhere) while queued are skipped.
const approvals = [];
let asking = null, rl = null;
const oneLine = s => String(s).replace(/[\u0000-\u001f\u007f]/g, ' ');
function nextApproval() {
  if (asking) return;
  const waiting = x => b.relay.pendingRequests().some(p => p.phoneId === x.phoneId && p.requestId === x.requestId);
  while (approvals.length && !waiting(approvals[0])) approvals.shift();
  const a = approvals.shift();
  if (!a) return;
  asking = a;
  if (!rl) {
    rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false });
    rl.on('line', line => {
      const cur = asking;
      if (!cur) return;
      asking = null;
      // Bound to the request that was shown: a phone whose key or session changed since is never approved by this answer.
      if (/^\s*(y|yes)\s*$/i.test(line)) console.log(b.relay.approve(cur.phoneId, cur.requestId) ? `  allowed "${oneLine(cur.name)}"` : '  that request is no longer waiting');
      else console.log(b.relay.deny(cur.phoneId, cur.requestId) ? `  denied "${oneLine(cur.name)}"` : '  that request is no longer waiting');
      nextApproval();
    });
    // No more input: leave requests waiting (they expire), never approve.
    rl.on('close', () => { rl = null; asking = null; });
  }
  console.log(`\nPhone "${oneLine(a.name)}" (@${oneLine(a.login)}) wants to control this computer from anywhere.`);
  console.log(`  Check that the phone shows ${a.code}. Only allow phones you own.`);
  process.stdout.write('  Allow? [y/N] ');
}
b.relay.on('approval', a => { approvals.push(a); nextApproval(); });
b.relay.on('approval-ended', e => {
  if (asking && asking.phoneId === e.phoneId && e.result !== 'approved' && e.result !== 'denied') {
    console.log(`\n  request from "${oneLine(asking.name)}" ${e.result}`);
    asking = null; nextApproval();
  }
});
b.relay.on('signed-out', e => console.log(`relay: signed out (${e.reason})`));

async function setupRelay() {
  if (args.includes('--relay-sign-out')) {
    if (b.relay.signedIn) { await b.relay.signOut(); console.log('  relay:        signed out'); }
    return;
  }
  if (relayUrl && (!b.relay.signedIn || b.relay.cfg.url !== normalizeUrl(relayUrl))) {
    const st = await b.relay.signIn({
      url: relayUrl, name: os.hostname(),
      onCode: c => console.log(`  relay:        to sign in, open ${c.verificationUri} and enter ${c.userCode} (expires in ${Math.round(c.expiresIn / 60000)} minutes)`),
    });
    console.log(`  relay:        signed in as @${st.login} (${st.url})`);
  } else if (b.relay.signedIn) {
    const st = b.relay.status();
    console.log(`  relay:        signed in as @${st.login} (${st.url}); approve phones here when they ask`);
  }
}

b.start().then(async () => {
  console.log(`Tetherline bridge on http://${host}:${port}  (claude: ${b.claudePath})`);
  const addrs = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal && !/^(docker|br-|veth)/.test(name)) addrs.push(`${a.address}:${port}`);
  if (host === '0.0.0.0' && addrs.length) console.log(`  reachable at: ${addrs.join(', ')}`);
  console.log(`  local UI:     http://127.0.0.1:${port}/#token=${encodeURIComponent(b.auth.localToken)}`);
  if (args.includes('--pair')) { const c = b.auth.newPairingCode(); console.log(`  pairing code: ${c.code} (valid 5 minutes)`); }
  console.log(`  hooks: ${b.hookStatus()}`);
  try { await setupRelay(); } catch (e) { console.error(`  relay:        ${e.message}`); }
}).catch(e => { console.error('failed to start:', e.message); process.exit(1); });
process.on('SIGINT', () => b.stop().then(() => process.exit(0)));
process.on('SIGTERM', () => b.stop().then(() => process.exit(0)));

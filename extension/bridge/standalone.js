#!/usr/bin/env node
'use strict';
// Run the bridge without VS Code:
//   node bridge/standalone.js [--port 8765] [--host 0.0.0.0] [--install-hooks] [--pair] [--allow-bypass]
// VS Code tabs still sync if live sync was set up by the extension; otherwise sessions you start
// from the phone run on the bridge, and terminal sessions are mirrored through hooks.
const os = require('os');
const { Bridge } = require('./server');
const hooks = require('./hooks');

const args = process.argv.slice(2);
const arg = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const port = parseInt(arg('port', 8765), 10);
const host = arg('host', '0.0.0.0');

const b = new Bridge({
  port, host, claudePath: arg('claude', 'claude'), allowBypass: args.includes('--allow-bypass'),
  workspaceFolders: () => [process.cwd()],
  log: m => console.log(new Date().toISOString().slice(11, 19), m),
});
if (args.includes('--install-hooks')) { hooks.install(port, b.hookToken); console.log('hooks installed in', hooks.SETTINGS); }
b.hookStatus = () => hooks.status(port, b.hookToken);
b.on('paired', d => console.log(`paired: ${d.name}`));
b.start().then(() => {
  console.log(`Claude Remote bridge on http://${host}:${port}  (claude: ${b.claudePath})`);
  const addrs = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal && !/^(docker|br-|veth)/.test(name)) addrs.push(`${a.address}:${port}`);
  if (host === '0.0.0.0' && addrs.length) console.log(`  reachable at: ${addrs.join(', ')}`);
  console.log(`  local UI:     http://127.0.0.1:${port}/#token=${encodeURIComponent(b.auth.localToken)}`);
  if (args.includes('--pair')) { const c = b.auth.newPairingCode(); console.log(`  pairing code: ${c.code} (valid 5 minutes)`); }
  console.log(`  hooks: ${b.hookStatus()}`);
}).catch(e => { console.error('failed to start:', e.message); process.exit(1); });
process.on('SIGINT', () => b.stop().then(() => process.exit(0)));
process.on('SIGTERM', () => b.stop().then(() => process.exit(0)));

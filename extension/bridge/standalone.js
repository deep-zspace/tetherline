#!/usr/bin/env node
'use strict';
// Run the bridge without VS Code:  node bridge/standalone.js [--port 8765] [--host 0.0.0.0] [--install-hooks]
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Bridge } = require('./server');
const hooks = require('./hooks');

const args = process.argv.slice(2);
const arg = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const cfgFile = arg('config', path.join(os.homedir(), '.claude-remote', 'config.json'));

let c = {};
try { c = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch { /* first run */ }
if (!c.token) c.token = crypto.randomBytes(24).toString('base64url');
if (!c.hookToken) c.hookToken = crypto.randomBytes(24).toString('base64url');
fs.mkdirSync(path.dirname(cfgFile), { recursive: true, mode: 0o700 });
fs.writeFileSync(cfgFile, JSON.stringify(c, null, 2), { mode: 0o600 });

const port = parseInt(arg('port', c.port || 8765), 10);
const host = arg('host', '0.0.0.0');
if (args.includes('--install-hooks')) { hooks.install(port, c.hookToken); console.log('hooks installed in', hooks.SETTINGS); }

const b = new Bridge({
  port, host, token: c.token, hookToken: c.hookToken, away: c.away,
  claudePath: arg('claude', 'claude'), allowBypass: args.includes('--allow-bypass'),
  workspaceFolders: () => [process.cwd()],
  log: m => console.log(new Date().toISOString().slice(11, 19), m),
});
b.hookStatus = () => hooks.status(port, c.hookToken);
b.on('away', on => { c.away = on; fs.writeFileSync(cfgFile, JSON.stringify(c, null, 2), { mode: 0o600 }); });
b.start().then(() => {
  console.log(`Claude Remote bridge on http://${host}:${port}  (claude: ${b.claudePath})`);
  if (host !== '0.0.0.0') console.log(`  http://${host}:${port}/#token=${encodeURIComponent(c.token)}`);
  if (host === '0.0.0.0') for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) if (a.family === 'IPv4' && !a.internal && !/^(docker|br-|veth)/.test(name)) console.log(`  ${name.padEnd(12)} http://${a.address}:${port}/#token=${encodeURIComponent(c.token)}`);
  }
  console.log(`  hooks: ${b.hookStatus()}${b.hookStatus() !== 'current' ? '  (run with --install-hooks to mirror desktop sessions)' : ''}`);
}).catch(e => { console.error('failed to start:', e.message); process.exit(1); });
process.on('SIGINT', () => b.stop().then(() => process.exit(0)));
process.on('SIGTERM', () => b.stop().then(() => process.exit(0)));

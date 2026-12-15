#!/usr/bin/env node
'use strict';
// Tetherline background service: keeps this computer reachable while VS Code is closed.
//
//   node bridge/service.js [--port 8765] [--host 0.0.0.0] [--claude claude]
//
// The VS Code extension installs it as a user service (systemd on Linux, launchd on macOS) when you
// choose "Keep running when VS Code is closed". It hosts the same bridge the extension hosts, with the
// same keys, paired phones and relay sign-in (all in ~/.tetherline), so phones see no difference.
//
// Only one process can host the bridge. The service hosts it whenever nobody else does, and hands it
// back as soon as a VS Code window asks (and nothing is mid-turn), so VS Code keeps its tabs, pairing
// screen and approval prompts while it is open. With VS Code closed, sessions you start from the phone
// run here, and a new phone is approved from a phone you already approved (it compares the safety code).
const http = require('http');
const { Bridge } = require('./server');
const hooks = require('./hooks');

const args = process.argv.slice(2);
const arg = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const port = parseInt(arg('port', 8765), 10);
const host = arg('host', '0.0.0.0');
const claude = arg('claude', 'claude');
const POLL_MS = 5000;
const AFTER_YIELD_MS = 30000;   // give VS Code time to take over before trying again
const log = m => console.log(new Date().toISOString().slice(0, 19).replace('T', ' '), m);

let bridge = null, starting = false, yieldedAt = 0, yieldTimer = null, stopping = false;

function pingOurs() {
  return new Promise(resolve => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/ping', timeout: 2000 }, res => {
      let d = ''; res.on('data', c => { d += c; }); res.on('end', () => { try { resolve(JSON.parse(d).app === 'tetherline'); } catch { resolve(false); } });
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

async function tryHost() {
  if (bridge || starting || stopping) return;
  if (Date.now() - yieldedAt < AFTER_YIELD_MS) return;
  if (await pingOurs()) return;   // a VS Code window hosts it: nothing to do
  starting = true;
  const b = new Bridge({ port, host, claudePath: claude, service: true, workspaceFolders: () => [], log });
  b.hookStatus = () => hooks.status(port, b.hookToken);
  try { await b.start(); }
  catch (e) {
    starting = false;
    if (e.code !== 'EADDRINUSE') log(`could not start: ${e.message}`);
    return;
  }
  starting = false;
  bridge = b;
  log(`hosting the bridge on ${host}:${port} (claude: ${b.claudePath})${b.relay.signedIn ? ', relay signed in' : ''}`);
  b.relay.on('approval', a => log(`"${a.name}" asks to connect: approve it from a phone you already approved (safety code ${a.code})`));
  b.on('host-wanted', () => handOver('a VS Code window opened'));
  // A window that connected before we noticed still wants it.
  for (const w of b.live.windows.values()) if (w.canHost) { handOver('a VS Code window is open'); break; }
}

/** Stop hosting so VS Code can, once nothing would be interrupted. */
function handOver(why) {
  const b = bridge;
  if (!b || b !== bridge) return;
  clearTimeout(yieldTimer);
  if (![...b.live.windows.values()].some(w => w.canHost)) return;   // the window went away again
  if (!b.canYield()) { yieldTimer = setTimeout(() => handOver(why), 5000); return; }
  bridge = null; yieldedAt = Date.now();
  log(`${why}: handing the bridge to VS Code`);
  b.stop().catch(e => log(`stop: ${e.message}`));
}

async function shutdown() {
  stopping = true;
  clearTimeout(yieldTimer);
  if (bridge) { const b = bridge; bridge = null; try { await b.stop(); } catch { /* ignore */ } }
  process.exit(0);
}

log(`Tetherline service started (port ${port})`);
tryHost();
setInterval(tryHost, POLL_MS);
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

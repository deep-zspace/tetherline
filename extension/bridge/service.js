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
const fs = require('fs');
const path = require('path');

// An update from the extension arrives as <service>-next: switch to it before loading anything, then exit
// so systemd/launchd start the new code. (The running copy is never changed under a live bridge.)
(function takeUpdate() {
  const dir = path.dirname(__dirname), next = dir + '-next';
  if (!fs.existsSync(path.join(next, 'bridge', 'service.js'))) return;
  const old = `${dir}-old-${process.pid}`;
  try { fs.renameSync(dir, old); } catch (e) { console.error('update failed:', e.message); return; }
  try { fs.renameSync(next, dir); }
  catch (e) { try { fs.renameSync(old, dir); } catch { /* nothing more to do */ } console.error('update failed, kept the current version:', e.message); return; }
  try { fs.rmSync(old, { recursive: true, force: true }); } catch { /* leftover folder only */ }
  console.log('switched to the updated files; restarting');
  process.exit(0);
})();

const http = require('http');
const { Bridge, bridgeId } = require('./server');
const { loadConfig, HOME, socketPath } = require('./auth');
const hooks = require('./hooks');

// Settings come from ~/.tetherline/service.json (written by the extension), so changing them never
// requires changing the systemd unit or launch agent. Command-line flags are the fallback.
const args = process.argv.slice(2);
const arg = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
let conf = {};
try { conf = JSON.parse(fs.readFileSync(path.join(HOME, 'service.json'), 'utf8')) || {}; } catch { /* flags only */ }
const num = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : d; };
const port = num(conf.port, num(arg('port', 8765), 8765));
const host = typeof conf.host === 'string' && conf.host ? conf.host : arg('host', '0.0.0.0');
const claude = typeof conf.claude === 'string' && conf.claude ? conf.claude : arg('claude', 'claude');
const holdMinutes = num(conf.holdMinutes, num(arg('hold-minutes', 55), 55));
const idleMinutes = num(conf.idleMinutes, num(arg('idle-minutes', 30), 30));
const allowBypass = conf.allowBypass === true || args.includes('--allow-bypass');
const STOPPED = path.join(HOME, 'stopped');           // "Stop the bridge" in VS Code: stay off
const RESTART = path.join(HOME, 'service-restart');   // new files or settings: restart when idle
const MY_VERSION = (() => { try { return require('../package.json').version; } catch { return null; } })();
const POLL_MS = 5000;
const AFTER_YIELD_MS = 30000;   // give VS Code time to take over before trying again
const log = m => console.log(new Date().toISOString().slice(0, 19).replace('T', ' '), m);

let bridge = null, starting = false, yieldedAt = 0, yieldTimer = null, stopping = false;

/** 'mine' (this computer's bridge: a VS Code window hosts it), 'other' (Tetherline from another environment, e.g. a dev container's forwarded port), or null. */
function ping(p) {
  return new Promise(resolve => {
    const req = http.get({ host: '127.0.0.1', port: p, path: '/api/ping', timeout: 800 }, res => {
      let d = ''; res.on('data', c => { d += c; });
      res.on('end', () => {
        let j; try { j = JSON.parse(d); } catch { return resolve(null); }
        if (j.app !== 'tetherline' && j.app !== 'claude-remote') return resolve(null);
        // Same rule as the extension: bridges older than 0.9.2 have no id; then our own socket decides.
        let mine = false; try { mine = j.id ? j.id === bridgeId(loadConfig().localToken) : fs.existsSync(socketPath(HOME)); } catch { /* unreadable config */ }
        resolve(mine ? 'mine' : 'other');
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

async function tryHost() {
  if (bridge || starting || stopping) return;
  if (Date.now() - yieldedAt < AFTER_YIELD_MS) return;
  if (fs.existsSync(STOPPED)) return;   // stopped from VS Code
  starting = true;                      // also covers the scan: one attempt at a time
  // Same port choice as the VS Code extension: skip ports another environment's Tetherline holds.
  // Our own bridge may already be up on a higher port (a VS Code window took it): look at all of them first.
  const seen = await Promise.all(Array.from({ length: 10 }, (_, k) => ping(port + k)));
  const i = seen.indexOf(null);
  if (seen.includes('mine') || i < 0) { starting = false; return; }   // a VS Code window hosts it, or no port is free
  const use = port + i;
  const b = new Bridge({ port: use, host, claudePath: claude, service: true, holdSeconds: holdMinutes * 60, ownedIdleMinutes: idleMinutes, allowBypass, workspaceFolders: () => [], log });
  b.hookStatus = () => hooks.status(use, b.hookToken);
  try { await b.start(); }
  catch (e) {
    starting = false;
    if (e.code !== 'EADDRINUSE') log(`could not start: ${e.message}`);
    return;
  }
  starting = false;
  bridge = b;
  log(`hosting the bridge on ${host}:${use} (claude: ${b.claudePath})${b.relay.signedIn ? ', relay signed in' : ''}`);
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

/** Stop hosting when VS Code says stop; restart (systemd/launchd start us again) after an update, once idle. */
function housekeeping() {
  const b = bridge;
  if (b && fs.existsSync(STOPPED) && !stopping) {
    bridge = null; log('stopped from VS Code');
    b.stop().catch(e => log(`stop: ${e.message}`));
    return;
  }
  if (fs.existsSync(RESTART) && (!b || b.canYield())) {
    let v = null;
    for (const f of [path.join(path.dirname(__dirname) + '-next', 'package.json'), path.join(__dirname, '..', 'package.json')]) {
      try { v = JSON.parse(fs.readFileSync(f, 'utf8')).version; break; } catch { /* next */ }
    }
    try { fs.rmSync(RESTART, { force: true }); } catch { /* ignore */ }
    log(`restarting for the updated extension (${MY_VERSION} -> ${v || '?'})`);
    shutdown();
  }
}

log(`Tetherline service started (port ${port})`);
tryHost();
setInterval(() => { housekeeping(); tryHost(); }, POLL_MS);
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

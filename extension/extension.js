'use strict';
const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { Bridge, bridgeId } = require('./bridge/server');
const hooks = require('./bridge/hooks');
const { loadConfig, HOME, socketPath, socketDirSafe } = require('./bridge/auth');
const { normalizeUrl: normalizeRelayUrl } = require('./bridge/relay-link');

const BIN_DIR = path.join(HOME, 'bin');
const WRAPPER = path.join(BIN_DIR, 'tetherline-wrap');
const TAP = path.join(BIN_DIR, 'tap.js');
const SOCK = socketPath(HOME);
const CLAUDE_EXT_SETTING = 'claudeProcessWrapper';

let ctx, hostPort = null, bridge = null, status, out, retryTimer, pairingPanel, panel, windowLink = null, remoteState = null, pollTimer = null;

function cfg() { return vscode.workspace.getConfiguration('tetherline'); }
function port() { return bridge && bridge.port ? bridge.port : hostPort || cfg().get('port', 8765); }
function log(msg) { out.appendLine(`[${new Date().toLocaleTimeString()}] ${msg}`); }
function folders() { return (vscode.workspace.workspaceFolders || []).filter(f => f.uri.scheme === 'file').map(f => f.uri.fsPath); }

// =================================================================== activation
async function activate(context) {
  ctx = context;
  setTimeout(checkForUpdate, 20000);
  out = vscode.window.createOutputChannel('Tetherline');
  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  status.command = 'tetherline.menu';
  status.show();
  context.subscriptions.push(out, status);

  const reg = (id, fn) => context.subscriptions.push(vscode.commands.registerCommand(id, fn));
  reg('tetherline.menu', menu);
  reg('tetherline.showPairing', showPairing);
  reg('tetherline.openPanel', openPanel);
  reg('tetherline.manageDevices', manageDevices);
  reg('tetherline.toggleAway', toggleAway);
  reg('tetherline.installHooks', installHooks);
  reg('tetherline.uninstallHooks', uninstallHooks);
  reg('tetherline.openInBrowser', () => vscode.env.openExternal(vscode.Uri.parse(`http://127.0.0.1:${port()}/#token=${encodeURIComponent(loadConfig().localToken)}`)));
  reg('tetherline.start', async () => { await ctx.globalState.update('bridgeStopped', false); setStoppedFlag(false); startServer(true); });
  reg('tetherline.stop', async () => {
    await ctx.globalState.update('bridgeStopped', true);
    setStoppedFlag(true);   // the background service sees this too and stays off
    await stopServer();
    vscode.window.showInformationMessage(`Tetherline stopped${serviceInstalled() ? ' (the background service stays off too)' : ''}. Start it again from the Remote menu.`);
  });
  reg('tetherline.showLog', () => out.show());
  reg('tetherline.relaySignIn', relaySignIn);
  reg('tetherline.relaySignOut', relaySignOut);
  reg('tetherline.relayPhones', relayPhones);
  reg('tetherline.serviceOn', serviceOn);
  reg('tetherline.serviceOff', serviceOff);

  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => announceFolders()));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
    if (['port', 'host', 'claudePath', 'holdMinutes', 'idleMinutes', 'allowBypassPermissions'].some(k => e.affectsConfiguration('tetherline.' + k))) {
      try { refreshService(); } catch (err) { log(`background service: ${err.message}`); }
    }
    if (e.affectsConfiguration('tetherline.port') || e.affectsConfiguration('tetherline.host') || e.affectsConfiguration('tetherline.allowBypassPermissions')) {
      vscode.window.showInformationMessage('Tetherline: restart the bridge to apply the change.', 'Restart').then(a => { if (a === 'Restart') stopServer().then(() => startServer(true)); });
    }
    if (e.affectsConfiguration('claudeCode.' + CLAUDE_EXT_SETTING)) { ensureSync().catch(err => log(`sync: ${err.message}`)); render(); }
  }));

  try { installWrapperFiles(); } catch (e) { log(`could not install wrapper: ${e.message}`); }
  setStoppedFlag(!!ctx.globalState.get('bridgeStopped'));   // the background service follows this window's Stop
  try { refreshService(); } catch (e) { log(`background service: ${e.message}`); }
  if (cfg().get('autoStart', true) && !ctx.globalState.get('bridgeStopped')) await startServer(false);
  render();
  await ensureSync();
}

async function deactivate() {
  clearTimeout(retryTimer); clearInterval(pollTimer);
  if (windowLink) windowLink.close();
  await stopServer();
}

// =================================================================== live sync (process wrapper)
function nodeRuntime() {
  // VS Code's own runtime (Electron in Node mode). Prefer stable paths that survive updates.
  return process.execPath
    .replace(/^\/snap\/code\/\d+\//, '/snap/code/current/')
    .replace(/^\/snap\/code-insiders\/\d+\//, '/snap/code-insiders/current/');
}

function shQuote(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }

function installWrapperFiles() {
  if (process.platform === 'win32') return;   // Unix-only (sh wrapper + Unix socket)
  fs.mkdirSync(BIN_DIR, { recursive: true, mode: 0o700 });
  const chain = ctx.globalState.get('chainWrapper') || '';
  writeAtomic(TAP, fs.readFileSync(path.join(ctx.extensionPath, 'bridge', 'tap.js')), 0o600);
  const script = `#!/bin/sh
# Tetherline process wrapper, installed by the Tetherline VS Code extension.
# The Claude Code extension runs: <this script> <claude binary> <flags...>
# We run Claude through the Tetherline tap so your phone can drive the same session.
# If anything is missing, Claude runs exactly as it would without us.
TAP=${shQuote(TAP)}
NODE=${shQuote(nodeRuntime())}
${chain ? `TETHERLINE_CHAIN=${shQuote(chain)}; export TETHERLINE_CHAIN` : ''}
if [ -f "$TAP" ] && [ -x "$NODE" ]; then ELECTRON_RUN_AS_NODE=1 exec "$NODE" "$TAP" "$@"; fi
if [ -f "$TAP" ] && command -v node >/dev/null 2>&1; then exec node "$TAP" "$@"; fi
${chain ? 'exec "$TETHERLINE_CHAIN" "$@"' : 'exec "$@"'}
`;
  writeAtomic(WRAPPER, script, 0o700);
}

function writeAtomic(file, data, mode) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, data, { mode });
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, file);
}

function syncStatus() {
  const v = vscode.workspace.getConfiguration('claudeCode').get(CLAUDE_EXT_SETTING);
  if (!v) return 'off';
  if (path.resolve(String(v)) === WRAPPER) return fs.existsSync(WRAPPER) ? 'on' : 'broken';
  return 'other';
}

/** Live sync is always on: every Claude tab runs through the Tetherline wrapper. */
async function ensureSync() {
  if (!vscode.extensions.getExtension('anthropic.claude-code')) return;
  if (process.platform === 'win32') {
    // Live sync needs a Unix shell and socket; never leave Claude Code pointing at a script Windows can't run.
    if (syncStatus() === 'on' || syncStatus() === 'broken') await vscode.workspace.getConfiguration('claudeCode').update(CLAUDE_EXT_SETTING, undefined, vscode.ConfigurationTarget.Global);
    return;
  }
  if (!cfg().get('liveSync', true)) return;   // settings-file escape hatch; there is no UI toggle
  const st = syncStatus();
  if (st === 'on') return;
  if (st === 'other') {
    // Keep the user's own wrapper working: Tetherline runs Claude through it.
    const prev = String(vscode.workspace.getConfiguration('claudeCode').get(CLAUDE_EXT_SETTING) || '');
    // The pre-0.5 Claude Remote wrapper is our own old copy, never a wrapper to chain.
    const legacy = path.basename(prev) === 'claude-remote-wrap';
    if (prev && prev !== WRAPPER && !legacy) { await ctx.globalState.update('chainWrapper', prev); log(`chaining your existing Claude process wrapper: ${prev}`); }
  }
  try { installWrapperFiles(); } catch (e) { log(`could not install the wrapper: ${e.message}`); return; }
  await vscode.workspace.getConfiguration('claudeCode').update(CLAUDE_EXT_SETTING, WRAPPER, vscode.ConfigurationTarget.Global);
  log(`live sync on: claudeCode.${CLAUDE_EXT_SETTING} = ${WRAPPER}`);
  render();
  if (!ctx.globalState.get('syncAnnounced')) {
    await ctx.globalState.update('syncAnnounced', true);
    const a = await vscode.window.showInformationMessage('Tetherline is on: every Claude tab is now live-synced with your phone. Tabs that were already open switch over after their current reply.', 'Pair phone');
    if (a === 'Pair phone') showPairing();
  }
}

// =================================================================== window agent
// Lets the bridge open Claude tabs in this window (resume a session, or start a new one).
const windowAgent = {
  get folders() { return folders(); },
  async openSession(sessionId) {
    if (!/^[\w-]{1,80}$/.test(sessionId)) throw new Error('bad session id');
    await vscode.commands.executeCommand('claude-vscode.editor.open', sessionId);
    return { ok: true };
  },
  async newSession() {
    await vscode.commands.executeCommand('claude-vscode.editor.open');
    return { ok: true };
  },
};

/** ~/.tetherline/stopped: "Stop the bridge" holds for every host on this computer, including the background service. */
const STOPPED_FILE = path.join(HOME, 'stopped');
function setStoppedFlag(on) {
  try { if (on) fs.writeFileSync(STOPPED_FILE, '1', { mode: 0o600 }); else fs.rmSync(STOPPED_FILE, { force: true }); } catch (e) { log(`stop flag: ${e.message}`); }
}

/** Secondary windows register with the bridge that another window hosts. */
function connectWindowLink() {
  if (windowLink || bridge) return;
  let token;
  try { token = loadConfig().hookToken; } catch { return; }
  // The secret only goes to a socket in a folder that is ours and private (like tap.js checks).
  if (!socketDirSafe(SOCK)) { log('the bridge socket folder is not private: not connecting to it'); return; }
  const sock = net.connect(SOCK);
  let linked = false;
  sock.on('connect', () => { linked = true; });
  windowLink = { close: () => { try { sock.destroy(); } catch { /* ignore */ } windowLink = null; }, sock };
  let buf = '';
  sock.setEncoding('utf8');
  // canHost: a background service hosting the bridge hands it to this window (see bridge/service.js).
  sock.on('connect', () => sock.write(JSON.stringify({ t: 'hello', kind: 'window', token, folders: folders(), label: vscode.workspace.name || 'VS Code', canHost: !ctx.globalState.get('bridgeStopped') && cfg().get('autoStart', true) }) + '\n'));
  sock.on('data', async d => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
      let m; try { m = JSON.parse(line); } catch { continue; }
      try {
        if (m.op === 'open') await windowAgent.openSession(m.sessionId);
        else if (m.op === 'new') await windowAgent.newSession();
        sock.write(JSON.stringify({ t: 'ack', cid: m.cid }) + '\n');
      } catch (e) { sock.write(JSON.stringify({ t: 'ack', cid: m.cid, error: e.message }) + '\n'); }
    }
  });
  sock.on('error', () => { /* close follows */ });
  sock.on('close', () => {
    windowLink = null;
    // The host went away (VS Code window closed, or the background service handed over): try to host now.
    // A link that never connected just waits for the regular retry, so a missing socket can't spin.
    if (linked && !bridge && !ctx.globalState.get('bridgeStopped')) { clearTimeout(retryTimer); retryTimer = setTimeout(() => startServer(false), 400 + Math.random() * 600); }
  });
}

function announceFolders() {
  if (windowLink && windowLink.sock) try { windowLink.sock.write(JSON.stringify({ t: 'folders', folders: folders() }) + '\n'); } catch { /* ignore */ }
  if (bridge) bridge.broadcastState();
}

/** Another window or the background service hosts this computer's bridge: register this window with it. */
function linkToHost(p) {
  hostPort = p;
  log(`this computer's bridge runs elsewhere (port ${p}); registering this window with it`);
  connectWindowLink();
  clearInterval(pollTimer);
  pollTimer = setInterval(pollRemote, 5000);
  pollRemote();
  retryTimer = setTimeout(() => { if (!ctx.globalState.get('bridgeStopped')) startServer(false); }, 15000);
  render();
}

/**
 * Terminal hooks written before 0.9.3 have a fixed port. If this bridge got another one (a dev container's
 * forwarded bridge holds the usual port), they would reach the wrong bridge: offer to update them.
 */
async function checkHooksPort(b) {
  let st; try { st = hooks.status(b.port, b.hookToken); } catch { return; }
  if (st !== 'stale' || ctx.globalState.get('hooksPortAsked') === b.port) return;
  await ctx.globalState.update('hooksPortAsked', b.port);   // ask once per port, not on every restart
  const a = await vscode.window.showWarningMessage('Tetherline: the hooks that mirror terminal sessions are out of date (they may point at another port or an old secret file), so terminal sessions may not reach your phone. Update them?', 'Update hooks');
  if (a === 'Update hooks' && bridge === b) { try { hooks.install(b.port, b.hookToken); render(); } catch (e) { vscode.window.showErrorMessage('Tetherline: ' + e.message); } }
}

// =================================================================== bridge server
/** One start at a time per window (activation, the Start command and retries can overlap). */
let starting = null;
function startServer(userAsked, tryPort) {
  if (starting) { if (userAsked) starting.then(() => { if (bridge) vscode.window.showInformationMessage('Tetherline is running.'); }); return starting; }
  const run = startServerNow(userAsked, tryPort);
  starting = run;
  run.finally(() => { if (starting === run) starting = null; });
  return run;
}
async function startServerNow(userAsked, tryPort) {
  if (bridge) { if (userAsked) vscode.window.showInformationMessage('Tetherline is already running.'); return; }
  clearTimeout(retryTimer);
  if (!tryPort) {
    // This computer's bridge may already run on a fallback port (another window, or the background
    // service): join it as a window instead of starting a second one. All ports at once, so it's quick.
    const base = cfg().get('port', 8765);
    const who = await Promise.all(Array.from({ length: 10 }, (_, k) => pingBridge(base + k, 800)));
    const k = who.indexOf('mine');
    if (bridge) return;
    if (k >= 0) return linkToHost(base + k);
  }
  const want = tryPort || cfg().get('port', 8765);
  const b = new Bridge({
    port: want,
    host: cfg().get('host', '0.0.0.0'),
    claudePath: cfg().get('claudePath', 'claude'),
    holdSeconds: cfg().get('holdMinutes', 55) * 60,
    ownedIdleMinutes: cfg().get('idleMinutes', 30),
    allowBypass: cfg().get('allowBypassPermissions', false),
    away: undefined,   // ~/.tetherline/away, shared with the background service
    workspaceFolders: folders,
    windowAgent,
    log,
  });
  b.hookStatus = () => hooks.status(port(), b.hookToken);
  hooks.refreshHeader(b.hookToken);
  b.syncStatus = syncStatus;
  try {
    await b.start();
  } catch (e) {
    if (e.code === 'EADDRINUSE') {
      const who = await pingBridge(want);
      const base = cfg().get('port', 8765);
      if (who === 'other' && want < base + 9) {
        // Tetherline from another environment holds the port: typically a dev container whose port VS Code
        // forwarded to this computer. Both are separate computers to the phone, so take the next port here.
        if (want === base) log(`port ${base} is Tetherline from another environment (a dev container's forwarded port?); trying ${want + 1}`);
        return startServerNow(userAsked, want + 1);
      }
      if (who === 'mine') hostPort = want;
      const ours = who === 'mine';
      if (!ours) {
        const why = who === 'other' ? `ports ${base}–${want} are used by Tetherline in other environments` : `port ${want} is used by another program`;
        log(why);
        if (userAsked || !ctx.globalState.get('portWarned')) {
          await ctx.globalState.update('portWarned', true);
          vscode.window.showErrorMessage(`Tetherline: ${why}. Pick another port in Settings (tetherline.port).`);
        }
        // The port may free up (a container stops): keep trying quietly.
        retryTimer = setTimeout(() => { if (!ctx.globalState.get('bridgeStopped')) startServer(false); }, 30000);
        render();
        return;
      }
      return linkToHost(want);
    } else {
      log(`failed to start: ${e.message}`);
      vscode.window.showErrorMessage(`Tetherline could not start: ${e.message}`);
    }
    render();
    return;
  }
  bridge = b;
  remoteState = null;
  checkHooksPort(b);
  clearInterval(pollTimer);
  if (windowLink) windowLink.close();
  log(`bridge listening on ${cfg().get('host', '0.0.0.0')}:${port()} (claude: ${b.claudePath})`);
  b.on('state', render);
  if (ctx.globalState.get('away')) { ctx.globalState.update('away', undefined); if (!b.away) b.setAway(true); }   // pre-0.9.3 setting
  b.on('pending', p => notifyPending(p));
  b.on('paired', d => {
    vscode.window.showInformationMessage(`Tetherline: "${d.name}" is paired.`);
    if (pairingPanel) pairingPanel.dispose();
  });
  // Only this window hosts the bridge, so only this window runs the relay link and asks for approvals.
  b.relay.on('status', render);
  b.relay.on('approval', a => askRelayApproval(b, a));
  b.relay.on('signed-out', e => {
    if (e.reason !== 'user') {
      // The relay can't wipe this computer: its key and approved phones stay until you choose.
      vscode.window.showWarningMessage(`Tetherline: signed out of the relay (${e.reason}). Approved phones are kept for when you sign in again.`, 'Sign in', 'Forget approved phones').then(x => {
        if (x === 'Sign in') relaySignIn();
        else if (x === 'Forget approved phones' && bridge === b) b.relay.signOut().then(render);
      });
    }
    render();
  });
  render();
}

async function stopServer() {
  clearTimeout(retryTimer);
  if (!bridge) return;
  const b = bridge; bridge = null;
  await b.stop();
  log('bridge stopped');
  render();
}

function api(method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({ host: '127.0.0.1', port: port(), path: p, method, headers: { Authorization: 'Bearer ' + loadConfig().localToken, 'Content-Type': 'application/json' }, timeout: 4000 }, res => {
      let s = ''; res.on('data', d => s += d); res.on('end', () => { try { resolve(JSON.parse(s || '{}')); } catch (e) { reject(e); } });
    });
    req.on('error', reject); req.on('timeout', () => req.destroy(new Error('timeout')));
    if (data) req.write(data);
    req.end();
  });
}

/**
 * Who answers on a port: 'mine' (this computer's bridge, hosted by another window or the background
 * service), 'other' (Tetherline from another environment, e.g. a dev container's forwarded port), or
 * null (another program, or nothing).
 */
function pingBridge(p, timeout = 2000) {
  return new Promise(resolve => {
    const req = http.get({ host: '127.0.0.1', port: p || cfg().get('port', 8765), path: '/api/ping', timeout }, res => {
      let d = ''; res.on('data', c => d += c);
      res.on('end', () => {
        let j; try { j = JSON.parse(d); } catch { return resolve(null); }
        if (!['tetherline', 'claude-remote'].includes(j.app)) return resolve(null);
        let mine;
        try { mine = j.id ? j.id === bridgeId(loadConfig().localToken) : fs.existsSync(SOCK); } catch { mine = false; }
        resolve(mine ? 'mine' : 'other');
      });
    });
    req.on('error', () => resolve(null)); req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

async function pollRemote() {
  if (bridge) return;
  try { const st = await api('GET', '/api/state'); remoteState = st && Array.isArray(st.pending) && Array.isArray(st.sessions) ? st : null; } catch { remoteState = null; }
  if (!windowLink) connectWindowLink();
  render();
}

function currentState() { return bridge ? bridge.snapshot() : remoteState; }

function render() {
  if (!status) return;
  const st = currentState();
  const sync = syncStatus();
  if (!st) {
    status.text = '$(debug-disconnect) Remote';
    status.tooltip = 'Tetherline: bridge not running. Click for options.';
    status.backgroundColor = undefined;
    return;
  }
  const pending = st.pending.length;
  status.text = `$(${sync === 'on' ? 'broadcast' : 'radio-tower'}) Remote${st.phones ? ` · ${st.phones}📱` : ''}${pending ? ` · ${pending} waiting` : ''}`;
  status.tooltip = [
    `Tetherline${bridge ? '' : st.service ? ' (hosted by the background service)' : ' (hosted by another window)'}`,
    `Live sync with Claude tabs: ${sync === 'on' ? 'on' : 'reconnecting'}`,
    `Phones connected: ${st.phones}`,
    `Terminal sessions (hooks): ${st.hooks === 'current' ? 'mirrored' : 'not mirrored'}${st.away ? ', away mode on' : ''}`,
    `Relay (use anywhere): ${relaySummary()}`,
    'Click for options',
  ].join('\n');
  status.backgroundColor = pending ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
}

async function menu() {
  const st = currentState();
  const sync = syncStatus();
  const hooked = st && st.hooks === 'current';
  const rs = bridge ? bridge.relay.status() : null;
  const relayItems = !bridge ? [] : rs.signedIn
    ? [
      { label: `$(github) Signed in as @${rs.login} · ${plural(rs.trusted, 'phone')}`, detail: `Relay ${rs.connected ? 'connected' : 'reconnecting'} (${rs.url}). See and revoke approved phones`, cmd: 'tetherline.relayPhones' },
      { label: '$(sign-out) Sign out of the relay', cmd: 'tetherline.relaySignOut' },
    ]
    : [{ label: '$(github) Sign in with GitHub (use anywhere)', detail: 'Reach this computer from anywhere through a relay, end-to-end encrypted', cmd: 'tetherline.relaySignIn' }];
  const items = [
    { label: '$(device-mobile) Pair a phone', detail: 'Shows a one-time code and QR code', cmd: 'tetherline.showPairing' },
    ...relayItems,
    { label: '$(layout-panel-right) Open the Tetherline panel', detail: 'The phone app, inside VS Code', cmd: 'tetherline.openPanel' },
    { label: '$(key) Paired devices…', detail: 'See and revoke phones', cmd: 'tetherline.manageDevices' },
    { label: '$(terminal) ' + (hooked ? 'Stop mirroring terminal sessions' : 'Mirror terminal sessions too (hooks)'), detail: 'For `claude` running in a terminal', cmd: hooked ? 'tetherline.uninstallHooks' : 'tetherline.installHooks' },
    ...(hooked ? [{ label: st.away ? '$(eye) Away mode off (terminal sessions)' : '$(eye-closed) Away mode on (terminal sessions)', cmd: 'tetherline.toggleAway' }] : []),
    { label: '$(globe) Open in a browser', cmd: 'tetherline.openInBrowser' },
    serviceInstalled()
      ? { label: '$(circle-slash) Stop running in the background', detail: 'This computer is reachable only while VS Code is open', cmd: 'tetherline.serviceOff' }
      : { label: '$(server-process) Keep running when VS Code is closed', detail: 'Start sessions from your phone any time this computer is on', cmd: 'tetherline.serviceOn' },
    bridge ? { label: '$(debug-stop) Stop the bridge', cmd: 'tetherline.stop' } : { label: '$(play) Start the bridge', cmd: 'tetherline.start' },
    { label: '$(output) Show log', cmd: 'tetherline.showLog' },
  ];
  const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Tetherline' });
  if (pick) vscode.commands.executeCommand(pick.cmd);
}

async function toggleAway() {
  if (bridge) { bridge.setAway(!bridge.away); return; }
  try { const st = await api('GET', '/api/state'); await api('POST', '/api/away', { on: !st.away }); pollRemote(); }
  catch (e) { vscode.window.showErrorMessage('Tetherline: bridge not reachable: ' + e.message); }
}

function installHooks() {
  try {
    hooks.install(port(), loadConfig().hookToken);
    vscode.window.showInformationMessage('Tetherline: terminal sessions are mirrored now (hooks added to ~/.claude/settings.json, backup saved next to it). Restart running terminal sessions.');
    render();
  } catch (e) { vscode.window.showErrorMessage('Tetherline: ' + e.message); }
}
function uninstallHooks() {
  try { hooks.uninstall(); vscode.window.showInformationMessage('Tetherline: hooks removed.'); render(); }
  catch (e) { vscode.window.showErrorMessage('Tetherline: ' + e.message); }
}

async function manageDevices() {
  if (!bridge) { vscode.window.showWarningMessage('Open this from the VS Code window that hosts the Tetherline bridge.'); return; }
  const devices = bridge.auth.devices();
  const fmt = t => t ? new Date(t).toLocaleString() : 'never';
  const items = devices.map(d => ({ label: `$(device-mobile) ${d.name}`, description: d.lastIp || '', detail: `Paired ${fmt(d.created)} · last seen ${fmt(d.lastSeen)}`, id: d.id, name: d.name }));
  items.push({ label: '$(add) Pair another phone', id: '__pair' });
  if (devices.length) items.push({ label: '$(trash) Revoke all devices', id: '__all' });
  const pick = await vscode.window.showQuickPick(items, { placeHolder: devices.length ? 'Select a device to revoke it' : 'No paired devices yet' });
  if (!pick) return;
  if (pick.id === '__pair') return showPairing();
  if (pick.id === '__all') {
    if (await vscode.window.showWarningMessage('Revoke every paired device? They will need to pair again.', { modal: true }, 'Revoke all') === 'Revoke all') { bridge.revokeAllDevices(); vscode.window.showInformationMessage('All devices revoked.'); }
    return;
  }
  if (await vscode.window.showWarningMessage(`Revoke "${pick.name}"? It is disconnected immediately.`, { modal: true }, 'Revoke') === 'Revoke') {
    bridge.auth.revoke(pick.id); bridge.dropDevice(pick.id); vscode.window.showInformationMessage('Device revoked.');
  }
}

function notifyPending(p) {
  if (!cfg().get('desktopNotifications', true) || p.kind === 'waiting' || !bridge) return;
  // VS Code tabs show their own prompt; only surface prompts from phone-run and terminal sessions.
  if (bridge.tapFor(p.sessionId)) return;
  const s = bridge.sessions.get(p.sessionId);
  const where = s && s.title ? ` (${s.title.slice(0, 40)})` : '';
  if (p.kind === 'question') { vscode.window.showInformationMessage(`📱 Claude asked a question${where}. Answer it on your phone.`); return; }
  const i = p.input || {};
  const summary = String(i.command || i.file_path || i.url || i.pattern || i.description || (p.tool === 'ExitPlanMode' ? 'plan ready for review' : '')).replace(/\s+/g, ' ').slice(0, 120);
  vscode.window.showWarningMessage(`📱 Claude wants to use ${p.tool}${where}: ${summary}`, 'Allow', 'Deny').then(a => {
    if (a && bridge) bridge.resolvePending(p.id, { action: a === 'Allow' ? 'allow' : 'deny', from: 'desktop' });
  });
}

// =================================================================== relay (use anywhere)
function plural(n, word) { return `${n} ${word}${n === 1 ? '' : 's'}`; }
/** Quick pick labels render $(icon) syntax: names from other devices must not. */
function safeLabel(s) { return String(s || '').replace(/\$\(/g, '$\u2009('); }

function relaySummary() {
  if (!bridge) return remoteState ? 'managed by the window that hosts the bridge' : 'bridge not running';
  const r = bridge.relay.status();
  if (r.remembered) return 'signed out by the relay (approved phones kept until you sign in again)';
  if (!r.signedIn) return 'not signed in';
  return `signed in as @${r.login}, ${r.connected ? 'connected' : 'reconnecting'}, ${plural(r.trusted, 'approved phone')}${r.pending ? `, ${r.pending} waiting for approval` : ''}`;
}

function needHostWindow() {
  if (bridge) return false;
  vscode.window.showWarningMessage(remoteState ? 'Use this from the VS Code window that hosts the Tetherline bridge.' : 'The Tetherline bridge is not running.');
  return true;
}

async function relaySignIn() {
  if (needHostWindow()) return;
  let url = normalizeRelayUrl(cfg().get('relayUrl', ''));
  if (!url) {
    const typed = await vscode.window.showInputBox({
      title: 'Tetherline: relay address',
      prompt: 'The Tetherline relay this computer and your phone use (self-hosted or shared). It only ever sees encrypted messages.',
      placeHolder: 'https://relay.example.com',
      ignoreFocusOut: true,
      validateInput: v => normalizeRelayUrl(v) ? null : 'Use an https:// address',
    });
    url = normalizeRelayUrl(typed);
    if (!url) return;
    const save = await vscode.window.showInformationMessage(`Save ${url} as your relay (setting tetherline.relayUrl)?`, 'Save', 'Not now');
    if (save === 'Save') await cfg().update('relayUrl', url, vscode.ConfigurationTarget.Global);
  }
  if (!bridge) return;
  const b = bridge;
  try {
    // GitHub's device flow with the relay's own GitHub app: you enter a short code on github.com.
    // No GitHub token passes through VS Code or this extension (the relay accepts no other kind).
    const st = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Tetherline: signing in with GitHub', cancellable: true }, (progress, cancel) => {
      const ac = new AbortController();
      cancel.onCancellationRequested(() => ac.abort());
      return b.relay.signIn({
        url, name: os.hostname(), signal: ac.signal,
        onCode: async c => {
          const go = await vscode.window.showInformationMessage(`Sign in to the Tetherline relay with GitHub. Enter this code on GitHub: ${c.userCode}`, {
            modal: true, detail: `GitHub opens at ${c.verificationUri}. The code is copied for you and expires in ${Math.round(c.expiresIn / 60000)} minutes.`,
          }, 'Copy & Open GitHub');
          if (go !== 'Copy & Open GitHub') throw new Error('Sign-in cancelled');
          await vscode.env.clipboard.writeText(c.userCode);
          await vscode.env.openExternal(vscode.Uri.parse(c.verificationUri));
          progress.report({ message: `waiting for code ${c.userCode} on github.com…` });
        },
      });
    });
    vscode.window.showInformationMessage(`Tetherline: signed in as @${st.login}. Sign in on your phone with the same GitHub account; you approve each phone here once.`);
  } catch (e) {
    log(`relay sign-in failed: ${e.message}`);
    if (e.message !== 'Sign-in cancelled') vscode.window.showErrorMessage(`Tetherline: relay sign-in failed: ${e.message}`);
  }
  render();
}

async function relaySignOut() {
  if (needHostWindow()) return;
  if (!bridge.relay.signedIn && !bridge.relay.remembered) { vscode.window.showInformationMessage('Tetherline: not signed in to a relay.'); return; }
  const ok = await vscode.window.showWarningMessage('Sign out of the relay? Phones can no longer reach this computer from anywhere, and every phone must be approved again after you sign back in.', { modal: true }, 'Sign out');
  if (ok !== 'Sign out' || !bridge) return;
  await bridge.relay.signOut();
  vscode.window.showInformationMessage('Tetherline: signed out of the relay.');
  render();
}

async function relayPhones() {
  if (needHostWindow()) return;
  const r = bridge.relay.status();
  if (!r.signedIn) {
    if (await vscode.window.showInformationMessage('Tetherline: sign in with GitHub first to use Tetherline from anywhere.', 'Sign in') === 'Sign in') relaySignIn();
    return;
  }
  const fmt = t => t ? new Date(t).toLocaleString() : 'unknown';
  const items = bridge.relay.trustedPhones().map(p => ({
    label: `$(device-mobile) ${safeLabel(p.name)}`,
    description: p.keyChanged ? 'key changed: needs approval again' : p.connected ? 'connected' : p.online ? 'online' : 'offline',
    detail: `Approved ${fmt(p.approvedAt)}${p.login ? ` · @${p.login}` : ''}`,
    id: p.id, name: p.name,
  }));
  items.push({ label: '$(sign-out) Sign out of the relay', id: '__signout' });
  const pick = await vscode.window.showQuickPick(items, { placeHolder: items.length > 1 ? `Signed in as @${r.login}. Select a phone to revoke it` : `Signed in as @${r.login}. No approved phones yet: sign in on your phone with the same GitHub account` });
  if (!pick) return;
  if (pick.id === '__signout') return relaySignOut();
  if (await vscode.window.showWarningMessage(`Revoke "${safeLabel(pick.name)}"? It is disconnected immediately and must be approved again.`, { modal: true }, 'Revoke') === 'Revoke' && bridge) {
    bridge.relay.revoke(pick.id);
    vscode.window.showInformationMessage('Phone revoked.');
  }
}

/** Every relay phone is approved here once, after comparing the safety code with the phone. */
async function askRelayApproval(b, a) {
  // Device names come from the relay: keep them short and quote-free so a name can't pose as part of the question.
  const name = safeLabel(a.name).replace(/["“”]/g, "'").slice(0, 40);
  const msg = `Allow "${name}" (@${a.login}) to control this computer from anywhere? Check that the phone shows ${a.code}.`;
  // A dialog can't be closed from code. If its request ends while it is open (the phone's key or
  // session changed, or it expired), the answer is dropped: approve()/deny() only act on this exact
  // request id, so a key swapped in behind an open dialog is never approved by it.
  const choice = await vscode.window.showWarningMessage(msg, {
    modal: true,
    detail: `Safety code: ${a.code}\n\nOnly allow a phone you own and are holding right now. If the code on the phone is different, choose Deny: someone may be in the middle.`,
  }, 'Allow', 'Deny');
  if (b !== bridge) return;
  const stale = !b.relay.pendingRequests().some(x => x.phoneId === a.phoneId && x.requestId === a.requestId);
  if (stale) {
    if (choice) vscode.window.showWarningMessage(`Tetherline: that request from "${name}" was cancelled before you answered (the phone reconnected, changed its key, or it expired). Nothing was approved; if it asks again, compare the new code.`);
    return;
  }
  if (choice === 'Allow') {
    if (b.relay.approve(a.phoneId, a.requestId)) vscode.window.showInformationMessage(`Tetherline: "${name}" can now control this computer from anywhere. Revoke it any time under Approved Phones.`);
    else vscode.window.showWarningMessage('Tetherline: that request expired or changed. Nothing was approved; ask the phone to try again.');
  } else {
    // Closing the dialog cancels without the 10-minute cooldown; only an explicit Deny blocks the phone for a while.
    b.relay.deny(a.phoneId, a.requestId, { cooldown: choice === 'Deny' });
  }
}

// =================================================================== background service
// A user service (systemd on Linux, launchd on macOS) runs bridge/service.js with VS Code's own runtime.
// It hosts the bridge only while no VS Code window does, so the computer stays reachable with VS Code
// closed. It runs a private copy of the bridge (~/.tetherline/service), refreshed when the extension updates.
const SERVICE_DIR = path.join(HOME, 'service');
const UNIT = path.join(os.homedir(), '.config', 'systemd', 'user', 'tetherline.service');
const PLIST_LABEL = 'dev.tetherline.bridge';
const PLIST = path.join(os.homedir(), 'Library', 'LaunchAgents', PLIST_LABEL + '.plist');
const serviceFile = () => process.platform === 'darwin' ? PLIST : process.platform === 'linux' ? UNIT : null;
function serviceInstalled() { const f = serviceFile(); return !!f && fs.existsSync(f); }

function run(cmd, args) {
  return new Promise((resolve, reject) => execFile(cmd, args, { timeout: 15000 }, (err, stdout, stderr) => err ? reject(new Error((stderr || err.message).trim())) : resolve(stdout)));
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b); else if (e.isFile()) fs.copyFileSync(a, b);
  }
}

/** Copies the bridge, the web app and package.json (the bridge reports its version from it). */
/**
 * Copies the bridge, the web app and package.json (the bridge reports its version from it). `staged`
 * puts them in <service>-next instead: a running service switches to them itself when it restarts, so
 * its files never change under a live bridge.
 */
function copyServiceFiles(staged) {
  const tmp = `${SERVICE_DIR}.new-${process.pid}`, old = `${SERVICE_DIR}.old-${process.pid}`, dest = staged ? `${SERVICE_DIR}-next` : SERVICE_DIR;
  fs.rmSync(tmp, { recursive: true, force: true });
  copyDir(path.join(ctx.extensionPath, 'bridge'), path.join(tmp, 'bridge'));
  copyDir(path.join(ctx.extensionPath, 'web'), path.join(tmp, 'web'));
  fs.copyFileSync(path.join(ctx.extensionPath, 'package.json'), path.join(tmp, 'package.json'));
  if (fs.existsSync(dest)) fs.renameSync(dest, old);
  fs.renameSync(tmp, dest);
  fs.rmSync(old, { recursive: true, force: true });
}

/** The service's settings, in a file it reads when it starts: changing them never touches the unit. Returns true if they changed. */
function writeServiceConf() {
  const file = path.join(HOME, 'service.json');
  const text = JSON.stringify({ port: cfg().get('port', 8765), host: cfg().get('host', '0.0.0.0'), claude: cfg().get('claudePath', 'claude'), holdMinutes: cfg().get('holdMinutes', 55), idleMinutes: cfg().get('idleMinutes', 30), allowBypass: !!cfg().get('allowBypassPermissions', false) }, null, 2);
  let before = null; try { before = fs.readFileSync(file, 'utf8'); } catch { /* none */ }
  if (before === text) return false;
  writeAtomic(file, text, 0o600);
  return true;
}
function requestServiceRestart() { try { fs.writeFileSync(path.join(HOME, 'service-restart'), String(Date.now()), { mode: 0o600 }); } catch (e) { log(`service restart request: ${e.message}`); } }

/** Only what never changes goes in the unit: the runtime and the script. Settings live in service.json. */
function serviceArgs() { return [nodeRuntime(), path.join(SERVICE_DIR, 'bridge', 'service.js')]; }
/** The PATH the service runs with: taken once, when you turn it on, so launching VS Code differently doesn't change the unit. */
function servicePath() {
  let p = ctx.globalState.get('servicePath');
  if (!p) { p = process.env.PATH || '/usr/local/bin:/usr/bin:/bin'; ctx.globalState.update('servicePath', p); }
  return p;
}

/** The unit (Linux) or launch agent (macOS) text for the background service. Pure, so tests can check it. */
function serviceFileText(platform, argv, envPath, logFile) {
  if (platform === 'linux') {
    // systemd quoting: double quotes, with \ and " escaped and % doubled. ExecStart also expands $VAR,
    // so there $ is doubled too; Environment= doesn't, so there it stays as is.
    const qEnv = v => '"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%') + '"';
    const q = v => qEnv(v).replace(/\$/g, '$$$$');
    return `[Unit]
Description=Tetherline bridge (phone remote for Claude Code)
After=network-online.target

[Service]
Environment=ELECTRON_RUN_AS_NODE=1
Environment=${qEnv('PATH=' + envPath)}
ExecStart=${argv.map(q).join(' ')}
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
`;
  }
  if (platform === 'darwin') {
    const x = v => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${PLIST_LABEL}</string>
  <key>ProgramArguments</key><array>${argv.map(a => `<string>${x(a)}</string>`).join('')}</array>
  <key>EnvironmentVariables</key><dict><key>ELECTRON_RUN_AS_NODE</key><string>1</string><key>PATH</key><string>${x(envPath)}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${x(logFile)}</string>
  <key>StandardErrorPath</key><string>${x(logFile)}</string>
</dict></plist>
`;
  }
  throw new Error('The background service needs Linux or macOS.');
}

function writeServiceFile() {
  const text = serviceFileText(process.platform, serviceArgs(), servicePath(), path.join(HOME, 'service.log'));
  const file = serviceFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeAtomic(file, text, 0o644);
}

async function restartService() {
  if (process.platform === 'linux') {
    await run('systemctl', ['--user', 'daemon-reload']);
    await run('systemctl', ['--user', 'enable', 'tetherline.service']);
    await run('systemctl', ['--user', 'restart', 'tetherline.service']);
  } else if (process.platform === 'darwin') {
    const dom = `gui/${process.getuid()}`;
    try { await run('launchctl', ['bootout', `${dom}/${PLIST_LABEL}`]); } catch { /* not loaded */ }
    await run('launchctl', ['bootstrap', dom, PLIST]);
  }
}

async function serviceOn() {
  try {
    await ctx.globalState.update('servicePath', process.env.PATH || '/usr/local/bin:/usr/bin:/bin');
    copyServiceFiles(false);
    try { fs.rmSync(`${SERVICE_DIR}-next`, { recursive: true, force: true }); fs.rmSync(path.join(HOME, 'service-restart'), { force: true }); } catch { /* ignore */ }
    writeServiceConf();
    writeServiceFile();
    await restartService();
    log(`background service on (${serviceFile()})`);
    vscode.window.showInformationMessage('Tetherline will keep running when VS Code is closed. While VS Code is open it hosts the bridge as usual; when you close it, the background service takes over. New phones can then be approved from a phone you already approved.');
  } catch (e) {
    log(`background service: ${e.message}`);
    vscode.window.showErrorMessage(`Tetherline: could not set up the background service: ${e.message}`);
  }
  render();
}

async function serviceOff() {
  try {
    if (process.platform === 'linux') {
      try { await run('systemctl', ['--user', 'disable', '--now', 'tetherline.service']); } catch (e) { log(`systemctl: ${e.message}`); }
      fs.rmSync(UNIT, { force: true });
      try { await run('systemctl', ['--user', 'daemon-reload']); } catch { /* ignore */ }
    } else if (process.platform === 'darwin') {
      try { await run('launchctl', ['bootout', `gui/${process.getuid()}/${PLIST_LABEL}`]); } catch { /* not loaded */ }
      fs.rmSync(PLIST, { force: true });
    }
    fs.rmSync(SERVICE_DIR, { recursive: true, force: true });
    log('background service off');
    vscode.window.showInformationMessage('Tetherline no longer runs in the background. This computer is reachable while VS Code is open.');
  } catch (e) { vscode.window.showErrorMessage(`Tetherline: ${e.message}`); }
  render();
}

/**
 * After an extension update (or a settings change), the service runs the new bridge with the new settings,
 * without ever being restarted from here in the middle of a phone-started turn: new files are staged and
 * new settings written, and the service restarts itself once idle (systemd/launchd start it again).
 */
function refreshService() {
  if (!serviceInstalled()) return;
  let have = null;
  try { have = JSON.parse(fs.readFileSync(path.join(SERVICE_DIR, 'package.json'), 'utf8')).version; } catch { /* missing */ }
  const mine = require('./package.json').version;
  const unitBefore = fs.readFileSync(serviceFile(), 'utf8');
  const confChanged = writeServiceConf();
  writeServiceFile();
  const unitChanged = fs.readFileSync(serviceFile(), 'utf8') !== unitBefore;
  // Services older than 0.9.3 can't restart themselves (and run with the old unit's flags): restart them as before.
  const selfRestarts = have && !newer('0.9.3', have);
  if (!selfRestarts || (unitChanged && process.platform === 'darwin')) {
    // launchd only rereads a changed plist on bootstrap.
    if (have !== mine) copyServiceFiles(false);
    // A copy staged earlier must not be swapped in over this one when the service starts.
    try { fs.rmSync(`${SERVICE_DIR}-next`, { recursive: true, force: true }); fs.rmSync(path.join(HOME, 'service-restart'), { force: true }); } catch { /* ignore */ }
    log(`background service updated to ${mine}; restarting it`);
    restartService().catch(e => log(`background service restart: ${e.message}`));
    return;
  }
  if (unitChanged && process.platform === 'linux') run('systemctl', ['--user', 'daemon-reload']).catch(e => log(`systemctl: ${e.message}`));
  if (have !== mine) copyServiceFiles(true);
  if (have !== mine || confChanged || unitChanged) { log(`background service: ${have !== mine ? `update to ${mine}` : 'new settings'} applies when it is idle`); requestServiceRestart(); }
}

// =================================================================== panel
async function openPanel() {
  if (panel) { panel.reveal(); return; }
  const local = vscode.Uri.parse(`http://127.0.0.1:${port()}/?embed=1`);
  const ext = await vscode.env.asExternalUri(local);
  const src = `${ext.toString(true)}#token=${encodeURIComponent(loadConfig().localToken)}`;
  panel = vscode.window.createWebviewPanel('tetherlinePanel', 'Tetherline', vscode.ViewColumn.Beside, { enableScripts: true, retainContextWhenHidden: true });
  panel.onDidDispose(() => { panel = null; });
  const origin = `${ext.scheme}://${ext.authority}`;
  panel.webview.html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${origin} http://127.0.0.1:* http://localhost:*; style-src 'unsafe-inline';">
<style>html,body,iframe{margin:0;padding:0;border:0;width:100%;height:100%;overflow:hidden;background:transparent}</style></head>
<body><iframe src="${src}" allow="clipboard-read; clipboard-write; microphone"></iframe></body></html>`;
}

// =================================================================== pairing
function addresses() {
  const list = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (/^(docker|br-|veth|virbr|lxc|vmnet)/.test(name)) continue;
      const tailscale = a.address.startsWith('100.') || /tailscale/i.test(name);
      list.push({ label: tailscale ? 'Tailscale (works anywhere)' : `Wi-Fi / LAN (${name})`, host: a.address, tailscale });
    }
  }
  list.sort((a, b) => (a.tailscale ? 1 : 0) - (b.tailscale ? 1 : 0));
  return list;
}

function tailscaleName() {
  return new Promise(resolve => {
    execFile('tailscale', ['status', '--json'], { timeout: 3000 }, (err, stdout) => {
      if (err) return resolve(null);
      try { const j = JSON.parse(stdout); resolve(j.Self && j.Self.DNSName ? j.Self.DNSName.replace(/\.$/, '') : null); } catch { resolve(null); }
    });
  });
}

async function showPairing() {
  if (!bridge) {
    vscode.window.showWarningMessage(remoteState ? 'Pair from the VS Code window that hosts the Tetherline bridge.' : 'The Tetherline bridge is not running.');
    return;
  }
  const links = [];
  const pub = cfg().get('publicUrl', '').trim().replace(/\/$/, '');
  if (pub) links.push({ label: 'Public URL (settings)', base: pub, host: pub.replace(/^https?:\/\//, '') });
  for (const a of addresses()) links.push({ label: a.label, base: `http://${a.host}:${port()}`, host: `${a.host}:${port()}` });
  const ts = await tailscaleName();
  if (ts) links.push({ label: 'Tailscale name', base: `http://${ts}:${port()}`, host: `${ts}:${port()}` });
  if (!links.length) links.push({ label: 'This computer', base: `http://127.0.0.1:${port()}`, host: `127.0.0.1:${port()}` });

  if (pairingPanel) pairingPanel.dispose();
  const panelRef = vscode.window.createWebviewPanel('tetherlinePairing', 'Pair phone · Tetherline', vscode.ViewColumn.Active, {
    enableScripts: true, localResourceRoots: [vscode.Uri.file(path.join(ctx.extensionPath, 'media'))],
  });
  pairingPanel = panelRef;
  panelRef.onDidDispose(() => { if (pairingPanel === panelRef) pairingPanel = null; if (bridge) bridge.auth.clearPairingCodes(); });
  const post = () => { if (!bridge) return; const c = bridge.auth.newPairingCode(); panelRef.webview.postMessage({ type: 'code', code: c.code, expires: c.expires }); };
  panelRef.webview.onDidReceiveMessage(m => { if (m && m.type === 'newCode') post(); });
  const qrSrc = panelRef.webview.asWebviewUri(vscode.Uri.file(path.join(ctx.extensionPath, 'media', 'qrcode.js')));
  const nonce = crypto.randomBytes(16).toString('hex');
  panelRef.webview.html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}' ${panelRef.webview.cspSource};">
<style>
body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:24px;max-width:860px;line-height:1.5}
h2{margin:0 0 6px}
.muted{opacity:.75;font-size:13px}
.code{font:600 44px/1 var(--vscode-editor-font-family);letter-spacing:.18em;margin:10px 0 2px}
.row{display:flex;gap:28px;flex-wrap:wrap;align-items:flex-start;margin-top:16px}
.card{background:#fff;color:#111;padding:14px;border-radius:12px;text-align:center}
.card img{width:240px;height:240px;image-rendering:pixelated}
.card b{display:block;margin-bottom:8px}
select,button{font-size:13px;padding:5px 10px;background:var(--vscode-dropdown-background);color:var(--vscode-dropdown-foreground);border:1px solid var(--vscode-dropdown-border);border-radius:4px}
button{background:var(--vscode-button-background);color:var(--vscode-button-foreground);border:0;cursor:pointer}
.box{border:1px solid var(--vscode-panel-border);border-radius:10px;padding:14px 16px;min-width:260px}
code{font-size:15px}
</style></head><body>
<h2>Pair a phone</h2>
<p class="muted">In the Tetherline app, enter the address and the code. Or scan a QR code with the phone's camera app.</p>
<label>Address the phone can reach: <select id="sel">${links.map((l, i) => `<option value="${i}">${l.label}: ${l.host}</option>`).join('')}</select></label>
<div class="row">
  <div class="box">
    <div class="muted">Address</div><div><code id="addr"></code></div>
    <div class="muted" style="margin-top:12px">Pairing code</div>
    <div class="code" id="code">····-····</div>
    <div class="muted" id="exp"></div>
    <p><button id="new">New code</button></p>
  </div>
  <div class="card"><b>Android app</b><img id="qa" alt=""></div>
  <div class="card"><b>Any browser</b><img id="qw" alt=""></div>
</div>
<p class="muted">Codes are 8 letters and digits, single use, and expire in 5 minutes. Each paired phone gets its own key, which you can revoke any time under <b>Tetherline: Paired Devices</b>. The Tailscale address works from anywhere; Wi-Fi works on the same network. No Tailscale? Use <b>Tetherline: Sign In with GitHub (Use Anywhere)</b>.</p>
<script nonce="${nonce}" src="${qrSrc}"></script>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const links = ${JSON.stringify(links)};
let code = null, expires = 0, idx = 0;
function img(t){const q=qrcode(0,'M');q.addData(t);q.make();return q.createDataURL(6,2);}
function draw(){
  const l = links[idx];
  document.getElementById('addr').textContent = l.host;
  if (!code) return;
  document.getElementById('code').textContent = code;
  document.getElementById('qa').src = img('tetherline://pair?u=' + encodeURIComponent(l.base) + '&c=' + encodeURIComponent(code));
  document.getElementById('qw').src = img(l.base + '/#pair=' + encodeURIComponent(code));
}
function tick(){
  const s = Math.max(0, Math.round((expires - Date.now())/1000));
  document.getElementById('exp').textContent = code ? (s ? 'Expires in ' + Math.floor(s/60) + ':' + String(s%60).padStart(2,'0') : 'Expired') : '';
  if (code && !s) { code = null; vscode.postMessage({type:'newCode'}); }
}
window.addEventListener('message', e => { if (e.data.type === 'code') { code = e.data.code; expires = e.data.expires; draw(); tick(); } });
document.getElementById('sel').addEventListener('change', e => { idx = +e.target.value; draw(); });
document.getElementById('new').addEventListener('click', () => vscode.postMessage({type:'newCode'}));
setInterval(tick, 1000);
draw();
vscode.postMessage({type:'newCode'});
</script></body></html>`;
}

module.exports = { activate, deactivate, _test: { serviceFileText, pingBridge } };


// =================================================================== update notice
/** Once a day: tell the user when a newer Tetherline is on GitHub (until it's on the Marketplace). */
function checkForUpdate() {
  const last = ctx.globalState.get('updateCheckedAt') || 0;
  if (Date.now() - last < 24 * 3600 * 1000) return;
  ctx.globalState.update('updateCheckedAt', Date.now());
  const mine = require('./package.json').version;
  const req = require('https').get('https://api.github.com/repos/deep-zspace/tetherline/releases/latest', { headers: { 'User-Agent': 'tetherline-extension', Accept: 'application/vnd.github+json' }, timeout: 10000 }, res => {
    let d = ''; res.on('data', c => { d += c; if (d.length > 2e6) req.destroy(); });
    res.on('end', () => {
      try {
        const j = JSON.parse(d);
        const latest = String(j.tag_name || '').replace(/^v/, '');
        if (!latest || !newer(latest, mine) || ctx.globalState.get('updateDismissed') === latest) return;
        vscode.window.showInformationMessage(`Tetherline ${latest} is available (you have ${mine}).`, 'Download', 'Not now').then(a => {
          if (a === 'Download') vscode.env.openExternal(vscode.Uri.parse('https://github.com/deep-zspace/tetherline/releases/latest'));
          else if (a === 'Not now') ctx.globalState.update('updateDismissed', latest);
        });
      } catch { /* offline or rate limited: try tomorrow */ }
    });
  });
  req.on('error', () => {}); req.on('timeout', () => req.destroy());
}
function newer(a, b) {
  const p = v => String(v).split('-')[0].split('.').map(n => parseInt(n, 10) || 0);
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) > (y[i] || 0)) return true; if ((x[i] || 0) < (y[i] || 0)) return false; }
  return false;
}

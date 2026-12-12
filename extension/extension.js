'use strict';
const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { Bridge } = require('./bridge/server');
const hooks = require('./bridge/hooks');
const { loadConfig, HOME, socketPath } = require('./bridge/auth');

const BIN_DIR = path.join(HOME, 'bin');
const WRAPPER = path.join(BIN_DIR, 'tetherline-wrap');
const TAP = path.join(BIN_DIR, 'tap.js');
const SOCK = socketPath(HOME);
const CLAUDE_EXT_SETTING = 'claudeProcessWrapper';

let ctx, bridge = null, status, out, retryTimer, pairingPanel, panel, windowLink = null, remoteState = null, pollTimer = null;

function cfg() { return vscode.workspace.getConfiguration('tetherline'); }
function port() { return bridge && bridge.port ? bridge.port : cfg().get('port', 8765); }
function log(msg) { out.appendLine(`[${new Date().toLocaleTimeString()}] ${msg}`); }
function folders() { return (vscode.workspace.workspaceFolders || []).filter(f => f.uri.scheme === 'file').map(f => f.uri.fsPath); }

// =================================================================== activation
async function activate(context) {
  ctx = context;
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
  reg('tetherline.start', async () => { await ctx.globalState.update('bridgeStopped', false); startServer(true); });
  reg('tetherline.stop', async () => { await ctx.globalState.update('bridgeStopped', true); await stopServer(); vscode.window.showInformationMessage('Tetherline stopped. Start it again from the Remote menu.'); });
  reg('tetherline.showLog', () => out.show());

  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => announceFolders()));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
    if (e.affectsConfiguration('tetherline.port') || e.affectsConfiguration('tetherline.host') || e.affectsConfiguration('tetherline.allowBypassPermissions')) {
      vscode.window.showInformationMessage('Tetherline: restart the bridge to apply the change.', 'Restart').then(a => { if (a === 'Restart') stopServer().then(() => startServer(true)); });
    }
    if (e.affectsConfiguration('claudeCode.' + CLAUDE_EXT_SETTING)) { ensureSync().catch(err => log(`sync: ${err.message}`)); render(); }
  }));

  try { installWrapperFiles(); } catch (e) { log(`could not install wrapper: ${e.message}`); }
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

/** Secondary windows register with the bridge that another window hosts. */
function connectWindowLink() {
  if (windowLink || bridge) return;
  let token;
  try { token = loadConfig().hookToken; } catch { return; }
  const sock = net.connect(SOCK);
  windowLink = { close: () => { try { sock.destroy(); } catch { /* ignore */ } windowLink = null; }, sock };
  let buf = '';
  sock.setEncoding('utf8');
  sock.on('connect', () => sock.write(JSON.stringify({ t: 'hello', kind: 'window', token, folders: folders(), label: vscode.workspace.name || 'VS Code' }) + '\n'));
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
  sock.on('close', () => { windowLink = null; });
}

function announceFolders() {
  if (windowLink && windowLink.sock) try { windowLink.sock.write(JSON.stringify({ t: 'folders', folders: folders() }) + '\n'); } catch { /* ignore */ }
  if (bridge) bridge.broadcastState();
}

// =================================================================== bridge server
async function startServer(userAsked) {
  if (bridge) { if (userAsked) vscode.window.showInformationMessage('Tetherline is already running.'); return; }
  clearTimeout(retryTimer);
  const b = new Bridge({
    port: port(),
    host: cfg().get('host', '0.0.0.0'),
    claudePath: cfg().get('claudePath', 'claude'),
    holdSeconds: cfg().get('holdMinutes', 55) * 60,
    ownedIdleMinutes: cfg().get('idleMinutes', 30),
    allowBypass: cfg().get('allowBypassPermissions', false),
    away: ctx.globalState.get('away', false),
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
      const ours = await pingBridge();
      if (!ours) {
        log(`port ${cfg().get('port', 8765)} is used by another program`);
        if (userAsked || !ctx.globalState.get('portWarned')) {
          await ctx.globalState.update('portWarned', true);
          vscode.window.showErrorMessage(`Tetherline: port ${cfg().get('port', 8765)} is used by another program. Pick another port in Settings (tetherline.port).`);
        }
        render();
        return;
      }
      log(`another window hosts the bridge; registering this window with it`);
      connectWindowLink();
      clearInterval(pollTimer);
      pollTimer = setInterval(pollRemote, 5000);
      pollRemote();
      retryTimer = setTimeout(() => { if (!ctx.globalState.get('bridgeStopped')) startServer(false); }, 15000);
    } else {
      log(`failed to start: ${e.message}`);
      vscode.window.showErrorMessage(`Tetherline could not start: ${e.message}`);
    }
    render();
    return;
  }
  bridge = b;
  remoteState = null;
  clearInterval(pollTimer);
  if (windowLink) windowLink.close();
  log(`bridge listening on ${cfg().get('host', '0.0.0.0')}:${port()} (claude: ${b.claudePath})`);
  b.on('state', render);
  b.on('away', on => ctx.globalState.update('away', on));
  b.on('pending', p => notifyPending(p));
  b.on('paired', d => {
    vscode.window.showInformationMessage(`Tetherline: "${d.name}" is paired.`);
    if (pairingPanel) pairingPanel.dispose();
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

function pingBridge() {
  return new Promise(resolve => {
    const req = http.get({ host: '127.0.0.1', port: cfg().get('port', 8765), path: '/api/ping', timeout: 2000 }, res => {
      let d = ''; res.on('data', c => d += c); res.on('end', () => { try { resolve(['tetherline', 'claude-remote'].includes(JSON.parse(d).app)); } catch { resolve(false); } });
    });
    req.on('error', () => resolve(false)); req.on('timeout', () => { req.destroy(); resolve(false); });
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
    `Tetherline${bridge ? '' : ' (hosted by another window)'}`,
    `Live sync with Claude tabs: ${sync === 'on' ? 'on' : 'reconnecting'}`,
    `Phones connected: ${st.phones}`,
    `Terminal sessions (hooks): ${st.hooks === 'current' ? 'mirrored' : 'not mirrored'}${st.away ? ', away mode on' : ''}`,
    'Click for options',
  ].join('\n');
  status.backgroundColor = pending ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
}

async function menu() {
  const st = currentState();
  const sync = syncStatus();
  const hooked = st && st.hooks === 'current';
  const items = [
    { label: '$(device-mobile) Pair a phone', detail: 'Shows a one-time code and QR code', cmd: 'tetherline.showPairing' },
    { label: '$(layout-panel-right) Open the Tetherline panel', detail: 'The phone app, inside VS Code', cmd: 'tetherline.openPanel' },
    { label: '$(key) Paired devices…', detail: 'See and revoke phones', cmd: 'tetherline.manageDevices' },
    { label: '$(terminal) ' + (hooked ? 'Stop mirroring terminal sessions' : 'Mirror terminal sessions too (hooks)'), detail: 'For `claude` running in a terminal', cmd: hooked ? 'tetherline.uninstallHooks' : 'tetherline.installHooks' },
    ...(hooked ? [{ label: st.away ? '$(eye) Away mode off (terminal sessions)' : '$(eye-closed) Away mode on (terminal sessions)', cmd: 'tetherline.toggleAway' }] : []),
    { label: '$(globe) Open in a browser', cmd: 'tetherline.openInBrowser' },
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
    <div class="code" id="code">······</div>
    <div class="muted" id="exp"></div>
    <p><button id="new">New code</button></p>
  </div>
  <div class="card"><b>Android app</b><img id="qa" alt=""></div>
  <div class="card"><b>Any browser</b><img id="qw" alt=""></div>
</div>
<p class="muted">Codes are single use and expire in 5 minutes. Each paired phone gets its own key, which you can revoke any time under <b>Tetherline: Paired Devices</b>. The Tailscale address works from anywhere; Wi-Fi works on the same network.</p>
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
  document.getElementById('code').textContent = code.slice(0,3) + ' ' + code.slice(3);
  document.getElementById('qa').src = img('tetherline://pair?u=' + encodeURIComponent(l.base) + '&c=' + code);
  document.getElementById('qw').src = img(l.base + '/#pair=' + code);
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

module.exports = { activate, deactivate };

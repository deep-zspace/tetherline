'use strict';
const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { Bridge } = require('./bridge/server');
const hooks = require('./bridge/hooks');

const CONFIG_DIR = path.join(os.homedir(), '.claude-remote');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

let bridge = null;        // set when this window owns the server
let status, out, retryTimer, pairingPanel;
let remoteState = null;   // state seen when another window owns the server

function cfg() { return vscode.workspace.getConfiguration('claudeRemote'); }

function secrets() {
  let c = {};
  try { c = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { /* first run */ }
  let changed = false;
  if (!c.token) { c.token = crypto.randomBytes(24).toString('base64url'); changed = true; }
  if (!c.hookToken) { c.hookToken = crypto.randomBytes(24).toString('base64url'); changed = true; }
  if (changed) writeSecrets(c);
  return c;
}
function writeSecrets(c) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(c, null, 2), { mode: 0o600 });
}

function log(msg) { out.appendLine(`[${new Date().toLocaleTimeString()}] ${msg}`); }

async function activate(context) {
  out = vscode.window.createOutputChannel('Claude Remote');
  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  status.command = 'claudeRemote.menu';
  status.show();
  context.subscriptions.push(out, status);

  const reg = (id, fn) => context.subscriptions.push(vscode.commands.registerCommand(id, fn));
  reg('claudeRemote.menu', menu);
  reg('claudeRemote.showPairing', () => showPairing(context));
  reg('claudeRemote.toggleAway', toggleAway);
  reg('claudeRemote.installHooks', installHooks);
  reg('claudeRemote.uninstallHooks', uninstallHooks);
  reg('claudeRemote.regenerateToken', regenerateToken);
  reg('claudeRemote.openInBrowser', () => vscode.env.openExternal(vscode.Uri.parse(localUrl())));
  reg('claudeRemote.openPanel', () => openPanel());
  reg('claudeRemote.start', () => startServer(true));
  reg('claudeRemote.stop', stopServer);

  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
    if (e.affectsConfiguration('claudeRemote.port') || e.affectsConfiguration('claudeRemote.host')) {
      vscode.window.showInformationMessage('Claude Remote: restart the bridge to apply the new port/host.', 'Restart').then(a => {
        if (a === 'Restart') stopServer().then(() => startServer(true));
      });
    }
  }));

  if (cfg().get('autoStart', true)) await startServer(false);
  else render();

  const st = hooks.status(port(), secrets().hookToken);
  if (st !== 'current') {
    const msg = st === 'stale'
      ? 'Claude Remote: your Claude Code hooks point at an old port/token. Update them?'
      : 'Claude Remote: install Claude Code hooks (in ~/.claude/settings.json) so your sessions can be controlled from your phone?';
    vscode.window.showInformationMessage(msg, 'Install hooks', 'Not now').then(a => { if (a === 'Install hooks') installHooks(); });
  }
}

function port() { return cfg().get('port', 8765); }
function localUrl() { return `http://127.0.0.1:${port()}/#token=${encodeURIComponent(secrets().token)}`; }

async function startServer(userAsked) {
  if (bridge) { if (userAsked) vscode.window.showInformationMessage('Claude Remote is already running.'); return; }
  clearTimeout(retryTimer);
  const s = secrets();
  const b = new Bridge({
    port: port(),
    host: cfg().get('host', '0.0.0.0'),
    token: s.token,
    hookToken: s.hookToken,
    claudePath: cfg().get('claudePath', 'claude'),
    holdSeconds: cfg().get('holdMinutes', 55) * 60,
    ownedIdleMinutes: cfg().get('idleMinutes', 30),
    allowBypass: cfg().get('allowBypassPermissions', false),
    away: s.away,
    workspaceFolders: () => (vscode.workspace.workspaceFolders || []).map(f => f.uri.fsPath),
    log,
  });
  b.hookStatus = () => hooks.status(port(), s.hookToken);
  try {
    await b.start();
  } catch (e) {
    if (e.code === 'EADDRINUSE') {
      // Another VS Code window (or a standalone bridge) owns the port: act as its client.
      log(`port ${port()} in use; following the bridge owned by another window`);
      pollRemote();
      retryTimer = setTimeout(() => startServer(false), 15000);
    } else {
      log(`failed to start: ${e.message}`);
      vscode.window.showErrorMessage(`Claude Remote could not start: ${e.message}`);
    }
    render();
    return;
  }
  bridge = b;
  remoteState = null;
  log(`bridge listening on ${cfg().get('host', '0.0.0.0')}:${port()} (claude: ${b.claudePath})`);
  b.on('state', render);
  b.on('away', on => { const c = secrets(); c.away = on; writeSecrets(c); });
  b.on('pending', p => notifyPending(p));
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
    const req = http.request({ host: '127.0.0.1', port: port(), path: p, method, headers: { Authorization: 'Bearer ' + secrets().token, 'Content-Type': 'application/json' }, timeout: 4000 }, res => {
      let s = ''; res.on('data', d => s += d); res.on('end', () => { try { resolve(JSON.parse(s || '{}')); } catch (e) { reject(e); } });
    });
    req.on('error', reject); req.on('timeout', () => req.destroy(new Error('timeout')));
    if (data) req.write(data);
    req.end();
  });
}

async function pollRemote() {
  try { remoteState = await api('GET', '/api/state'); } catch { remoteState = null; }
  render();
}

function currentState() { return bridge ? bridge.snapshot() : remoteState; }

function render() {
  const st = currentState();
  if (!st) {
    status.text = '$(debug-disconnect) Remote';
    status.tooltip = 'Claude Remote: bridge not running';
    status.backgroundColor = undefined;
    return;
  }
  const pending = st.pending.length;
  status.text = `$(${st.away ? 'broadcast' : 'radio-tower'}) Remote${st.away ? ': away' : ''}${pending ? ` · ${pending} waiting` : ''}${st.phones ? ` · ${st.phones}📱` : ''}`;
  status.tooltip = `Claude Remote${bridge ? '' : ' (served by another window)'}\nAway mode: ${st.away ? 'on, approvals and replies go to your phone' : 'off'}\nPhones connected: ${st.phones}\nHooks: ${st.hooks}\nClick for options`;
  status.backgroundColor = pending ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
}

async function menu() {
  const st = currentState();
  const items = [
    { label: st && st.away ? '$(radio-tower) Turn away mode off' : '$(broadcast) Turn away mode on', detail: 'Away mode sends approvals, questions and "your turn" to the phone', cmd: 'claudeRemote.toggleAway' },
    { label: '$(device-mobile) Pair a phone (QR code)', cmd: 'claudeRemote.showPairing' },
    { label: '$(layout-panel-right) Open Claude Remote panel in VS Code', cmd: 'claudeRemote.openPanel' },
    { label: '$(globe) Open the remote UI in a browser', cmd: 'claudeRemote.openInBrowser' },
    { label: '$(plug) Install / update Claude Code hooks', cmd: 'claudeRemote.installHooks' },
    { label: '$(trash) Remove Claude Code hooks', cmd: 'claudeRemote.uninstallHooks' },
    { label: '$(key) Regenerate access token (unpairs phones)', cmd: 'claudeRemote.regenerateToken' },
    bridge ? { label: '$(debug-stop) Stop the bridge', cmd: 'claudeRemote.stop' } : { label: '$(play) Start the bridge', cmd: 'claudeRemote.start' },
    { label: '$(output) Show log', run: () => out.show() },
  ];
  const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Claude Remote' });
  if (!pick) return;
  if (pick.run) pick.run(); else vscode.commands.executeCommand(pick.cmd);
}

async function toggleAway() {
  if (bridge) { bridge.setAway(!bridge.away); return; }
  try {
    const st = await api('GET', '/api/state');
    await api('POST', '/api/away', { on: !st.away });
    pollRemote();
  } catch (e) { vscode.window.showErrorMessage('Claude Remote: bridge not reachable: ' + e.message); }
}

function installHooks() {
  try {
    hooks.install(port(), secrets().hookToken);
    vscode.window.showInformationMessage('Claude Remote: hooks installed in ~/.claude/settings.json (backup saved next to it). Start or restart a Claude Code session to pick them up.');
    render();
  } catch (e) { vscode.window.showErrorMessage('Claude Remote: ' + e.message); }
}

function uninstallHooks() {
  try { hooks.uninstall(); vscode.window.showInformationMessage('Claude Remote: hooks removed.'); render(); }
  catch (e) { vscode.window.showErrorMessage('Claude Remote: ' + e.message); }
}

async function regenerateToken() {
  const ok = await vscode.window.showWarningMessage('Regenerate the access token? Paired phones will need to scan the new QR code.', { modal: true }, 'Regenerate');
  if (ok !== 'Regenerate') return;
  const c = secrets();
  c.token = crypto.randomBytes(24).toString('base64url');
  writeSecrets(c);
  await stopServer(); await startServer(false);
  if (pairingPanel) pairingPanel.dispose();
}

function notifyPending(p) {
  if (!cfg().get('desktopNotifications', true)) return;
  if (p.kind === 'waiting') return;
  const s = bridge && bridge.sessions.get(p.sessionId);
  const where = s && s.title ? ` (${s.title.slice(0, 40)})` : '';
  if (p.kind === 'question') {
    vscode.window.showInformationMessage(`📱 Claude asked a question${where}. Answer it on your phone.`);
    return;
  }
  const summary = summarizeTool(p.tool, p.input);
  vscode.window.showWarningMessage(`📱 Claude wants to use ${p.tool}${where}: ${summary}`, 'Allow', 'Deny').then(a => {
    if (!a || !bridge) return;
    bridge.resolvePending(p.id, { action: a === 'Allow' ? 'allow' : 'deny', from: 'desktop' });
  });
}

function summarizeTool(tool, input) {
  if (!input) return '';
  const s = input.command || input.file_path || input.url || input.pattern || input.description || (tool === 'ExitPlanMode' ? 'plan ready for review' : JSON.stringify(input));
  return String(s).replace(/\s+/g, ' ').slice(0, 120);
}

// ------------------------------------------------------------------ panel
// The same app the phone uses, inside VS Code: start or take over sessions with full
// control, and hand them to your phone when you walk away.
let panel = null;
async function openPanel() {
  if (panel) { panel.reveal(); return; }
  const local = vscode.Uri.parse(`http://127.0.0.1:${port()}/?embed=1`);
  const ext = await vscode.env.asExternalUri(local);
  const src = `${ext.toString(true).replace(/\/$/, '')}${ext.query ? '' : '?embed=1'}#token=${encodeURIComponent(secrets().token)}`;
  panel = vscode.window.createWebviewPanel('claudeRemotePanel', 'Claude Remote', vscode.ViewColumn.Beside, { enableScripts: true, retainContextWhenHidden: true });
  panel.onDidDispose(() => { panel = null; });
  const origin = `${ext.scheme}://${ext.authority}`;
  panel.webview.html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${origin} http://127.0.0.1:* http://localhost:*; style-src 'unsafe-inline';">
<style>html,body,iframe{margin:0;padding:0;border:0;width:100%;height:100%;overflow:hidden;background:transparent}</style></head>
<body><iframe src="${src}" allow="clipboard-read; clipboard-write; microphone"></iframe></body></html>`;
}

// ------------------------------------------------------------------ pairing
function addresses() {
  const list = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (/^(docker|br-|veth|virbr)/.test(name)) continue;
      const tailscale = a.address.startsWith('100.') || /tailscale/i.test(name);
      list.push({ label: tailscale ? `Tailscale (${name})` : `Wi-Fi / LAN (${name})`, host: a.address, tailscale });
    }
  }
  list.sort((a, b) => (b.tailscale ? 1 : 0) - (a.tailscale ? 1 : 0));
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

async function showPairing(context) {
  const token = secrets().token;
  const links = [];
  const pub = cfg().get('publicUrl', '').trim().replace(/\/$/, '');
  if (pub) links.push({ label: 'Public URL (from settings)', base: pub });
  const ts = await tailscaleName();
  if (ts) links.push({ label: `Tailscale name (${ts})`, base: `http://${ts}:${port()}` });
  for (const a of addresses()) links.push({ label: a.label, base: `http://${a.host}:${port()}` });
  if (!links.length) links.push({ label: 'This machine', base: `http://127.0.0.1:${port()}` });
  for (const l of links) {
    l.web = `${l.base}/#token=${encodeURIComponent(token)}`;
    l.app = `clauderemote://pair?u=${encodeURIComponent(l.base)}&t=${encodeURIComponent(token)}`;
  }

  if (pairingPanel) pairingPanel.dispose();
  pairingPanel = vscode.window.createWebviewPanel('claudeRemotePairing', 'Pair phone · Claude Remote', vscode.ViewColumn.Active, {
    enableScripts: true, localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'media'))],
  });
  pairingPanel.onDidDispose(() => { pairingPanel = null; });
  const qrSrc = pairingPanel.webview.asWebviewUri(vscode.Uri.file(path.join(context.extensionPath, 'media', 'qrcode.js')));
  const nonce = crypto.randomBytes(16).toString('hex');
  pairingPanel.webview.html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}' ${pairingPanel.webview.cspSource};">
<style>
body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:20px;max-width:900px}
select{font-size:14px;padding:4px 6px;background:var(--vscode-dropdown-background);color:var(--vscode-dropdown-foreground);border:1px solid var(--vscode-dropdown-border)}
.row{display:flex;gap:32px;flex-wrap:wrap;margin-top:18px}
.card{background:#fff;padding:14px;border-radius:10px;text-align:center;color:#111}
.card h3{margin:4px 0 10px;font-size:14px}
.card img{width:260px;height:260px;image-rendering:pixelated}
code{word-break:break-all;font-size:12px}
.muted{opacity:.75;font-size:13px;line-height:1.5}
</style></head><body>
<h2>Pair your phone</h2>
<p class="muted">Pick the address your phone can reach. Tailscale works anywhere (home, cellular), if both devices are on your tailnet. Wi-Fi / LAN only works on the same network.</p>
<label>Address: <select id="sel">${links.map((l, i) => `<option value="${i}">${l.label}: ${l.base}</option>`).join('')}</select></label>
<div class="row">
  <div class="card"><h3>Android app</h3><img id="qa"><div class="muted" style="color:#444">Scan with the camera. Opens Claude Remote.</div></div>
  <div class="card"><h3>Any browser</h3><img id="qw"><div class="muted" style="color:#444">Opens the web app. Add it to your home screen.</div></div>
</div>
<p class="muted">Browser link: <code id="lw"></code></p>
<p class="muted">The QR codes contain your access token. Anyone with it can control Claude on this machine. Run <b>Claude Remote: Regenerate access token</b> to revoke it.</p>
<script nonce="${nonce}" src="${qrSrc}"></script>
<script nonce="${nonce}">
const links=${JSON.stringify(links)};
function img(text){const q=qrcode(0,'M');q.addData(text);q.make();return q.createDataURL(6,2);}
function show(i){const l=links[i];document.getElementById('qa').src=img(l.app);document.getElementById('qw').src=img(l.web);document.getElementById('lw').textContent=l.web;}
document.getElementById('sel').addEventListener('change',e=>show(+e.target.value));show(0);
</script></body></html>`;
}

async function deactivate() { await stopServer(); }

module.exports = { activate, deactivate };

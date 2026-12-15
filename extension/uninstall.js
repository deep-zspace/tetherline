'use strict';
// Runs when the extension is uninstalled (package.json "vscode:uninstall").
// Removes claudeCode.claudeProcessWrapper from VS Code's user settings if it points at our wrapper,
// so the Claude Code extension goes back to launching claude directly. The wrapper itself already
// falls back to plain claude, so this is tidy-up, not a requirement.
const fs = require('fs');
const os = require('os');
const path = require('path');

const WRAPPER = path.join(process.env.TETHERLINE_HOME || path.join(os.homedir(), '.tetherline'), 'bin', 'tetherline-wrap');
const roots = process.platform === 'darwin' ? [path.join(os.homedir(), 'Library', 'Application Support')]
  : process.platform === 'win32' ? [process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')]
  : [process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')];
const products = ['Code', 'Code - Insiders', 'VSCodium', 'Cursor'];

for (const r of roots) for (const prod of products) {
  const file = path.join(r, prod, 'User', 'settings.json');
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
  const esc = WRAPPER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\\/g, '\\\\\\\\');
  const re = new RegExp(`^\\s*"claudeCode\\.claudeProcessWrapper"\\s*:\\s*"${esc}"\\s*,?\\s*\\r?\\n`, 'm');
  if (!re.test(text)) continue;
  let next = text.replace(re, '');
  next = next.replace(/,(\s*})\s*$/, '$1');   // drop a trailing comma left behind
  try { fs.writeFileSync(file + '.tetherline.bak', text); fs.writeFileSync(file, next); } catch { /* ignore */ }
}

// The background service (Keep running when VS Code is closed) goes too: it runs a copy of this extension.
const { execFileSync } = require('child_process');
const home = process.env.TETHERLINE_HOME || path.join(os.homedir(), '.tetherline');
const quiet = (cmd, args) => { try { execFileSync(cmd, args, { stdio: 'ignore', timeout: 15000 }); } catch { /* not installed or not running */ } };
if (process.platform === 'linux') {
  const unit = path.join(os.homedir(), '.config', 'systemd', 'user', 'tetherline.service');
  if (fs.existsSync(unit)) { quiet('systemctl', ['--user', 'disable', '--now', 'tetherline.service']); try { fs.rmSync(unit, { force: true }); } catch { /* ignore */ } quiet('systemctl', ['--user', 'daemon-reload']); }
} else if (process.platform === 'darwin') {
  const plist = path.join(os.homedir(), 'Library', 'LaunchAgents', 'dev.tetherline.bridge.plist');
  if (fs.existsSync(plist)) { quiet('launchctl', ['bootout', `gui/${process.getuid()}/dev.tetherline.bridge`]); try { fs.rmSync(plist, { force: true }); } catch { /* ignore */ } }
}
try { fs.rmSync(path.join(home, 'service'), { recursive: true, force: true }); } catch { /* ignore */ }

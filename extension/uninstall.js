'use strict';
// Runs when the extension is uninstalled (package.json "vscode:uninstall").
// Removes claudeCode.claudeProcessWrapper from VS Code's user settings if it points at our wrapper,
// so the Claude Code extension goes back to launching claude directly. The wrapper itself already
// falls back to plain claude, so this is tidy-up, not a requirement.
const fs = require('fs');
const os = require('os');
const path = require('path');

const WRAPPER = path.join(process.env.CLAUDE_REMOTE_HOME || path.join(os.homedir(), '.claude-remote'), 'bin', 'claude-remote-wrap');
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
  try { fs.writeFileSync(file + '.claude-remote.bak', text); fs.writeFileSync(file, next); } catch { /* ignore */ }
}

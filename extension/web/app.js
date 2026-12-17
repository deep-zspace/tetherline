'use strict';
/* Tetherline phone app. Plain JS, no build step. */

const $ = s => document.querySelector(s);
const NATIVE = window.TetherlineNative || null;     // injected by the Android app
const E2E = window.TetherlineE2E || null;           // e2e.js: keys, Channel, safety codes (loaded first)
if (/[?&]embed=1/.test(location.search)) document.documentElement.classList.add('embed');

// ================================================================== codes
// Wi-Fi pairing codes are 8 Crockford base32 characters ("K7QF-9XWM", 40 bits). Typed codes are
// normalized like e2e.js does (O→0, I/L→1, separators dropped) so look-alikes never fail.
const CODE_RE = /^[0-9A-HJKMNP-TV-Z]{8}$/;
const normCode = s => (E2E ? E2E.normalizeCode(s) : String(s || '').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, ''));
const codeChars = s => normCode(s).replace(/[^0-9A-HJKMNP-TV-Z]/g, '');
/** Reads `k` from a "#a=1&b=2" style string without URLSearchParams turning '+' into spaces. */
function fragParam(raw, k) {
  const m = String(raw || '').replace(/^#/, '').match(new RegExp('(?:^|&)' + k + '=([^&]*)'));
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}

// ================================================================== icons (one consistent stroke set)
// Icons: Lucide (https://lucide.dev, ISC licence); the GitHub mark is GitHub's own.
const ICON_PATHS = {
  back: '<path d="m12 19-7-7 7-7" /> <path d="M19 12H5" />',
  more: '<circle cx="12" cy="12" r="1" /> <circle cx="19" cy="12" r="1" /> <circle cx="5" cy="12" r="1" />',
  settings: '<path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915" /> <circle cx="12" cy="12" r="3" />',
  plus: '<path d="M5 12h14" /> <path d="M12 5v14" />',
  slash: '<path d="M22 2 2 22" />',
  mic: '<path d="M12 19v3" /> <path d="M19 10v2a7 7 0 0 1-14 0v-2" /> <rect x="9" y="2" width="6" height="13" rx="3" />',
  send: '<path d="m5 12 7-7 7 7" /> <path d="M12 19V5" />',
  stop: '<rect width="18" height="18" x="3" y="3" rx="2" />',
  camera: '<path d="M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z" /> <circle cx="12" cy="13" r="3" />',
  image: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2" /> <circle cx="9" cy="9" r="2" /> <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />',
  file: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" /> <path d="M14 2v5a1 1 0 0 0 1 1h5" /> <path d="M10 9H8" /> <path d="M16 13H8" /> <path d="M16 17H8" />',
  computer: '<rect width="20" height="14" x="2" y="3" rx="2" /> <line x1="8" x2="16" y1="21" y2="21" /> <line x1="12" x2="12" y1="17" y2="21" />',
  check: '<path d="M20 6 9 17l-5-5" />',
  x: '<path d="M18 6 6 18" /> <path d="m6 6 12 12" />',
  chevron: '<path d="m9 18 6-6-6-6" />',
  down: '<path d="m6 9 6 6 6-6" />',
  bell: '<path d="M10.268 21a2 2 0 0 0 3.464 0" /> <path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326" />',
  bellOff: '<path d="M10.268 21a2 2 0 0 0 3.464 0" /> <path d="M17 17H4a1 1 0 0 1-.74-1.673C4.59 13.956 6 12.499 6 8a6 6 0 0 1 .258-1.742" /> <path d="m2 2 20 20" /> <path d="M8.668 3.01A6 6 0 0 1 18 8c0 2.687.77 4.653 1.707 6.05" />',
  theme: '<path d="M12 2v2" /> <path d="M14.837 16.385a6 6 0 1 1-7.223-7.222c.624-.147.97.66.715 1.248a4 4 0 0 0 5.26 5.259c.589-.255 1.396.09 1.248.715" /> <path d="M16 12a4 4 0 0 0-4-4" /> <path d="m19 5-1.256 1.256" /> <path d="M20 12h2" />',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" /> <path d="M21 3v5h-5" /> <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" /> <path d="M8 16H3v5" />',
  trash: '<path d="M10 11v6" /> <path d="M14 11v6" /> <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" /> <path d="M3 6h18" /> <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />',
  agents: '<rect x="16" y="16" width="6" height="6" rx="1" /> <rect x="2" y="16" width="6" height="6" rx="1" /> <rect x="9" y="2" width="6" height="6" rx="1" /> <path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3" /> <path d="M12 12V8" />',
  clock: '<circle cx="12" cy="12" r="10" /> <path d="M12 6v6l4 2" />',
  gauge: '<path d="m12 14 4-4" /> <path d="M3.34 19a10 10 0 1 1 17.32 0" />',
  compact: '<path d="M10 12H8" /> <path d="M12 22v-6" /> <path d="M12 8V2" /> <path d="m15 19-3-3-3 3" /> <path d="m15 5-3 3-3-3" /> <path d="M16 12h-2" /> <path d="M22 12h-2" /> <path d="M4 12H2" />',
  sparkle: '<path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z" /> <path d="M20 2v4" /> <path d="M22 4h-4" /> <circle cx="4" cy="20" r="2" />',
  hand: '<path d="M18 11V6a2 2 0 0 0-2-2 2 2 0 0 0-2 2" /> <path d="M14 10V4a2 2 0 0 0-2-2 2 2 0 0 0-2 2v2" /> <path d="M10 10.5V6a2 2 0 0 0-2-2 2 2 0 0 0-2 2v8" /> <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />',
  fastForward: '<path d="M12 6a2 2 0 0 1 3.414-1.414l6 6a2 2 0 0 1 0 2.828l-6 6A2 2 0 0 1 12 18z" /> <path d="M2 6a2 2 0 0 1 3.414-1.414l6 6a2 2 0 0 1 0 2.828l-6 6A2 2 0 0 1 2 18z" />',
  plan: '<path d="M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4" /> <path d="M2 6h4" /> <path d="M2 10h4" /> <path d="M2 14h4" /> <path d="M2 18h4" /> <path d="M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z" />',
  zap: '<path d="M15.914 4a1.5 1.5 0 0 0-2.474-1.561l-9 9A1.5 1.5 0 0 0 5.5 14h4.002a.5.5 0 0 1 .471.666L8.086 20a1.5 1.5 0 0 0 2.475 1.56l9-9A1.5 1.5 0 0 0 18.5 10h-3.997a.5.5 0 0 1-.472-.667z" />',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /> <path d="M12 9v4" /> <path d="M12 17h.01" />',
  ban: '<circle cx="12" cy="12" r="10" /> <path d="M4.929 4.929 19.07 19.071" />',
  plug: '<path d="M12 22v-5" /> <path d="M15 8V2" /> <path d="M17 8a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1z" /> <path d="M9 8V2" />',
  terminal: '<path d="m7 11 2-2-2-2" /> <path d="M11 13h4" /> <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2" /> <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />',
  edit: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" /> <path d="m15 5 4 4" />',
  toBg: '<path d="M12 17V3" /> <path d="m6 11 6 6 6-6" /> <path d="M19 21H5" />',
  power: '<path d="M12 2v10" /> <path d="M18.4 6.6a9 9 0 1 1-12.77.04" />',
  phone: '<rect x="6" y="2" width="12" height="20" rx="2" ry="2" /> <path d="M12 18h.01" />',
  info: '<circle cx="12" cy="12" r="10" /> <path d="M12 16v-4" /> <path d="M12 8h.01" />',
  reply: '<path d="M20 18v-2a4 4 0 0 0-4-4H4" /> <path d="m9 17-5-5 5-5" />',
  eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" /> <circle cx="12" cy="12" r="3" />',
  away: '<path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401" />',
  link: '<path d="m11 6 1.5-1.5a5 5 0 0 1 8.415 3.51A5 5 0 0 1 19.5 11.5L18 13" /> <path d="m13 18-1.5 1.5a5 5 0 0 1-8.415-3.51A5 5 0 0 1 4.5 12.5L6 11" /> <path d="m9 15 6-6" />',
  ultra: '<path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" /> <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09" /> <path d="M9 12a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.4 22.4 0 0 1-4 2z" /> <path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 .05 5 .05" />',
  brain: '<path d="M12 18V5" /> <path d="M15 13a4.17 4.17 0 0 1-3-4 4.17 4.17 0 0 1-3 4" /> <path d="M17.707 6.294A3 3 0 1 0 12 5a3 3 0 1 0-5.707 1.294" /> <path d="M17.996 5.125a4 4 0 0 1 2.526 5.77" /> <path d="M18 18a4 4 0 0 0 2-7.465" /> <path d="M19.967 17.482a4 4 0 1 1-7.967.517 4 4 0 1 1-7.967-.517" /> <path d="M6 18a4 4 0 0 1-2-7.465" /> <path d="M6.004 5.125a4 4 0 0 0-2.526 5.77" />',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" /> <path d="m9 12 2 2 4-4" />',
  logout: '<path d="m16 17 5-5-5-5" /> <path d="M21 12H9" /> <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />',
  globe: '<circle cx="12" cy="12" r="10" /> <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" /> <path d="M2 12h20" />',
  fileDiff: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" /> <path d="M9 10h6" /> <path d="M12 13V7" /> <path d="M9 17h6" />',
  fileCode: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" /> <path d="M14 2v5a1 1 0 0 0 1 1h5" /> <path d="M10 12.5 8 15l2 2.5" /> <path d="m14 12.5 2 2.5-2 2.5" />',
  search: '<path d="m21 21-4.34-4.34" /> <circle cx="11" cy="11" r="8" />',
  todo: '<path d="M13 5h8" /> <path d="M13 12h8" /> <path d="M13 19h8" /> <path d="m3 17 2 2 4-4" /> <rect x="3" y="4" width="6" height="6" rx="1" />',
  bot: '<path d="M12 8V4H8" /> <rect width="16" height="12" x="4" y="8" rx="2" /> <path d="M2 14h2" /> <path d="M20 14h2" /> <path d="M15 13v2" /> <path d="M9 13v2" />',
  compare: '<circle cx="18" cy="18" r="3" /> <circle cx="6" cy="6" r="3" /> <path d="M13 6h3a2 2 0 0 1 2 2v7" /> <path d="M11 18H8a2 2 0 0 1-2-2V9" />',
  split: '<rect width="18" height="18" x="3" y="3" rx="2" /> <path d="M12 3v18" />',
  wrap: '<path d="m16 16-3 3 3 3" /> <path d="M3 12h14.5a1 1 0 0 1 0 7H13" /> <path d="M3 19h6" /> <path d="M3 5h18" />',
  external: '<path d="M15 3h6v6" /> <path d="M10 14 21 3" /> <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />',
  spinner: '<path d="M21 12a9 9 0 1 1-6.219-8.56" />',
  ok: '<circle cx="12" cy="12" r="10" /> <path d="m16 9-5.5 5.5L8 12" />',
  fail: '<circle cx="12" cy="12" r="10" /> <path d="m15 9-6 6" /> <path d="m9 9 6 6" />',
  warnCircle: '<circle cx="12" cy="12" r="10" /> <line x1="12" x2="12" y1="8" y2="12" /> <line x1="12" x2="12.01" y1="16" y2="16" />',
  message: '<path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z" />',
  history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /> <path d="M3 3v5h5" /> <path d="M12 7v5l4 2" />',
  arrowDown: '<path d="M12 5v14" /> <path d="m19 12-7 7-7-7" />',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />',
  fileSearch: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" /> <path d="M14 2v5a1 1 0 0 0 1 1h5" /> <circle cx="11.5" cy="14.5" r="2.5" /> <path d="M13.3 16.3 15 18" />',
  filePlus: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" /> <path d="M14 2v5a1 1 0 0 0 1 1h5" /> <path d="M9 15h6" /> <path d="M12 18v-6" />',
  tree: '<path d="M8 5h13" /> <path d="M13 12h8" /> <path d="M13 19h8" /> <path d="M3 10a2 2 0 0 0 2 2h3" /> <path d="M3 5v12a2 2 0 0 0 2 2h3" />',
  pause: '<rect x="14" y="3" width="5" height="18" rx="1" /> <rect x="5" y="3" width="5" height="18" rx="1" />',
  play: '<path d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z" />',
  hourglass: '<path d="M5 22h14" /> <path d="M5 2h14" /> <path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22" /> <path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2" />',
  key: '<path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" /> <circle cx="16.5" cy="7.5" r=".5" fill="currentColor" />',
  github: '<path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21"/>',
};
// Colour for each menu icon, so lists read at a glance.
const ICON_HUE = { agents: 'violet', bot: 'violet', tree: 'violet', fileDiff: 'green', filePlus: 'green', gauge: 'gold', brain: 'violet', plan: 'blue', history: 'orange', external: 'sky', sparkle: 'gold', hand: 'orange', message: 'teal', compact: 'blue', edit: 'sky', plug: 'pink', slash: 'pink', shield: 'green', zap: 'orange', file: 'sky', info: 'blue', stop: 'coral', power: 'coral', toBg: 'orange', camera: 'pink', image: 'violet', computer: 'blue', terminal: 'orange', phone: 'teal', globe: 'teal', key: 'gold', bell: 'gold', theme: 'violet', link: 'sky', trash: 'coral', logout: 'coral', github: 'fg', search: 'sky', copy: 'dim', plus: 'gold', x: 'coral', check: 'green', ultra: 'pink', fastForward: 'orange', eye: 'teal', away: 'violet' };
function icon(name, cls) {
  return `<svg class="ico ${cls || ''}" data-i="${name}" viewBox="0 0 24 24" aria-hidden="true">${ICON_PATHS[name] || ICON_PATHS.info}</svg>`;
}

// ================================================================== storage
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};
// Served by a bridge (browser) vs bundled in the Android app (file://) or hosted on its own
// (GitHub Pages build, marked with <meta name="tetherline-hosted">): then every computer is remote.
const HOSTED = !!document.querySelector('meta[name="tetherline-hosted"]');
const SAME_ORIGIN = /^https?:$/.test(location.protocol) && !HOSTED;

// ================================================================== theme
function applyTheme() {
  const t = store.get('cr.theme') || 'dark';
  document.documentElement.dataset.theme = t;
  const dark = t === 'dark' || (t === 'system' && !(window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches));
  if (NATIVE && NATIVE.setDarkBars) NATIVE.setDarkBars(dark);
}
applyTheme();

// ================================================================== computers (hosts)
// Each paired computer: { id, name, base ('' = this page's own bridge), token } (Wi-Fi / Tailscale),
// or { id: 'r:<deviceId>', name, relay: { deviceId } } for a computer reached through the relay.
const DEV_ID_RE = /^[A-Za-z0-9_-]{8,40}$/;
function loadHosts() {
  try {
    const h = JSON.parse(store.get('cr.hosts') || '[]');
    if (!Array.isArray(h)) return [];
    return h.filter(x => x && typeof x.id === 'string' && (x.relay ? DEV_ID_RE.test(x.relay.deviceId) && x.id === 'r:' + x.relay.deviceId : typeof x.token === 'string'));
  } catch { return []; }
}
function saveHosts() {
  store.set('cr.hosts', JSON.stringify(HOSTS.map(h => h.relay
    ? { id: h.id, name: h.name, relay: { deviceId: h.relay.deviceId } }
    : { id: h.id, name: h.name, base: h.base, token: h.token })));
  if (NATIVE && NATIVE.setHasHosts) NATIVE.setHasHosts(hasAny());
}
let HOSTS = loadHosts();
let Relay = null;       // the RelayHub, created once its class is defined (below)
/** Anything to show on the home screen: a paired computer, or a GitHub sign-in (computers may follow). */
const hasAny = () => HOSTS.length > 0 || !!(Relay && Relay.signedIn);
const RT = new Map();   // id -> runtime { es, state, recent, clientId, connected }
let PENDING_PAIR = null, PENDING_ADD = null, PENDING_LOGIN = null, PENDING_ERR = null;
(function readHash() {
  const h = location.hash.replace(/^#/, '');
  const t = fragParam(h, 'token');
  const c = fragParam(h, 'pair') || fragParam(h, 'code');
  const a = fragParam(h, 'add');
  // Back from GitHub sign-in: the one-time code rides in the fragment (never sent to a server).
  if (fragParam(h, 'relay_login')) PENDING_LOGIN = h;
  if (t && SAME_ORIGIN) upsertHost({ base: '', token: t, name: location.hostname });
  // v0.2 single-computer storage
  const legacy = store.get('cr.token');
  if (legacy && SAME_ORIGIN && !HOSTS.length) upsertHost({ base: '', token: legacy, name: location.hostname });
  store.del('cr.token');
  const code = c ? normCode(c) : '';
  if (c && !CODE_RE.test(code)) PENDING_ERR = "That pairing link has an old or broken code. Get a new one in VS Code.";
  else if (a && code) PENDING_ADD = { base: a, code };
  else if (code && SAME_ORIGIN) PENDING_PAIR = code;
  // Codes and keys leave the address bar (and history) right away.
  if (t || c || a || PENDING_LOGIN) history.replaceState(null, '', location.pathname + location.search);
})();

function upsertHost(h) {
  const ex = HOSTS.find(x => x.base === h.base);
  if (ex) { ex.token = h.token; if (h.name) ex.name = h.name; saveHosts(); return ex; }
  const n = { id: 'h' + Math.random().toString(36).slice(2, 9), name: h.name || 'Computer', base: h.base, token: h.token };
  HOSTS.push(n); saveHosts(); return n;
}
function hostById(id) { return HOSTS.find(h => h.id === id) || null; }
function rt(id) { let r = RT.get(id); if (!r) { r = { es: null, state: null, recent: [], clientId: null, connected: false }; RT.set(id, r); } return r; }
function normalizeBase(input) {
  let b = String(input || '').trim();
  if (!b) return null;
  if (!/^https?:\/\//i.test(b)) b = (location.protocol === 'https:' ? 'https://' : 'http://') + b;
  try {
    const u = new URL(b);
    if (!u.hostname) return null;
    const port = u.port || (u.protocol === 'http:' ? '8765' : '');
    return `${u.protocol}//${u.hostname.includes(':') ? '[' + u.hostname + ']' : u.hostname}${port ? ':' + port : ''}`;
  } catch { return null; }
}

// ================================================================== state
const S = {
  loading: false, queued: [], loadToken: 0,
  view: 'home', hostId: null, sid: null,
  controls: null, seen: new Set(), toolResults: new Map(), answers: {},
  draft: null, turnStart: 0, prevState: null, awaiting: null, images: [], addMode: false,
};

const MODES = {   // same names and meanings as the VS Code panel
  default: { label: 'Manual', icon: 'hand', desc: 'Asks before edits and most commands' },
  acceptEdits: { label: 'Accept edits', short: 'Edits', icon: 'edit', desc: 'Edits and deletes project files without asking' },
  plan: { label: 'Plan', icon: 'plan', desc: 'Explores and presents a plan before editing' },
  auto: { label: 'Auto', icon: 'zap', desc: 'Runs what it judges lower-risk, blocks the rest, rarely asks' },
  dontAsk: { label: "Don't ask", icon: 'ban', desc: 'Denies actions that need approval' },
  bypassPermissions: { label: 'Bypass permissions', short: 'Bypass', icon: 'alert', desc: 'Runs even dangerous commands without asking' },
};
const EFFORT_LABEL = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const FALLBACK_MODELS = [
  { value: 'default', name: 'Default', efforts: EFFORTS },
  { value: 'opus', name: 'Opus', efforts: EFFORTS },
  { value: 'sonnet', name: 'Sonnet', efforts: EFFORTS },
  { value: 'haiku', name: 'Haiku', efforts: EFFORTS },
];
const WHERE = { vscode: 'VS Code', phone: 'Running here', terminal: 'Terminal' };

// ================================================================== api
/** Errors an older bridge gives for things it can't do yet, turned into what to do about it. */
async function hostApi(h, method, path, body) {
  try { return await hostApiRaw(h, method, path, body); }
  catch (e) {
    const newRoute = /^\/api\/(file|relay\/decide)\b/.test(path);
    if (h && (e.message === 'Unknown action' || (newRoute && e.message === 'not found'))) {
      throw new Error(`${h.name} runs an older Tetherline extension that can't do this yet. Update the extension there (in a dev container, inside the container).`);
    }
    throw e;
  }
}
async function hostApiRaw(h, method, path, body) {
  if (!h) throw new Error('No computer selected');
  if (h.relay) {
    // Relay computers are only reachable over their end-to-end encrypted channel: no HTTP fallback.
    const c = Relay && Relay.channels.get(h.relay.deviceId);
    if (!c || !c.ready) throw new Error(relayBlocked(h, c));
    let res;
    try { res = await c.request(method, path, body); }
    catch (e) { throw new Error(e.message === 'timeout' ? `${h.name} didn't answer in time. Try again.` : relayBlocked(h, c)); }
    if (!res || typeof res.status !== 'number') throw new Error(`${h.name} sent an unexpected answer`);
    if (res.status >= 400) throw new Error((res.body && typeof res.body.error === 'string' && res.body.error) || `HTTP ${res.status}`);
    return res.body || {};
  }
  const live = RT.get(h.id);
  if (live && live.es && live.es.ready && path !== '/api/watch') {
    try {
      const res = await live.es.request(method, path, body);
      if (res.status === 401) { removeHost(h.id, true); throw new Error(`${h.name} no longer accepts this phone. Pair it again.`); }
      if (res.status >= 400) throw new Error((res.body && res.body.error) || `HTTP ${res.status}`);
      return res.body || {};
    } catch (e) { if (e.message !== 'reconnecting' && e.message !== 'timeout') throw e; /* fall through to HTTP */ }
  }
  let r;
  try { r = await fetch(h.base + path, { method, headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); }
  catch { throw new Error(`Can't reach ${h.name}. Is VS Code running and the phone on the same network or Tailscale?`); }
  let j = {};
  try { j = await r.json(); } catch { /* empty */ }
  if (r.status === 401) { removeHost(h.id, true); throw new Error(`${h.name} no longer accepts this phone. Pair it again.`); }
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
const api = (method, path, body) => hostApi(hostById(S.hostId), method, path, body);

function deviceName() {
  if (NATIVE && NATIVE.deviceName) { try { const n = NATIVE.deviceName(); if (n) return n; } catch { /* ignore */ } }
  const ua = navigator.userAgent;
  const m = ua.match(/Android [\d.]+; ([^;)]+?)(?: Build|\))/);
  if (m && m[1] && m[1] !== 'K') return m[1].trim();
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/Android/.test(ua)) return 'Android phone';
  if (/Mac OS X/.test(ua)) return 'Mac browser';
  if (/Windows/.test(ua)) return 'Windows browser';
  return 'Browser';
}

/** Pair with a computer: exchange its one-time code for this device's own key. */
async function pairHost(base, code) {
  let r;
  try { r = await fetch(base + '/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: deviceName() }) }); }
  catch { throw new Error("Can't reach that address. Check it, and that the phone is on the same network or Tailscale."); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Pairing failed');
  let name = 'Computer';
  try { const st = await (await fetch(base + '/api/state', { headers: { Authorization: 'Bearer ' + j.token } })).json(); name = st.host || name; } catch { /* keep default */ }
  const h = upsertHost({ base, token: j.token, name });
  connectHost(h);
  return h;
}
/**
 * A pairing link or QR code (tetherline://pair, #add=…) never pairs by itself: any web page can open
 * such a link. It fills in the pair form, shows the address, and you tap Pair.
 */
function prefillPair(base, code) {
  S.addMode = hasAny(); S.showPairForm = true;
  show('setup');
  $('#pair-addr').hidden = false;
  $('#pair-addr').value = String(base || '').slice(0, 300);
  $('#pair-code').value = normCode(code || '');
  $('#pair-err').textContent = '';
  $('#gh-note').hidden = false;
  $('#gh-note').textContent = 'Check that this is your computer\'s address (the one VS Code shows), then tap Pair. Only pair computers you own.';
}
window.onNativePair = (base, code) => prefillPair(base, code);

function clearFeedCache(hostId) {
  try {
    const idx = JSON.parse(store.get('cr.feedIdx') || '[]');
    const keep = [];
    for (const k of idx) { if (!hostId || k.startsWith('cr.feed:' + hostId + ':')) store.del(k); else keep.push(k); }
    store.set('cr.feedIdx', JSON.stringify(keep));
  } catch { /* ignore */ }
}
function removeHost(id, revoked) {
  clearFeedCache(id);
  const r = RT.get(id); if (r && r.es) r.es.close(); RT.delete(id);
  HOSTS = HOSTS.filter(h => h.id !== id); saveHosts();
  if (S.hostId === id) { S.hostId = null; if (S.view === 'session') show('home'); }
  if (!hasAny()) show('setup'); else if (S.view === 'home') renderHome();
  if (revoked) toast('A computer removed this phone. Pair again to reconnect.', 'error');
}

// ================================================================== live streams (one per computer)
/** Server-Sent Events over fetch, so the device key travels in a header (never in a URL or log). */
class AuthStream {
  constructor(url, token, on) { this.url = url; this.token = token; this.on = on; this.closed = false; this.delay = 1000; this.connect(); }
  async connect() {
    if (this.closed) return;
    this.ctrl = new AbortController();
    let res;
    try { res = await fetch(this.url, { headers: { Authorization: 'Bearer ' + this.token, Accept: 'text/event-stream' }, signal: this.ctrl.signal, cache: 'no-store' }); }
    catch { return this.retry(); }
    if (res.status === 401) { this.on.unauthorized && this.on.unauthorized(); return; }
    if (!res.ok || !res.body) return this.retry();
    this.delay = 1000;
    this.on.open && this.on.open();
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          let ev = 'message', data = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event: ')) ev = line.slice(7);
            else if (line.startsWith('data: ')) data += (data ? '\n' : '') + line.slice(6);
          }
          if (data && this.on[ev]) { try { this.on[ev](JSON.parse(data)); } catch (e) { console.error(e); } }
        }
      }
    } catch { /* dropped */ }
    this.retry();
  }
  retry() {
    if (this.closed) return;
    this.on.error && this.on.error();
    setTimeout(() => this.connect(), this.delay);
    this.delay = Math.min(this.delay * 2, 15000);
  }
  close() { this.closed = true; try { this.ctrl && this.ctrl.abort(); } catch { /* ignore */ } }
}

/** One live channel per computer: WebSocket first (push + requests), authenticated SSE as fallback. */
class LiveSocket {
  constructor(h, on) {
    this.h = h; this.on = on; this.closed = false; this.delay = 800; this.pending = new Map(); this.seq = 0; this.fails = 0;
    this.connect();
  }
  get ready() { return !!(this.ws && this.ws.readyState === 1); }
  connect() {
    if (this.closed) return;
    if (this.fails >= 2 || typeof WebSocket === 'undefined') return this.fallback();
    const base = this.h.base || location.origin;
    const url = base.replace(/^http/, 'ws') + '/api/ws' + (this.on.watchQuery ? this.on.watchQuery() : '');
    let ws;
    try { ws = new WebSocket(url, ['tetherline', 'cr.' + this.h.token]); } catch { this.fails++; return this.retry(); }
    this.ws = ws;
    let opened = false;
    ws.onopen = () => { opened = true; this.fails = 0; this.delay = 800; this.on.open && this.on.open(); this.lastMsg = Date.now(); };
    ws.onmessage = ev => {
      this.lastMsg = Date.now();
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.e === 'res') { const p = this.pending.get(m.d.id); if (p) { this.pending.delete(m.d.id); clearTimeout(p.t); p.resolve(m.d); } return; }
      const fn = this.on[m.e]; if (fn) { try { fn(m.d); } catch (e) { console.error(e); } }
    };
    ws.onclose = ev => {
      for (const [, p] of this.pending) { clearTimeout(p.t); p.reject(new Error('reconnecting')); }
      this.pending.clear();
      if (this.closed) return;
      if (!opened) this.fails++;
      // 401 during the handshake shows up as a close before open: confirm over HTTP.
      if (!opened && this.on.checkAuth) this.on.checkAuth();
      this.on.error && this.on.error();
      this.retry();
    };
    ws.onerror = () => { /* close follows */ };
    clearInterval(this.watchdog);
    this.watchdog = setInterval(() => { if (this.ready && Date.now() - this.lastMsg > 50000) { try { ws.close(); } catch { /* ignore */ } } }, 10000);
  }
  fallback() {
    if (this.sse) return;
    const base = this.h.base;
    this.sse = new AuthStream(base + '/api/stream' + (this.on.watchQuery ? this.on.watchQuery() : ''), this.h.token, this.on);
  }
  retry() { if (this.closed) return; setTimeout(() => this.connect(), this.delay); this.delay = Math.min(this.delay * 2, 15000); }
  request(method, path, body) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error('timeout')); }, 45000);
      this.pending.set(id, { resolve, reject, t });
      this.ws.send(JSON.stringify({ op: 'req', id, method, path, body }));
    });
  }
  watch(sessionId) { if (this.ready) this.ws.send(JSON.stringify({ op: 'watch', sessionId })); }
  close() { this.closed = true; clearInterval(this.watchdog); try { this.ws && this.ws.close(); } catch { /* ignore */ } if (this.sse) this.sse.close(); }
}

// ================================================================== relay (Sign in with GitHub)
// See docs/relay-protocol.md. The relay only routes ciphertext between devices of one GitHub
// account; every computer still approves this phone once (safety code, built from both keys and
// commit/reveal nonces), the user confirms the code on this phone too, and this phone pins each
// computer's public key on first approval. Pins are only reset by signing out.
const RELAY_TOKEN_RE = /^gh\d{1,15}\.([A-Za-z0-9_-]{8,40})\.[A-Za-z0-9_-]{20,80}$/;
const LOGIN_CODE_RE = /^gh\d{1,15}\.[A-Za-z0-9_-]{20,80}$/;
const PUBKEY_RE = /^[A-Za-z0-9_-]{80,100}$/;          // raw P-256 point, base64url (87 chars)
const MAX_RELAY_FRAME = 32 * 1024 * 1024;
const MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
// Handler names a computer must never trigger by sending an event with that name.
const INTERNAL_HANDLERS = new Set(['open', 'error', 'checkAuth', 'unauthorized', 'watchQuery', 'watchSid']);

/** https only (plain http just for a relay on this machine); no credentials, query or fragment. */
function normalizeRelayUrl(input) {
  const s = String(input || '').trim();
  if (!s || s.length > 300) return null;
  let u;
  try { u = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s); } catch { return null; }
  const loopback = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) return null;
  if (u.username || u.password || u.search || u.hash) return null;
  return (u.origin + u.pathname).replace(/\/+$/, '');
}
const RELAY_DEFAULT = normalizeRelayUrl((document.querySelector('meta[name="tetherline-relay"]') || {}).content);
const relayUrl = () => normalizeRelayUrl(store.get('cr.relayCustom')) || RELAY_DEFAULT;
/** GitHub sign-in needs a relay, WebCrypto (secure pages only) and a way back into the app. */
function canRelaySignIn() {
  if (!relayUrl() || !E2E || !E2E.available()) return false;
  return NATIVE ? typeof NATIVE.openExternal === 'function' : /^https?:$/.test(location.protocol);
}
const cleanName = s => String(s || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60);
/** Only GitHub's avatar host: anything else would let the relay make this phone fetch arbitrary URLs. */
function safeAvatar(u) {
  try { const x = new URL(String(u || '')); return x.protocol === 'https:' && x.hostname === 'avatars.githubusercontent.com' ? x.href : ''; } catch { return ''; }
}
function cleanAccount(a) {
  a = a && typeof a === 'object' ? a : {};
  const login = /^[A-Za-z0-9-]{1,39}$/.test(String(a.login || '')) ? String(a.login) : '';
  return { login, name: cleanName(a.name), avatar: safeAvatar(a.avatar) };
}
function loadRelayState() {
  try {
    const s = JSON.parse(store.get('cr.relay') || 'null');
    const m = s && RELAY_TOKEN_RE.exec(String(s.token || ''));
    if (m && normalizeRelayUrl(s.url) === s.url && m[1] === s.deviceId) return { url: s.url, token: s.token, deviceId: s.deviceId, account: cleanAccount(s.account) };
  } catch { /* corrupt: signed out */ }
  return null;
}
function readMap(k) { try { const m = JSON.parse(store.get(k) || '{}'); return m && typeof m === 'object' && !Array.isArray(m) ? m : {}; } catch { return {}; } }
/** deviceId -> pinned public key of each computer that approved this phone. */
const relayPins = () => readMap('cr.relayPins');
/** deviceId -> public key whose safety code the user confirmed on this phone (pinning requires that tap). */
const relaySeen = () => readMap('cr.relaySeen');
function setMapKey(k, id, v) { const m = readMap(k); if (v == null) delete m[id]; else m[id] = v; store.set(k, JSON.stringify(m)); }

/** This phone's relay key pair. The private key is non-extractable and lives in IndexedDB. */
const PhoneKey = {
  mem: null,
  open() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('no IndexedDB'));
      const r = indexedDB.open('tetherline', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('keys');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error || new Error('IndexedDB failed'));
      r.onblocked = () => reject(new Error('IndexedDB blocked'));
    });
  },
  async tx(mode, fn) {
    const db = await this.open();
    try {
      return await new Promise((resolve, reject) => {
        const t = db.transaction('keys', mode);
        const req = fn(t.objectStore('keys'));
        t.oncomplete = () => resolve(req && req.result);
        t.onerror = t.onabort = () => reject(t.error || new Error('IndexedDB failed'));
      });
    } finally { db.close(); }
  },
  async load() {
    if (this.mem) return this.mem;
    try {
      const v = await this.tx('readonly', s => s.get('phone'));
      if (v && v.privateKey && typeof v.publicKey === 'string' && PUBKEY_RE.test(v.publicKey)) this.mem = v;
    } catch { /* unavailable */ }
    return this.mem;
  },
  /** A fresh key for every sign-in, so each sign-in is a new identity every computer approves. */
  async create() {
    const kp = await E2E.generateKeyPair(false);
    this.mem = { privateKey: kp.privateKey, publicKey: kp.publicKey };
    let persisted = false;
    try { await this.tx('readwrite', s => s.put(this.mem, 'phone')); persisted = true; } catch { /* in memory only */ }
    return { kp: this.mem, persisted };
  },
  async clear() { this.mem = null; try { await this.tx('readwrite', s => s.delete('phone')); } catch { /* nothing stored */ } },
};

const RELAY_STATUS = {
  offline: 'Offline', connecting: 'Connecting', pending: 'Waiting for approval', approved: 'Connected',
  denied: 'Denied', busy: 'Busy', 'key-changed': 'Key changed', unverified: 'Not verified',
};

/**
 * One end-to-end encrypted conversation with one computer. Offers the same interface as
 * LiveSocket (ready, request, watch, close + the handlers connectHost passes), plus `status`:
 * 'offline' | 'connecting' | 'pending' (with `code` once the nonces are exchanged) | 'approved' |
 * 'denied' | 'busy' (too many requests waiting on that computer) | 'key-changed' |
 * 'unverified' (claimed approval without the user confirming a safety code here, or a nonce reveal
 * that didn't match its commitment).
 */
class RelayChannel {
  constructor(hub, deviceId) {
    this.hub = hub; this.deviceId = deviceId; this.name = 'Computer';
    this.publicKey = null; this.online = false; this.status = 'offline'; this.code = null; this.mismatch = false;
    this.on = null; this.ch = null; this.keyFor = null; this.pending = new Map(); this.seq = 0; this.gen = 0; this.tries = 0;
    // Safety code exchange for the current session: { sid, commit, nonce, code }. `approvedWaiting`:
    // the computer said yes, but the user hasn't confirmed the code on this phone yet.
    this.sas = null; this.approvedWaiting = false; this.tampered = false; this.lastHello = 0;
    // seal/open are async: both directions go through queues so counters stay strictly ordered.
    this.sendQ = Promise.resolve(); this.recvQ = Promise.resolve();
  }
  get ready() { return this.status === 'approved' && !!this.ch && this.ch.ready && this.hub.conn === 'open'; }
  attach(on) { this.on = on; if (this.online) this.start(); }
  close() { this.on = null; this.failPending('reconnecting'); }
  blocked() { return this.status === 'key-changed' || this.status === 'unverified'; }

  /** New presence info for this computer. */
  update(d) {
    let pin = relayPins()[this.deviceId];
    // A computer that signed in again gets a new id but keeps its key: that key was already verified.
    if (!pin && Object.values(relayPins()).includes(d.publicKey)) { setMapKey('cr.relayPins', this.deviceId, d.publicKey); pin = d.publicKey; }
    const keyMoved = this.publicKey && this.publicKey !== d.publicKey;
    this.publicKey = d.publicKey;
    if (pin && pin !== d.publicKey) { this.online = !!d.online; this.gen++; clearTimeout(this.helloT); this.setStatus('key-changed'); return; }
    if (this.status === 'key-changed') this.status = 'offline';   // the pinned key is back
    if (d.online && (!this.online || keyMoved)) { this.online = true; this.tries = 0; this.start(); }
    else if (!d.online && this.online) this.setOffline();
  }

  /** (Re)starts the session: derive the pair key if needed, then send a fresh hello. */
  async start() {
    if (this.blocked() && this.status !== 'unverified') return;
    const hub = this.hub;
    if (!this.online || hub.conn !== 'open' || !this.publicKey || !hub.key || !hub.state) { this.setStatus('offline'); return; }
    const gen = ++this.gen;
    clearTimeout(this.helloT); clearTimeout(this.busyT);
    // A new session: the safety code (if any) belonged to the old one's nonces.
    this.sas = null; this.code = null; this.mismatch = false; this.approvedWaiting = false; this.tampered = false;
    this.lastHello = Date.now();
    this.setStatus('connecting');
    try {
      if (this.keyFor !== this.publicKey) {
        const pub = this.publicKey;
        const key = await E2E.deriveKey(hub.key.privateKey, pub, hub.state.deviceId, this.deviceId);
        if (gen !== this.gen) return;
        this.ch = new E2E.Channel({ role: 'phone', myId: hub.state.deviceId, theirId: this.deviceId, key });
        this.keyFor = pub;
      }
      const info = { name: deviceName(), login: (hub.state.account || {}).login || '' };
      await this.enqueue(async () => {
        if (gen !== this.gen) return;
        const data = await this.ch.hello(info);
        if (gen === this.gen) hub.raw({ t: 'msg', to: this.deviceId, data });
      });
      // No answer (computer busy or an older version): ask again, backing off.
      const wait = Math.min(20000 * 2 ** this.tries++, 160000);
      this.helloT = setTimeout(() => { if (gen === this.gen && this.status === 'connecting') this.start(); }, wait);
    } catch (e) { console.error(e); if (gen === this.gen) this.setStatus('offline'); }
  }

  setOffline() {
    this.online = false; this.gen++; clearTimeout(this.helloT);
    if (!this.blocked()) this.setStatus('offline'); else this.failPending('reconnecting');
  }

  setStatus(s) {
    const was = this.status;
    this.status = s;
    if (s !== 'approved') this.failPending('reconnecting');
    if (was !== s) {
      if (s === 'approved' && this.on && this.on.open) this.on.open();
      else if (was === 'approved' && this.on && this.on.error) this.on.error();
    }
    this.hub.changed();
  }

  enqueue(fn) { const p = this.sendQ.then(fn); this.sendQ = p.catch(() => {}); return p; }
  send(m) {
    const gen = this.gen;
    return this.enqueue(async () => {
      if (gen !== this.gen || !this.ready) throw new Error('reconnecting');
      const data = await this.ch.seal(m);
      if (gen !== this.gen || !this.hub.raw({ t: 'msg', to: this.deviceId, data })) throw new Error('reconnecting');
    });
  }
  rpc(payload) {
    if (!this.ready) return Promise.reject(new Error('reconnecting'));
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error('timeout')); this.resync(); }, 45000);
      this.pending.set(id, { resolve, reject, t });
      this.send({ ...payload, id }).catch(e => { const p = this.pending.get(id); if (p) { this.pending.delete(id); clearTimeout(p.t); reject(e); } });
    });
  }
  request(method, path, body) { return this.rpc({ op: 'req', method, path, body }); }
  media(ref) { return this.rpc({ op: 'media', ref }); }
  watch(sessionId) { if (this.ready) this.send({ op: 'watch', sessionId }).catch(() => {}); }
  failPending(why) {
    for (const [, p] of this.pending) { clearTimeout(p.t); p.reject(new Error(why)); }
    this.pending.clear();
  }
  /**
   * An approved session stopped answering. The computer may have restarted its side (its relay
   * socket reconnected without the relay ever reporting it offline, or the relay replayed an old
   * hello): a fresh hello puts both ends back on one session. At most every 10 s.
   */
  resync() {
    if (this.status === 'approved' && this.online && Date.now() - this.lastHello > 10000) this.start();
  }

  recv(data) {
    if (data.length > MAX_RELAY_FRAME) return;
    this.recvQ = this.recvQ.then(async () => {
      if (!this.ch) return;
      const f = await this.ch.open(data);   // null: forged, replayed, stale session or not for us
      if (!f) return;
      if (f.type === 'welcome') await this.onWelcome(f);
      else if (f.type === 'data') this.onData(f.m);
    }).catch(e => console.error(e));
  }

  async onWelcome(f) {
    clearTimeout(this.helloT);
    if (f.status === 'approved') {
      const pin = relayPins()[this.deviceId];
      if (pin && pin !== this.keyFor) { this.setStatus('key-changed'); return; }
      if (!pin) {
        // First approval: only trust a key whose safety code the user confirmed on this phone. A
        // computer (or a relay posing as one) that claims "approved" without that step is refused.
        if (relaySeen()[this.deviceId] !== this.keyFor) {
          // Allowed on the computer before the tap here: wait for the user to confirm the code.
          if (this.code && !this.mismatch && this.sas && this.ch && this.sas.sid === this.ch.sid) { this.approvedWaiting = true; this.setStatus('pending'); return; }
          this.setStatus('unverified'); return;
        }
        setMapKey('cr.relayPins', this.deviceId, this.keyFor);
      }
      this.tries = 0; this.approvedWaiting = false;
      this.setStatus('approved');
    } else if (f.status === 'pending') await this.onPending(f);
    else if (f.status === 'denied') {
      if (f.reason === 'busy') {
        // Too many phones waiting on that computer: no cooldown, so ask again in a while.
        this.setStatus('busy');
        const gen = this.gen;
        clearTimeout(this.busyT);
        this.busyT = setTimeout(() => { if (gen === this.gen && this.status === 'busy') this.start(); }, 60000);
      } else this.setStatus('denied');
    }
  }

  /**
   * Safety code, commit/reveal (E2E.sasCode): the computer first commits to its nonce, we answer
   * with ours, then it reveals its nonce and we check it against the commitment. Only one
   * commitment and one reveal per session are accepted, so a relay in the middle gets one blind
   * guess per session.
   */
  async onPending(f) {
    const ch = this.ch, sid = ch && ch.sid, gen = this.gen;
    if (!sid) return;
    if (typeof f.commit === 'string') {
      if (!/^[A-Za-z0-9_-]{43}$/.test(f.commit) || (this.sas && this.sas.sid === sid)) return;
      const nonce = E2E.randomId(16);
      this.sas = { sid, commit: f.commit, nonce, code: null };
      this.code = null; this.mismatch = false; this.approvedWaiting = false;
      this.setStatus('pending');
      // Not awaited: sending goes through sendQ while we're still inside recvQ.
      this.enqueue(async () => {
        if (gen !== this.gen || this.ch !== ch || ch.sid !== sid) return;
        const data = await ch.seal({ op: 'sas', nonce });
        if (gen === this.gen) this.hub.raw({ t: 'msg', to: this.deviceId, data });
      }).catch(e => console.error(e));
      return;
    }
    if (typeof f.nonce === 'string') {
      const s = this.sas;
      if (!s || s.sid !== sid || s.code || !/^[A-Za-z0-9_-]{16,64}$/.test(f.nonce)) return;
      if (await E2E.commit(f.nonce) !== s.commit) {
        // The reveal doesn't match what was promised: someone changed it on the way.
        this.tampered = true; this.setStatus('unverified'); return;
      }
      const code = await E2E.sasCode(this.hub.key.publicKey, this.keyFor, s.nonce, f.nonce);
      if (this.sas !== s || gen !== this.gen) return;
      s.code = code; this.code = code;
      // The phone shows its own code; the computer's copy is only a cross-check.
      this.mismatch = typeof f.code === 'string' && normCode(f.code) !== normCode(code);
      this.setStatus('pending');
    }
  }

  /** The user tapped "the codes match": only now may this computer's key be pinned. */
  confirmCode() {
    if (this.status !== 'pending' || !this.code || this.mismatch || !this.keyFor) return;
    setMapKey('cr.relaySeen', this.deviceId, this.keyFor);
    if (this.approvedWaiting) {
      setMapKey('cr.relayPins', this.deviceId, this.keyFor);
      this.approvedWaiting = false; this.tries = 0;
      this.setStatus('approved');
    } else this.hub.changed();
  }
  get confirmed() { return !!this.keyFor && relaySeen()[this.deviceId] === this.keyFor; }

  onData(m) {
    if (!m || typeof m !== 'object' || typeof m.e !== 'string') return;
    if (m.e === 'res') {
      const d = m.d && typeof m.d === 'object' ? m.d : {};
      const p = this.pending.get(d.id);
      if (p) { this.pending.delete(d.id); clearTimeout(p.t); p.resolve(d); }
      return;
    }
    if (!this.on || this.status !== 'approved' || INTERNAL_HANDLERS.has(m.e)) return;
    // A new bridge client: tell it which session this phone is looking at (LiveSocket does this in its URL).
    if (m.e === 'hello' && this.on.watchSid) { const w = this.on.watchSid(); if (w) this.watch(w); }
    const fn = Object.prototype.hasOwnProperty.call(this.on, m.e) ? this.on[m.e] : null;
    if (typeof fn === 'function') { try { fn(m.d); } catch (e) { console.error(e); } }
  }
}

/** One WebSocket to the relay for the whole account; one RelayChannel per computer. */
class RelayHub {
  constructor() {
    this.state = loadRelayState(); this.key = null;
    this.ws = null; this.conn = 'off'; this.closed = true; this.delay = 1000;
    this.channels = new Map();
  }
  get signedIn() { return !!this.state; }
  channel(id) { let c = this.channels.get(id); if (!c) { c = new RelayChannel(this, id); this.channels.set(id, c); } return c; }
  attach(h, on) { const c = this.channel(h.relay.deviceId); c.name = h.name; c.attach(on); return c; }

  async start() {
    if (!this.state || !this.closed) return;
    this.key = await PhoneKey.load();
    if (!this.state) return;
    if (!this.key) {
      await relaySignOut({ msg: "This phone's sign-in key wasn't saved (app storage was cleared or isn't available). Sign in with GitHub again." });
      return;
    }
    this.closed = false;
    // One tab per browser talks to the relay. Tabs share this phone's device id and key, and the
    // computer keeps one session per phone, so a second tab's hello would silently cut off the
    // first. Other tabs wait for the lock and show that Tetherline is open elsewhere.
    if (navigator.locks && navigator.locks.request) {
      const run = (this.lockRun || 0) + 1;
      this.lockRun = run;
      this.conn = 'elsewhere'; this.changed();
      navigator.locks.request('tetherline-relay', () => {
        if (this.closed || this.lockRun !== run) return undefined;   // signed out while waiting: let go at once
        return new Promise(release => { this.releaseLock = release; this.connect(); });
      }).catch(e => { console.error(e); if (!this.closed && this.lockRun === run && !this.ws) this.connect(); });
      return;
    }
    this.connect();
  }
  stop() {
    this.closed = true; clearTimeout(this.retryT); clearInterval(this.pingT);
    this.lockRun = (this.lockRun || 0) + 1;
    if (this.releaseLock) { this.releaseLock(); this.releaseLock = null; }
    const ws = this.ws; this.ws = null; this.conn = 'off';
    try { ws && ws.close(1000); } catch { /* ignore */ }
    for (const c of this.channels.values()) c.setOffline();
  }

  connect() {
    if (this.closed || !this.state) return;
    clearTimeout(this.retryT);
    this.conn = 'connecting'; this.changed();
    let ws;
    // The token rides in the subprotocol header, never in the URL.
    try { ws = new WebSocket(this.state.url.replace(/^http/, 'ws') + '/ws', ['tetherline-relay', 'rt.' + this.state.token]); }
    catch { this.conn = 'off'; this.retry(); return; }
    this.ws = ws;
    let opened = false;
    ws.onopen = () => {
      if (ws !== this.ws) return;
      opened = true; this.delay = 1000; this.conn = 'open'; this.lastMsg = Date.now(); this.changed();
      clearInterval(this.pingT);
      this.pingT = setInterval(() => {
        if (ws !== this.ws) return;
        if (Date.now() - this.lastMsg > 60000) { try { ws.close(); } catch { /* ignore */ } return; }   // dead link
        this.raw({ t: 'ping' });
      }, 25000);
      // Computers get a hello once the presence list (with their keys) arrives.
    };
    ws.onmessage = ev => {
      if (ws !== this.ws) return;
      this.lastMsg = Date.now();
      if (typeof ev.data !== 'string' || ev.data.length > MAX_RELAY_FRAME) return;
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m && typeof m === 'object') this.onFrame(m);
    };
    ws.onclose = ev => {
      if (ws !== this.ws) return;
      this.ws = null; clearInterval(this.pingT); this.conn = 'off';
      for (const c of this.channels.values()) c.setOffline();
      this.changed();
      if (this.closed) return;
      if (ev.code === 4001) { relaySignOut({ msg: 'This phone was removed from your Tetherline account. Sign in again to reconnect.' }); return; }
      // A 401 handshake shows up as a close before open: confirm over HTTP.
      if (!opened) this.checkAuth();
      this.retry(ev.code === 4008);
    };
    ws.onerror = () => { /* close follows */ };
  }
  retry(slow) {
    if (this.closed) return;
    clearTimeout(this.retryT);
    const d = slow ? Math.max(this.delay, 15000) : this.delay;
    this.retryT = setTimeout(() => this.connect(), d + Math.random() * 500);
    this.delay = Math.min(this.delay * 2, 30000);
  }
  async checkAuth() {
    if (Date.now() - (this.lastCheck || 0) < 30000 || !this.state) return;
    this.lastCheck = Date.now();
    const st = this.state;
    try {
      const r = await fetch(st.url + '/api/me', { headers: { Authorization: 'Bearer ' + st.token }, cache: 'no-store', credentials: 'omit' });
      if (r.status === 401 && this.state === st) relaySignOut({ msg: 'Your Tetherline sign-in ended. Sign in with GitHub again.' });
    } catch { /* offline: keep retrying */ }
  }
  raw(obj) { if (this.ws && this.ws.readyState === 1) { this.ws.send(JSON.stringify(obj)); return true; } return false; }

  onFrame(m) {
    if (m.t === 'presence' && Array.isArray(m.devices)) this.onPresence(m.devices);
    else if (m.t === 'msg' && typeof m.from === 'string' && typeof m.data === 'string') { const c = this.channels.get(m.from); if (c) c.recv(m.data); }
    else if (m.t === 'offline' && typeof m.to === 'string') { const c = this.channels.get(m.to); if (c) c.setOffline(); }
  }

  onPresence(list) {
    if (!this.state || !this.key) return;
    const me = list.find(d => d && d.id === this.state.deviceId);
    if (me && me.publicKey !== this.key.publicKey) { relaySignOut({ msg: "The relay has a different key for this phone. You've been signed out to be safe." }); return; }
    const comps = list.filter(d => d && d.kind === 'computer' && DEV_ID_RE.test(String(d.id)) && PUBKEY_RE.test(String(d.publicKey))).slice(0, 50);
    const ids = new Set(comps.map(d => d.id));
    let changed = false;
    // Computers missing from the list: drop their cards and channels, but keep their pins. The
    // relay writes this list, so a computer left out once and then listed again with another key
    // must hit the pin ("key changed"), not be trusted afresh. Pins go only when you sign out.
    for (const h of HOSTS.filter(x => x.relay && !ids.has(x.relay.deviceId))) {
      const id = h.relay.deviceId;
      const c = this.channels.get(id); if (c) { c.setOffline(); this.channels.delete(id); }
      removeHost(h.id);
    }
    for (const d of comps) {
      const name = cleanName(d.name) || 'Computer';
      let h = hostById('r:' + d.id);
      if (!h) { h = { id: 'r:' + d.id, name, relay: { deviceId: d.id } }; HOSTS.push(h); changed = true; }
      else if (h.name !== name) { h.name = name; changed = true; }
      if (!(RT.get(h.id) || {}).es) connectHost(h);
      const c = this.channel(d.id); c.name = name;
      c.update({ publicKey: d.publicKey, online: !!d.online });
    }
    if (changed) saveHosts();
    this.changed();
  }

  /** Repaint whatever shows relay state (coalesced: presence can touch many computers at once). */
  changed() {
    if (this.paint) return;
    this.paint = requestAnimationFrame(() => {
      this.paint = null;
      renderConn();
      if (S.view === 'home') renderHome();
      if (S.view === 'setup') renderSetup(true);
    });
  }
}
Relay = new RelayHub();
// Relay computers left over from a sign-in that is gone.
if (!Relay.signedIn && HOSTS.some(h => h.relay)) { HOSTS = HOSTS.filter(h => !h.relay); saveHosts(); }

/** Why a relay computer can't take a request right now, in words the user can act on. */
function relayBlocked(h, c) {
  if (!Relay || !Relay.signedIn) return `Sign in with GitHub to reach ${h.name}`;
  if (Relay.conn === 'elsewhere') return 'Tetherline is open in another tab. Close it to use this one.';
  if (Relay.conn !== 'open') return "Can't reach the Tetherline relay. Check your internet connection.";
  switch (c && c.status) {
    case 'pending': return c.code ? `Approve this phone on ${h.name} first (code ${c.code})` : `Approve this phone on ${h.name} first`;
    case 'connecting': return `Still connecting to ${h.name}…`;
    case 'denied': return `${h.name} denied this phone`;
    case 'busy': return `Too many requests waiting on ${h.name}, try again shortly`;
    case 'key-changed': return `${h.name}'s security key changed, so Tetherline won't talk to it`;
    case 'unverified': return `${h.name} couldn't be verified, so Tetherline won't talk to it`;
    default: return `${h.name} is offline`;
  }
}

/** Starts GitHub sign-in on the relay. The code comes back in the URL fragment of the return address. */
function relaySignIn() {
  const url = relayUrl();
  if (!url || !canRelaySignIn()) { toast('GitHub sign-in needs a relay server and a secure (https) page.', 'error'); return; }
  // PKCE: the relay binds the sign-in code to S256(verifier), and only this app instance knows the
  // verifier, so a code intercepted on the way back (another app claiming tetherline://) is useless.
  const verifier = E2E.randomId(32);
  const go = challenge => {
    // Remember that this app started a sign-in, so a crafted link can't sign it into someone else's account.
    store.set('cr.relayPending', JSON.stringify({ url, at: Date.now(), v: verifier }));
    const ret = NATIVE ? 'tetherline://auth' : location.origin + location.pathname;
    const target = url + '/auth/github?return=' + encodeURIComponent(ret) + '&challenge=' + challenge;
    if (NATIVE) { NATIVE.openExternal(target); toast('Continue in your browser, then come back here'); }
    else location.assign(target);
  };
  crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
    .then(h => go(E2E.b64u.enc(h)))
    .catch(() => toast("This browser can't start a secure sign-in here.", 'error'));
}
window.onNativeAuth = fragment => completeRelayLogin(String(fragment || ''));

/** Back from GitHub: make this phone's key pair and exchange the one-time code for a device token. */
async function completeRelayLogin(raw) {
  const fail = msg => {
    if (!hasAny()) { show('setup'); $('#gh-err').textContent = msg; } else toast(msg, 'error');
    return false;
  };
  const code = fragParam(raw, 'relay_login'), relay = normalizeRelayUrl(fragParam(raw, 'relay'));
  let pend = null; try { pend = JSON.parse(store.get('cr.relayPending') || 'null'); } catch { /* none */ }
  store.del('cr.relayPending');
  if (!code || !LOGIN_CODE_RE.test(code) || !relay) return fail('That sign-in link is broken. Try signing in again.');
  if (!pend || pend.url !== relay || !(Date.now() - pend.at < 15 * 60 * 1000) || typeof pend.v !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(pend.v)) return fail("That sign-in wasn't started from this app, so it was ignored. Tap Sign in with GitHub to try again.");
  if (!E2E || !E2E.available()) return fail('This browser has no WebCrypto here, so it cannot encrypt. Use the https web app or the Android app.');
  try {
    if (Relay.signedIn) await relaySignOut({ quiet: true });
    const { kp, persisted } = await PhoneKey.create();
    let r;
    try {
      r = await fetch(relay + '/api/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', credentials: 'omit',
        body: JSON.stringify({ code, name: deviceName(), publicKey: kp.publicKey, verifier: pend.v }),
      });
    } catch { throw new Error("Can't reach the Tetherline relay. Check your internet connection and try again."); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(typeof j.error === 'string' ? j.error.slice(0, 200) : 'Sign-in failed. Try again.');
    const m = RELAY_TOKEN_RE.exec(String(j.token || ''));
    if (!m || !j.device || j.device.id !== m[1] || (j.device.publicKey && j.device.publicKey !== kp.publicKey)) throw new Error('The relay sent an unexpected answer. Sign-in cancelled.');
    Relay.state = { url: relay, token: j.token, deviceId: m[1], account: cleanAccount(j.account) };
    store.set('cr.relay', JSON.stringify(Relay.state));
    store.del('cr.relayPins'); store.del('cr.relaySeen');   // a new identity: every computer approves it again
    saveHosts();
    await Relay.start();
    const who = Relay.state && Relay.state.account.login ? ' as @' + Relay.state.account.login : '';
    toast(`Signed in${who}` + (persisted ? '' : ". This app can't store keys, so you'll sign in again after it restarts."));
    S.addMode = false; S.showPairForm = false;
    show('home');
    return true;
  } catch (e) {
    if (!Relay.signedIn) await PhoneKey.clear();
    fail(e.message);
    return false;
  }
}

/** Signs out of the relay: forget the token, key, pins and relay computers. `remote` also removes the device there. */
async function relaySignOut({ remote = true, msg = '', quiet = false } = {}) {
  const st = Relay.state;
  Relay.stop();
  Relay.state = null;
  store.del('cr.relay'); store.del('cr.relayPins'); store.del('cr.relaySeen'); clearFeedCache();
  if (remote && st) {
    try { await fetch(st.url + '/api/devices/self', { method: 'DELETE', headers: { Authorization: 'Bearer ' + st.token }, cache: 'no-store', credentials: 'omit' }); }
    catch { /* offline: the token is gone from this phone anyway */ }
  }
  await PhoneKey.clear();
  for (const h of HOSTS.filter(x => x.relay)) { const r = RT.get(h.id); if (r && r.es) r.es.close(); RT.delete(h.id); }
  Relay.channels.clear();
  HOSTS = HOSTS.filter(h => !h.relay);
  saveHosts();
  if (quiet) return;
  if (msg) toast(msg, 'error');
  if (!HOSTS.length) show('setup');
  else if (S.view !== 'session' || !hostById(S.hostId)) show('home');
}

function connectHost(h) {
  const r = rt(h.id);
  if (r.es) r.es.close();
  r.watching = undefined;
  const mine = d => S.hostId === h.id && d.sessionId === S.sid;
  const on = {
    watchQuery: () => (S.hostId === h.id && S.sid ? '?watch=' + encodeURIComponent(S.sid) : ''),
    watchSid: () => (S.hostId === h.id ? S.sid : null),
    open: () => { r.connected = true; renderConn(); },
    error: () => {
      r.connected = false;
      // A relay computer that is now refused (key changed, denied…): drop its stale sessions too.
      if (h.relay) { const c = Relay.channels.get(h.relay.deviceId); if (c && c.status !== 'offline' && c.status !== 'connecting') { r.state = null; r.recent = []; } }
      renderConn(); if (S.view === 'home') renderHome();
    },
    checkAuth: () => { fetch(h.base + '/api/me', { headers: { Authorization: 'Bearer ' + h.token } }).then(x => { if (x.status === 401) removeHost(h.id, true); }).catch(() => {}); },
    unauthorized: () => removeHost(h.id, true),
    hello: d => {
      d = d || {};
      r.clientId = d.clientId; r.transport = d.transport;
      if (laterTasks().some(t => t.hostId === h.id)) setTimeout(() => flushLater(h), 800);
      r.watching = S.hostId === h.id ? S.sid : null;
      // Relay computers keep the name their owner signed in with (the relay's device list).
      if (!h.relay && typeof d.host === 'string' && d.host && d.host !== h.name) { h.name = cleanName(d.host) || h.name; saveHosts(); }
      if (h.relay) hostApi(h, 'GET', '/api/recent').then(x => { r.recent = cleanTitles((x && x.sessions) || []); if (S.view === 'home') renderHome(); }).catch(() => {});
      if (S.hostId === h.id && S.sid) openSession(h.id, S.sid, true);   // catch up on anything missed while offline
    },
    state: d => {
      if (d && Array.isArray(d.sessions)) cleanTitles(d.sessions);
      // When each new-phone request ends, by this phone's clock (the computer sends how long is left).
      for (const q of (d && d.phoneRequests) || []) q.until = q.expiresIn != null ? Date.now() + (Number(q.expiresIn) || 0) : Number(q.expires) || Infinity;   // older bridges send `expires`
      r.state = d; onState(h.id);
    },
    entries: d => { if (mine(d)) addEntries(d.entries, true); },
    delta: d => { if (mine(d)) onDelta(d); },
    controls: d => { if (mine(d)) refreshControls(); },
    agents: d => { if (mine(d)) onAgents(d); },
    suggestion: d => { if (mine(d)) { S.suggestion = d.text || null; renderComposerExtras(); } },
    queue: d => { if (mine(d)) { S.queueItems = d.items || []; renderComposerExtras(); } },
    'turn-end': d => { if (mine(d)) { clearDraft(); refreshControls(); } notifyFinished(h, d); },
    pending: d => alertPending(h, d),
    'phone-request': d => notify('A new phone wants access', `${cleanName(d && d.name) || 'A phone'} asks to control ${h.name}. Compare the safety code before you allow it.`),
    toast: d => toast(HOSTS.length > 1 ? `${h.name}: ${d.text}` : d.text, d.level),
    redirect: d => { if (S.hostId === h.id && S.sid === d.from) openSession(h.id, d.to, true); },
    started: d => { if (S.awaiting && S.awaiting.hostId === h.id && S.awaiting.key === d.key) { S.awaiting = null; openSession(h.id, d.sessionId); } },
  };
  r.connected = false;
  r.es = h.relay ? Relay.attach(h, on) : new LiveSocket(h, on);
}

function watchSession() {
  for (const h of HOSTS) {
    const r = RT.get(h.id);
    if (!r || !r.clientId) continue;
    const want = S.hostId === h.id ? S.sid : null;
    if (r.watching === want) continue;
    if (r.es && r.es.ready) { r.watching = want; r.es.watch(want); }
    else if (!h.relay) { r.watching = want; hostApi(h, 'POST', '/api/watch', { clientId: r.clientId, sessionId: want }).catch(() => { r.watching = undefined; }); }
    // Relay: not connected right now; the next bridge hello re-sends the watch.
  }
}

/** Short status of one computer for headers and lists. */
function hostStatus(h) {
  const r = RT.get(h.id) || {};
  if (r.connected) return 'Online';
  if (h.relay) { const c = Relay.channels.get(h.relay.deviceId); return RELAY_STATUS[(c && c.status) || 'offline']; }
  return 'Offline';
}
function renderConn() {
  const on = HOSTS.filter(h => (RT.get(h.id) || {}).connected);
  $('#conn').classList.toggle('on', on.length > 0 && on.length === HOSTS.length);
  let text;
  if (!HOSTS.length) text = Relay.signedIn ? (Relay.conn === 'open' ? 'No computers yet' : 'connecting…') : '';
  else if (HOSTS.length === 1) text = on.length ? HOSTS[0].name : HOSTS[0].relay ? `${HOSTS[0].name} · ${hostStatus(HOSTS[0]).toLowerCase()}` : 'reconnecting…';
  else text = `${on.length} of ${HOSTS.length} computers online`;
  $('#host').textContent = text;
}

function onState(hostId) {
  if (S.view === 'home' || WIDE.matches) renderHome();
  if (S.view === 'session' && hostId === S.hostId) {
    const s = sessionInfo(S.hostId, S.sid) || {};
    if (s.state === 'running' && S.prevState !== 'running') S.turnStart = Date.now();
    if (s.controllable && (!S.controls || !S.controls.models)) refreshControls();
    if (S.controls) Object.assign(S.controls, { model: s.model, permissionMode: s.permissionMode, controllable: s.controllable, where: s.kind }, s.effort ? { effort: s.effort } : {});
    S.prevState = s.state;
    renderSession();
  }
}

// ================================================================== views
// Wide screens (tablet landscape, desktop, the VS Code panel) show the session list beside the conversation.
const WIDE = window.matchMedia ? matchMedia('(min-width: 900px)') : { matches: false, addEventListener() {} };
function applyWide() { document.documentElement.classList.toggle('wide', WIDE.matches); if (S.view) show(S.view === 'session' && !S.sid ? 'home' : S.view, true); }
function show(v, keep) {
  S.view = v;
  for (const id of ['setup', 'home', 'session']) $('#v-' + id).hidden = id !== v;
  $('#v-empty').hidden = !(WIDE.matches && v === 'home');
  if (WIDE.matches && v === 'session') renderHome();
  if (keep) return;
  if (v === 'home') { S.sid = null; S.hostId = null; S.controls = null; clearDraft(); watchSession(); loadRecent(); renderHome(); renderConn(); }
  if (v === 'setup') renderSetup();
  closeSheet();
}
function sessionInfo(hostId, id) {
  const r = RT.get(hostId); if (!r) return null;
  return (r.state && r.state.sessions.find(s => s.id === id)) || r.recent.find(s => s.id === id) || null;
}
function allPending() { return HOSTS.flatMap(h => ((RT.get(h.id) || {}).state || { pending: [] }).pending.map(p => ({ ...p, hostId: h.id }))); }
function hostName(id) {
  const h = hostById(id); if (!h) return '';
  // Two computers with the same name: tell them apart by address.
  if (HOSTS.some(o => o !== h && o.name === h.name)) return `${h.name} (${h.relay ? 'via relay' : (h.base || location.host).replace(/^https?:\/\//, '')})`;
  return h.name;
}
const multi = () => HOSTS.length > 1;
const STATE_LABEL = { running: 'Working', 'needs-you': 'Needs you', waiting: 'Your turn', idle: 'Idle', ended: 'Ended' };
function ago(t) { const s = Math.max(0, (Date.now() - t) / 1000); if (s < 60) return 'now'; if (s < 3600) return Math.floor(s / 60) + 'm'; if (s < 86400) return Math.floor(s / 3600) + 'h'; return Math.floor(s / 86400) + 'd'; }
const base = p => (p || '').split('/').filter(Boolean).pop() || p || '';
function modelName(v) {
  if (!v) return 'Model';
  const c = S.controls && S.controls.models && S.controls.models.find(m => m.value === v || m.resolved === v);
  if (c && c.value !== 'default') return c.name.replace(/^Claude /, '').replace(/ \(.*\)$/, '');
  const m = String(v).match(/(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d+))?/i);
  if (m) return `${m[1][0].toUpperCase() + m[1].slice(1)} ${m[2]}${m[3] && m[3].length < 3 ? '.' + m[3] : ''}`;
  return String(v).replace(/^claude-/, '');
}

// ================================================================== home
function renderHome() {
  renderConn();
  renderCompChip();
  const states = visibleHosts().map(h => ({ h, r: rt(h.id) }));
  $('#sync-warn').hidden = !states.some(x => x.r.state && (x.r.state.sync === 'off' || x.r.state.sync === 'broken'));
  const vis = new Set(visibleHosts().map(h => h.id));
  const pend = allPending().filter(p => vis.has(p.hostId));
  $('#needs-sec').hidden = !pend.length;
  syncCards($('#needs'), pend, true);
  renderPhoneRequests(states);
  renderRelayCards();
  renderOfflineCards(states);
  renderUpdateNote();

  const q = ($('#home-q').value || '').trim().toLowerCase();
  const tab = S.srcTab || 'all';
  const srcOf = x => x.source || (x.kind === 'phone' ? 'phone' : x.kind) || 'other';
  const match = x => (!q || `${x.title || ''} ${x.cwd || ''}`.toLowerCase().includes(q)) && (tab === 'all' || srcOf(x) === tab);

  const live = states.flatMap(({ h, r }) => (r.state ? r.state.sessions : []).filter(s => s.live && s.state !== 'ended').map(s => ({ ...s, hostId: h.id })))
    .sort((a, b) => rank(a) - rank(b) || b.lastEvent - a.lastEvent);
  const ids = new Set(live.map(s => s.hostId + s.id));
  const recentAll = states.flatMap(({ h, r }) => r.recent.map(x => ({ ...x, hostId: h.id, lastEvent: x.mtime, state: null })))
    .filter(x => !ids.has(x.hostId + x.id)).sort((a, b) => b.lastEvent - a.lastEvent).slice(0, 80);

  // Source tabs: only when there's more than one kind of session to tell apart.
  const counts = {};
  for (const x of [...live, ...recentAll]) { const k = srcOf(x); counts[k] = (counts[k] || 0) + 1; }
  const kinds = ['vscode', 'terminal', 'desktop', 'phone', 'sdk', 'other'].filter(k => counts[k]);
  const tabs = $('#src-tabs');
  tabs.hidden = kinds.length < 2;
  if (!tabs.hidden) {
    tabs.innerHTML = [['all', 'All'], ...kinds.map(k => [k, SOURCE_LABEL[k] || k])].map(([k, l]) => `<button role="tab" class="${tab === k ? 'sel' : ''}" data-src="${k}">${esc(l)}${k !== 'all' ? `<i>${counts[k]}</i>` : ''}</button>`).join('');
    tabs.querySelectorAll('button').forEach(b => { b.onclick = () => { S.srcTab = b.dataset.src; store.set('cr.srcTab', S.srcTab); renderHome(); }; });
  }

  // Pinned
  const pins = pinned();
  const pinnedList = [...live, ...recentAll].filter(x => pins.has(pinKey(x.hostId, x.id)) && match(x));
  $('#pin-sec').hidden = !pinnedList.length;
  const pb = $('#pinned'); pb.innerHTML = ''; for (const x of pinnedList) pb.appendChild(sessionRow(x));
  const pinnedIds = new Set(pinnedList.map(x => x.hostId + x.id));

  // Running now
  const liveShown = live.filter(x => match(x) && !pinnedIds.has(x.hostId + x.id));
  const lb = $('#live'); lb.innerHTML = ''; for (const x of liveShown) lb.appendChild(sessionRow(x));
  const lan = states.filter(x => !x.h.relay);
  const offline = lan.filter(x => !x.r.connected).map(x => x.h.name);
  $('#live-empty').hidden = !!liveShown.length;
  $('#live-sec').hidden = !liveShown.length && !!(q || tab !== 'all');
  $('#live-empty').textContent = offline.length && offline.length === states.length ? `Can't reach ${offline.join(', ')}.` : 'Nothing running. Start a task below, or open Claude in VS Code.';

  // Recent, grouped by day
  const rec = $('#recent'); rec.innerHTML = '';
  const recent = recentAll.filter(x => match(x) && !pinnedIds.has(x.hostId + x.id)).slice(0, 40);
  const dayOf = t => { const now = new Date(); const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime(); return t >= start ? 'Today' : t >= start - 864e5 ? 'Yesterday' : t >= start - 6 * 864e5 ? 'This week' : 'Earlier'; };
  let cur = null, box = null;
  for (const x of recent) {
    const d = dayOf(x.lastEvent);
    if (d !== cur) { cur = d; const h = document.createElement('h3'); h.className = 'section'; h.textContent = d; rec.appendChild(h); box = document.createElement('div'); box.className = 'rows'; rec.appendChild(box); }
    box.appendChild(sessionRow(x));
  }
  $('#home-empty').hidden = !(q || tab !== 'all') || !!(pinnedList.length + liveShown.length + recent.length);
}

/** Computers on this network that can't be reached: say so, and offer to queue a task for when they're back. */
function renderOfflineCards(states) {
  const box = $('#offline-cards'); box.innerHTML = '';
  const later = laterTasks();
  for (const { h, r } of states) {
    if (h.relay || r.connected) continue;
    const mine = later.filter(t => t.hostId === h.id);
    const card = document.createElement('div'); card.className = 'card relay-card offline-card';
    card.innerHTML = `<div class="ch"><span class="rc-ico">${icon('power')}</span><b></b><span class="rbadge">Offline</span></div><p class="rc-sub">VS Code isn't running there, or the computer is asleep. Tasks you queue start as soon as it's back.</p>${mine.length ? `<div class="later">${mine.map(t => `<div class="later-row">${icon('hourglass')}<span>${esc(t.text.slice(0, 80))}</span><button class="qx" data-later="${esc(t.id)}" aria-label="Remove">${icon('x')}</button></div>`).join('')}</div>` : ''}<div class="actions"><button class="btn soft">Queue a task</button></div>`;
    card.querySelector('b').textContent = h.name;
    card.querySelector('.btn').onclick = () => openNewSheet(h.id);
    card.querySelectorAll('[data-later]').forEach(x => { x.onclick = () => { removeLater(x.dataset.later); renderHome(); }; });
    box.appendChild(card);
  }
}

// ---------------------------------------------------------------- tasks queued for offline computers
function laterTasks() { try { const l = JSON.parse(store.get('cr.later') || '[]'); return Array.isArray(l) ? l : []; } catch { return []; } }
function saveLater(l) { store.set('cr.later', JSON.stringify(l.slice(-20))); }
function queueLater(t) { const l = laterTasks(); l.push({ ...t, id: 't' + Math.random().toString(36).slice(2, 9), at: Date.now() }); saveLater(l); }
function removeLater(id) { saveLater(laterTasks().filter(t => t.id !== id)); }
/** A computer came back: start what was queued for it. */
async function flushLater(h) {
  for (const t of laterTasks().filter(x => x.hostId === h.id)) {
    try {
      await hostApi(h, 'POST', '/api/sessions', { cwd: t.cwd, text: t.text, model: t.model, effort: t.effort, permissionMode: t.permissionMode });
      removeLater(t.id);
      toast(`${h.name} is back: started "${t.text.slice(0, 40)}"`);
      notify('Queued task started', `${h.name}: ${t.text.slice(0, 120)}`);
    } catch { /* not ready yet: try again on the next reconnect */ }
  }
  if (S.view === 'home') renderHome();
}

function visibleHosts() { const f = store.get('cr.hostFilter'); return f && hostById(f) ? HOSTS.filter(h => h.id === f) : HOSTS; }

/**
 * A new phone asked one of your computers for access. Any phone you already approved can answer, so a
 * computer with VS Code closed (the background service) can still take new phones. Allow only if the
 * new phone shows the same safety code: that is what proves nobody sits in the middle.
 */
function renderPhoneRequests(states) {
  const box = $('#phone-reqs'); if (!box) return;
  const want = [];
  for (const { h, r } of states) for (const q of (r.connected && r.state && r.state.phoneRequests) || []) if (!(q.until < Date.now())) want.push({ h, q, key: h.id + ':' + q.phoneId + ':' + q.requestId });
  const keys = new Set(want.map(w => w.key));
  for (const el of [...box.children]) if (!keys.has(el.dataset.key)) el.remove();
  const have = new Set([...box.children].map(el => el.dataset.key));
  for (const { h, q, key } of want) {
    if (have.has(key)) continue;
    const c = document.createElement('div'); c.className = 'card phone-req'; c.dataset.cat = 'ask'; c.dataset.key = key;
    c.innerHTML = `<div class="ch"><span class="ch-ico">${icon('phone')}</span><b>New phone wants access</b><span class="badge needs-you">Approve</span></div>
      <p class="pr-sub"></p>
      <div class="pr-code" aria-label="Safety code"></div>
      <p class="pr-hint">Allow it only if the new phone shows exactly this code, and it's yours.</p>
      <div class="actions two"><button class="btn soft">Deny</button><button class="btn primary">Allow</button></div>`;
    c.querySelector('.pr-sub').textContent = `"${cleanName(q.name) || 'Phone'}" asks to control ${h.name} from anywhere.`;
    c.querySelector('.pr-code').textContent = String(q.code || '').replace(/(.{4})(?=.)/g, '$1 ');
    const [deny, allow] = c.querySelectorAll('.actions .btn');
    const decide = async yes => {
      c.querySelectorAll('button').forEach(b => { b.disabled = true; });
      try { await hostApi(h, 'POST', '/api/relay/decide', { phoneId: q.phoneId, requestId: q.requestId, allow: yes }); toast(yes ? `"${cleanName(q.name)}" can now use ${h.name}` : 'Denied'); c.remove(); }
      catch (e) { toast(e.message, 'error'); c.querySelectorAll('button').forEach(b => { b.disabled = false; }); }
    };
    deny.onclick = () => decide(false);
    allow.onclick = () => confirmSheet({ title: 'Do the codes match?', body: `Allow "${cleanName(q.name)}" only if it shows ${c.querySelector('.pr-code').textContent}. It will be able to run Claude on ${h.name}.`, confirm: 'Codes match, allow' }).then(y => { if (y) decide(true); });
    box.appendChild(c);
  }
  box.hidden = !box.children.length;
}

/** Home cards for relay computers that aren't usable yet: offline, waiting for approval (with the safety code), refused. */
function renderRelayCards() {
  const box = $('#relay-cards'); box.innerHTML = '';
  if (!Relay.signedIn) { $('#relay-sec').hidden = true; return; }
  const login = Relay.state.account.login;
  if (Relay.conn === 'elsewhere') {
    box.appendChild(relayNote('globe', 'Open in another tab', 'Tetherline is already connected in another tab of this browser. Close that tab to use this one.'));
  } else if (Relay.conn !== 'open') {
    box.appendChild(relayNote('globe', 'Connecting to the relay…', "Your computers appear here once the phone is online."));
  } else if (!HOSTS.some(h => h.relay)) {
    box.appendChild(relayNote('computer', 'No computers yet', `In VS Code, open Tetherline and sign in with GitHub${login ? ' as @' + login : ''}. Your computers show up here.`));
  } else {
    const vis = new Set(visibleHosts().map(h => h.id));
    for (const h of HOSTS) {
      if (!h.relay || !vis.has(h.id)) continue;
      const c = Relay.channels.get(h.relay.deviceId);
      if (!c || c.status !== 'approved') box.appendChild(relayCard(h, c));
    }
  }
  $('#relay-sec').hidden = !box.children.length;
}
function relayNote(ico, title, text) {
  const n = document.createElement('div'); n.className = 'card relay-card note-card';
  n.innerHTML = `<div class="ch"><span class="rc-ico">${icon(ico)}</span><b></b></div><p class="rc-sub"></p>`;
  n.querySelector('b').textContent = title; n.querySelector('.rc-sub').textContent = text;
  return n;
}
function relayCard(h, c) {
  const st = (c && c.status) || 'offline';
  const card = document.createElement('div');
  card.className = 'card relay-card ' + st;
  const bad = st === 'key-changed' || st === 'unverified' || st === 'denied';
  // Pending: the title already says it all, and the code needs the room.
  card.innerHTML = `<div class="ch"><span class="rc-ico">${icon(bad ? 'alert' : st === 'pending' ? 'shield' : 'computer')}</span><b></b>${st === 'pending' ? '' : `<span class="rbadge ${bad ? 'bad' : ''}"></span>`}</div><p class="rc-sub"></p>`;
  const title = card.querySelector('b'), sub = card.querySelector('.rc-sub');
  if (card.querySelector('.rbadge')) card.querySelector('.rbadge').textContent = RELAY_STATUS[st];
  const again = label => {
    const b = document.createElement('button'); b.className = 'btn soft'; b.textContent = label;
    b.onclick = () => { if (c) { c.tries = 0; c.start(); } };
    const a = document.createElement('div'); a.className = 'actions'; a.appendChild(b); card.appendChild(a);
  };
  if (st === 'pending') {
    title.textContent = `Approve on ${h.name}`;
    const code = document.createElement('div'); code.className = 'safety'; code.setAttribute('aria-label', 'Safety code'); code.textContent = c.code || '…';
    card.insertBefore(code, sub);
    if (!c.code) sub.textContent = 'Getting the safety code…';
    else if (c.confirmed) sub.textContent = `Confirmed. Now click Allow in VS Code on ${h.name}, or on a phone you already approved.`;
    else sub.textContent = `VS Code on ${h.name} (or a phone you already approved) asks whether to allow this phone. Check that it shows this same code, then confirm here and allow it there.${c.approvedWaiting ? ` ${h.name} already allowed this phone.` : ''}`;
    if (c.mismatch) { const w = document.createElement('p'); w.className = 'warnline'; w.textContent = `${h.name} reported a different code. Don't approve: someone may be in the middle.`; card.appendChild(w); }
    if (c.code && !c.mismatch && !c.confirmed) {
      // Pinning a new computer key needs this explicit tap: a code that only flashed by proves nothing.
      const ok = document.createElement('button'); ok.className = 'btn primary'; ok.textContent = `The code on ${h.name} matches`;
      ok.onclick = () => c.confirmCode();
      const a = document.createElement('div'); a.className = 'actions'; a.appendChild(ok); card.appendChild(a);
    }
    again('Ask again');
  } else if (st === 'connecting') {
    title.textContent = `Connecting to ${h.name}…`;
    sub.textContent = 'Setting up an end-to-end encrypted link.';
  } else if (st === 'denied') {
    title.textContent = `${h.name} denied this phone`;
    sub.textContent = 'If that was a mistake, ask again and allow it in VS Code or on a phone you already approved.';
    again('Ask again');
  } else if (st === 'busy') {
    title.textContent = `${h.name} is busy`;
    sub.textContent = `Too many requests are waiting on ${h.name}. Tetherline asks again in a minute.`;
    again('Ask again');
  } else if (st === 'key-changed') {
    title.textContent = `${h.name}'s security key changed`;
    sub.textContent = "Tetherline stopped talking to it, because this could mean someone is intercepting. If you reinstalled VS Code or Tetherline on it, sign out on this phone and sign in again to trust its new key.";
  } else if (st === 'unverified') {
    title.textContent = `${h.name} wasn't verified`;
    sub.textContent = c && c.tampered
      ? `The safety code exchange with ${h.name} was tampered with on the way, so Tetherline won't connect. Someone may be in the middle. Ask again, and don't approve if the codes differ.`
      : `It says it already trusts this phone, but you never confirmed a safety code for it on this phone, so Tetherline won't connect. In VS Code, revoke this phone, then ask again and compare the codes.`;
    again('Ask again');
  } else {
    title.textContent = `${h.name} is offline`;
    sub.textContent = 'Open VS Code on it, signed in to Tetherline with GitHub.';
  }
  return card;
}
function renderCompChip() {
  const f = store.get('cr.hostFilter'); const h = f && hostById(f);
  $('#comp-name').textContent = h ? h.name : HOSTS.length === 1 ? HOSTS[0].name : 'All computers';
  const on = (h ? [h] : HOSTS).every(x => (RT.get(x.id) || {}).connected);
  $('#comp-dot').className = 'cdot' + (on && HOSTS.length ? ' on' : '');
}
function openComputerPicker() {
  openSheet(b => {
    const item = sheetList(b, 'Computers', 'Show sessions from');
    const f = store.get('cr.hostFilter');
    if (HOSTS.length > 1) { const r = item('computer', 'All computers', `${HOSTS.length} computers`, () => { store.del('cr.hostFilter'); closeSheet(); renderHome(); }); r.classList.toggle('sel', !f); }
    for (const h of HOSTS) {
      const rt0 = RT.get(h.id) || {};
      const n = rt0.state ? rt0.state.sessions.filter(x => x.live).length : 0;
      const r = item('computer', h.name, `${hostStatus(h)} · ${n} active session${n === 1 ? '' : 's'}`, () => { store.set('cr.hostFilter', h.id); closeSheet(); renderHome(); });
      r.classList.toggle('sel', f === h.id);
      r.querySelector('.ico').insertAdjacentHTML('beforeend', `<i class="cdot ${rt0.connected ? 'on' : ''}"></i>`);
    }
    item('plus', 'Add a computer', 'Pair another machine', () => { closeSheet(); S.addMode = true; show('setup'); });
  });
}
function rank(s) { return s.state === 'needs-you' ? 0 : s.state === 'waiting' ? 1 : s.state === 'running' ? 2 : 3; }

function sessionRow(s) {
  const el = document.createElement('div');
  el.className = 'row';
  el.dataset.src = s.source || s.kind || 'other';
  el.innerHTML = `<div class="ic ${s.state || ''}"></div><div class="main"><b></b><small></small></div><div class="side"></div>`;
  // What the session is, at a glance: running / needs you / where it lives.
  const src = s.source || s.kind;
  const ico = s.state === 'running' ? 'spinner' : (s.state === 'needs-you' || s.state === 'waiting') ? 'hand' : sourceIcon(src);
  el.querySelector('.ic').innerHTML = icon(ico);
  el.querySelector('b').textContent = s.title || 'New session';
  const small = el.querySelector('small');
  if (multi()) { const chip = document.createElement('span'); chip.className = 'host-chip'; chip.textContent = hostName(s.hostId); small.appendChild(chip); }
  small.appendChild(document.createTextNode([base(s.cwd), SOURCE_LABEL[src] || (s.kind ? WHERE[s.kind] : null), s.live && s.model ? modelName(s.model) : null, s.state && s.state !== 'idle' ? STATE_LABEL[s.state] : null].filter(Boolean).join(' · ')));
  if (isPinned(s.hostId, s.id)) el.classList.add('pinned');
  el.querySelector('.side').textContent = ago(s.lastEvent);
  if (S.hostId === s.hostId && S.sid === s.id) el.classList.add('current');
  el.onclick = () => openSession(s.hostId, s.id);
  return el;
}

async function loadRecent() {
  await Promise.all(HOSTS.map(async h => { try { rt(h.id).recent = cleanTitles((await hostApi(h, 'GET', '/api/recent')).sessions); } catch { /* offline */ } }));
  if (S.view === 'home') renderHome();
}

// ================================================================== session
async function openSession(hostId, id, keepFeed) {
  const sameSession = keepFeed && S.sid && S.hostId === hostId;
  S.hostId = hostId; S.sid = id; S.prevState = null;
  if (!sameSession) {
    S.seen = new Set(); S.toolResults = new Map(); S.controls = null; S.images = []; renderAttachments();
    S.suggestion = undefined; S.queueItems = undefined;
    clearDraft();
    $('#feed').innerHTML = '<div class="sys">Loading…</div>';
    $('#s-pending').innerHTML = ''; $('#s-pending').dataset.ids = '';
  }
  S.view = 'session';
  for (const v of ['setup', 'home', 'session']) $('#v-' + v).hidden = v !== 'session';
  $('#v-empty').hidden = true;
  if (WIDE.matches) renderHome();
  closeSheet();
  watchSession();
  renderSession();
  const token = S.loadToken = (S.loadToken || 0) + 1;
  S.loading = true; S.queued = [];
  // Instant open: show the copy kept on this device while the fresh one loads.
  let fromCache = false;
  if (!sameSession) {
    const cached = readFeedCache(hostId, id);
    if (cached && cached.length) { $('#feed').innerHTML = ''; addEntries(cached, false); fromCache = true; $('#feed').classList.add('stale'); }
  }
  try {
    const d = await api('GET', `/api/sessions/${id}/transcript?limit=400`);
    if (token !== S.loadToken || S.sid !== id || S.hostId !== hostId) return;
    $('#feed').classList.remove('stale');
    if (fromCache) { S.seen = new Set(); S.toolResults = new Map(); }
    writeFeedCache(hostId, id, d.entries);
    if (!sameSession) $('#feed').innerHTML = '';
    S.controls = d.controls;
    if (!d.entries.length && !sameSession && !S.queued.length) $('#feed').innerHTML = '<div class="sys">New conversation</div>';
    S.loading = false;
    S.agents = []; S.agentsAll = false; S.agentsEarlier = 0; loadAgents();
    addEntries(d.entries, false);
    const q = S.queued; S.queued = [];
    if (q.length) addEntries(q, true);
    const s = sessionInfo(hostId, id); if (s && s.state === 'running') S.turnStart = S.turnStart || Date.now();
    renderSession();
    if (!sameSession) scrollFeed(true);
  } catch (e) {
    if (token !== S.loadToken) return;
    $('#feed').classList.remove('stale');
    if (fromCache) { S.loading = false; toast(`Showing the copy saved on this device: ${e.message}`); return; }
    S.loading = false;
    const q = S.queued; S.queued = [];
    if (!sameSession) $('#feed').innerHTML = `<div class="sys">${esc(e.message)}</div>`;
    if (q.length) addEntries(q, true);
  }
}

// ---------------------------------------------------------------- feed cache (instant open)
const CACHE_MAX_SESSIONS = 12;
function readFeedCache(hostId, id) {
  try { const c = JSON.parse(store.get('cr.feed:' + hostId + ':' + id) || 'null'); return c && Array.isArray(c.entries) ? c.entries : null; } catch { return null; }
}
function writeFeedCache(hostId, id, entries) {
  try {
    let keep = entries.slice(-120), json = JSON.stringify({ at: Date.now(), entries: keep });
    while (json.length > 600000 && keep.length > 20) { keep = keep.slice(Math.floor(keep.length / 2)); json = JSON.stringify({ at: Date.now(), entries: keep }); }
    if (json.length > 600000) return;
    const k = 'cr.feed:' + hostId + ':' + id;
    store.set(k, json);
    // Keep only the most recently opened sessions.
    let idx = []; try { idx = JSON.parse(store.get('cr.feedIdx') || '[]'); } catch { idx = []; }
    idx = [k, ...idx.filter(x => x !== k)];
    for (const old of idx.slice(CACHE_MAX_SESSIONS)) store.del(old);
    store.set('cr.feedIdx', JSON.stringify(idx.slice(0, CACHE_MAX_SESSIONS)));
  } catch { /* storage full: skip */ }
}

async function refreshControls() {
  if (!S.sid) return;
  const hostId = S.hostId, sid = S.sid;
  try {
    const c = await api('GET', `/api/sessions/${sid}/controls`);
    if (S.hostId !== hostId || S.sid !== sid) return;
    S.controls = c;
    if (c.models && c.models.length) store.set('cr.models', JSON.stringify(c.models));
    renderSession();
  } catch { /* ignore */ }
}

function renderSession() {
  if (!S.sid) return;
  const s = sessionInfo(S.hostId, S.sid) || {};
  const c = S.controls || {};
  const where = s.kind || c.where;
  $('#s-title').textContent = s.title || 'New session';
  $('#s-sub').textContent = [multi() ? hostName(S.hostId) : null, base(s.cwd), where ? WHERE[where] : null, s.model || c.model ? modelName(s.model || c.model) : null, s.cost || c.cost ? '$' + Number(s.cost || c.cost).toFixed(2) : null].filter(Boolean).join(' · ');

  const mine = allPending().filter(p => p.hostId === S.hostId && p.sessionId === S.sid);
  const waiting = mine.find(p => p.kind === 'waiting');
  const cards = mine.filter(p => p.kind !== 'waiting');
  $('#waiting-bar').hidden = !waiting;
  if (syncCards($('#s-pending'), cards, false)) scrollFeed(true);

  const running = s.state === 'running' && !cards.length;
  $('#statusline').hidden = !running;
  updateStatusText();

  const terminal = where === 'terminal';
  const mode = s.permissionMode || c.permissionMode || 'default';
  const mi = MODES[mode] || { label: mode, icon: '' };
  $('#mode-icon').innerHTML = icon(mi.icon || 'hand');
  $('#mode-label').innerHTML = mi.short ? `<span class="lg">${esc(mi.label)}</span><span class="sm">${esc(mi.short)}</span>` : esc(mi.label);
  const mb = $('#mode-btn');
  mb.classList.toggle('on', mode === 'acceptEdits' || mode === 'auto' || mode === 'bypassPermissions');
  mb.classList.toggle('plan', mode === 'plan');
  const model = s.model || c.model;
  const applied = s.applied || c.applied || {};
  const eff = applied.effort || c.effort || s.effort;
  $('#model-label').innerHTML = model ? `${esc(modelName(model))}<span class="eff">${eff ? ' ' + esc(EFFORT_LABEL[eff] || eff) : ''}${applied.ultracodeRequested ? ' · Ultracode' : ''}</span>` : 'Model';
  renderStrip(s);
  for (const id of ['#mode-btn', '#model-btn', '#cmd-btn']) $(id).disabled = terminal;
  updateSendButton();
  renderComposerExtras();
  $('#input').placeholder = waiting ? 'Reply to Claude…' : running ? 'Add to the current task…' : 'Reply to Claude…';
}

/** Context gauge, prompt-cache clock and agents chip above the composer (like the VS Code footer). */
function renderStrip(s) {
  const ctx = $('#s-ctx'), age = $('#s-age');
  if (s.context && s.context.pct) {
    ctx.hidden = false; ctx.innerHTML = icon('gauge') + `<span>${s.context.pct}% context</span>`;
    ctx.title = `${fmtTok(s.context.used)} of ${fmtTok(s.context.max)} tokens`;
    ctx.classList.toggle('warn', s.context.pct >= 80);
  } else ctx.hidden = true;
  if (s.cache && s.cache.ttl) {
    const left = s.cache.at + s.cache.ttl - Date.now();
    age.hidden = false;
    age.innerHTML = icon('clock') + `<span>${left > 0 ? Math.ceil(left / 60000) + 'm' : 'cache cold'}</span>`;
    age.title = left > 0 ? `Prompt cache warm, about ${Math.ceil(left / 60000)} min left` : 'Prompt cache likely expired: the next message can be slower and cost more';
    age.classList.toggle('warn', left <= 0);
  } else age.hidden = true;
  renderAgentChip();
}

function updateStatusText() {
  const el = $('#status-text'); if (!el || $('#statusline').hidden) return;
  const secs = S.turnStart ? Math.floor((Date.now() - S.turnStart) / 1000) : 0;
  // Say what Claude is doing right now: the running step, else thinking / writing.
  const run = [...document.querySelectorAll('#feed .step.tool.run')].pop();
  const doing = run ? (run.querySelector('.ta.plain') ? run.querySelector('.ta').textContent : `${run.querySelector('.tn').textContent} ${run.querySelector('.ta').textContent}`.trim()) : null;
  const verb = doing || (S.draft && S.draft.thinking && !S.draft.text ? 'Thinking' : S.draft && S.draft.text ? 'Writing' : 'Working');
  const t = secs ? (secs >= 60 ? Math.floor(secs / 60) + 'm ' : '') + (secs % 60) + 's' : '';
  el.innerHTML = `<span class="st-doing"></span><span class="st-time">${t}</span>`;
  el.querySelector('.st-doing').textContent = doing ? verb : verb + '…';
  const sl = $('#statusline'); if (sl) sl.dataset.cat = run ? run.dataset.cat || '' : (S.draft && S.draft.thinking && !S.draft.text ? 'think' : '');
}
setInterval(updateStatusText, 1000);
setInterval(() => { if (S.view === 'session') renderStrip(sessionInfo(S.hostId, S.sid) || {}); }, 30000);

function updateSendButton() {
  const s = sessionInfo(S.hostId, S.sid) || {};
  const hasText = !!$('#input').value.trim() || S.images.length > 0;
  const btn = $('#send');
  const canStop = (s.state === 'running' || s.state === 'needs-you') && !hasText;
  btn.classList.toggle('stop', canStop);
  btn.setAttribute('aria-label', canStop ? 'Stop' : 'Send');
  btn.disabled = !hasText && !canStop;
}

function scrollFeed(force) {
  const f = $('#feed');
  const near = f.scrollHeight - f.scrollTop - f.clientHeight < 280;
  if (force || near) requestAnimationFrame(() => { f.scrollTop = f.scrollHeight; });
}

// ---------------------------------------------------------------- entries
function addEntries(entries, live) {
  if (live && S.loading) { S.queued.push(...entries); return; }
  const feed = $('#feed');
  const sys = feed.querySelector('.sys:only-child'); if (sys && entries.length) sys.remove();
  for (const e of entries) {
    if (e.uuid && S.seen.has(e.uuid)) continue;
    if (e.uuid) S.seen.add(e.uuid);
    if (e.role === 'user' && !String(e.uuid).startsWith('local-')) {
      const txt = e.blocks.filter(b => b.t === 'text').map(b => b.text).join('\n').trim();
      const echo = [...feed.querySelectorAll('.m.user[data-echo]')].find(n => n.dataset.text === txt);
      if (echo) echo.remove();
    }
    if (e.role === 'assistant' && live) {
      S.draftDone = S.draftDone || {};
      if (e.blocks.some(b => b.t === 'text')) { dropDraft('text'); S.draftDone.text = true; }
      if (e.blocks.some(b => b.t === 'thinking')) { dropDraft('thinking'); S.draftDone.thinking = true; }
    }
    for (const b of e.blocks) {
      if (b.t === 'tool_result') {
        S.toolResults.set(b.id, b);
        const node = feed.querySelector(`[data-tool="${CSS.escape(b.id)}"]`);
        if (node) fillToolResult(node, b);
        continue;
      }
      const n = renderBlock(e, b);
      if (n) insertBeforeDraft(n);
    }
  }
  trimFeed();
  scrollFeed(!live);
}

const FEED_MAX = 1500;
function trimFeed() {
  const feed = $('#feed');
  let extra = feed.children.length - FEED_MAX;
  if (extra <= 0) return;
  while (extra-- > 0 && feed.firstElementChild && !feed.firstElementChild.classList.contains('draft-wrap')) feed.firstElementChild.remove();
  if (!feed.querySelector('.sys.trimmed')) { const n = document.createElement('div'); n.className = 'sys trimmed'; n.textContent = 'Earlier messages are hidden on the phone'; feed.prepend(n); }
}

function insertBeforeDraft(n) {
  const feed = $('#feed');
  const d = feed.querySelector('.draft-wrap');
  if (d) feed.insertBefore(n, d); else feed.appendChild(n);
}

const imgCache = new Map();
/** Images come as references: fetch the bytes once with the device key, show from a blob URL. */
function imageEl(ref, cls) {
  const img = document.createElement('img');
  img.className = cls || 'shot';
  img.alt = 'image';
  img.loading = 'lazy';
  const h = hostById(S.hostId);
  const key = S.hostId + ':' + ref;
  const show = url => { img.src = url; img.onclick = () => viewImage(url); };
  const missing = () => img.replaceWith(Object.assign(document.createElement('div'), { className: 'img-missing', textContent: 'Image unavailable' }));
  if (imgCache.has(key)) show(imgCache.get(key));
  else if (h && h.relay) {
    // Over the relay the bytes come back inside the encrypted channel as base64.
    const c = Relay.channels.get(h.relay.deviceId);
    (c && c.ready && /^[\w-]{1,128}$/.test(String(ref)) ? c.media(String(ref)) : Promise.reject(new Error('offline')))
      .then(res => {
        const b = res && res.status === 200 && res.body;
        if (!b || !MEDIA_TYPES.has(b.type) || typeof b.data !== 'string') throw new Error('expired');
        const u = URL.createObjectURL(new Blob([E2E.b64u.dec(b.data)], { type: b.type }));
        imgCache.set(key, u); show(u);
      })
      .catch(missing);
  } else if (h) fetch(h.base + '/api/media/' + ref, { headers: { Authorization: 'Bearer ' + h.token } })
    .then(r => r.ok ? r.blob() : Promise.reject(new Error('expired')))
    .then(b => { const u = URL.createObjectURL(b); imgCache.set(key, u); show(u); })
    .catch(missing);
  return img;
}
function viewImage(url) {
  const v = document.createElement('div'); v.className = 'viewer';
  const i = document.createElement('img'); i.src = url; v.appendChild(i);
  v.onclick = () => v.remove();
  document.querySelector('#app').appendChild(v);
}

function eventRow(b) {
  const ico = { peer: 'message', task: b.status === 'failed' ? 'fail' : b.status === 'stopped' ? 'stop' : 'ok', stdout: 'terminal', stderr: 'alert', compact: 'compact', doc: 'file', other: 'info' }[b.kind] || 'info';
  const expandable = b.kind === 'peer' || b.kind === 'compact';
  const el = stepEl('evt evt-' + b.kind + (b.kind === 'task' ? (b.status === 'failed' ? ' err' : ' ok') : ''), ico, expandable);
  const label = b.kind === 'peer' ? `Message from ${b.name ? '@' + b.name : agentLabel(b.from)}` : b.kind === 'task' ? b.text : b.kind === 'compact' ? 'Conversation compacted' : b.text;
  el.querySelector('.tn').textContent = label;
  if (b.kind === 'task') {
    // 'Background command "Run the tests" completed (exit code 0)' -> title, one-line description, exit code.
    const m = /^(.*?)\s*"(.+)"\s+(completed|failed|was stopped|stopped|was killed|timed out)(?:\s*\((.*)\))?\.?\s*$/s.exec(b.text || '');
    const ta = el.querySelector('.ta');
    if (m) {
      el.querySelector('.tn').textContent = `${m[1] || 'Task'} ${m[3] === 'completed' ? 'finished' : m[3].replace(/^was /, '')}`;
      ta.textContent = m[2]; ta.classList.add('plain');
      if (m[4]) el.querySelector('.meta').textContent = m[4].replace(/^exit code /, 'exit ');
    } else { el.querySelector('.tn').textContent = 'Task finished'; ta.textContent = b.text || ''; ta.classList.add('plain'); }
    el.classList.add('evt-task-1');
  }
  el.dataset.cat = { peer: 'agent', task: 'agent', compact: 'plan', stdout: 'shell', stderr: 'err', doc: 'read' }[b.kind] || 'other';
  if (b.kind === 'peer' && !b.name) el.dataset.from = b.from;
  const body = el.querySelector('.tb');
  if (expandable) { body.innerHTML = `<div class="md ${b.kind === 'compact' ? 'small' : ''}">${md(b.text)}</div>`; if (b.kind === 'peer') el.open = true; }
  else body.remove();
  if (b.kind === 'task' && b.toolUseId) { el.classList.add('tappable'); el.onclick = () => openAgent(b.toolUseId); el.querySelector('.meta').insertAdjacentHTML('beforeend', icon('chevron')); }
  if (b.kind === 'stdout' || b.kind === 'stderr') el.classList.add('mono');
  return el;
}
function agentLabel(id) {
  const a = (S.agents || []).find(x => x.agentId === id || x.id === id || x.toolUseId === id);
  return a ? (a.subagentType ? '@' + a.subagentType : a.description) : '@agent';
}

function renderBlock(e, b) {
  if (b.t === 'event') return eventRow(b);
  if (b.t === 'image') {
    const wrap = document.createElement('div');
    wrap.className = 'm ' + (e.role === 'user' ? 'user img-msg' : 'img-msg');
    if (b.ref) wrap.appendChild(imageEl(b.ref)); else wrap.textContent = '[image]';
    return wrap;
  }
  if (e.role === 'user') {
    if (b.t !== 'text') return null;
    if (/^\[Request interrupted/.test(b.text.trim())) { const n = document.createElement('div'); n.className = 'sys'; n.textContent = 'Interrupted'; return n; }
    const el = document.createElement('div');
    el.className = 'm user' + (e.remote ? ' remote' : '');
    el.dataset.text = b.text.trim();
    if (String(e.uuid).startsWith('local-')) el.dataset.echo = '1';
    else if (/^[0-9a-f-]{36}$/i.test(String(e.uuid))) el.dataset.uuid = e.uuid;   // Claude's own message id: rewind can target it
    if (e.ts) el.dataset.ts = e.ts;
    const bub = document.createElement('div'); bub.className = 'bubble';
    if (/^\/\S+/.test(b.text.trim())) { const sp = document.createElement('span'); sp.className = 'cmd'; sp.textContent = b.text.trim(); bub.appendChild(sp); }
    else if (/<pasted_content[\s>]/.test(b.text)) renderPasted(bub, b.text);
    else bub.textContent = b.text;
    el.appendChild(bub);
    return el;
  }
  if (b.t === 'text') { const el = document.createElement('div'); el.className = 'm md'; el.innerHTML = md(b.text); return el; }
  if (b.t === 'thinking') {
    const el = stepEl('think', 'brain', !!b.text); el.dataset.cat = 'think';
    el.querySelector('.tn').textContent = b.redacted ? 'Thought (hidden by the model)' : b.ms ? `Thought for ${Math.max(1, Math.round(b.ms / 1000))}s` : 'Thought';
    if (b.text) el.querySelector('.tb').innerHTML = `<div class="md small">${md(b.text)}</div>`;
    else el.querySelector('.tb').remove();
    return el;
  }
  if (b.t === 'tool_use') return toolNode(b);
  return null;
}

/** "<pasted_content>…</pasted_content>" in a prompt shows as a collapsible chip, like the VS Code panel. */
function renderPasted(bub, text) {
  const re = /<pasted_content[^>]*>([\s\S]*?)(?:<\/pasted_content>|$)/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    const before = text.slice(last, m.index).replace(/^\s*\n|\n\s*$/g, '');
    if (before.trim()) bub.appendChild(document.createTextNode(before));
    const body = m[1].replace(/^\n+|\n+$/g, '');
    const d = document.createElement('details'); d.className = 'pasted';
    const n = body ? body.split('\n').length : 0;
    d.innerHTML = `<summary>${icon('file')}<span>Pasted text · ${n} line${n === 1 ? '' : 's'}</span></summary><pre></pre>`;
    d.querySelector('pre').textContent = body;
    bub.appendChild(d);
    last = re.lastIndex;
  }
  const after = text.slice(last).replace(/^\s*\n|\n\s*$/g, '');
  if (after.trim()) bub.appendChild(document.createTextNode(after));
}

// ---------------------------------------------------------------- live drafts
function onDelta(d) {
  if (d.k === 'reset') { clearDraft(); S.draftDone = {}; return; }
  // The finished message already arrived for this stream: ignore any late pieces of it.
  if (S.draftDone && S.draftDone[d.k]) return;
  S.draft = S.draft || { text: '', thinking: '' };
  S.draft[d.k] += d.text || '';
  const feed = $('#feed');
  let w = feed.querySelector('.draft-wrap');
  if (!w) { w = document.createElement('div'); w.className = 'draft-wrap'; feed.appendChild(w); }
  if (d.k === 'thinking') {
    let t = w.querySelector('.think');
    if (!t) { t = stepEl('think run', 'brain', true); t.querySelector('.tn').textContent = 'Thinking…'; t.querySelector('.tb').innerHTML = '<div class="md small"></div>'; w.prepend(t); }
    t.querySelector('.tb .md').textContent = S.draft.thinking.slice(-1500);
  } else {
    let t = w.querySelector('.draft');
    if (!t) { t = document.createElement('div'); t.className = 'm md draft'; w.appendChild(t); }
    t.innerHTML = md(S.draft.text) + '<span class="caret"></span>';
    const last = t.lastElementChild && t.lastElementChild.previousElementSibling;
    if (last && last.tagName === 'P') last.appendChild(t.querySelector('.caret'));
  }
  updateStatusText();
  scrollFeed(false);
}
function dropDraft(kind) {
  const w = $('#feed .draft-wrap'); if (!w) return;
  if (kind === 'text') { const t = w.querySelector('.draft'); if (t) t.remove(); if (S.draft) S.draft.text = ''; }
  if (kind === 'thinking') { const t = w.querySelector('.think'); if (t) t.remove(); if (S.draft) S.draft.thinking = ''; }
  if (!w.children.length) w.remove();
}
function clearDraft() { S.draft = null; document.querySelectorAll('#feed .draft-wrap').forEach(w => w.remove()); }

// ---------------------------------------------------------------- tools
function toolSummary(name, i) {
  i = i || {};
  switch (name) {
    case 'Bash': return i.description || i.command;
    case 'Read': case 'Write': case 'Edit': case 'MultiEdit': case 'NotebookEdit': return short(i.file_path || i.notebook_path);
    case 'Grep': return `"${i.pattern}"${i.path ? ' in ' + short(i.path) : ''}`;
    case 'Glob': return i.pattern;
    case 'WebFetch': return i.url;
    case 'WebSearch': return i.query;
    case 'Task': case 'Agent': return i.description || i.prompt;
    case 'TodoWrite': return `${(i.todos || []).filter(t => t.status === 'completed').length}/${(i.todos || []).length} done`;
    case 'ExitPlanMode': return 'Plan ready';
    case 'AskUserQuestion': return (i.questions || []).map(q => q.question).join(' · ');
    case 'Skill': return i.skill || i.command;
    default: { const v = Object.values(i).find(x => typeof x === 'string'); return v || ''; }
  }
}
function short(p) { if (!p) return ''; const parts = String(p).split('/'); return parts.length > 3 ? '…/' + parts.slice(-2).join('/') : p; }
function prettyTool(n) {
  const m = String(n).match(/^mcp__(.+?)__(.+)$/);
  if (!m) return n;
  // "mcp__Claude_Browser__browser_batch" -> "Claude Browser · browser batch"; random server ids stay short.
  let server = m[1].replace(/^plugin_[^_]+_/, '').replace(/^plugin_/, '').replace(/[_-]+/g, ' ');
  if (/^[0-9a-f]{8} ?[0-9a-f]{4}/i.test(server)) server = 'MCP';
  return `${server.slice(0, 24)} · ${m[2].replace(/_/g, ' ')}`;
}

function agentCard(b) {
  const i = b.input || {};
  const el = stepEl('agent-card tappable', 'bot', false); el.dataset.cat = 'agent';
  el.dataset.tool = b.id; el.dataset.agent = b.id;
  el.querySelector('.tn').textContent = i.description || 'Agent';
  el.querySelector('.ta').textContent = [i.subagent_type || 'agent', i.model ? modelName(i.model) : null, i.run_in_background ? 'background' : null].filter(Boolean).join(' · ');
  el.querySelector('.tb').remove();
  el.onclick = () => openAgent(b.id);
  paintAgentCard(el);
  return el;
}
function paintAgentCard(el) {
  const a = (S.agents || []).find(x => x.toolUseId === el.dataset.agent);
  const st = a ? a.status : (S.toolResults.has(el.dataset.agent) ? 'completed' : 'running');
  el.classList.toggle('run', st === 'running'); el.classList.toggle('ok', st === 'completed'); el.classList.toggle('err', st === 'failed' || st === 'killed');
  const usage = a && a.usage ? `${fmtTok(a.usage.total_tokens)} tok` : '';
  el.querySelector('.meta').textContent = [a ? statusLabel(a) : st === 'running' ? 'Working' : 'Finished', usage].filter(Boolean).join(' · ');
}

// toolNode, fillToolResult, editDelta, toolInputView and the diff viewer live in render.js.

// ================================================================== agents
async function loadAgents(all) {
  if (!S.sid) return;
  const hostId = S.hostId, sid = S.sid;
  if (all) S.agentsAll = true;
  try {
    const r = await api('GET', `/api/sessions/${sid}/agents${S.agentsAll ? '?all=1' : ''}`);
    if (S.hostId === hostId && S.sid === sid) onAgents({ agents: r.agents, earlier: r.earlier, all: S.agentsAll });
  } catch { /* ignore */ }
}
function onAgents(d) {
  // Live pushes carry the current stretch only: while "show earlier" is on, refetch the full list instead.
  if (S.agentsAll && !d.all) { clearTimeout(S.agentsAllT); S.agentsAllT = setTimeout(() => loadAgents(true), 400); return; }
  // Shell commands aren't agents: only ones still running in the background belong on the map
  // (bridges before 0.6.2 send every command Claude ever ran).
  S.agents = (d.agents || []).filter(a => a.taskType !== 'local_bash' || (a.status === 'running' && a.background !== false));
  S.agentsEarlier = d.earlier || 0;
  document.querySelectorAll('#feed .evt-peer[data-from]').forEach(n => { const t = n.querySelector('.tn'); if (t) t.textContent = 'Message from ' + agentLabel(n.dataset.from); });
  document.querySelectorAll('#feed .agent-card').forEach(paintAgentCard);
  document.querySelectorAll('#feed .step.workflow').forEach(paintWorkflowStep);
  renderAgentChip();
  if (S.agentSheet === 'map') openAgentMap(true);
  else if (S.agentSheet && S.agentSheet.startsWith('agent:')) openAgent(S.agentSheet.slice(6), true);
}
function renderAgentChip() {
  const chip = $('#agents-btn'); if (!chip) return;
  const list = S.agents || [];
  const running = list.filter(a => a.status === 'running').length;
  const failed = list.filter(a => a.status === 'failed').length;
  chip.hidden = !list.length;
  chip.innerHTML = icon('agents') + `<span>${running ? `${running} agent${running === 1 ? '' : 's'} working` : failed ? `${failed} failed` : `${list.length} agent${list.length === 1 ? '' : 's'}`}</span>`;
  chip.classList.toggle('live', running > 0);
  chip.classList.toggle('warn', !running && failed > 0);
}
function agentMeta(a) {
  const dur = a.usage && a.usage.duration_ms ? fmtDur(a.usage.duration_ms) : a.endedAt && a.startedAt ? fmtDur(a.endedAt - a.startedAt) : a.status === 'running' && a.startedAt ? fmtDur(Date.now() - a.startedAt) : null;
  return [a.subagentType || TASK_TYPES[a.taskType] || a.taskType, a.model ? modelName(a.model) : null, dur, a.usage ? fmtTok(a.usage.total_tokens) + ' tokens' : null].filter(Boolean).join(' · ');
}
function fmtDur(ms) { const s = Math.round(ms / 1000); return s < 60 ? s + 's' : s < 3600 ? Math.floor(s / 60) + 'm ' + (s % 60) + 's' : Math.floor(s / 3600) + 'h ' + Math.floor(s % 3600 / 60) + 'm'; }
function statusDot(st) { return st === 'running' ? 'run' : st === 'completed' ? 'ok' : st === 'pending' ? '' : 'err'; }
const TASK_TYPES = { local_agent: 'subagent', agent: 'subagent', local_workflow: 'workflow', local_bash: 'shell', monitor_mcp: 'monitor', monitor_ws: 'monitor', mcp_task: 'MCP task', in_process_teammate: 'teammate', dream: 'dream' };
function statusLabel(a) {
  if (a.status === 'running') return a.parked ? 'Waiting on background work' : 'Working';
  return { completed: 'Finished', failed: 'Failed', stopped: 'Stopped', killed: 'Stopped', paused: 'Paused', pending: 'Pending' }[a.status] || a.status;
}

function openAgentMap(refresh) {
  const s = sessionInfo(S.hostId, S.sid) || {};
  const list = S.agents || [];
  const agents = list.filter(isAgentTask);
  const tasks = list.filter(a => !isAgentTask(a) && !isWorkflowTask(a));
  const n = st => agents.filter(a => st(a.status)).length;
  const working = n(x => x === 'running'), done = n(x => x === 'completed'), failed = n(x => x === 'failed' || x === 'killed');
  const view = store.get('cr.mapView') || 'graph';
  S.agentSheet = 'map';
  openSheet(b => {
    b.closest('.sheet-card').classList.add('tall');
    b.innerHTML = `<div class="am-head"><div><h2>Agent map</h2><p class="sub">${S.agentsAll ? 'Whole session' : 'Since the last compaction'}</p></div><div class="seg am-view"><button data-v="graph" class="${view === 'graph' ? 'sel' : ''}">Graph</button><button data-v="list" class="${view === 'list' ? 'sel' : ''}">List</button></div></div>
      <div class="am-stats"><span class="stat" style="--hue:var(--c-violet)"><b>${agents.length}</b> agents</span>${working ? `<span class="stat" style="--hue:var(--c-gold)"><i></i><b>${working}</b> working</span>` : ''}<span class="stat" style="--hue:var(--c-green)"><b>${done}</b> done</span>${failed ? `<span class="stat" style="--hue:var(--c-coral)"><b>${failed}</b> failed</span>` : ''}${tasks.length ? `<span class="stat" style="--hue:var(--c-orange)"><b>${tasks.length}</b> in background</span>` : ''}</div>
      <div id="am-body"></div>`;
    b.querySelectorAll('.am-view button').forEach(x => { x.onclick = () => { store.set('cr.mapView', x.dataset.v); openAgentMap(true); }; });
    const body = b.querySelector('#am-body');
    if (view === 'graph') body.appendChild(agentGraphEl(list, s));
    else { body.classList.add('am-list'); body.innerHTML = agentMapHtml(list, s); }
    if (S.agentsEarlier && !S.agentsAll) {
      const more = document.createElement('button'); more.className = 'btn soft wide'; more.style.marginTop = '12px';
      more.textContent = `Show ${S.agentsEarlier} earlier agent${S.agentsEarlier === 1 ? '' : 's'}`;
      more.onclick = () => { more.disabled = true; more.textContent = 'Loading…'; loadAgents(true); };
      b.appendChild(more);
    } else if (S.agentsAll) {
      const less = document.createElement('button'); less.className = 'btn soft wide'; less.style.marginTop = '12px';
      less.textContent = 'Show only the current part of the conversation';
      less.onclick = () => { S.agentsAll = false; loadAgents(false); };
      b.appendChild(less);
    }
    if (tasks.length && view === 'list') {
      const h = document.createElement('h4'); h.textContent = 'Running in the background'; b.appendChild(h);
      const tb = document.createElement('div'); tb.className = 'opt-list'; b.appendChild(tb);
      for (const t of tasks) {
        const r = document.createElement('div'); r.className = 'opt-row'; r.style.setProperty('--hue', 'var(--c-orange)');
        r.innerHTML = `<span class="ico">${icon('terminal')}</span><div class="main"><b></b><small></small></div><span class="go">${icon('chevron')}</span>`;
        r.querySelector('b').textContent = t.description; r.querySelector('small').textContent = [TASK_TYPES[t.taskType] || t.taskType || 'task', statusLabel(t), t.usage ? fmtDur(t.usage.duration_ms) : null].filter(Boolean).join(' · ');
        r.onclick = () => showTaskOutput(t);
        tb.appendChild(r);
      }
    }
  });
}

function openAgent(key, refresh) {
  const a = (S.agents || []).find(x => x.toolUseId === key || x.id === key);
  if (!a) { if (!refresh) { loadAgents(true).then(() => { if ((S.agents || []).some(x => x.toolUseId === key || x.id === key)) openAgent(key, true); else toast('Agent details are not available yet'); }); } return; }
  S.agentSheet = 'agent:' + key;
  openSheet(b => {
    b.innerHTML = `<div class="sheet-back"><button class="iconbtn" aria-label="Back">${icon('back')}</button><h2></h2></div><p class="sub" id="ag-sub"></p><div id="ag-sum" class="md"></div><details class="think" id="ag-prompt"><summary>Prompt</summary><div class="md"></div></details><div class="actions"><button class="btn warn" id="ag-stop" hidden>Stop agent</button><button class="btn primary" id="ag-open">Open transcript</button></div>`;
    b.querySelector('h2').textContent = a.description;
    const stopBtn = b.querySelector('#ag-stop');
    if (a.status === 'running' && a.live) { stopBtn.hidden = false; stopBtn.onclick = () => { stopBtn.disabled = true; stopTask(a); }; }
    b.querySelector('.sheet-back button').onclick = () => openAgentMap();
    b.querySelector('#ag-sub').textContent = [statusLabel(a), a.subagentType, a.model ? modelName(a.model) : null, a.background ? 'background' : null, a.depth > 1 ? 'spawned by an agent' : 'spawned by the main agent', a.usage ? [a.usage.total_tokens != null ? `${fmtTok(a.usage.total_tokens)} tokens` : null, a.usage.tool_uses != null ? `${a.usage.tool_uses} tool uses` : null, a.usage.duration_ms != null ? fmtDur(a.usage.duration_ms) : null].filter(Boolean).join(' · ') : null, a.lastTool ? 'last: ' + a.lastTool : null].filter(Boolean).join(' · ');
    if (a.activity) { const act = document.createElement('p'); act.className = 'ag-act'; act.textContent = a.activity; b.querySelector('#ag-sub').after(act); }
    if (a.summary) b.querySelector('#ag-sum').innerHTML = md(a.summary);
    if (a.error) b.querySelector('#ag-sum').innerHTML += `<p class="err">${esc(a.error)}</p>`;
    const pr = b.querySelector('#ag-prompt');
    if (a.prompt) pr.querySelector('.md').innerHTML = md(a.prompt); else pr.hidden = true;
    b.querySelector('#ag-open').onclick = () => openAgentTranscript(a);
  });
}

async function openAgentTranscript(a) {
  closeSheet();
  const v = document.createElement('section');
  v.className = 'view sub-view';
  v.innerHTML = `<header class="topbar session-bar"><button class="iconbtn" aria-label="Back">${icon('back')}</button><div class="s-head"><b></b><small></small></div><span style="width:40px"></span></header><main class="scroll sub-feed"><div class="sys">Loading…</div></main>`;
  v.querySelector('b').textContent = a.description;
  v.querySelector('small').textContent = agentMeta(a);
  const close = () => { v.remove(); S.subView = null; };
  v.querySelector('button').onclick = close;
  S.subView = close;
  $('#app').appendChild(v);
  try {
    const r = await api('GET', `/api/sessions/${S.sid}/agents/${encodeURIComponent(a.toolUseId || a.agentId || a.id)}/transcript`);
    const feed = v.querySelector('.sub-feed'); feed.innerHTML = '';
    if (!r.entries.length) feed.innerHTML = '<div class="sys">No messages yet</div>';
    const results = new Map();
    for (const e of r.entries) for (const b of e.blocks) if (b.t === 'tool_result') results.set(b.id, b);
    const saved = S.toolResults; S.toolResults = results;
    for (const e of r.entries) for (const b of e.blocks) {
      if (b.t === 'tool_result') continue;
      const n = renderBlock(e, b); if (!n) continue;
      // In an agent's transcript the "user" is the agent that started it: its prompt is Markdown.
      if (e.role === 'user' && b.t === 'text' && n.classList.contains('user')) {
        n.classList.add('prompt'); const bub = n.querySelector('.bubble');
        if (bub && !bub.querySelector('.cmd')) { bub.classList.add('md'); bub.innerHTML = md(b.text); }
      }
      feed.appendChild(n);
    }
    S.toolResults = saved;
  } catch (e) { v.querySelector('.sub-feed').innerHTML = `<div class="sys">${esc(e.message)}</div>`; }
}

// ================================================================== pending cards
/** Adds new cards and removes answered ones, leaving cards you're typing in untouched. Returns true if any were added. */
function syncCards(box, items, withWhere) {
  const want = new Map(items.map(p => [p.hostId + ':' + p.id, p]));
  for (const el of [...box.children]) if (!want.has(el.dataset.key)) el.remove();
  const have = new Set([...box.children].map(el => el.dataset.key));
  let added = false;
  for (const [k, p] of want) if (!have.has(k)) { const c = pendingCard(p, withWhere); c.dataset.key = k; box.appendChild(c); added = true; }
  return added;
}
function pendingCard(p, withWhere) {
  const card = document.createElement('div');
  card.className = 'card';
  const s = sessionInfo(p.hostId, p.sessionId);
  const whereHtml = withWhere ? `<div class="where">${multi() ? esc(hostName(p.hostId)) + ' · ' : ''}${esc((s && s.title) || 'Session')} · ${esc(base(s && s.cwd))} ›</div>` : '';
  const answer = body => resolve(p.hostId, p.id, body, card);

  if (p.kind === 'waiting') {
    card.dataset.cat = 'turn';
    card.innerHTML = `<div class="ch"><span class="ch-ico">${icon('reply')}</span><b>Your turn</b><span class="badge waiting">Waiting</span></div>${whereHtml}<div class="md"></div><div class="actions"><button class="btn primary">Reply</button></div>`;
    card.querySelector('.md').innerHTML = p.message ? md(p.message.length > 500 ? p.message.slice(0, 500) + '…' : p.message) : '';
    card.querySelector('.btn').onclick = () => openSession(p.hostId, p.sessionId);
  } else if (p.kind === 'permission') {
    const plan = p.tool === 'ExitPlanMode';
    card.dataset.cat = plan ? 'plan' : toolCat(p.tool);
    card.innerHTML = `<div class="ch"><span class="ch-ico">${icon(plan ? 'plan' : toolIcon(p.tool))}</span><b>${plan ? 'Accept this plan?' : 'Allow ' + esc(prettyTool(p.tool)) + '?'}</b><span class="badge needs-you">${plan ? 'Plan' : 'Permission'}</span></div>${whereHtml}<div class="detail"></div><div class="choices"></div><div class="instead"><input placeholder="Tell Claude what to do instead"><button class="iconbtn sendi" aria-label="Send">${icon('send')}</button></div>`;
    const detail = card.querySelector('.detail');
    const why = p.input && (p.input.description || (p.tool === 'Edit' || p.tool === 'Write' || p.tool === 'MultiEdit' ? short(p.input.file_path || '') : ''));
    if (why && !plan) { const d = document.createElement('div'); d.className = 'pdesc'; d.textContent = why; detail.appendChild(d); }
    if (p.reason) { const r = document.createElement('div'); r.className = 'reason'; r.textContent = p.reason; detail.appendChild(r); }
    if (plan) { const d = document.createElement('div'); d.className = 'plan md'; d.innerHTML = md((p.input && p.input.plan) || ''); detail.appendChild(d); }
    else detail.appendChild(toolInputView(p.tool, p.input));
    const box = card.querySelector('.choices');
    let n = 0;
    const choice = (label, fn, primary) => {
      const b = document.createElement('button'); b.className = 'choice' + (primary ? ' primary' : '');
      b.innerHTML = `<span class="num">${++n}</span><span class="lbl"></span>`;
      b.querySelector('.lbl').textContent = label; b.onclick = fn; box.appendChild(b);
    };
    const opts = p.options || [];
    if (plan) {
      const modeName = { acceptEdits: 'auto-accept edits', auto: 'auto mode', default: 'manual approval', bypassPermissions: 'bypass permissions' };
      const modeOpts = opts.filter(o => o.type === 'setMode' && o.mode && o.mode !== 'plan');
      modeOpts.forEach((o, i) => choice(`Yes, and use ${modeName[o.mode] || o.mode}`, () => answer({ action: 'allow', apply: [o.index] }), i === 0));
      choice('Yes, and manually approve edits', () => answer({ action: 'allow', apply: [] }), !modeOpts.length);
      choice('No, keep planning', () => answer({ action: 'deny', message: 'Keep planning.' }));
    } else {
      choice('Yes', () => answer({ action: 'allow', apply: [] }), true);
      opts.forEach(o => choice(`Yes, ${o.label.charAt(0).toLowerCase() + o.label.slice(1)}`, () => answer({ action: 'allow', apply: [o.index] })));
      choice('No', () => answer({ action: 'deny', message: '' }));
    }
    const inp = card.querySelector('.instead input');
    const instead = () => { const v = inp.value.trim(); if (!v) { inp.focus(); return; } answer({ action: 'deny', message: v }); };
    card.querySelector('.sendi').onclick = instead;
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') instead(); });
  } else if (p.kind === 'question') {
    const qs = (p.input && p.input.questions) || [];
    const ans = S.answers[p.id] = S.answers[p.id] || {};
    card.dataset.cat = 'ask';
    card.innerHTML = `<div class="ch"><span class="ch-ico">${icon('message')}</span><b>Claude has ${qs.length > 1 ? 'questions' : 'a question'}</b><span class="badge needs-you">Question</span></div>${whereHtml}<div class="qs"></div><div class="actions two"><button class="btn soft">Skip</button><button class="btn primary">Submit</button></div>`;
    const box = card.querySelector('.qs');
    qs.forEach((q, qi) => {
      const el = document.createElement('div'); el.className = 'q';
      el.innerHTML = `<div class="qh"></div><div class="qq"></div><div class="opts"></div><input class="other" placeholder="Something else…">`;
      el.querySelector('.qh').textContent = q.header || '';
      el.querySelector('.qq').textContent = q.question;
      const opts = el.querySelector('.opts'), other = el.querySelector('.other'), chosen = new Set();
      const sync = () => { const l = [...chosen]; if (other.value.trim()) l.push(other.value.trim()); ans[q.question] = l.join(', '); };
      (q.options || []).forEach(o => {
        const row = document.createElement('label'); row.className = 'opt';
        row.innerHTML = `<input type="${q.multiSelect ? 'checkbox' : 'radio'}" name="q${p.id}${qi}"><span><b></b><small></small></span>`;
        row.querySelector('b').textContent = o.label; row.querySelector('small').textContent = o.description || '';
        const inp = row.querySelector('input');
        inp.onchange = () => {
          if (!q.multiSelect) { chosen.clear(); opts.querySelectorAll('.opt').forEach(n => n.classList.remove('sel')); other.value = ''; }
          if (inp.checked) { chosen.add(o.label); row.classList.add('sel'); } else { chosen.delete(o.label); row.classList.remove('sel'); }
          sync();
        };
        opts.appendChild(row);
      });
      other.oninput = () => { if (!q.multiSelect && other.value) { chosen.clear(); opts.querySelectorAll('input').forEach(i => { i.checked = false; }); opts.querySelectorAll('.opt').forEach(n => n.classList.remove('sel')); } sync(); };
      box.appendChild(el);
    });
    const [skip, send] = card.querySelectorAll('.actions .btn');
    send.onclick = () => { if (qs.some(q => !ans[q.question])) return toast('Answer each question first', 'error'); answer({ action: 'answer', answers: ans }); };
    skip.onclick = () => answer({ action: 'deny', message: 'The user skipped the question.' });
  }
  const w = card.querySelector('.where'); if (w) w.onclick = () => openSession(p.hostId, p.sessionId);
  return card;
}

async function resolve(hostId, id, body, card) {
  card.querySelectorAll('button').forEach(b => { b.disabled = true; });
  try { await hostApi(hostById(hostId), 'POST', `/api/pending/${id}`, body); card.remove(); if (NATIVE && NATIVE.clearNotification) NATIVE.clearNotification(); }
  catch (e) { toast(e.message, 'error'); card.querySelectorAll('button').forEach(b => { b.disabled = false; }); }
}

function notify(title, body) {
  if (NATIVE && NATIVE.notify) { NATIVE.notify(title, String(body || '').slice(0, 240)); return; }
  try { navigator.vibrate && navigator.vibrate([60, 50, 60]); } catch { /* ignore */ }
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted') { try { new Notification(title, { body, tag: 'tetherline' }); } catch { /* ignore */ } }
}

function alertPending(h, p) {
  const s = sessionInfo(h.id, p.sessionId);
  const title = p.kind === 'waiting' ? 'Claude is waiting for you' : p.kind === 'question' ? 'Claude has a question' : p.tool === 'ExitPlanMode' ? 'Plan ready for review' : `Allow ${prettyTool(p.tool)}?`;
  notify(title, (multi() ? h.name + ' · ' : '') + (s && s.title ? s.title + ': ' : '') + (p.kind === 'permission' ? toolSummary(p.tool, p.input) || '' : p.message || ''));
}

function notifyFinished(h, d) {
  if (store.get('cr.notifyDone') === '0' || !d || d.ok === undefined) return;
  const hidden = document.hidden || (NATIVE && NATIVE.isForeground && !NATIVE.isForeground());
  if (!hidden && S.hostId === h.id && S.sid === d.sessionId) return;
  notify(d.ok === false ? 'Claude stopped with an error' : 'Claude finished', (multi() ? h.name + ' · ' : '') + (d.title || 'Your session is ready for the next step'));
}

// ================================================================== composer
async function sendMessage() {
  const ta = $('#input');
  const text = ta.value.trim();
  if ((!text && !S.images.length) || !S.sid) return;
  if (text === '/model' || text === '/effort') { ta.value = ''; autosize(ta); return openModelSheet(); }
  if (text === '/permissions' || text === '/mode') { ta.value = ''; autosize(ta); return openModeSheet(); }
  hidePalette();
  const images = S.images.map(i => ({ media_type: i.media_type, data: i.data }));
  ta.value = ''; S.images = []; renderAttachments(); autosize(ta); updateSendButton();
  try {
    const r = await api('POST', `/api/sessions/${S.sid}/message`, { text, images });
    if (r.result === 'resumed') toast('No VS Code window has this folder open, so the session runs here on the bridge');
    if (r.result === 'queued') toast('Claude will see this at its next step');
    S.turnStart = S.turnStart || Date.now();
  } catch (e) { ta.value = text; autosize(ta); updateSendButton(); toast(e.message, 'error'); }
}
function interrupt() { if (S.sid) api('POST', `/api/sessions/${S.sid}/stop`).catch(e => toast(e.message, 'error')); }
function autosize(ta) {
  if (ta.id === 'input' && typeof renderComposerExtras === 'function') setTimeout(renderComposerExtras, 0); ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 260) + 'px'; }

// ---------------------------------------------------------------- photos
async function addImages(files) {
  for (const f of [...files].slice(0, 6 - S.images.length)) {
    try { S.images.push(await shrinkImage(f)); } catch (e) { toast(`Couldn't add ${f.name}: ${e.message}`, 'error'); }
  }
  renderAttachments(); updateSendButton();
}
function shrinkImage(file) {
  // Phone photos are huge: scale to at most 1600px and re-encode as JPEG (~300 KB).
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const max = 1600, k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      const dataUrl = c.toDataURL('image/jpeg', 0.85);
      res({ media_type: 'image/jpeg', data: dataUrl.split(',')[1], preview: dataUrl });
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('not an image')); };
    img.src = url;
  });
}
function renderAttachments() {
  const box = $('#attachments');
  box.innerHTML = '';
  box.hidden = !S.images.length;
  S.images.forEach((im, i) => {
    const d = document.createElement('div'); d.className = 'thumb';
    d.innerHTML = '<img alt=""><button aria-label="Remove">×</button>';
    d.querySelector('img').src = im.preview;
    d.querySelector('button').onclick = () => { S.images.splice(i, 1); renderAttachments(); updateSendButton(); };
    box.appendChild(d);
  });
}

// ---------------------------------------------------------------- slash palette
let palIndex = 0;
function updatePalette() {
  const v = $('#input').value;
  const pal = $('#palette');
  if (!/^\/[^\s]*$/.test(v)) return hidePalette();
  const q = v.slice(1).toLowerCase();
  const local = [{ name: 'model', description: 'Choose the model and effort' }, { name: 'mode', description: 'Permission mode: ask, accept edits, plan…' }];
  const cmds = (S.controls && S.controls.commands) || [];
  const all = [...local, ...cmds.filter(c => c.name !== 'model' && c.name !== 'effort')];
  const list = all.filter(c => c.name.toLowerCase().includes(q)).sort((a, b) => (a.name.toLowerCase().startsWith(q) ? 0 : 1) - (b.name.toLowerCase().startsWith(q) ? 0 : 1)).slice(0, 40);
  if (!list.length) { pal.innerHTML = `<div class="pal-item"><small>${cmds.length ? 'No matching command' : 'Commands appear once the session is running'}</small></div>`; pal.hidden = false; return; }
  palIndex = Math.min(palIndex, list.length - 1);
  pal.innerHTML = '';
  list.forEach((c, i) => {
    const it = document.createElement('div'); it.className = 'pal-item' + (i === palIndex ? ' sel' : '');
    it.innerHTML = '<b></b><small></small>';
    it.querySelector('b').innerHTML = '/' + esc(c.name) + (c.hint ? ` <i>${esc(c.hint)}</i>` : '');
    it.querySelector('small').textContent = c.description || '';
    it.onclick = () => pickCommand(c);
    pal.appendChild(it);
  });
  pal.hidden = false;
}
function pickCommand(c) {
  hidePalette();
  if (c.name === 'model') { $('#input').value = ''; return openModelSheet(); }
  if (c.name === 'mode') { $('#input').value = ''; return openModeSheet(); }
  const ta = $('#input'); ta.value = '/' + c.name + ' '; ta.focus(); autosize(ta); updateSendButton();
}
function hidePalette() { $('#palette').hidden = true; palIndex = 0; }

// ================================================================== sheets
/** A small confirmation sheet; resolves true when the user confirms. */
function confirmSheet({ title, body, confirm, warn }) {
  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (done) return; done = true; closeSheet(); resolve(v); };
    openSheet(b => {
      b.innerHTML = `<h2></h2><p class="sub confirm-body"></p><div class="actions"><button class="btn soft" data-no>Cancel</button><button class="btn ${warn ? 'warn' : 'accent'}" data-yes></button></div>`;
      b.querySelector('h2').textContent = title;
      b.querySelector('.confirm-body').textContent = body;
      b.querySelector('[data-yes]').textContent = confirm;
      b.querySelector('[data-yes]').onclick = () => finish(true);
      b.querySelector('[data-no]').onclick = () => finish(false);
    });
    S.onSheetClose = () => finish(false);
  });
}
function openSheet(build) { const body = $('#sheet-body'); body.innerHTML = ''; const card = body.closest('.sheet-card'); if (card) card.classList.remove('tall'); build(body); $('#sheet').hidden = false; }
/** Give every icon row in a sheet its category colour, however the sheet was built (sync or async). */
function tintRows(root) {
  for (const svg of root.querySelectorAll('.opt-row .ico > svg[data-i]')) {
    const row = svg.closest('.opt-row'); const h = ICON_HUE[svg.dataset.i];
    if (h && !row.style.getPropertyValue('--hue')) row.style.setProperty('--hue', `var(--c-${h})`);
  }
}
function closeSheet() { $('#sheet').hidden = true; S.agentSheet = null; const f = S.onSheetClose; S.onSheetClose = null; if (f) f(); }

/**
 * Menus that need a live session (model, mode, MCP, context, commands) never start one on their own:
 * the conversation may be open somewhere Tetherline can't see (another app, a terminal without hooks),
 * and a second Claude process on the same conversation would fork it. Ask first.
 */
async function ensureRunning(what) {
  const s = sessionInfo(S.hostId, S.sid) || {};
  if (s.controllable) return true;
  if (s.kind === 'terminal') { toast('This session runs in a terminal. Change its model or mode there.', 'error'); return false; }
  const vs = !!(S.controls && S.controls.canOpenInVSCode);
  const rec = (RT.get(S.hostId) || { recent: [] }).recent.find(x => x.id === S.sid) || {};
  const seen = Math.max(s.mtime || 0, rec.mtime || 0, s.lastEvent || 0);
  const recent = seen && Date.now() - seen < 5 * 60 * 1000;
  const when = recent ? (ago(seen) === 'now' ? 'moments ago' : `${ago(seen)} ago`) : '';
  const ok = await confirmSheet({
    title: vs ? 'Open this session in VS Code?' : 'Start this session?',
    body: `${what ? `To ${what}, ` : ''}${vs ? 'Tetherline opens it as a Claude tab in VS Code on' : 'Tetherline resumes it with Claude on'} ${hostName(S.hostId)}.` +
      (recent ? ` It was active ${when}: if it's still open in another app or a terminal, close it there first so the conversation doesn't split in two.` : ''),
    confirm: vs ? 'Open in VS Code' : 'Start session',
    warn: !!recent,
  });
  if (!ok) return false;
  try {
    toast(S.controls && S.controls.canOpenInVSCode ? 'Opening in VS Code…' : 'Starting the session…');
    const r = await api('POST', `/api/sessions/${S.sid}/open`);
    S.controls = r.controls; renderSession(); return true;
  } catch (e) { toast(e.message, 'error'); return false; }
}

async function control(action, value) {
  const hostId = S.hostId, sid = S.sid;
  try {
    const r = await api('POST', `/api/sessions/${sid}/control`, { action, value });
    if (S.hostId === hostId && S.sid === sid && S.controls && r && typeof r === 'object' && !Array.isArray(r)) { for (const k of ['model', 'effort', 'permissionMode', 'title']) if (k in r) S.controls[k] = r[k]; renderSession(); }
    return r;
  }
  catch (e) { toast(e.message, 'error'); throw e; }
}

async function openModelSheet() {
  if (!(await ensureRunning('change the model'))) return;
  await refreshControls();
  const c = S.controls || {};
  const sess = sessionInfo(S.hostId, S.sid) || {};
  const applied = sess.applied || c.applied || {};
  const models = c.models && c.models.length ? c.models : FALLBACK_MODELS;
  const curModel = sess.model || c.model;
  const cur = models.find(m => m.value === curModel || m.resolved === curModel) || models.find(m => m.value === 'default');
  openSheet(b => {
    b.innerHTML = `<h2>Model</h2><p class="sub">Changes apply to this session from the next message, in VS Code too.</p><div class="opt-list" id="ml"></div>
      <h4>Effort</h4><div class="seg" id="ef"></div><p class="sub" id="ef-note" style="margin-top:8px"></p>
      <div class="opt-list" id="tg"></div>
      <div id="st-wrap"><h4>Output style</h4><div class="opt-list" id="st"></div></div>`;
    const ml = b.querySelector('#ml');
    for (const m of models) {
      const row = document.createElement('div');
      row.className = 'opt-row' + (cur && cur.value === m.value ? ' sel' : '');
      row.innerHTML = `<span class="ico">${icon('sparkle')}</span><div class="main"><b></b><small></small></div><span class="check">${icon('check')}</span>`;
      row.querySelector('b').textContent = m.name || m.value;
      row.querySelector('small').textContent = m.description || m.value;
      row.onclick = async () => { try { await control('model', m.value); ml.querySelectorAll('.opt-row').forEach(r => r.classList.remove('sel')); row.classList.add('sel'); renderEfforts(m); } catch { /* toasted */ } };
      ml.appendChild(row);
    }
    const ef = b.querySelector('#ef');
    function renderEfforts(m) {
      ef.innerHTML = '';
      const levels = (m && m.efforts && m.efforts.length) ? m.efforts : ['low', 'medium', 'high'];
      const curEff = applied.effort || c.effort || sess.effort;
      for (const l of levels) {
        const bt = document.createElement('button'); bt.textContent = EFFORT_LABEL[l] || l;
        if (curEff === l) bt.classList.add('sel');
        bt.onclick = async () => { try { await control('effort', l); ef.querySelectorAll('button').forEach(x => x.classList.remove('sel')); bt.classList.add('sel'); } catch { /* toasted */ } };
        ef.appendChild(bt);
      }
      b.querySelector('#ef-note').textContent = 'Higher effort thinks longer and works more thoroughly; lower is faster and cheaper.' + (levels.includes('max') ? ' Max applies to this session only.' : '');
    }
    renderEfforts(cur);
    const tg = b.querySelector('#tg');
    const toggle = (ic, label, sub, on, fn) => {
      const row = document.createElement('div'); row.className = 'opt-row';
      row.innerHTML = `<span class="ico">${icon(ic)}</span><div class="main"><b></b><small></small></div><span class="switch ${on ? 'on' : ''}"><i></i></span>`;
      row.querySelector('b').textContent = label; row.querySelector('small').textContent = sub;
      row.onclick = async () => { const sw = row.querySelector('.switch'); const next = !sw.classList.contains('on'); try { await fn(next); sw.classList.toggle('on', next); } catch { /* toasted */ } };
      tg.appendChild(row);
    };
    if (applied.ultracodeAvailable) toggle('ultra', 'Ultracode', 'Run dynamic workflows on every task (this session only)', !!applied.ultracodeRequested, v => control('ultracode', v));
    toggle('brain', 'Thinking', 'Extended thinking before answering', !c.thinkingOff, v => control('thinking', v));
    if (cur && cur.fast) toggle('zap', 'Fast mode', 'Faster responses on supported models', sess.fastMode === 'on' || c.fastMode === 'on', () => control('fast'));
    const styles = c.styles || [];
    const stWrap = b.querySelector('#st-wrap'); stWrap.hidden = styles.length < 2;
    const st = b.querySelector('#st');
    for (const name of styles) {
      const row = document.createElement('div'); row.className = 'opt-row' + ((sess.outputStyle || c.outputStyle || 'default').toLowerCase() === String(name).toLowerCase() ? ' sel' : '');
      row.innerHTML = `<span class="ico">${icon('edit')}</span><div class="main"><b></b></div><span class="check">${icon('check')}</span>`;
      row.querySelector('b').textContent = name;
      row.onclick = async () => { try { await control('outputStyle', name); st.querySelectorAll('.opt-row').forEach(r => r.classList.remove('sel')); row.classList.add('sel'); } catch { /* toasted */ } };
      st.appendChild(row);
    }
  });
}

async function openModeSheet() {
  if (!(await ensureRunning('change the mode'))) return;
  const c = S.controls || {};
  const s = sessionInfo(S.hostId, S.sid) || {};
  const current = s.permissionMode || c.permissionMode;
  const modelInfo = (c.models || []).find(m => m.value === c.model || m.resolved === c.model);
  const modes = (c.modes || ['default', 'acceptEdits', 'plan', 'auto']).filter(m => m !== 'dontAsk' || current === 'dontAsk').filter(m => m !== 'auto' || !modelInfo || modelInfo.auto !== false || current === 'auto');
  openSheet(b => {
    b.innerHTML = `<h2>Mode</h2><p class="sub">How much Claude can do without asking.</p><div class="opt-list"></div>`;
    const list = b.querySelector('.opt-list');
    for (const m of modes) {
      const info = MODES[m] || { label: m, desc: '' };
      const row = document.createElement('div');
      row.className = 'opt-row' + (current === m ? ' sel' : '');
      row.innerHTML = `<span class="ico"></span><div class="main"><b></b><small></small></div><span class="check">${icon('check')}</span>`;
      row.querySelector('.ico').innerHTML = icon(info.icon || 'hand');
      row.querySelector('b').textContent = info.label;
      row.querySelector('small').textContent = info.desc;
      row.onclick = async () => { try { await control('mode', m); closeSheet(); toast(`${info.label} mode`); } catch { /* toasted */ } };
      list.appendChild(row);
    }
  });
}

function sheetList(b, title, sub) {
  b.innerHTML = `<h2></h2><p class="sub"></p><div class="opt-list"></div>`;
  b.querySelector('h2').textContent = title;
  b.querySelector('.sub').textContent = sub || '';
  const list = b.querySelector('.opt-list');
  return (ico, label, small, fn, cls = '') => {
    const row = document.createElement('div'); row.className = 'opt-row ' + cls;
    row.innerHTML = `<span class="ico"></span><div class="main"><b></b><small></small></div>`;
    row.querySelector('.ico').innerHTML = ICON_PATHS[ico] ? icon(ico) : ''; if (!ICON_PATHS[ico]) row.querySelector('.ico').textContent = ico;
    if (ICON_HUE[ico]) row.style.setProperty('--hue', `var(--c-${ICON_HUE[ico]})`);
    row.querySelector('b').textContent = label; row.querySelector('small').textContent = small || '';
    if (fn) row.onclick = fn;
    list.appendChild(row);
    return row;
  };
}

// openSessionMenu lives in features.js.

function copyText(t) {
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(t).then(() => toast('Copied')).catch(() => toast(t));
  else { const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); toast('Copied'); } catch { toast(t); } ta.remove(); }
}

async function quickSend(text) {
  try { await api('POST', `/api/sessions/${S.sid}/message`, { text }); } catch (e) { toast(e.message, 'error'); }
}

function renameSession() {
  const s = sessionInfo(S.hostId, S.sid) || {};
  openSheet(b => {
    b.innerHTML = `<h2>Rename</h2><label class="field"><span>Title</span><input id="rn" maxlength="200"></label><div class="actions"><button class="btn soft">Cancel</button><button class="btn primary">Save</button></div>`;
    const inp = b.querySelector('#rn'); inp.value = s.title || ''; setTimeout(() => inp.focus(), 50);
    const [cancel, save] = b.querySelectorAll('.btn');
    cancel.onclick = closeSheet;
    save.onclick = async () => { try { await control('rename', inp.value); closeSheet(); } catch { /* toasted */ } };
  });
}

async function showMcp() {
  if (!(await ensureRunning('manage MCP servers'))) return;
  openSheet(b => { b.innerHTML = '<h2>MCP servers</h2><p class="sub">Loading…</p>'; });
  try {
    const r = await control('mcp');
    const servers = (r && r.mcpServers) || [];
    openSheet(b => {
      const item = sheetList(b, 'MCP servers', servers.length ? 'Tap a server to turn it on or off for this session.' : 'No MCP servers configured.');
      for (const sv of servers) {
        const on = sv.status !== 'disabled';
        const label = { connected: 'Connected', failed: 'Failed', 'needs-auth': 'Needs sign-in', pending: 'Connecting', disabled: 'Off' }[sv.status] || sv.status;
        const row = item(sv.status === 'connected' ? 'check' : sv.status === 'failed' ? 'x' : 'plug', sv.name, label + (sv.serverInfo ? ` · ${sv.serverInfo.name} ${sv.serverInfo.version}` : ''), async () => {
          try { await control('mcp_toggle', { name: sv.name, enabled: !on }); toast(`${sv.name} turned ${on ? 'off' : 'on'}`); showMcp(); } catch { /* toasted */ }
        });
        // A failing or signed-out server can be fixed from here, like in the VS Code panel.
        if (sv.status === 'failed' || sv.status === 'needs-auth') {
          const bt = document.createElement('button'); bt.className = 'link'; bt.textContent = sv.status === 'needs-auth' ? 'Sign in' : 'Reconnect';
          bt.onclick = async e => {
            e.stopPropagation(); bt.disabled = true;
            try {
              if (sv.status === 'needs-auth') {
                const r2 = await control('mcp_auth', { name: sv.name });
                const url = r2 && (r2.authUrl || r2.url || r2.authorizationUrl);
                if (url && /^https:\/\//.test(url)) { if (NATIVE && NATIVE.openExternal) NATIVE.openExternal(url); else window.open(url, '_blank', 'noopener'); toast('Finish signing in, then come back'); }
                else toast('Sign-in started on the computer');
              } else { await control('mcp_reconnect', { name: sv.name }); toast(`${sv.name} reconnected`); showMcp(); }
            } catch { bt.disabled = false; }
          };
          row.appendChild(bt);
        }
      }
    });
  } catch { closeSheet(); }
}

async function showContext() {
  if (!(await ensureRunning('read the context usage'))) return;
  openSheet(b => { b.innerHTML = '<h2>Context</h2><p class="sub">Loading…</p>'; });
  try {
    const u = await control('context');
    openSheet(b => {
      const pct = Math.round(u.percentage || (u.totalTokens / u.maxTokens * 100) || 0);
      b.innerHTML = `<h2>Context ${pct}% full</h2><p class="sub">${fmtTok(u.totalTokens)} of ${fmtTok(u.maxTokens)} tokens · ${esc(modelName(u.model))}</p><div class="meter"><i style="width:${Math.min(100, pct)}%"></i></div><div id="cats"></div><div class="actions"><button class="btn soft">Close</button><button class="btn primary">Compact now</button></div>`;
      const cats = b.querySelector('#cats');
      for (const c of (u.categories || []).filter(c => c.tokens > 0 && c.kind !== 'deferred')) {
        const r = document.createElement('div'); r.className = 'kv'; r.innerHTML = '<span></span><span></span>';
        r.firstChild.textContent = c.name; r.lastChild.textContent = fmtTok(c.tokens); cats.appendChild(r);
      }
      const [close, compact] = b.querySelectorAll('.btn');
      close.onclick = closeSheet;
      compact.onclick = () => { closeSheet(); quickSend('/compact'); };
    });
  } catch { closeSheet(); }
}
function fmtTok(n) { n = n || 0; return n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(n); }

async function openSettings() {
  openSheet(b => {
    const one = HOSTS.length === 1 && HOSTS[0];
    const item = sheetList(b, 'Settings', one ? ((RT.get(one.id) || {}).connected ? `Connected to ${one.name}` : `${one.name} · ${hostStatus(one).toLowerCase()}`) : HOSTS.length ? `${HOSTS.length} computers` : Relay.signedIn ? 'No computers yet' : '');
    const theme = store.get('cr.theme') || 'dark';
    item('theme', 'Appearance', { dark: 'Dark', light: 'Light', system: 'Match phone' }[theme], () => {
      const next = { dark: 'light', light: 'system', system: 'dark' }[theme];
      store.set('cr.theme', next); applyTheme(); openSettings();
    });
    const notifyOn = store.get('cr.notifyDone') !== '0';
    item(notifyOn ? 'bell' : 'bellOff', 'Notify when Claude finishes', notifyOn ? 'On' : 'Off', () => { store.set('cr.notifyDone', notifyOn ? '0' : '1'); openSettings(); });
    pushSettingRow(item);

    renderAccountSection(b);

    const h4 = document.createElement('h4'); h4.textContent = 'Computers'; b.appendChild(h4);
    const list = document.createElement('div'); list.className = 'opt-list'; b.appendChild(list);
    for (const h of HOSTS) {
      const r = rt(h.id);
      const row = document.createElement('div'); row.className = 'opt-row';
      row.innerHTML = `<span class="ico"></span><div class="main"><b></b><small></small></div><span class="check" style="visibility:visible">›</span>`;
      row.querySelector('.ico').innerHTML = icon('computer') + `<i class="cdot ${r.connected ? 'on' : ''}"></i>`;
      row.querySelector('b').textContent = h.name;
      row.querySelector('small').textContent = h.relay ? `Through the relay · ${hostStatus(h).toLowerCase()}` : `${h.base || location.host}${r.connected ? '' : ' · offline'}`;
      row.onclick = () => openComputer(h);
      list.appendChild(row);
    }
    const add = document.createElement('div'); add.className = 'opt-row';
    add.innerHTML = `<span class="ico">${icon('plus')}</span><div class="main"><b>Add a computer</b><small>Sign in with GitHub, or pair one on the same network</small></div>`;
    add.onclick = () => { closeSheet(); S.addMode = true; show('setup'); };
    list.appendChild(add);
  });
}

/** Settings: the GitHub account this phone is signed in with, and which relay it uses. */
function renderAccountSection(b) {
  // Pages without WebCrypto (plain http on the LAN) can't use the relay at all.
  if (!Relay.signedIn && !(E2E && E2E.available())) return;
  const h4 = document.createElement('h4'); h4.textContent = 'Account'; b.appendChild(h4);
  const list = document.createElement('div'); list.className = 'opt-list'; b.appendChild(list);
  const row = (ico, label, small, fn, cls = '') => {
    const r = document.createElement('div'); r.className = 'opt-row ' + cls;
    r.innerHTML = `<span class="ico"></span><div class="main"><b></b><small></small></div>`;
    if (ico) r.querySelector('.ico').innerHTML = icon(ico);
    r.querySelector('b').textContent = label; r.querySelector('small').textContent = small || '';
    if (fn) r.onclick = fn; else r.classList.add('static');
    list.appendChild(r); return r;
  };
  if (Relay.signedIn) {
    const a = Relay.state.account;
    const r = row(null, a.name || (a.login ? '@' + a.login : 'Signed in'), `${a.login ? '@' + a.login + ' · ' : ''}signed in with GitHub`);
    const ico = r.querySelector('.ico'); ico.classList.add('avatar');
    const initials = () => { ico.textContent = (a.name || a.login || '?').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 2).toUpperCase() || '?'; };
    if (a.avatar) {
      const img = document.createElement('img');
      img.alt = ''; img.referrerPolicy = 'no-referrer'; img.decoding = 'async';
      img.onerror = () => { img.remove(); initials(); };   // offline or blocked by the page's CSP
      img.src = a.avatar;                                    // validated: https://avatars.githubusercontent.com only
      ico.appendChild(img);
    } else initials();
    row('logout', 'Sign out', 'Removes this phone from your account and forgets its keys', async () => {
      if (!confirm('Sign out of GitHub on this phone? Each computer will ask you to approve it again next time.')) return;
      closeSheet();
      await relaySignOut();
      toast('Signed out');
    }, 'danger');
  } else if (canRelaySignIn()) {
    row('github', 'Sign in with GitHub', 'Reach your computers from anywhere, end-to-end encrypted', () => { closeSheet(); relaySignIn(); });
  }
  const cur = Relay.signedIn ? Relay.state.url : relayUrl();
  row('globe', 'Relay server', cur ? cur.replace(/^https:\/\//, '') : 'Not set', openRelaySheet);
}

function openRelaySheet() {
  openSheet(b => {
    b.innerHTML = `<h2>Relay server</h2><p class="sub">The server that forwards encrypted messages between this phone and your computers. It can't read them.</p>
      <label class="field"><span>Relay address</span><input id="relay-url" class="relay-url" type="url" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="300" placeholder="https://relay.example.com"></label>
      <p class="err" id="relay-err"></p>
      <div class="actions"><button class="btn soft" id="relay-reset">Use default</button><button class="btn primary" id="relay-save">Save</button></div>`;
    const inp = b.querySelector('#relay-url'), err = b.querySelector('#relay-err');
    inp.value = Relay.signedIn ? Relay.state.url : (relayUrl() || '');
    b.querySelector('#relay-reset').hidden = !RELAY_DEFAULT || !store.get('cr.relayCustom');
    const apply = async value => {
      const cur = Relay.signedIn ? Relay.state.url : relayUrl();
      if (value === cur) { closeSheet(); return; }
      if (Relay.signedIn) {
        if (!confirm('Changing the relay signs this phone out. Continue?')) return;
        await relaySignOut({ quiet: true });
      }
      if (value && value !== RELAY_DEFAULT) store.set('cr.relayCustom', value); else store.del('cr.relayCustom');
      closeSheet();
      toast(value ? 'Relay saved' : 'Relay cleared');
      if (!hasAny()) show('setup'); else if (S.view === 'home') renderHome();
    };
    b.querySelector('#relay-save').onclick = () => {
      const raw = inp.value.trim();
      const v = raw ? normalizeRelayUrl(raw) : null;
      if (raw && !v) { err.textContent = 'Use an https:// address without anything after a ? or #.'; return; }
      apply(v || RELAY_DEFAULT || null);
    };
    b.querySelector('#relay-reset').onclick = () => apply(RELAY_DEFAULT);
    setTimeout(() => inp.focus(), 50);
  });
}

async function openComputer(h) {
  if (h.relay) return openRelayComputer(h);
  const r = rt(h.id);
  let devs = { devices: [], me: null };
  try { devs = await hostApi(h, 'GET', '/api/devices'); } catch { /* offline */ }
  openSheet(b => {
    const st = r.state || {};
    const item = sheetList(b, h.name, h.base || location.host);
    if (st.hooks === 'current') {
      item('away', 'Away mode for terminal sessions', st.away ? 'On: terminal sessions wait for your phone' : 'Off', async () => { try { await hostApi(h, 'POST', '/api/away', { on: !st.away }); closeSheet(); } catch (e) { toast(e.message, 'error'); } });
    }
    item('refresh', 'Reconnect', r.connected ? 'Connected' : 'Offline', () => { connectHost(h); closeSheet(); });
    item('trash', 'Remove this computer', 'Revokes this phone on it and forgets it here', async () => {
      if (!confirm(`Remove ${h.name}?`)) return;
      try { if (devs.me) await hostApi(h, 'DELETE', `/api/devices/${devs.me}`); } catch { /* offline: forget locally */ }
      closeSheet(); removeHost(h.id);
    }, 'danger');
    const h4 = document.createElement('h4'); h4.textContent = 'Phones paired with this computer'; b.appendChild(h4);
    const list = document.createElement('div'); list.className = 'opt-list'; b.appendChild(list);
    for (const d of devs.devices) {
      const row = document.createElement('div'); row.className = 'opt-row';
      row.innerHTML = `<span class="ico">${icon('phone')}</span><div class="main"><b></b><small></small></div><button class="link">Revoke</button>`;
      row.querySelector('b').textContent = d.name + (d.id === devs.me ? ' (this phone)' : '');
      row.querySelector('small').textContent = `Last seen ${d.lastSeen ? ago(d.lastSeen) + ' ago' : 'never'}${d.lastIp ? ' · ' + d.lastIp : ''}`;
      row.querySelector('button').onclick = async () => {
        if (!confirm(`Revoke ${d.name}?`)) return;
        try { await hostApi(h, 'DELETE', `/api/devices/${d.id}`); if (d.id === devs.me) removeHost(h.id); else openComputer(h); } catch (e) { toast(e.message, 'error'); }
      };
      list.appendChild(row);
    }
    if (!devs.devices.length) { const e = document.createElement('div'); e.className = 'opt-row'; e.innerHTML = '<div class="main"><small>Not reachable right now</small></div>'; list.appendChild(e); }
  });
}

/** A computer reached through the relay: its link status, safety code, and account-level removal. */
function openRelayComputer(h) {
  const r = rt(h.id);
  const c = Relay.channels.get(h.relay.deviceId);
  const status = (c && c.status) || 'offline';
  openSheet(b => {
    const st = r.state || {};
    const item = sheetList(b, h.name, `Through the relay · ${RELAY_STATUS[status].toLowerCase()}`);
    if (status === 'pending' && c.code) {
      const code = document.createElement('div'); code.className = 'safety'; code.textContent = c.code;
      b.querySelector('.sub').after(code);
      item('shield', 'Approve this phone in VS Code', `Allow it on ${h.name} only if it shows the same code`);
    } else if (status === 'approved') {
      item('shield', 'End-to-end encrypted', 'This computer approved this phone; its key is pinned');
    } else if (status !== 'offline' && status !== 'connecting') {
      item('alert', RELAY_STATUS[status], relayBlocked(h, c));
    }
    if (status === 'approved' && st.hooks === 'current') {
      item('away', 'Away mode for terminal sessions', st.away ? 'On: terminal sessions wait for your phone' : 'Off', async () => { try { await hostApi(h, 'POST', '/api/away', { on: !st.away }); closeSheet(); } catch (e) { toast(e.message, 'error'); } });
    }
    if (status !== 'key-changed') item('refresh', 'Reconnect', 'Start a fresh encrypted session', () => { connectHost(h); closeSheet(); });
    item('trash', 'Remove from your account', 'Signs this computer out of the relay; it can sign in again in VS Code', async () => {
      if (!confirm(`Remove ${h.name} from your Tetherline account? It will need to sign in again in VS Code.`)) return;
      const s = Relay.state; if (!s) return;
      try {
        const res = await fetch(`${s.url}/api/devices/${encodeURIComponent(h.relay.deviceId)}`, { method: 'DELETE', headers: { Authorization: 'Bearer ' + s.token }, cache: 'no-store', credentials: 'omit' });
        if (res.status === 401) { closeSheet(); relaySignOut({ remote: false, msg: 'Your Tetherline sign-in ended. Sign in with GitHub again.' }); return; }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        closeSheet(); toast(`Removed ${h.name}`);
      } catch (e) { toast(`Couldn't remove ${h.name}: ${e.message}`, 'error'); }
    }, 'danger');
  });
}

// openNewSheet lives in features.js.

// ================================================================== voice
let voiceTarget = null, rec = null, voiceBtn = null;
function startVoice(target, btn) {
  voiceTarget = target; voiceBtn = btn;
  if (NATIVE && NATIVE.startVoice) { NATIVE.startVoice(); return; }
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { toast('Use the mic on your keyboard, or the Android app for built-in voice (browsers only allow speech on HTTPS).', 'error'); target.focus(); return; }
  if (rec) { rec.stop(); return; }
  rec = new SR(); rec.lang = navigator.language || 'en-US'; rec.interimResults = true;
  const before = target.value ? target.value.replace(/\s*$/, ' ') : '';
  btn.classList.add('on');
  rec.onresult = ev => { let t = ''; for (const r of ev.results) t += r[0].transcript; target.value = before + t; autosize(target); updateSendButton(); };
  rec.onend = () => { btn.classList.remove('on'); rec = null; };
  rec.onerror = ev => toast('Voice: ' + ev.error, 'error');
  rec.start();
}
window.onNativeVoice = text => {
  const t = voiceTarget || $('#input');
  t.value = (t.value ? t.value.replace(/\s*$/, ' ') : '') + text;
  if (t.id === 'input') { autosize(t); updateSendButton(); }
  t.focus();
};
window.onNativeVoiceState = on => { if (voiceBtn) voiceBtn.classList.toggle('on', !!on); };

// ================================================================== markdown (small and safe)
/**
 * Session titles without the IDE context VS Code puts before a prompt (<ide_opened_file>…, <ide_selection>…)
 * or reminders. Older bridges send them raw, so the app cleans them too.
 */
function cleanTitle(t) {
  const out = String(t || '')
    .replace(/<(ide_[\w-]+|system-reminder|local-command-[\w-]+|command-[\w-]+)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/g, ' ')
    .replace(/<\/?[a-z][\w-]*[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return out || null;
}
function cleanTitles(list) { for (const x of list || []) if (x && x.title) x.title = cleanTitle(x.title); return list || []; }
const PREVIEW_EXT = /\.(html?|svg|md|markdown|png|jpe?g|gif|webp)$/i;
const PREVIEW_PATH = /^(?:\.{0,2}\/)?[\w][\w.\/-]{0,200}\.(html?|svg|md|markdown|png|jpe?g|gif|webp)$/i;
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
/** Trailing punctuation isn't part of a URL; a ")" is only when the URL opened one (wiki/Mercury_(planet)). */
function trimUrl(u) {
  for (;;) {
    const m = /(?:[.,;:!?\]]|&amp;|\))$/.exec(u);
    if (!m) return u;
    if (m[0] === ')' && (u.match(/\(/g) || []).length >= (u.match(/\)/g) || []).length) return u;
    u = u.slice(0, -m[0].length);
  }
}
/**
 * Inline markdown on ALREADY-ESCAPED text. Every piece of HTML it makes (code, links, file links) is
 * parked behind a placeholder before the next rule runs, so no rule can ever match inside the
 * attributes another rule wrote. That is what keeps text from Claude or a tool from breaking out
 * of an attribute (an injected onclick).
 */
function inline(s) {
  const toks = [];
  const park = html => { toks.push(html); return `\u0000${toks.length - 1}\u0000`; };
  // A file name Claude mentions (`out/report.html`) opens a preview when tapped.
  s = s.replace(/`([^`]+)`/g, (_, c) => park(PREVIEW_PATH.test(c) ? `<code class="pv-path" data-path="${c}">${c}</code>` : `<code>${c}</code>`));
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s"\u0000]+)\)/g, (_, t, u) => park(`<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`))
    .replace(/\[([^\]]+)\]\(((?:\/|~\/|\.\.?\/)?[\w.~\/-][^)\s"\u0000]*)\)/g, (m, t, p) => {
      // Local file links: tappable only when the app can preview them.
      const can = PREVIEW_EXT.test(p) && !p.startsWith('~');
      return park(can ? `<span class="flink" title="${p}" data-path="${p}">${t}</span>` : `<span class="flink-x" title="${p}">${t}</span>`);
    })
    .replace(/(^|[\s(])(https?:\/\/[^\s<\u0000]+)/g, (_, pre, u0) => { const u = trimUrl(u0); return pre + park(`<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`) + u0.slice(u.length); });
  s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/__([^_]+)__/g, '<b>$1</b>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*/g, '$1<i>$2</i>').replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, '$1<i>$2</i>')
    .replace(/~~([^~]+)~~/g, '<s>$1</s>');
  for (let i = 0; i < 4 && s.includes('\u0000'); i++) s = s.replace(/\u0000(\d+)\u0000/g, (_, n) => toks[n]);
  return s;
}
function unesc(s) { return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&'); }
function md(src) {
  const lines = esc(src || '').split('\n');
  let html = '', i = 0;
  const listRe = /^(\s*)([-*+]|\d+[.)]) (.*)$/;
  function list(indent) {
    const first = lines[i].match(listRe);
    const ordered = /\d/.test(first[2]);
    const start = ordered ? parseInt(first[2], 10) : 1;
    let out = ordered ? `<ol${start !== 1 ? ` start="${start}"` : ''}>` : '<ul>';
    while (i < lines.length) {
      const m = lines[i].match(listRe);
      if (!m) {
        // continuation line of the previous item
        if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && !listRe.test(lines[i])) { out = out.replace(/<\/li>$/, ' ' + inline(lines[i].trim()) + '</li>'); i++; continue; }
        break;
      }
      const ind = m[1].length;
      if (ind < indent) break;
      if (ind > indent) { out = out.replace(/<\/li>$/, '') + list(ind) + '</li>'; continue; }
      let t = m[3];
      let cls = '';
      const task = t.match(/^\[( |x|X)\] (.*)$/);
      if (task) { cls = ' class="task"'; t = `<span class="cb ${task[1].trim() ? 'on' : ''}"></span>${inline(task[2])}`; } else t = inline(t);
      out += `<li${cls}>${t}</li>`;
      i++;
    }
    return out + (ordered ? '</ol>' : '</ul>');
  }
  while (i < lines.length) {
    const l = lines[i];
    const fence = l.match(/^\s*```\s*([\w+#.-]*)/);
    if (fence) {
      const lang = fence[1]; const buf = []; i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      html += codeHtml(unesc(buf.join('\n')), lang);
      continue;
    }
    if (/^#{1,6} /.test(l)) { const n = l.match(/^#+/)[0].length; const tagN = Math.min(n + 1, 5); html += `<h${tagN}>${inline(l.replace(/^#+ /, ''))}</h${tagN}>`; i++; continue; }
    if (/^&gt; ?/.test(l)) { const buf = []; while (i < lines.length && /^&gt; ?/.test(lines[i])) buf.push(lines[i++].replace(/^&gt; ?/, '')); html += `<blockquote>${md(buf.join('\n').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'"))}</blockquote>`; continue; }
    if (listRe.test(l)) { html += list(l.match(listRe)[1].length); continue; }
    if (/^\s*\|.*\|\s*$/.test(l)) {
      const rows = []; while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(lines[i++]);
      const sepIdx = rows.findIndex(r => /^\s*\|(\s*:?-{2,}:?\s*\|)+\s*$/.test(r));
      const aligns = sepIdx >= 0 ? rows[sepIdx].trim().replace(/^\||\|$/g, '').split('|').map(c => { c = c.trim(); return c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''; }) : [];
      const body = rows.filter((_, k) => k !== sepIdx);
      const cells = r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => inline(c.trim()));
      html += '<div class="tbl"><table>' + body.map((r, k) => `<tr>${cells(r).map((c, j) => { const a = aligns[j] ? ` style="text-align:${aligns[j]}"` : ''; return k === 0 && sepIdx === 1 ? `<th${a}>${c}</th>` : `<td${a}>${c}</td>`; }).join('')}</tr>`).join('') + '</table></div>';
      continue;
    }
    if (/^\s*(---|\*\*\*|___)\s*$/.test(l)) { html += '<hr>'; i++; continue; }
    if (!l.trim()) { i++; continue; }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(\s*```|#{1,6} |\s*([-*+]|\d+[.)]) |\s*\||&gt; |\s*(---|\*\*\*|___)\s*$)/.test(lines[i])) para.push(lines[i++]);
    html += `<p>${inline(para.join('<br>'))}</p>`;
  }
  return html;
}
// Copy, wrap, fold and split buttons are handled in render.js.

// ================================================================== toasts
function toast(text, level = 'info') {
  const el = document.createElement('div'); el.className = 'toast ' + level; el.textContent = text;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), level === 'error' ? 6000 : 3000);
  el.onclick = () => el.remove();
}

// ================================================================== wiring
/** `quiet`: a repaint from relay status changes; keep focus and any error text. */
function renderSetup(quiet) {
  const signedIn = Relay.signedIn;
  const gh = !signedIn && canRelaySignIn();
  $('#gh-wrap').hidden = !gh;
  $('#gh-note').hidden = !signedIn;
  if (signedIn) {
    const login = Relay.state.account.login;
    $('#gh-note').textContent = `Signed in${login ? ' as @' + login : ''}. To add a computer from anywhere, sign in to Tetherline in VS Code with the same GitHub account. Or pair one on this network:`;
  }
  // GitHub first when it's available; the code form is the secondary path.
  const showForm = !gh || !!S.showPairForm;
  $('#pair-form').hidden = !showForm;
  $('#pair-toggle').hidden = showForm;
  const needAddr = S.addMode || !SAME_ORIGIN || (HOSTS.some(h => h.base === '') && S.addMode);
  $('#pair-addr').hidden = !needAddr;
  $('#pair-cancel').hidden = !hasAny();
  if (quiet) return;
  if (needAddr && !$('#pair-addr').value) $('#pair-addr').value = store.get('cr.lastAddr') || '';
  $('#pair-err').textContent = ''; $('#gh-err').textContent = '';
  if (showForm) setTimeout(() => (needAddr && !$('#pair-addr').value ? $('#pair-addr') : $('#pair-code')).focus(), 50);
}

/** Keeps the code field as "XXXX-XXXX": Crockford characters only, uppercase, caret kept in place. */
function formatCodeInput(el) {
  const pos = el.selectionStart == null ? el.value.length : el.selectionStart;
  const before = codeChars(el.value.slice(0, pos)).length;
  const clean = codeChars(el.value).slice(0, 8);
  const out = clean.length > 4 ? clean.slice(0, 4) + '-' + clean.slice(4) : clean;
  if (out === el.value) return;
  el.value = out;
  const p = Math.min(before, clean.length);
  const caret = p > 4 ? p + 1 : p;
  try { el.setSelectionRange(caret, caret); } catch { /* not focused */ }
}

function init() {
  document.querySelectorAll('[data-icon]').forEach(el => { el.innerHTML = icon(el.dataset.icon) + el.innerHTML; });
  if (location.protocol === 'https:' && !SAME_ORIGIN) $('#pair-addr').placeholder = 'HTTPS address, e.g. https://pc.tailnet.ts.net';
  const code = $('#pair-code');
  code.addEventListener('input', () => { formatCodeInput(code); $('#pair-err').textContent = ''; });
  const doPair = async () => {
    const d = normCode(code.value);
    const useAddr = !$('#pair-addr').hidden;
    const base = useAddr ? normalizeBase($('#pair-addr').value) : '';
    if (useAddr && !base) { $('#pair-err').textContent = 'Enter the computer address shown in VS Code.'; return; }
    if (!CODE_RE.test(d)) { $('#pair-err').textContent = 'Enter the 8-character code from VS Code (letters and numbers, like K7QF-9XWM).'; return; }
    if (base && location.protocol === 'https:' && base.startsWith('http:')) {
      // Browsers block http:// requests from an https:// page (mixed content).
      $('#pair-err').textContent = 'This web app is served over HTTPS, so it can only reach computers over HTTPS (for example with tailscale serve). Or open the http:// address directly.';
      return;
    }
    $('#pair-btn').disabled = true;
    try {
      if (useAddr) store.set('cr.lastAddr', $('#pair-addr').value.trim());
      const h = await pairHost(base, d);
      code.value = ''; S.addMode = false;
      toast(`Paired with ${h.name}`);
      show('home');
    } catch (e) { $('#pair-err').textContent = e.message; }
    finally { $('#pair-btn').disabled = false; }
  };
  $('#pair-btn').onclick = doPair;
  $('#pair-cancel').onclick = () => { S.addMode = false; S.showPairForm = false; show('home'); };
  $('#gh-btn').onclick = relaySignIn;
  $('#pair-toggle').onclick = () => { S.showPairForm = true; renderSetup(); };
  code.addEventListener('keydown', e => { if (e.key === 'Enter') doPair(); });

  $('#settings-btn').onclick = openSettings;
  $('#comp-btn').onclick = openComputerPicker;
  document.documentElement.classList.toggle('wide', WIDE.matches);
  WIDE.addEventListener && WIDE.addEventListener('change', applyWide);
  S.srcTab = store.get('cr.srcTab') || 'all';
  setTimeout(checkUpdates, 3000);
  setTimeout(refreshPush, 5000);
  $('#home-q').addEventListener('input', () => renderHome());
  $('#new-btn').onclick = () => { if (!HOSTS.length) { S.addMode = hasAny(); return show('setup'); } openNewSheet(); };
  $('#back').onclick = () => show('home');
  $('#agents-btn').onclick = () => openAgentMap();
  $('#s-menu').onclick = openSessionMenu;
  $('#mode-btn').onclick = openModeSheet;
  $('#model-btn').onclick = openModelSheet;
  $('#cmd-btn').onclick = async () => { if (!S.controls || !S.controls.commands) { if (!(await ensureRunning('use slash commands'))) return; await refreshControls(); } const ta = $('#input'); if (!ta.value.startsWith('/')) ta.value = '/'; ta.focus(); updatePalette(); };
  $('#attach-btn').onclick = () => openSheet(b => {
    const item = sheetList(b, 'Add to message', '');
    item('camera', 'Take a photo', 'Use the camera', () => { closeSheet(); $('#cam').click(); });
    item('image', 'Choose photos', 'From your gallery', () => { closeSheet(); $('#file').click(); });
    item('message', 'Ask on the side', 'A quick question that doesn\'t interrupt Claude', () => askSide($('#input').value.trim()));
    item('history', 'Rewind files', 'Undo Claude\'s edits back to one of your messages', openRewindPicker);
  });
  $('#file').onchange = e => { addImages(e.target.files); e.target.value = ''; };
  $('#cam').onchange = e => { addImages(e.target.files); e.target.value = ''; };
  $('#mic').onclick = () => startVoice($('#input'), $('#mic'));
  $('#esc').onclick = interrupt;
  $('#send').onclick = () => { if ($('#send').classList.contains('stop')) interrupt(); else sendMessage(); };
  const ta = $('#input');
  ta.addEventListener('input', () => { autosize(ta); updateSendButton(); updatePalette(); });
  ta.addEventListener('paste', e => { const files = [...((e.clipboardData && e.clipboardData.files) || [])].filter(f => f.type.startsWith('image/')); if (files.length) { e.preventDefault(); addImages(files); } });
  ta.addEventListener('keydown', e => {
    const pal = $('#palette');
    if (!pal.hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); palIndex = Math.max(0, palIndex + (e.key === 'ArrowDown' ? 1 : -1)); updatePalette(); return; }
    if (!pal.hidden && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey))) { const sel = pal.querySelector('.pal-item.sel'); if (sel && sel.onclick) { e.preventDefault(); sel.onclick(); return; } }
    if (e.key === 'Escape') hidePalette();
    // Enter sends on desktop keyboards; on phones Enter is a newline and the arrow sends.
    if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) { e.preventDefault(); sendMessage(); }
  });
  $('#release').onclick = () => { const p = allPending().find(x => x.hostId === S.hostId && x.sessionId === S.sid && x.kind === 'waiting'); if (p) api('POST', `/api/pending/${p.id}`, { action: 'release' }).catch(e => toast(e.message, 'error')); };
  $('#sheet').onclick = e => { if (e.target.id === 'sheet') closeSheet(); };
  window.onNativeBack = () => {
    if (!$('#sheet').hidden) { closeSheet(); return true; }
    if (S.subView) { S.subView(); return true; }
    if (!$('#palette').hidden) { hidePalette(); return true; }
    if (S.view === 'session') { show('home'); return true; }
    if (S.view === 'setup' && S.showPairForm && canRelaySignIn() && !Relay.signedIn) { S.showPairForm = false; renderSetup(); return true; }
    if (S.view === 'setup' && hasAny()) { S.addMode = false; show('home'); return true; }
    return false;
  };
  if (window.matchMedia) matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyTheme);
  setInterval(() => { if (S.view === 'home') renderHome(); }, 30000);
  setInterval(() => { if (S.view === 'home') loadRecent(); }, 120000);
  if (!NATIVE && 'Notification' in window && window.isSecureContext && Notification.permission === 'default') document.addEventListener('click', () => Notification.requestPermission().catch(() => {}), { once: true });
  boot();
}

async function boot() {
  if (PENDING_LOGIN) {
    const f = PENDING_LOGIN; PENDING_LOGIN = null;
    if (!(await completeRelayLogin(f)) && !hasAny()) return;   // the setup screen shows why
  }
  if (Relay.signedIn) await Relay.start();
  if (PENDING_PAIR) {
    const c = PENDING_PAIR; PENDING_PAIR = null;
    try { await pairHost('', c); }
    catch (e) { if (!hasAny()) { show('setup'); $('#pair-err').textContent = e.message; return; } toast(e.message, 'error'); }
  }
  const linkPair = PENDING_ADD; PENDING_ADD = null;
  if (NATIVE && NATIVE.setHasHosts) NATIVE.setHasHosts(hasAny());
  if (PENDING_ERR && !hasAny()) { S.showPairForm = true; show('setup'); $('#pair-err').textContent = PENDING_ERR; return; }
  if (PENDING_ERR) toast(PENDING_ERR, 'error');
  if (!hasAny()) { if (linkPair) prefillPair(linkPair.base, linkPair.code); else show('setup'); return; }
  for (const h of HOSTS) if (!(RT.get(h.id) || {}).es) connectHost(h);
  if (linkPair) { prefillPair(linkPair.base, linkPair.code); return; }
  show('home');
}
new MutationObserver(() => tintRows($('#sheet-body'))).observe($('#sheet-body'), { childList: true, subtree: true });
init();

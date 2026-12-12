#!/usr/bin/env bash
# Builds the standalone web app (the same UI the bridge serves) into dist/web for static hosting
# such as GitHub Pages. The hosted copy treats every computer as remote and needs HTTPS bridges
# (for example `tailscale serve`), because browsers block http:// calls from an https:// page.
#
# RELAY_URL=https://relay.example.com scripts/build-web.sh
#   also bakes in a Tetherline relay, which turns on "Sign in with GitHub" (docs/relay-protocol.md).
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=dist/web
RELAY="${RELAY_URL:-}"
if [ -n "$RELAY" ]; then
  # https only, nothing after the path: it ends up in a page attribute and in every sign-in.
  [[ "$RELAY" =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~/-]*)?$ ]] || { echo "RELAY_URL must be a plain https:// URL" >&2; exit 1; }
  RELAY="${RELAY%/}"
fi
rm -rf "$OUT" && mkdir -p "$OUT"
cp extension/web/* "$OUT/"
# img-src allows GitHub avatars (the signed-in account in Settings); connect-src reaches bridges and the relay.
CSP="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://avatars.githubusercontent.com; connect-src https: wss:; object-src 'none'; base-uri 'none'; form-action 'none'"
python3 - "$OUT/index.html" "$CSP" "$RELAY" <<'PY'
import sys, html
f, csp, relay = sys.argv[1], sys.argv[2], sys.argv[3]
s = open(f).read()
assert '"' not in csp
tag = f'<meta name="tetherline-hosted" content="1">\n<meta http-equiv="Content-Security-Policy" content="{html.escape(csp, quote=False)}">\n'
if relay:
    tag += f'<meta name="tetherline-relay" content="{html.escape(relay, quote=True)}">\n'
anchor = '<meta charset="utf-8">\n'
assert anchor in s, 'index.html changed: no charset meta to anchor on'
s = s.replace(anchor, anchor + tag, 1)
open(f, 'w').write(s)
PY
touch "$OUT/.nojekyll"
echo "built $OUT${RELAY:+ (relay: $RELAY)}"

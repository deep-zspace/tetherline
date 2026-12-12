#!/usr/bin/env bash
# Builds the standalone web app (the same UI the bridge serves) into dist/web for static hosting
# such as GitHub Pages. The hosted copy treats every computer as remote and needs HTTPS bridges
# (for example `tailscale serve`), because browsers block http:// calls from an https:// page.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=dist/web
rm -rf "$OUT" && mkdir -p "$OUT"
cp extension/web/* "$OUT/"
CSP="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src https: wss:; object-src 'none'; base-uri 'none'; form-action 'none'"
python3 - "$OUT/index.html" "$CSP" <<'PY'
import sys
f, csp = sys.argv[1], sys.argv[2]
s = open(f).read()
tag = f'<meta name="tetherline-hosted" content="1">\n<meta http-equiv="Content-Security-Policy" content="{csp}">\n'
s = s.replace('<meta charset="utf-8">\n', '<meta charset="utf-8">\n' + tag, 1)
open(f, 'w').write(s)
PY
touch "$OUT/.nojekyll"
echo "built $OUT"

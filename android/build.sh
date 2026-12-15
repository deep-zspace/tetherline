#!/usr/bin/env bash
# Builds Tetherline.apk with the Android SDK command-line tools only (no Gradle).
# Needs: JDK 17+, Android SDK with build-tools and an android-35 (or newer) platform.
set -euo pipefail
cd "$(dirname "$0")"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
BT="$SDK/build-tools/$(ls "$SDK/build-tools" | sort -V | grep -E '^3[5-9]' | head -1)"
PLAT="$SDK/platforms/$(ls "$SDK/platforms" | sort -V | grep -E 'android-3[5-9]' | head -1)/android.jar"
[ -x "$BT/aapt2" ] || { echo "build-tools 35+ not found in $SDK"; exit 1; }
[ -f "$PLAT" ] || { echo "android-35+ platform not found in $SDK"; exit 1; }
VER=$(python3 -c 'import json;print(json.load(open("../extension/package.json"))["version"])')
CODE=$(python3 -c 'import sys;a,b,c=(sys.argv[1].split("-")[0].split(".")+["0","0"])[:3];print(int(a)*10000+int(b)*100+int(c))' "$VER")
echo "build-tools: $BT"; echo "platform:    $PLAT"; echo "version:     $VER ($CODE)"

rm -rf build && mkdir -p build/gen build/classes build/dex
# The app UI is the same code the bridge serves; bundle it so one app can drive many computers.
rm -rf assets/app && mkdir -p assets/app && cp ../extension/web/* assets/app/
# The same content security policy the bridge and the hosted app use, for the bundled file:// page:
# scripts only from the app itself, so text from Claude or a tool can never run as code.
# connect-src stays open to http(s)/ws(s): paired computers and the relay.
CSP="default-src 'self' file:; script-src 'self' file:; style-src 'self' file: 'unsafe-inline'; img-src 'self' file: data: blob: https://avatars.githubusercontent.com; font-src 'self' file: data:; media-src 'self' file: data: blob:; connect-src http: https: ws: wss:; frame-src 'self' file:; object-src 'none'; base-uri 'none'; form-action 'none'"
python3 - assets/app/index.html "$CSP" <<'PY'
import sys, html
f, csp = sys.argv[1], sys.argv[2]
s = open(f).read()
anchor = '<meta charset="utf-8">\n'
assert anchor in s and '"' not in csp, 'index.html changed: no charset meta to anchor on'
s = s.replace(anchor, anchor + f'<meta http-equiv="Content-Security-Policy" content="{html.escape(csp, quote=False)}">\n', 1)
open(f, 'w').write(s)
PY
# RELAY_URL=https://relay.example.com bakes in a default relay, which turns on "Sign in with GitHub".
# The app's file:// page has its own storage, so without it users enter a relay in its Settings.
if [ -n "${RELAY_URL:-}" ]; then
  [[ "$RELAY_URL" =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~/-]*)?$ ]] || { echo "RELAY_URL must be a plain https:// URL" >&2; exit 1; }
  python3 - assets/app/index.html "${RELAY_URL%/}" <<'PY'
import sys, html
f, relay = sys.argv[1], sys.argv[2]
s = open(f).read()
anchor = '<meta charset="utf-8">\n'
assert anchor in s, 'index.html changed: no charset meta to anchor on'
s = s.replace(anchor, anchor + f'<meta name="tetherline-relay" content="{html.escape(relay, quote=True)}">\n', 1)
open(f, 'w').write(s)
PY
  echo "relay:       ${RELAY_URL%/}"
fi
"$BT/aapt2" compile --dir res -o build/res.zip
"$BT/aapt2" link -I "$PLAT" --manifest AndroidManifest.xml -A assets --java build/gen \
  --min-sdk-version 26 --target-sdk-version 35 --version-code "$CODE" --version-name "$VER" \
  -o build/base.apk build/res.zip
javac -nowarn -Xlint:-options --release 11 -cp "$PLAT" -d build/classes $(find build/gen src -name '*.java') 2>&1 | grep -v '^Note:' || true
[ -n "$(find build/classes -name 'MainActivity.class')" ] || { echo "javac failed"; exit 1; }
"$BT/d8" --lib "$PLAT" --min-api 26 --release --output build/dex $(find build/classes -name '*.class')
cp build/base.apk build/unsigned.apk
(cd build/dex && zip -q -j ../unsigned.apk classes.dex)
"$BT/zipalign" -f -p 4 build/unsigned.apk build/aligned.apk

# Release builds: KEYSTORE=/path/release.jks KS_PASS=... KS_ALIAS=... (CI passes these from repo secrets).
# Without them the APK is signed with the local debug key, which is fine for installing on your own phone.
KS="${KEYSTORE:-$HOME/.android/debug.keystore}"
if [ ! -f "$KS" ]; then
  mkdir -p "$(dirname "$KS")"
  keytool -genkeypair -keystore "$KS" -storepass android -keypass android -alias androiddebugkey \
    -dname "CN=Android Debug,O=Android,C=US" -keyalg RSA -keysize 2048 -validity 10000 >/dev/null
fi
export KS_PASS_EFFECTIVE="${KS_PASS:-android}"
"$BT/apksigner" sign --ks "$KS" --ks-pass env:KS_PASS_EFFECTIVE ${KS_ALIAS:+--ks-key-alias "$KS_ALIAS"} --out Tetherline.apk build/aligned.apk
"$BT/apksigner" verify Tetherline.apk && ls -lh Tetherline.apk
echo "Install: adb install -r $(pwd)/Tetherline.apk"

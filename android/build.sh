#!/usr/bin/env bash
# Builds ClaudeRemote.apk with the Android SDK command-line tools only (no Gradle).
# Needs: JDK 17+, Android SDK with build-tools and an android-35 (or newer) platform.
set -euo pipefail
cd "$(dirname "$0")"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
BT="$SDK/build-tools/$(ls "$SDK/build-tools" | sort -V | grep -E '^3[5-9]' | head -1)"
PLAT="$SDK/platforms/$(ls "$SDK/platforms" | sort -V | grep -E 'android-3[5-9]' | head -1)/android.jar"
[ -x "$BT/aapt2" ] || { echo "build-tools 35+ not found in $SDK"; exit 1; }
[ -f "$PLAT" ] || { echo "android-35+ platform not found in $SDK"; exit 1; }
echo "build-tools: $BT"; echo "platform:    $PLAT"

rm -rf build && mkdir -p build/gen build/classes build/dex
# The app UI is the same code the bridge serves; bundle it so one app can drive many computers.
rm -rf assets/app && mkdir -p assets/app && cp ../extension/web/* assets/app/
"$BT/aapt2" compile --dir res -o build/res.zip
"$BT/aapt2" link -I "$PLAT" --manifest AndroidManifest.xml -A assets --java build/gen \
  --min-sdk-version 26 --target-sdk-version 35 --version-code 3 --version-name 0.3.0 \
  -o build/base.apk build/res.zip
javac -nowarn -Xlint:-options --release 11 -cp "$PLAT" -d build/classes $(find build/gen src -name '*.java') 2>&1 | grep -v '^Note:' || true
[ -n "$(find build/classes -name 'MainActivity.class')" ] || { echo "javac failed"; exit 1; }
"$BT/d8" --lib "$PLAT" --min-api 26 --release --output build/dex $(find build/classes -name '*.class')
cp build/base.apk build/unsigned.apk
(cd build/dex && zip -q -j ../unsigned.apk classes.dex)
"$BT/zipalign" -f -p 4 build/unsigned.apk build/aligned.apk

KS="${KEYSTORE:-$HOME/.android/debug.keystore}"
if [ ! -f "$KS" ]; then
  mkdir -p "$(dirname "$KS")"
  keytool -genkeypair -keystore "$KS" -storepass android -keypass android -alias androiddebugkey \
    -dname "CN=Android Debug,O=Android,C=US" -keyalg RSA -keysize 2048 -validity 10000 >/dev/null
fi
"$BT/apksigner" sign --ks "$KS" --ks-pass pass:${KS_PASS:-android} --out ClaudeRemote.apk build/aligned.apk
"$BT/apksigner" verify ClaudeRemote.apk && ls -lh ClaudeRemote.apk
echo "Install: adb install -r $(pwd)/ClaudeRemote.apk"

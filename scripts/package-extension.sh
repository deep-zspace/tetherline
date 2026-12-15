#!/usr/bin/env bash
# Packages the VS Code extension into dist/tetherline-<version>.vsix.
# Uses the official @vscode/vsce when Node/npx is available (CI, publishing); otherwise builds the
# same .vsix by hand, so you can package on a machine without Node.
set -euo pipefail
cd "$(dirname "$0")/.."
VER=$(python3 -c 'import json;print(json.load(open("extension/package.json"))["version"])')
PUB=$(python3 -c 'import json;print(json.load(open("extension/package.json"))["publisher"])')
mkdir -p dist
OUT="$(pwd)/dist/tetherline-$VER.vsix"
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/extension"
cp -r extension/package.json extension/extension.js extension/uninstall.js extension/bridge extension/web extension/media \
  extension/README.md extension/CHANGELOG.md "$TMP/extension/"
cp LICENSE "$TMP/extension/LICENSE.txt"; cp THIRD_PARTY_NOTICES.md "$TMP/extension/"
rm -f "$OUT"

if [ -z "${MANUAL:-}" ] && command -v npx >/dev/null 2>&1; then
  (cd "$TMP/extension" && npx --yes @vscode/vsce@3 package --no-dependencies --allow-missing-repository -o "$OUT")
  echo "$OUT"; exit 0
fi

cat > "$TMP/extension.vsixmanifest" <<XML
<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="tetherline" Version="$VER" Publisher="$PUB" />
    <DisplayName>Tetherline</DisplayName>
    <Description xml:space="preserve">Phone remote for Claude Code, live-synced with the VS Code panel. Not affiliated with Anthropic.</Description>
    <Tags>claude code,remote,phone,mobile,bedrock,android</Tags>
    <Categories>Other</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.85.0" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace" />
    </Properties>
    <Icon>extension/media/icon.png</Icon>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Changelog" Path="extension/CHANGELOG.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="extension/media/icon.png" Addressable="true" />
  </Assets>
</PackageManifest>
XML
cat > "$TMP/[Content_Types].xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json"/><Default Extension=".js" ContentType="application/javascript"/>
  <Default Extension=".vsixmanifest" ContentType="text/xml"/><Default Extension=".html" ContentType="text/html"/>
  <Default Extension=".css" ContentType="text/css"/><Default Extension=".svg" ContentType="image/svg+xml"/>
  <Default Extension=".png" ContentType="image/png"/><Default Extension=".md" ContentType="text/markdown"/>
  <Default Extension=".txt" ContentType="text/plain"/><Default Extension=".woff2" ContentType="font/woff2"/><Default Extension=".webmanifest" ContentType="application/manifest+json"/>
</Types>
XML
rm -f "$OUT"; (cd "$TMP" && zip -q -r -X "$OUT" "[Content_Types].xml" extension.vsixmanifest extension)
echo "$OUT"

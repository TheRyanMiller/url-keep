#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
archive="$PWD/dist/URLKeep.xcarchive"
mkdir -p dist
xcodebuild -project apps/ios/URLKeep.xcodeproj -scheme URLKeep \
  -destination 'generic/platform=iOS' -configuration Release \
  -archivePath "$archive" CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO archive

app="$archive/Products/Applications/URLKeep.app"
share="$app/PlugIns/Share.appex"
read_key() { plutil -extract "$2" raw "$1/Info.plist"; }
test "$(read_key "$app" UIBackgroundModes.0)" = audio
test "$(read_key "$share" CFBundleIdentifier)" = "$(read_key "$app" CFBundleIdentifier).Share"
test "$(read_key "$share" NSExtension.NSExtensionPointIdentifier)" = com.apple.share-services
test "$(read_key "$share" NSExtension.NSExtensionAttributes.NSExtensionJavaScriptPreprocessingFile)" = Capture
cmp packages/shared/Capture.js "$share/Capture.js"
cmp packages/shared/Capture.js "$app/Capture.js"
for key in CFBundleVersion CFBundleShortVersionString; do
  test "$(read_key "$app" "$key")" = "$(read_key "$share" "$key")"
done
for bundle in "$app" "$share"; do
  test -s "$bundle/url-keep-logo.png"
  lipo -verify_arch arm64 "$bundle/$(read_key "$bundle" CFBundleExecutable)"
done
echo "Verified unsigned iPhone archive and embedded Share extension"

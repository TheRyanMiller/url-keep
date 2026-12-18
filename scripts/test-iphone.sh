#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

# The default runs every test, including the local publishers and WebKit.
case "${1:-}" in
  --fast) shift; set -- -skip-testing:ShareTests/WebKitTests "$@" ;;
  --webkit) shift; set -- -only-testing:ShareTests/WebKitTests "$@" ;;
esac

device=${SIMULATOR_UDID:-}
if [[ -z "$device" ]]; then
  device=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
phones = [d for group in json.load(sys.stdin)["devices"].values() for d in group
          if "iPhone" in d.get("deviceTypeIdentifier", d["name"])]
if not phones:
    sys.exit("Install an iPhone simulator in Xcode to run the iPhone tests.")
print(next((d for d in phones if d["state"] == "Booted"), phones[0])["udid"])
')
fi

exec xcodebuild -project apps/ios/URLKeep.xcodeproj -scheme URLKeep \
  -destination "platform=iOS Simulator,id=$device" -parallel-testing-enabled NO "$@" test

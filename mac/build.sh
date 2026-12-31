#!/bin/zsh
# Builds "Agent Hub.app" and puts it in ~/Applications, or in the folder given: zsh mac/build.sh [folder]
set -euo pipefail
src=${0:A:h}
dest=${1:-$HOME/Applications}
id=com.andredutradev.agent-hub.app
target=$dest/Agent\ Hub.app

if [[ -e $target ]] && [[ $(plutil -extract CFBundleIdentifier raw "$target/Contents/Info.plist" 2>/dev/null) != $id ]]; then
  echo "Já existe outro app em $target; nada foi alterado." >&2
  exit 1
fi

mkdir -p "$dest"
tmp=$(mktemp -d "$dest/.agent-hub-build.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
app=$tmp/Agent\ Hub.app
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$tmp/AppIcon.iconset"

xcrun swiftc -swift-version 5 -target "$(uname -m)-apple-macos14.0" "$src"/{Link,Service,main}.swift -o "$app/Contents/MacOS/AgentHub" &
compile=$!

xcrun swift "$src/icon.swift" "$tmp/icon.png"
for s in 16 32 128 256 512; do
  sips -z $s $s "$tmp/icon.png" --out "$tmp/AppIcon.iconset/icon_${s}x${s}.png" >/dev/null
  sips -z $((s * 2)) $((s * 2)) "$tmp/icon.png" --out "$tmp/AppIcon.iconset/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$tmp/AppIcon.iconset" -o "$app/Contents/Resources/AppIcon.icns"

cp "$src/Info.plist" "$app/Contents/Info.plist"
plutil -replace CFBundleShortVersionString -string "$(plutil -extract version raw "$src/../package.json")" "$app/Contents/Info.plist"
wait $compile
codesign --force --sign - "$app" 2>/dev/null

rm -rf "$target"
mv "$app" "$target"
echo "$target"

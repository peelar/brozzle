#!/bin/sh
set -eu

bundle=dist/Brozzle-darwin-arm64
app="$bundle/Brozzle.app"
version=$(bun -e 'console.log((await import("./package.json")).default.version)')
out="dist/v$version"
asset=brozzle-macos-arm64.zip

cp ../LICENSE "$app/Contents/Resources/LICENSE.brozzle"
cp "$bundle/LICENSE" "$app/Contents/Resources/LICENSE.electron"
cp "$bundle/LICENSES.chromium.html" "$app/Contents/Resources/LICENSES.chromium.html"

codesign --force --sign - --timestamp=none "$app/Contents/Resources/studio/bin/brozzle-studio"
codesign --force --sign - --timestamp=none "$app/Contents/Resources/studio/solidcraft/solidcraft-cli"

codesign --force --sign - --timestamp=none "$app/Contents/Resources/studio/bin/swap"

# Sign the whole bundle ad hoc, keeping its symlinks.
codesign --force --deep --sign - --timestamp=none "$app"
codesign --verify --deep --strict "$app"
mkdir -p "$out"
rm -f "$out/$asset"
ditto -c -k --sequesterRsrc --keepParent "$app" "$out/$asset"
(cd "$out" && shasum -a 256 "$asset" > "$asset.sha256")
printf '%s\n' "$out/$asset" "$out/$asset.sha256"

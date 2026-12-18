#!/bin/sh
# Build the local server from a clean production install, outside Electron's app directory.
set -eu
cd "$(dirname "$0")"
test "$(uname -sm)" = "Darwin arm64" || { echo "Package on an Apple silicon Mac." >&2; exit 1; }
out=dist/studio
mkdir -p dist/cache
fetch() {
	if ! printf '%s  %s\n' "$2" "$1" | shasum -a 256 -c - >/dev/null 2>&1; then
		curl -fLsS --retry 3 "$3" -o "$1"
	fi
	printf '%s  %s\n' "$2" "$1" | shasum -a 256 -c -
}
node=node-v24.22.0-darwin-arm64
cad=solidcraft-cli-0.63.0-macos-aarch64
fetch "dist/cache/$node.tar.gz" 6a9724d9b50a5f22b4816cded441b5a8d9ddae546191a5e5b7efa5a5e2ee26d5 "https://nodejs.org/dist/v24.22.0/$node.tar.gz"
fetch "dist/cache/$cad.zip" 191e03544b96ff9bdd127057c7ad8fa6e1fe395c4f76c395fe4f392fe9fa5356 "https://github.com/tangency-labs/solidcraft/releases/download/v0.63.0/$cad.zip"
rm -rf "$out"
mkdir -p "$out/web" "$out/engines"
tar -xzf "dist/cache/$node.tar.gz" -C "$out" --strip-components=1 "$node/bin/node" "$node/LICENSE"
cp update.mjs "$out/"
xcrun clang -Os -arch arm64 -mmacosx-version-min=13.0 -Wall -Werror swap.c -o "$out/bin/swap"
mv "$out/LICENSE" "$out/LICENSE.node"
unzip -q "dist/cache/$cad.zip" -d "$out"
mv "$out/$cad" "$out/solidcraft"
cp ../package.json ../package-lock.json "$out/"
npm ci --prefix "$out" --omit=dev --ignore-scripts --no-bin-links --no-audit --no-fund
cp -R ../src ../scripts "$out/"
cp brozzle "$out/bin/brozzle"
cp -R ../web/dist "$out/web/"
for engine in solidcraft slicer cad speech; do
	test -s "../engines/$engine/pin.json" || { echo "Install the $engine engine before packaging." >&2; exit 1; }
	cp -R "../engines/$engine" "$out/engines/"
done

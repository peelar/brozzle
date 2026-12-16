#!/bin/sh
# Installs the latest Brozzle for Mac:
#   curl -fsSL https://raw.githubusercontent.com/peelar/brozzle/main/desktop/install.sh | sh
# curl leaves no quarantine flag on what it downloads, so macOS opens the ad-hoc signed app
# without asking whether to trust it.
set -eu

main() {
	asset=brozzle-macos-arm64.zip
	url="https://github.com/peelar/brozzle/releases/latest/download/$asset"

	[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] || fail "Brozzle for Mac needs an Apple silicon Mac."
	! pgrep -xq Brozzle || fail "Quit Brozzle, then run this again."

	if [ -w /Applications ]; then dir=/Applications; else dir="$HOME/Applications"; mkdir -p "$dir"; fi
	app="$dir/Brozzle.app"

	work=$(mktemp -d)
	trap 'rm -rf "$work"' EXIT
	echo "Downloading Brozzle…"
	curl -fL --progress-bar -o "$work/$asset" "$url"
	curl -fsSL -o "$work/$asset.sha256" "$url.sha256"
	(cd "$work" && shasum -a 256 -c "$asset.sha256" >/dev/null) || fail "The download doesn't match its published checksum."

	ditto -x -k "$work/$asset" "$work/app"
	new="$work/app/Brozzle.app"
	[ "$(plutil -extract CFBundleIdentifier raw -o - "$new/Contents/Info.plist")" = io.github.peelar.brozzle ] || fail "The download isn't Brozzle."
	codesign --verify --deep --strict "$new" || fail "The app's signature doesn't verify."
	xattr -dr com.apple.quarantine "$new" 2>/dev/null || true

	# Copy next to the destination first, so a failed copy leaves the installed app alone.
	rm -rf "$app.installing"
	ditto "$new" "$app.installing"
	rm -rf "$app"
	mv "$app.installing" "$app"

	echo "Installed Brozzle $(plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist") in $dir."
	open "$app"
}

fail() {
	echo "$1" >&2
	exit 1
}

# Runs only once the whole script has arrived, even when piped to sh.
main

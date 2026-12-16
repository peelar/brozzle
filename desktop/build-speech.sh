#!/bin/sh
set -eu
cd "$(dirname "$0")"
test "$(uname -sm)" = "Darwin arm64" || exit 0
mkdir -p dist/cache dist/speech
fetch() {
	if ! printf '%s  %s\n' "$2" "$1" | shasum -a 256 -c - >/dev/null 2>&1; then
		curl -fLsS --retry 3 "$3" -o "$1"
	fi
	printf '%s  %s\n' "$2" "$1" | shasum -a 256 -c -
}
fetch dist/cache/transcribe-0.6.0.tar.gz fd0449374270bf29e38669dbb503d9ab646b0ee6f04a6fff208f2e76c41bde2a https://github.com/handy-computer/transcribe.cpp/releases/download/v0.6.0/transcribe-native-0.6.0-macos-arm64-metal.tar.gz
fetch dist/cache/transcribe.h 0805c6208f32446bb9fea011861062c6557ca035c9d939146dd42b0c0a5b7312 https://raw.githubusercontent.com/handy-computer/transcribe.cpp/v0.6.0/include/transcribe.h
tar -xzf dist/cache/transcribe-0.6.0.tar.gz -C dist/speech --strip-components=1
xcrun clang -Os -arch arm64 -mmacosx-version-min=13.0 -Wall -Werror -I dist/cache cohere.c -L dist/speech -ltranscribe -Wl,-rpath,@executable_path -o dist/speech/cohere

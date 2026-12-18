#!/bin/sh
# Installs or updates a Brozzle studio on an always-on Linux computer (x86-64 or arm64) in Docker. Run it again to update.
#   curl -fsSL https://raw.githubusercontent.com/peelar/brozzle/main/server/install.sh | sh
# To move in the studio the Mac app exported, pass the file:
#   curl -fsSL https://raw.githubusercontent.com/peelar/brozzle/main/server/install.sh | sh -s -- brozzle-studio.tar.gz
# Other devices reach the studio at this computer's Tailscale HTTPS address. Set ORIGIN to use an HTTPS address of your own instead.
set -eu
dir=${BROZZLE_DIR:-$HOME/brozzle}
port=${BROZZLE_PORT:-8080}
https=${BROZZLE_HTTPS_PORT:-443}
import=${1:-}

fail() {
	echo "$1" >&2
	exit 1
}
command -v docker >/dev/null 2>&1 || fail "Install Docker first: https://docs.docker.com/engine/install/"
docker compose version >/dev/null 2>&1 || fail "Install the Docker Compose plugin first: https://docs.docker.com/compose/install/linux/"
command -v curl >/dev/null 2>&1 || fail "Install curl first."
if [ -n "$import" ]; then
	[ -f "$import" ] || fail "$import isn't a file."
	import=$(cd "$(dirname "$import")" && pwd)/$(basename "$import")
fi

origin=${ORIGIN:-}
[ -n "$origin" ] || [ ! -f "$dir/.env" ] || origin=$(sed -n 's/^ORIGIN=//p' "$dir/.env")
serve=
if [ -z "$origin" ] || [ "${origin%.ts.net*}" != "$origin" ]; then
	command -v tailscale >/dev/null 2>&1 || fail "Install Tailscale and sign in (https://tailscale.com/download), or set ORIGIN to the studio's HTTPS address."
	host=$(tailscale status --json | tr -d ' \t\n' | sed -n 's/.*"CertDomains":\["\([^"]*\)".*/\1/p')
	[ -n "$host" ] || fail "Connect Tailscale and turn on HTTPS certificates (https://login.tailscale.com/admin/dns), then run this again."
	origin="https://$host"
	[ "$https" = 443 ] || origin="$origin:$https"
	serve=1
fi

mkdir -p "$dir"
cd "$dir"
cat >compose.yml <<'EOF'
# Written by Brozzle's installer, which rewrites it on each run. Put settings in .env.
services:
  brozzle:
    image: ${BROZZLE_IMAGE:-ghcr.io/peelar/brozzle:main}
    container_name: brozzle
    # Starts with Docker at boot, and again after a crash.
    restart: unless-stopped
    env_file: .env
    environment:
      HOST: 0.0.0.0
    # Only this computer reaches the port. Tailscale or your proxy gives other devices HTTPS.
    ports:
      - "127.0.0.1:${BROZZLE_PORT:-8080}:8080"
    volumes:
      - data:/data
volumes:
  data:
EOF
touch .env
chmod 600 .env
grep -v -e '^ORIGIN=' -e '^BROZZLE_PORT=' .env >.env.new || true
printf 'ORIGIN=%s\nBROZZLE_PORT=%s\n' "$origin" "$port" >>.env.new
mv .env.new .env

# BROZZLE_IMAGE in .env pins another image, such as one built here.
grep -q '^BROZZLE_IMAGE=' .env || docker compose pull --quiet
if [ -n "$import" ]; then
	docker compose stop brozzle 2>/dev/null || true
	if ! docker compose run --rm --no-deps -v "$import:/tmp/studio.tar.gz:ro" brozzle npm run --silent import -- /tmp/studio.tar.gz; then
		docker compose up -d
		fail "Nothing was moved in. The studio runs as before."
	fi
fi
docker compose up -d
if [ -n "$serve" ]; then
	tailscale serve --bg --https="$https" "http://127.0.0.1:$port" >/dev/null 2>&1 ||
		sudo tailscale serve --bg --https="$https" "http://127.0.0.1:$port" >/dev/null
fi

echo "Waiting for the studio…"
tries=0
until curl -fsS -H "Host: ${origin#https://}" "http://127.0.0.1:$port/api/health" >/dev/null 2>&1; do
	tries=$((tries + 1))
	[ "$tries" -lt 90 ] || fail "The studio didn't start. See: cd $dir && docker compose logs brozzle"
	sleep 2
done
echo "Brozzle runs at $origin and starts with this computer."
echo
docker compose exec -T brozzle npm run --silent access -- pair

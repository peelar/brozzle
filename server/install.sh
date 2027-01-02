#!/bin/sh
# Installs or updates a Brozzle studio on an always-on Linux computer (x86-64 or arm64) in Docker. Run it again to update.
#   curl -fsSL https://raw.githubusercontent.com/peelar/brozzle/main/server/install.sh | sh
# To move in the studio the Mac app exported, pass the file:
#   curl -fsSL https://raw.githubusercontent.com/peelar/brozzle/main/server/install.sh | sh -s -- brozzle-studio.tar.gz
# Other devices reach the studio at this computer's Tailscale HTTPS address. Set ORIGIN to use an HTTPS address of your own instead.
# Set BROZZLE_CHANNEL=nightly in the studio's .env to follow previews. The default is stable.
# It puts the brozzle command in ~/.local/bin, which runs in the studio's container: brozzle status says what is left to set up.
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
dir=$(pwd)
cat >compose.yml <<'EOF'
# Written by Brozzle's installer, which rewrites it on each run. Put settings in .env.
services:
  brozzle:
    # :main follows the stable channel, including on installations made before channels existed.
    image: ${BROZZLE_IMAGE:-ghcr.io/peelar/brozzle:${BROZZLE_CHANNEL:-main}}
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
      - studio-home:/home/node
volumes:
  data:
  studio-home:
EOF
touch .env
chmod 600 .env
grep -v -e '^ORIGIN=' -e '^BROZZLE_PORT=' .env >.env.new || true
printf 'ORIGIN=%s\nBROZZLE_PORT=%s\n' "$origin" "$port" >>.env.new
mv .env.new .env

# The brozzle command runs in the studio's container. Moving a studio in needs the studio stopped, so that runs in a container of its own.
cat >brozzle <<EOF
#!/bin/sh
# Written by Brozzle's installer, which rewrites it on each run. Runs the brozzle command in the studio's container.
set -eu
if [ "\${1:-}" = import ] && [ -f "\${2:-}" ]; then
	file=\$(cd "\$(dirname "\$2")" && pwd)/\$(basename "\$2")
	shift 2
	cd "$dir"
	docker compose stop brozzle >/dev/null 2>&1 || true
	status=0
	docker compose run --rm --no-deps -T -v "\$file:/tmp/studio.tar.gz:ro" brozzle brozzle import /tmp/studio.tar.gz "\$@" || status=\$?
	docker compose up -d >/dev/null 2>&1
	exit \$status
fi
cd "$dir"
if [ -t 0 ] && [ -t 1 ]; then exec docker compose exec brozzle brozzle "\$@"; fi
exec docker compose exec -T brozzle brozzle "\$@"
EOF
chmod 755 brozzle
mkdir -p "$HOME/.local/bin"
ln -sf "$dir/brozzle" "$HOME/.local/bin/brozzle"

# BROZZLE_IMAGE in .env pins another image, such as one built here.
grep -q '^BROZZLE_IMAGE=' .env || docker compose pull --quiet
if [ -n "$import" ]; then
	./brozzle import "$import" || fail "Nothing was moved in. The studio runs as before."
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
case ":$PATH:" in
*":$HOME/.local/bin:"*) echo "brozzle status says what is left to set up." ;;
*) echo "$HOME/.local/bin/brozzle status says what is left to set up. Add $HOME/.local/bin to PATH to run it as brozzle." ;;
esac
echo
./brozzle pair

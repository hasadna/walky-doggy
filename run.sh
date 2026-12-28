#!/bin/bash
# Build and run Walky Doggy in Apple's `container` runtime.
#
#   ./run.sh            build (cached) and run in the foreground; Ctrl-C stops everything
#   ./run.sh -d         run in the background
#   ./run.sh stop       stop the background container and relay
#   ./run.sh logs       follow the container's log
#
# Env overrides: HOST_IP (default: this Mac's LAN address), HTTP_PORT (8080), HTTPS_PORT (8443),
# TLS=off (HTTP only).
#
# Networking: the server listens on Unix sockets that are published to the Mac, and tools/relay.js
# (a tiny Node relay on the Mac) serves them on HTTP_PORT / HTTPS_PORT. `container -p` is not used:
# macOS blocks its forwarder from reaching the container network unless it has Local Network
# permission, which a background helper never gets asked for. See README → "Networking".
set -euo pipefail
cd "$(dirname "$0")"

NAME=walky-doggy
IMAGE=walky-doggy:latest
HTTP_PORT=${HTTP_PORT:-8080}
HTTPS_PORT=${HTTPS_PORT:-8443}
RUN_DIR="$HOME/.walky-doggy"          # short path: Unix socket paths are limited to 104 bytes
RELAY_PID="$RUN_DIR/relay.pid"

stop_all() {
    if [ -f "$RELAY_PID" ]; then kill "$(cat "$RELAY_PID")" 2>/dev/null || true; rm -f "$RELAY_PID"; fi
    container stop "$NAME" >/dev/null 2>&1 || true
    container rm "$NAME" >/dev/null 2>&1 || true
}

case "${1:-}" in
    stop) stop_all; echo "stopped"; exit 0 ;;
    logs) exec container logs -f "$NAME" ;;
esac

command -v node >/dev/null || { echo "error: Node.js is needed on the Mac for the port relay (tools/relay.js)" >&2; exit 1; }

# The container runs in its own VM and cannot see the Mac's LAN address, so it is passed in.
if [ -z "${HOST_IP:-}" ]; then
    IFACE=$(route -n get default 2>/dev/null | awk '/interface:/{print $2}')
    HOST_IP=$(ipconfig getifaddr "${IFACE:-en0}" 2>/dev/null || ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true)
fi
[ -z "$HOST_IP" ] && echo "warning: could not find this Mac's LAN IP; the phone link and HTTPS are off" >&2

if ! container system status >/dev/null 2>&1; then
    echo "starting the container system service…"
    container system start --enable-kernel-install
fi

container build -t "$IMAGE" .

stop_all
mkdir -p data "$RUN_DIR"
rm -f "$RUN_DIR/http.sock" "$RUN_DIR/https.sock"

ARGS=(-d --name "$NAME"
      -e "HOST_IP=${HOST_IP}"
      -e "PUBLIC_HTTP_PORT=${HTTP_PORT}" -e "PUBLIC_HTTPS_PORT=${HTTPS_PORT}"
      -e "HTTP_SOCKET=/tmp/walky/http.sock" -e "HTTPS_SOCKET=/tmp/walky/https.sock"
      --publish-socket "$RUN_DIR/http.sock:/tmp/walky/http.sock"
      --publish-socket "$RUN_DIR/https.sock:/tmp/walky/https.sock"
      -v "$PWD/data:/data")
[ -n "${TLS:-}" ] && ARGS+=(-e "TLS=${TLS}")
container run "${ARGS[@]}" "$IMAGE" >/dev/null

RELAY_ARGS=("$HTTP_PORT=$RUN_DIR/http.sock")
[ "${TLS:-}" != "off" ] && RELAY_ARGS+=("$HTTPS_PORT=$RUN_DIR/https.sock")

if [ "${1:-}" = "-d" ]; then
    nohup node tools/relay.js "${RELAY_ARGS[@]}" > "$RUN_DIR/relay.log" 2>&1 &
    echo $! > "$RELAY_PID"
    sleep 3
    container logs "$NAME"
    cat "$RUN_DIR/relay.log"
    echo "running in the background — logs: ./run.sh logs · stop: ./run.sh stop"
else
    node tools/relay.js "${RELAY_ARGS[@]}" &
    echo $! > "$RELAY_PID"
    trap 'stop_all; exit 0' INT TERM
    container logs -f "$NAME" &
    wait
fi

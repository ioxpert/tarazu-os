#!/usr/bin/env bash
# Demo setup on any macOS/Linux machine: checks the tools, starts the stack (dev.sh), sets the demo owner PIN.
# LOCAL DEMO ONLY: dev.sh turns the dev tenant header on. Stop with Ctrl-C.
set -euo pipefail
cd "$(dirname "$0")/.."

API=http://localhost:8080
OWNER=00000000-0000-7000-8000-000000000004
TENANT=00000000-0000-7000-8000-000000000001
PIN=123456

fail() { echo "demo: $1" >&2; exit 1; }
command -v docker >/dev/null || fail "Docker is not installed (https://docs.docker.com/get-docker/)"
docker info >/dev/null 2>&1 || fail "Docker is not running: start it and run this again"
command -v node >/dev/null || fail "Node 22+ is not installed"
[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ] || fail "Node 22+ is needed, found $(node -v)"
command -v curl >/dev/null || fail "curl is not installed"

if [ -z "${JAVA_HOME:-}" ]; then
  for j in /opt/homebrew/opt/openjdk@25 /opt/homebrew/opt/openjdk@21 /opt/homebrew/opt/openjdk /usr/local/opt/openjdk@21; do
    [ -d "$j/libexec/openjdk.jdk/Contents/Home" ] && export JAVA_HOME="$j/libexec/openjdk.jdk/Contents/Home" && break
  done
fi
java="${JAVA_HOME:+$JAVA_HOME/bin/}java"
major=$("$java" -version 2>&1 | sed -n 's/.*version "\([0-9]*\).*/\1/p' | head -1)
[ "${major:-0}" -ge 21 ] || fail "JDK 21+ is needed (found ${major:-none}). Install it, then set JAVA_HOME"

for port in 8080 5173; do
  if curl -s -o /dev/null "http://localhost:$port"; then fail "port $port is already in use: stop what is running there"; fi
done

./scripts/dev.sh &
dev=$!
trap 'kill "$dev" 2>/dev/null || true; wait "$dev" 2>/dev/null || true' EXIT
trap 'exit 130' INT TERM

# the owner exists once dev.sh has seeded; until then this fails and is retried
until curl -fs -X PUT "$API/v1/identity/users/$OWNER/pin" -H "X-Tenant-Id: $TENANT" -H "X-Staff-Id: $OWNER" \
  -H 'Content-Type: application/json' -d "{\"pin\":\"$PIN\",\"reason\":\"demo setup\"}" >/dev/null 2>&1; do
  # a PIN left from an earlier run needs that PIN to change it, which also means it is already set
  curl -fs -X POST "$API/v1/identity/users/$OWNER/pin/verify" -H "X-Tenant-Id: $TENANT" -H "X-Staff-Id: $OWNER" \
    -H 'Content-Type: application/json' -d "{\"pin\":\"$PIN\"}" 2>/dev/null | grep -q '"valid":true' && break
  kill -0 "$dev" 2>/dev/null || fail "the stack did not start (see the messages above)"
  sleep 3
done
sleep 2

cat <<MSG

  DEMO
  1. Open http://localhost:5173 choose "Join with a pairing code" and type the code printed above.
  2. Open http://localhost:5173/#/demo and load the demo data.
  Owner PIN (returns, discounts, exports): $PIN

MSG
wait "$dev"

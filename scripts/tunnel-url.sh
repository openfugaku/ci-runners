#!/bin/bash
# Print the dashboard's trycloudflare.com URL (quick tunnel). Waits up to 60 s for it.
set -euo pipefail
cd "$(dirname "$0")/.."
for _ in $(seq 1 30); do
  url=$(docker compose logs tunnel 2>/dev/null | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | tail -1 || true)
  [ -n "$url" ] && { echo "$url"; exit 0; }
  sleep 2
done
echo "No tunnel URL yet. Is COMPOSE_PROFILES=ui,tunnel set? Check: docker compose logs tunnel" >&2
exit 1

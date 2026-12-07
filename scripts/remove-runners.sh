#!/bin/bash
# Unregister this machine's runners from GitHub and stop them. Their volume is kept; `docker compose
# down -v` deletes it too.
set -euo pipefail
cd "$(dirname "$0")/.."
url=$(grep '^RUNNER_URL=' .env | cut -d= -f2-)
path=${url#https://github.com/}
case "$path" in
  */*) api="repos/${path}/actions/runners/remove-token" ;;
  *) api="orgs/${path}/actions/runners/remove-token" ;;
esac
token=$(gh api -X POST "$api" --jq .token)
docker compose stop runners
docker compose run --rm --no-deps -e REMOVE_TOKEN="$token" --entrypoint bash runners -c '
  for d in /runners/actions-runner-*; do
    [ -f "$d/.runner" ] || continue
    echo "removing $(jq -r .agentName "$d/.runner" 2>/dev/null || basename "$d")"
    (cd "$d" && ./config.sh remove --token "$REMOVE_TOKEN") || true
  done'

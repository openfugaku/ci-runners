#!/bin/bash
# Put a one-hour runner registration token for RUNNER_URL into .env, using your gh login.
# You need admin on the repository (or organization) to get one.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "No .env yet: run mise run setup" >&2; exit 1; }
url=$(grep '^RUNNER_URL=' .env | cut -d= -f2-)
path=${url#https://github.com/}
case "$path" in
  */*) api="repos/${path}/actions/runners/registration-token" ;;
  *) api="orgs/${path}/actions/runners/registration-token" ;;
esac
token=$(gh api -X POST "$api" --jq .token)
tmp=$(mktemp)
awk -v t="$token" 'BEGIN{FS=OFS="="} $1=="RUNNER_TOKEN" {print "RUNNER_TOKEN=" t; next} {print}' .env > "$tmp"
cat "$tmp" > .env && rm -f "$tmp"
echo "RUNNER_TOKEN set for ${url} (valid for one hour; runners keep their registration after that)."

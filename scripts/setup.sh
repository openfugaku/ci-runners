#!/bin/bash
# Create .env with sensible values for this machine. Safe to re-run: it only fills empty settings.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || cp .env.example .env

set_if_empty() { # key value
  if grep -q "^$1=$" .env; then
    local tmp; tmp=$(mktemp)
    awk -v k="$1" -v v="$2" 'BEGIN{FS=OFS="="} $1==k && $2=="" {print k "=" v; next} {print}' .env > "$tmp"
    cat "$tmp" > .env && rm -f "$tmp"
    echo "  $1=$([ "$1" = DASH_PASSWORD ] && echo '(generated)' || echo "$2")"
  fi
}

host=$(hostname -s 2>/dev/null || hostname)
prefix=$(echo "${USER:-me}-${host}" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9-\n' '-')
set_if_empty RUNNER_NAME_PREFIX "$prefix"
set_if_empty DASH_PASSWORD "$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 24)"
chmod 600 .env

# Docker's memory, not the host's: on macOS and Windows that is the Docker Desktop VM.
if mem=$(docker info --format '{{.MemTotal}}' 2>/dev/null); then
  gb=$((mem / 1024 / 1024 / 1024))
  suggest=$(( (gb - 2) / 5 )); [ "$suggest" -lt 1 ] && suggest=1
  echo "Docker has ${gb} GB of memory: about ${suggest} runner(s) fit (RUNNERS in .env)."
else
  echo "Docker is not running. Start Docker, then: mise run up"
fi
echo "Next: mise run token   (or set GITHUB_PAT in .env), then: mise run up"

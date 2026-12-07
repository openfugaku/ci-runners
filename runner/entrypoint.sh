#!/bin/bash
# Start RUNNERS GitHub Actions runners and keep them running.
#
# Runner N lives in /runners/actions-runner-N (registration, _diag logs, _work). It registers once,
# with a token from GITHUB_PAT (fetched for you) or RUNNER_TOKEN (from `mise run token`), and keeps
# that registration across restarts. A runner that exits is restarted after a short pause.
set -uo pipefail

: "${RUNNER_URL:?Set RUNNER_URL, for example https://github.com/justjake/x70view}"
RUNNERS=${RUNNERS:-auto}
RUNNER_ROOT=${RUNNER_ROOT:-/runners}
RUNNER_NAME_PREFIX=${RUNNER_NAME_PREFIX:-$(hostname)}
RUNNER_LABELS=${RUNNER_LABELS:-ci-build,ci-memory-build}
RUNNER_GROUP=${RUNNER_GROUP:-}
PAYLOAD=/opt/actions-runner

log() { echo "$(date -u +%FT%TZ) ci-runners: $*"; }

# Wait for the dind daemon: every container job needs it.
for i in $(seq 1 60); do
  docker info >/dev/null 2>&1 && break
  [ "$i" = 60 ] && { log "Docker at ${DOCKER_HOST:-default socket} is not answering"; exit 1; }
  sleep 2
done
log "docker $(docker version --format '{{.Server.Version}} {{.Server.Arch}}')"

# RUNNERS=auto: as many runners as memory, CPUs and disk allow, one per RUNNER_MEM_GB of memory
# (CI_MEMORY_LIMIT if set, otherwise the machine's memory minus 2 GB), per RUNNER_CPUS CPUs and per
# RUNNER_DISK_GB of free disk, between 1 and RUNNERS_MAX.
auto_runners() {
  local mem_gb cpus disk_gb by_mem by_cpu by_disk n
  if [ -n "${CI_MEMORY_LIMIT:-}" ] && [ "${CI_MEMORY_LIMIT}" != 0 ]; then
    mem_gb=$(echo "$CI_MEMORY_LIMIT" | awk '{v=$1+0; u=tolower(substr($1, length($1)))
      if (u=="g") print int(v); else if (u=="m") print int(v/1024); else print int(v/1073741824)}')
  else
    mem_gb=$(awk '/^MemTotal:/ {print int($2/1048576) - 2}' /proc/meminfo)
  fi
  cpus=$(nproc)
  disk_gb=$(df -Pk "$RUNNER_ROOT" | awk 'NR==2 {print int($4/1048576)}')
  by_mem=$((mem_gb / ${RUNNER_MEM_GB:-5}))
  by_cpu=$((cpus / ${RUNNER_CPUS:-2}))
  by_disk=$((disk_gb / ${RUNNER_DISK_GB:-25}))
  n=$by_mem
  [ "$by_cpu" -lt "$n" ] && n=$by_cpu
  [ "$by_disk" -lt "$n" ] && n=$by_disk
  [ "$n" -gt "${RUNNERS_MAX:-12}" ] && n=${RUNNERS_MAX:-12}
  [ "$n" -lt 1 ] && n=1
  log "RUNNERS=auto: ${mem_gb} GB memory, ${cpus} CPUs, ${disk_gb} GB free disk -> ${n} runner(s)" >&2
  echo "$n"
}
[ "$RUNNERS" = auto ] && RUNNERS=$(auto_runners)

# A registration token for RUNNER_URL. GITHUB_PAT needs admin on the repository (or the org's
# self-hosted runners permission for an organization URL).
registration_token() {
  if [ -n "${GITHUB_PAT:-}" ]; then
    local path=${RUNNER_URL#https://github.com/} api
    case "$path" in
      */*) api="https://api.github.com/repos/${path}/actions/runners/registration-token" ;;
      *) api="https://api.github.com/orgs/${path}/actions/runners/registration-token" ;;
    esac
    curl -fsS -X POST -H "Authorization: Bearer ${GITHUB_PAT}" \
      -H "Accept: application/vnd.github+json" "$api" | jq -r .token
  elif [ -n "${RUNNER_TOKEN:-}" ]; then
    echo "$RUNNER_TOKEN"
  else
    return 1
  fi
}

prepare() {
  local dir=$1
  mkdir -p "$dir"
  # Copy the payload when it is missing or the image has a newer runner.
  if ! cmp -s "$PAYLOAD/.payload-version" "$dir/.payload-version"; then
    log "installing runner $(cat "$PAYLOAD/.payload-version") into $dir"
    rsync -a --delete --exclude /_work --exclude /_diag --exclude /.runner --exclude /.credentials \
      --exclude /.credentials_rsaparams --exclude /.env --exclude /.path "$PAYLOAD/" "$dir/"
  fi
}

configure() {
  local n=$1 dir=$2 token
  [ -f "$dir/.runner" ] && return 0
  if ! token=$(registration_token) || [ -z "$token" ] || [ "$token" = null ]; then
    log "runner $n: no runner setup token, or it expired (they last one hour). Ask a maintainer for a new one and run: RUNNER_TOKEN=... ./start.sh"
    return 1
  fi
  local args=(--unattended --url "$RUNNER_URL" --token "$token" --name "${RUNNER_NAME_PREFIX}-${n}"
    --labels "$RUNNER_LABELS" --work _work --replace --disableupdate)
  [ -n "$RUNNER_GROUP" ] && args+=(--runnergroup "$RUNNER_GROUP")
  (cd "$dir" && ./config.sh "${args[@]}")
}

STOP_FLAG=/tmp/ci-runners-stopping
rm -f "$STOP_FLAG"

run_one() {
  local n=$1 dir="$RUNNER_ROOT/actions-runner-$1"
  while [ ! -f "$STOP_FLAG" ]; do
    prepare "$dir"
    if configure "$n" "$dir"; then
      log "runner $n (${RUNNER_NAME_PREFIX}-${n}) starting"
      # Steps that run outside a container inherit the runner's environment: keep secrets out of it.
      (cd "$dir" && env -u GITHUB_PAT -u RUNNER_TOKEN -u DASH_PASSWORD -u DASH_USER -u TUNNEL_TOKEN \
        RUNNER_NUMBER="$n" ./run.sh)
      log "runner $n exited with $?"
    fi
    [ -f "$STOP_FLAG" ] || sleep 15
  done
}

# Runners above RUNNERS from an earlier, larger setting stay registered but stopped. Remove them
# from GitHub (Settings > Actions > Runners) or with `mise run remove-runners`.
for n in $(seq 1 "$RUNNERS"); do
  run_one "$n" &
  sleep 2
done

# On stop, SIGINT each listener: that is the signal it treats as "shut down and end my session",
# so the runner reconnects at once next time instead of waiting out GitHub's session conflict.
stop() {
  log "stopping"
  touch "$STOP_FLAG"
  pkill -INT -f 'bin/Runner.Listener' 2>/dev/null
  wait
  log "stopped"
  exit 0
}
trap stop TERM INT
wait

#!/bin/bash
# Runs on the runner before each job (ACTIONS_RUNNER_HOOK_JOB_STARTED).
#
# Soft gate: on a machine with several runners, start a job only when GATE_MIN_FREE_MB of memory and
# GATE_MIN_FREE_DISK_GB of disk are free and no job started in the last GATE_STAGGER_S seconds.
# A job waits at most GATE_MAX_WAIT_S, then starts anyway. GATE_ENABLED=0 turns it off.
# While it waits, $GATE_DIR/<runner>.wait exists (the dashboard counts those).
/opt/hooks/clean-workspace.sh

[ "${GATE_ENABLED:-1}" = 1 ] || exit 0
gate=${GATE_DIR:-/gate}
min_mb=${GATE_MIN_FREE_MB:-4096}
min_disk_gb=${GATE_MIN_FREE_DISK_GB:-20}
stagger=${GATE_STAGGER_S:-45}
max_wait=${GATE_MAX_WAIT_S:-300}
name=${RUNNER_NAME:-runner}
disk_path=${RUNNER_ROOT:-/runners}
mkdir -p "$gate"

free_mb() { awk '/^MemAvailable:/ {print int($2/1024)}' /proc/meminfo; }
free_disk_gb() { df -Pk "$disk_path" | awk 'NR==2 {print int($4/1048576)}'; }
since_last() {
  local t
  t=$(stat -c %Y "$gate/last-start" 2>/dev/null || echo 0)
  echo $(($(date +%s) - t))
}

waited=0
while :; do
  exec 9>"$gate/.lock"
  flock 9
  if [ "$(free_mb)" -ge "$min_mb" ] && [ "$(free_disk_gb)" -ge "$min_disk_gb" ] && [ "$(since_last)" -ge "$stagger" ]; then
    touch "$gate/last-start"
    flock -u 9
    break
  fi
  flock -u 9
  if [ "$waited" -ge "$max_wait" ]; then
    touch "$gate/last-start"
    break
  fi
  touch "$gate/$name.wait"
  sleep 5
  waited=$((waited + 5))
done
rm -f "$gate/$name.wait"
if [ "$waited" -gt 0 ]; then
  touch "$gate/$name.job"
  echo "::notice::Waited ${waited}s for this machine to have ${min_mb} MB memory and ${min_disk_gb} GB disk free (now $(free_mb) MB, $(free_disk_gb) GB)."
fi
exit 0

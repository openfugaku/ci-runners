#!/bin/bash
# Empty the job's workspace. Job containers run as root, so files left behind can be root-owned;
# emptying the workspace before and after each job keeps one job's checkout out of the next.
ws=${GITHUB_WORKSPACE:-}
root=${RUNNER_ROOT:-/runners}
case "$ws" in
  "$root"/actions-runner-*/_work/?*) ;;
  *) exit 0 ;; # not a runner workspace path we recognise: leave it alone
esac
[ -d "$ws" ] && find "$ws" -mindepth 1 -maxdepth 1 -exec rm -rf {} + 2>/dev/null
exit 0

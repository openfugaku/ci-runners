#!/bin/bash
# Runs on the runner after each job (ACTIONS_RUNNER_HOOK_JOB_COMPLETED).
rm -f "${GATE_DIR:-/gate}/${RUNNER_NAME:-runner}.job"
/opt/hooks/clean-workspace.sh
exit 0

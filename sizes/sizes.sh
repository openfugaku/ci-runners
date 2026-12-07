#!/bin/bash
# Size scan for the dashboard: bytes per runner workspace and for the CI cache, every INTERVAL_S.
# Output: /out/sizes.json  {"ts": ms, "workspace": {"1": bytes, ...}, "cache": bytes}
set -u
interval=${INTERVAL_S:-120}
size() { nice -n 19 ionice -c3 du -sxb "$1" 2>/dev/null | cut -f1; }
while true; do
  {
    printf '{"ts":%s,"workspace":{' "$(date +%s%3N)"
    sep=""
    for d in /runners/actions-runner-*/_work; do
      [ -d "$d" ] || continue
      n=${d#/runners/actions-runner-}; n=${n%/_work}
      b=$(size "$d"); printf '%s"%s":%s' "$sep" "$n" "${b:-null}"; sep=","
    done
    printf '},"cache":%s}\n' "$(b=$(size /cache); echo "${b:-null}")"
  } > /out/sizes.json.tmp && mv /out/sizes.json.tmp /out/sizes.json
  sleep "$interval"
done

#!/usr/bin/env bash
# One-command setup: survey this machine, recommend how many runners fit, ask a few questions,
# write .env and start everything.
#
#   git clone https://github.com/openfugaku/ci-runners && cd ci-runners && ./start.sh
#
#   ./start.sh --yes        accept every default (the recommended runner count, no dashboard)
#   ./start.sh --no-start   write .env only
#   RUNNER_TOKEN=... ./start.sh   use a runner setup token a maintainer sent you
#
# Needs only Docker with Compose v2.24+. Works with macOS's bash 3.2.
set -euo pipefail
cd "$(dirname "$0")"

YES=0
START=1
for a in "$@"; do
  case "$a" in
    -y|--yes) YES=1 ;;
    --no-start) START=0 ;;
    -h|--help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $a" >&2; exit 2 ;;
  esac
done
[ -t 0 ] || YES=1

# Per-runner budget (a full x70view test shard: about 4.5 GB RAM, 2 CPUs, 24 GB disk).
MEM_PER=${RUNNER_MEM_GB:-5}
CPU_PER=${RUNNER_CPUS:-2}
DISK_PER=${RUNNER_DISK_GB:-25}
RESERVE_GB=2
MAX_RUNNERS=${RUNNERS_MAX:-12}

# ---------- look ----------
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  B=$'\033[1m' D=$'\033[2m' R=$'\033[0m' G=$'\033[32m' Y=$'\033[33m' C=$'\033[36m' RED=$'\033[31m'
else
  B="" D="" R="" G="" Y="" C="" RED=""
fi
say() { printf '%s\n' "$*"; }
step() { printf '\n%s%s%s\n' "$B$C" "$*" "$R"; }
ok() { printf '  %s✓%s %s\n' "$G" "$R" "$*"; }
warn() { printf '  %s!%s %s\n' "$Y" "$R" "$*"; }
die() { printf '  %s✗ %s%s\n' "$RED" "$*" "$R" >&2; exit 1; }
bar() { # filled out of width
  local n=$1 w=$2 i s=""
  [ "$n" -gt "$w" ] && n=$w
  for ((i = 0; i < w; i++)); do if [ $i -lt "$n" ]; then s="$s█"; else s="$s░"; fi; done
  printf '%s' "$s"
}
ask() { # var prompt default  (internal names start with __ so they cannot shadow the caller's var)
  local __v=$1 __p=$2 __d=$3 __a
  if [ "$YES" = 1 ]; then __a=$__d; else
    read -r -p "  $__p ${D}[$__d]${R} " __a || true
    __a=${__a:-$__d}
  fi
  printf -v "$__v" '%s' "$__a"
}
yesno() { # prompt default(y/n) -> exit status
  local yn
  ask yn "$1 (y/n)" "$2"
  case "$yn" in [yY]*) return 0 ;; *) return 1 ;; esac
}

# ---------- .env ----------
env_get() { [ -f .env ] && grep "^$1=" .env | head -1 | cut -d= -f2- || true; }
env_set() {
  local tmp
  tmp=$(mktemp)
  if grep -q "^$1=" .env; then
    awk -v k="$1" -v v="$2" 'BEGIN{FS=OFS="="} $1==k {print k "=" v; next} {print}' .env > "$tmp"
  else
    cat .env > "$tmp"; printf '%s=%s\n' "$1" "$2" >> "$tmp"
  fi
  cat "$tmp" > .env && rm -f "$tmp"
}

printf '\n%s  ci-runners%s  %sself-hosted GitHub Actions runners, in Docker%s\n' "$B" "$R" "$D" "$R"

# ---------- docker ----------
step "Docker"
command -v docker >/dev/null || die "Docker is not installed: https://docs.docker.com/get-docker/"
docker info >/dev/null 2>&1 || die "Docker is installed but not running. Start it and run ./start.sh again."
cv=$(docker compose version --short 2>/dev/null || true)
[ -n "$cv" ] || die "Docker Compose v2 is missing (the 'docker compose' plugin)."
major=${cv%%.*}; rest=${cv#*.}; minor=${rest%%.*}
if [ "${major#v}" -lt 2 ] || { [ "${major#v}" -eq 2 ] && [ "$minor" -lt 24 ]; }; then
  die "Docker Compose $cv is too old; 2.24 or newer is needed."
fi
ok "Docker $(docker version --format '{{.Server.Version}}'), Compose $cv"

# ---------- survey ----------
step "Hardware survey"
os=$(uname -s)
arch=$(docker info --format '{{.Architecture}}')
dmem_b=$(docker info --format '{{.MemTotal}}')
dmem=$((dmem_b / 1073741824))
dcpu=$(docker info --format '{{.NCPU}}')
case "$os" in
  Darwin) hmem=$(( $(sysctl -n hw.memsize) / 1073741824 )); hcpu=$(sysctl -n hw.ncpu) ;;
  Linux) hmem=$(awk '/^MemTotal:/ {print int($2/1048576)}' /proc/meminfo); hcpu=$(nproc) ;;
  *) hmem=$dmem; hcpu=$dcpu ;;
esac
# Free space where Docker keeps images and volumes (inside the VM on Docker Desktop).
disk=$(docker run --rm --pull missing alpine:3.20 df -Pk / 2>/dev/null | awk 'NR==2 {print int($4/1048576)}')
disk=${disk:-0}

ci_mem=$((dmem - RESERVE_GB)); [ "$ci_mem" -lt 1 ] && ci_mem=1
by_mem=$((ci_mem / MEM_PER)); by_cpu=$((dcpu / CPU_PER)); by_disk=$((disk / DISK_PER))
rec=$by_mem; limit=memory
[ "$by_cpu" -lt "$rec" ] && { rec=$by_cpu; limit=CPUs; }
[ "$by_disk" -lt "$rec" ] && { rec=$by_disk; limit=disk; }
[ "$rec" -gt "$MAX_RUNNERS" ] && { rec=$MAX_RUNNERS; limit="the $MAX_RUNNERS-runner cap"; }
[ "$rec" -lt 1 ] && rec=1

printf '  %-8s %s/%s\n' "System" "$os" "$arch"
row() { printf '  %-8s %-26s %s %s→ %2d%s %s\n' "$1" "$2" "$(bar "$3" 12)" "$B" "$3" "$R" "${D}$4${R}"; }
row Memory "${dmem} GB for Docker" "$by_mem" "runners at ${MEM_PER} GB each, ${RESERVE_GB} GB kept back"
row CPUs "${dcpu}" "$by_cpu" "runners at ${CPU_PER} CPUs each"
row Disk "${disk} GB free" "$by_disk" "runners at ${DISK_PER} GB each"
say ""
say "  ${B}Recommended: ${G}${rec} runner(s)${R}  ${D}(limited by ${limit})${R}"
if [ "$os" = Darwin ] && [ "$hmem" -gt $((dmem + 4)) ]; then
  warn "This Mac has ${hmem} GB and ${hcpu} CPUs, but Docker Desktop gets ${dmem} GB and ${dcpu} CPUs."
  say  "    Raise them in Docker Desktop › Settings › Resources for more runners, then run ./start.sh again."
fi
[ "$by_mem" -lt 1 ] && warn "Under ${MEM_PER} GB for jobs: x70view's full test shards may run out of memory."
[ "$by_disk" -lt 1 ] && warn "Under ${DISK_PER} GB free disk: big jobs may fail. Free some space or grow Docker's disk."

# ---------- questions ----------
[ -f .env ] || cp .env.example .env
chmod 600 .env

step "Setup"
cur=$(env_get RUNNER_URL); ask url "Repository (or organization) URL:" "${cur:-https://github.com/justjake/x70view}"
cur=$(env_get RUNNERS); case "$cur" in ''|auto) cur=$rec ;; esac
ask n "How many runners?" "$cur"
case "$n" in auto) ;; *[!0-9]*|'') die "Not a number: $n" ;; esac
host=$(hostname -s 2>/dev/null || hostname)
def_prefix=$(printf '%s-%s' "${USER:-me}" "$host" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9-' '-' | sed 's/-*$//')
cur=$(env_get RUNNER_NAME_PREFIX); ask prefix "Runner name prefix:" "${cur:-$def_prefix}"
# x70view's jobs ask for ci-build + ci-memory-build (repo variable CI_LINUX_RUNNER). A label equal to
# the name prefix makes this machine a "donor" that can keep a whole run on itself (CI_DONOR_LABELS).
cur=$(env_get RUNNER_LABELS)
case "$url" in *x70view*) def_labels="ci-build,ci-memory-build,${prefix}" ;; *) def_labels="${prefix}" ;; esac
ask labels "Labels (comma-separated):" "${cur:-$def_labels}"
[ -n "$cur" ] && [ "$cur" != "$labels" ] && warn "Runners already registered keep their old labels: change them on GitHub, or run mise run remove-runners and start again."

cur=$(env_get COMPOSE_PROFILES)
d_ui=n; case ",$cur," in *,ui,*) d_ui=y ;; esac
d_tun=n; case ",$cur," in *,tunnel,*) d_tun=y ;; esac
profiles=""
if yesno "Dashboard on http://localhost:$(env_get DASH_PORT | sed 's/^$/3000/')?" "$d_ui"; then
  profiles=ui
  if yesno "Public dashboard URL through a free Cloudflare quick tunnel (trycloudflare.com)?" "$d_tun"; then
    profiles=ui,tunnel
  fi
fi
case ",$cur," in *,tunnel-named,*) profiles="$profiles,tunnel-named" ;; esac  # kept if you set it up by hand

env_set RUNNER_URL "$url"
env_set RUNNERS "$n"
env_set RUNNER_NAME_PREFIX "$prefix"
env_set RUNNER_LABELS "$labels"
env_set COMPOSE_PROFILES "$profiles"
env_set CI_MEMORY_LIMIT "${ci_mem}g"
[ -n "$(env_get DASH_PASSWORD)" ] || env_set DASH_PASSWORD "$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 24)"
ok "Jobs share at most ${ci_mem} GB (CI_MEMORY_LIMIT): a job that goes over is stopped, the machine stays up."

# ---------- registration ----------
step "Registration"
path=${url#https://github.com/}
case "$path" in */*) api="repos/$path/actions/runners/registration-token" ;; *) api="orgs/$path/actions/runners/registration-token" ;; esac
repo=${url#https://github.com/}
if [ -n "${RUNNER_TOKEN:-}" ]; then
  # Given on the command line: RUNNER_TOKEN=... ./start.sh
  env_set RUNNER_TOKEN "$RUNNER_TOKEN"
  ok "Using the runner setup token you passed in (valid for one hour after it was made)."
elif [ -n "$(env_get GITHUB_PAT)" ]; then
  ok "Using GITHUB_PAT from .env."
elif command -v gh >/dev/null && tok=$(gh api -X POST "$api" --jq .token 2>/dev/null) && [ -n "$tok" ]; then
  env_set RUNNER_TOKEN "$tok"
  ok "Made a runner setup token with your gh login ($(gh api user --jq .login 2>/dev/null || echo gh))."
else
  say "  To join ${repo}, this machine needs a ${B}runner setup token${R}."
  say "  Only a ${repo} admin can make one: ask a maintainer (for x70view, Jake) for it."
  say "  ${D}It works for one hour, and only for adding runners. After the first start the runners stay${R}"
  say "  ${D}registered, so you will not need another one.${R}"
  say "  ${D}Maintainers: ${url}/settings/actions/runners/new (the --token value), or${R}"
  say "  ${D}  gh api -X POST ${api} --jq .token${R}"
  say "  ${D}Already set up on this machine? Press Enter to skip.${R}"
  tok=""
  if [ "$YES" = 0 ]; then read -r -s -p "  Runner setup token: " tok || true; say ""; fi
  case "$tok" in
    '') warn "No token: only runners already registered on this machine will start." ;;
    ghp_*|github_pat_*) env_set GITHUB_PAT "$tok"; ok "That is a personal access token: saved as GITHUB_PAT." ;;
    *) env_set RUNNER_TOKEN "$tok"; ok "Saved. Start within the hour." ;;
  esac
fi

[ "$START" = 1 ] || { step "Done"; say "  .env written. Start with: docker compose up -d --build"; exit 0; }

# ---------- start ----------
step "Starting"
say "  ${D}The first build takes a few minutes.${R}"
docker compose up -d --build --wait --wait-timeout 300 2>&1 | grep -E 'Error|error|Built|Started|Healthy' | sed 's/^/  /' || true
docker compose ps --format '  {{.Service}}\t{{.State}}'

say ""
for _ in $(seq 1 30); do
  started=$(docker compose logs runners 2>/dev/null | grep -c 'Listening for Jobs' || true)
  [ "$started" -ge "$n" ] 2>/dev/null && break
  sleep 3
done
docker compose logs runners 2>/dev/null | grep -E 'RUNNERS=auto|no runner setup token|Listening for Jobs|error' | tail -"$((n + 2))" | sed 's/^runners-1  | /  /'

# ---------- job image ----------
image_ok=1
case "$url" in *x70view*)
  step "Job image"
  if scripts/ci-image.sh --check; then
    ok "localhost:5000/x70view-ci:1 is already in this machine's registry."
  else
    image_ok=0
    say "  x70view jobs run in ${B}localhost:5000/x70view-ci:1${R}, from this machine's own registry."
    say "  It is built from tools/ci/container in x70view. Ways to get it:"
    local_co=""
    for d in "${X70VIEW_DIR:-}" ../x70view "$HOME/x70view" "$HOME/src/x70view" "$HOME/code/x70view" \
             "$HOME/dev/x70view" "$HOME/Developer/x70view" "$HOME/projects/x70view"; do
      if [ -n "$d" ] && [ -f "$d/tools/ci/container/Dockerfile" ]; then local_co=$(cd "$d" && pwd); break; fi
    done
    gh_ok=0
    command -v gh >/dev/null && gh api "repos/${repo}/contents/tools/ci/container" >/dev/null 2>&1 && gh_ok=1
    choices="" def=s
    if [ "$gh_ok" = 1 ]; then say "    ${B}g${R}  build it from GitHub (${repo} main, with your gh login)"; choices="${choices}g"; fi
    if [ -n "$local_co" ]; then say "    ${B}l${R}  build it from your checkout at ${local_co}"; choices="${choices}l"; fi
    say "    ${B}i${R}  use a published image (you give its name)"
    say "    ${B}s${R}  skip for now ${D}(jobs on this machine fail until it is there)${R}"
    [ "$gh_ok" = 0 ] && say "  ${D}No gh login that can read ${repo}, so building from GitHub is not offered.${R}"
    case "$choices" in g*) def=g ;; l*) def=l ;; esac
    ask how "Which? ($(printf '%s' "${choices}is" | sed 's/./&\//g; s/\/$//'))" "$def"
    say "  ${D}The first build takes several minutes.${R}"
    case "$how" in
      g*) scripts/ci-image.sh --github "$repo" main 2>&1 | sed 's/^/    /' && image_ok=1 ;;
      l*) scripts/ci-image.sh "$local_co" 2>&1 | sed 's/^/    /' && image_ok=1 ;;
      i*) ask img "Image name:" "ghcr.io/OWNER/x70view-ci:TAG"
          scripts/ci-image.sh --from "$img" 2>&1 | sed 's/^/    /' && image_ok=1 ;;
      *) ;;
    esac
    if [ "$image_ok" = 1 ]; then ok "Job image ready."; else warn "No job image yet."; fi
  fi
  ;;
esac

step "Ready"
say "  Runners: ${url}/settings/actions/runners  ${D}(${prefix}-1 … ${prefix}-${n})${R}"
if [ "$image_ok" = 0 ]; then
  say "  ${Y}Job image missing.${R} Add it any time with ${B}scripts/ci-image.sh --github${R}, ${B}scripts/ci-image.sh PATH_TO_X70VIEW${R}"
  say "    or ${B}scripts/ci-image.sh --from IMAGE${R}."
fi
case "$url" in *x70view*)
  say "  Donor: ask a maintainer to add ${B}${prefix}${R} to x70view's CI_DONOR_LABELS, so a small run stays on this machine."
  ;;
esac
case "$profiles" in
  ui*) say "  Dashboard: http://localhost:$(env_get DASH_PORT)  ${D}(user $(env_get DASH_USER), password in .env)${R}" ;;
esac
if [ "$profiles" = ui,tunnel ]; then
  u=$(scripts/tunnel-url.sh 2>/dev/null || true)
  [ -n "$u" ] && say "  Public:    ${B}${u}${R}"
fi
say "  Logs: docker compose logs -f runners    Stop: docker compose down"

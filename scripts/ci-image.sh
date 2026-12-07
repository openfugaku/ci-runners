#!/bin/bash
# Put the job image into the runners' registry as localhost:5000/x70view-ci:1 (what x70view's
# pr-ci.yml pulls by default). start.sh offers this; you can also run it yourself.
#
#   scripts/ci-image.sh --github [OWNER/REPO] [REF]   build tools/ci/container from GitHub (needs gh
#                                                     and read access; default justjake/x70view main)
#   scripts/ci-image.sh PATH_TO_X70VIEW               build tools/ci/container from a checkout
#   scripts/ci-image.sh --from IMAGE                  pull a published image, push it under that name
#   scripts/ci-image.sh --check                       exit 0 if the image is already in the registry
#   IMAGE_TAG=localhost:5000/other:2 scripts/ci-image.sh ...   use another name
set -euo pipefail
cd "$(dirname "$0")/.."
tag=${IMAGE_TAG:-localhost:5000/x70view-ci:1}
ctx_path=${CI_IMAGE_CONTEXT:-tools/ci/container}
dind() { docker compose exec -T dind docker "$@"; }

# localhost:5000/name:tag -> registry API check from inside dind (the registry listens there only).
in_registry() {
  local ref=${tag#localhost:5000/} name tagname
  name=${ref%:*}; tagname=${ref##*:}
  docker compose exec -T dind wget -qO- "http://127.0.0.1:5000/v2/${name}/tags/list" 2>/dev/null \
    | grep -q "\"${tagname}\""
}

docker compose up -d --wait dind registry >/dev/null 2>&1

case "${1:-}" in
  --check)
    in_registry
    exit $?
    ;;
  --from)
    src=${2:?usage: ci-image.sh --from IMAGE}
    dind pull "$src"
    dind tag "$src" "$tag"
    ;;
  --github)
    repo=${2:-justjake/x70view}
    ref=${3:-main}
    command -v gh >/dev/null || { echo "--github needs the gh CLI (mise install, or https://cli.github.com)" >&2; exit 1; }
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    # Download the build context directory, recursively, through the contents API.
    fetch_dir() { # repo-path local-dir
      mkdir -p "$2"
      gh api "repos/${repo}/contents/$1?ref=${ref}" --jq '.[] | .type + " " + .name' | while read -r type name; do
        case "$type" in
          file) gh api "repos/${repo}/contents/$1/${name}?ref=${ref}" -H "Accept: application/vnd.github.raw" > "$2/${name}" ;;
          dir) fetch_dir "$1/${name}" "$2/${name}" ;;
        esac
      done
    }
    if ! fetch_dir "$ctx_path" "$tmp/ctx" 2>"$tmp/err"; then
      echo "Could not read ${repo}/${ctx_path} at ${ref}: $(tail -1 "$tmp/err")" >&2
      echo "Is gh logged in as someone who can read ${repo}? (gh auth status)" >&2
      exit 1
    fi
    echo "Building ${tag} from ${repo}@${ref}:${ctx_path} (several minutes the first time)"
    tar -C "$tmp/ctx" -cf - . | dind build -t "$tag" -
    ;;
  ''|-h|--help)
    sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
  *)
    ctx="$1/$ctx_path"
    [ -f "$ctx/Dockerfile" ] || { echo "No Dockerfile at $ctx" >&2; exit 1; }
    echo "Building ${tag} from ${ctx} (several minutes the first time)"
    # Send the build context as a tar stream: dind cannot see this machine's files.
    tar -C "$ctx" -cf - . | dind build -t "$tag" -
    ;;
esac
dind push "$tag"
echo "Pushed $tag to the runners' registry."

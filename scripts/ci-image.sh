#!/bin/bash
# Put the job image into the runners' registry as localhost:5000/x70view-ci:1 (what x70view's
# pr-ci.yml pulls by default).
#
#   scripts/ci-image.sh ~/src/x70view           build tools/ci/container/Dockerfile from a checkout
#   scripts/ci-image.sh --from IMAGE            pull a published image and push it under that name
#   IMAGE_TAG=localhost:5000/other:2 scripts/ci-image.sh ...   use another name
set -euo pipefail
cd "$(dirname "$0")/.."
tag=${IMAGE_TAG:-localhost:5000/x70view-ci:1}
dind() { docker compose exec -T dind docker "$@"; }
docker compose up -d --wait dind registry >/dev/null

if [ "${1:-}" = --from ]; then
  src=${2:?usage: ci-image.sh --from IMAGE}
  dind pull "$src"
  dind tag "$src" "$tag"
else
  checkout=${1:?usage: ci-image.sh PATH_TO_X70VIEW | --from IMAGE}
  ctx="$checkout/tools/ci/container"
  [ -f "$ctx/Dockerfile" ] || { echo "No Dockerfile at $ctx" >&2; exit 1; }
  # Send the build context as a tar stream: dind cannot see this machine's files.
  tar -C "$ctx" -cf - . | dind build -t "$tag" -
fi
dind push "$tag"
echo "Pushed $tag to the runners' registry."

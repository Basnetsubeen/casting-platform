#!/usr/bin/env bash
# Print the ID the appliance's Docker will give a saved image. A newer Docker reports a different ID
# from `docker image inspect` (its manifest list), and the appliance would then refuse the image.
set -euo pipefail
configs=$(tar -xOf "${1:?Path to a docker save archive}" manifest.json | grep -oE '"Config":"[^"]*"')
id=$(sed -E 's#^"Config":"(blobs/sha256/)?([0-9a-f]{64})(\.json)?"$#\2#' <<<"$configs")
[[ "$id" =~ ^[0-9a-f]{64}$ ]] || { echo "error: $1 does not hold exactly one image" >&2; exit 1; }
echo "sha256:$id"

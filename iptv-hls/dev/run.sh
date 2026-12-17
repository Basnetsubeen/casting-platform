#!/bin/bash
# Dev: run iptv-hls in Debian with Debian's ffmpeg, a lavfi test input instead of multicast, and TCP on :4340.
set -euo pipefail
cd "$(dirname "$0")/.."
exec docker run --rm -it -p 4340:4340 -v "$PWD:/src:ro" \
  -e IPTV_HLS_TCP_PORT=4340 -e IPTV_HLS_TCP_HOST=0.0.0.0 -e IPTV_HLS_TEST_INPUT=1 \
  node:22-bookworm bash -c 'apt-get update -qq && apt-get install -y -qq ffmpeg >/dev/null && mkdir /app && cd /src && tar --exclude=node_modules -cf - . | tar -xf - -C /app && cd /app && npm ci --silent && npx tsx src/index.ts'

#!/bin/bash
# Real traffic through the real engine, service and units, in a container that acts as the gateway.
# Guest and office networks reach a small "internet" through it. Needs Docker; downloads the current threat rules.
#   npm run build && bash test/packets.sh [apps|threats|tls|files|fence|guard|own|defend|speed|tls-speed]
set -eu
cd "$(dirname "$0")/.."
docker build -q --target test -t security-packets engine >/dev/null
boxes=()
trap 'docker stop -t 5 "${boxes[@]}" >/dev/null' EXIT
# A script that breaks off halfway can still end with 0, so only its last line counts.
part() { docker exec "$1" timeout 300 bash /opt/security-service/test/packets/run.sh "$2" 2>&1 | sed "s/^/[$2] /" | tee /dev/stderr | grep -c "^\[$2\] ALL-PASS$" >/dev/null; }
parts=(${1:-apps threats tls files fence guard own defend})
for name in "${parts[@]}"; do
  boxes+=("$(docker run -d --rm --privileged --cgroupns=private --tmpfs /run --tmpfs /tmp -v "$PWD:/opt/security-service:ro" security-packets)")
done
set -o pipefail
# The engine needs about 1 GB with every threat rule, so only "apps", which loads none, runs beside another part.
beside=; status=0
for i in "${!parts[@]}"; do
  if [ "${parts[$i]}" = apps ] && [ ${#parts[@]} -gt 1 ]; then part "${boxes[$i]}" apps & beside=$!; else part "${boxes[$i]}" "${parts[$i]}" || status=1; fi
done
[ -z "$beside" ] || wait "$beside" || status=1
exit $status

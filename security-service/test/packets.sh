#!/bin/bash
# Real traffic through the real engine, service and units, in a container that acts as the gateway.
# Guest and office networks reach a small "internet" through it. Needs Docker; downloads the current threat rules.
#   npm run build && bash test/packets.sh [apps|threats|speed]
set -eu
cd "$(dirname "$0")/.."
docker build -q --target test -t security-packets engine >/dev/null
boxes=()
trap 'docker stop -t 5 "${boxes[@]}" >/dev/null' EXIT
part() { docker exec "$1" timeout 180 bash /opt/security-service/test/packets/run.sh "$2" | sed "s/^/[$2] /"; }
parts=(${1:-apps threats})
for name in "${parts[@]}"; do
  boxes+=("$(docker run -d --rm --privileged --cgroupns=private --tmpfs /run --tmpfs /tmp -v "$PWD:/opt/security-service:ro" security-packets)")
done
set -o pipefail
jobs=(); status=0
for i in "${!parts[@]}"; do part "${boxes[$i]}" "${parts[$i]}" & jobs+=($!); done
for job in "${jobs[@]}"; do wait "$job" || status=1; done
exit $status

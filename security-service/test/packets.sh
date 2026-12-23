#!/bin/bash
# Real traffic through the real engine, service and units, in a container that acts as the gateway.
# Guest and office networks reach a small "internet" through it. Needs Docker; downloads the current threat rules.
#   npm run build && bash test/packets.sh
set -eu
cd "$(dirname "$0")/.."
docker build -q --target test -t security-packets engine >/dev/null
boxes=()
trap 'docker kill "${boxes[@]}" >/dev/null' EXIT
part() { docker exec "$1" timeout 180 bash /opt/security-service/test/packets/run.sh "$2" | sed "s/^/[$2] /"; }
for name in apps threats; do
  boxes+=("$(docker run -d --rm --privileged --cgroupns=private --tmpfs /run --tmpfs /tmp -v "$PWD:/opt/security-service:ro" security-packets)")
done
set -o pipefail
part "${boxes[0]}" apps & first=$!
status=0; part "${boxes[1]}" threats || status=1
wait $first || status=1
exit $status

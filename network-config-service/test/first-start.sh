#!/bin/bash
# The real service on a new device that shows two ports at first and three after a restart.
# Run from network-config-service/ after npm run build (needs Docker, about 30 seconds):
#   docker run --rm --privileged -v "$PWD:/svc:ro" node:22-bookworm-slim bash /svc/test/first-start.sh
{ apt-get update -qq && apt-get install -y -qq --no-install-recommends iproute2 nftables curl; } >/dev/null 2>&1
for c in networkctl udevadm; do printf '#!/bin/sh\n' > /usr/local/bin/$c; chmod +x /usr/local/bin/$c; done
export NETWORK_CONFIG_SOCKET_PATH=/run/ncs/s.sock PORTS_CONFIG_PATH=/etc/ncs/ports.json; mkdir -p /run/ncs
F=$PORTS_CONFIG_PATH; FAILED=0
ok() { if [ "$2" = "$3" ]; then echo "PASS $1"; else echo "FAIL $1: $2"; tail -3 /tmp/log; FAILED=1; fi; }
port() { ip link add "$1" type dummy; ip link set "$1" up; }
# Starts the service, stops it again and prints which port does what.
start() {
  node /svc/dist/index.js > /tmp/log 2>&1 & local pid=$!
  for _ in $(seq 60); do curl -sf --unix-socket /run/ncs/s.sock http://x/health >/dev/null && break; sleep 0.25; done
  kill $pid; wait $pid 2>/dev/null
  node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).ports.map((p) => p.portId + "=" + p.role).join(" ")' $F
}
STAND_IN="port1=WAN port2=HOTSPOT port3=VLAN_TRUNK port4=SPARE port5=CORPORATE port6=SPARE"
port port1; port port2
ok "two ports: runs on the usual six-port layout" "$(start)" "$STAND_IN"
ok "two ports: the same after another start" "$(start)" "$STAND_IN"
port port3
ok "a third port: sets itself up, with management on it" "$(start)" "port1=WAN port2=HOTSPOT port3=CORPORATE"
ok "a third port: the same after another start" "$(start)" "port1=WAN port2=HOTSPOT port3=CORPORATE"
rm -f $F $F.*; ip link del port3; start >/dev/null
node -e 'const fs = require("fs"), f = process.argv[1], c = JSON.parse(fs.readFileSync(f)); c.ports[2].vlanIds = [31]; fs.writeFileSync(f, JSON.stringify(c))' $F
port port3
ok "a layout somebody changed stays as they left it" "$(start)" "$STAND_IN"
exit $FAILED

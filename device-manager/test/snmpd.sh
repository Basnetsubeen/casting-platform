#!/bin/sh
# Reads a real snmpd in a container, over SNMPv3 and v2c. Needs Docker. Leaves nothing behind.
set -eu
cd "$(dirname "$0")/.."
name="equipment-snmpd-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1' EXIT
docker run -d --rm --name "$name" -p 127.0.0.1:16162:161/udp --entrypoint sh "${SNMP_IMAGE:-casting-services-snmp:local}" -c '
  mkdir -p /tmp/s && printf "createUser monitor SHA-256 auth-secret-1 AES priv-secret-1\nrouser monitor priv\nrocommunity hotel-read default\nsysName core\nsysLocation Riser\n" > /tmp/s/snmpd.conf
  export SNMP_PERSISTENT_DIR=/tmp/s; exec snmpd -f -Lo -C -c /tmp/s/snmpd.conf -p /tmp/s/pid udp:161' >/dev/null
sleep 2
node node_modules/tsx/dist/cli.mjs test/snmpd.mts

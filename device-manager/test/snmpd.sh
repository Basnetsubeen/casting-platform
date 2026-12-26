#!/bin/sh
# A real snmpd in a container, over SNMPv3 and v2c: reading, and switching a socket's power off and on. Needs Docker. Leaves nothing behind.
set -eu
cd "$(dirname "$0")/.."
name="equipment-snmpd-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1' EXIT
docker run -d --rm --user 0 --cap-add NET_ADMIN --name "$name" -p 127.0.0.1:16162:161/udp --entrypoint sh "${SNMP_IMAGE:-casting-services-snmp:local}" -c '
  mkdir -p /tmp/s && printf "createUser monitor SHA-256 auth-secret-1 AES priv-secret-1\nrouser monitor priv\ncreateUser hotel SHA-256 auth-secret-1 AES priv-secret-1\nview power included .1.3.6.1.2.1.105.1.1.1.3\nview power included .1.3.6.1.2.1.2.2.1.7\nview power included .1.3.6.1.2.1.17.7.1.4.3.1.2\nview all included .1\naccess-placeholder\nrocommunity hotel-read default\nsysName core\nsysLocation Riser\npass .1.3.6.1.2.1.105 /bin/sh /tmp/s/poe\npass .1.3.6.1.2.1.17.7.1.4.3.1 /bin/sh /tmp/s/vlan\n" | sed "s/^access-placeholder$/group g usm hotel\naccess g \"\" usm priv exact all power none/" > /tmp/s/snmpd.conf
  echo 1 > /tmp/s/admin
  # One powered socket, 1.5: may it give power, and does it.
  cat > /tmp/s/poe <<"POE"
P=.1.3.6.1.2.1.105.1.1.1; a=$(cat /tmp/s/admin); say() { echo "$1"; echo integer; echo "$2"; }
state() { [ "$a" = 1 ] && echo 3 || echo 1; }
case "$1 $2" in
  "-s $P.3.1.5") echo "$4" > /tmp/s/admin;;
  "-g $P.3.1.5") say $P.3.1.5 "$a";;
  "-g $P.6.1.5") say $P.6.1.5 "$(state)";;
  "-n $P.6.1.5"*|"-n $P.7"*) ;;
  "-n $P.3.1.5"*|"-n $P.6"*) say $P.6.1.5 "$(state)";;
  "-n "*) say $P.3.1.5 "$a";;
esac
POE
  # Which sockets carry VLAN 20: 1 and 24 of 24.
  printf "80 00 01" > /tmp/s/egress
  cat > /tmp/s/vlan <<"VLAN"
V=.1.3.6.1.2.1.17.7.1.4.3.1; say() { echo "$1"; echo octet; echo "$2"; }
case "$1 $2" in
  "-s $V.2.20") shift 3; echo "$*" | tr -d "\"" > /tmp/s/egress;;
  "-g $V.2.20") say $V.2.20 "$(cat /tmp/s/egress)";;
  "-g $V.3.20"|"-g $V.4.20") say $2 "00 00 00";;
  "-n $V.2.20"*|"-n $V.3"*|"-n $V.4"*) ;;
  "-n "*) say $V.2.20 "$(cat /tmp/s/egress)";;
esac
VLAN
  export SNMP_PERSISTENT_DIR=/tmp/s; exec snmpd -f -Lo -C -c /tmp/s/snmpd.conf -p /tmp/s/pid udp:161' >/dev/null
sleep 2
node node_modules/tsx/dist/cli.mjs test/snmpd.mts || { docker logs "$name" 2>&1 | tail -15; exit 1; }

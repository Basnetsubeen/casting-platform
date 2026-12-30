#!/bin/bash
# Real systemd-networkd and a real LACP partner: a live trunk becomes a joined link, loses a cable, and goes back.
# Run from network-config-service/ (needs Docker, about 40 seconds):
#   npx tsx test/print-joined.mts /tmp/joined
#   docker run --rm --privileged -v /tmp/joined:/j:ro -v "$PWD/test/joined-ports.sh:/t.sh:ro" debian:12-slim timeout 110 bash /t.sh
command -v networkctl >/dev/null && command -v dbus-daemon >/dev/null || { apt-get update -qq && apt-get install -y -qq --no-install-recommends systemd dbus iproute2 iputils-ping; } >/dev/null 2>&1
N=/etc/systemd/network; FAILED=0
ok() { if eval "$2"; then echo "PASS $1"; else echo "FAIL $1"; FAILED=1; fi; }
reaches() { for _ in $(seq 24); do ping -c1 -W1 10.20.120.2 >/dev/null 2>&1 && return 0; sleep 0.25; done; return 1; }
S="ip netns exec sw"; ip netns add sw
for i in 3 4; do ip link add port$i type veth peer name s$i; ip link set s$i netns sw; $S ip link set s$i up; done
# $1: single, lacp or plain (a switch that knows nothing about the join)
switch() {
  $S ip link del v120 2>/dev/null; $S ip link del swbond 2>/dev/null
  local on=s3
  if [ "$1" != single ]; then
    on=swbond; if [ "$1" = lacp ]; then $S ip link add swbond type bond mode 802.3ad miimon 100; else $S ip link add swbond type bridge; fi
    for i in 3 4; do $S ip link set s$i down; $S ip link set s$i master swbond; $S ip link set s$i up; done; $S ip link set swbond up
  else for i in 3 4; do $S ip link set s$i up; done; fi
  $S ip link add link $on name v120 type vlan id 120; $S ip addr add 10.20.120.2/24 dev v120; $S ip link set v120 up
}
# The same order as Gateway.install: new files, reload, delete what moved, start networkd again.
restart() { kill %1; wait %1; start; }
start() { /lib/systemd/systemd-networkd >>/log 2>&1 & }
apply() {
  rm -f $N/10-* $N/15-* $N/20-*; cp /j/$1/*.net* $N/; networkctl reload
  while read -r link; do [ -e /sys/class/net/$link ] && networkctl delete $link; done < /j/$1/delete
  [ "$1" = moved ] || restart
}
mkdir -p $N /run/systemd/netif /run/dbus; cp /j/alone/*.net* $N/; dbus-daemon --system --fork
# Without a device manager, networkd only sets ports up when /sys is read-only, as in a container.
mount -o remount,ro /sys; start
switch single; ok "one cable carries the VLAN" reaches
switch lacp; apply lacp; ok "the VLAN moves onto the joined link" reaches
ok "it sits on the joined link" 'ip -o link show vlan120 | grep -q "vlan120@lag3"'
ok "both ports joined the switch" '[ "$(grep -A9 "Slave Interface" /proc/net/bonding/lag3 | grep "Aggregator ID" | sort -u | wc -l)" = 1 ]'
$S ip link set s3 down; sleep 0.4; ok "a pulled cable is not noticed by devices" 'ping -c4 -i0.3 -W1 10.20.120.2 | grep -q " [34] received"'
ok "the missing cable shows" 'grep -A1 "Interface: port3" /proc/net/bonding/lag3 | grep -q "Status: down"'
$S ip link set s3 up
switch plain; apply backup; ok "one at a time works with a plain switch" reaches
ok "the mode really changed" 'grep -q active-backup /proc/net/bonding/lag3'
$S ip link set s3 down; sleep 0.4; ok "the spare cable takes over" reaches; $S ip link set s3 up
networkctl delete lag3; restart; ok "a half-finished change is undone" reaches
switch single; apply again; ok "the VLAN goes back to one port" reaches
ok "nothing is left behind" '[ ! -e /sys/class/net/lag3 ] && ip -o link show vlan120 | grep -q "vlan120@port3"'
$S ip link del v120; $S ip link add link s4 name v120 type vlan id 120; $S ip addr add 10.20.120.2/24 dev v120; $S ip link set v120 up
apply moved; networkctl reconfigure $(cat /j/moved/rebuild); ok "the VLAN moves to another port without starting networkd again" reaches
ok "it sits on the other port" 'ip -o link show vlan120 | grep -q "vlan120@port4"'
[ $FAILED = 0 ] && echo ALL-PASS || { tail -30 /log; exit 1; }

#!/bin/sh
# Real-kernel check of guest speed limits with 2,000 devices signed in.
# Run from portal-service/ (needs Docker, under a minute):
#   npx tsx test/print-shaping.mts /tmp/shape
#   docker run --rm --privileged -v /tmp/shape:/shape:ro -v "$PWD/test/shaping.sh:/t.sh:ro" alpine:3.20 sh /t.sh
set -e
command -v iperf3 >/dev/null || apk add -q iproute2 iproute2-tc iperf3
quiet() { "$@" 2>&1 | grep -v "quantum of class" || true; }
ip netns add guest; ip link add port2 type veth peer name g0 netns guest
ip addr add 10.10.0.1/20 dev port2; ip link set port2 up
ip -n guest addr add 10.10.9.37/20 dev g0; ip -n guest addr add 10.10.1.99/20 dev g0; ip -n guest link set g0 up; ip -n guest link set lo up
# Docker Desktop's kernel has no ifb device. Uploads then go unmeasured, but their rules must still load.
ip link add ifb-guest type ifb 2>/dev/null || { ip link add ifb-guest type dummy; NO_IFB=1; }
quiet sh -e /shape/setup.sh
[ -z "$NO_IFB" ] || tc qdisc del dev port2 ingress
mkdir /cmds; cp /shape/* /cmds
if ! tc qdisc add dev lo root fq_codel 2>/dev/null; then echo "fair queueing inside each guest: NOT TESTED, this kernel has no fq_codel"; sed -i /fq_codel/d /cmds/add; fi
now() { cut -d" " -f1 /proc/uptime | tr -d .; } # hundredths of a second
batch() { start=$(now); tc -batch /cmds/$1 2>/tmp/err || { grep -v "quantum of class" /tmp/err | head -5; echo "FAIL: $1 refused"; exit 1; }; echo "$1: 2000 devices in $(( ($(now) - start) * 10 )) ms"; }
ip netns exec guest iperf3 -s -D >/dev/null; sleep 0.5
# Mbps the gateway sees to (or with -R from) one guest address
mbps() { iperf3 -c $1 $2 -t 3 -O 1 -J | awk -F: '/"bits_per_second"/{b=$2} END{printf "%d\n", b/1e6}'; }
expect() { echo "$1: $2 Mbps"; [ "$2" -ge "$3" ] && [ "$2" -le "$4" ] || { echo "FAIL: expected $3 to $4"; exit 1; }; }
batch add
expect "download, 10 Mbps plan" $(mbps 10.10.9.37) 8 11
if [ -n "$NO_IFB" ]; then echo "upload: NOT MEASURED, this kernel has no ifb"; else expect "upload, 5 Mbps plan" $(mbps 10.10.9.37 -R) 3 6; fi
batch slower
expect "download after every guest was slowed to 4" $(mbps 10.10.9.37) 3 5
batch lift
expect "download with the limit lifted (2,000 other guests listed)" $(mbps 10.10.9.37) 1000 99999
pps=$(iperf3 -c 10.10.9.37 -u -b 0 -l 256 -t 3 -J | awk -F: '/"packets"/{p=$2+0} END{printf "%d", p/3}')
echo "small packets: $pps a second"; [ "$pps" -ge 200000 ] || { echo "FAIL: the lookup is slow"; exit 1; }
batch remove
[ -z "$(tc class show dev port2 | grep -v 'classid 1:1 \|htb 1:1 ')" ] || { echo "FAIL: classes left behind"; exit 1; }
[ -z "$(tc filter show dev port2 parent 1: prio 2 | grep 'match 0a0a')" ] || { echo "FAIL: filters left behind"; exit 1; }
echo "ALL PASSED"

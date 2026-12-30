#!/bin/bash
# A real PPPoE provider on a VLAN, a real DHCP modem and a phone that is plugged in and out: the lines get their addresses, back each other up, and a
# speed test or VPN reply leaves on its own line. Run from network-config-service/ (needs Docker, about 40 seconds):
#   npx tsc --outDir /tmp/auto/dist && cp src/probe.py /tmp/auto/dist/ && npx tsx test/print-auto-lines.mts /tmp/auto
#   docker run --rm --privileged -v /tmp/auto:/auto:ro -v "$PWD/node_modules:/auto-deps/node_modules:ro" -v "$PWD/test/auto-lines.sh:/t.sh:ro" node:22-bookworm-slim timeout 300 bash /t.sh
set -e
command -v pppoe-server >/dev/null || { apt-get update -qq && apt-get install -y -qq systemd iproute2 nftables ppp pppoe dnsmasq-base python3-minimal iputils-ping; } >/dev/null 2>&1
ip link del eth0 2>/dev/null || true
FAILED=0
is() { [ "$2" = "$3" ] && echo "PASS $1: $2" || { echo "FAIL $1: got $2, want $3"; FAILED=1; }; }
for n in isp modem phone guest; do ip netns add $n; ip -n $n link set lo up; done
join() { ip link add $1 type veth peer name $3; ip link set $1 netns $2; ip -n $2 link set $1 up; ip link set $3 up; }
join i1 isp port1; join m4 modem port4; join g2 guest port2
# The phone gives the port no carrier to lose: unplugged, the interface itself is gone.
plug_in() { join u7 phone port7; ip -n phone addr add 192.168.42.129/24 dev u7; ip netns exec phone dnsmasq --port=0 --interface=u7 --dhcp-range=192.168.42.20,192.168.42.20,2m --dhcp-leasefile=/tmp/lp --pid-file=/tmp/dp; }
unplug() { kill "$(cat /tmp/dp)"; ip link del port7; rm -f /tmp/lp; }
ip -n isp link add link i1 name i1.35 type vlan id 35; ip -n isp link set i1.35 up
ip -n modem addr add 192.168.8.1/24 dev m4; ip -n guest addr add 10.10.20.50/24 dev g2; ip -n guest route add default via 10.10.20.1
for w in isp modem phone; do ip -n $w addr add 192.0.2.80/32 dev lo; done
# The provider: PPPoE with a name and password. The modem: DHCP.
mkdir -p /run/ppp; [ -c /dev/ppp ] || mknod /dev/ppp c 108 0
printf '"hotel@isp.example" * "pa\\"ss\\\\word 1" *\n' > /etc/ppp/chap-secrets
printf 'auth\nrequire-chap\nlcp-echo-interval 5\nms-dns 9.9.9.9\nnoipv6\nmtu 1492\n' > /etc/ppp/pppoe-server-options
ip netns exec isp pppoe-server -I i1.35 -L 100.64.0.1 -R 100.64.0.2 -N 5
ip netns exec modem dnsmasq --port=0 --interface=m4 --dhcp-range=192.168.8.20,192.168.8.20,2m --dhcp-leasefile=/tmp/l --pid-file=/tmp/d
plug_in
cat > /serve.py <<'PY'
import socketserver, sys, threading
class H(socketserver.BaseRequestHandler):
    def handle(self): self.request.sendall(f"{sys.argv[1]} {self.client_address[0]}".encode())
socketserver.ThreadingTCPServer.allow_reuse_address = True
socketserver.ThreadingTCPServer(("0.0.0.0", 443), H).serve_forever()
PY
cat > /ask.py <<'PY'
import os, socket
try:
    with socket.create_connection(("192.0.2.80", 443), 2, (os.environ["FROM"], 0) if "FROM" in os.environ else None) as s:
        if "MSS" in os.environ: print(s.getsockopt(socket.IPPROTO_TCP, socket.TCP_MAXSEG))
        else: print(s.recv(99).decode())
except OSError: print("offline")
PY
ip netns exec isp python3 /serve.py provider & ip netns exec modem python3 /serve.py modem & ip netns exec phone python3 /serve.py phone &
echo 1 > /proc/sys/net/ipv4/ip_forward; echo 2 > /proc/sys/net/ipv4/conf/all/rp_filter
cp /auto/network/* /etc/systemd/network/; mkdir -p /run/systemd/netif /etc/ppp/peers; install -m 600 /auto/peer /etc/ppp/peers/hotel-1
nft -f /auto/rules.nft
mount -o remount,ro /sys
/lib/systemd/systemd-networkd > /networkd.log 2>&1 &
# Dialled again whenever it stops, as hotel-pppoe@.service does.
(while :; do pppd call hotel-1 nodetach || true; sleep 2; done) > /pppd.log 2>&1 &
# The product's own line check, at its own speed.
cp -r /auto/dist /auto-deps/dist
cat > /auto-deps/run.mjs <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
import { Uplinks } from "./dist/uplinks.js"; import { SystemCommandRunner } from "./dist/apply.js";
const c = JSON.parse(readFileSync("/auto/plan.json", "utf8")), up = new Uplinks(new SystemCommandRunner());
for (;;) { await up.refresh(c).catch((e) => console.error(e.message)); writeFileSync("/links", up.snapshot().links.map((l) => l.id + (l.active ? " in use" : l.healthy ? " ready" : " down")).join(", ")); await new Promise((r) => setTimeout(r, 250)); }
JS
echo '{"type":"module"}' > /auto-deps/package.json
node /auto-deps/run.mjs > /check.log 2>&1 &
wait_for() { for i in $(seq 80); do [ "$(cat /links 2>/dev/null)" = "$1" ] && return; sleep 0.25; done; }
now() { cat /links 2>/dev/null; }
ask() { ip netns exec guest python3 /ask.py; }
wait_for "port1 in use, port4 ready, port7 ready"
is "both lines come up, and the first one is used" "$(now)" "port1 in use, port4 ready, port7 ready"
is "guests go out over PPPoE" "$(ask)" "provider 100.64.0.2"
is "connections leave room for the PPPoE header" "$(MSS=1 ask)" "1440"
is "no default route slips past the line check" "$(ip -4 route show default | grep -vc 'proto 196' || true)" "0"
is "a test bound to the second line uses the second line" "$(FROM=192.168.8.20 python3 /ask.py)" "modem 192.168.8.20"
is "and one bound to the first uses the first" "$(FROM=100.64.0.2 python3 /ask.py)" "provider 100.64.0.2"
ip -n isp link set i1.35 down
wait_for "port1 down, port4 in use, port7 ready"
is "the provider goes silent" "$(now)" "port1 down, port4 in use, port7 ready"
is "guests carry on over the modem" "$(ask)" "modem 192.168.8.20"
ip -n modem link set m4 down
wait_for "port1 down, port4 down, port7 in use"
is "the modem stops too" "$(now)" "port1 down, port4 down, port7 in use"
is "guests carry on over the phone" "$(ask)" "phone 192.168.42.20"
unplug
wait_for "port1 down, port4 down, port7 down"
is "the phone is unplugged" "$(now)" "port1 down, port4 down, port7 down"
plug_in
wait_for "port1 down, port4 down, port7 in use"
is "the phone is plugged in again and used by itself" "$(now), $(ask)" "port1 down, port4 down, port7 in use, phone 192.168.42.20"
ip -n modem link set m4 up
ip -n isp link set i1.35 up
for i in $(seq 200); do [ "$(now)" = "port1 in use, port4 ready, port7 ready" ] && break; sleep 0.25; done
is "the provider comes back and is dialled again" "$(now)" "port1 in use, port4 ready, port7 ready"
is "guests are back on the first line" "$(ask | cut -d' ' -f1)" "provider"
grep -q 'pa"ss' /pppd.log && { echo "FAIL the password is in the log"; FAILED=1; } || echo "PASS the password is not in the log"
[ $FAILED = 0 ] && echo ALL-PASS || { tail -25 /pppd.log; tail -5 /check.log; grep port7 /networkd.log | tail -8; tail -5 /networkd.log; ip -4 rule; ip -4 route show table all | grep -v local; }
exit $FAILED

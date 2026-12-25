#!/bin/bash
# Real-kernel check of the switches on each network: sign-in page, NAT, DHCP and off.
# Run from network-config-service/ (needs Docker, about 30 seconds):
#   npx tsx test/print-switches.mts /tmp/sw
#   docker run --rm --privileged -v /tmp/sw:/c:ro -v "$PWD/test/switches.sh:/t.sh:ro" debian:12-slim timeout 170 bash /t.sh
set -e
{ apt-get update -qq && apt-get install -y -qq nftables iproute2 python3-minimal dnsmasq-base busybox; } >/dev/null 2>&1
for n in wan guest lobby bad conf servers old staff gw; do ip netns add $n; ip -n $n link set lo up; done
G="ip netns exec gw"
join() { ip link add $1 type veth peer name $3; ip link set $1 netns $2; ip link set $3 netns gw; ip -n $2 addr add $4 dev $1; ip -n $2 link set $1 up; ip -n gw addr add $5 dev $3 2>/dev/null || true; ip -n gw link set $3 up; }
join w wan port1 198.51.100.1/28 198.51.100.2/28
join g0 guest port2 10.10.20.50/24 10.10.20.1/24
join p0 servers vlan130 10.30.0.50/24 10.30.0.1/24
join o0 old vlan140 10.40.0.50/24 10.40.0.1/24
join s0 staff port5 10.10.40.10/24 10.10.40.1/24
join c0 conf vlan150 10.50.0.50/24 10.50.0.1/24
# Two devices share the lobby network. Staff blocked one of them.
ip -n gw link add vlan120 type bridge; ip -n gw addr add 10.20.0.1/24 dev vlan120; ip -n gw link set vlan120 up
for d in "lobby l0 50" "bad b0 51"; do set -- $d; ip link add $2 type veth peer name x$2; ip link set $2 netns $1; ip link set x$2 netns gw; ip -n gw link set x$2 master vlan120; ip -n gw link set x$2 up; ip -n $1 addr add 10.20.0.$3/24 dev $2; done
ip -n bad link set b0 address 02:00:00:00:00:66; ip -n lobby link set l0 up; ip -n bad link set b0 up
for n in "guest 10.10.20.1" "lobby 10.20.0.1" "bad 10.20.0.1" "servers 10.30.0.1" "old 10.40.0.1" "staff 10.10.40.1" "conf 10.50.0.1"; do ip -n ${n% *} route add default via ${n#* }; done
ip -n wan addr add 192.0.2.80/32 dev lo; ip -n wan route add 10.30.0.0/24 via 198.51.100.2
$G sh -c "echo 1 > /proc/sys/net/ipv4/ip_forward"; $G ip route add default via 198.51.100.1
$G nft -f /c/rules.nft; $G nft -f /c/portal.nft; $G nft -f /c/portal.nft; $G sh /c/shape.sh 2>/dev/null || true # Docker Desktop's kernel has no ifb, so only downloads are shaped here
$G dnsmasq --conf-file=/c/dnsmasq.conf --pid-file=/tmp/gw.pid
cat > /serve.py <<'PY'
import socketserver, sys, threading
class H(socketserver.BaseRequestHandler):
    def handle(self): self.request.sendall(f"{sys.argv[1]} {self.client_address[0]}".encode())
socketserver.ThreadingTCPServer.allow_reuse_address = True
for port in map(int, sys.argv[2:]): threading.Thread(target=socketserver.ThreadingTCPServer(("0.0.0.0", port), H).serve_forever).start()
PY
cat > /ask.py <<'PY'
import socket, sys
try:
    with socket.create_connection((sys.argv[1], int(sys.argv[2])), 2) as s: s.settimeout(2); print(s.recv(99).decode())
except OSError: print("blocked")
PY
ip netns exec wan python3 /serve.py web 80 443 & ip netns exec old python3 /serve.py old 443 & ip netns exec servers python3 /serve.py servers 443 &
$G python3 /serve.py page 8080 & sleep 1; FAILED=0
is() { [ "$2" = "$3" ] && echo "PASS $1: $2" || { echo "FAIL $1: got $2, want $3"; FAILED=1; }; }
ask() { ip netns exec $1 python3 /ask.py $2 $3; }
# dnsmasq first checks for three seconds that nobody uses the address.
lease() { ip netns exec $1 busybox udhcpc -i $2 -n -q -t 8 -T 1 -s /bin/true >/dev/null 2>&1 && echo given || echo none; }
is "a guest network with sign-in stays closed" "$(ask guest 192.0.2.80 443)" "blocked"
is "and shows the page" "$(ask guest 192.0.2.80 80)" "page 10.10.20.50"
is "without sign-in a guest is straight online" "$(ask lobby 192.0.2.80 443)" "web 198.51.100.2"
is "and sees websites, not the page" "$(ask lobby 192.0.2.80 80)" "web 198.51.100.2"
is "a device staff blocked stays blocked there" "$(ask bad 192.0.2.80 443)" "blocked"
is "guests without sign-in still can't reach the staff network" "$(ask lobby 10.10.40.10 443)" "blocked"
is "NAT off: the internet side sees the device's own address" "$(ask servers 192.0.2.80 443)" "web 10.30.0.50"
is "and nobody outside can open a connection to it" "$(ask wan 10.30.0.50 443)" "blocked"
is "other networks still share the line's address" "$(ask staff 192.0.2.80 443)" "web 198.51.100.2"
is "a network that is off has no internet" "$(ask old 192.0.2.80 443)" "blocked"
is "and can't be reached, even with a policy that allows it" "$(ask staff 10.40.0.50 443)" "blocked"
is "DHCP on gives an address" "$(lease guest g0)" "given"
is "DHCP on, without sign-in, gives one too" "$(lease lobby l0)" "given"
is "DHCP off gives none" "$(lease conf c0)" "none"
is "the shared speed budget is in place" "$($G tc class show dev vlan120 | grep -c '1:fffe.*ceil 20Mbit')" "1"
[ $FAILED = 0 ] && echo ALL-PASS
[ $FAILED = 0 ]

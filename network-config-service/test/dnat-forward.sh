#!/bin/sh
# Real-kernel check that the generated forward rules still match after a Docker-style DNAT.
# Unit tests only check strings; this proves a guest can reach published ports and not the CMS,
# and that one address flooding new connections is cut off while another still gets through.
# Run from network-config-service/ (needs Docker; works on macOS via Docker Desktop's VM):
#   npx tsx test/print-ruleset.mts > /tmp/r.nft
#   docker run --rm --privileged -v /tmp/r.nft:/r.nft:ro -v "$PWD/test/dnat-forward.sh:/t.sh:ro" debian:bookworm-slim /t.sh
set -e
apt-get update -qq >/dev/null && apt-get install -y -qq nftables iproute2 netcat-openbsd python3-minimal >/dev/null 2>&1
for n in client gw app; do ip netns add $n; done
ip link add c0 type veth peer name port2; ip link set c0 netns client; ip link set port2 netns gw
ip link add a0 type veth peer name br-test; ip link set a0 netns app; ip link set br-test netns gw
ip -n client addr add 10.10.20.50/24 dev c0; ip -n client link set c0 up; ip -n client link set lo up
ip -n client route add default via 10.10.20.1
ip -n gw addr add 10.10.20.1/24 dev port2; ip -n gw link set port2 up
ip -n gw addr add 172.18.0.1/24 dev br-test; ip -n gw link set br-test up; ip -n gw link set lo up
ip -n app addr add 172.18.0.2/24 dev a0; ip -n app link set a0 up; ip -n app link set lo up
ip -n app route add default via 172.18.0.1
ip netns exec gw sh -c "echo 1 > /proc/sys/net/ipv4/ip_forward"
ip netns exec gw nft -f /r.nft
# What Docker does for published ports: DNAT to the container before the forward hook.
ip netns exec gw nft -f - <<'NFT'
table ip dockerlike {
  chain pre {
    type nat hook prerouting priority -100;
    tcp dport { 3000, 4000, 4100, 5173 } dnat to 172.18.0.2
  }
}
NFT
for p in 3000 4000 4100 5173; do ip netns exec app nc -lk $p >/dev/null 2>&1 & done
sleep 1
check() { if ip netns exec client nc -z -w2 10.10.20.1 $1; then r=open; else r=blocked; fi
  [ "$r" = "$2" ] && echo "PASS guest -> gateway:$1 $r" || { echo "FAIL guest -> gateway:$1 got $r want $2"; FAILED=1; }; }
FAILED=0
check 5173 open; check 4000 open; check 4100 open; check 3000 blocked

# Flood limits. Each datagram or connection comes from a new port, so each one is a new connection.
ip netns add wan; ip link add w0 type veth peer name port1; ip link set w0 netns wan; ip link set port1 netns gw
ip -n wan addr add 198.51.100.9/24 dev w0; ip -n wan addr add 198.51.100.10/24 dev w0; ip -n wan link set w0 up
ip -n gw addr add 198.51.100.1/24 dev port1; ip -n gw link set port1 up
ip -n client addr add 10.10.20.51/24 dev c0
cat > /flood.py <<'PY'
import socket, sys
kind, source, target, port, count = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]), int(sys.argv[5])
opened = 0
for _ in range(count):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM if kind == "udp" else socket.SOCK_STREAM)
    s.settimeout(0.05)
    s.bind((source, 0))
    try:
        s.connect((target, port)); s.send(b"x"); opened += 1
    except OSError: pass
    s.close()
print(opened)
PY
cat > /count.py <<'PY'
import socket, collections
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 8 << 20)
s.bind(("10.10.20.1", 53)); s.settimeout(4)
seen = collections.Counter()
try:
    while True: seen[s.recvfrom(9)[1][0]] += 1
except TimeoutError: print(seen["10.10.20.50"], seen["10.10.20.51"])
PY
ip netns exec gw python3 /count.py > /counted & COUNT=$!
sleep 1
ip netns exec client python3 /flood.py udp 10.10.20.50 10.10.20.1 53 6000 >/dev/null
ip netns exec client python3 /flood.py udp 10.10.20.51 10.10.20.1 53 50 >/dev/null
wait $COUNT; read FLOOD CALM < /counted
[ "$FLOOD" -ge 1000 ] && [ "$FLOOD" -lt 4000 ] && [ "$CALM" = 50 ] && echo "PASS guest flood cut to $FLOOD of 6000, other guest $CALM of 50" \
  || { echo "FAIL guest flood $FLOOD of 6000, other guest $CALM of 50"; FAILED=1; }
ip netns exec gw nc -lk 22 >/dev/null 2>&1 &
sleep 1
TRIED=$(ip netns exec wan python3 /flood.py tcp 198.51.100.9 198.51.100.1 22 120)
OTHER=$(ip netns exec wan python3 /flood.py tcp 198.51.100.10 198.51.100.1 22 5)
[ "$TRIED" -ge 55 ] && [ "$TRIED" -lt 80 ] && [ "$OTHER" = 5 ] && echo "PASS SSH flood cut to $TRIED of 120, other address $OTHER of 5" \
  || { echo "FAIL SSH flood $TRIED of 120, other address $OTHER of 5"; FAILED=1; }
[ $FAILED = 0 ] && echo ALL-PASS
[ $FAILED = 0 ]

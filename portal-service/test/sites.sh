#!/bin/sh
# Real-kernel check that a guest who has not signed in reaches a listed website, and nothing else.
# Run from portal-service/ (needs Docker; works on macOS via Docker Desktop's VM):
#   mkdir -p /tmp/sites && npx tsx test/print-sites.mts /tmp/sites
#   docker run --rm --privileged -v /tmp/sites:/c:ro -v "$PWD/test/sites.sh:/t.sh:ro" debian:bookworm-slim sh /t.sh
set -e
apt-get update -qq >/dev/null && apt-get install -y -qq nftables iproute2 netcat-openbsd dnsmasq-base dnsutils >/dev/null 2>&1
for n in guest gw wan; do ip netns add $n; done
ip link add g0 type veth peer name port2; ip link set g0 netns guest; ip link set port2 netns gw
ip link add w0 type veth peer name port1; ip link set w0 netns wan; ip link set port1 netns gw
ip -n guest addr add 10.10.20.50/24 dev g0; ip -n guest link set g0 up; ip -n guest link set lo up
ip -n guest route add default via 10.10.20.1
ip -n gw addr add 10.10.20.1/24 dev port2; ip -n gw link set port2 up; ip -n gw link set lo up
ip -n gw addr add 198.18.0.1/24 dev port1; ip -n gw link set port1 up; ip -n gw route add default via 198.18.0.2
for a in 198.18.0.2/24 203.0.113.10/32 203.0.113.11/32 192.168.99.1/32; do ip -n wan addr add $a dev w0; done
ip -n wan link set w0 up; ip -n wan link set lo up; ip -n wan route add default via 198.18.0.1
ip netns exec gw sh -c "echo 1 > /proc/sys/net/ipv4/ip_forward"
# The internet's DNS server. The last name answers with a private address.
ip netns exec wan dnsmasq --conf-file=/dev/null --no-resolv --no-hosts --pid-file=/tmp/wan.pid --local-ttl=2 \
  --address=/login.example.com/203.0.113.10 --address=/other.example.org/203.0.113.11 \
  --address=/inside.login.example.com/192.168.99.1
ip netns exec wan nc -lk 443 >/dev/null 2>&1 &
ip netns exec wan nc -lk 8443 >/dev/null 2>&1 &
ip netns exec gw nft -f /c/portal.nft; ip netns exec gw nft -f /c/sites.nft
ip netns exec gw dnsmasq --conf-file=/c/dnsmasq.conf --pid-file=/tmp/gw.pid
sleep 1
FAILED=0
ask() { ip netns exec guest dig +short +time=2 +tries=1 @10.10.20.1 "$1"; }
is() { [ "$2" = "$3" ] && echo "PASS $1: $2" || { echo "FAIL $1: got $2, want $3"; FAILED=1; }; }
reach() { if ip netns exec guest nc -z -w2 "$1" "$2"; then echo open; else echo blocked; fi; }
is "listed website before anyone looks it up" "$(reach 203.0.113.10 443)" blocked
is "listed website's address" "$(ask www.login.example.com)" 203.0.113.10
is "listed website" "$(reach 203.0.113.10 443)" open
is "listed website, another port" "$(reach 203.0.113.10 8443)" blocked
is "other website's address" "$(ask other.example.org)" 203.0.113.11
is "other website" "$(reach 203.0.113.11 443)" blocked
is "listed name with a private address" "$(ask inside.login.example.com)" 192.168.99.1
is "private address" "$(reach 192.168.99.1 443)" blocked
is "hotel's own name" "$(ask tv.hotel.example)" 10.50.0.5
ip netns exec gw nft -f /c/portal.nft
is "listed website after another guest signs in" "$(reach 203.0.113.10 443)" open
[ $FAILED = 0 ] && echo ALL-PASS
[ $FAILED = 0 ]

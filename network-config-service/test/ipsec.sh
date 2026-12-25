#!/bin/bash
# Real-kernel check of an IPsec link with a second strongSwan that is set up like another maker's firewall.
# Run from network-config-service/ (needs Docker, about 40 seconds):
#   npx tsx test/print-ipsec.mts /tmp/ipsec
#   docker run --rm --privileged -v /tmp/ipsec:/x:ro -v "$PWD/../os-image/live-build-config/config/includes.chroot/etc/strongswan.d/hotel.conf:/hotel.conf:ro" -v "$PWD/test/ipsec.sh:/t.sh:ro" debian:12-slim timeout 170 bash /t.sh
set -e
command -v swanctl >/dev/null || { apt-get update -qq && apt-get install -y -qq --no-install-recommends nftables iproute2 python3 charon-systemd strongswan-swanctl libstrongswan-standard-plugins iputils-ping tcpdump; } >/dev/null 2>&1
for n in net gw office staff desk guest; do ip netns add $n; ip -n $n link set lo up; done
join() { ip link add $1 type veth peer name $4; ip link set $1 netns $2; ip link set $4 netns $5; ip -n $2 addr add $3 dev $1; ip -n $2 link set $1 up; ip -n $5 addr add $6 dev $4; ip -n $5 link set $4 up; }
join n1 net 198.51.100.1/28 port1 gw 198.51.100.2/28
join n2 net 203.0.113.1/24 out office 203.0.113.9/24
join s0 staff 10.10.40.10/24 port5 gw 10.10.40.1/24
join g0 guest 10.10.20.50/24 port2 gw 10.10.20.1/24
join d0 desk 172.20.0.10/16 lan office 172.20.0.1/16
ip -n gw route add default via 198.51.100.1; ip -n office route add default via 203.0.113.1
ip -n staff route add default via 10.10.40.1; ip -n guest route add default via 10.10.20.1; ip -n desk route add default via 172.20.0.1
for n in net gw office; do ip netns exec $n sh -c 'echo 1 > /proc/sys/net/ipv4/ip_forward'; done
id=$(sed -n 's/^InterfaceId=//p' /x/network/35-ipsec1.netdev)
cp /x/ipsec.conf /gw.conf
if ip -n gw link add ipsec1 type xfrm if_id $id 2>/dev/null; then echo "Using the appliance's interface type"
else # Docker Desktop's kernel lacks it. The older type tests everything but that; the appliance boot test covers the rest.
  echo "Using the older interface type"; ip -n gw link add ipsec1 type vti local 198.51.100.2 remote 203.0.113.9 key $id
  sed -i "/if_id_/d; s/^      net {/&\n        mark_in = $id\n        mark_out = $id/" /gw.conf
  for i in all default ipsec1; do ip netns exec gw sh -c "echo 0 > /proc/sys/net/ipv4/conf/$i/rp_filter"; done; ip netns exec gw sh -c "echo 1 > /proc/sys/net/ipv4/conf/ipsec1/disable_policy"
fi
ip -n gw link set ipsec1 mtu 1400 up
ip -n gw route add $(sed -n 's/^Destination=//p' /x/network/35-ipsec1.network) dev ipsec1 scope link
ip netns exec gw nft -f /x/rules.nft
# The other firewall: policy-based, its own order of ciphers, waits for the hotel to call.
secret=$(sed -n 's/^ *secret = //p' /x/ipsec.conf)
cat > /office.conf <<CONF
connections { hotel { version = 2
  proposals = aes256-sha256-modp2048
  local { auth = psk
  }
  remote { auth = psk
    id = 198.51.100.2
  }
  children { lan { local_ts = 172.20.0.0/16
    remote_ts = 10.10.40.0/24
    esp_proposals = aes256-sha256-modp2048
  } }
} }
secrets { ike { id = 198.51.100.2
  secret = SECRET
} }
CONF
sed -i "s|SECRET|$secret|" /office.conf
# Each side in its own mount space, because both use the same socket.
side() { ip netns exec $1 unshare -m sh -c "mount -t tmpfs t /run; cat $2 > /tmp/$1.d; echo 'charon-systemd { filelog { stderr { default = 1
 ike_name = yes } } }' >> /tmp/$1.d; mount --bind /tmp/$1.d /etc/strongswan.d/zz.conf; stdbuf -oL charon-systemd > /$1.log 2>&1 & sleep 1.5; while [ ! -f /stop-$1 ]; do [ -f /load-$1 ] && { mv /load-$1 /now-$1; [ -f /mark ] && swanctl --terminate --ike link-1 --force >/dev/null 2>&1; swanctl --load-all --file /now-$1 > /load.$1.out 2>&1; [ $1 = gw ] && [ -f /mark ] && swanctl --initiate --ike link-1 --child net --timeout 3 >/dev/null 2>&1; }; swanctl --list-sas --raw > /sas.$1 2>/dev/null; sleep 0.5; done" & }
echo "" > /none; : > /etc/strongswan.d/zz.conf
side office /none; sleep 0.3; side gw /hotel.conf
cp /office.conf /load-office; sleep 4; cp /gw.conf /load-gw
FAILED=0; pass() { echo "PASS $1"; }; fail() { echo "FAIL $1"; FAILED=1; }
for i in $(seq 40); do grep -q "state=INSTALLED" /sas.gw 2>/dev/null && break; sleep 0.5; done
grep -q "state=INSTALLED" /sas.gw && pass "the link comes up with the other side's ciphers" || { fail "the link comes up"; cat /load.gw.out /load.office.out; tail -20 /gw.log; tail -20 /office.log; touch /stop-gw /stop-office; exit 1; }
cat > /serve.py <<'PY'
import socketserver, sys, threading
class H(socketserver.BaseRequestHandler):
    def handle(self): self.request.sendall(self.client_address[0].encode() + b"\n" + b"x" * 200000)
socketserver.ThreadingTCPServer.allow_reuse_address = True
for port in map(int, sys.argv[1:]): threading.Thread(target=socketserver.ThreadingTCPServer(("0.0.0.0", port), H).serve_forever).start()
PY
cat > /ask.py <<'PY'
import socket, sys
try:
    with socket.create_connection((sys.argv[1], int(sys.argv[2])), 3) as s:
        s.settimeout(4); data = b""
        while (part := s.recv(65536)): data += part
        print(data.split(b"\n")[0].decode(), len(data) > 200000)
except OSError: print("blocked")
PY
ip netns exec desk python3 /serve.py 443 & ip netns exec staff python3 /serve.py 443 &
sleep 0.7
is() { [ "$2" = "$3" ] && pass "$1" || fail "$1: got $2, want $3"; }
ask() { ip netns exec $1 python3 /ask.py $2 443; }
ip netns exec net tcpdump -ni n1 -c 400 -w /wire.pcap >/dev/null 2>&1 & sleep 0.5
is "staff reach head office with their own address, large pages included" "$(ask staff 172.20.0.10)" "10.10.40.10 True"
is "head office reaches staff" "$(ask desk 10.10.40.10)" "172.20.0.10 True"
is "guests can't use the link" "$(ask guest 172.20.0.10)" "blocked"
tcpdump -nr /wire.pcap 2>/dev/null | grep -q ESP && ! tcpdump -nr /wire.pcap 2>/dev/null | grep -q "172.20" && pass "the internet sees only encrypted packets" || fail "the internet sees only encrypted packets"
cp /sas.gw /tmp/sas; grep -o "bytes-in=[1-9][0-9]*" /tmp/sas >/dev/null && pass "traffic is counted" || fail "traffic is counted"
# The mistakes staff meet most often. The words are the ones src/ipsec.ts looks for.
wrong() { : > /mark; sed "$2" /gw.conf > /load-gw; for i in $(seq 16); do tail -n +$from /gw.log | grep -qE "<link-1\|.*($3)" && break; sleep 0.5; done
  tail -n +$from /gw.log | grep -qE "<link-1\|.*($3)" && pass "$1" || { fail "$1"; tail -n +$from /gw.log | tail -12; }; from=$(($(wc -l < /gw.log) + 1)); }
from=$(($(wc -l < /gw.log) + 1))
wrong "a wrong key is named" 's/secret = 0s.*/secret = 0sd3Jvbmc=/' "AUTHENTICATION_FAILED"
wrong "settings that don't match are named" 's/^    proposals = .*/    proposals = aes256gcm16-prfsha384-ecp384/' "NO_PROPOSAL_CHOSEN"
wrong "networks that don't match are named" 's/remote_ts = .*/remote_ts = 172.99.0.0\/16/' "TS_UNACCEPTABLE"
is "with no link, nothing leaves unencrypted" "$(ask staff 172.20.0.10)" "blocked"
touch /stop-gw /stop-office
[ $FAILED = 0 ] && echo ALL-PASS || exit 1

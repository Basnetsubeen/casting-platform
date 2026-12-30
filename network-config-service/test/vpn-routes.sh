#!/bin/bash
# Learned routes over IPsec: a hotel has one link to a cloud (BGP) and one to a head office (OSPF). Both lead to the same network, and the second takes over when the first is gone.
# Run from network-config-service/ (needs Docker, about two minutes):
#   npx tsx test/print-vpn-routes.mts /tmp/vpn-routes
#   E=$PWD/../os-image/live-build-config/config/includes.chroot/etc
#   docker run --init --rm --privileged -v /tmp/vpn-routes:/x:ro -v "$E/frr/daemons:/daemons:ro" -v "$E/strongswan.d/hotel.conf:/hotel.conf:ro" -v "$PWD/test/vpn-routes.sh:/t.sh:ro" debian:12-slim timeout 280 bash /t.sh
{ command -v vtysh && command -v swanctl; } >/dev/null || { apt-get update -qq && apt-get install -y -qq --no-install-recommends frr nftables iproute2 iputils-ping python3 procps charon-systemd strongswan-swanctl libstrongswan-standard-plugins; } >/dev/null 2>&1
for n in net gw cloud office staff guest; do ip netns add $n; ip -n $n link set lo up; ip netns exec $n sysctl -qw net.ipv4.ip_forward=1; done
join() { ip link add $1 type veth peer name $4; ip link set $1 netns $2; ip link set $4 netns $5; ip -n $2 addr add $3 dev $1; ip -n $2 link set $1 up; ip -n $5 addr add $6 dev $4; ip -n $5 link set $4 up; }
join n1 net 198.51.100.1/28 port1 gw 198.51.100.2/28
join n2 net 203.0.113.1/29 c0 cloud 203.0.113.2/29; ip -n cloud addr add 203.0.113.9/32 dev c0; ip -n net route add 203.0.113.9 via 203.0.113.2
join n3 net 203.0.113.17/29 o0 office 203.0.113.18/29; ip -n office addr add 203.0.113.10/32 dev o0; ip -n net route add 203.0.113.10 via 203.0.113.18
join s0 staff 10.10.40.10/24 port5 gw 10.10.40.1/24; join g0 guest 10.10.20.50/24 port2 gw 10.10.20.1/24
ip -n gw route add default via 198.51.100.1; ip -n cloud route add default via 203.0.113.1; ip -n office route add default via 203.0.113.17
ip -n staff route add default via 10.10.40.1; ip -n guest route add default via 10.10.20.1
# Both offer the same network, and also things no neighbour may have: a piece of the hotel, and the containers' addresses.
for n in cloud office; do for a in 172.20.0.1/16 10.10.40.129/25 172.17.9.1/24; do ip -n $n link add d$((++D)) type dummy; ip -n $n addr add $a dev d$D; ip -n $n link set d$D up; done; done
far() { printf 'connections { hotel { version = 2\n  local_addrs = %s\n  proposals = aes256-sha256-modp2048\n  if_id_in = %s\n    if_id_out = %s\n  local { auth = psk\n id = %s\n }\n  remote { auth = psk\n id = 198.51.100.2\n }\n  children {\n      net {\n local_ts = 0.0.0.0/0\n remote_ts = 0.0.0.0/0\n esp_proposals = aes256-sha256-modp2048\n } }\n} }\nsecrets { ike { id = 198.51.100.2\n secret = "test-only-shared-key"\n } }\n' $1 $2 $2 $1; }
cp /x/ipsec.conf /gw.vpn; far 203.0.113.9 7 > /cloud.vpn; far 203.0.113.10 7 > /office.vpn
# link <router> <interface> <id> <our outside> <theirs> <our address on the link>
link() {
  if ip -n $1 link add $2 type xfrm if_id $3 2>/dev/null; then KIND="the appliance's interface type"
  else KIND="the older interface type"; ip -n $1 link add $2 type vti local $4 remote $5 key $3; OLD=1 # Docker Desktop's kernel lacks the newer one.
    for i in all default $2; do ip netns exec $1 sysctl -qw net.ipv4.conf.$i.rp_filter=0; done; ip netns exec $1 sysctl -qw net.ipv4.conf.$2.disable_policy=1; fi
  ip -n $1 addr add $6 dev $2; ip -n $1 link set $2 mtu ${7:-1400} multicast on up; }
own() { sed -n 's/^Address=//p' /x/network/35-$1.network; }; id() { sed -n 's/^InterfaceId=//p' /x/network/35-$1.netdev; }
link gw ipsec1 $(id ipsec1) 198.51.100.2 203.0.113.9 $(own ipsec1); link gw ipsec2 $(id ipsec2) 198.51.100.2 203.0.113.10 $(own ipsec2)
link cloud far 7 203.0.113.9 198.51.100.2 169.254.10.1/30; link office far 7 203.0.113.10 198.51.100.2 169.254.10.5/30 1380
echo "Using $KIND"
[ "$OLD" ] && for f in /gw.vpn /cloud.vpn /office.vpn; do awk '/if_id_in/{m=$3} /if_id_/{next} {print} /^      net \{/{print "        mark_in = " m "\n        mark_out = " m}' $f > /t && cp /t $f; done
ip netns exec gw nft -f /x/rules.nft || exit 1
cat > /cloud.frr <<'C'
router bgp 64512
 no bgp ebgp-requires-policy
 neighbor 169.254.10.2 remote-as 65010
 neighbor 169.254.10.2 password Bgp.Key-12345678
 neighbor 169.254.10.2 timers connect 5
 address-family ipv4 unicast
  redistribute connected
  neighbor 169.254.10.2 default-originate
 exit-address-family
exit
C
cat > /office.frr <<'C'
interface far
 ip ospf area 0
 ip ospf network point-to-point
 ip ospf authentication message-digest
 ip ospf message-digest-key 1 md5 Ospf.Key-1234567
 ip ospf mtu-ignore
exit
router ospf
 redistribute connected
 default-information originate always
exit
C
cp /x/frr.conf /gw.frr
# Each router in its own mount space, because all use the same sockets.
cat > /side.sh <<'S'
n=$1; mkdir -p /e.$n; cp /daemons /e.$n/daemons; cp /$n.frr /e.$n/frr.conf; : > /e.$n/vtysh.conf; chown -R frr:frr /e.$n
mount --bind /e.$n /etc/frr; mount -t tmpfs t /run; mkdir -p /run/frr; chown frr:frr /run/frr
{ cat /hotel.conf; echo 'charon-systemd { filelog { stderr { default = 1
 } } }'; } > /tmp/$n.d; mount --bind /tmp/$n.d /etc/strongswan.d/zz.conf
charon-systemd > /$n.log 2>&1 & c=$!; sleep 2; [ $n = gw ] && sleep 3; swanctl --load-all --file /$n.vpn > /$n.load 2>&1
/usr/lib/frr/frrinit.sh start > /start.$n 2>&1
while [ ! -f /end ]; do [ -f /ask.$n ] && { mv /ask.$n /now.$n; bash /now.$n > /said.$n 2>&1; mv /said.$n /answer.$n; }; sleep .1; done; /usr/lib/frr/frrinit.sh stop >/dev/null 2>&1; kill $c
S
: > /etc/strongswan.d/zz.conf
for n in gw cloud office; do ip netns exec $n unshare -m bash /side.sh $n & done
ask() { rm -f /answer.$1; echo "$2" > /t.$1; mv /t.$1 /ask.$1; for _ in $(seq 100); do [ -f /answer.$1 ] && break; sleep .1; done; cat /answer.$1; }
FAILED=0; ok() { if [ "$2" = "$3" ]; then echo "PASS $1"; else echo "FAIL $1: $2"; FAILED=1; fi; }
cat > /serve.py <<'PY'
import socketserver, sys
class H(socketserver.BaseRequestHandler):
    def handle(self): self.request.sendall(f"{sys.argv[1]} {self.client_address[0]}\n".encode() + b"x" * 200000)
socketserver.ThreadingTCPServer(("0.0.0.0", 443), H).serve_forever()
PY
cat > /ask.py <<'PY'
import socket, sys
try:
    with socket.create_connection((sys.argv[1], 443), 3, (sys.argv[2], 0) if len(sys.argv) > 2 else None) as s:
        s.settimeout(4); data = b""
        while (part := s.recv(65536)): data += part
        print(data.split(b"\n")[0].decode(), len(data) > 200000)
except OSError: print("blocked")
PY
for n in cloud office staff; do ip netns exec $n python3 /serve.py $n & done
get() { ip netns exec $1 python3 /ask.py $2 $3; }; via() { ip -n gw route show 172.20.0.0/16 | grep -o 'dev [a-z0-9]* proto [a-z]*' | sort -u; }
for _ in $(seq 140); do [ "$(via)" = "dev ipsec1 proto bgp" ] && ask gw "vtysh -c 'show ip ospf neighbor'" | grep -q Full && ask gw "vtysh -c 'show ip route ospf'" | grep -q 172.20.0.0 && break; sleep .5; done
ok "the cloud's network is learned over its link" "$(via)" "dev ipsec1 proto bgp"
ok "the head office's router is a neighbour over the other link" "$(ask gw "vtysh -c 'show ip ospf neighbor'" | grep -c Full)" 1
ok "staff reach it with their own address, large pages included" "$(get staff 172.20.0.1)" "cloud 10.10.40.10 True"
ok "and it reaches staff" "$(get cloud 10.10.40.10 172.20.0.1)" "staff 172.20.0.1 True"
ok "guests can't use the link" "$(get guest 172.20.0.1)" "blocked"
ok "an address nobody listed is stopped" "$(get cloud 10.10.40.10 172.17.9.1)" "blocked"
ip -n cloud addr add 10.10.40.77/32 dev lo; ip netns exec cloud ping -qc2 -W1 -I 10.10.40.77 10.10.40.10 >/dev/null 2>&1
ok "a packet that claims to come from the hotel is stopped" "$(ip netns exec gw nft list chain inet hotel_guard forward 2>/dev/null >/dev/null; ip -n gw neigh show 10.10.40.77 | grep -c .)" 0
ok "a piece of the hotel's network is refused" "$(ip -n gw route show | grep -cE '^10\.10\.40\.[0-9]+/25|^172\.17')" 0
ok "the way to the internet stays" "$(ip -n gw route show default | sort -u | grep -v '^default via 198.51.100.1 dev port1 *$' | wc -l | tr -d ' ')" 0
ok "the cloud hears about the staff network and no other" "$(ip -n cloud route show proto bgp | awk '{print $1}' | sort -u | tr '\n' ' ')" "10.10.40.0/24 "
ip -n net link set n2 down; T=$SECONDS # this takes the route behind it away too
for _ in $(seq 120); do [ "$(via)" = "dev ipsec2 proto ospf" ] && break; sleep .5; done; echo "The other link took over after $((SECONDS - T)) seconds"
ok "when the cloud's link dies, the head office's takes over" "$(via)" "dev ipsec2 proto ospf"
ok "and staff still reach the network" "$(get staff 172.20.0.1)" "office 10.10.40.10 True"
ip -n net link set n2 up; ip -n net route add 203.0.113.9 via 203.0.113.2; T=$SECONDS; for _ in $(seq 160); do [ "$(via)" = "dev ipsec1 proto bgp" ] && break; sleep .5; done
echo "It was back after $((SECONDS - T)) seconds"; ok "the first link is used again when it is back" "$(via)" "dev ipsec1 proto bgp"
touch /end; sleep 3
[ $FAILED = 0 ] && echo ALL-PASS || { tail -60 /gw.log; cat /gw.load /cloud.load /start.gw; tail -8 /cloud.log; ip -n gw route; cat /gw.vpn /cloud.vpn; }
exit $FAILED

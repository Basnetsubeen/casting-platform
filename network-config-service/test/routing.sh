#!/bin/bash
# Real routers: ours swaps routes with one over OSPF and one over BGP. Both also offer pieces of the hotel's own networks and a default route.
# Run from network-config-service/ (needs Docker, about a minute):
#   npx tsx test/print-routing.mts /tmp/routing            (add stub or nssa for that kind of area, and -e KIND=… below)
#   docker run --init --rm --privileged -v /tmp/routing:/x:ro -v "$PWD/../os-image/live-build-config/config/includes.chroot/etc/frr/daemons:/daemons:ro" -v "$PWD/test/routing.sh:/t.sh:ro" debian:12-slim timeout 170 bash /t.sh
command -v vtysh >/dev/null || { apt-get update -qq && apt-get install -y -qq --no-install-recommends frr nftables iproute2 iputils-ping python3 procps; } >/dev/null 2>&1
for n in gw hq isp rogue; do ip netns add $n; ip -n $n link set lo up; ip netns exec $n sysctl -qw net.ipv4.ip_forward=1; done
ip link add lan type bridge; ip link set lan up
port() { ip link add $1 type veth peer name $1x; ip link set $1 netns $2; ip -n $2 addr add $3 dev $1; ip -n $2 link set $1 up; ip link set $1x master lan up; }
port port5 gw 10.10.40.1/24; port q0 hq 10.10.40.254/24; port r0 rogue 10.10.40.66/24
ip link add port1 type veth peer name i0; ip link set port1 netns gw; ip link set i0 netns isp
ip -n gw addr add 198.51.100.2/28 dev port1; ip -n gw link set port1 up; ip -n isp addr add 198.51.100.1/28 dev i0; ip -n isp addr add 198.51.100.5/28 dev i0; ip -n isp link set i0 up
ip -n gw link add port2 type dummy; ip -n gw addr add 10.10.20.1/24 dev port2; ip -n gw link set port2 up
ip -n gw link add vlan30 type dummy; ip -n gw addr add 10.10.30.1/24 dev vlan30; ip -n gw link set vlan30 up
ip -n gw route add default via 198.51.100.1
ip netns exec gw nft -f /x/rules.nft || exit 1
offer() { for n in $2; do ip -n $1 link add d$((++D)) type dummy; ip -n $1 addr add $n dev d$D; ip -n $1 link set d$D up; done; }
offer hq "172.20.0.1/16 10.10.20.1/25 192.168.77.1/24 172.17.9.1/24"; offer isp "172.21.0.1/16 10.10.40.129/25 192.168.78.1/24"
ospf() { printf 'interface %s\n ip ospf area 0\n%s\nexit\nrouter ospf\n redistribute connected\n default-information originate always\nexit\n' $1 "$2"; }
KEYED=$' ip ospf authentication message-digest\n ip ospf message-digest-key 1 md5 Ospf.Key-1234567'
ospf q0 "$KEYED" > /hq.conf
# In a stub area the far router stands at the edge: its own networks are in area 0. A stub area also gets a default route from it.
[ -n "$KIND" ] && { printf 'interface q0\n ip ospf area 5\n%s\nexit\n' "$KEYED"; for i in 1 2 3 4; do printf 'interface d%s\n ip ospf area 0\nexit\n' $i; done; printf 'router ospf\n area 5 %s\nexit\n' $KIND; } > /hq.conf
 ospf r0 "" > /rogue.conf
cat > /isp.conf <<'C'
router bgp 65001
 no bgp ebgp-requires-policy
 neighbor 198.51.100.2 remote-as 65010
 neighbor 198.51.100.2 password Bgp.Key-12345678
 neighbor 198.51.100.2 timers connect 5
 address-family ipv4 unicast
  redistribute connected
  neighbor 198.51.100.2 default-originate
 exit-address-family
exit
C
# Each router in its own mount space, because all use the same sockets. Commands come in through a file.
cat > /side.sh <<'S'
n=$1; mkdir -p /e.$n /v.$n; cp /daemons /e.$n/daemons; cp $2 /e.$n/frr.conf; : > /e.$n/vtysh.conf; chown -R frr:frr /e.$n
mount --bind /e.$n /etc/frr; mount -t tmpfs t /run; mkdir -p /run/frr; chown frr:frr /run/frr
/usr/lib/frr/frrinit.sh start > /start.$n 2>&1
while [ ! -f /end ]; do [ -f /ask.$n ] && { mv /ask.$n /now.$n; bash /now.$n > /said.$n 2>&1; mv /said.$n /answer.$n; }; sleep .1; done; /usr/lib/frr/frrinit.sh stop >/dev/null 2>&1
S
side() { ip netns exec $1 unshare -m bash /side.sh $1 $2 & }
side gw /x/frr.conf; side hq /hq.conf; side isp /isp.conf; side rogue /rogue.conf
ask() { rm -f /answer.$1; echo "$2" > /t.$1; mv /t.$1 /ask.$1; for _ in $(seq 100); do [ -f /answer.$1 ] && break; sleep .1; done; cat /answer.$1; }
FAILED=0; ok() { if [ "$2" = "$3" ]; then echo "PASS $1"; else echo "FAIL $1: $2"; FAILED=1; fi; }
has() { ip -n $1 route show $2 | grep -c "proto $3"; }
for _ in $(seq 160); do [ "$(has gw 172.20.0.0/16 ospf)$(has gw 172.21.0.0/16 bgp)$(has hq 10.10.40.0/24 kernel)$(has isp 10.10.40.0/24 bgp)" = 1111 ] && break; sleep .5; done
ok "a network behind the OSPF router is reached" "$(ip -n gw route show 172.20.0.0/16 | grep -o 'via [0-9.]* dev [a-z0-9]*')" "via 10.10.40.254 dev port5"
ok "a network behind the BGP router is reached" "$(ip -n gw route show 172.21.0.0/16 | grep -o 'via [0-9.]* dev [a-z0-9]*')" "via 198.51.100.1 dev port1"
ok "and answers" "$(ip netns exec gw ping -qc1 -W2 172.20.0.1 >/dev/null && ip netns exec gw ping -qc1 -W2 172.21.0.1 >/dev/null && echo yes)" yes
ok "BGP hears about the network that is shared" "$(has isp 10.10.40.0/24 bgp)" 1
ok "and about no other, the guests' least of all" "$(ip -n isp route show proto bgp | grep -vcE "^10.10.40.0/24${KIND:+|^10.10.30.0/24}")" 0
ok "OSPF hears nothing about the guests either" "$(has hq 10.10.20.0/24 ospf)" 0
[ -n "$KIND" ] && { ok "a shared network is heard in the $KIND area" "$(for _ in $(seq 40); do [ "$(has hq 10.10.30.0/24 ospf)" = 1 ] && break; sleep .5; done; has hq 10.10.30.0/24 ospf)" 1
  ok "and the area is one" "$(ask gw "vtysh -c 'show ip ospf' | grep -ciE '$([ $KIND = nssa ] && echo 'NSSA' || echo 'Shortcutting mode.*StubArea|Area ID: 0.0.0.5 \(Stub\)')'" | sed 's/^[1-9][0-9]*$/yes/')" yes
  [ $KIND = nssa ] || ok "the far router offers a default route here" "$(ask gw "vtysh -c 'show ip ospf route' | grep -c '0.0.0.0/0'" | sed 's/^[1-9][0-9]*$/yes/')" yes; }
ok "a piece of a hotel network is refused" "$(ip -n gw route show | grep -cE '^10\.10\.(20|40)\.[0-9]+/25')" 0
ok "so are the containers' addresses" "$(ip -n gw route show | grep -c '^172.17')" 0
ok "so is a network nobody listed" "$(ip -n gw route show | grep -c '^192.168.7')" 0
ok "the way to the internet stays" "$(ip -n gw route show default | sort -u | grep -v '^default via 198.51.100.1 dev port1 *$' | wc -l | tr -d ' ')" 0
ok "a router without the key is no neighbour" "$(ask gw "vtysh -c 'show ip ospf neighbor' | grep -c '10.10.40.66'")" 0
knock() { ip netns exec isp python3 -c "import socket;s=socket.socket();s.settimeout(1.5);s.bind(('$1',0));s.connect(('198.51.100.2',$2));print('open')" 2>/dev/null || echo closed; }
ok "nobody else on the internet line can knock at BGP" "$(knock 198.51.100.5 179)" closed
ok "nor the other router at the control ports" "$(knock 198.51.100.1 2605)" closed
echo "== state"; ask gw "for c in 'show ip ospf neighbor json' 'show bgp ipv4 unicast summary json' 'show ip route json'; do echo '--- '\$c; vtysh -c \"\$c\"; done"; echo "== end"
ip -n gw route del 172.20.0.0/16; sleep 2; ok "a route that something else removes comes back" "$(has gw 172.20.0.0/16 ospf)" 1
ip -n isp link set i0 down; for _ in $(seq 80); do [ "$(has gw 172.21.0.0/16 bgp)" = 0 ] && break; sleep .5; done; ok "a router that goes quiet loses its routes" "$(has gw 172.21.0.0/16 bgp)" 0
touch /end; for _ in $(seq 30); do pgrep -x zebra >/dev/null || break; sleep .5; done; ok "stopping takes every learned route away" "$(ip -n gw route show | grep -cE 'proto (ospf|bgp)')" 0
[ $FAILED = 0 ] && echo ALL-PASS || { cat /start.gw; tail -5 /start.hq; cat /x/frr.conf; }
exit $FAILED

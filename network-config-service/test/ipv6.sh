#!/bin/bash
# Real IPv6: systemd-networkd gets a block from a provider (Kea and radvd), and guests and an office use it through the real rules.
# Run from network-config-service/ (needs Docker, about a minute):
#   npx tsx test/print-ipv6.mts /tmp/six && docker build -t ipv6-drill - < test/ipv6.Dockerfile
#   docker run --init --rm --privileged -v /tmp/six:/x:ro -v "$PWD/test/ipv6.sh:/t.sh:ro" ipv6-drill timeout 170 bash /t.sh
FAILED=0; ok() { if [ "$2" = "$3" ]; then echo "PASS $1"; else echo "FAIL $1: $2"; FAILED=1; fi; }
till() { for _ in $(seq ${2:-60}); do eval "$1" >/dev/null 2>&1 && return; sleep .25; done; return 1; }
sysctl -qw net.ipv6.conf.all.disable_ipv6=0 net.ipv6.conf.default.disable_ipv6=0
for n in isp phone other desk; do ip netns add $n; ip netns exec $n sysctl -qw net.ipv6.conf.all.disable_ipv6=0 net.ipv6.conf.default.disable_ipv6=0 net.ipv6.conf.default.accept_dad=0; ip -n $n link set lo up; done
link() { ip link add $1 address $2 type veth peer name $3 address $5; ip link set $3 netns $4; }
ip link add air type bridge; ip link set air up
link port1 02:00:00:00:01:01 i0 isp 02:00:00:00:01:02; link port3 02:00:00:00:03:01 d0 desk 02:00:00:00:03:02
ip link add port2 address 02:00:00:00:02:01 type veth peer name port2x; ip link set port2x master air up
link a1 02:00:00:00:0a:01 w0 phone 02:00:00:00:00:21; link a2 02:00:00:00:0a:02 w0 other 02:00:00:00:00:22; for p in a1 a2; do ip link set $p master air up; done
ip link add port4 type dummy; ip link add port5 type dummy
# Bridged frames never see the gateway's own rules, as on real access points.
for f in ip6tables iptables; do [ -e /proc/sys/net/bridge/bridge-nf-call-$f ] && echo 0 > /proc/sys/net/bridge/bridge-nf-call-$f; done
# The provider: a router that announces itself, gives a block and has servers behind it.
ip netns exec isp sysctl -qw net.ipv6.conf.all.forwarding=1; ip -n isp link set i0 up
ip -n isp addr add 2001:db8:ffff::1/64 dev i0 nodad; ip -n isp addr add 198.51.100.1/28 dev i0
for a in 2001:db8:f::1 2001:db8:f::66 2001:db8:f::77 2001:db8:f::88 2001:db8:e::1; do ip -n isp addr add $a/128 dev lo nodad; done
ip -n isp route add 2001:db8:40::/48 via fe80::ff:fe00:101 dev i0
printf 'interface i0 { AdvSendAdvert on; MinRtrAdvInterval 3; MaxRtrAdvInterval 4; AdvManagedFlag on; AdvOtherConfigFlag on; prefix 2001:db8:ffff::/64 { AdvAutonomous off; }; RDNSS 2001:db8:f::77 { }; };\n' > /radvd.conf; chmod 600 /radvd.conf
mkdir -p /run/kea /var/lib/kea /run/lock/kea
cat > /kea.conf <<'K'
{"Dhcp6":{"interfaces-config":{"interfaces":["i0"]},"lease-database":{"type":"memfile","persist":false},"option-data":[{"name":"dns-servers","data":"2001:db8:f::77"}],
"subnet6":[{"subnet":"2001:db8:ffff::/64","interface":"i0","pools":[{"pool":"2001:db8:ffff::100-2001:db8:ffff::1ff"}],"pd-pools":[{"prefix":"2001:db8:40::","prefix-len":48,"delegated-len":56}]}]}}
K
ip netns exec isp radvd -n -C /radvd.conf -p /radvd.pid >/radvd.log 2>&1 & ip netns exec isp kea-dhcp6 -c /kea.conf >/kea.log 2>&1 & KEA=$!
cat > /serve.py <<'P'
import socket, sys, threading
def one(c):
    try:
        while (d := c.recv(100)): c.sendall(d)
    except OSError: pass
def port(p):
    s = socket.create_server(("::", p), family=socket.AF_INET6, backlog=50)
    while True: threading.Thread(target=one, args=(s.accept()[0],), daemon=True).start()
for p in map(int, sys.argv[1:]): threading.Thread(target=port, args=(p,)).start()
P
cat > /call.py <<'P'
import socket, sys, time
t = time.time(); s = socket.socket(socket.AF_INET6); s.settimeout(1.5)
try:
    if len(sys.argv) > 3: s.bind((sys.argv[3], 0))
    s.connect((sys.argv[1], int(sys.argv[2]))); s.sendall(b"x"); print("open" if s.recv(1) == b"x" else "odd")
except (TimeoutError, socket.timeout): print("silent")
except OSError as e: print("refused" if time.time() - t < 1 else "slow")
P
ip netns exec isp python3 /serve.py 25 80 443 & ip netns exec desk python3 /serve.py 8000 & python3 /serve.py 22 53 3000 4000 &
call() { ip netns exec $1 python3 /call.py "${@:2}"; }; six() { ip ${2:+-n $2} -6 -o addr show dev $1 scope global 2>/dev/null | grep -v deprecated | grep -o '2001:[0-9a-f:]*/64' | head -1; }
ip -n desk link add link d0 name v130 type vlan id 130
for p in port1 port2 port3 port4 port5; do ip link set $p up; done; for n in phone other; do ip -n $n link set w0 up; done; ip -n desk link set d0 up; ip -n desk link set v130 up
mkdir -p /etc/systemd/network /run/systemd/netif; mount -o remount,ro /sys 2>/dev/null
net() { [ -n "$NETD" ] && kill $NETD && wait $NETD 2>/dev/null; rm -f /etc/systemd/network/*; cp /x/$1/* /etc/systemd/network/; SYSTEMD_LOG_LEVEL=${DEBUG:-info} /lib/systemd/systemd-networkd >/netd.log 2>&1 & NETD=$!; }
nft -f /x/asked.nft && nft -f /x/portal-closed.nft || { echo "FAIL the rules were refused"; exit 1; }
net asked
till '[ -n "$(six port2)" ] && [ -n "$(six vlan130)" ]' 80
ok "guests get their own part of the provider's block" "$(six port2)" 2001:db8:40:1::1/64
ok "and the office another" "$(six vlan130)" 2001:db8:40:7::1/64
till '[ -n "$(six w0 phone)" ] && [ -n "$(six v130 desk)" ] && [ -n "$(six w0 other)" ]' 40
ok "a phone makes its own address there" "$(six w0 phone)" 2001:db8:40:1:0:ff:fe00:21/64
D=$(six v130 desk); D=${D%/*}; P=$(six w0 phone); P=${P%/*}
till '[ "$(call desk 2001:db8:f::1 443)" = open ]' 20
ok "the office is online" "$(call desk 2001:db8:f::1 443)" open
ok "a phone that isn't signed in is turned away at once" "$(call phone 2001:db8:f::1 443)" refused
nft -f /x/portal-open.nft
ok "after sign-in it is online" "$(call phone 2001:db8:f::1 443)" open
ok "the phone next to it still isn't" "$(call other 2001:db8:f::1 443)" refused
ok "nobody on the internet reaches the office" "$(call isp $D 8000)" silent
ok "not even with a ping" "$(ip netns exec isp ping -6 -qc1 -W1 $D >/dev/null 2>&1 && echo answers || echo quiet)" quiet
ok "guests don't reach the office" "$(call phone $D 8000)" refused
for p in 22 53 3000 4000; do ok "the gateway's port $p is closed to the office over IPv6" "$(call desk 2001:db8:40:7::1 $p)" silent; done
ok "and to the internet" "$(call isp 2001:db8:40:7::1 22)" silent
ok "the gateway answers a ping from inside" "$(ip netns exec desk ping -6 -qc1 -W1 2001:db8:40:7::1 >/dev/null && echo answers)" answers
ip netns exec isp nft 'add table ip6 t; add chain ip6 t c { type filter hook prerouting priority 0; }; add rule ip6 t c ip6 saddr 2001:db8:bad::/48 counter'
ip -n desk addr add 2001:db8:bad::5/128 dev v130 nodad; call desk 2001:db8:f::1 443 2001:db8:bad::5 >/dev/null
ok "an address the hotel doesn't have never leaves" "$(ip netns exec isp nft list table ip6 t | grep -o 'packets [0-9]*')" "packets 0"
ok "a listed IPv6 address is blocked" "$(call desk 2001:db8:f::66 443)" silent
ok "a listed name isn't yet known" "$(call desk 2001:db8:f::77 443)" open
nft add element inet hotelgw $(cat /x/named) '{ 2001:db8:f::77 timeout 1h }'
ok "and is blocked once it is" "$(call desk 2001:db8:f::77 443)" silent
ok "a blocked service is blocked over IPv6 too" "$(call desk 2001:db8:f::1 25)" silent
# One connection that stays open while the rules change under it.
ip netns exec desk python3 - > /long 2>&1 <<'P' &
import os, socket, time
s = socket.create_connection(("2001:db8:f::1", 443)); s.settimeout(3)
def echo():
    try: s.sendall(b"x"); return s.recv(1) == b"x"
    except OSError: return False
print("begun", echo(), flush=True)
for step in ("/allowed", "/blocked"):
    while not os.path.exists(step): time.sleep(.05)
    print(step[1:], echo(), flush=True)
P
till 'grep -q begun /long'; conntrack -D -f ipv6 >/dev/null 2>&1; touch /allowed; till 'grep -q allowed /long'
nft insert rule inet hotelgw six iifname vlan130 tcp dport 443 drop; conntrack -D -f ipv6 >/dev/null 2>&1; touch /blocked; till 'grep -q blocked /long' 20
ok "an open connection carries on while it is allowed, and ends when it is blocked" "$(tr '\n' ' ' < /long)" "begun True allowed True blocked False "
nft -f /x/dual.nft
ok "while its line is down IPv6 is refused at once" "$(call desk 2001:db8:f::1 443)" refused
nft 'flush chain inet hotelgw six_line; '; ok "and opens again with it" "$(call desk 2001:db8:f::1 443)" open
nft -f /x/asked.nft
# The security service's rules on top. No engine runs here, so what it would read goes on.
cat > /router.py <<'P'
import socket, struct, sys
s = socket.socket(socket.AF_INET6, socket.SOCK_RAW, socket.IPPROTO_ICMPV6); s.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_UNICAST_HOPS, 255)
s.sendto(struct.pack("!BBHBBHII", 134, 0, 0, 64, 0, int(sys.argv[1]), 0, 0), ("fe80::ff:fe00:201%w0", 0))
P
sec() { nft list set inet hotelgw_security $1; }
nft -f /x/security.nft || { echo "FAIL the security rules were refused"; FAILED=1; }
ok "an isolated device loses IPv6 too" "$(call phone 2001:db8:f::1 443)" silent
nft flush set inet hotelgw_security isolated
ok "and gets it back" "$(call phone 2001:db8:f::1 443)" open
ok "a blocked country is blocked over IPv6" "$(call desk 2001:db8:e::1 443)" silent
ok "so is an address on a list" "$(call desk 2001:db8:f::88 443)" silent
ok "and the device that tried is known" "$(sec listed_six | grep -o '02:00:00:00:03:02 . 2001:db8:f::88 . 443')" "02:00:00:00:03:02 . 2001:db8:f::88 . 443"
ip netns exec phone python3 /router.py 0; ip netns exec other python3 /router.py 1800; sleep .3
ok "a device that plays router is noticed, a smart speaker isn't" "$(sec routers | grep -o '02:00:00:00:00:2[12]' | tr '\n' ' ')" "02:00:00:00:00:22 "
ip netns exec desk python3 - <<'P'
import socket
s = [socket.socket(socket.AF_INET6, socket.SOCK_DGRAM) for _ in range(300)]
for c in s: c.sendto(b"x", ("2001:db8:f::1", 9))
P
ok "a flood over IPv6 is stopped and noticed" "$(sec flood_six | grep -o '02:00:00:00:03:02')" 02:00:00:00:03:02
if nft -f /x/opened.nft; then ok "an opened network is sent back to IPv4 for the web" "$(call desk 2001:db8:f::1 443)" refused; ok "but not for the rest" "$(call desk 2001:db8:f::1 80)" open
elif [ -n "$CI" ]; then echo "FAIL the rules for SSL inspection were refused"; FAILED=1; else echo "NOT TESTED here: SSL inspection, this kernel lacks tproxy"; fi
nft delete table inet hotelgw_security
# A guest's speed limit covers both kinds of address.
if ip link add ifb-guest type ifb 2>/dev/null && sh -e /x/shape.sh 2>/shape.log; then
  ip netns exec isp iperf3 -s -D >/dev/null; sleep .5
  mbps() { ip netns exec phone iperf3 -6 -c 2001:db8:f::1 $1 -t 4 -O 1 -J | awk -F: '/"bits_per_second"/{b=$2} END{printf "%d\n", b/1e6}'; }
  within() { [ "$2" -ge 6 ] && [ "$2" -le 9 ] && echo "PASS $1: $2 of 8 Mbps" || { echo "FAIL $1: $2 Mbps, wanted 8"; FAILED=1; }; }
  within "downloads over IPv6 keep to the guest's plan" $(mbps -R); within "so do uploads" $(mbps)
elif [ -n "$CI" ]; then echo "FAIL speed limits: $(cat /shape.log)"; FAILED=1; else echo "NOT TESTED here: speed limits, this kernel has no ifb device"; fi
net fixed; nft -f /x/fixed.nft
till '[ "$(ip -6 route show default | grep -c 2001:db8:ffff::1)" = 1 ] && [ -n "$(six vlan130)" ]' 60
ok "a fixed block works the same" "$(six vlan130)" 2001:db8:40:7::1/64
till '[ "$(call desk 2001:db8:f::1 443)" = open ]' 40; ok "and the office is online with it" "$(call desk 2001:db8:f::1 443)" open
ok "what nobody uses isn't sent back and forth" "$(ip netns exec isp ping -6 -c1 -W2 2001:db8:40:99::1 2>&1 | grep -ciE 'unreachable|no route')" 1
# The same provider over PPPoE: the block arrives on the dialled link, which has no Ethernet address of its own.
if [ -c /dev/ppp ] || mknod /dev/ppp c 108 0 2>/dev/null && : 2>/dev/null < /dev/ppp; then
  kill $(cat /radvd.pid) $KEA; mkdir -p /run/ppp /etc/ppp/peers; echo '"hotel" * "secret" *' > /etc/ppp/chap-secrets
  printf 'auth\nrequire-chap\n+ipv6\nmtu 1492\n' > /etc/ppp/pppoe-server-options; ip netns exec isp pppoe-server -I i0 -L 100.64.0.1 -R 100.64.0.2 -N 2
  ip -n isp addr del 2001:db8:ffff::1/64 dev i0; ip -n isp route del 2001:db8:40::/48
  # On the appliance a reload takes the old block away. Here networkd starts afresh, so nothing of it may stay and look like the new one.
  kill $NETD; wait $NETD 2>/dev/null; NETD=; for l in port1 port2 vlan130 port3; do ip -6 addr flush dev $l scope global; done; while ip -6 route del default 2>/dev/null; do :; done; ip -6 route flush root 2000::/3
  ip -n desk -6 addr flush dev v130 scope global; ok "nothing is left of the old block" "$(ip -6 route show | grep -c 2001:)$(six vlan130)" 0
  net dialled; nft -f /x/dialled.nft; install -m 600 /x/peer /etc/ppp/peers/hotel-1; pppd call hotel-1 nodetach >/pppd.log 2>&1 &
  till 'ip -n isp -6 addr show dev ppp0 | grep fe80'
  # Kea takes the far end of a PPP link for its own address, so this end gets a plain one.
  ip -n isp -6 addr flush dev ppp0; ip -n isp addr add fe80::1/64 dev ppp0 nodad; ip -n isp addr add 2001:db8:ffff::1/64 dev ppp0 nodad; ip -n isp route add 2001:db8:40::/48 dev ppp0
  sed -i s/i0/ppp0/ /radvd.conf /kea.conf; ip netns exec isp radvd -n -C /radvd.conf -p /radvd.pid >/radvd.log 2>&1 & ip netns exec isp kea-dhcp6 -c /kea.conf >/kea.log 2>&1 &
  till '[ -n "$(six vlan130)" ] && [ "$(call desk 2001:db8:f::1 443)" = open ]' 100
  ok "a line that dials in gets a block too" "$(six vlan130)" 2001:db8:40:7::1/64
  ok "and the office is online with it" "$(call desk 2001:db8:f::1 443)" open
  ok "connections leave room for the PPPoE header" "$(ip netns exec desk python3 -c 'import socket; print(socket.create_connection(("2001:db8:f::1", 443)).getsockopt(6, 2))')" 1420
  D=$(six v130 desk); ok "nobody on the internet reaches the office there either" "$(call isp ${D%/*} 8000)" silent
elif [ -n "$CI" ]; then echo "FAIL no PPPoE here"; FAILED=1; else echo "NOT TESTED here: PPPoE, this kernel has no /dev/ppp"; fi
kill -0 $NETD && echo "PASS networkd is still running" || { echo "FAIL networkd stopped"; FAILED=1; }
grep -iE "unknown|failed to parse|ignoring" /netd.log && FAILED=1
[ $FAILED = 0 ] && echo ALL-PASS || { tail -25 /netd.log; tail -5 /kea.log; tail -15 /pppd.log; ip -6 addr; ip -6 route; nft list chain inet hotelgw six; }
kill $(jobs -p) 2>/dev/null; exit $FAILED

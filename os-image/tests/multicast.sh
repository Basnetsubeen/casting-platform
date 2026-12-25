#!/bin/bash
# Real kernel: two TV networks, a headend network and a guest network. Channels cross only when a TV asks, and only when listed.
# Run from the repo (needs Docker, about 45 seconds):
#   mkdir -p /tmp/mc; (cd network-config-service; for n in vlan20 vlan40; do npx tsx test/print-multicast.mts $n > /tmp/mc/$n; done)
#   docker run --rm --privileged -v "$PWD/os-image:/o:ro" -v /tmp/mc:/mc:ro debian:12-slim timeout 110 bash /o/tests/multicast.sh
command -v nft >/dev/null && command -v python3 >/dev/null || { apt-get update -qq && apt-get install -y -qq --no-install-recommends iproute2 python3 nftables; } >/dev/null 2>&1
FAILED=0; ok() { if eval "$2"; then echo "PASS $1"; else echo "FAIL $1"; FAILED=1; fi; }
link() { ip netns add $1; ip link add $2 type veth peer name e0; ip link set e0 netns $1; ip addr add $3.1/24 dev $2; ip link set $2 up
  ip -n $1 addr add $3.2/24 dev e0; ip -n $1 link set e0 up; ip -n $1 link set lo up; ip -n $1 route add default via $3.1; }
link tv1 vlan20 10.20.20; link tv2 vlan30 10.20.30; link head vlan40 10.20.40; link guest vlan50 10.20.50
echo 1 > /proc/sys/net/ipv4/ip_forward; echo 2 > /proc/sys/net/ipv4/conf/all/rp_filter
nft -f /mc/vlan40 || exit 1
cat > /send.py <<'P'
import socket, sys, time
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.setsockopt(0, 33, 4); s.setsockopt(0, 32, socket.inet_aton(sys.argv[1]))
end = time.time() + float(sys.argv[2])
while time.time() < end:
    for g in sys.argv[3:]: s.sendto(b"x" * 1316, (g, 5000))
    time.sleep(.02)
P
cat > /watch.py <<'P'
import socket, sys, time
group, mine, seconds = sys.argv[1], sys.argv[2], float(sys.argv[3])
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind((group, 5000)); s.settimeout(.2)
s.setsockopt(0, 35, socket.inet_aton(group) + socket.inet_aton(mine)); n, end = 0, time.time() + seconds
while time.time() < end:
    try: s.recv(2000); n += 1
    except OSError: pass
print(n)
P
watch() { ip netns exec $1 python3 /watch.py $2 $3.2 ${4:-3}; }
mkdir -p /etc/network-config-service /run/hotel-multicast
plan() { echo "{\"version\":2,\"multicast\":$1}" > /etc/network-config-service/p && mv /etc/network-config-service/p /etc/network-config-service/ports.json; }
state() { python3 -c "import json;s=json.load(open('/run/hotel-multicast/status.json'));print($1)"; }
plan '{"networks":["vlan20","vlan30"],"from":"vlan40","channels":["239.1.1.0/24"]}'
python3 -B /o/live-build-config/config/includes.chroot/usr/local/sbin/hotel-multicast & 
ip netns exec head python3 /send.py 10.20.40.2 50 239.1.1.5 239.9.9.9 &
sleep 2
ok "TVs are asked" 'ip netns exec tv1 cat /proc/net/igmp | grep -A0 e0 | grep -q V2'
ip netns exec tv2 sh -c 'cat /proc/net/dev' | awk '$1=="e0:" {print $2}' > /before
watch tv1 239.1.1.5 10.20.20 14 > /seen & sleep 12
ok "the report names the channel, its network and its speed" "state '[(c[\"group\"], c[\"networks\"], c[\"passing\"], c[\"mbps\"] > .3) for c in s[\"channels\"]]' | grep -q \"('239.1.1.5', \\['vlan20'\\], True, True)\""
ok "a channel that isn't listed is reported" "state 's[\"refused\"]' | grep -q 239.9.9.9"
wait %3; ok "a TV that asks gets the channel" '[ $(cat /seen) -gt 100 ]'
ok "a network where nobody asked gets nothing" '[ $(( $(ip netns exec tv2 cat /proc/net/dev | awk "\$1==\"e0:\" {print \$2}") - $(cat /before) )) -lt 20000 ]'
sleep 3; ip -s mroute > /m1; sleep 1
ok "it stops when the last TV leaves" 'ip mroute | grep 239.1.1.5 | grep -qv vlan20'
ok "a channel that isn't listed never crosses" '[ $(watch tv1 239.9.9.9 10.20.20 2) = 0 ]'
ok "a guest gets nothing" '[ $(watch guest 239.1.1.5 10.20.50 2) = 0 ]'
watch tv1 239.1.1.5 10.20.20 3 > /a & watch tv2 239.1.1.5 10.20.30 3 > /b; wait %3
ok "two networks can watch at once" '[ $(cat /a) -gt 50 ] && [ $(cat /b) -gt 50 ]'
# The TV headend on this device sends into one TV network. The others are served from there.
plan '{"networks":["vlan20","vlan30"],"from":"vlan20","channels":["239.1.1.0/24"]}'; sleep 2
nft -f /mc/vlan20; python3 /send.py 10.20.20.1 14 239.1.1.7 & sleep 1
ok "this device's own headend reaches the other TV network" '[ $(watch tv2 239.1.1.7 10.20.30) -gt 50 ]'
ok "and its own network directly" '[ $(watch tv1 239.1.1.7 10.20.20) -gt 50 ]'
ip link del vlan30; sleep 2; ip link add vlan30 type veth peer name e0; ip link set e0 netns tv2; ip addr add 10.20.30.1/24 dev vlan30; ip link set vlan30 up; ip -n tv2 addr add 10.20.30.2/24 dev e0; ip -n tv2 link set e0 up; sleep 2
ok "a network that comes back works again" '[ $(watch tv2 239.1.1.7 10.20.30) -gt 50 ]'
plan null; sleep 2
ok "it lets go of the kernel when switched off" '[ -z "$(ip mroute)" ] && [ $(wc -l < /proc/net/ip_mr_vif) = 1 ]'
[ $FAILED = 0 ] && echo ALL-PASS || { cat /run/hotel-multicast/status.json; ip mroute; exit 1; }

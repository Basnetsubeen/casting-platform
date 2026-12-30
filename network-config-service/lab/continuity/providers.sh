#!/bin/bash
set -euo pipefail
grep -qw aurora_wire_test /proc/cmdline
grep -qw role=peer /proc/cmdline
test "$PWD" = /lab && test "$(cat /sys/block/vdb/ro)" = 1 || exit 1
# Each ISP sees only its customer line, with independent NAT state and public addresses.
relays=203.0.113.80
originVia=203.0.113.77
if [[ ${RELAY_PAIR:-0} == 1 ]]; then
  relays='{ 203.0.113.140, 203.0.113.141 }'
  originVia=203.0.113.10
  ip link add brrelay type bridge
  for dev in eth2 eth3; do
    ip link set "$dev" master brrelay
    ip link set "$dev" up
  done
  ip link set brrelay up
  ip addr add 203.0.113.139/26 dev brrelay
  ip route add 203.0.113.77/32 via 203.0.113.138
else
  ip addr add 203.0.113.80/32 dev lo
fi
for i in 0 1 ${THIRD_WAN:+2}; do
  ns=isp$i
  ip netns add "$ns"
  incoming=eth$i
  port=$((51901+i))
  if [[ $i = 2 ]];then
    tar --keep-directory-symlink -xf extras.tar -C /
    modprobe pppoe
    ip -n isp0 link add link eth0 name eth2 type vlan id 405
    ip -n isp0 link set eth2 netns "$ns"
    port=51906
  else
    ip link set eth$i netns "$ns"
  fi
  ip link add transit$i type veth peer name outside netns "$ns"
  ip addr add 203.0.113.$((65+i*4))/30 dev transit$i
  ip link set transit$i up
  ip -n "$ns" addr add 203.0.113.$((66+i*4))/30 dev outside
  ip -n "$ns" link set outside up
  ip -n "$ns" link set eth$i up
  if [[ $i = 2 ]];then
    printf 'require-chap\nnoipdefault\nnoipv6\nnodefaultroute\nnoccp\n' >/etc/ppp/pppoe-server-options
    printf 'labhotel * lab-only *\n' >/etc/ppp/chap-secrets
    chmod 600 /etc/ppp/chap-secrets
    ip netns exec "$ns" pppoe-server -I eth2 -L 198.51.101.1 -R 198.51.101.2 -N 1
    incoming='ppp*'
  else
    ip -n "$ns" addr add "$(if [ "$i" = 0 ]; then echo 192.0.2.1/24; else echo 198.51.100.2/24; fi)" dev eth$i
  fi
  # Unequal latency and jitter between the two independent providers.
  ip netns exec "$ns" tc qdisc add dev outside root netem delay "$((8+8*i))ms" 1ms
  ip -n "$ns" route add default via 203.0.113.$((65+i*4))
  ip netns exec "$ns" sysctl -qw net.ipv4.ip_forward=1
  ip netns exec "$ns" nft -f - <<EOF
table ip provider {
 chain post { type nat hook postrouting priority srcnat; oifname "outside" masquerade; }
 chain forward { type filter hook forward priority filter; policy drop;
  ct state established,related accept
  iifname "eth$i" ip daddr 203.0.113.65 udp dport 9451 accept
  iifname "$incoming" ip daddr $relays udp dport $port counter accept
  iifname "$incoming" ip daddr 203.0.113.9 tcp dport 9400 counter accept
 }
}
EOF
done
ip netns add content
ip link add public type veth peer name origin netns content
ip addr add "$originVia/32" peer 203.0.113.9/32 dev public
ip link set public up
ip -n content link set lo up
ip -n content addr add 203.0.113.9/32 peer "$originVia/32" dev origin
ip -n content link set origin up
ip -n content route add default via "$originVia"
sysctl -qw net.ipv4.ip_forward=1
if [[ ${RELAY_PAIR:-0} != 1 ]]; then python3 aurora-continuity hub --internet public --keys hub; fi
ip netns exec content bash -e <<'OFFICE' &
  ip link add vpn-hub type wireguard
  wg set vpn-hub listen-port 51831 private-key hub.key peer "$(cat hotel.pub)" allowed-ips 10.45.0.0/24
  ip addr add 172.19.0.1/24 dev vpn-hub
  ip link set vpn-hub up
  ip route add 10.45.0.0/24 dev vpn-hub
  node traffic.cjs hub
OFFICE
nice -n 5 yes >/dev/null &
if [[ ${RELAY_PAIR:-0} == 1 ]]; then
  # Disposable lab only. The edge signals which relay to disconnect from
  # the content origin. Leave both WireGuard transports and ISP probes up.
  python3 -u - <<'FAULT'
import socket, subprocess, time
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
s.bind(("203.0.113.65",9451))
while True:
    msg, sender = s.recvfrom(32)
    if sender[0] != "203.0.113.66" or msg not in (b"1", b"2"):
        continue
    mac = "52:54:00:00:01:06" if msg == b"1" else "52:54:00:00:01:0b"
    subprocess.run(["nft","-f","-"], check=True, text=True, input=f"""
table ip outage {{
  chain forward {{
    type filter hook forward priority -10; policy accept;
    iifname "brrelay" ether saddr {mac} ip daddr 203.0.113.9 counter drop
  }}
}}
""")
    time.sleep(4)
    subprocess.run(["nft","list","table","ip","outage"], check=True)
    subprocess.run(["nft","delete","table","ip","outage"], check=True)
    break
FAULT
  wait
  exit
fi
while sleep 4; do
  wg show all transfer | cut -f1,3,4
  wg show all endpoints | cut -f1,3
done

# Isolated only. All links end inside this VM.
set -eu
grep -qw aurora_workload_lab /proc/cmdline
if [[ "$1" == links ]]; then
  ip netns add router
  ip link add svc0 type veth peer name port3 netns router
  ip link set svc0 up
  ip link add link svc0 name svc0.405 type vlan id 405
  ip link set svc0.405 up
  ip -n router link set lo up
  ip -n router link set port3 up
  ip -n router link add link port3 name vlan405 type vlan id 405
  ip -n router link set vlan405 up
  ip -n router addr add 172.30.45.1/24 dev vlan405
  for i in 1 5;do
    client=outside
    subnet=192.0.2
    if [[ "$i" == 5 ]]; then client=staff; subnet=10.10.40; fi
    ip netns add "$client"
    ip -n router link add port$i type veth peer name eth0 netns "$client"
    ip -n router addr add "$subnet.1/24" dev port$i
    ip -n router link set port$i up
    ip -n "$client" link set eth0 up
    ip -n "$client" addr add "$subnet.10/24" dev eth0
    ip -n "$client" addr add "$subnet.11/24" dev eth0
    ip -n "$client" route add default via "$subnet.1"
  done
  ip netns exec router sysctl -qw net.ipv4.ip_forward=1
  ip netns exec router nft -f service-rules.nft
  install -Dm600 service-plan.json /etc/network-config-service/ports.json
  exit 0
fi
docker network inspect hotel-net-adapters >/dev/null 2>&1 || docker network create --driver macvlan --opt parent=svc0.405 --label io.casting.appliance.network=approved --subnet 172.30.45.0/24 --gateway 172.30.45.1 hotel-net-adapters
mkdir -p /srv/casting/workloads/network
printf '%s\n' '[{"vlan":405,"address":"172.30.45.12/24","device":"svc0.405","trunk":"port3","network":"hotel-net-adapters"}]' >/srv/casting/workloads/network/zones.json
# A separate PMS peer, never a listener on the protected gateway.
ip netns add pms
ip link add link svc0.405 name peer netns pms type macvlan mode bridge
ip -n pms address add 172.30.45.20/24 dev peer
ip -n pms link set peer up
ip netns exec pms python3 -u service-traffic.py interface &
for client in staff outside; do ip netns exec "$client" python3 -u service-traffic.py "$client" & done

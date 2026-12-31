#!/bin/bash
set -euo pipefail
exec >/dev/hvc0 2>&1
grep -qw aurora_wire_test /proc/cmdline
test "$PWD" = /lab
grep -Eq 'role=(edge|peer|alpha|beta)( |$)' /proc/cmdline
test "$(cat /sys/block/vdb/ro)" = 1
export NO_COLOR=1 WAN_LAB=dual
trap 'echo LAB failure "$LINENO"; if [[ -f aurora-continuity ]];then journalctl --no-pager -n 15 -u aurora-continuity; wg show all latest-handshakes; ip -s link show au-path1; ip route show table 12250; tc -s filter show dev au-path1 egress; fi; journalctl -n 12 -u hotel-pppoe@5;ip -br addr; ip route; ip rule; wg show all transfer; journalctl --no-pager -n 14 -u network-config-service -u portal-service' ERR
if [[ -f relay_pair.py ]]; then
  export RELAY_PAIR=1
  width=2
  if [[ -f hotel-pppoe@.service ]]; then export THIRD_WAN=1; width=3; fi
  if grep -Eq 'role=(alpha|beta)( |$)' /proc/cmdline; then
    # Older routing fixtures create /lab unconditionally and exit on reboot.
    sed -i 's|mkdir /lab |mkdir -p /lab |' /etc/systemd/system/probe.service
    sync
    node=1
    if grep -qw role=beta /proc/cmdline; then node=2; fi
    tar --keep-directory-symlink -xf arp.tar -C /
    ip link set eth0 up
    ip addr add 203.0.113.$((139+node))/26 dev eth0
    ip route add default via 203.0.113.139
    sysctl -qw net.ipv4.ip_forward=1
    nice -n 5 yes >/dev/null &
    exec python3 -u aurora-continuity hub --line-count "$width" --node "$node" --probe 203.0.113.9:9400 --keys hub --internet eth0 --egress 203.0.113.77 --next-hop 203.0.113.138
  fi
fi
mkdir -p /run/lab
cp *.mjs /run/lab/
if [[ -f aurora-continuity ]]; then
  export CONTINUITY_RELAY=1
  if grep -qw role=peer /proc/cmdline; then
    bash providers.sh
    exit
  fi
fi
if grep -qw role=peer /proc/cmdline;then
  ip addr add 192.0.2.1/24 dev eth0
  ip addr add 198.51.100.2/24 dev eth1
  ip link set eth0 up;ip link set eth1 up
  ip addr add 203.0.113.9/32 dev lo
  # Emulate both providers routing the authorised /32 on the receiving path.
  ip route add 203.0.113.77 via 192.0.2.10
  for f in /proc/sys/net/ipv4/conf/*/rp_filter;do echo 0 > "$f";done
  # Model an upstream routing the whole /32, including receive-only media.
  # Infer the live return link from packet ingress, independently of the
  # fault schedule. Per-flow return routing would strand idle downloads.
  python3 -u - <<'PY' &
import socket, struct, subprocess
sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
sock.setsockopt(socket.IPPROTO_IP, 8, 1)  # IP_PKTINFO
sock.bind(("203.0.113.9", 9450))
last = None
while True:
    data, info, flags, src = sock.recvmsg(64, 128)
    if src[0] != "203.0.113.77" or data != b"route":
        continue
    for level, kind, value in info:
        if level != socket.IPPROTO_IP or kind != 8:
            continue
        nic = socket.if_indextoname(struct.unpack_from("I", value)[0])
        if nic != last:
            via = {"eth0":"192.0.2.10", "eth1":"198.51.100.1"}[nic]
            subprocess.run(["ip","route","replace","203.0.113.77/32","via",via], check=True)
            print("LAB provider return path", nic)
            last = nic
PY
  ip link add hub type wireguard
  wg set hub listen-port 51831 private-key hub.key peer "$(cat hotel.pub)" allowed-ips 10.45.0.0/24
  ip addr add 172.19.0.1/24 dev hub
  ip link set hub up
  ip route add 10.45.0.0/24 dev hub
  nice -n 5 yes >/dev/null &
  node traffic.cjs hub
  exit
fi
# The hotel VM has four private LANs and two virtual cables to the hub.
ip link set eth1 name port6
ip link set port6 up
ip link add br0 type bridge
ip link set eth0 master br0
ip link set eth0 up
ip link set br0 up
ip link add port1 type veth peer name cable
ip link set cable master br0
ip link set cable up
ip link set port1 up
for n in 2 3 4 5;do
  if [[ $n == 5 && ${THIRD_WAN:-0} == 1 ]]; then
    # Carry the private test wire over a separate VLAN (VZ limits each VM to four NICs).
    ip link add link eth0 name port5 type vlan id 405
    ip link set port5 up
    cp hotel-pppoe@.service /etc/systemd/system/
    modprobe pppoe
    continue
  fi
  ip netns add room$n
  ip link add port$n type veth peer name client$n netns room$n
  ip link set port$n up
  ip -n room$n link set lo up
  ip -n room$n link set client$n up
done
tar --keep-directory-symlink -xf extras.tar -C /
ldconfig
id dnsmasq >/dev/null 2>&1 || useradd -r -d /var/lib/misc -s /usr/sbin/nologin dnsmasq
mkdir -p /etc/network-config-service /var/lib/misc /etc/dnsmasq.d
install -m 640 -g systemd-network hotel.key /etc/network-config-service/vpn.key
for svc in network-config-service portal-service;do
 mkdir -p /opt/$svc
 tar --warning=no-unknown-keyword -xf "$svc.tar" -C /opt/$svc
 cp /opt/$svc/deploy/*.service /etc/systemd/system/
done
systemctl daemon-reload
systemctl mask systemd-networkd-wait-online.service
systemctl start portal-block systemd-networkd network-config-service portal-service
if [[ -f aurora-continuity ]]; then
  install -m 755 aurora-continuity /usr/local/sbin/aurora-continuity
  install -d -m 700 /etc/aurora-continuity
  install -m 600 edge/* /etc/aurora-continuity/
  endpoints=203.0.113.80
  if [[ -f relay_pair.py ]]; then
    install -m 644 relay_pair.py /usr/local/sbin/
    endpoints='203.0.113.140 --secondary 203.0.113.141 --egress 203.0.113.77'
  fi
  echo "OPTIONS=--relay $endpoints --lines port1 port6${THIRD_WAN:+ pppoe5} --site 203.0.113.9:51831 --bridge docker0" >/etc/aurora-continuity/edge.env
fi
node /run/lab/check.mjs
echo LAB PASS

set -eu
export NO_COLOR=1
if [ -c /dev/hvc0 ]; then exec >/dev/hvc0 2>&1; fi
mode=$(cat mode)
rapid=false
if [ "$mode" = adaptive ] || [ "$mode" = rapid ] || [ "$mode" = bfd-rapid ] || [ "$mode" = bfd-adaptive ]; then rapid=true; fi
stress=false
if [ "$mode" = adaptive ] || [ "$mode" = rapid ] || [ "$mode" = loaded ]; then stress=true; fi
trap 'echo LAB failure; ip route; journalctl --no-pager -n 40 -u "aurora-route@*"' ERR
cp aurora-route@.service /etc/systemd/system/
systemctl daemon-reload
install -d -o frr -g frrvty -m 775 /run/frr
if ! grep -q role=edge /proc/cmdline; then
  ip link set eth0 name port4
  ip link set port4 up
  n=2; overlay=2; port=53101; role=peer
  if grep -q role=backup /proc/cmdline; then n=3; overlay=6; port=53102; role=backup; fi
  ip addr add 10.20.0.$n/24 dev port4
  ip link add transit type wireguard
  wg set transit private-key "$role.privateKey" listen-port "$port" peer "$(cat edge.publicKey)" allowed-ips "10.254.250.$((overlay-1))/32,224.0.0.0/4"
  ip addr add "10.254.250.$overlay/30" dev transit
  ip link set transit mtu 1400 multicast on up
  ip link add testnet type dummy
  ip link set testnet up
  ip addr add 172.20.0.1/24 dev testnet
  ip addr add 172.21.0.1/24 dev testnet
  sed -i -E 's/^(bgpd|ospfd|ripd|eigrpd)=no/\1=yes/' /etc/frr/daemons
  cat > /etc/frr/frr.conf <<'EOF'
router bgp 64513
 bgp router-id 10.20.0.2
 no bgp ebgp-requires-policy
 neighbor 10.20.0.1 remote-as 64512
 address-family ipv4 unicast
  network 172.20.0.0/24
  network 172.21.0.0/24
 exit-address-family
exit
router ospf
 ospf router-id 10.20.0.2
 network 10.20.0.0/24 area 0.0.0.0
 network 172.20.0.0/24 area 0.0.0.0
 network 172.21.0.0/24 area 0.0.0.0
exit
router rip
 version 2
 network port4
 network testnet
 no passive-interface port4
exit
router eigrp 90
 network 10.20.0.0/24
 network 172.20.0.0/24
 network 172.21.0.0/24
exit
EOF
  if $stress || $rapid || [ "$mode" = bfd ] || [ "$(cat mode)" = concurrent ] || [ "$(cat mode)" = interior ]; then
    # Each interior protocol advertises distinct connected networks.
    sed -i -e '/^router ospf/,$d' -e '/neighbor 10.20.0.1/d' -e "s/10.20.0.2/10.20.0.$n/" /etc/frr/frr.conf
    if [ "$role" = peer ] && [ "$(cat mode)" = interior ]; then
      for octet in 27 28; do
        ip link add net$octet type dummy
        ip link set net$octet up
        ip addr add 172.$octet.0.1/24 dev net$octet
      done
      cat >>/etc/frr/frr.conf <<'EDGE'
interface transit
 ip ospf hello-interval 1
 ip ospf dead-interval 4
exit
router ospf
 ospf router-id 10.20.0.2
 network 10.254.250.0/30 area 0.0.0.0
 network 172.27.0.0/24 area 0.0.0.0
exit
router rip
 version 2
 timers basic 5 20 15
 network transit
 network net28
 no passive-interface transit
exit
EDGE
    elif [ "$role" = peer ]; then
      ip addr add 172.26.0.1/24 dev testnet
      sed -i '/network 172.21.0.0/a\  network 172.26.0.0/24' /etc/frr/frr.conf
    fi
    if [ "$role" = backup ]; then
      for octet in 22 23 24 25; do
        ip link add net$octet type dummy
        ip link set net$octet up
        ip addr add 172.$octet.0.1/24 dev net$octet
      done
      cat >>/etc/frr/frr.conf <<'EXTRA'
interface transit
 ip ospf hello-interval 1
 ip ospf dead-interval 4
exit
router ospf
 ospf router-id 10.20.0.3
 network 10.254.250.4/30 area 0.0.0.0
 network 172.22.0.0/24 area 0.0.0.0
 network 172.23.0.0/24 area 0.0.0.0
exit
router rip
 version 2
 timers basic 5 20 15
 network transit
 network net24
 no passive-interface transit
exit
router eigrp 90
 network 10.254.250.4/30
 network 172.25.0.0/24
exit
EXTRA
    fi
  elif [ "$(cat mode)" = authenticated ]; then
    sed -i -e "/neighbor 10.20.0.1/d" -e "s/10.20.0.2/10.20.0.$n/" -e "s@10.20.0.0/24@10.254.250.$((overlay-2))/30@" -e "s/port4/transit/" /etc/frr/frr.conf
  elif [ "$role" = backup ]; then
    sed -i -e '/^router ospf/,$d' -e '/neighbor 10.20.0.1/d' -e 's/10.20.0.2/10.20.0.3/' /etc/frr/frr.conf
  fi
  sed -i "/^router bgp/a\\ neighbor 10.254.250.$((overlay-1)) remote-as 64512" /etc/frr/frr.conf
  if $stress || $rapid || [ "$mode" = bfd ]; then
    sed -i 's/^bfdd=no/bfdd=yes/' /etc/frr/daemons
    sed -i -e "/neighbor 10.254.250.$((overlay-1)) remote-as/a\\ neighbor 10.254.250.$((overlay-1)) bfd profile AURORA" -e '/^interface transit/a\ ip ospf bfd\n ip ospf bfd profile AURORA' /etc/frr/frr.conf
    cat >>/etc/frr/frr.conf <<'BFD'
bfd
 profile AURORA
  receive-interval 200
  transmit-interval 200
  detect-multiplier 3
 exit
exit
BFD
    if $rapid; then sed -i 's/-interval 200/-interval 100/g' /etc/frr/frr.conf; fi
  fi
  systemctl start frr
  echo LAB peer ready
  if $stress; then
    node traffic.cjs "$role" &
    if [ -f saturate ]; then
      yes >/dev/null &
      yes >/dev/null &
    else
      nice -n 19 sha256sum /dev/zero >/dev/null &
    fi
  fi
  if [ "$mode" = bfd ] || [ "$mode" = bfd-rapid ] || [ "$mode" = bfd-adaptive ]; then
    while true; do sleep 3; vtysh -c "show bfd peers json" -c "show bgp ipv4 unicast"; done
  fi
  if [ "$(cat mode)" = concurrent ] && [ "$role" = peer ]; then
    while true; do sleep 2; vtysh -c "show bgp ipv4 unicast"; done
  fi
  if [ "$(cat mode)" = concurrent ] || [ "$(cat mode)" = interior ]; then
    while true; do
      sleep 3
      vtysh -c "show ip ospf database external" -c "show ip rip"
    done
  fi
  while true; do sleep 15; vtysh -c "show ip route"; done
fi
mkdir -p /etc/network-config-service
install -m600 edge.privateKey /etc/network-config-service/routing.key
ip link add port4 type bridge
for dev in eth0 eth1; do ip link set "$dev" master port4; ip link set "$dev" up; done
ip link set port4 up
ip addr add 10.20.0.1/24 dev port4
if [ -f impaired ] || [ "$mode" = clock ]; then
  ip link add port3 type veth peer name port6
  ip link set port3 up
  ip link set port6 up
  result=$(python3 aurora-port-check port3 port6) || [ "$?" = 1 ]
  echo "$result" | grep 'Unexpected two-way link'
  echo LAB reciprocal patch cable detected
  ip link del port3
  for n in 3 6; do
    ip link add port$n type veth peer name isolated$n
    ip link set isolated$n up
    ip link set port$n up
  done
  python3 aurora-port-check port3 port6
  echo LAB separate ports passed
  ip link del port3
  ip link del port6
fi
for n in 3 6; do ip link add port$n type dummy; ip link set port$n up; done
sysctl -w net.ipv4.ip_forward=1
client() {
  ip netns add "$1"
  ip link add "$2" type veth peer name ve netns "$1"
  ip addr add "$3.1/24" dev "$2"
  ip link set "$2" up
  ip -n "$1" addr add "$3.2/24" dev ve
  ip -n "$1" link set ve up
  ip -n "$1" route add default via "$3.1"
}
if [ "$mode" = firewall ]; then
  client conference vlan200 10.80.0
  client guest port2 10.10.20
elif [ "$mode" = wan ]; then
  ip link del port6
  client second port6 198.51.100
  client guest port2 10.10.20
elif $stress; then
  client guest port2 10.10.20
  ip -n guest addr add 10.10.20.3/24 dev ve
else
  ip link add port2 type dummy
  ip link set port2 up
fi
client outside port1 192.0.2
client inside port5 10.10.40
ip addr add 192.0.2.3/24 dev port1
ip addr add 192.0.2.4/24 dev port1
if [ "$mode" = wan ]; then
  for side in outside second; do
    ip -n "$side" addr add 203.0.113.9/32 dev ve
    ip netns exec "$side" node -e 'require("net").createServer(s=>s.end()).listen(443,"203.0.113.9")' &
  done
  echo '[]' | /usr/bin/python3 -I "$PWD/probe.py"
  ip route add default via 192.0.2.2 dev port1 table 12401
  ip route add default via 198.51.100.2 dev port6 table 12406
fi
if [ "$mode" = clock ]; then
  grep -qw 'role=edge' /proc/cmdline
  install -m 755 systemd-timesyncd /lib/systemd/
  install -m 644 systemd-timesyncd.service /lib/systemd/system/
  systemd-sysusers "$PWD/systemd-timesync.conf"
  printf '[Time]\nNTP=192.0.2.2\nFallbackNTP=\n' >/etc/systemd/timesyncd.conf
  systemctl daemon-reload
  ip netns exec outside node clock.mjs &
fi
node --no-opt probe.mjs

#!/bin/bash
# Real systemd-networkd, its DHCP server and our firewall: one network on a VLAN trunk and on two more sockets, with a
# gateway address of its own, known devices only and a speed limit. Where Docker loaded br_netfilter, the firewall sees what
# only passes between sockets too. Docker sets no drop policy here: networkd has switched forwarding on before it starts.
# Run from network-config-service/ (needs Docker, about a minute):
#   npx tsx test/print-sockets.mts /tmp/sockets
#   docker run --rm --privileged -v /tmp/sockets:/j:ro -v "$PWD/test/network-sockets.sh:/t.sh:ro" debian:12-slim timeout 170 bash /t.sh
command -v networkctl >/dev/null && command -v iperf3 >/dev/null || { apt-get update -qq && apt-get install -y -qq --no-install-recommends systemd dbus iproute2 iputils-ping nftables udhcpc iperf3; } >/dev/null 2>&1
N=/etc/systemd/network; FAILED=0; GW=10.10.100.254
ok() { if eval "$2"; then echo "PASS $1"; else echo "FAIL $1"; FAILED=1; fi; }
no() { if eval "$2"; then echo "FAIL $1"; FAILED=1; else echo "PASS $1"; fi; }
# Each cable ends in a device of its own. "net" is the internet.
for i in 1 3 4 6; do
  ip netns add d$i; ip link add port$i type veth peer name e0 netns d$i; ip -n d$i link set e0 address 02:00:00:00:00:0$i up; ip -n d$i link set lo up
done
ip -n d1 addr add 198.51.100.1/24 dev e0
for v in 30 100; do ip -n d3 link add link e0 name v$v type vlan id $v; ip -n d3 link set v$v up; done
at() { n=$1; shift; ip netns exec d$n "$@"; }
static() { ip -n d$1 addr flush dev $2; ip -n d$1 addr add $3 dev $2; ip -n d$1 route replace default via ${4:-$GW} 2>/dev/null; }
reach() { for _ in $(seq ${3:-40}); do at $1 ping -c1 -W1 $2 >/dev/null 2>&1 && return 0; sleep 0.25; done; return 1; }
lease() { ip -n d$1 addr flush dev $2; at $1 udhcpc -i $2 -n -q -f -t 6 -T 1 -s /bin/true 2>&1 | grep -oE "lease of [0-9.]+" | cut -d' ' -f3; }
start() { /lib/systemd/systemd-networkd >>/log 2>&1 & NET=$!; }
apply() {
  rm -f $N/10-* $N/15-* $N/20-*; cp /j/$1/*.net* $N/; networkctl reload
  while read -r link; do [ -e /sys/class/net/$link ] && networkctl delete $link; done < /j/$1/delete
  [ "$2" = first ] || { kill $NET; wait $NET; start; }
  nft -f /j/$1/rules
  # The gateway ignores pings from private networks. Here they are the test, so they count once every other rule let them pass.
  nft add rule inet hotelgw input icmp type echo-request accept
}
mkdir -p $N /run/systemd/netif /run/dbus; dbus-daemon --system --fork; echo 1 > /proc/sys/net/ipv4/ip_forward
cat /proc/sys/net/bridge/bridge-nf-call-iptables 2>/dev/null | sed 's/^/bridge frames shown to the firewall: /'
mount -o remount,ro /sys; cp /j/alone/*.net* $N/; start; apply alone first
static 3 v100 10.10.100.30/24; ok "a device on the trunk reaches the gateway at the address chosen for it" "reach 3 $GW"
no "nothing answers on the first address" "reach 3 10.10.100.1 2"
static 4 e0 10.10.100.31/24; no "an unused socket is dead" "reach 4 $GW 4"

apply sockets
ok "a plain device on port 4 reaches the gateway" "reach 4 $GW"; static 6 e0 10.10.100.32/24; ok "and on port 6" "reach 6 $GW"
ok "devices on two sockets reach each other" "reach 4 10.10.100.32"
ok "they reach the internet through the gateway" "reach 4 198.51.100.1"
static 3 e0 10.10.100.33/24; ip -n d3 addr flush dev v100; ok "a device on the trunk port needs no VLAN number" "reach 3 $GW"; ip -n d3 addr flush dev e0
static 3 v30 10.10.30.9/24 10.10.30.1; ok "the TV network still works on the trunk" "reach 3 10.10.30.1"
static 4 e0 10.10.30.50/24 10.10.30.1; no "a socket never reaches another network of the trunk" "reach 4 10.10.30.1 4"
ip -n d4 link add link e0 name v30 type vlan id 30; ip -n d4 link set v30 up; static 4 v30 10.10.30.51/24 10.10.30.1; no "not even by sending that VLAN number itself" "reach 4 10.10.30.1 4"; ip -n d4 link del v30
ok "DHCP gives a known device its own address on its socket" '[ "$(lease 4 e0)" = 10.10.100.20 ]'
ip -n d6 link set e0 address 02:00:00:00:00:99; got=$(lease 6 e0); ok "and any other device one from the range ($got)" '[[ "$got" =~ ^10\.10\.100\.(5[0-9]|[6-9][0-9])$ ]]'
printf '#!/bin/sh\n[ "$1" = bound ] && echo "dns=$dns router=$router"\n' > /ask; chmod +x /ask
told=$(at 4 udhcpc -i e0 -n -q -f -t 6 -T 1 -s /ask 2>/dev/null | grep dns=); ok "it is told the internet line's name server and this network's gateway ($told)" '[ "$told" = "dns=198.51.100.1 router=$GW" ]'
ok "given out as leases the console can read" 'busctl get-property org.freedesktop.network1 "$(busctl tree --list org.freedesktop.network1 | grep "/link/" | while read -r p; do busctl get-property org.freedesktop.network1 "$p" org.freedesktop.network1.DHCPServer Leases >/dev/null 2>&1 && busctl -j get-property org.freedesktop.network1 "$p" org.freedesktop.network1.DHCPServer Leases | grep -q "10,10,100" && echo "$p"; done | head -1)" org.freedesktop.network1.DHCPServer Leases'
busctl -j get-property org.freedesktop.network1 /org/freedesktop/network1/link/_3$(cat /sys/class/net/vlan100/ifindex | head -c1)$(tail -c +2 /sys/class/net/vlan100/ifindex) org.freedesktop.network1.DHCPServer Leases 2>&1 | head -c 600; echo

apply fewer
static 6 e0 10.10.100.32/24; no "a socket taken away is dead again" "reach 6 $GW 6"; static 4 e0 10.10.100.31/24; ok "the other one goes on" "reach 4 $GW"
static 3 v100 10.10.100.30/24; ok "a plain device reaches one behind the trunk's VLAN number" "reach 4 10.10.100.30"

apply known
ok "a known device still works" "reach 4 $GW"; static 6 e0 10.10.100.32/24; no "a stranger can't reach the gateway" "reach 6 $GW 8"; no "or get an address" '[ -n "$(lease 6 e0)" ]'
static 6 e0 10.10.100.32/24; no "or the internet" "reach 6 198.51.100.1 4"
at 1 iperf3 -s -D; sleep 0.5
rate() { at 4 iperf3 -c 198.51.100.1 -t 6 -O 1 -J "$@" | grep -A12 '"sum_received"' | grep bits_per_second | grep -oE '[0-9]+' | head -1; }
up=$(rate); down=$(rate -R); echo "with a limit of 20 Mbps: up $((up / 1000000)), down $((down / 1000000)) Mbps"
for way in up down; do ok "the limit holds, and leaves most of the speed ($way)" "[ $((${!way} / 1000)) -gt 12000 ] && [ $((${!way} / 1000)) -lt 22000 ]"; done

# The cameras still point at an old router's address, and one place on the internet is closed to everyone.
apply more
static 4 e0 10.10.100.31/24 10.10.100.7; ok "a device that still points at an old router goes on, because this device answers there" "reach 4 198.51.100.1"
ok "the gateway's own address stays the first one it speaks from" '[ "$(ip -4 route get 10.10.100.31 | grep -oE "src [0-9.]+")" = "src $GW" ]'
ip -n d1 addr add 203.0.113.9/32 dev lo; ip -n d1 addr add 203.0.112.9/32 dev lo; ip route replace 203.0.112.0/23 via 198.51.100.1
no "a blocked destination is never reached, not even with a wider route to it" "reach 4 203.0.113.9 6"; ok "the one beside it is" "reach 4 203.0.112.9"

ip -4 route flush type blackhole proto static; apply again  # the service clears it before networkd reads its files again
static 3 v100 10.10.100.30/24; ok "it goes back to one cable" "reach 3 $GW"; no "the extra address is gone" "reach 3 10.10.100.7 4"; static 3 v100 10.10.100.30/24; ip route replace 203.0.112.0/23 via 198.51.100.1; ok "and the destination is open again" "reach 3 203.0.113.9"; ok "and nothing is left behind" '[ ! -e /sys/class/net/sw3 ] && ip -o link show vlan100 | grep -q "vlan100@port3"'
[ $FAILED = 0 ] && echo ALL-PASS || { tail -30 /log; exit 1; }

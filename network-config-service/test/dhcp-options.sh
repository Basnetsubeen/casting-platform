#!/bin/bash
# Real systemd-networkd and a real DHCP client: extra options, DNS, domain and a fixed address, on a VLAN.
# Run from network-config-service/ (needs Docker, about 30 seconds):
#   npx tsx test/print-enterprise.mts /tmp/ent
#   docker run --rm --privileged -v /tmp/ent:/ent:ro -v "$PWD/test/dhcp-options.sh:/t.sh:ro" debian:12-slim timeout 300 bash /t.sh
set -e
command -v wg >/dev/null || { apt-get update -qq && apt-get install -y -qq systemd iproute2 busybox wireguard-tools; } >/dev/null 2>&1
. /ent/keys
ip netns add phone
ip link add port3 type veth peer name p3; ip link set p3 netns phone; ip link set port3 up; ip -n phone link set p3 up
ip -n phone link add link p3 name v130 type vlan id 130; ip -n phone link set v130 address 02:00:00:00:00:55; ip -n phone link set v130 up
mkdir -p /etc/network-config-service /run/systemd/netif; echo "$GW" > /etc/network-config-service/vpn.key
chown root:systemd-network /etc/network-config-service/vpn.key; chmod 640 /etc/network-config-service/vpn.key
cp /ent/network/10-port3.network /ent/network/20-* /ent/network/30-* /etc/systemd/network/
# Without a device manager, networkd only sets ports up when /sys is read-only, as in a container.
mount -o remount,ro /sys
/lib/systemd/systemd-networkd > /log 2>&1 & 
for i in $(seq 20); do ip addr show vlan130 2>/dev/null | grep -q 10.30.0.1 && break; sleep 0.5; done
cat > /got.sh <<'SH'
#!/bin/sh
[ "$1" = bound ] && env > /lease
exit 0
SH
chmod +x /got.sh
ip netns exec phone busybox udhcpc -i v130 -n -q -t 8 -T 1 -s /got.sh -O 42 -O 43 -O 66 -O 67 -O 150 -O 160 -O 15 >/dev/null 2>&1 || true
FAILED=0
has() { grep -qi -- "$2" /lease && echo "PASS $1" || { echo "FAIL $1 (wanted $2)"; FAILED=1; }; }
touch /lease
has "fixed address for a known device" "^ip=10.30.0.10$"
has "DNS server" "^dns=10.30.0.5$"
has "domain" "^domain=voice.hotel.example$"
has "time server" "^ntpsrv=10.30.0.6$"
has "phone settings address" "^tftp=phones.example.com$"
has "phone settings page" "opt160=$(printf https://phones.example.com/cfg | od -An -tx1 | tr -d ' \n')$"
has "phone system list" "opt150=0a1e00070a1e0008$"
has "controller for access points" "opt43=01040a1e0009$"
ip link show wg-hotel >/dev/null 2>&1 && wg show wg-hotel peers | grep -q "$LAPTOP_PUB" && echo "PASS networkd starts the VPN with its peers" || { echo "FAIL VPN interface"; FAILED=1; }
wg show wg-hotel public-key | grep -qF "$GW_PUB" && echo "PASS the VPN uses the gateway's key" || { echo "FAIL VPN key"; FAILED=1; }
kill -0 %1 && echo "PASS networkd is still running" || { echo "FAIL networkd crashed"; FAILED=1; }
[ $FAILED = 0 ] && echo ALL-PASS || cat /lease
kill %1; exit $FAILED

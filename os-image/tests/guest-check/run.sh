#!/usr/bin/env bash
# The pretend guest against a real kernel, the hotel's own firewall, sign-in rules and address service, under its real
# sandbox. Then each part is broken on purpose. Needs Docker and `npm ci` in network-config-service. Takes about a minute.
set -euo pipefail
cd "$(dirname "$0")/../../.."
NAME=hotel-guest-check-drill MADE=$(mktemp -d)
network-config-service/node_modules/.bin/tsx os-image/tests/guest-check/print.mts "$MADE"
docker build -q -t "$NAME" -f os-image/tests/guest-check/Dockerfile . >/dev/null
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -r "$MADE"' EXIT
docker run -d --name "$NAME" --privileged --network none --cgroupns private --tmpfs /run --tmpfs /tmp "$NAME" >/dev/null
docker cp -q "$MADE/." "$NAME:/made"
on() { docker exec -i "$NAME" "$@"; }
FAILED=0
status() { on python3 -c "import json;s=json.load(open('/run/hotel-guest-check/status.json'));l=s['last'] or {'networks':[]};n={x['id']:{**x,'c':{c['id']:c['ok'] for c in x['checks']}} for x in l['networks']};print($1)"; }
# Asks for a test and waits for one that began after the question.
check() { local before; before=$(status "s['last'] and s['last']['at']"); on touch /run/hotel-guest-check/ask
  for _ in $(seq 60); do [ "$(status "s['running'] or (s['last'] and s['last']['at'])")" != "$before" ] && [ "$(status "s['running']")" = False ] && return; sleep 1; done
  echo "FAIL: no result came"; on journalctl -u hotel-guest-check --no-pager | tail -20; exit 1; }
ok() { if [ "$(status "$2")" = True ]; then echo "PASS: $1"; else echo "FAIL: $1"; status "json.dumps([l,s.get('servers')])"; on journalctl -u hotel-guest-check --no-pager | tail -8; FAILED=1; fi; }
phone() { on ip netns exec phone python3 -c "import socket;socket.create_connection(('10.10.20.1',8080),3)" 2>/dev/null; }
clean() { [ -z "$(on sh -c 'ip -o link show hotelcheck0 2>/dev/null; nft list tables | grep -E "guest_check|other_servers"; ip neigh show | grep -i 02:47:43:48:4b:01; grep -i 02:47:43:48:4b:01 /var/lib/portal-service/dnsmasq.leases')" ]; }

for _ in $(seq 30); do on systemctl is-system-running 2>/dev/null | grep -qE "running|degraded" && break; sleep 1; done
on sh /hotel.sh; on systemctl daemon-reload; on systemctl start hotel-guest-check; sleep 2
heard() { on python3 -c "import socket;socket.create_connection(('10.10.30.20',8009),5)" || { echo "FAIL: the drill's own Chromecast does not answer"; exit 1; }; }; heard
phone || { echo "FAIL: the drill's own phone has no gateway"; exit 1; }

check
ok "a healthy network with a sign-in page passes" "n['port2']['state']=='ok' and n['port2']['c']=={'address':True,'names':True,'page':True,'closed':True,'staff':True,'devices':True,'control':True,'space':True}"
ok "nobody else hands out addresses, and all four networks were searched" "s['servers']['found']==[] and s['servers']['searched']==['port2','vlan30','vlan50','port5']"
ok "a healthy open network passes" "n['vlan50']['state']=='ok' and n['vlan50']['c']['internet'] is True and n['vlan50']['c']['staff'] is True"
if clean; then echo "PASS: nothing is left behind: no port, no firewall table, no address in use"; else echo "FAIL: something was left behind"; FAILED=1; fi
phone && echo "PASS: a real phone beside it is not disturbed" || { echo "FAIL: the real phone lost its gateway"; FAILED=1; }

# A guest's own router, plugged in the wrong way round: it answers phones that ask for an address.
# Like many routers, it drops what comes from an address it has no way back to. A phone asks from 0.0.0.0.
on ip -n phone addr flush dev e0; on ip -n phone addr add 192.168.0.1/24 dev e0; on ip netns exec phone sh -c 'for d in all e0; do echo 1 > /proc/sys/net/ipv4/conf/$d/rp_filter; done'
on systemd-run -q --unit stranger ip netns exec phone dnsmasq -k -C /dev/null --port=0 --interface=e0 --dhcp-range=192.168.0.50,192.168.0.99,1h --dhcp-leasefile=/tmp/stranger
# A cable that makes a loop behind the switch: whatever leaves comes back in.
on ip netns exec trunk sh -c 'tc qdisc add dev e0 clsact && tc filter add dev e0 ingress matchall action mirred egress redirect dev e0'
check
ok "it finds the other router with its hardware address, on the right network" "[(f['network'],f['address'],f['guest'],f['own']) for f in s['servers']['found'] if f['network']=='port2']==[('port2','192.168.0.1',True,False)] and [f['mac'] for f in s['servers']['found'] if f['network']=='port2']==['$(on ip netns exec phone cat /sys/class/net/e0/address)']"
ok "it tells a loop from a stranger, because its own question comes back" "{(f['network'],f['own']) for f in s['servers']['found'] if f['network']!='port2'}=={('vlan30',True),('vlan50',True)}"
on systemctl stop stranger; on ip -n phone addr flush dev e0; on ip -n phone addr add 10.10.20.200/24 dev e0; on ip netns exec trunk tc qdisc del dev e0 clsact

heard; on sh -c 'mkdir -p /site/api/dm; echo "[]" > /site/api/dm/devices; nft insert rule inet hotelgw forward ip saddr 10.10.20.0/24 tcp dport { 4000, 8009 } accept'
check
ok "it finds a Chromecast within reach, and staff controls that answer a forged address" "n['port2']['state']=='failed' and n['port2']['c']['control'] is False and n['port2']['c']['closed'] is True and n['port2']['c']['devices'] is False"

on nft flush chain inet hotelgw_portal forward; on nft insert rule inet hotelgw forward ip saddr 10.10.20.0/24 tcp dport 3000 accept; on systemctl stop apps
on sh -c 'nft insert rule inet hotelgw input iifname port2 tcp dport 22 accept'
check
ok "it finds internet without signing in, a dead sign-in page and an open remote support port" "n['port2']['state']=='failed' and [n['port2']['c'][k] for k in ('address','names','page','closed','staff','devices')]==[True,True,False,False,False,False] and n['port2']['since']>0"
on nft -f /made/firewall.nft; on nft -f /made/portal.nft; on systemd-run -q --unit apps2 ip netns exec apps python3 /serve.py page 3000 5173

on ip link set port1 down
check
ok "a dead internet line is reported as not known, not as a fault of the guest network" "n['port2']['c']['names'] is None and n['port2']['c']['page'] is True and n['port2']['state']=='skipped'"
on ip link set port1 up; on ip route replace default via 203.0.113.1

on systemctl stop dns-here
on ip -n phone link set e0 down
# A change to the network settings starts a test by itself.
before=$(status "l['at']"); on sh -c 'cp /made/ports.json /etc/network-config-service/new && mv /etc/network-config-service/new /etc/network-config-service/ports.json'
for _ in $(seq 60); do [ "$(status "l.get('at',0)>$before and not s['running']")" = True ] && break; sleep 1; done
ok "after a change it tests by itself, finds that no address is handed out, and does not guess about an unplugged port" "l['why']=='change' and n['vlan50']['c'].get('address') is False and n['port2']['state']=='skipped'"
if clean; then echo "PASS: nothing is left behind after a failed test either"; else echo "FAIL: something was left behind after a failed test"; FAILED=1; fi
exit $FAILED

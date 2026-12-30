#!/bin/bash
# Real-kernel check of line rules, source addresses, port forwarding on two lines, policies, a guest VLAN and the VPN.
# Run from network-config-service/ (needs Docker, about 30 seconds):
#   npx tsx test/print-enterprise.mts /tmp/ent
#   docker run --rm --privileged -v /tmp/ent:/ent:ro -v "$PWD/test/enterprise.sh:/t.sh:ro" debian:12-slim timeout 300 bash /t.sh
set -e
command -v wg >/dev/null || { apt-get update -qq && apt-get install -y -qq nftables iproute2 python3-minimal wireguard-tools iputils-ping conntrack; } >/dev/null 2>&1
. /ent/keys
for n in wan1 wan2 guest conf staff phone gw; do ip netns add $n; ip -n $n link set lo up; done
join() { ip link add $1 type veth peer name $3; ip link set $1 netns $2; ip link set $3 netns gw; ip -n $2 addr add $4 dev $1; ip -n $2 link set $1 up; ip -n gw addr add $5 dev $3; ip -n gw link set $3 up; }
join w1 wan1 port1 198.51.100.1/28 198.51.100.2/28
join w4 wan2 port4 203.0.113.1/24 203.0.113.2/24
join g0 guest port2 10.10.20.50/24 10.10.20.1/24
join c0 conf vlan120 10.20.0.50/24 10.20.0.1/24
join s0 staff port5 10.10.40.10/24 10.10.40.1/24
join p0 phone vlan130 10.30.0.50/24 10.30.0.1/24
ip -n gw addr add 198.51.100.5/28 dev port1; ip -n gw addr add 198.51.100.6/28 dev port1
ip -n gw addr add 198.51.100.7/28 dev port1; ip -n gw addr add 203.0.113.7/24 dev port4; ip -n staff addr add 10.10.40.20/24 dev s0
for n in "guest 10.10.20.1" "conf 10.20.0.1" "staff 10.10.40.1" "phone 10.30.0.1"; do ip -n ${n% *} route add default via ${n#* }; done
# The same "website" exists behind both lines, and says which line and address a visitor came from.
for w in wan1 wan2; do ip -n $w addr add 192.0.2.80/32 dev lo; done
G="ip netns exec gw"
$G sh -c "echo 1 > /proc/sys/net/ipv4/ip_forward; echo 2 > /proc/sys/net/ipv4/conf/all/rp_filter"
$G nft -f /ent/rules.nft
$G ip route add default via 198.51.100.1 dev port1
$G ip route add default via 198.51.100.1 dev port1 table 12401
$G ip route add default via 203.0.113.1 dev port4 table 12404
$G sh /ent/lines-both
cat > /serve.py <<'PY'
import socketserver, sys, threading
name = sys.argv[1]
class H(socketserver.BaseRequestHandler):
    def handle(self): self.request.sendall(f"{name} {self.client_address[0]}".encode())
socketserver.ThreadingTCPServer.allow_reuse_address = True
for port in map(int, sys.argv[2:]): threading.Thread(target=socketserver.ThreadingTCPServer(("0.0.0.0", port), H).serve_forever).start()
PY
cat > /ask.py <<'PY'
import os, socket, sys
try:
    with socket.create_connection((sys.argv[1], int(sys.argv[2])), 2, (os.environ["FROM"], 0) if "FROM" in os.environ else None) as s: print(s.recv(99).decode())
except OSError: print("blocked")
PY
ip netns exec wan1 python3 /serve.py line1 25 80 81 82 443 & ip netns exec wan2 python3 /serve.py line2 25 80 81 82 443 &
ip netns exec staff python3 /serve.py staff 443 445 9005 & ip netns exec guest python3 /serve.py guest 443 & ip netns exec phone python3 /serve.py phone 443 447 &
sleep 1; FAILED=0
is() { [ "$2" = "$3" ] && echo "PASS $1: $2" || { echo "FAIL $1: got $2, want $3"; FAILED=1; }; }
ask() { ip netns exec $1 python3 /ask.py $2 $3; }
is "staff web leaves on line one with its own address" "$(ask staff 192.0.2.80 80)" "line1 198.51.100.5"
is "staff secure web is sent to line two" "$(ask staff 192.0.2.80 443)" "line2 203.0.113.2"
is "guests use the shared address" "$(ask guest 192.0.2.80 443)" "line1 198.51.100.2"
$G nft add element inet hotelgw names_a379a6f6ee "{ 192.0.2.80 }"
is "guests use line two for an app once its name was looked up" "$(ask guest 192.0.2.80 443)" "line2 203.0.113.2"
is "conference guests are online" "$(ask conf 192.0.2.80 80)" "line1 198.51.100.2"
is "staff mail is blocked by policy" "$(ask staff 192.0.2.80 25)" "blocked"
is "steered traffic for a network inside stays inside" "$(ask staff 10.30.0.50 443)" "phone 10.10.40.10"
is "phones reach the one staff service opened" "$(ask phone 10.10.40.10 443)" "staff 10.30.0.50"
is "phones reach nothing else there" "$(ask phone 10.10.40.10 445)" "blocked"
is "a policy with an end date is closed until its time is known" "$($G nft list set inet hotelgw policy_4_on | grep -c elements)" "0"
is "phones have no internet" "$(ask phone 192.0.2.80 80)" "blocked"
is "conference guests cannot reach staff" "$(ask conf 10.10.40.10 443)" "blocked"
is "conference guests cannot reach other guests" "$(ask conf 10.10.20.50 443)" "blocked"
is "forwarded port answers on line two" "$(ask wan2 203.0.113.2 8443)" "staff 203.0.113.1"
is "forwarded port on its own public address" "$(ask wan1 198.51.100.6 22)" "staff 198.51.100.1"
is "that port stays closed on the main address" "$(ask wan1 198.51.100.2 8443)" "blocked"
is "one-to-one address reaches its device" "$(ask wan1 198.51.100.7 443)" "phone 198.51.100.1"
is "one-to-one address answers only on listed ports" "$(ask wan1 198.51.100.7 22)" "blocked"
is "a mapped device leaves on its own line and address" "$(FROM=10.10.40.20 ask staff 192.0.2.80 80)" "line2 203.0.113.7"
is "its neighbours keep the network's address" "$(ask staff 192.0.2.80 80)" "line1 198.51.100.5"
# Best line, a line over its limit, and connections in progress. These are the commands uplinks.ts sends.
use() { $G nft "flush chain inet hotelgw $1; ${2:+add rule inet hotelgw $1 ct mark set $2 meta mark set $2 accept}"; }
is "calls begin on the first line" "$(ask staff 192.0.2.80 81)" "line1 198.51.100.5"
use best_line 0x04000000
is "calls move to the line that is best now" "$(ask staff 192.0.2.80 81)" "line2 203.0.113.2"
is "the chain can be read back" "$($G nft list chain inet hotelgw best_line | grep -o 'ct mark set 0x[0-9]*')" "ct mark set 0x04000000"
is "a rule for line two uses it" "$(ask staff 192.0.2.80 82)" "line2 203.0.113.2"
use line_port4 ""
is "and steps aside while that line is over its limit" "$(ask staff 192.0.2.80 82)" "line1 198.51.100.5"
use line_port4 0x04000000
cat > /hold.py <<'PY'
import socket, sys, threading, time
if sys.argv[1] == "serve":
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("0.0.0.0", 90)); s.listen()
    while True:
        c = s.accept()[0]
        def go(c=c):
            while c.recv(1): c.sendall(b"y")
        threading.Thread(target=go).start()
else:
    s = socket.create_connection(("192.0.2.80", 90), 2); s.settimeout(3); ok = []
    for _ in range(2):
        try: s.sendall(b"x"); ok.append(s.recv(1) == b"y")
        except OSError: ok.append(False)
        time.sleep(2)
    print("kept" if all(ok) else "cut off")
PY
ip netns exec wan1 python3 /hold.py serve & ip netns exec wan2 python3 /hold.py serve & sleep .5
ip netns exec staff python3 /hold.py ask > /held & HOLD=$!
sleep 1; $G ip route replace default via 203.0.113.1 dev port4; wait $HOLD
is "a connection in progress stays on its line when the default moves" "$(cat /held)" "kept"
is "while new ones use the new default" "$(ask staff 192.0.2.80 80)" "line2 203.0.113.2"
$G ip route replace default via 198.51.100.1 dev port1
HITS=$($G nft list chain inet hotelgw forward | grep -c 'counter packets [1-9].*policy')
is "policies that matched were counted" "$HITS" "3"
ask staff 10.30.0.50 5060 >/dev/null; ip netns exec staff python3 -c "import socket; socket.socket(socket.AF_INET, socket.SOCK_DGRAM).sendto(b'x', ('10.30.0.50', 69))"; ip netns exec staff ping -c 1 -W 1 10.30.0.50 >/dev/null
is "a wide policy notes the services it was used for" "$($G nft -j list set inet hotelgw policy_2_uses | python3 -c "import json,sys; print(sorted(e['concat'] for s in json.load(sys.stdin)['nftables'] if 'set' in s for e in s['set']['elem']))")" "[['tcp', 5060], ['udp', 69]]"
is "and that it was pinged" "$($G nft -j list set inet hotelgw policy_2_other | grep -o '"elem": \[[^]]*\]')" '"elem": ["icmp"]'

# Zones, service groups, policies that end by themselves, and what was refused. The files are what gateway.ts sends.
is "a range of ports is sent to the same ports" "$(ask wan2 203.0.113.2 9005)" "staff 203.0.113.1"
is "its use is counted" "$($G nft list chain inet hotelgw forward | grep -c 'counter packets [1-9].*forward 2')" "1"
seen() { $G nft -j list set inet hotelgw $1 | python3 -c "import json,sys; print(sorted(e['elem']['val']['concat'] + [e['elem']['counter']['packets'] > 0] for s in json.load(sys.stdin)['nftables'] if 'set' in s for e in s['set'].get('elem', [])))"; }
is "what no policy allowed is listed" "$(seen refused)" "[['10.30.0.50', '10.10.40.10', 'tcp', 445, True]]"
$G nft -f /ent/timed-open
is "a temporary policy for a zone opens its services" "$(ask phone 10.10.40.10 445)" "staff 10.30.0.50"
is "ping is one of them" "$(ip netns exec phone ping -c 1 -W 1 10.10.40.10 >/dev/null && echo yes)" "yes"
is "and nothing more" "$(ask phone 10.10.40.10 446)" "blocked"
is "what it matched is listed" "$(seen policy_4_seen)" "[['10.30.0.50', '10.10.40.10', 'tcp', 445, True]]"
cat > /stay.py <<'PY'
import socket, sys, threading, time
if sys.argv[1] == "serve":
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("0.0.0.0", int(sys.argv[2]))); s.listen()
    while True:
        c = s.accept()[0]
        def go(c=c):
            while c.recv(1): c.sendall(b"y")
        threading.Thread(target=go).start()
s = socket.create_connection((sys.argv[2], int(sys.argv[3])), 2); s.settimeout(2)
for pause in (2, 0):
    try: s.sendall(b"x"); print("works" if s.recv(1) == b"y" else "ended", end=" ", flush=True)
    except OSError: print("ended", end=" ", flush=True)
    time.sleep(pause)
PY
ip netns exec staff python3 /stay.py serve 8805 & ip netns exec phone python3 /stay.py serve 90 & sleep .5
ip netns exec phone python3 /stay.py ask 10.10.40.10 8805 > /stay1 & ONE=$!; ip netns exec staff python3 /stay.py ask 10.30.0.50 90 > /stay2 & TWO=$!
sleep 1; $G nft -f /ent/timed-closed; $G sh /ent/cut-timed >/dev/null 2>&1; wait $ONE $TWO
is "when its time is up, open connections end too" "$(cat /stay1)" "works ended "
is "and no others" "$(cat /stay2)" "works works "
is "new ones are refused again" "$(ask phone 10.10.40.10 445)" "blocked"
ip netns exec staff python3 /stay.py ask 10.30.0.50 90 > /stay3 & ONE=$!
sleep 1; $G nft insert rule inet hotelgw forward iifname port5 oifname vlan130 tcp dport 90 ct state new drop; $G sh /ent/cut-block >/dev/null 2>&1; wait $ONE
is "a new block ends connections that were open before it" "$(cat /stay3)" "works ended "

# Opened connections (SSL inspection) end at the gateway and go on from it. Every rule above must still hold for them.
cat > /open.py <<'PY'
import socket, threading
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.setsockopt(socket.SOL_IP, 19, 1); s.bind(("127.0.0.1", 9443)); s.listen()
OWN = {"10.10.40": "10.10.40.1", "10.20.0": "10.20.0.1", "10.30.0": "10.30.0.1"}
def go(c):
    try:
        o = socket.socket(); o.settimeout(4);  # longer than ask.py waits, so a blocked visit always ends the same way
        o.bind((OWN[c.getpeername()[0].rsplit(".", 1)[0]], 0)); o.connect(c.getsockname()); c.sendall(b"opened " + o.recv(99))
    except OSError: pass
    c.close()
while True: threading.Thread(target=go, args=(s.accept()[0],)).start()
PY
$G python3 /open.py & sleep .5
$G ip -4 rule add priority 90 fwmark 0x20000000/0x20000000 lookup 90; $G ip -4 route add local default dev lo table 90
$G nft -f - <<'NFT'
table inet opening { chain open { type filter hook prerouting priority -140; iifname { "port5", "vlan120", "vlan130" } ip daddr 192.0.2.80 tcp dport { 25, 80, 443 } tproxy ip to 127.0.0.1:9443 meta mark set meta mark or 0x20000000 accept; }; }
NFT
is "opened: staff web keeps its own address" "$(ask staff 192.0.2.80 80)" "opened line1 198.51.100.5"
is "opened: staff secure web still uses line two" "$(ask staff 192.0.2.80 443)" "opened line2 203.0.113.2"
is "opened: staff mail is still blocked" "$(ask staff 192.0.2.80 25)" "blocked"
is "opened: phones still have no internet" "$(ask phone 192.0.2.80 80)" "blocked"
is "opened: a network kept to line one uses it" "$(ask conf 192.0.2.80 80)" "opened line1 198.51.100.2"
$G ip route replace default via 203.0.113.1 dev port4; $G ip -4 rule flush proto 196
is "opened: and stops when line one is gone" "$(ask conf 192.0.2.80 80)" "blocked"
$G ip route replace default via 198.51.100.1 dev port1; $G sh /ent/lines-both; $G nft delete table inet opening

# VPN: the laptop is out on the internet behind line one.
$G ip link add wg-hotel type wireguard; $G sh -c "umask 077; echo '$GW' > /gw.key"; $G wg set wg-hotel listen-port 51821 private-key /gw.key peer "$LAPTOP_PUB" allowed-ips 10.99.0.10/32
$G ip addr add 10.99.0.1/24 dev wg-hotel; $G ip link set wg-hotel up
ip -n wan1 link add wg0 type wireguard; ip netns exec wan1 sh -c "umask 077; echo '$LAPTOP' > /lap.key"; ip netns exec wan1 wg set wg0 private-key /lap.key peer "$GW_PUB" allowed-ips 10.99.0.0/24,10.10.0.0/16,10.30.0.0/24 endpoint 198.51.100.2:51821
ip -n wan1 addr add 10.99.0.10/24 dev wg0; ip -n wan1 link set wg0 up; for r in 10.10.0.0/16 10.30.0.0/24; do ip -n wan1 route add $r dev wg0; done
is "VPN laptop reaches the staff network" "$(ask wan1 10.10.40.10 443)" "staff 10.99.0.10"
is "VPN laptop cannot reach guests" "$(ask wan1 10.10.20.50 443)" "blocked"
is "VPN laptop cannot reach a network not ticked" "$(ask wan1 10.30.0.50 443)" "blocked"
is "but a policy opens one service there for it" "$(ask wan1 10.30.0.50 447)" "phone 10.99.0.10"

# What security-service sees, at the place in the chain where it hands packets to the engine.
$G nft -f - <<'NFT'
table inet engine { chain inspect { type filter hook forward priority 10; ct mark and 0x08000000 != 0 counter; ct mark and 0x10000000 != 0 counter; }; }
NFT
ask wan1 10.10.40.10 443 >/dev/null
is "nothing is handed over unless a policy asks" "$($G nft list table inet engine | grep -c 'packets 0 ')" "2"
ask staff 10.30.0.50 447 >/dev/null
is "a policy hands over both ways, from the first packet" "$($G nft list table inet engine | grep '0x08000000' | grep -oE 'packets [0-9]+' | awk '{print ($2 >= 6) ? "yes" : "only " $2}')" "yes"

# Names in an address list. The file is what gateway.ts sends after looking them up.
is "a name nobody has looked up blocks nothing yet" "$(ask staff 192.0.2.80 82)" "line2 203.0.113.2"
$G nft -f /ent/names
is "once it is known, its address is blocked" "$(ask staff 192.0.2.80 82)" "blocked"
is "and only for the service in the policy" "$(ask staff 192.0.2.80 81)" "line2 203.0.113.2"

# Line two fails: its rule goes, and the same traffic uses line one. A network kept to one line never moves.
$G ip -4 rule flush proto 196; $G sh /ent/lines-one
is "steered traffic falls back when its line is down" "$(ask staff 192.0.2.80 443)" "line1 198.51.100.5"
$G ip route replace default via 203.0.113.1 dev port4
is "a network kept to line one never uses line two" "$(ask conf 192.0.2.80 80)" "line1 198.51.100.2"
$G ip -4 rule flush proto 196
is "and stops when line one is gone" "$(ask conf 192.0.2.80 80)" "blocked"
[ $FAILED = 0 ] && echo ALL-PASS
kill $(jobs -p) 2>/dev/null; exit $FAILED

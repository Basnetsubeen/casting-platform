#!/bin/bash
# Runs inside a container started by ../packets.sh: "apps", "threats" or "speed".
T=/opt/security-service/test/packets; SOCK=/run/security-service/security.sock; FAILED=0
api() { curl -s -m 20 --unix-socket $SOCK -X "$1" ${3:+-H content-type:application/json -d "$3"} "http://x$2"; }
get() { api GET "$1" | python3 -c "import json,sys; d=json.load(sys.stdin); print($2)"; }
want() { if [ "$2" = "$3" ]; then echo "PASS $1"; else echo "FAIL $1: got '$2', want '$3'"; FAILED=1; fi; }
link() { ip netns add $1; ip link add e0 netns $1 type veth peer name $2; ip -n $1 addr add $3/24 dev e0; ip addr add $4/24 dev $2; ip link set $2 up; ip -n $1 link set lo up; ip -n $1 link set e0 up; ip -n $1 route add default via $4; }
link guest port2 10.10.20.50 10.10.20.1; link office port5 10.10.40.50 10.10.40.1; link net port1 198.51.100.9 198.51.100.1
ip -n net addr add 198.51.100.10/24 dev e0; sysctl -qw net.ipv4.ip_forward=1
mkdir -p /etc/network-config-service
echo '{"ports":[{"role":"WAN","interfaceName":"port1"},{"role":"HOTSPOT","interfaceName":"port2"},{"role":"CORPORATE","interfaceName":"port5"}]}' > /etc/network-config-service/ports.json
openssl req -x509 -newkey rsa:2048 -nodes -keyout /tmp/k.pem -out /tmp/c.pem -days 2 -subj /CN=test 2>/dev/null
ip netns exec net /venv/bin/python3 $T/servers.py & sleep 1.5
page() { ip netns exec $1 curl -sk -m ${3:-3} -o /dev/null -w '%{http_code}' --connect-to ::198.51.100.9 "$2"; }
quic() { ip netns exec $1 /venv/bin/python3 $T/quic.py "$2" 2>/dev/null; }
settle() { for _ in $(seq 60); do s=$(get /status 'd["applying"], d["state"]'); [ "$s" = "False $1" ] && return; sleep .5; done; echo "FAIL state is $s, want $1: $(get /status 'd["error"]')"; FAILED=1; journalctl -u security-engine -u security-service --no-pager | tail -20; }
policy() { api PUT /policy "$1" >/dev/null; settle "${2:-running}"; }

cp /opt/security-service/deploy/*.service /etc/systemd/system/; systemctl daemon-reload; systemctl start security-service; sleep 2
if [ "$1" = speed ]; then
  # Worst case (a plain stream the engine must read in full) against encrypted downloads (offloaded after the handshake).
  ip netns exec net iperf3 -s -D; big() { ip netns exec guest curl -sk -m 20 -o /dev/null -w '%{size_download} %{time_total}\n' --connect-to ::198.51.100.9 https://www.example.org/big; }
  cpu() { systemctl show -p CPUUsageNSec --value security-engine | grep -E '^[0-9]+$' || echo 0; }
  measure() {
    a=$(cpu); r=$(ip netns exec guest iperf3 -c 198.51.100.9 -P 4 -t 8 -J ${2:-} | python3 -c 'import json,sys; e=json.load(sys.stdin)["end"]; print(e.get("sum_received", e.get("sum"))["bits_per_second"]/1e6)'); b=$(cpu)
    python3 -c "m=float('$r'); c=($b-$a)/8e9; print(f'$1: {m:.0f} Mbps, engine used {c:.2f} cores' + (f', {m/c:.0f} Mbps per core' if c > .02 else ''))"
  }
  sleep 1; measure "inspection off, plain stream"
  policy '{"networks":{"port2":{"mode":"block","apps":["netflix","tiktok"],"sites":[]}}}'; measure "app rules, plain stream"
  policy '{"threats":"block","networks":{"port2":{"mode":"block","apps":["netflix","tiktok"],"sites":[]}}}'; measure "all rules, plain stream"
  a=$(cpu); n=0; end=$((SECONDS+6)); while [ $SECONDS -lt $end ]; do big >/tmp/big; n=$((n+1)); done; b=$(cpu)
  python3 -c "import re; s,t=map(float,open('/tmp/big').read().split()); print(f'all rules, encrypted downloads: {$n} files of {s/1e6:.0f} MB, engine used {($b-$a)/6e9:.2f} cores for {$n*s*8/6e6:.0f} Mbps')"
  grep -c processor /proc/cpuinfo | sed 's/$/ processors on this computer/'; exit 0
fi
want "off until someone turns it on" "$(get /status 'd["state"]')" off
want "nothing blocked while off" "$(page guest https://www.netflix.com/)" 200

if [ "$1" = apps ]; then
policy '{"networks":{"port2":{"mode":"block","apps":["netflix","ssh"],"sites":["blocked.example"]},"port5":{"mode":"allow","apps":["youtube"],"sites":[]}}}'
want "engine runs as its own user" "$(ps -o user= -C Suricata-Main,suricata | sort -u | tr -d ' ')" security-engine
want "guest: blocked app, TLS" "$(page guest https://www.netflix.com/)" 000
want "guest: blocked app, TLS in small packets" "$(ip -n guest route change default via 10.10.20.1 advmss 200; ip -n net route change default via 198.51.100.1 advmss 200; page guest https://www.netflix.com/)" 000
want "guest: other site, TLS in small packets" "$(page guest https://www.example.org/)" 200
want "office: allowed app, TLS in small packets" "$(ip -n office route change default via 10.10.40.1 advmss 200; page office https://www.youtube.com/)" 200
ip -n guest route change default via 10.10.20.1; ip -n net route change default via 198.51.100.1; ip -n office route change default via 10.10.40.1
want "guest: blocked app, QUIC" "$(quic guest www.netflix.com)" 0
want "guest: blocked website, HTTP" "$(page guest http://www.blocked.example/)" 000
want "guest: look-alike name works" "$(page guest https://notnetflix.com/)" 200
want "guest: large download works" "$(page guest https://www.example.org/big 10)" 200
want "guest: other site works, QUIC" "$(quic guest www.example.org)" 200000
want "guest: no name works" "$(ip netns exec guest curl -sk -m 3 -o /dev/null -w '%{http_code}' https://198.51.100.9/)" 200
want "guest: unknown protocol works" "$(ip netns exec guest python3 $T/raw.py)" 180
want "office: allowed app works" "$(page office https://www.youtube.com/big 10)" 200
want "office: allowed app works, TLS 1.2" "$(ip netns exec office curl -sk --tls-max 1.2 -m 3 -o /dev/null -w '%{http_code}' --connect-to ::198.51.100.9 https://www.youtube.com/)" 200
want "office: allowed app works, QUIC" "$(quic office www.youtube.com)" 200000
want "office: phone's internet check works" "$(page office http://captive.apple.com/)" 200
want "office: other site blocked, TLS" "$(page office https://www.example.org/)" 000
want "office: other site blocked, HTTP" "$(page office http://www.example.org/)" 000
want "office: other site blocked, QUIC" "$(quic office www.example.org)" 0
want "office: hidden name blocked, TLS" "$(ip netns exec office curl -sk -m 3 -o /dev/null -w '%{http_code}' https://198.51.100.9/)" 000
want "office: hidden name blocked, HTTP" "$(ip netns exec office curl -s0 -H Host: -m 3 -o /dev/null -w '%{http_code}' http://198.51.100.9/)" 000
want "office: hidden name blocked, QUIC" "$(quic office -)" 0
want "office: unknown protocol cut off" "$(n=$(ip netns exec office python3 $T/raw.py); [ "$n" -lt 100 ] && echo cut || echo "$n")" cut
want "office: other ports blocked" "$(ip netns exec office ping -c1 -W2 198.51.100.9 >/dev/null && ip netns exec office timeout 2 bash -c 'echo > /dev/tcp/198.51.100.9/444' 2>/dev/null && echo open || echo blocked)" blocked
policy '{"networks":{"port2":{"mode":"block","apps":["tiktok"],"sites":[]}}}'
want "after a change: new app blocked" "$(page guest https://www.tiktok.com/)" 000
want "after a change: old app works" "$(page guest https://www.netflix.com/)" 200
quic guest www.example.org >/dev/null; want "QUIC is offloaded once its name is known" "$(conntrack -L -p udp --dport 443 2>/dev/null | grep -c 'mark=2147483648' | sed 's/^[1-9].*/yes/')" yes
want "finished encrypted connections are offloaded" "$(conntrack -L 2>/dev/null | grep -c 'mark=2147483648' | sed 's/^[1-9].*/yes/')" yes
PID=$(systemctl show -p MainPID --value security-engine); systemctl restart security-service; sleep 2; settle running
want "service restart: same engine keeps running" "$(systemctl show -p MainPID --value security-engine)" "$PID"
want "service restart: still blocking" "$(page guest https://www.tiktok.com/)" 000
sleep 1; want "blocked apps are counted" "$(get /events 'sorted({a["app"] for a in d["apps"]})')" "['netflix', 'other', 'site', 'tiktok']"
want "blocked apps never name a device" "$(api GET /events | grep -c '10\.10')" 0

else
curl -sf -m 60 -o /tmp/probe.tar.gz https://rules.emergingthreats.net/open/suricata-8.0.0/emerging.rules.tar.gz || echo "FAIL could not download the rules"
NAME=$(tar xzOf /tmp/probe.tar.gz rules/emerging-malware.rules | python3 -c '
import re,sys
for l in sys.stdin:
    m=re.match(r"alert tls \$HOME_NET any -> \$EXTERNAL_NET any .*flow:established,to_server; tls\.sni; dotprefix; content:\"\.([a-z0-9.-]+)\"; endswith; .*confidence High.*signature_severity (Major|Critical)", l)
    if m: print(m[1]); break')
A=$(date +%s); policy '{"threats":"watch"}'; echo "loaded $(get /status 'd["rules"]["count"]') rules in $(( $(date +%s) - A )) s, engine memory $(( $(systemctl show -p MemoryCurrent --value security-engine) / 1048576 )) MB"
want "watch: harmful address reported, not blocked" "$(page guest "https://$NAME/")" 200
want "watch: ordinary site works" "$(page guest https://www.example.org/)" 200
sleep 1; want "watch: report names the device" "$(get /events 'sorted({(t["device"]["ip"], t["blocked"], t["outgoing"]) for t in d["threats"]})')" "[('10.10.20.50', False, True)]"
policy '{"threats":"block","autoIsolate":true}'
want "block: ordinary site works" "$(page guest https://www.example.org/)" 200
want "block: harmful address blocked" "$(page guest "https://$NAME/")" 000
sleep 1; want "block: the device is isolated" "$(get /status '[d["by"] for d in d["isolated"]]')" "['automatic']"
want "isolated: no internet" "$(page guest https://www.example.org/)" 000
want "isolated: other devices unaffected" "$(page office https://www.example.org/)" 200
MAC=$(get /status 'd["isolated"][0]["mac"]'); api DELETE /isolate/$MAC >/dev/null
policy '{"threats":"block"}'
want "released: internet returns" "$(page guest https://www.example.org/)" 200

sleep 11; systemctl kill -s KILL security-engine; sleep .3
want "engine crashed: internet continues" "$(page guest https://www.example.org/)" 200
want "engine crashed: the page says so" "$(get /status 'd["state"]')" starting
settle running; want "engine came back by itself" "$(page guest "https://$NAME/")" 000
policy '{"threats":"block","onFailure":"stop"}'; systemctl stop security-engine
want "engine stopped, hotel chose to block: no internet" "$(page guest https://www.example.org/)" 000
api PUT /policy '{}' >/dev/null; settle off
want "turned off: internet returns" "$(page guest https://www.example.org/)" 200
systemctl is-active -q security-engine && { echo "FAIL engine still runs"; FAILED=1; } || echo "PASS engine stopped when not needed"
fi
if [ "$1" = apps ]; then
  for _ in 1 2 3 4 5 6; do api PUT /policy '{}' >/dev/null; settle off; policy '{"networks":{"port2":{"mode":"block","apps":["netflix"],"sites":[]}}}'; done
  want "off and on six times: still blocking" "$(page guest https://www.netflix.com/)" 000
fi
exit $FAILED

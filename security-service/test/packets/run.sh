#!/bin/bash
# Runs inside a container started by ../packets.sh: "apps", "threats", "tls", "files", "fence", "guard", "own", "defend", "speed" or "tls-speed".
T=/opt/security-service/test/packets; SOCK=/run/security-service/security.sock; FAILED=0
api() { curl -s -m 20 --unix-socket $SOCK -X "$1" ${3:+-H content-type:application/json -d "$3"} "http://x$2"; }
get() { api GET "$1" | python3 -c "import json,sys; d=json.load(sys.stdin); print($2)"; }
want() { if [ "$2" = "$3" ]; then echo "PASS $1"; else echo "FAIL $1: got '$2', want '$3'"; FAILED=1; fi; }
link() { ip netns add $1; ip link add e0 netns $1 type veth peer name $2; ip -n $1 addr add $3/24 dev e0; ip addr add $4/24 dev $2; ip link set $2 up; ip -n $1 link set lo up; ip -n $1 link set e0 up; ip -n $1 route add default via $4; }
link guest port2 10.10.20.50 10.10.20.1; link office port5 10.10.40.50 10.10.40.1; link net port1 198.51.100.9 198.51.100.1
ip -n net addr add 198.51.100.10/24 dev e0; sysctl -qw net.ipv4.ip_forward=1
mkdir -p /etc/network-config-service
echo '{"ports":[{"role":"WAN","interfaceName":"port1"},{"role":"HOTSPOT","interfaceName":"port2"},{"role":"CORPORATE","interfaceName":"port5","pool":{"start":"10.10.40.100","end":"10.10.40.200"}}]}' > /etc/network-config-service/ports.json
openssl req -x509 -newkey rsa:2048 -nodes -keyout /tmp/k.pem -out /tmp/c.pem -days 2 -subj /CN=test 2>/dev/null
if [ "$1" = tls ] || [ "$1" = files ] || [ "$1" = tls-speed ]; then
  # The test internet's own authority, trusted by the opener as if it were a public one.
  curl -sf -m 60 -o /tmp/probe.tar.gz https://rules.emergingthreats.net/open/suricata-8.0.0/emerging.rules.tar.gz || echo "FAIL could not download the rules"
  EVIL=$(tar xzOf /tmp/probe.tar.gz rules/emerging-malware.rules | python3 -c '
import re,sys
for l in sys.stdin:
    m=re.match(r"alert http \$HOME_NET any -> \$EXTERNAL_NET any \(msg:\"[^\"]*\"; flow:established,to_server; http\.host; (?:dotprefix; )?content:\"\.?([a-z0-9-]+\.[a-z0-9.-]+)\"; (?:(?:bsize:\d+|endswith|fast_pattern|nocase|isdataat:!1,relative); )*(?:reference|classtype).*confidence High.*signature_severity (Major|Critical)", l)
    if m: print(m[1]); break')
  [ -n "$EVIL" ] || echo "FAIL no test address in the rules"
  openssl req -x509 -newkey rsa:2048 -nodes -keyout /tmp/ck.pem -out /tmp/root.pem -days 2 -subj "/CN=Test internet" 2>/dev/null
  openssl req -newkey rsa:2048 -nodes -keyout /tmp/k.pem -out /tmp/r.pem -subj /CN=site 2>/dev/null
  echo "subjectAltName=DNS:www.example.org,DNS:www.paypal.com,DNS:www.netflix.com,DNS:${EVIL:-missing.example}" > /tmp/san
  openssl x509 -req -in /tmp/r.pem -CA /tmp/root.pem -CAkey /tmp/ck.pem -CAcreateserial -days 2 -extfile /tmp/san -out /tmp/c.pem 2>/dev/null
  mkdir -p /etc/systemd/system/security-tls.service.d; printf '[Service]\nEnvironment=TLS_TEST_ROOTS=/etc/test-root.pem\n' > /etc/systemd/system/security-tls.service.d/test.conf; cp /tmp/root.pem /etc/test-root.pem; chmod 644 /etc/test-root.pem
fi
[ "$1" = tls-speed ] || { ip netns exec net /venv/bin/python3 $T/servers.py & sleep 1.5; }
page() { ip netns exec $1 curl -sk -m ${3:-3} -o /dev/null -w '%{http_code}' --connect-to ::198.51.100.9 "$2"; }
quic() { ip netns exec $1 /venv/bin/python3 $T/quic.py "$2" 2>/dev/null; }
opened() { ip netns exec office curl -s --cacert "${3:-/tmp/hotel.pem}" -m 5 -o /tmp/body -w '%{http_code} %{certs}' --connect-to ::198.51.100.9 "$2" "${@:4}" >/tmp/out; code=$(head -c3 /tmp/out); by=$(grep -m1 Issuer: /tmp/out | sed 's/.*CN *= *//'); [ "$1" = code ] && echo "$code" || echo "$code $by"; }
# Loading every threat rule took 31 seconds on a GitHub machine.
settle() { for _ in $(seq 180); do s=$(get /status 'd["applying"], d["state"]'); [ "$s" = "False $1" ] && return; sleep .5; done; echo "FAIL state is $s, want $1: $(get /status 'd["error"]')"; FAILED=1; journalctl -u security-engine -u security-service --no-pager | tail -20; }
policy() { api PUT /policy "$1" >/dev/null; settle "${2:-running}"; }

cp /opt/security-service/deploy/*.service /opt/security-service/deploy/*.socket /etc/systemd/system/; systemctl daemon-reload; systemctl start security-service; sleep 2
if [ "$1" = speed ]; then
  # Real packet sizes: without this the kernel hands the engine 64 KB blocks and every figure is far too good.
  for d in port1 port2; do ethtool -K $d gro off gso off tso off >/dev/null 2>&1; done
  for n in guest net; do ip netns exec $n ethtool -K e0 gro off gso off tso off >/dev/null 2>&1; done
  ip netns exec net iperf3 -s -D; sleep 1
  cpu() { systemctl show -p CPUUsageNSec --value security-engine | grep -E '^[0-9]+$' || echo 0; }
  measure() {
    a=$(cpu); r=$(ip netns exec guest iperf3 -c 198.51.100.9 -P 4 -t 6 -J $2 | python3 -c 'import json,sys; e=json.load(sys.stdin)["end"]; print((e.get("sum_received") or e["sum"])["bits_per_second"]/1e6)'); b=$(cpu)
    python3 -c "print(f'$1: {float($r):.0f} Mbps, engine used {($b-$a)/6e9:.2f} cores')"
  }
  apps='"networks":{"port2":{"mode":"block","apps":["netflix","tiktok"],"sites":[]}}'
  measure "inspection off, TCP"
  policy "{$apps}"; measure "app rules, TCP"; measure "app rules, UDP" "-u -b 2000M -l 1300"
  policy "{\"threats\":\"block\",$apps}"; measure "all rules, TCP"; measure "all rules, UDP" "-u -b 2000M -l 1300"
  echo ALL-PASS; exit 0
fi
if [ "$1" = tls-speed ]; then
  # A server that is not the slow part: openssl sending one sparse file. Real packet sizes, as above.
  for d in port1 port5; do ethtool -K $d gro off gso off tso off >/dev/null 2>&1; done
  for n in office net; do ip netns exec $n ethtool -K e0 gro off gso off tso off >/dev/null 2>&1; done
  mkdir /tmp/www; truncate -s 600M /tmp/www/big; echo ok > /tmp/www/small; cat /tmp/c.pem > /tmp/chain.pem
  (cd /tmp/www && ip netns exec net openssl s_server -quiet -accept 198.51.100.9:443 -cert /tmp/chain.pem -key /tmp/k.pem -WWW >/dev/null 2>&1) & sleep 1
  used() { n=0; for u in security-engine security-tls; do n=$((n + $(systemctl show -p CPUUsageNSec --value $u | grep -E '^[0-9]+$' || echo 0))); done; echo $n; }
  measure() {
    a=$(used); r=$(ip netns exec office curl -sk -m 25 -o /dev/null -w '%{speed_download} %{time_total} %{size_download}' --connect-to ::198.51.100.9 https://www.example.org/big); b=$(used)
    t=$(date +%s%N); for _ in $(seq 60); do ip netns exec office curl -sk -m 5 -o /dev/null -w '%{http_code}\n' --connect-to ::198.51.100.9 https://www.example.org/small; done | sort | uniq -c > /tmp/visits; t=$(( ($(date +%s%N) - t) / 60000000 )); who=$(ip netns exec office curl -skv --connect-to ::198.51.100.9 https://www.example.org/small 2>&1 | grep -m1 'issuer:' | sed 's/.*CN=//')
    python3 -c "s,t,n=map(float,'$r'.split()); print(f'$1: {s*8/1e6:.0f} Mbps on one download ({n/1e6:.0f} MB), {($b-$a)/1e9/t:.2f} cores, $t ms for each new visit, signed by $who, answers: $(xargs < /tmp/visits)')"
  }
  measure "not opened"
  policy '{"tls":{"networks":["port5"]}}'; for _ in 1 2 3 4 5 6 7 8 9 10; do [ "$(get /status 'd["tls"]["state"]')" = running ] && break; sleep .5; done
  measure "opened"
  echo ALL-PASS; exit 0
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

elif [ "$1" = fence ]; then
# Countries, safe search and decoys work without the engine. The real registry file and Google's real address need the internet.
REAL=$(python3 -c "import socket; print(socket.gethostbyname('forcesafesearch.google.com'))")
ip -n net addr add 203.0.113.7/24 dev e0; ip route add 203.0.113.0/24 via 198.51.100.9
# The test internet's DNS answers every name with one address, and a guest may ask it directly.
ip netns exec net dnsmasq --conf-file=/dev/null --port=53 --no-resolv --no-hosts --bind-interfaces --listen-address=198.51.100.9 --pid-file=/tmp/wan.pid --address=/#/198.51.100.9
mkdir -p /var/lib/guest-names/hosts
printf 'interface=port2\nbind-dynamic\nno-resolv\nserver=198.51.100.9\nhostsdir=/var/lib/guest-names/hosts\nservers-file=/var/lib/guest-names/servers\n' > /tmp/gw.conf
printf '[Service]\nExecStart=/usr/sbin/dnsmasq -k --conf-file=/tmp/gw.conf\n' > /etc/systemd/system/dnsmasq.service; systemctl daemon-reload; systemctl start dnsmasq; sleep 1
ask() { ip netns exec guest dig +time=2 +tries=1 "@$1" "$2" | awk '/status:/{s=$6} /ANSWER SECTION/{f=1;next} /^$/{f=0} f{a=$5} END{print (a ? a : s)}'; }
from() { ip netns exec guest curl -sk -m 3 -o /dev/null -w '%{http_code}' "https://$1/"; }
want "before: a guest reaches the site" "$(from 198.51.100.9)" 200
dot() { ip netns exec guest timeout 2 bash -c 'echo > /dev/tcp/198.51.100.9/853' 2>/dev/null && echo open || echo closed; }
ip netns exec net python3 -m http.server 853 >/dev/null 2>&1 & sleep 1
want "before: encrypted DNS gets out" "$(dot)" open
want "before: search has its ordinary address" "$(ask 10.10.20.1 www.google.com)" 198.51.100.9
# The first country waits for a large download, which the service gives ten minutes.
fence() { api PUT /policy "$1" >/dev/null; for _ in $(seq 1240); do [ "$(get /status 'd["applying"]')" = False ] && return; sleep .5; done; echo "FAIL never finished: $(get /status 'd["error"]')"; FAILED=1; }
# 8.8.8.0/24 is registered in the US and belongs to a DNS service; the test internet pretends to be it, and 1.0.0.1 (AU).
ip -n net addr add 8.8.8.8/32 dev e0; ip -n net addr add 1.0.0.1/32 dev e0; ip route add 8.8.8.8 via 198.51.100.9; ip route add 1.0.0.1 via 198.51.100.9
S=$(date +%s); fence '{"countries":["US"]}'; echo "NOTE first country in force after $(( $(date +%s) - S )) s, $(nft list set inet hotelgw_security countries | grep -oE '[0-9.]+-[0-9.]+' | wc -l) ranges"
want "a guest can't reach a blocked country" "$(ip netns exec guest ping -c1 -W1 8.8.8.8 >/dev/null 2>&1 && echo open || echo blocked)" blocked
want "a guest reaches other countries" "$(ip netns exec guest ping -c1 -W1 1.0.0.1 >/dev/null 2>&1 && echo open || echo blocked)" open
want "a blocked country can't reach the gateway" "$(ip netns exec net ping -c1 -W1 -I 8.8.8.8 198.51.100.1 >/dev/null 2>&1 && echo open || echo blocked)" blocked
want "the gateway itself still gets its answers" "$(ping -c1 -W1 8.8.8.8 >/dev/null 2>&1 && echo open || echo blocked)" open
want "the engine isn't needed" "$(systemctl is-active security-engine)" inactive
for _ in $(seq 70); do N=$(get /status 'min(d["countries"]["stopped"].values())'); [ "$N" -gt 0 ] && break; sleep .5; done
want "stopped connections are counted" "$([ "$N" -gt 0 ] && echo yes)" yes
fence '{"safeSearch":{"search":true,"youtube":"strict"}}'; sleep 1
want "search is locked" "$(ask 10.10.20.1 www.google.com)" "$REAL"
want "search in another country is locked" "$(ask 10.10.20.1 www.google.com.au)" "$REAL"
want "mail isn't touched" "$(ask 10.10.20.1 mail.google.com)" 198.51.100.9
want "asking another DNS server gives the locked address" "$(ask 198.51.100.9 www.google.com)" "$REAL"
want "browsers are told to use this network's DNS" "$(ask 10.10.20.1 use-application-dns.net)" NXDOMAIN,
want "encrypted DNS is refused" "$(dot)" closed
fence '{}'; sleep 1
want "search is unlocked again" "$(ask 10.10.20.1 www.google.com)" 198.51.100.9
fence '{"decoys":{"port2":"10.10.20.5"}}'
want "the decoy answers a ping" "$(ip netns exec guest ping -c1 -W1 10.10.20.5 >/dev/null 2>&1 && echo yes)" yes
want "nothing of the gateway answers on the decoy" "$(ask 10.10.20.5 www.google.com)" ""
want "the gateway still answers on its own address" "$(ask 10.10.20.1 www.google.com)" 198.51.100.9
ip netns exec guest timeout 1 bash -c 'echo > /dev/tcp/10.10.20.5/445' 2>/dev/null
for _ in $(seq 70); do [ "$(get /events 'len(d["threats"])')" != 0 ] && break; sleep .5; done
want "the device that called it is reported" "$(get /events "[(t['category'], t['device']['ip'], t['remote'], t['device']['mac'] is not None) for t in d['threats']]")" "[('Decoy', '10.10.20.50', '10.10.20.5', True)]"
fence '{}'
want "the decoy's address is taken back" "$(ip -4 addr show port2 | grep -c 10.10.20.5/)" 0

elif [ "$1" = guard ]; then
# Web categories, lists from other providers, attacks hidden in name lookups, and floods.
ip netns exec net dnsmasq --conf-file=/dev/null --port=53 --no-resolv --no-hosts --bind-interfaces --listen-address=198.51.100.9 --pid-file=/tmp/wan.pid --address=/#/198.51.100.9
ask() { ip netns exec $1 dig +time=1 +tries=1 +short "@198.51.100.9" "$2" | grep -c '^198'; }
LISTS='"lists":[{"id":"bad","name":"Bad names","url":"https://lists.example/bad.txt","action":"block"},{"id":"odd","name":"Odd names","url":"https://lists.example/odd.txt","action":"watch"}]'
# The lists as if they had just arrived. The test internet has no public address to fetch them from.
systemctl stop security-service; mkdir -p /var/lib/security-service/lists; NOW=$(date +%s)000
echo "{\"url\":\"https://lists.example/bad.txt\",\"at\":$NOW,\"names\":[\"host.listed.example\",\"whole.example\"],\"addresses\":[\"198.51.100.10\"],\"skipped\":0}" > /var/lib/security-service/lists/bad.json
echo "{\"url\":\"https://lists.example/odd.txt\",\"at\":$NOW,\"names\":[\"odd.example\"],\"addresses\":[],\"skipped\":0}" > /var/lib/security-service/lists/odd.json
echo "{\"policy\":{\"threats\":\"block\",\"networks\":{\"port2\":{\"mode\":\"block\",\"apps\":[\"slack\"],\"sites\":[],\"categories\":[\"adult\",\"social\"],\"except\":[\"linkedin.com\"]}},$LISTS}}" > /var/lib/security-service/state.json
systemctl start security-service; sleep 2; settle running; [ $FAILED = 0 ] || exit 1
want "no error from the engine" "$(get /status 'd["error"], d["traffic"]["failed"]')" "None 0"
want "guest: a site in a blocked category" "$(page guest https://pornhub.com/)" 000
want "guest: and anything under it, in capitals" "$(page guest https://WWW.PornHub.com/)" 000
want "guest: a category over QUIC" "$(quic guest www.facebook.com)" 0
want "guest: a category in a name lookup" "$(ask guest www.facebook.com)" 0
want "guest: an exception opens" "$(page guest https://www.linkedin.com/)" 200
want "guest: an app from the longer list" "$(page guest https://app.slack.com/)" 000
want "guest: look-alikes and other sites work" "$(page guest https://notfacebook.com/) $(page guest https://www.example.org/) $(quic guest www.example.org)" "200 200 200000"
want "office: has no such rule" "$(page office https://www.facebook.com/)" 200
want "list: a name is stopped on every network" "$(page guest https://host.listed.example/) $(page office https://host.listed.example/)" "000 000"
want "list: its neighbours are not" "$(page office https://other.listed.example/)" 200
want "list: a whole name covers what is under it" "$(page office http://a.b.whole.example/)" 000
want "list: report only lets it through" "$(page office https://www.odd.example/)" 200
want "list: an address is stopped by the firewall" "$(ip netns exec office curl -sk -m 2 -o /dev/null -w '%{http_code}' https://198.51.100.10/)" 000
for _ in $(seq 70); do [ "$(get /events 'any("address" in t["title"] for t in d["threats"])')" = True ] && break; sleep .5; done
want "list: the reports name the list, and only the hotel's own device's name" "$(get /events "sorted({(t['title'], t['device']['ip'], t.get('host'), t['blocked']) for t in d['threats']}, key=str)")" "[('Asked for a name on “Bad names”', '10.10.20.50', None, True), ('Asked for a name on “Bad names”', '10.10.40.50', 'host.listed.example', True), ('Asked for a name on “Odd names”', '10.10.40.50', 'www.odd.example', False), ('Contacted an address on “Bad names”', '10.10.40.50', None, True)]"
want "categories are counted, never named" "$(get /events "sorted(a['app'] for a in d['apps'])")" "['in-adult', 'in-social', 'slack']"
want "ordinary long lookups work" "$(ask office connectivity-check.some-long-hotel-name.example)" 1
for i in $(seq 90); do ip netns exec office dig +time=1 +tries=1 +short @198.51.100.9 "$(printf 'part %s of a stolen file' $i | od -An -tx1 | tr -d ' \n').x.tunnel.example" >/dev/null & [ $((i % 15)) = 0 ] && sleep .3; done; sleep 2; settle running
want "hidden data in lookups is found" "$(get /incidents "[(i['device']['ip'], i['advice'], 'Exfiltration' in i['stages']) for i in d if i['level'] == 'high']")" "[('10.10.40.50', 'infected', True)]"
want "and its receiver is blocked" "$(get /status "[h['name'] for h in d['held']]") $(ask office more.tunnel.example)" "['tunnel.example'] 0"
api DELETE /held/tunnel.example >/dev/null; settle running
want "until staff let it go" "$(ask office more.tunnel.example)" 1
policy '{"flood":{"mode":"block","device":50,"visitor":10}}' off
want "flood: ordinary use isn't touched" "$(page office https://www.example.org/)" 200
# Ask while the flood runs: the limit earns back one connection every 20 ms, so just after it one gets through.
ip netns exec office python3 -c "
import itertools, socket, time
end=time.monotonic()+4
for i in itertools.takewhile(lambda _: time.monotonic()<end, itertools.count()):
    s=socket.socket(); s.setblocking(False)
    try: s.connect(('198.51.100.9', 2000+i%1500))
    except OSError: pass
    s.close()" & flood=$!; sleep 1
want "flood: the rest is cut off" "$([ "$(ip netns exec office timeout 1 bash -c 'echo > /dev/tcp/198.51.100.9/443' 2>/dev/null && echo open || echo cut)" = cut ] && echo cut)" cut
want "flood: other devices are not" "$(page guest https://www.example.org/)" 200
wait $flood
sleep 12; want "flood: the device recovers by itself" "$(page office https://www.example.org/)" 200
for _ in $(seq 70); do [ "$(get /events 'any(t["category"] == "Flood" for t in d["threats"])')" = True ] && break; sleep .5; done
want "flood: it is reported" "$(get /events "[(t['device']['ip'], t['blocked']) for t in d['threats'] if t['category'] == 'Flood']")" "[('10.10.40.50', True)]"

elif [ "$1" = own ]; then
# The hotel's own signatures, and devices that do something they never did before.
OWN='"own":[{"id":1,"name":"Old camera login","action":"block","rule":"alert http any any -> any any (msg:\"pasted\"; flow:to_server; http.uri; content:\"/camera\"; sid:7; rev:3;)"},{"id":2,"name":"Company chat","action":"watch","rule":"alert tcp any any -> any 6667 (flow:to_server,established; dsize:>0; sid:8;)"}]'
want "a signature with a mistake is refused by name, with the reason" "$(api PUT /policy '{"own":[{"id":1,"name":"Good","action":"watch","rule":"alert tcp any any -> any 1 (flow:to_server;)"},{"id":2,"name":"Has a mistake","action":"watch","rule":"alert tcp any any -> any 2 (colour:red;)"}]}' | grep -o 'Has a mistake.*engine[^"]*' | head -c 150)" "Has a mistake” was refused by the inspection engine: unknown rule keyword 'colour'."
want "and nothing was saved" "$(get /status 'len(d["policy"]["own"]), d["state"]')" "0 off"
MAC=00:11:22:33:44:55; ip -n office link set e0 address $MAC; ip neigh flush all; ip -n office route replace default via 10.10.40.1
# Eight days of ordinary use, as the service itself would have saved them.
systemctl stop security-service; python3 - <<PY
import json,time
now=int(time.time()*1000); day=now//86400000
json.dump({"$MAC":{"ip":"10.10.40.50","network":"port5","first":now-9*86400000,"last":now,"days":9,"day":day,"hour":now//3600000,"up":0,"top":5000000,"hosts":1,"services":{"tcp 443":day,"udp 53":day},"countries":{},"found":[day,0]}}, open("/var/lib/security-service/habits.json","w"))
PY
systemctl start security-service; sleep 2
policy "{\"traffic\":true,\"habits\":true,$OWN}"; [ $FAILED = 0 ] || exit 1
want "own signature blocks what it describes" "$(page guest http://www.example.org/camera/login)" 000
want "and nothing else" "$(page guest http://www.example.org/)" 200
ip netns exec net python3 -c "
import socketserver
class H(socketserver.BaseRequestHandler):
    def handle(self):
        while self.request.recv(65536): pass
socketserver.ThreadingTCPServer(('0.0.0.0', 6667), H).serve_forever()" & sleep .5
send() { ip netns exec $1 python3 -c "
import socket,time
s=socket.create_connection(('198.51.100.9', 6667), 5); s.sendall(b'x'*$2); time.sleep($3); s.close()"; }
sleep 30; send office 150000000 1; send guest 150000000 0
for _ in $(seq 80); do [ "$(get /events 'any(t["category"] == "Unusual" and "Sent" in t["title"] for t in d["threats"])')" = True ] && break; sleep .5; done
want "own signature: reported under the hotel's name for it" "$(get /events "sorted({(t['title'], t['blocked']) for t in d['threats'] if t['category'] == 'Own signature'})")" "[('Company chat', False), ('Old camera login', True)]"
want "a new service and a large upload stand out, on the hotel's own device only" "$(get /events "sorted({(t['device']['ip'], t['title'].split(',')[0].split(' ')[0]) for t in d['threats'] if t['category'] == 'Unusual'})")" "[('10.10.40.50', 'Sent'), ('10.10.40.50', 'Used')]"
want "they become one incident" "$(get /incidents "[(i['device']['ip'], 'Exfiltration' in i['stages']) for i in d if i['device']['ip'] == '10.10.40.50']")" "[('10.10.40.50', True)]"
want "the guest's device was never learned" "$(get /habits "[h['ip'] for h in d]")" "['10.10.40.50']"
elif [ "$1" = files ]; then
got() { : > /tmp/body; ip netns exec $1 curl -sk ${3:+--cacert /tmp/hotel.pem} -m 4 -o /tmp/body --connect-to ::198.51.100.9 "$2"; wc -c < /tmp/body | tr -d ' '; }
policy '{"traffic":true,"files":{"port2":["programs"],"port5":["programs"]},"tls":{"networks":["port5"]}}'; STARTED=$(date +%s)
api GET /certificate | python3 -c "import json,sys; print(json.load(sys.stdin)['pem'])" > /tmp/hotel.pem; sleep 1
want "guest: program over HTTP is stopped" "$(got guest http://www.example.org/setup.exe)" 0
want "guest: and under another name" "$(got guest http://www.example.org/holiday.jpg)" 0
want "guest: other files work" "$(got guest http://www.example.org/big)" 3000000
want "guest: HTTPS is never opened, so files in it pass" "$(got guest https://www.example.org/setup.exe)" 20132
want "office: program inside HTTPS is stopped" "$(got office https://www.example.org/setup.exe y)" 0
want "office: other files inside HTTPS work" "$(got office https://www.example.org/big y)" 3000000
sleep 1; want "office: the report names the device and the website" "$(get /events "sorted({(t['device']['ip'], t.get('host'), t['title']) for t in d['threats']})")" "[('10.10.40.50', 'www.example.org', 'Blocked download: programs')]"
want "guests are only counted" "$(get /events "[a['count'] > 0 for a in d['apps'] if a['network'] == 'port2' and a['app'] == 'file:programs']")" "[True]"
page guest https://www.netflix.com/ >/dev/null; got guest http://www.netflix.com/big >/dev/null
while [ "$(get /traffic 'd["measured"] is None')" = True ] && [ $(( $(date +%s) - STARTED )) -lt 40 ]; do sleep 1; done
got guest http://www.netflix.com/big >/dev/null; got office https://www.example.org/big y >/dev/null; A=$(get /traffic 'd["measured"]')
for _ in $(seq 40); do [ "$(get /traffic 'd["measured"]')" = "$A" ] || break; sleep 1; done
want "traffic: apps are named, with their size" "$(get /traffic "sorted((a['network'], a['app']) for a in d['apps'] if a['down'] > 2900000)")" "[('port2', 'netflix'), ('port5', 'web')]"
want "traffic: an opened download is counted once" "$(get /traffic "[a['down'] < 4000000 for a in d['apps'] if a['network'] == 'port5' and a['app'] == 'web']")" "[True]"
want "traffic: only the hotel's own devices are listed" "$(get /traffic "[v['ip'] for v in d['devices']]")" "['10.10.40.50']"
cp /tmp/probe.tar.gz /tmp/keep.tar.gz; policy '{"threats":"block","depth":"full","categories":{"malware":"watch"}}'
want "full depth: large downloads work" "$(got guest http://www.example.org/big)" 3000000
want "a category set to report only blocks nothing" "$(page guest "http://$EVIL/")" 200
SID=$(tar xzOf /tmp/probe.tar.gz rules/emerging-malware.rules | grep '^alert http' | grep -F "$EVIL\"" | sed 's/.*[ ;]sid:\([0-9]*\);.*/\1/')
want "that signature can be found by its number" "$(api GET "/signatures?q=$(echo $SID | cut -d' ' -f1)" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["total"], d["items"][0]["action"])')" "1 watch"
policy "{\"threats\":\"block\",\"depth\":\"full\",\"categories\":{\"malware\":\"watch\"},\"signatures\":{$(for s in $SID; do printf '"%s":"block",' $s; done | sed 's/,$//')}}"
want "one signature set to block still does" "$(page guest "http://$EVIL/")" 000

# Programs by their fingerprint. 30 MB is more than the engine reads of other files.
policy '{"programs":["port5"],"tls":{"networks":["port5"]}}'; api GET /certificate | python3 -c "import json,sys; print(json.load(sys.stdin)['pem'])" > /tmp/hotel.pem
print() { python3 -c "import hashlib; p=b'MZ'+b'\0'*126+b'PE\0\0'+b'x'*20000; print(hashlib.sha256(p+b'y'*$1).hexdigest())"; }
SMALL=$(print 0); LARGE=$(print 30000000)
want "programs: one inside HTTPS still arrives" "$(got office https://www.example.org/setup.exe y)" 20132
want "programs: and a large one" "$(got office http://www.example.org/large.exe)" 30020132
got guest http://www.example.org/setup.exe >/dev/null; got office http://www.example.org/big >/dev/null; sleep 2
want "programs: known by fingerprint, name, size and website, once each" "$(get /programs "sorted((p['name'], p['sha256'] in ('$SMALL', '$LARGE'), p['size'], p['host'], p['count']) for p in d)")" "[('large.exe', True, 30020132, 'www.example.org', 1), ('setup.exe', True, 20132, 'www.example.org', 1)]"
api PUT /programs/$SMALL '{"decision":"block","by":"test"}' >/dev/null; settle running
less() { [ "$1" -lt "$2" ] && echo yes || echo "no, $1 bytes"; }
want "programs: a blocked one never arrives whole" "$(less "$(got office https://www.example.org/setup.exe y)" 20132)" yes
want "programs: nor over HTTP under another name" "$(less "$(got office http://www.example.org/holiday.jpg)" 20132)" yes
want "programs: others still do" "$(got office http://www.example.org/large.exe)" 30020132
want "programs: other files too" "$(got office https://www.example.org/big y)" 3000000
sleep 1; want "programs: staff are told" "$(get /events "sorted({t['title'] for t in d['threats'] if t['category'] == 'Programs'})")" "['Blocked program: holiday.jpg', 'Blocked program: setup.exe']"
api PUT /programs/$SMALL '{"decision":"ok","by":"test"}' >/dev/null; settle running
want "programs: allowed again" "$(got office https://www.example.org/setup.exe y)" 20132

elif [ "$1" = tls ]; then
# An office device that trusts the hotel's certificate, and says who signed what it got.
api GET /status >/dev/null
OPEN='"tls":{"networks":["port5"]}'
want "guest networks are refused" "$(api PUT /policy '{"tls":{"networks":["port2"]}}' | grep -c 'only for staff')" 1
policy "{$OPEN}"
for _ in 1 2 3 4 5 6 7 8 9 10; do [ "$(get /status 'd["tls"]["state"]')" = running ] && break; sleep .5; done
want "opener runs as its own user" "$(ps -o user= -p "$(systemctl show -p MainPID --value security-tls)" | tr -d ' ')" security-tls
want "opener has no privileges" "$(grep CapEff /proc/$(systemctl show -p MainPID --value security-tls)/status | awk '{print $2}')" 0000000000000000
api GET /certificate | python3 -c "import json,sys; print(json.load(sys.stdin)['pem'])" > /tmp/hotel.pem; cat /tmp/hotel.pem /tmp/root.pem > /tmp/both.pem
want "office: ordinary site is opened" "$(opened who https://www.example.org/ | sed 's/ [0-9A-F]*$//')" "200 Hotel network security"
want "office: large download works" "$(opened code https://www.example.org/big)" 200
want "office: bank stays closed" "$(opened who https://www.paypal.com/ /tmp/both.pem)" "200 Test internet"
want "office: false certificate is refused" "$(opened code https://www.wrong.example/)" 000
want "office: device without the certificate is refused by itself" "$(opened code https://www.example.org/ /tmp/root.pem)" 000
want "office: QUIC is refused" "$(quic office www.example.org)" 0
want "office: no name stays closed" "$(ip netns exec office curl -sk -m 3 -o /dev/null -w '%{http_code}' https://198.51.100.9/)" 200
want "guest: never opened" "$(ip netns exec guest curl -s --cacert /tmp/root.pem -m 3 -o /dev/null -w '%{http_code}' --connect-to ::198.51.100.9 https://www.example.org/)" 200
want "guest: QUIC works" "$(quic guest www.example.org)" 200000
sleep .5; want "only failed sites are listed" "$(get /status 'sorted((p["host"], p["action"]) for p in d["tls"]["problems"])')" "[('www.example.org', 'refused'), ('www.wrong.example', 'bad_certificate')]"
A=$(systemctl show -p MainPID --value security-tls)
policy "{\"tls\":{\"networks\":[\"port5\"],\"sites\":[\"example.org\"]}}"; sleep .5
want "office: a site added to the list stays closed" "$(opened who https://www.example.org/ /tmp/both.pem)" "200 Test internet"
want "the change cut nobody off" "$(systemctl show -p MainPID --value security-tls)" "$A"
policy "{$OPEN,\"networks\":{\"port5\":{\"mode\":\"block\",\"apps\":[\"netflix\"],\"sites\":[]}}}"
want "office: a blocked app shows a page" "$(opened code https://www.netflix.com/) $(grep -c 'This page was blocked' /tmp/body)" "403 1"
want "office: and shows it every time" "$(opened code https://www.netflix.com/) $(opened code https://www.netflix.com/)" "403 403"
policy "{$OPEN,\"networks\":{\"port5\":{\"mode\":\"allow\",\"apps\":[],\"sites\":[\"paypal.com\"]}}}"
want "office: allow-only blocks an opened site" "$(opened code https://www.example.org/)" 403
want "office: allow-only passes a listed closed site" "$(opened code https://www.paypal.com/ /tmp/both.pem)" 200
policy "{$OPEN,\"threats\":\"block\"}"
want "office: ordinary site works with every threat rule" "$(opened code https://www.example.org/)" 200
want "office: harmful address inside HTTPS is blocked" "$(opened code "https://$EVIL/")" 403
sleep 1; want "the report names the device and the website" "$(get /events "sorted({(t['device']['ip'], t['host'], t['remote'], t['blocked']) for t in d['threats']})")" "[('10.10.40.50', '$EVIL', '198.51.100.9', True)]"
# The company's own authority signs the gateway's request. The office device trusts only the company's.
openssl req -x509 -newkey rsa:2048 -nodes -keyout /tmp/co.key -out /tmp/co.pem -days 90 -subj "/C=NP/O=Example Hotels/CN=Company root" 2>/dev/null
cp /tmp/hotel.pem /tmp/before.pem
api POST /certificate/request | python3 -c "import json,sys; print(json.load(sys.stdin)['csr'])" > /tmp/ask.csr
want "own authority: until it is signed, the old one works" "$(opened code https://www.example.org/)" 200
printf 'basicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid\n' > /tmp/co.ext
openssl x509 -req -in /tmp/ask.csr -CA /tmp/co.pem -CAkey /tmp/co.key -CAcreateserial -days 60 -sha256 -extfile /tmp/co.ext -out /tmp/signed.pem 2>/dev/null
api PUT /certificate "$(python3 -c "import json; print(json.dumps({'pem': open('/tmp/signed.pem').read()}))")" >/dev/null
for _ in $(seq 20); do [ "$(get /status 'd["tls"]["state"]')" = running ] && break; sleep .5; done; cp /tmp/co.pem /tmp/hotel.pem
want "own authority: a device that trusts only the company opens websites" "$(opened code https://www.example.org/)" 200
want "own authority: devices with the old certificate no longer do" "$(opened code https://www.example.org/ /tmp/before.pem)" 000
want "own authority: the status names it" "$(get /status 'd["certificate"]["signedBy"]')" "Company root"
api POST /certificate >/dev/null; api GET /certificate | python3 -c "import json,sys; print(json.load(sys.stdin)['pem'])" > /tmp/hotel.pem; cat /tmp/hotel.pem /tmp/root.pem > /tmp/both.pem
for _ in $(seq 20); do [ "$(get /status 'd["tls"]["state"]')" = running ] && break; sleep .5; done
api POST /isolate '{"ip":"10.10.40.50","minutes":5}' >/dev/null; want "isolated: opened connections stop too" "$(opened code https://www.example.org/)" 000
api DELETE "/isolate/$(get /status 'd["isolated"][0]["mac"]')" >/dev/null; want "released: works again" "$(opened code https://www.example.org/)" 200
systemctl kill -s KILL security-tls; sleep 2.5; want "opener crashed: it comes back" "$(opened who https://www.example.org/ | sed 's/ [0-9A-F]*$//')" "200 Hotel network security"
systemctl stop security-tls.socket security-tls.service; want "opener gone: connections go on closed" "$(opened who https://www.example.org/ /tmp/both.pem)" "200 Test internet"
api PUT /policy "{$OPEN,\"onFailure\":\"stop\"}" >/dev/null; settle running; systemctl stop security-tls.socket security-tls.service
want "opener gone, hotel chose to block: no HTTPS" "$(opened code https://www.example.org/ /tmp/both.pem)" 000
api PUT /policy '{}' >/dev/null; settle off
want "turned off: connections are closed again" "$(opened who https://www.example.org/ /tmp/both.pem)" "200 Test internet"
want "turned off: the opener stopped" "$(systemctl is-active security-tls.socket)" inactive

elif [ "$1" = defend ]; then
# The platform blocks by itself and waits for a person. None of this needs the engine.
ip netns exec net python3 -m http.server 8088 >/dev/null 2>&1 & python3 -m http.server 8089 --bind 0.0.0.0 >/dev/null 2>&1 & sleep 1
quiet() { api PUT /policy "$1" >/dev/null; for _ in $(seq 60); do [ "$(get /status 'd["applying"]')" = False ] && return; sleep .5; done; echo "FAIL never finished: $(get /status 'd["error"]')"; FAILED=1; }
console() { ip netns exec $1 curl -s -m 2 -o /dev/null -w '%{http_code}' "http://$2:8089/"; }
mac() { ip netns exec $1 cat /sys/class/net/e0/address; }
G=$(mac guest); O=$(mac office)
round() { sleep 32; }
quiet '{"autoIsolate":true}'
want "before: the office reaches the internet and the gateway" "$(page office https://www.example.org/) $(console office 10.10.40.1)" "200 200"
# An impostor: a second device that hands out addresses, then one that answers for the gateway.
ip netns exec office python3 -c 'import socket; s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); s.setsockopt(socket.SOL_SOCKET,socket.SO_BROADCAST,1); s.setsockopt(socket.SOL_SOCKET,socket.SO_BINDTODEVICE,b"e0"); s.bind(("",67)); s.sendto(b"\x02"+b"\0"*300,("255.255.255.255",68))'
ip netns exec guest python3 - "$G" <<'PY'
import socket, sys
m = bytes.fromhex(sys.argv[1].replace(":", "")); s = socket.socket(socket.AF_PACKET, socket.SOCK_RAW); s.bind(("e0", 0x0806)); gw = socket.inet_aton("10.10.20.1")
s.send(b"\xff" * 6 + m + b"\x08\x06" + b"\0\x01\x08\0\x06\x04\0\x02" + m + gw + b"\xff" * 6 + gw)
PY
round
want "both impostors are held until someone decides" "$(get /status 'sorted((h["mac"], h["signal"], h["until"]) for h in d["isolated"])')" "$(python3 -c "print(sorted([('$O','impostor',None),('$G','impostor',None)]))")"
want "held: no internet" "$(page office https://www.example.org/)" 000
want "held: the gateway's own pages are closed too" "$(console office 10.10.40.1) $(console guest 10.10.20.1)" "000 000"
api POST /holds/$O '{"decision":"release","by":"test"}' >/dev/null
want "let back in: internet and gateway return" "$(page office https://www.example.org/) $(console office 10.10.40.1)" "200 200"
want "the other one is still held" "$(page guest https://www.example.org/)" 000
systemctl restart security-service; sleep 3
want "after a restart it is still held" "$(page guest https://www.example.org/)" 000
api POST /holds/$G '{"decision":"release","by":"test"}' >/dev/null
# New devices wait at the door.
quiet '{"approve":["port5"]}'
want "door closed: the office device was already here" "$(page office https://www.example.org/) $(console office 10.10.40.1)" "200 200"
ip netns exec office ip link set e0 address 02:00:00:aa:bb:cc; ip netns exec office ip route replace default via 10.10.40.1; sleep 1
want "a new device gets nowhere" "$(page office https://www.example.org/) $(console office 10.10.40.1)" "000 000"
round
want "and is waiting for approval" "$(get /status '[(w["mac"], w["network"]) for w in d["waiting"]]')" "[('02:00:00:aa:bb:cc', 'port5')]"
want "guests never wait" "$(page guest https://www.example.org/)" 200
ticket=$(get /status 'd["waiting"][0]["id"]')
api POST /waiting/02:00:00:aa:bb:cc "{\"id\":\"$ticket\",\"decision\":\"admit\",\"by\":\"test\"}" >/dev/null
want "approved: it works at once" "$(page office https://www.example.org/) $(console office 10.10.40.1)" "200 200"
# A visitor from the internet that attacked.
quiet '{"visitors":"block"}'
visit() { ip netns exec net curl -s -m 2 -o /dev/null -w '%{http_code}' http://198.51.100.1:8089/; }
want "before: a visitor reaches an open port" "$(visit)" 200
nft add element inet hotelgw_security banned '{ 198.51.100.9 timeout 60s }'
want "banned: the visitor gets nothing" "$(visit)" 000
want "banned: our own calls to that address still work" "$(page guest https://www.example.org/)" 200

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

# What a firewall policy asks for. network-config-service marks the connection (enterprise.sh checks that); this is the other half.
nft -f - <<'NFT'
table inet hotelgw { chain forward { type filter hook forward priority 0; iifname "port2" oifname "port5" ct mark set ct mark or 0x08000000; iifname "port2" ip daddr 198.51.100.11 ct mark set ct mark or 0x10000000; }; }
NFT
ip netns exec office openssl s_server -quiet -accept 443 -cert /tmp/c.pem -key /tmp/k.pem -www >/dev/null 2>&1 &
ip -n net addr add 198.51.100.11/24 dev e0; ip netns exec net openssl s_server -quiet -accept 198.51.100.11:443 -cert /tmp/c.pem -key /tmp/k.pem -www >/dev/null 2>&1 &
trusted() { ip netns exec guest curl -sk -m 3 -o /dev/null -w '%{http_code}' --connect-to ::198.51.100.11 "https://$NAME/"; }
inside() { ip netns exec guest curl -sk -m 3 -o /dev/null -w '%{http_code}' --connect-to ::10.10.40.50 "https://$NAME/"; }
seen() { sleep 1; get /events 'any(t["remote"] == "10.10.40.50" for t in d["threats"])'; }
RULES=$(get /status 'd["rules"]["count"]'); sleep .5
want "between networks: passes" "$(inside)" 200; want "between networks: nothing looks until a policy asks" "$(seen)" False
P=/etc/network-config-service/ports.json; cp $P /tmp/ports.json
python3 -c "import json; p=json.load(open('$P')); p['rules']=[{'from':'port2','to':'port5','protocol':'any','action':'accept','protection':'inspect'}]; json.dump(p, open('$P','w'))"
policy '{"threats":"block"}'
want "between networks: every threat rule still loads" "$(get /status 'd["rules"]["count"]')" "$RULES"
want "between networks: a policy that asks has it blocked" "$(inside)" 000; want "between networks: and reported" "$(seen)" True
want "to the internet: ordinary traffic stays inspected" "$(page guest "https://$NAME/")" 000
want "to the internet: what a policy trusts is left alone" "$(trusted)" 200
cp /tmp/ports.json $P; nft delete table inet hotelgw
want "to the internet: and stopped without that policy" "$(trusted)" 000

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
[ $FAILED = 0 ] && echo ALL-PASS
exit $FAILED

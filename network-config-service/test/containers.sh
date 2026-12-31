#!/bin/bash
# The appliance's Docker, networkd, firewall and container manager together: a container joins a gateway network, is
# filtered like any other device, moves to another network and comes back after a power cut.
# Run from network-config-service/ (needs Docker, about a minute):
#   docker build -t containers-drill - < test/containers.Dockerfile && npx tsx test/print-containers.mts /tmp/apps
#   docker run --init --rm --privileged --tmpfs /var/lib/docker -v /tmp/apps:/x:ro -v "$PWD/../os-image/workloads:/w:ro" -v "$PWD/test/containers.sh:/t.sh:ro" containers-drill timeout 300 bash /t.sh
FAILED=0; S=/run/casting-workloads/control.sock; N=/etc/systemd/network
is() { [ "$2" = "$3" ] && echo "PASS $1: $2" || { echo "FAIL $1: got $2, want $3"; FAILED=1; }; }
until_ok() { for _ in $(seq 80); do eval "$1" >/dev/null 2>&1 && return 0; sleep 0.25; done; echo "FAIL waiting for: $1"; FAILED=1; return 1; }
# Docker needs its own part of the memory and CPU limits, as in any container that runs one.
if [ -f /sys/fs/cgroup/cgroup.controllers ]; then mkdir -p /sys/fs/cgroup/init; xargs -rn1 < /sys/fs/cgroup/cgroup.procs > /sys/fs/cgroup/init/cgroup.procs 2>/dev/null
  sed -e 's/ / +/g' -e 's/^/+/' < /sys/fs/cgroup/cgroup.controllers > /sys/fs/cgroup/cgroup.subtree_control; fi
mkdir -p $N /run/systemd/netif /run/dbus /etc/network-config-service /srv/casting/workloads "${S%/*}" /i/bin
cp /x/net/* $N/; cp /x/ports.json /etc/network-config-service/
for n in net staff; do ip netns add $n; ip -n $n link set lo up; done
join() { ip link add $1 type veth peer name $2; ip link set $1 netns $3; ip -n $3 addr add $4 dev $1; ip -n $3 link set $1 up; }
join w1 port1 net 198.51.100.1/28; join s5 port5 staff 10.10.40.10/24
ip -n net addr add 192.0.2.80/32 dev w1; ip -n staff route add default via 10.10.40.1
dbus-daemon --system --fork; mount -o remount,ro /sys
networkd() { /lib/systemd/systemd-networkd >>/networkd.log 2>&1 & NETWORKD=$!; }
dockerd_up() { rm -f /var/run/docker.pid; dockerd >>/dockerd.log 2>&1 & DOCKERD=$!; until_ok "docker info"; }
manager() { python3 /m.py serve >>/manager.log 2>&1 & MANAGER=$!; until_ok "curl -sf --unix-socket $S http://x/"; }
# The way out of this test box is not one of the hotel's.
ip route del default
networkd; until_ok "ip -4 addr show vlan4001 | grep -q 10.61.0.1"
until_ok "ip -4 addr show port5 | grep -q 10.10.40.1"
nft -f /x/rules.nft; dockerd_up
serve() { ip netns exec $1 busybox httpd -p $2 -h /www; }
mkdir /www; echo hello > /www/index.html; serve staff 443
cat > /who.py <<'PY'
import http.server
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self): self.send_response(200); self.end_headers(); self.wfile.write(self.client_address[0].encode())
http.server.HTTPServer(("0.0.0.0", 80), H).serve_forever()
PY
ip netns exec net python3 /who.py 2>/dev/null &
busybox httpd -p 4000 -h /www
cp "$(command -v busybox)" /i/bin/busybox; for c in httpd tail timeout; do ln -s busybox /i/bin/$c; done; mkdir -p /i/www /i/tmp /i/proc /i/dev /i/sys /i/etc /i/data; echo inside > /i/www/index.html
for f in $(command -v bash) $(ldd "$(command -v bash)" | grep -o "/lib[^ ]*"); do mkdir -p "/i/$(dirname "$f")"; cp -L "$f" "/i/$f"; done; ln -s /usr/bin/bash /i/bin/sh 2>/dev/null; [ -e /i/usr/bin/bash ] || { mkdir -p /i/usr/bin; cp "$(command -v bash)" /i/usr/bin/; }
# The manager only takes images for the appliance's processor. On a laptop with another one, that is the laptop's.
sed "s/\"amd64\"/\"$(docker version -f '{{.Server.Arch}}')\"/" /w/manager.py > /m.py; cp /w/image_*.py /
IMAGE=$(tar c -C /i . | docker import - link)
profile() { echo "{\"name\":\"$1\",\"image\":\"$IMAGE\",\"uid\":1000,\"memory\":32,\"cpu\":0.5,\"network\":\"console\",\"data\":\"/data\",\"args\":[\"/bin/sh\",\"-c\",\"/bin/httpd -p 5010 -h /www; exec /bin/httpd -f -p 5011 -h /www\"]}" > /$1.json; python3 /m.py approve /$1.json >/dev/null; }
profile till-link; profile other-link; manager
api() { curl -s --unix-socket $S "$@"; }
row() { api http://x/ | python3 -c 'import json,sys; r=next(r for r in json.load(sys.stdin) if r["name"]==sys.argv[1]); print(r["state"], r["address"], r["problem"])' $1; }
place() { api -X PUT -d "{\"vlan\":$2,\"address\":$3}" http://x/$1/network; }
# Debian's static wget crashes on a system without its libraries, so bash asks.
ASK='exec 3<>/dev/tcp/$0/$1 && printf "GET / HTTP/1.0\r\n\r\n" >&3 && tail -n1 <&3'
in_box() { docker exec hotel-addon-$1 /bin/timeout 2 /usr/bin/bash -c "$ASK" $2 $3 2>/dev/null || echo blocked; }
from_staff() { ip netns exec staff timeout 2 bash -c "$ASK" $1 $2 2>/dev/null || echo blocked; }
is "a container waits for its network" "$(row till-link)" "approved None choose"
place till-link 4000 null >/dev/null; api -X POST http://x/till-link/deploy >/dev/null; is "chosen and switched on" "$(row till-link)" "running 10.60.0.2 None"
is "it has only the address the gateway gave it" "$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{.Gateway}}{{end}}' hotel-addon-till-link)" "10.60.0.2 10.60.0.1"
is "it is online with the hotel's address" "$(in_box till-link 192.0.2.80 80)" "198.51.100.2"
is "the staff computer and this device do answer" "$(ip netns exec staff timeout 2 bash -c "$ASK" 127.0.0.1 443), $(timeout 2 bash -c "$ASK" 10.60.0.1 4000)" "hello, hello"
is "it cannot open the staff network" "$(in_box till-link 10.10.40.10 443)" "blocked"
is "it cannot open this device" "$(in_box till-link 10.60.0.1 4000)" "blocked"
is "staff reach the one service the policy opened" "$(from_staff 10.60.0.2 5010)" "inside"
is "its second service is there" "$(docker exec hotel-addon-till-link /bin/timeout 2 /usr/bin/bash -c "$ASK" 127.0.0.1 5011)" "inside"
is "staff reach nothing else on it" "$(from_staff 10.60.0.2 5011)" "blocked"
place other-link 4000 '"10.60.0.9"' >/dev/null; api -X POST http://x/other-link/deploy >/dev/null; is "a second one takes the address asked for" "$(row other-link)" "running 10.60.0.9 None"
is "containers on one network are kept apart" "$(in_box other-link 10.60.0.2 5010)" "blocked"
is "a used address is refused, with the reason" "$(place other-link 4000 '"10.60.0.2"')" '{"message": "Another container has this address"}'
docker exec -u 0 hotel-addon-till-link /bin/sh -c 'echo kept > /data/note'
place till-link 4001 null >/dev/null; is "it moves while running" "$(row till-link)" "running 10.61.0.2 None"
is "its data moved with it" "$(docker exec hotel-addon-till-link /bin/sh -c 'read v < /data/note; echo $v')" "kept"
is "a network without internet has none" "$(in_box till-link 192.0.2.80 80)" "blocked"
is "the policy of the old network is gone" "$(from_staff 10.61.0.2 5010)" "blocked"
place till-link 4000 null >/dev/null; api -X POST http://x/other-link/stop >/dev/null
# A power cut, and Docker wins the race against the network on the way up.
kill $MANAGER; kill -9 $DOCKERD; pkill -9 containerd; sleep 1; kill $NETWORKD; ip link del port8; dockerd_up; sleep 1
is "Docker alone can't bring it back" "$(docker inspect -f '{{.State.Status}}' hotel-addon-till-link)" "exited"
networkd; until_ok "ip -4 addr show vlan4000 | grep -q 10.60.0.1"; manager
is "it comes back by itself" "$(row till-link)" "running 10.60.0.2 None"; is "and works" "$(in_box till-link 192.0.2.80 80), $(from_staff 10.60.0.2 5010)" "198.51.100.2, inside"
is "the one that was off stays off" "$(row other-link)" "exited 10.60.0.9 None"
[ $FAILED = 0 ] && echo ALL-PASS || { tail -5 /networkd.log; grep -v level=info /dockerd.log | tail -12; tail -8 /manager.log; ip -br addr; exit 1; }

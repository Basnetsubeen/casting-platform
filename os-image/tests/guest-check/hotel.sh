#!/bin/sh
# Builds the hotel inside the test container: an internet, the staff console and sign-in page as containers, and one real phone.
set -e
if grep -qw aurora_guest_drill=1 /proc/cmdline; then
    ip link set lo up
    cp -r made /made
    start() {
        unit=$1
        shift
        "$@" >"/tmp/$unit.log" 2>&1 </dev/null &
        echo $! >"/tmp/$unit.pid"
    }
else
    start() { systemd-run -q --unit "$@"; }
fi
box() { ip netns add $1; ip link add $2 type veth peer name e0 netns $1; ip link set $2 up; ip -n $1 link set lo up; ip -n $1 link set e0 up; }
box internet port1; box phone port2; box trunk port3; box apps br-apps; box office port5
ip addr add 203.0.113.2/24 dev port1; ip route add default via 203.0.113.1
ip addr add 10.10.20.1/24 dev port2; ip addr add 10.10.40.1/24 dev port5; ip addr add 172.30.0.1/24 dev br-apps
for v in 30 50; do ip link add link port3 name vlan$v type vlan id $v; ip addr add 10.10.$v.1/24 dev vlan$v; ip link set vlan$v up; done
ip -n internet addr add 203.0.113.1/24 dev e0; ip -n internet addr add 1.1.1.1/32 dev lo; ip -n internet addr add 8.8.8.8/32 dev lo
ip -n apps addr add 172.30.0.2/24 dev e0; ip -n apps route add default via 172.30.0.1
ip -n phone addr add 10.10.20.200/24 dev e0
# A Chromecast on the TV network.
ip -n trunk link add link e0 name tv type vlan id 30; ip -n trunk addr add 10.10.30.20/24 dev tv; ip -n trunk link set tv up; ip -n trunk route add default via 10.10.30.1
echo 1 > /proc/sys/net/ipv4/ip_forward
mkdir -p /var/lib/portal-service /etc/network-config-service /site
cp /made/ports.json /etc/network-config-service/ports.json; echo "sign in" > /site/index.html
nft -f /made/firewall.nft; nft -f /made/portal.nft
# Docker does this for the published ports.
nft -f - <<'N'
table ip docker { chain prerouting { type nat hook prerouting priority -100; fib daddr type local tcp dport { 3000, 4000, 5173 } dnat to 172.30.0.2; }; }
N
# Docker Desktop's kernel has no ifb device. Everything but the upload limit still loads.
modprobe ifb 2>/dev/null || true
if ip link add ifbtest type ifb 2>/dev/null; then ip link del ifbtest; sh -e /made/shape.sh 2>&1 | grep -v "quantum of class" || true; echo "shaping on"; else echo "shaping: NOT TESTED, this kernel has no ifb"; fi
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 \
    -keyout /run/guest-drill.key -out /run/guest-drill.crt -subj /CN=1.1.1.1 -addext 'subjectAltName=IP:1.1.1.1'
mkdir -p /run/systemd/system/hotel-guest-check.service.d
printf '[Service]\nEnvironment=SSL_CERT_FILE=/run/guest-drill.crt\n' > /run/systemd/system/hotel-guest-check.service.d/trust.conf
if [ -d /run/systemd/system ] && [ -S /run/systemd/private ]; then systemctl daemon-reload; fi
cat > /serve.py <<'P'
import http.server, socketserver, sys, threading, os
to = sys.argv[1]
class H(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        if to != "page": self.send_response(302); self.send_header("location", to); self.end_headers()
        else: super().do_GET()
    def log_message(self, *a): pass
class S(http.server.ThreadingHTTPServer):
    server_bind = socketserver.TCPServer.server_bind  # The usual one looks up its own name, which takes long without DNS.
os.chdir("/site")
import ssl
for p in sys.argv[2:]:
    server = S(("", int(p)), H)
    if p == "443":
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain("/run/guest-drill.crt", "/run/guest-drill.key")
        server.socket = ctx.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever).start()
P
start dns-out ip netns exec internet dnsmasq -k -C /dev/null --no-resolv --no-hosts --bind-interfaces --listen-address=1.1.1.1 --address=/captive.apple.com/1.1.1.1
start web-out ip netns exec internet python3 /serve.py page 80 443
start apps ip netns exec apps python3 /serve.py page 3000 4000 5173
start chromecast ip netns exec trunk python3 /serve.py page 8009
start ssh-here python3 /serve.py page 22
start responder python3 /serve.py "http://10.10.20.1:5173/?view=portal" 8080
start dns-here dnsmasq -k -C /made/dnsmasq.conf --log-dhcp

#!/bin/bash
# Only for the two disposable, disconnected guests in guest-flow-vm.py.
set -euo pipefail
grep -qw aurora_flow_fixture /proc/cmdline && grep -q 'init=/bin/bash' /proc/cmdline || exit 2
modprobe virtio_net
ip link set lo up
for nic in eth0 eth1 eth2; do ip link set "$nic" up; done
test ! -e ready && test ! -e promoted && test ! -e serving || exit 2
export HOTEL_PAIR_ROOT="$PWD/fixture" HOTEL_PAIR_FLOWS=1
mkdir -p fixture/etc/network-config-service fixture/var/lib/portal-service
cat >fixture/etc/network-config-service/ports.json <<'PLAN'
{"version":2,"ports":[{"interfaceName":"wan","role":"WAN","staticWan":{"address":"192.0.2.1/24"}},{"interfaceName":"lan","role":"HOTSPOT","subnet":"10.10.20.0/24"}]}
PLAN
echo '{"entries":[{"ip":"10.10.20.2","mac":"02:00:00:00:00:50"}],"blocked":[]}' > fixture/var/lib/portal-service/allowlist.json
conntrack --version

if [[ "$1" == active ]]; then
    ip link set eth0 down
    ip link set eth0 name wan
    ip link set wan up
    ip link set eth1 down
    ip link set eth1 name lan
    ip link set lan up
    ip address add 192.0.2.1/24 dev wan
    ip address add 10.10.20.1/24 dev lan
    ip address add 169.254.213.1/30 dev eth2
    ip route add 93.184.216.34 via 192.0.2.2
echo 1 >/proc/sys/net/ipv4/ip_forward
nft 'add table ip gw'
nft 'add chain ip gw post { type nat hook postrouting priority srcnat; }'
nft 'add rule ip gw post oifname "wan" masquerade'
python3 -B -c '
import runpy,threading,http.server,types,time,pathlib
p=runpy.run_path("hotel-pair")
server=p["cable_server"](http.server.ThreadingHTTPServer,("169.254.213.1",5480),"169.254.213.2",p["Files"])
server.pair=types.SimpleNamespace(flow_lock=threading.Lock(),in_charge=lambda:True,machine=types.SimpleNamespace(term=7))
pathlib.Path("serving").touch()
time.sleep(180)' &
for i in {1..100}; do test ! -e serving || break; sleep .1; done
    test -f serving
    echo ACTIVE_GATEWAY
    wait
    exit 1
fi

# The guest and ISP are independent namespaces. The bridges act as switches
# until the primary is killed. Only then does the spare take the gateway IPs.
ip address add 169.254.213.2/30 dev eth2
link() {
    ip netns add "$2"
    ip link add "$1" type bridge
    ip link set "$4" master "$1"
    ip link add "$1-end" type veth peer name eth0 netns "$2"
    ip link set "$1-end" master "$1"
    ip link set "$1-end" up
    ip link set "$1" up
    ip -n "$2" address add "$3.2/24" dev eth0
    ip -n "$2" link set eth0 up
    ip -n "$2" route add default via "$3.1"
}
link wan isp 192.0.2 eth0
link lan guest 10.10.20 eth1
ip -n guest link set eth0 address 02:00:00:00:00:50
# A synthetic public destination exists solely inside the isolated ISP namespace.
ip -n isp address add 93.184.216.34/32 dev eth0
ip netns exec isp python3 -u -c '
import socket, threading
def echo_udp():
    s=socket.socket(type=socket.SOCK_DGRAM)
    s.bind(("93.184.216.34",443))
    while True:
        data,addr=s.recvfrom(32)
        s.sendto(data,addr)
threading.Thread(target=echo_udp,daemon=True).start()
s=socket.socket()
s.bind(("93.184.216.34",443))
s.listen()
c,addr=s.accept()
while data:=c.recv(100): c.sendall(data)
' &
sleep 1
ip netns exec guest python3 -u -c '
import socket,time,pathlib
dst=("93.184.216.34",443)
tcp=socket.create_connection(dst,20)
udp=socket.socket(type=socket.SOCK_DGRAM)
udp.settimeout(10)
udp.connect(dst)
def verify(text):
    for s in (tcp,udp):
        s.sendall(text)
        assert s.recv(32)==text
    print(text)
verify(b"initial")
time.sleep(3)
verify(b"before")
pathlib.Path("ready").touch()
for i in range(200):
    if pathlib.Path("promoted").exists(): break
    time.sleep(.1)
else: raise RuntimeError("gateway unavailable")
verify(b"after")
' &
client=$!
for i in {1..100}; do test ! -e ready || break; sleep .1; done
test -f ready
cat > takeover <<'NETWORK'
set -eu
ip addr add 10.10.20.1/24 dev lan
ip addr add 192.0.2.1/24 dev wan
ip route add 93.184.216.34 via 192.0.2.2
ip -n guest neigh flush dev eth0
ip -n isp neigh flush dev eth0
echo 1 >/proc/sys/net/ipv4/ip_forward
nft 'add table ip gw'
nft 'add chain ip gw forward { type filter hook forward priority filter; policy drop; }'
nft 'add rule ip gw forward ct state established accept'
nft 'add chain ip gw post { type nat hook postrouting priority srcnat; }'
nft 'add rule ip gw post oifname "wan" masquerade'
echo 0 >/proc/sys/net/netfilter/nf_conntrack_tcp_loose
test -z "$(conntrack -L --src-nat -o save)"
NETWORK
python3 -B -u -c '
import runpy,threading,time,subprocess
p=runpy.run_path("hotel-pair")
pair=p["Pair"].__new__(p["Pair"])
pair.copier=p["Copier"]("169.254.213.1")
pair.lock,pair.stop=threading.RLock(),threading.Event()
pair.remember=print
pair.release,pair.flows="fixture",None
m=pair.machine=p["Machine"]("b",{"was":"spare","term":7,"copied":True},time.monotonic())
local={"ready":True,"lan":True}
# Only application readiness, heartbeats and the no-other-owner probe are
# fixtures. The normal spare pulls its own flow snapshot over the third NIC.
threading.Thread(target=pair.copy_flows,daemon=True).start()
deadline=time.monotonic()+12
while True:
    now=time.monotonic()
    assert now<deadline
    with pair.lock:
        for path in ("cable","lan"):
            m.heard(path,{"role":"active","was":"active","term":7,"release":pair.release},now)
        m.step(now,local)
        if pair.flows: break
    time.sleep(.1)
assert p["flow_count"](pair.flows[1])==2
print("COPY_RECEIVED")
assert input()=="PRIMARY_DOWN"
while m.step(time.monotonic(),local)!="ask":
    assert time.monotonic()<deadline
    time.sleep(.1)
m.answer(False,time.monotonic())
assert m.role=="active" and m.term==8
subprocess.run(["bash","takeover"],check=True)
pair.restore_flows()
'
test "$(conntrack -L --src-nat -o save | wc -l)" -eq 2
conntrack -L -o save
touch promoted
wait "$client"

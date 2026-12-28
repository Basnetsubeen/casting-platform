"""Independent bridged client VM. Never reconnect a socket during a drill."""
import ipaddress
import selectors
import socket
import struct
import sys
import time
from pathlib import Path

assert "peak=" in Path("/proc/cmdline").read_text()
n, fanout = map(int, Path("counts").read_text().split())
assert 1 <= n <= 2000 and 1 <= fanout <= 150 and n * (fanout+1) <= 212000
dst = "93.184.216.34"
vip = "10.40.0.1"
ports = range(20000,20000+fanout)
selector = selectors.DefaultSelector()

dual = Path("dual").exists()

def isp():
    second = sys.argv[2:] == ["2"]
    outside = "198.51.100.1" if second else "192.0.2.1"
    listener = socket.socket()
    listener.bind((dst,443))
    listener.listen(2048)
    selector.register(listener,1,"listen")
    for port in ports:
        s = socket.socket(type=socket.SOCK_DGRAM)
        s.bind((dst,port))
        selector.register(s,1,"udp")
    while True:
        for key,_ in selector.select():
            s = key.fileobj
            if key.data == "listen":
                client,addr = s.accept()
                assert addr[0] == outside
                selector.register(client,1,"tcp")
            elif key.data == "udp":
                body,addr = s.recvfrom(64)
                assert addr[0] == outside
                assert (dual and struct.unpack("!III", body)[1] % 2 == 1) == second, "Wrong provider"
                s.sendto(body+struct.pack("!H",addr[1]),addr)
            else:
                body = s.recv(128)
                assert body
                if len(body) == 8:
                    assert (dual and struct.unpack("!II",body)[1] % 2 == 1) == second, "Wrong TCP provider"
                s.sendall(body)

# These are local device heartbeats, deliberately outside the guest NAT
# snapshot. They must resume on their own and answer on the new owner.
def devices():
    while not Path("/tmp/player-7").exists(): time.sleep(.1)
    endpoints = [socket.socket(type=socket.SOCK_DGRAM) for _ in range(700+700+4000)]
    for i,s in enumerate(endpoints):
        s.bind((str(ipaddress.IPv4Address("10.41.0.2")+i),32000))
        selector.register(s,1,i)
    pending = set()
    epoch = 7
    def drain(t):
        for key,_ in selector.select(t):
            data,(address,port) = key.fileobj.recvfrom(64)
            assert address == vip and data[1:] == struct.pack("!HH",key.data,port)
            if data[0] == epoch:
                pending.discard((key.data,port))
    while epoch <= 9:
        pending = {(i,port) for i in range(len(endpoints)) for port in range(9300,9308)}
        start = time.monotonic()
        while pending:
            if Path(f"/tmp/devices-{epoch}").exists() and Path(f"/tmp/player-{epoch+1}").exists():
                break
            assert time.monotonic()-start < 90
            for index,(i,port) in enumerate(list(pending)):
                endpoints[i].sendto(struct.pack("!HH",i,port),(vip,port))
                if index % 64 == 0:
                    drain(0)
            drain(.04)
            if len(pending)>20000:
                time.sleep(.2)
        if not Path(f"/tmp/devices-{epoch}").exists():
            print("HA devices",epoch,"5400 addresses × 8 local streams")
            Path(f"/tmp/devices-{epoch}").touch()
        if Path(f"/tmp/player-{epoch+1}").exists() or epoch==9:
            epoch += 1
        time.sleep(.65)

def local_services(epoch):
    for port in range(9300,9308):
        s = socket.socket(type=socket.SOCK_DGRAM)
        s.bind((vip,port))
        selector.register(s,1)
    while True:
        for key,_ in selector.select():
            s = key.fileobj
            body,addr = s.recvfrom(64)
            s.sendto(bytes([epoch])+body,addr)

def clients():
    start = time.monotonic()
    while not Path("/tmp/devices-7").exists():
        assert time.monotonic() - start < 55
        time.sleep(.1)
    tcp, udp, public = [], [], {}
    for i in range(n):
        addr = str(ipaddress.IPv4Address("10.40.0.2")+i)
        client = socket.socket()
        client.settimeout(18)
        client.bind((addr,30000))
        client.connect((dst,443))
        tcp.append(client)
        datagram = socket.socket(type=socket.SOCK_DGRAM)
        datagram.bind((addr,31000))
        selector.register(datagram,1,i)
        udp.append(datagram)
    print("HA provider split", n-(n//2 if dual else 0), n//2 if dual else 0)
    print("HA sockets",len(tcp),"TCP",n*fanout,"UDP streams")
    sequence = 0
    def check_udp():
        nonlocal sequence
        sequence += 1
        pending = set()
        def receive(timeout):
            for key,_ in selector.select(timeout):
                payload,(address,port) = key.fileobj.recvfrom(64)
                seq,client,service,translated = struct.unpack("!IIIH",payload)
                assert address == dst and client == key.data and service == port
                if seq != sequence:
                    continue
                original = public.setdefault((client,service),translated)
                assert original == translated, "Translated UDP port changed"
                pending.discard((client,service))
        def send(i,port):
            udp[i].sendto(struct.pack("!III",sequence,i,port),(dst,port))
        for port in ports:
            for i in range(n):
                pending.add((i,port))
                send(i,port)
                if i % 64 == 0:
                    receive(0)
        deadline = time.monotonic()+22
        while pending:
            if time.monotonic()>deadline:
                raise AssertionError(f"{len(pending)} UDP streams unavailable, sample {next(iter(pending))}")
            receive(.04)
            if pending and not selector.select(0):
                for i,port in list(pending)[:512]:
                    send(i,port)
                time.sleep(.002)

    def check_tcp():
        for i,c in enumerate(tcp):
            c.sendall(struct.pack("!II",sequence,i))
        for i,c in enumerate(tcp):
            assert c.recv(8, socket.MSG_WAITALL) == struct.pack("!II",sequence,i)

    def verify_isolation():
        # Source not present in the copied allowlist. Reachable UDP test service.
        with socket.socket(type=socket.SOCK_DGRAM) as blocked:
            blocked.bind(("10.40.254.254",32000))
            blocked.settimeout(.3)
            blocked.sendto(b"unauthorized",(dst,20000))
            try:
                blocked.recvfrom(64)
            except socket.timeout:
                return
            raise AssertionError("Unregistered client passed")

    term = 7
    while True:
        then = time.monotonic()
        check_udp()
        check_tcp()
        print("HA exchange",sequence,"ms",round((time.monotonic()-then)*1000))
        if term <= 9 and Path(f"/tmp/player-{term}").exists() and Path(f"/tmp/devices-{term}").exists():
            # Run a complete extra pass after the new owner answers.
            check_udp()
            check_tcp()
            verify_isolation()
            assert len(public) == n*fanout
            print("HA VERIFIED",term,"TCP",len(tcp),"UDP",len(public),"remapped",sum(v != 31000 for v in public.values()))
            term += 1
        time.sleep(.45)

if sys.argv[1]=="isp":
    isp()
elif sys.argv[1]=="devices":
    devices()
elif sys.argv[1]=="services":
    local_services(int(sys.argv[2]))
else:
    clients()

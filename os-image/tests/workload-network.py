"""Optional isolated VM test observer for the two fixed QA ports."""
import json
import socket
import subprocess
import time
import urllib.request


def check(host, tcp, udp):
    with urllib.request.urlopen("http://%s:%d/" % (host, tcp), timeout=1) as reply:
        assert json.load(reply) == {"ready": True}
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.settimeout(1)
        sock.sendto(b"ping", (host, udp))
        assert sock.recvfrom(64)[0] == b"pong"


seen = {}
while True:
    for name, port in (("qa-north", 23456), ("qa-south", 23457)):
        try:
            check("127.0.0.1", port, port)
            state = "HTTP and UDP passed"
            if seen.get(name) != state:
                subprocess.run(["docker", "run", "--pull=never", "--rm", "--network=hotel-net-lab",
                                "--user=1000", "--cap-drop=ALL", "--read-only", "--memory=64m",
                                "python:3.12-slim", "python3", "-IB", "-c",
                                "import urllib.request;assert urllib.request.urlopen('http://hotel-addon-"
                                + name + ":8088/',timeout=2).status == 200"], check=True, timeout=8)
        except Exception as exc:
            state = "inactive " + type(exc).__name__
        if seen.get(name) != state:
            print("LAB", name, state, flush=True)
            seen[name] = state
    time.sleep(.5)

"""Test only in the private service-network VM. Use synthetic reservations."""
import http.client
import json
import socket
import sys
import time


def request(host, port, source, path="/status", data=None):
    conn = http.client.HTTPConnection(host, port, timeout=1.5, source_address=(source, 0))
    try:
        conn.request("GET" if data is None else "PUT", path, json.dumps(data) if data else None,
                     {"Content-Type": "application/json"})
        res = conn.getresponse()
        assert res.status in (200, 204), res.status
        return json.loads(res.read() or b"{}")
    finally:
        conn.close()


def run():
    assert "aurora_workload_lab" in open("/proc/cmdline").read()
    if sys.argv[1] == "interface":
        with socket.create_server(("172.30.45.20", 9011)) as server:
            peer, _ = server.accept()
            with peer:
                print("FIAS peer connected")
                peer.settimeout(4)
                data = b""
                while b"\x02DR" not in data:
                    block = peer.recv(8192)
                    assert block
                    data += block
                assert b"\x02LD" in data
                peer.sendall(b"\x02GI|RN701|G#DEMO|GNExample|GFTest|\x03\x02GO|RN701|G#DEMO|\x03")
                print("PASS FIAS handshake and synthetic events sent")
        return
    staff = sys.argv[1] == "staff"
    ip, port, subnet = ("172.30.45.12", 9080, "10.10.40") if staff else ("192.0.2.1", 24055, "192.0.2")
    for attempt in range(900):
        try:
            request(ip, port, subnet+".10")
            break
        except OSError:
            time.sleep(1)
    else:
        raise AssertionError("No response")
    try:
        request(ip, port, subnet+".11")
        raise AssertionError("Forbidden source reached service")
    except OSError:
        pass
    print("PASS permitted and denied clients", sys.argv[1], port)
    if staff:
        request(ip, port, subnet+".10", "/config", dict(adapter="fias", fias=dict(
            mode="connect", host="172.30.45.20", port=9011, charset="utf-8", keepAliveSec=10)))
        for _ in range(30):
            items = request(ip, port, subnet+".10", "/events")["events"]
            if len(items) >= 2:
                break
            time.sleep(.2)
        if not items:
            print("PMS status", request(ip, port, subnet+".10"))
        assert [(e["type"], e["room"]) for e in items[-2:]] == [("checkIn","701"), ("checkOut","701")], items
        print("PASS real PMS adapter recorded room 701 check-in and checkout")


if __name__ == "__main__":
    run()

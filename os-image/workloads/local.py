"""Opt-in local controller lab. Seed an offline, immutable two-service example."""
import os
import platform
import manager

# Both endpoints return fixed responses, with no filesystem or command access.
example = """
import socketserver, threading, http.server
class Status(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = b'{"ready":true}'
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
class Ping(socketserver.BaseRequestHandler):
    def handle(self):
        data, sock = self.request
        if data == b'ping':
            sock.sendto(b'pong', self.client_address)
udp = socketserver.UDPServer(('', 8089), Ping)
threading.Thread(target=udp.serve_forever, daemon=True).start()
http.server.HTTPServer(('', 8088), Status).serve_forever()
"""

os.umask(0o077)
os.environ["LOCAL_WORKLOAD_ARCH"] = {"aarch64": "arm64", "x86_64": "amd64"}[platform.machine()]
name = "site-check"
path = manager.STORE / "templates" / (name + ".json")
if not path.exists():
    manager.save(path, dict(
        profile=dict(name=name, image=os.environ["LOCAL_IMAGE_ID"], uid=1000, memory=128, cpu=.5,
                     args=["python3", "-IB", "-c", example]),
        networks=["none", "hotel-net-lab"], bindings=["127.0.0.1"],
        services=[dict(label="Readiness HTTP", target=8088, protocol="tcp"),
                  dict(label="Heartbeat", target=8089, protocol="udp")]))
manager.main()

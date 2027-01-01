# A small "internet": web over TLS, plain HTTP and QUIC, whatever name is asked for.
import asyncio, http.server, socketserver, ssl, threading
from aioquic.asyncio import serve
from aioquic.quic.configuration import QuicConfiguration
BIG = b"x" * 3_000_000
PROGRAM = b"MZ" + b"\0" * 126 + b"PE\0\0" + b"x" * 20_000
LARGE = PROGRAM + b"y" * 30_000_000
class H(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def do_GET(self):
        body = BIG if self.path == "/big" else LARGE if self.path == "/large.exe" else PROGRAM if self.path in ("/setup.exe", "/holiday.jpg") else b"uid=0(root) gid=0(root) groups=0(root)\n" if self.path == "/id" else b"ok"
        self.send_response(200); self.send_header("content-length", str(len(body))); self.end_headers(); self.wfile.write(body)
    def log_message(self, *a): pass
class S(socketserver.ThreadingTCPServer):
    allow_reuse_address = True; daemon_threads = True; request_queue_size = 256
    def handle_error(self, *a): pass
class T(S):
    def finish_request(self, sock, addr): super().finish_request(ctx.wrap_socket(sock, server_side=True), addr)
ctx = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH); ctx.load_cert_chain("/tmp/c.pem", "/tmp/k.pem")
threading.Thread(target=S(("198.51.100.9", 80), H).serve_forever, daemon=True).start()
threading.Thread(target=T(("198.51.100.9", 443), H).serve_forever, daemon=True).start()
class Raw(socketserver.BaseRequestHandler):
    def handle(self):
        while d := self.request.recv(4096): self.request.sendall(d)
threading.Thread(target=S(("198.51.100.10", 443), Raw).serve_forever, daemon=True).start()
def stream(reader, writer):
    async def go(): await reader.read(); writer.write(b"q" * 200_000); writer.write_eof()
    asyncio.ensure_future(go())
async def main():
    c = QuicConfiguration(is_client=False, alpn_protocols=["h3"]); c.load_cert_chain("/tmp/c.pem", "/tmp/k.pem")
    await serve("198.51.100.9", 443, configuration=c, stream_handler=stream); await asyncio.Event().wait()
asyncio.run(main())

"""Offline lab transport. Only the VM runs Docker. Each message is one private manager HTTP exchange."""
import os
from pathlib import Path
import re
import secrets
import socket
import socketserver
import sys
import time

SPOOL = Path("/spool")
SOCKET = "/run/casting-workloads/control.sock"


def put(path, data):
    tmp = path.with_suffix(".tmp")
    with tmp.open("xb") as out:
        out.write(data)
    tmp.replace(path)


def read(path):
    with os.fdopen(os.open(path, os.O_NOFOLLOW | os.O_RDONLY), "rb") as stream:
        return stream.read(730000)


class Proxy(socketserver.StreamRequestHandler):
    timeout = 6

    def handle(self):
        data = bytearray()
        length = 0
        while len(data) < 4096:
            line = self.rfile.readline(4096)
            data.extend(line)
            if line.lower().startswith(b"content-length:"):
                length = int(line.split(b":")[1])
            if line == b"\r\n":
                break
            if not line:
                return
        if not 0 <= length <= 720000:
            return
        data.extend(self.rfile.read(length))
        key = secrets.token_hex(16)
        req, reply = (SPOOL / (key + suffix) for suffix in (".req", ".reply"))
        ack, grant = (SPOOL / (key + suffix) for suffix in (".ack", ".grant"))
        put(req, data)
        try:
            # A fresh challenge prevents queued mutations replaying on VM restart.
            for _ in range(400):
                if ack.exists():
                    put(grant, read(ack))
                    break
                time.sleep(.01)
            else:
                return
            for _ in range(7500):
                if reply.exists():
                    self.wfile.write(read(reply))
                    return
                time.sleep(.01)
        finally:
            req.unlink(missing_ok=True)
            ack.unlink(missing_ok=True)
            grant.unlink(missing_ok=True)
            reply.unlink(missing_ok=True)


def guest():
    while True:
        path_seen = False
        for path in SPOOL.glob("*.req"):
            path_seen = True
            if not re.fullmatch("[a-f0-9]{32}", path.stem):
                continue
            try:
                raw = read(path)
                ack, grant = path.with_suffix(".ack"), path.with_suffix(".grant")
                challenge = secrets.token_bytes(16)
                put(ack, challenge)
                for _ in range(300):
                    if grant.exists() or not path.exists():
                        break
                    time.sleep(.01)
                path.unlink(missing_ok=True)
                ack.unlink(missing_ok=True)
                if not grant.exists() or read(grant) != challenge:
                    continue
                with socket.socket(socket.AF_UNIX) as client:
                    client.settimeout(75)
                    client.connect(SOCKET)
                    client.sendall(raw)
                    with client.makefile("rb") as stream:
                        put(path.with_suffix(".reply"), stream.read(270000))
            except OSError as exc:
                print(type(exc).__name__, flush=True)
        time.sleep(.01 if path_seen else .1)


if __name__ == "__main__":
    if sys.argv[1:] == ["guest"]:
        guest()
    else:
        # Only the API and this bridge mount this volume.
        os.umask(0o077)
        Path(SOCKET).unlink(missing_ok=True)
        with socketserver.UnixStreamServer(SOCKET, Proxy) as server:
            server.serve_forever()

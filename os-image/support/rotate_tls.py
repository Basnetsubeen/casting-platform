#!/usr/bin/python3
"""Manage the support tunnel's HTTPS certificate. Private keys stay on site."""
import fcntl
import hashlib
import os
from pathlib import Path
import re
import socket
import ssl
import subprocess
import tempfile
import time

ROOT = Path("/srv/casting/commission/support")


def atomic(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, path)
    fd = os.open(path.parent, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def verify_remote(address, name, ca, digest):
    ctx = ssl.create_default_context(cafile=str(ca))
    for _ in range(10):
        try:
            with socket.create_connection(address, timeout=2) as sock:
                with ctx.wrap_socket(sock, server_hostname=name) as stream:
                    if hashlib.sha256(stream.getpeercert(binary_form=True)).digest() == digest:
                        return
        except OSError:
            pass
        time.sleep(1)
    raise RuntimeError("New certificate failed the live TLS check")


def run(*args):
    return subprocess.run(args, check=True, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          timeout=120).stdout


def rotate(root, name, address, restart, probe=verify_remote):
    src = root / "acme/live" / name
    ca = root / "issuer.pem"
    chain, key = src / "fullchain.pem", src / "privkey.pem"
    if key.stat().st_mode & 0o077:
        raise RuntimeError("Unsafe private key permissions")
    cert = root / "managed.pem"
    previous = cert.read_bytes() if cert.exists() else None
    candidate = chain.read_bytes().rstrip() + b"\n" + key.read_bytes()
    # Validate a single immutable snapshot even if another renewal is in progress.
    with tempfile.NamedTemporaryFile(dir=root) as tmp:
        tmp.write(candidate)
        tmp.flush()
        ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER).load_cert_chain(tmp.name)
        run("openssl", "verify", "-no-CApath", "-no-CAstore", "-CAfile", ca, "-untrusted", tmp.name,
            "-purpose", "sslserver", "-verify_hostname", name, tmp.name)
        run("openssl", "x509", "-in", tmp.name, "-checkend", "86400", "-noout")
        leaf = run("openssl", "x509", "-in", tmp.name, "-outform", "DER")
        # Reject older certificates during staging.
        if previous is not None and previous != candidate:
            def expiry(file):
                value = run("openssl", "x509", "-in", file, "-enddate", "-noout").decode()
                return ssl.cert_time_to_seconds(value.strip().split("=", 1)[1])
            if expiry(tmp.name) <= expiry(cert):
                raise ValueError("Replacement does not extend certificate life")
    digest = hashlib.sha256(leaf).digest()
    if previous == candidate:
        probe(address, name, ca, digest)
        return False
    atomic(cert, candidate)
    try:
        restart()
        probe(address, name, ca, digest)
    except Exception:
        if previous is None:
            cert.unlink()
        else:
            atomic(cert, previous)
        restart()
        raise
    print("Support HTTPS rotated and verified", digest.hex(), flush=True)
    return True


def main():
    os.umask(0o077)
    if ROOT.stat().st_uid != 0 or ROOT.stat().st_mode & 0o077:
        raise RuntimeError("Support directory must be root-only")
    with (ROOT / "renew.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        name = (ROOT / "tls-name").read_text().strip()
        if not re.fullmatch(r"[a-z0-9][a-z0-9.-]{1,250}[a-z0-9]", name) or ".." in name:
            raise ValueError("Expected a DNS name")
        addr = re.search(r"^Address = (10\.252\.\d+\.\d+)/32$", (ROOT/"wg-support.conf").read_text(), re.M)
        if not addr:
            raise ValueError("Missing support tunnel address")
        subprocess.run(["certbot", "renew", "--non-interactive", "--cert-name", name,
                        "--config-dir", ROOT/"acme", "--work-dir", ROOT/"work",
                        "--logs-dir", ROOT/"logs"], check=True, timeout=900)
        rotate(ROOT, name, (addr[1],443), lambda: run("systemctl", "restart", "casting-support-gui.service"))


if __name__ == "__main__":
    main()

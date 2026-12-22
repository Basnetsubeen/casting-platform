#!/usr/bin/env python3
"""Create a single-use commissioning directory in RAM and two encrypted handoffs."""
import argparse
import base64
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess
import uuid


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def save(path, data):
    with path.open("xb") as stream:
        stream.write(data if isinstance(data, bytes) else data.encode())
        stream.flush()
        os.fsync(stream.fileno())


def record(path, obj):
    save(path, json.dumps(obj, sort_keys=True) + "\n")


def private_directory(path, ram=False):
    st = path.lstat()
    check(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o077,
          "Use a private root-owned directory")
    if ram:
        fs = subprocess.check_output(["stat", "-f", "-c", "%T", str(path)], text=True)
        check(fs.strip() == "tmpfs", "Commissioning inputs must be held in tmpfs")


def verifier(password):
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=16384, r=8, p=1, dklen=64)
    return salt.hex() + ":" + digest.hex()


def operator_key(text):
    fields = text.strip().split()
    check(len(text.splitlines()) == 1 and len(fields) >= 2 and fields[0] == "ssh-ed25519",
          "Provide one dedicated Ed25519 SSH public key")
    raw = base64.b64decode(fields[1], validate=True)
    check(len(raw) == 51 and raw[:19] == b"\0\0\0\x0bssh-ed25519\0\0\0\x20" and any(raw[19:]),
          "Invalid SSH public key")
    return "ssh-ed25519 " + fields[1] + "\n", hashlib.sha256(raw).hexdigest()


def recipient(path):
    value = path.read_text().strip()
    check(re.fullmatch(r"age1[0-9a-z]{58}", value), "Expected one native age recipient")
    return value


def envelope(path, recipient, payload):
    # Never expose any credential in a command argument, log or environment.
    data = subprocess.run(["age", "-r", recipient], input=json.dumps(payload).encode(),
                          stdout=subprocess.PIPE, check=True).stdout
    check(data.startswith(b"age-encryption.org/v1\n"), "Escrow encryption failed")
    save(path, data)


def issue(site, device, work, inventory, public):
    check(os.geteuid() == 0, "Run only on the trusted Linux provisioning host")
    for name in (site, device):
        check(re.fullmatch(r"[a-z0-9][a-z0-9-]{0,47}", name), "Use a canonical lowercase site and device ID")
    private_directory(work, ram=True)
    private_directory(inventory)
    check(not any(work.iterdir()), "Use an empty working directory")
    check(work.resolve() not in inventory.resolve().parents and inventory.resolve() not in work.resolve().parents
          and work.resolve() != inventory.resolve(), "Keep escrow separate from the temporary work area")
    recovery, admin = (recipient(public / (name + ".pub")) for name in ("recovery", "admin"))
    check(admin != recovery, "Administrative and recovery recipients must be distinct")
    ssh, fingerprint = operator_key((public / "operator.pub").read_text())
    # Reserve before generation. On interruption the operator must reconcile
    # the reservation explicitly. Never silently regenerate or replace a site.
    destination = inventory / device
    destination.mkdir(mode=0o700)
    meta = dict(site=site, device=device, issuance=str(uuid.uuid4()), ssh_sha256=fingerprint,
                created=datetime.now(timezone.utc).isoformat())
    record(destination / "reservation.json", meta)
    disk = secrets.token_hex(32)
    maintenance = secrets.token_urlsafe(30)
    password = secrets.token_urlsafe(30)
    db = secrets.token_hex(32)
    settings = dict(POSTGRES_USER="casting", POSTGRES_DB="casting_platform", POSTGRES_PASSWORD=db,
                    DATABASE_URL=f"postgresql://casting:{db}@db:5432/casting_platform",
                    JWT_SECRET=secrets.token_hex(48), PROXY_SHARED_SECRET=secrets.token_hex(48),
                    ADMIN_USERNAME="admin", ADMIN_SCRYPT=verifier(password), FLEET_TLS_MODE="require")
    tls = work / "console"
    tls.mkdir(mode=0o700)
    subprocess.run(["openssl", "req", "-new", "-x509", "-nodes", "-newkey", "ec",
                    "-pkeyopt", "ec_paramgen_curve:prime256v1", "-days", "365",
                    "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
                    "-addext", "basicConstraints=critical,CA:FALSE",
                    "-addext", "extendedKeyUsage=serverAuth",
                    "-out", str(tls / "fullchain.pem"), "-keyout", str(tls / "key.pem")], check=True)
    cert = (tls / "fullchain.pem").read_bytes()
    save(tls / "ca.pem", cert)
    meta["console_pem_sha256"] = hashlib.sha256(cert).hexdigest()
    save(destination / "console.pem", cert)
    envelope(destination / "recovery.age", recovery, dict(meta, disk=disk, maintenance=maintenance))
    envelope(destination / "admin.age", admin, dict(meta, username="admin", password=password))
    save(work / "offline.key", disk)
    save(work / "platform.env", "".join(f"{k}={v}\n" for k, v in settings.items()))
    save(work / "authorized_keys", ssh)
    save(work / "recovery.scrypt", verifier(maintenance) + "\n")
    record(work / "site.json", meta)
    record(destination / "issued.json", meta)


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    for field in ("site", "device", "work", "inventory", "public"):
        parser.add_argument(field, type=str if field in ("site", "device") else Path)
    try:
        issue(**vars(parser.parse_args()))
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        parser.exit(1, f"Commissioning failed. Inspect the reservation. {exc}\n")

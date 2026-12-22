#!/usr/bin/env python3
"""Validate one decrypted age handoff on its custodian's host without printing secrets."""
import argparse
import json
from pathlib import Path
import re
import sys


def validate(record, role, site, device, data):
    fields = {"site", "device", "issuance", "created", "ssh_sha256", "console_pem_sha256"}
    if (not isinstance(record, dict) or set(record) != fields or
            not all(isinstance(value, str) and value for value in record.values()) or
            record["site"] != site or record["device"] != device):
        return False
    if not isinstance(data, dict) or any(data.get(k) != v for k, v in record.items()):
        return False
    token = r"[a-zA-Z0-9_-]{40}"
    expected = {"username": "admin", "password": token} if role == "admin" else {
        "disk": r"[0-9a-f]{64}", "maintenance": token}
    return set(data) == fields | set(expected) and all(
        isinstance(data[k], str) and re.fullmatch(pattern, data[k]) for k, pattern in expected.items())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role", choices=["admin", "recovery"])
    parser.add_argument("site")
    parser.add_argument("device")
    parser.add_argument("site_record", type=Path)
    args = parser.parse_args()
    if sys.stdin.isatty():
        parser.error("Pipe one handoff from age on the custodian host")
    try:
        record = json.loads(args.site_record.read_bytes())
        raw = sys.stdin.buffer.read(8193)
        ok = len(raw) <= 8192 and validate(record, args.role, args.site, args.device, json.loads(raw))
    except (ValueError, OSError, RecursionError):
        ok = False
    if not ok:
        parser.exit(1, "Handoff rejected. Check the role and authenticated device record.\n")
    print("Handoff matches the device record.")


if __name__ == "__main__":
    main()

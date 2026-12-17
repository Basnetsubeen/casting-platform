#!/usr/bin/env python3
"""Interrupt three boots on a disposable overlay. Serial factory profile only."""
import argparse
import getpass
import os
import selectors
import shutil
import socket
import subprocess
import tempfile
import time
from pathlib import Path


def check_image(value):
    path = Path(value).resolve(strict=True)
    if not path.is_file() or "," in str(path):
        raise argparse.ArgumentTypeError("Only regular image files without commas are accepted")
    return path


def verify(vm, monitor, action, secret):
    pending = b""
    selector = selectors.DefaultSelector()
    selector.register(vm.stdout, selectors.EVENT_READ)

    def until(marker, seconds=360):
        nonlocal pending
        end = time.monotonic() + seconds
        while marker.encode() not in pending:
            if not selector.select(max(0, end-time.monotonic())):
                raise RuntimeError("Timed out waiting for " + marker)
            block = os.read(vm.stdout.fileno(), 16384)
            if not block:
                raise RuntimeError("QEMU exited before " + marker)
            pending += block
            if b"ERROR    Repair" in pending and b"Selection >" in pending:
                raise RuntimeError("Repair error " + repr(pending[-1200:]))
            if any(fault in pending for fault in (b"UEFI Interactive Shell", b"Traceback (most recent call last)",
                                                  b"DENIED   Console")):
                raise RuntimeError("Unexpected console state " + repr(pending[-500:]))
            print(block.decode(errors="replace"), end="", flush=True)
        pending = pending.split(marker.encode(), 1)[1]

    def send(text):
        vm.stdin.write(text.encode() + b"\r")
        vm.stdin.flush()

    for count in range(1, 4):
        until(f"Casting boot attempt {count} slot A")
        # GRUB has persisted the attempt. Interrupt before Linux can mark it healthy.
        time.sleep(0.4)
        with socket.socket(socket.AF_UNIX) as console:
            console.connect(str(monitor))
            console.recv(4096)
            console.sendall(b"system_reset\n")
            time.sleep(0.3)
    until("Starting appliance recovery")
    until("Preparing Automatic Repair")
    until("Diagnosing System")
    if action == "repair":
        until("REPAIRED")
        until("retry slot A once")
        until("Casting boot attempt 1 slot A")
        return
    until("dpkg audit and apt-get check")
    until("operator review required")
    until("APPLIANCE RECOVERY")
    until("Selection > ")
    if action == "menu":
        return
    send("3" if action == "restore" else "4")
    until("Maintenance passphrase ")
    send(secret)
    if action == "restore":
        until("Type YES to proceed")
        send("YES")
        until("Casting boot attempt 1 slot B")
        until("root=PARTLABEL=casting-root-b")
    else:
        until("One boot only")
        send({"minimal": "1", "network": "2", "command": "3", "debug": "4"}[action])
        if action == "debug":
            until("Additional modules")
            send("test_example")
            until("vboxdrv,test_example")
        until("casting.safe=" + action)
        until("SAFE MODE")
        until(action.upper())
        until("systemd-networkd — " + ("active" if action == "network" else "inactive"))
        for unit in ("docker", "casting-platform", "boot-healthy"):
            until(unit + " — inactive")
        if action == "command":
            until("Maintenance passphrase ")
            send(secret)
            until("[SAFE MODE]")
            send("id -u")
            until("0\r\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("image", "code", "vars"):
        parser.add_argument(name, type=check_image)
    parser.add_argument("--action", choices=("menu", "repair", "restore", "minimal", "network", "debug", "command"),
                        default="menu")
    args = parser.parse_args()
    password = getpass.getpass("Disposable test credential ") if args.action not in ("menu", "repair") else None
    with tempfile.TemporaryDirectory() as tmp:
        nvram = shutil.copyfile(args.vars, Path(tmp)/"vars.fd")
        monitor = Path(tmp)/"monitor"
        vm = subprocess.Popen([
            "qemu-system-x86_64", "-machine", "q35", "-accel", "tcg,tb-size=64", "-cpu", "max",
            "-m", "1536", "-smp", "2", "-display", "none", "-nic", "none", "-serial", "stdio",
            "-monitor", f"unix:{monitor},server=on,wait=off",
            "-drive", f"if=pflash,format=raw,readonly=on,file={args.code}",
            "-drive", f"if=pflash,format=raw,file={nvram}",
            "-drive", f"if=none,id=appliance,format=raw,snapshot=on,file={args.image}",
            "-device", "virtio-blk-pci,drive=appliance,bootindex=1"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        try:
            verify(vm, monitor, args.action, password)
            print("\nPASS   three interrupted boots, automatic diagnosis and " + args.action)
        finally:
            vm.terminate()
            vm.wait(timeout=30)


if __name__ == "__main__":
    main()

"""Start two offline snapshot VMs in a networkless QA container. See SITE_CONTINUITY.md."""
import selectors
import subprocess
import time
from pathlib import Path

# Docker Desktop creates dormant tunnel devices even in --network none.
if any(p.is_dir() and p.name != "lo" and int((p / "flags").read_text(), 16) & 1 for p in Path("/sys/class/net").iterdir()):
    raise SystemExit("Run only inside an isolated container with networking disabled")
selector = selectors.DefaultSelector()
guests = {}
buffers = {}


def start(role, index):
    cmd = ["qemu-system-x86_64", "-accel", "tcg,thread=multi", "-cpu", "max", "-machine", "q35",
           "-m", "1152", "-smp", "2", "-display", "none", "-monitor", "none", "-serial", "stdio",
           "-no-reboot", "-kernel", "kernel", "-initrd", "initrd",
           "-append", "root=/dev/vda rw console=ttyS0 quiet init=/bin/bash panic=3 net.ifnames=0 aurora_flow_fixture=1",
           "-drive", "file=/base.ext4,if=virtio,format=raw,snapshot=on",
           "-drive", "file=inputs.tar,format=raw,if=virtio,readonly=on"]
    for nic in range(3):
        local, peer = [f"127.0.0.1:{26000 + 10 * side + nic}" for side in (index, 1-index)]
        cmd += ["-netdev", f"socket,id=n{nic},udp={peer},localaddr={local}",
                "-device", f"virtio-net-pci,netdev=n{nic},mac=52:54:00:00:0{index}:0{nic}"]
    vm = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    guests[role] = vm
    buffers[role] = b""
    selector.register(vm.stdout, selectors.EVENT_READ, role)


def send(role, text):
    channel = guests[role].stdin
    channel.write(text.encode() + b"\n")
    channel.flush()


def wait_for(role, marker):
    deadline = time.monotonic() + 200
    while time.monotonic() < deadline:
        for key, _ in selector.select(1):
            who = key.data
            block = key.fileobj.read1(4096)
            if not block:
                raise RuntimeError(who + " exited")
            print(block.decode(errors="replace"), end="", flush=True)
            buffers[who] = (buffers[who]+block)[-4000:]
            if b"\nDRILL_FAILED" in buffers[who]:
                raise RuntimeError(who + " failed")
            if who == role and marker in buffers[who]:
                return
    raise RuntimeError("Timeout waiting for " + role)


try:
    start("active", 0)
    start("spare", 1)
    for role in guests:
        if b"# " not in buffers[role]:
            wait_for(role, b"# ")
        send(role, "export PATH=/usr/local/sbin:/usr/sbin:/usr/bin:/bin:/sbin; mkdir -p /tmp/qa; cd /tmp/qa; "
                   f"tar xf /dev/vdb && bash check.sh {role} && echo DRILL_PASSED || echo DRILL_FAILED")
        wait_for(role, b"\nACTIVE_GATEWAY" if role == "active" else b"\nCOPY_RECEIVED")
    active = guests["active"]
    selector.unregister(active.stdout)
    active.kill()
    active.wait()
    print("Primary VM stopped", flush=True)
    send("spare", "PRIMARY_DOWN")
    wait_for("spare", b"\nDRILL_PASSED")
finally:
    for vm in guests.values():
        if vm.poll() is None:
            vm.kill()
        vm.wait()
    selector.close()

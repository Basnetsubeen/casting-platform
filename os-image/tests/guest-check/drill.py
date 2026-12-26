"""In-guest part of qualify.py. The only uplink is a local network namespace."""
import os
from pathlib import Path
import runpy
import signal
import subprocess
import time

if "aurora_guest_drill=1" not in Path("/proc/cmdline").read_text().split() or not __debug__:
    raise SystemExit("Only for the isolated guest network fixture with assertions enabled")

time.sleep(2)
os.environ["SSL_CERT_FILE"] = "/run/guest-drill.crt"
monitor = "candidate" if Path("candidate").exists() else "/usr/local/sbin/hotel-guest-check"
print("Testing", monitor)
guest = runpy.run_path(monitor)
nets = guest["plan"]()
assert [n["id"] for n in nets] == ["port2", "vlan50"]
schedule = guest["Schedule"]()
schedule.delays = (0,)  # Timing covered separately by test_guest_check.py
memory = guest["Memory"]("history.json")


def phase(why, expected):
    calls = []

    def visit(net):
        calls.append(net["id"])
        return guest["test"](net, wait=lambda _: None)

    rows = schedule.measure(nets, why, memory, visit)["networks"]
    print(why, calls, [(n["id"], n["state"], n["say"]) for n in rows])
    assert [n["state"] for n in rows] == expected, rows
    assert "hotelcheck0" not in os.listdir("/sys/class/net")
    assert "hotelgw_guest_check" not in subprocess.check_output(["nft", "list", "tables"], text=True)
    return calls, rows


healthy = ["ok", "ok"]
phase("start", healthy)
os.environ["SSL_CERT_FILE"] = "/dev/null"
_, before = phase("asked", ["ok", "failed"])
assert any(c["id"] == "internet" and c["ok"] is False for c in before[1]["checks"])
os.environ["SSL_CERT_FILE"] = "/run/guest-drill.crt"
called, after = phase("retry", healthy)
assert called == ["vlan50"] and after[0] == before[0] and after[1]["recoveredAt"]

os.kill(int(Path("/tmp/apps.pid").read_text()), signal.SIGTERM)
time.sleep(.5)
_, before = phase("asked", ["failed", "ok"])
assert any(c["id"] == "page" and c["ok"] is False for c in before[0]["checks"])
apps = subprocess.Popen(["ip", "netns", "exec", "apps", "python3", "/serve.py", "page", "3000", "5173"])
time.sleep(2)
called, after = phase("retry", healthy)
assert called == ["port2"] and after[1] == before[1] and after[0]["recoveredAt"]
subprocess.run(["ip", "link", "set", "port1", "down"], check=True)
_, offline = phase("asked", ["skipped", "skipped"])
assert any(c["id"] == "closed" and c["ok"] is None for c in offline[0]["checks"])

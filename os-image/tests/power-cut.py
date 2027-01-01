"""Runs inside the disposable emulator machine only. qemu-test.sh cuts its power between "save" and "check"."""
import copy
import json
import re
import subprocess
import sys
import time
from pathlib import Path
from urllib.request import Request, urlopen

MARKER = {"hotspot": {"portalTitle": "Power cut check"}}
POLICY = {"networks": {"port2": {"mode": "block", "apps": ["netflix"], "sites": []}}}
PLAN = Path("/etc/network-config-service/ports.json")


def call(socket, route, body=None, method="POST"):
    args = ["curl", "-sS", "--fail-with-body", "--max-time", "120", "--unix-socket", "/run/" + socket, "http://localhost/" + route]
    if body is not None:
        args += ["-X", method, "-H", "Content-Type: application/json", "-d", json.dumps(body)]
    done = subprocess.run(args, text=True, capture_output=True)
    if done.returncode:
        raise OSError(f"{route}: {done.stdout}{done.stderr}")
    return json.loads(done.stdout)


def gateway(action=None, **more):
    return call("network-config-service/network-config.sock", "gateway", action and {"action": action, "actor": "power-test", **more})


def security(policy=None):
    return call("security-service/security.sock", "policy" if policy else "status", policy, "PUT")


def api():
    env = dict(line.split("=", 1) for line in Path("/opt/casting-platform/.env").read_text().splitlines() if "=" in line and not line.startswith("#"))
    headers = {"Content-Type": "application/json"}

    def ask(method, route, body=None):
        data = None if body is None else json.dumps(body).encode()
        with urlopen(Request("http://127.0.0.1:4000/api/" + route, data, headers if data else {k: v for k, v in headers.items() if k != "Content-Type"}, method=method), timeout=60) as answer:
            return json.load(answer)

    headers["Authorization"] = "Bearer " + ask("POST", "auth/login", {"username": env.get("ADMIN_USERNAME", "admin"), "password": env["ADMIN_PASSWORD"]})["token"]
    return ask


def until(what, look, seconds=420):
    """The services start one after another, so give each its time and name the one that never came."""
    last, end = None, time.time() + seconds
    while time.time() < end:
        try:
            last = look()
            if last:
                return last
        except (OSError, ValueError, KeyError) as error:
            last = error
        time.sleep(3)
    raise SystemExit(f"{what} never came. Last answer: {last}")


def change(port):
    """Applies a firewall rule and returns the state that waits for a confirmation."""
    state = until("The network service", lambda: (s := gateway()) and not s["pending"] and s)
    plan = copy.deepcopy(state["config"])
    plan["rules"] = [{"action": "drop", "protocol": "tcp", "port": port, "from": "port2", "to": "port1"}]
    state = gateway("apply", base=state["base"], plan=plan)
    assert state["pending"] and state["config"]["rules"] == plan["rules"], state
    return state


def save():
    ask = until("The hotel API", api)
    security(POLICY)
    state = change(9001)
    ask("PUT", "admin/site-config", MARKER)
    # The last thing before the power goes.
    assert not gateway("confirm", base=state["base"], changeId=state["pending"]["id"])["pending"]
    print("saved", flush=True)


def trial():
    change(9002)
    print("waiting", flush=True)


def check():
    state = until("The network service", lambda: (s := gateway()) and not s["pending"] and s)
    assert [r["port"] for r in state["config"]["rules"]] == [9001], state["config"]["rules"]
    rules = subprocess.check_output(["nft", "list", "ruleset"], text=True)
    # The kernel prints its counters between the port and the action.
    assert re.search(r"tcp dport 9001 counter .*drop", rules), "The saved rule is not in the firewall: " + "; ".join(line.strip() for line in rules.splitlines() if "policy" in line)
    assert "tcp dport 9002" not in rules and "hotelgw_switch" not in rules, "The firewall still holds the change nobody confirmed"
    print("network", flush=True)
    status = until("Security", lambda: (s := security()) and s["state"] == "running" and not s["applying"] and s)
    assert status["policy"]["networks"]["port2"] == {**status["policy"]["networks"]["port2"], **POLICY["networks"]["port2"]}, status["policy"]
    print("security", flush=True)
    assert until("The hotel API", api)("GET", "admin/site-config")["payload"] == MARKER
    print("database", flush=True)
    damaged = [str(p) for d in ("etc", "var/lib") for p in Path("/", d).glob("*/*.damaged")]
    assert not damaged, damaged
    print("whole", flush=True)


def emptied():
    """After a factory reset nothing of the hotel is left."""
    assert until("The hotel API", api, 900)("GET", "admin/site-config")["payload"] != MARKER
    state = until("The network service", lambda: (s := gateway()) and not s["pending"] and s)
    assert 9001 not in [r["port"] for r in state["config"]["rules"]], state["config"]["rules"]
    print("empty", flush=True)


def damage():
    """A failing disk can empty the newest file."""
    PLAN.write_text("")
    subprocess.check_call(["systemctl", "restart", "network-config-service"])
    state = until("The network service", lambda: gateway(), 90)
    assert [r["port"] for r in state["config"]["rules"]] == [9001] and PLAN.stat().st_size > 100
    # Kept for whoever looks into it. The next check would take it for new damage.
    Path(str(PLAN) + ".damaged").unlink()
    print("repaired", flush=True)


assert "QEMU" in Path("/sys/class/dmi/id/sys_vendor").read_text(), "Only for the emulator machine"
{"save": save, "trial": trial, "check": check, "emptied": emptied, "damage": damage}[sys.argv[1]]()

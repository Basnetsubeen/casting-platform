#!/usr/bin/python3
"""Root-only profile approval, bounded lifecycle API on a private Unix socket."""
import argparse
import fcntl
import hashlib
import json
import os
import re
import socketserver
import subprocess
import sys
import tempfile
from http.server import BaseHTTPRequestHandler
from pathlib import Path

STORE = Path("/srv/casting/workloads")
SOCKET = Path("/run/casting-workloads/control.sock")
NAME = r"[a-z][a-z0-9-]{0,39}"
LABEL = "io.casting.appliance.profile"
PREFIX = "hotel-addon-"
ACTIONS = ("deploy", "start", "stop", "restart", "remove")


def require(valid, message):
    if not valid:
        raise ValueError(message)


def docker(*args):
    return subprocess.run(["/usr/bin/docker", *args], capture_output=True, text=True,
                          check=True, timeout=60, env={"PATH": "/usr/bin:/bin", "HOME": "/root"}).stdout.strip()


def validate(p):
    require(isinstance(p, dict) and {"name", "image", "uid", "memory", "cpu"} <= p.keys()
            and p.keys() <= {"name", "image", "uid", "memory", "cpu", "args", "network", "data", "env"},
            "Expected name, image, uid, memory and cpu, optionally args, network, data and env")
    require(re.fullmatch(NAME, p["name"]), "Invalid name")
    require(re.fullmatch("sha256:[0-9a-f]{64}", p["image"]), "Use the full local Docker image ID")
    require(type(p["uid"]) is int and 1 <= p["uid"] <= 65535, "Choose a non-root UID")
    require(type(p["memory"]) is int and 32 <= p["memory"] <= 32768, "Memory must be 32–32768 MiB")
    require(type(p["cpu"]) in (float, int) and .1 <= p["cpu"] <= 16, "CPU must be 0.1–16")
    require(re.fullmatch("none|hotel-net-" + NAME, p.get("network", "none")), "Choose an approved service network")
    if "data" in p:
        require(re.fullmatch(r"/(?:data|var/lib|app/data)(?:/[a-zA-Z0-9_-]+)*", p["data"]), "Invalid volume path")
    args, env = p.get("args", []), p.get("env", {})
    require(isinstance(args, list) and len(args) <= 64 and isinstance(env, dict) and len(env) <= 64,
            "Invalid arguments or environment")
    require(all(re.fullmatch("[A-Za-z_][A-Za-z0-9_]*", k) for k in env), "Invalid environment key")
    require(all(isinstance(s, str) and len(s) <= 4096 and "\0" not in s for s in args + list(env.values())),
            "Invalid argument or environment value")
    return p


def profiles():
    items = {}
    for f in sorted(STORE.glob("*.json")):
        p = validate(json.loads(f.read_bytes()))
        require(f.stem == p["name"], "Profile filename mismatch")
        items[f.stem] = p
    require(len(items) <= 64, "Too many profiles")
    return items


def identity(p):
    return hashlib.sha256(json.dumps(p, sort_keys=True).encode()).hexdigest()


def inventory(items):
    if not items:
        return {}
    ids = docker("ps", "-aq", "--no-trunc", "--filter", "name=^/" + PREFIX).splitlines()
    if not ids:
        return {}
    require(len(ids) <= 128, "Check container inventory")
    found = {}
    for info in json.loads(docker("container", "inspect", *ids)):
        name = info["Name"].removeprefix("/" + PREFIX)
        if name not in items:
            continue
        p = items[name]
        owned = (info["Config"].get("Labels") or {}).get(LABEL) == identity(p) and info["Image"] == p["image"]
        state = info["State"]
        found[name] = (info["Id"], state["Status"] if owned else "blocked",
                       state.get("Health", {}).get("Status", "none"))
    return found


def summary(items, found):
    rows = []
    for name, p in items.items():
        _, state, health = found.get(name, ("", "approved", "none"))
        rows.append(dict(name=name, state=state, health=health, image=p["image"], cpu=p["cpu"],
                         network=p.get("network", "none"), memory=p["memory"], persistent="data" in p))
    return rows


def check_image(p):
    info, = json.loads(docker("image", "inspect", p["image"]))
    require((info["Id"], info["Os"], info["Architecture"]) == (p["image"], "linux", "amd64"),
            "Load the approved Linux AMD64 image first")
    volumes = set(info["Config"].get("Volumes") or {})
    require(volumes <= {p.get("data")}, "Undeclared image volumes")
    net = p.get("network", "none")
    if net != "none":
        network, = json.loads(docker("network", "inspect", net))
        require(network["Driver"] in ("ipvlan", "macvlan", "bridge") and
                (network.get("Labels") or {}).get("io.casting.appliance.network") == "approved" and
                (network["Driver"] != "bridge" or network["Internal"]), "Network not approved")


def create_args(p):
    name = PREFIX + p["name"]
    uid = str(p["uid"])
    args = ["create", "--pull=never", "--name", name, "--label", LABEL + "=" + identity(p),
            "--read-only", "--user", uid + ":" + uid, "--cap-drop=ALL", "--security-opt=no-new-privileges",
            "--init", "--restart=unless-stopped", "--pids-limit=128", "--memory", str(p["memory"]) + "m",
            "--memory-swap", str(p["memory"]) + "m", "--cpus", str(p["cpu"]),
            "--network", p.get("network", "none"), "--tmpfs", "/tmp:rw,nosuid,nodev,size=32m,mode=1777",
            "--log-driver=json-file", "--log-opt=max-size=5m", "--log-opt=max-file=3"]
    if "data" in p:
        args.extend(["--mount", "type=volume,source=" + name + "-data,target=" + p["data"]])
    for key, value in p.get("env", {}).items():
        args.extend(["--env", key + "=" + value])
    return args + [p["image"]] + p.get("args", [])


def apply(items, found, name, action):
    require(name in items and action in ACTIONS, "Unapproved operation")
    p = items[name]
    cid, state, _ = found.get(name, ("", "approved", "none"))
    allowed = {"deploy": ("approved",), "start": ("created", "exited"), "remove": ("created", "exited"),
               "stop": ("running", "restarting"), "restart": ("running", "restarting")}
    require(state in allowed[action], "Refresh the workload state before retrying")
    if action == "deploy":
        check_image(p)
        cid = docker(*create_args(p))
        require(re.fullmatch("[0-9a-f]{64}", cid), "Invalid container ID")
        docker("start", cid)
    elif action == "remove":
        docker("rm", cid)  # Preserve data. Never force removal of a running container.
    else:
        docker(action, cid)


def manage(action="list", name=None, profile=None):
    with (STORE / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        items = profiles()
        found = inventory(items)
        if action == "approve":
            require(name not in items and len(items) < 64, "Revoke the old profile first or free a slot")
            check_image(profile)
            # Reserve at least half of the host's advertised RAM for the hotel stack.
            total = int(Path("/proc/meminfo").read_text().splitlines()[0].split()[1]) // 1024
            require(sum(p["memory"] for p in items.values()) + profile["memory"] <= total // 2,
                    "Approved workload memory exceeds half of host RAM")
            with tempfile.NamedTemporaryFile(dir=STORE, delete=False) as temp:
                temp.write(json.dumps(profile).encode())
                temp.flush()
                os.fsync(temp.fileno())
            os.replace(temp.name, STORE / (name + ".json"))
        elif action == "revoke":
            require(name in items and name not in found, "Stop and remove the container before revocation")
            (STORE / (name + ".json")).unlink()
        elif action != "list":
            apply(items, found, name, action)
        else:
            return summary(items, found)
        print("applied", action, name, file=sys.stderr, flush=True)
        items = profiles()
        return summary(items, inventory(items))


class Control(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def handle_request(self):
        match = re.fullmatch("/(" + NAME + ")/(" + "|".join(ACTIONS) + ")", self.path)
        if self.headers.get("Content-Length", "0") != "0" or self.headers.get("Transfer-Encoding"):
            return self.send_error(400)
        if self.command == "GET" and self.path == "/":
            args = ()
        elif self.command == "POST" and match:
            args = (match[2], match[1])
        else:
            return self.send_error(404)
        try:
            payload = json.dumps(manage(*args)).encode()
        except Exception as exc:
            print("request failed", args, type(exc).__name__, file=sys.stderr, flush=True)
            return self.send_error(409)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    do_GET = do_POST = handle_request
    timeout = 5


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["serve", "approve", "revoke", "list", *ACTIONS])
    parser.add_argument("value", nargs="?")
    args = parser.parse_args()
    require(os.getuid() == 0, "Run on the appliance as root")
    os.umask(0o077)
    STORE.mkdir(mode=0o700, exist_ok=True)
    if args.action == "serve":
        SOCKET.unlink(missing_ok=True)
        with socketserver.UnixStreamServer(str(SOCKET), Control) as service:
            service.serve_forever()
    elif args.action == "approve":
        require(args.value and Path(args.value).stat().st_size <= 65536, "Supply a bounded JSON file")
        p = validate(json.loads(Path(args.value).read_bytes()))
        print(json.dumps(manage("approve", p["name"], p), indent=2))
    else:
        print(json.dumps(manage(args.action, args.value), indent=2))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, TypeError, KeyError, OSError, subprocess.SubprocessError) as error:
        sys.exit(str(error) if isinstance(error, ValueError) else "Workload operation failed: " + type(error).__name__)

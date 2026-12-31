#!/usr/bin/python3
"""Root-only profile approval, bounded lifecycle API on a private Unix socket."""
import argparse
import fcntl
import hashlib
import ipaddress
import json
import os
import re
from image_review import handle, zones, authorize, check_policy
import socketserver
import threading
import image_monitor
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



NET = r"hotel-net-" + NAME


def port(value):
    return type(value) is int and 1 <= value <= 65535


def validate_network(p):
    net = p.get("network", "none")
    require(isinstance(p.get("ip", ""), str), "Invalid IP address")
    if p.get("ip"):
        require(net != "none" and str(ipaddress.IPv4Address(p["ip"])) == p["ip"], "Invalid network address")
    used = set()
    forwards = p.get("forwards", [])
    require(isinstance(forwards, list) and len(forwards) <= 16, "Too many forwards")
    for f in forwards:
        require(isinstance(f, dict) and isinstance(f.get("bind"), str) and net != "none" and set(f) == {"bind", "host", "target", "protocol"} and
                port(f["host"]) and 20000 <= f["host"] <= 29999 and port(f["target"]) and
                f["protocol"] in ("tcp", "udp"), "Invalid forwarding rule")
        addr = ipaddress.IPv4Address(f["bind"])
        require(str(addr) == f["bind"] and (addr == ipaddress.IPv4Address("127.0.0.1") or
                any(addr in ipaddress.ip_network(block) for block in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))),
                "Use loopback or a private service interface")
        key = (f["protocol"], f["host"])
        require(key not in used, "Duplicate host port")
        used.add(key)


def catalog():
    result = {}
    for path in sorted((STORE / "templates").glob("*.json")):
        require(path.stat().st_size <= 65536, "Template exceeds 64 KiB")
        policy = json.loads(path.read_bytes())
        require(set(policy) == {"profile", "networks", "bindings", "services"}, "Invalid template")
        p = validate(policy["profile"])
        require(path.stem == p["name"] and not {"network", "ip", "forwards"} & p.keys(), "Invalid base profile")
        networks = policy["networks"]
        require(isinstance(networks, list) and 1 <= len(networks) <= 12 and
                all(re.fullmatch("none|" + NET, n) for n in networks), "Invalid network choices")
        require(isinstance(policy["bindings"], list) and len(policy["bindings"]) <= 8 and
                isinstance(policy["services"], list) and len(policy["services"]) <= 16, "Invalid endpoint count")
        for svc in policy["services"]:
            require(set(svc) == {"label", "target", "protocol"} and
                    re.fullmatch(r"[A-Za-z0-9 ._-]{1,40}", svc["label"]) and port(svc["target"]) and
                    svc["protocol"] in ("tcp", "udp"), "Invalid service")
        for bind in policy["bindings"]:
            validate_network(dict(network="bridge", forwards=[dict(bind=bind, host=20000, target=80, protocol="tcp")]))
        result[path.stem] = policy
    require(len(result) <= 64, "Too many templates")
    return result


def instantiate(spec):
    require(isinstance(spec, dict) and set(spec) == {"name", "template", "revision", "memory", "cpu",
            "network", "ip", "forwards"}, "Invalid creation request")
    policy = catalog().get(spec["template"])
    require(policy and identity(policy) == spec["revision"], "Template changed. Refresh before creating.")
    base = policy["profile"]
    p = validate({**base, **{k: spec[k] for k in ("name", "cpu", "memory", "network", "ip", "forwards")}})
    if "serviceZone" in p:
        require(p["ip"] == p["serviceZone"]["zone"]["address"].split("/")[0], "Use the reserved service IP")
    require(p["memory"] <= base["memory"] and p["cpu"] <= base["cpu"], "Resource limit exceeded")
    require(p["network"] in policy["networks"], "Network not allowed")
    for f in p["forwards"]:
        require(f["bind"] in policy["bindings"] and any(
            f["target"] == svc["target"] and f["protocol"] == svc["protocol"] for svc in policy["services"]),
            "Service or binding not approved")
    return p


def check_capacity(items, p):
    require(p["name"] not in items and len(items) < 64, "Name already reserved or no capacity")
    memory = int(Path("/proc/meminfo").read_text().splitlines()[0].split()[1]) // 1024
    require(sum(x["memory"] for x in items.values()) + p["memory"] <= memory // 2,
            "Memory budget exceeded")
    require(sum(x["cpu"] for x in items.values()) + p["cpu"] <= (os.cpu_count() or 1) / 2,
            "CPU budget exceeded")
    for other in items.values():
        require(not p.get("ip") or p["network"] != other.get("network") or p["ip"] != other.get("ip"),
                "Address reserved by another workload")
        require(not any(a["protocol"] == b["protocol"] and a["host"] == b["host"]
                        for a in p.get("forwards", []) for b in other.get("forwards", [])),
                "Host port reserved by another workload")


def save(path, data):
    path.parent.mkdir(exist_ok=True, mode=0o700)
    sync_dir(path.parent.parent)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        temp.write(json.dumps(data).encode())
        temp.flush()
        os.fsync(temp.fileno())
    os.replace(temp.name, path)
    sync_dir(path.parent)


def sync_dir(path):
    fd = os.open(path, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def validate(p):
    require(isinstance(p, dict) and {"name", "image", "uid", "memory", "cpu"} <= p.keys()
            and p.keys() <= {"name", "image", "uid", "memory", "cpu", "args", "network", "data", "env", "ip", "forwards", "serviceZone"},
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
    if "serviceZone" in p:
        authorize(p["serviceZone"]["zone"], p["serviceZone"]["rules"])
        require(not p.get("forwards"), "Use the gateway for service VLAN forwarding")
    validate_network(p)
    return p


def profiles():
    items = {}
    for f in sorted([*STORE.glob("*.json"), *(STORE / "instances").glob("*.json")]):
        p = validate(json.loads(f.read_bytes()))
        require(f.stem not in items and f.stem == p["name"], "Profile filename mismatch")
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
        net = info["NetworkSettings"].get("Networks") or {}
        ip = net.get(p.get("network"), {}).get("IPAddress", "") if owned else ""
        found[name] = (info["Id"], state["Status"] if owned else "blocked",
                       state.get("Health", {}).get("Status", "none"), ip)
    return found


def summary(items, found):
    rows = []
    for name, p in items.items():
        _, state, health, address = found.get(name, ("", "approved", "none", ""))
        rows.append(dict(name=name, state=state, health=health, image=p["image"], cpu=p["cpu"],
                         network=p.get("network", "none"), memory=p["memory"], persistent="data" in p,
                         ip=p.get("ip") or address, forwards=p.get("forwards", []),
                         serviceZone=p.get("serviceZone"),
                         managed=(STORE / "instances" / (name + ".json")).exists()))
    return rows


def check_image(p):
    info, = json.loads(docker("image", "inspect", p["image"]))
    require((info["Id"], info["Os"], info["Architecture"]) == (p["image"], "linux", os.environ.get("LOCAL_WORKLOAD_ARCH", "amd64")),
            "Load the approved Linux host image first")
    volumes = set(info["Config"].get("Volumes") or {})
    require(volumes <= {p.get("data")}, "Undeclared image volumes")
    net = p.get("network", "none")
    if net != "none":
        network, = json.loads(docker("network", "inspect", net))
        require(network["Driver"] in ("ipvlan", "macvlan", "bridge") and
                (network.get("Labels") or {}).get("io.casting.appliance.network") == "approved" and
                (network["Driver"] != "bridge" or network["Internal"] or
                 network["Labels"].get("io.casting.appliance.egress") == "approved"), "Network not approved")
        if "serviceZone" in p:
            zone = p["serviceZone"]["zone"]
            require(zones(STORE).get(zone["vlan"]) == zone and net == zone["network"] and
                    network["Driver"] in ("ipvlan", "macvlan") and
                    (network.get("Options") or {}).get("parent") == zone["device"],
                    "Service VLAN does not match the approved network")
            info = (Path("/proc/net/vlan") / zone["device"]).read_text()
            require(re.search(r"\bVID:\s*" + str(zone["vlan"]) + r"\b", info),
                    "Check the service VLAN tag")
            interface = ipaddress.IPv4Interface(zone["address"])
            require(re.search(r"Device:\s*" + re.escape(zone["device"].split(".")[0]) + r"(?:\s|$)", info) and
                    any(pool.get("Subnet") == str(interface.network) and
                        pool.get("Gateway") == str(interface.network[1]) for pool in network["IPAM"]["Config"]),
                    "Check the service VLAN trunk, subnet and gateway")
        if p.get("forwards"):
            require(network["Driver"] == "bridge" and not network["Internal"],
                    "Forwarding requires an approved publishing bridge")
        if p.get("ip"):
            addr = ipaddress.IPv4Address(p["ip"])
            require(any(addr in subnet and addr not in (subnet.network_address, subnet.broadcast_address)
                        and str(addr) != pool.get("Gateway")
                        for pool in network["IPAM"]["Config"] if pool.get("Subnet")
                        for subnet in [ipaddress.ip_network(pool["Subnet"])]), "Address outside the service subnet")


def create_args(p):
    name = PREFIX + p["name"]
    uid = str(p["uid"])
    args = ["create", "--pull=never", "--name", name, "--label", LABEL + "=" + identity(p),
            "--read-only", "--user", uid + ":" + uid, "--cap-drop=ALL", "--security-opt=no-new-privileges",
            "--init", "--restart=unless-stopped", "--pids-limit=128", "--memory", str(p["memory"]) + "m",
            "--memory-swap", str(p["memory"]) + "m", "--cpus", str(p["cpu"]),
            "--network", p.get("network", "none"), "--tmpfs", "/tmp:rw,nosuid,nodev,size=32m,mode=1777",
            "--log-driver=json-file", "--log-opt=max-size=5m", "--log-opt=max-file=3"]
    if p.get("ip"):
        args.extend(["--ip", p["ip"]])
    for f in p.get("forwards", []):
        args.extend(["--publish", "{bind}:{host}:{target}/{protocol}".format(**f)])
    if "data" in p:
        args.extend(["--mount", "type=volume,source=" + name + "-data,target=" + p["data"]])
    for key, value in p.get("env", {}).items():
        args.extend(["--env", key + "=" + value])
    return args + [p["image"]] + p.get("args", [])


def apply(items, found, name, action):
    require(name in items and action in ACTIONS, "Unapproved operation")
    p = items[name]
    cid, state, _, _ = found.get(name, ("", "approved", "none", ""))
    allowed = {"deploy": ("approved",), "start": ("created", "exited"), "remove": ("created", "exited"),
               "stop": ("running", "restarting"), "restart": ("running", "restarting")}
    require(state in allowed[action], "Refresh the workload state before retrying")
    if action in ("deploy", "start", "restart"):
        check_image(p)
        if "serviceZone" in p:
            check_policy(p["serviceZone"])
    if action == "deploy":
        image_monitor.guard(sys.modules[__name__], p["image"])
        cid = docker(*create_args(p))
        require(re.fullmatch("[0-9a-f]{64}", cid), "Invalid container ID")
        start_checked(cid, p)
    elif action == "remove":
        docker("rm", cid)  # Preserve data. Never force removal of a running container.
    elif action == "start":
        start_checked(cid, p)
    else:
        docker(action, cid)


def start_checked(cid, profile):
    docker("start", cid)
    if not profile.get("forwards"):
        return
    info, = json.loads(docker("container", "inspect", cid))
    ports = info["NetworkSettings"].get("Ports") or {}
    for f in profile["forwards"]:
        key = "{target}/{protocol}".format(**f)
        if not any(b["HostIp"] == f["bind"] and b["HostPort"] == str(f["host"])
                   for b in ports.get(key) or []):
            docker("stop", cid)
            raise ValueError("Forwarding failed, container stopped")


def manage(action="list", name=None, profile=None):
    with (STORE / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if action == "review":
            if profile.get("action") in ("connection", "attach", "detach"):
                import catalog_network
                require(profile["actor"]["id"] and profile["actor"]["id"] != "fleet-relay",
                        "Use a named property administrator")
                return catalog_network.handle(sys.modules[__name__], profile)
            if profile == {"action": "monitor"}:
                return [{k: v for k, v in row.items() if k != "error"}
                        for row in image_monitor.overview(sys.modules[__name__])]
            return handle(sys.modules[__name__], profile)
        items = profiles()
        found = inventory(items)
        if action == "templates":
            blocked = image_monitor.blocked(sys.modules[__name__])
            return [dict(name=k, revision=identity(t), blocked=t["profile"]["image"] in blocked, image=t["profile"]["image"],
                         memory=t["profile"]["memory"], cpu=t["profile"]["cpu"],
                         persistent="data" in t["profile"], serviceZone=t["profile"].get("serviceZone"), networks=t["networks"],
                         bindings=t["bindings"], services=t["services"]) for k, t in catalog().items()]
        if action in ("approve", "create"):
            if action == "create":
                profile = instantiate(profile)
                image_monitor.guard(sys.modules[__name__], profile["image"])
                name = profile["name"]
                if "data" in profile:
                    require(not docker("volume", "ls", "-q", "--filter", "name=^" + PREFIX + name + "-data$"),
                            "A retained volume needs owner review")
            check_capacity(items, profile)
            check_image(profile)
            folder = STORE if action == "approve" else STORE / "instances"
            path = folder / (name + ".json")
            # Save first. If Docker times out we can still reconcile by profile and image identity.
            save(path, profile)
            if action == "create":
                try:
                    docker(*create_args(profile))
                except subprocess.CalledProcessError:
                    if name not in inventory({name: profile}):
                        path.unlink()
                        sync_dir(folder)
                    raise
        elif action == "revoke":
            require(name in items and name not in found, "Stop and remove the container before revocation")
            path = STORE / (name + ".json")
            require(path.exists(), "Remove this managed instance instead")
            path.unlink()
            sync_dir(STORE)
        elif action != "list":
            instance = STORE / "instances" / (name + ".json")
            if not (action == "remove" and instance.exists() and name not in found):
                apply(items, found, name, action)
            if action == "remove" and instance.exists():
                instance.unlink()
                sync_dir(instance.parent)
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
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if self.headers.get("Transfer-Encoding") or not 0 <= length <= (720000 if self.path == "/review" else 4096):
                return self.send_error(400)
            if self.command == "POST" and self.path == "/review" and length:
                args = ("review", None, json.loads(self.rfile.read(length)))
            elif self.command == "POST" and self.path == "/create" and length:
                args = ("create", None, json.loads(self.rfile.read(length)))
            elif length:
                return self.send_error(400)
            elif self.command == "GET" and self.path in ("/", "/templates"):
                args = ("list" if self.path == "/" else "templates",)
            elif self.command == "POST" and match:
                args = (match[2], match[1])
            else:
                return self.send_error(404)
            payload = json.dumps(manage(*args)).encode()
            status = 200
        except Exception as exc:
            print("request failed", self.path, type(exc).__name__, file=sys.stderr, flush=True)
            # Never return subprocess output, template secrets or Docker diagnostics.
            msg = str(exc) if type(exc) is ValueError else "Check the image, address, port and container state."
            payload = json.dumps({"message": msg[:120]}).encode()
            status = 409
        self.send_response(status)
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
            threading.Thread(target=image_monitor.run, args=(sys.modules[__name__],), daemon=True).start()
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

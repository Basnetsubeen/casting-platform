#!/usr/bin/python3
"""Root-only profile approval, bounded lifecycle API on a private Unix socket."""
import argparse
import contextlib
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
import time
from http.server import BaseHTTPRequestHandler
from pathlib import Path

STORE = Path("/srv/casting/workloads")
SOCKET = Path("/run/casting-workloads/control.sock")
NAME = r"[a-z][a-z0-9-]{0,39}"
LABEL = "io.casting.appliance.profile"
PREFIX = "hotel-addon-"
PLAN = Path("/etc/network-config-service/ports.json")
CONSOLE = "console"  # The profile leaves its network to the staff console.
LINK, NET, VLAN = "apps", "hotel-apps-vlan", "io.casting.appliance.vlan"
ACTIONS = ("deploy", "start", "stop", "restart", "remove")


def require(valid, message):
    if not valid:
        raise ValueError(message)


def docker(*args):
    return subprocess.run(["/usr/bin/docker", *args], capture_output=True, text=True,
                          check=True, timeout=60, env={"PATH": "/usr/bin:/bin", "HOME": "/root"}).stdout.strip()




def port(value):
    return type(value) is int and 1 <= value <= 65535


def validate_network(p):
    net = p.get("network", "none")
    # The gateway gives the address and its policies decide who gets in, so nothing here may open another way.
    require(net != CONSOLE or not (p.get("ip") or p.get("forwards") or "serviceZone" in p), "Set the address and access of this container on the gateway")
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
                all(re.fullmatch("none|" + CONSOLE + "|hotel-net-" + NAME, n) for n in networks), "Invalid network choices")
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
    require(re.fullmatch("none|" + CONSOLE + "|hotel-net-" + NAME, p.get("network", "none")), "Choose an approved service network")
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


def places():
    """The container networks the gateway has now, by VLAN number."""
    try:
        ports = json.loads(PLAN.read_bytes())["ports"]
    except FileNotFoundError:
        return {}
    return {t["id"]: ipaddress.ip_network(t["subnet"]) for p in ports if p["portId"] == "port8"
            for t in p.get("tags") or [] if not t.get("off")}


def choice(name):
    """The network, address and switch set in the console: vlan, subnet, address, on."""
    try:
        return json.loads((STORE / (name + ".choice")).read_bytes())
    except FileNotFoundError:
        return {}


def problem(p, nets):
    if p.get("network") != CONSOLE:
        return None
    if "vlan" not in p:
        return "choose"
    if p["vlan"] not in nets:
        return "gone"
    return None if p["subnet"] == str(nets[p["vlan"]]) else "changed"


def profiles():
    items = {}
    for f in sorted([*STORE.glob("*.json"), *(STORE / "instances").glob("*.json")]):
        p = validate(json.loads(f.read_bytes()))
        require(f.stem not in items and f.stem == p["name"], "Profile filename mismatch")
        items[f.stem] = {**p, **choice(f.stem)} if p.get("network") == CONSOLE else p
    require(len(items) <= 64, "Too many profiles")
    return items


def identity(p):
    p = {k: v for k, v in p.items() if k != "on"} if isinstance(p, dict) else p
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
    rows, nets = [], places()
    for name, p in items.items():
        _, state, health, address = found.get(name, ("", "approved", "none", ""))
        rows.append(dict(name=name, state=state, health=health, image=p["image"], cpu=p["cpu"],
                         network=p.get("network", "none"), memory=p["memory"], persistent="data" in p,
                         vlan=p.get("vlan"), address=p.get("address"), problem=problem(p, nets),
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
    if net not in ("none", CONSOLE):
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


def ensure_network(vlan, subnet):
    """Docker's side of a gateway network. macvlan adds no firewall rules or address translation of its own, so
    everything a container sends passes the gateway like any other device. Private: containers can't reach each other."""
    name, net = NET + str(vlan), ipaddress.ip_network(subnet)
    if name in docker("network", "ls", "--format", "{{.Name}}").splitlines():
        info, = json.loads(docker("network", "inspect", name))
        if [c["Subnet"] for c in info["IPAM"]["Config"]] == [subnet]:
            return
        docker("network", "rm", name)
    docker("network", "create", "--driver", "macvlan", "--subnet", subnet, "--gateway", str(net[1]),
           "--opt", "parent=" + LINK + "." + str(vlan), "--opt", "macvlan_mode=private",
           "--label", "io.casting.appliance.network=approved", "--label", VLAN + "=" + str(vlan), name)


def address_on(net, taken, wanted=None):
    if wanted is None:
        # The gateway has the first address.
        free = next((str(h) for h in net.hosts() if h != net[1] and str(h) not in taken), None)
        require(free, "This network has no free address")
        return free
    try:
        ip = ipaddress.IPv4Address(wanted)
    except ValueError:
        raise ValueError("Enter an address such as " + str(net[2])) from None
    require(ip in net and ip not in (net[0], net[1], net[-1]), "Choose an address inside " + str(net) + " that the gateway doesn’t use")
    require(str(ip) not in taken, "Another container has this address")
    return str(ip)


def connect(items, found, name, wanted):
    """Puts a container on a network. Its data volume stays; the container itself is made again, as Docker needs."""
    require(name in items and items[name].get("network") == CONSOLE, "The network of this container is set in its profile")
    require(isinstance(wanted, dict) and wanted.keys() == {"vlan", "address"} and type(wanted["vlan"]) is int
            and isinstance(wanted["address"], (str, type(None))), "Choose a network")
    vlan, nets = wanted["vlan"], places()
    require(vlan in nets, "The gateway has no such container network now")
    net = nets[vlan]
    # Docker keeps one range for each VLAN, so containers still on an old range move together.
    moving = [name] + [n for n, p in items.items() if n != name and p.get("vlan") == vlan and p["subnet"] != str(net)]
    require(all(found.get(n, ("", ""))[1] != "blocked" for n in moving), "Refresh the workload state before retrying")
    taken = {p["address"] for n, p in items.items() if n not in moving and p.get("vlan") == vlan}
    new = {}
    for n in moving:
        old = items[n]
        keep = old.get("address") if old.get("vlan") == vlan and ipaddress.ip_address(old["address"]) in net else None
        keep = None if keep in taken else keep
        address = address_on(net, taken, wanted["address"] or keep if n == name else keep)
        taken.add(address)
        new[n] = dict(vlan=vlan, subnet=str(net), address=address, on=old.get("on", False))
    for n in moving:
        if n in found:
            check_image(items[n])
    for n in moving:
        if n in found:
            if found[n][1] in ("running", "restarting"):
                docker("stop", found[n][0])
            docker("rm", found[n][0])
        save(STORE / (n + ".choice"), new[n])
        items[n] = {**items[n], **new[n]}
    ensure_network(vlan, str(net))
    for n in moving:
        if n in found:
            cid = docker(*create_args(items[n]))
            if found[n][1] in ("running", "restarting"):
                docker("start", cid)
    used = {NET + str(p["vlan"]) for p in items.values() if "vlan" in p}
    for old in docker("network", "ls", "--filter", "label=" + VLAN, "--format", "{{.Name}}").splitlines():
        if old not in used:
            docker("network", "rm", old)


def repair(wait=20):
    """Docker can start before the gateway's networks after a power cut. It then gives up on the containers and forgets
    their network. Tried once at each start of this service."""
    with locked():
        items = profiles()
        nets, down = places(), {}
        found = inventory(items)
        for name, p in items.items():
            # No container at all: the power went while it was being moved.
            cid, state, *_ = found.get(name, (None, "approved"))
            if p.get("on") and not problem(p, nets) and state in ("approved", "created", "exited"):
                down.setdefault(p["vlan"], []).append((name, cid))
        limit = time.monotonic() + wait
        while down and not Path("/sys/class/net", LINK).exists() and time.monotonic() < limit:
            time.sleep(.5)
        for vlan, stopped in down.items():
            try:
                try:
                    ensure_network(vlan, str(nets[vlan]))
                    for name, cid in stopped:
                        docker("start", cid or docker(*create_args(items[name])))
                except subprocess.CalledProcessError:
                    docker("network", "rm", NET + str(vlan))
                    ensure_network(vlan, str(nets[vlan]))
                    found = inventory(items)
                    for name, _ in stopped:
                        if name in found:
                            if found[name][1] == "running":
                                continue
                            docker("rm", found[name][0])
                        docker("start", docker(*create_args(items[name])))
            except (ValueError, subprocess.SubprocessError) as error:
                print("could not bring back the containers on VLAN", vlan, type(error).__name__, file=sys.stderr, flush=True)


def create_args(p):
    name = PREFIX + p["name"]
    uid = str(p["uid"])
    args = ["create", "--pull=never", "--name", name, "--label", LABEL + "=" + identity(p),
            "--read-only", "--user", uid + ":" + uid, "--cap-drop=ALL", "--security-opt=no-new-privileges",
            "--init", "--restart=unless-stopped", "--pids-limit=128", "--memory", str(p["memory"]) + "m",
            "--memory-swap", str(p["memory"]) + "m", "--cpus", str(p["cpu"]),
            *(["--network", NET + str(p["vlan"]), "--ip", p["address"], "--mac-address",
               "02:42:" + ipaddress.ip_address(p["address"]).packed.hex(":")] if "vlan" in p
              else ["--network", p.get("network", "none")]), "--tmpfs", "/tmp:rw,nosuid,nodev,size=32m,mode=1777",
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
    require(action in ("stop", "remove") or not problem(p, places()), "Choose the network again first")
    if action in ("deploy", "start", "restart"):
        check_image(p)
        if "serviceZone" in p:
            check_policy(p["serviceZone"])
    if action == "deploy":
        image_monitor.guard(sys.modules[__name__], p["image"])
        if "vlan" in p:
            ensure_network(p["vlan"], p["subnet"])
        cid = docker(*create_args(p))
        require(re.fullmatch("[0-9a-f]{64}", cid), "Invalid container ID")
        start_checked(cid, p)
    elif action == "remove":
        docker("rm", cid)  # Preserve data. Never force removal of a running container.
    elif action == "start":
        start_checked(cid, p)
    else:
        docker(action, cid)
    if "vlan" in p:
        save(STORE / (name + ".choice"), {**choice(name), "on": action not in ("stop", "remove")})


@contextlib.contextmanager
def locked():
    with (STORE / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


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
    with locked():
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
            # A container for a gateway network is made once staff have chosen that network.
            if action == "create" and profile.get("network") != CONSOLE:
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
            (STORE / (name + ".choice")).unlink(missing_ok=True)
        elif action == "network":
            connect(items, found, name, profile)
        elif action != "list":
            instance = STORE / "instances" / (name + ".json")
            if not (action == "remove" and instance.exists() and name not in found):
                apply(items, found, name, action)
            if action == "remove" and instance.exists():
                instance.unlink()
                (STORE / (name + ".choice")).unlink(missing_ok=True)
                sync_dir(instance.parent)
        else:
            return summary(items, found)
        print("applied", action, name, file=sys.stderr, flush=True)
        items = profiles()
        return summary(items, inventory(items))


class Control(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, value):
        payload = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def handle_request(self):
        match = re.fullmatch("/(" + NAME + ")/(" + "|".join(ACTIONS) + ")", self.path)
        place = re.fullmatch("/(" + NAME + ")/network", self.path) if self.command == "PUT" else None
        body = self.command == "POST" and self.path in ("/review", "/create")
        limit = 720000 if self.path == "/review" else 4096 if body else 999 if place else 0
        length = self.headers.get("Content-Length", "0")
        if self.headers.get("Transfer-Encoding") or not re.fullmatch("0|[1-9][0-9]{0,5}", length) or not bool(body or place) <= int(length) <= limit:
            return self.send_error(400)
        if self.command == "GET" and self.path in ("/", "/templates"):
            args = ("list" if self.path == "/" else "templates",)
        elif self.command == "POST" and match:
            args = (match[2], match[1])
        elif place:
            args = ("network", place[1])
        elif body:
            args = (self.path[1:], None)
        else:
            return self.send_error(404)
        try:
            rows = manage(*args, json.loads(self.rfile.read(int(length)))) if place or body else manage(*args)
        except Exception as exc:
            print("request failed", args, type(exc).__name__, file=sys.stderr, flush=True)
            # Never subprocess output, template secrets or Docker's own words.
            return self.reply(409, dict(message=(str(exc) if type(exc) is ValueError else "The change was not confirmed. Check the image, address and state of the container.")[:120]))
        self.reply(200, rows)

    do_GET = do_POST = do_PUT = handle_request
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
            try:
                repair()
            except (ValueError, OSError, subprocess.SubprocessError) as error:
                print("could not check the containers", type(error).__name__, file=sys.stderr, flush=True)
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

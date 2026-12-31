"""Offline, two-person approval for single-image docker save archives."""
import base64
import image_security as security
import image_monitor as monitor
import hashlib
import io
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import tarfile
import tempfile
import time

MIB = 1024 ** 2
LIMIT = 512 * MIB


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def zones(store):
    path = store / "network/zones.json"
    entries = json.loads(path.read_bytes()) if path.exists() else []
    result = {}
    for z in entries:
        tag, addr = z["vlan"], ipaddress.IPv4Interface(z["address"])
        check(type(tag) is int and 1 <= tag <= 4094 and tag not in result and
              re.fullmatch("port[1-6]", z["trunk"]) and re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_-]{0,9}\." + str(tag), z["device"]) and
              not re.fullmatch("port[1-6]", z["device"].split(".")[0]) and
              re.fullmatch("hotel-net-[a-z][a-z0-9-]{0,39}", z["network"]) and
              8 <= addr.network.prefixlen <= 30 and
              addr.ip not in (addr.network.network_address, addr.network.broadcast_address, addr.network[1]) and
              any(addr.network.subnet_of(ipaddress.IPv4Network(block)) for block in
                  ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")),
              "Invalid service zone")
        result[tag] = dict(vlan=tag, network=z["network"], address=str(addr), device=z["device"], trunk=z["trunk"])
    return result


def uplinks(store):
    path = store / "network/uplinks.json"
    links = json.loads(path.read_bytes()) if path.exists() else []
    check(isinstance(links, list) and len(links) <= 16, "Invalid service uplinks")
    for link in links:
        check(set(link) == {"parent","trunk","first","last","pool"} and
              re.fullmatch("[a-zA-Z][a-zA-Z0-9_-]{0,9}", link["parent"]) and
              not re.fullmatch(r"port[1-6]|lo|docker[0-9]+", link["parent"]) and
              re.fullmatch("port[1-6]", link["trunk"]) and
              1 <= link["first"] <= link["last"] <= 4094 and
              ipaddress.IPv4Network(link["pool"]).is_private, "Invalid service uplink")
    return links


def provision(manager, req, current):
    """Restrict Docker-created VLANs to the dedicated interfaces delegated by the host."""
    tag, parent = req["vlan"], req["parent"]
    addr = ipaddress.IPv4Interface(req["address"])
    check(len(current) < 64 and type(tag) is int and tag not in current, "Service VLAN unavailable")
    check(16 <= addr.network.prefixlen <= 30 and
          addr.ip not in (addr.network.network_address, addr.network.broadcast_address, addr.network[1]) and
          any(addr.network.subnet_of(ipaddress.IPv4Network(block)) for block in
              ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")), "Use a private host address with prefix (gateway is .1)")
    link = next((u for u in uplinks(manager.STORE) if parent == u["parent"] and u["first"] <= tag <= u["last"]
                 and addr.network.subnet_of(ipaddress.IPv4Network(u["pool"]))), None)
    check(link, "Outside the delegated service VLAN or address pool")
    check(all(not addr.network.overlaps(ipaddress.IPv4Interface(z["address"]).network)
              for z in current.values()), "Service subnet overlaps an existing reservation")
    network = "hotel-net-vlan" + str(tag)
    device = parent + "." + str(tag)
    check((Path("/sys/class/net") / parent).exists() and not (Path("/sys/class/net") / device).exists(),
          "Dedicated uplink unavailable or tag already in use")
    zone = dict(network=network, device=device, address=str(addr), vlan=tag, trunk=link["trunk"])
    ident = manager.docker("network", "create", "--driver", "macvlan", "--opt", "parent="+device,
                           "--label", "io.casting.appliance.network=approved",
                           "--label", "io.casting.appliance.service="+str(tag),
                           "--subnet", str(addr.network), "--gateway", str(addr.network[1]), network)
    check(re.fullmatch("[a-f0-9]{64}", ident), "Network creation unconfirmed")
    path = manager.STORE / "network/zones.json"
    try:
        check((Path("/proc/net/vlan") / device).is_file(), "VLAN interface unavailable")
        manager.save(path, [*current.values(),zone])
    except Exception:
        if zones(manager.STORE).get(tag) != zone:
            manager.docker("network", "rm", ident)
        raise
    return dict(network=network)


def authorize(zone, rules):
    check(isinstance(rules, list) and len(rules) <= 16 and (zone or not rules), "Select a service VLAN")
    used = set()
    for rule in rules:
        check(set(rule) == {"via", "host", "protocol", "target", "source", "action"}
              and re.fullmatch("port[1-6]|vlan[1-9][0-9]{0,3}", rule["via"]) and rule["action"] in ("accept","drop","forward")
              and rule["protocol"] in ("tcp", "udp")
              and type(rule["host"]) is int and 20000 <= rule["host"] <= 29999
              and type(rule["target"]) is int and 1 <= rule["target"] <= 65535,
              "Invalid forwarding rule")
        source = ipaddress.IPv4Network(rule["source"])
        check(rule["action"] != "forward" or rule["via"].startswith("port"), "Choose a WAN port")
        check(rule["via"] != "vlan" + str(zone["vlan"]), "Same-VLAN traffic does not cross the firewall")
        check(source.prefixlen >= 8, "Use a specific source address or subnet")
        key = (rule["via"], rule["protocol"], rule["host"] if rule["action"] == "forward" else (rule["target"], rule["source"]))
        check(key not in used, "Duplicate forwarding port")
        used.add(key)



def timed(rule):
    """Counts only at certain hours or until a date. `window` is how hours were saved before zones and hours had names."""
    return any(rule.get(k) for k in ("when", "until", "window"))


def check_policy(spec, path=Path("/etc/network-config-service/ports.json")):
    """Require the reviewed VLAN and ordered entries before explicit activation."""
    pending = path.with_suffix(".json.pending")
    check(path.is_file() and not pending.exists(), "Apply and confirm the service network before starting")
    plan = json.loads(path.read_bytes())
    zone = spec["zone"]
    iface = ipaddress.IPv4Interface(zone["address"])
    target = "vlan" + str(zone["vlan"])
    trunk = next((p for p in plan["ports"] if p["portId"] == zone["trunk"]), None)
    check(trunk and trunk["role"] == "VLAN_TRUNK" and zone["vlan"] in trunk["vlanIds"] and
          any(tag["id"] == zone["vlan"] and tag.get("service") == "LAN" and
              tag.get("dhcp") is False and not tag.get("off") and not tag.get("internet") and
              tag.get("subnet") == str(iface.network) for tag in trunk.get("tags", [])),
          "Apply and confirm the approved private VLAN before starting")
    lists = {a["name"]: a["entries"] for a in plan.get("addressLists", [])}
    rules = iter(plan.get("rules", []))
    for r in spec["rules"]:
        if r["action"] == "forward":
            check(any(f.get("wan") == r["via"] and f["protocol"] == r["protocol"] and
                      f["port"] == r["host"] and f["to"] == str(iface.ip) and f["toPort"] == r["target"] and
                      f.get("targetNetwork") == target and f.get("sources") == [r["source"]] and
                      not any(f.get(k) for k in ("off", "sourceList", "address", "until"))
                      for f in plan.get("forwards", [])), "Confirm the reviewed port forwards before starting")
        else:
            check(any(rule["from"] == r["via"] and rule["to"] == target and
                      rule["action"] == r["action"] and rule.get("protocol") == r["protocol"] and
                      rule.get("port") == r["target"] and not rule.get("off") and not timed(rule) and
                      lists.get(rule.get("sourceList")) == [r["source"]] and
                      lists.get(rule.get("destinationList")) == [str(iface.ip)] for rule in rules),
                  "Confirm the reviewed firewall rules in order before starting")
    check(not pending.exists(), "Finish the gateway trial first")

def digest(data):
    return hashlib.sha256(data).hexdigest()


def prepare(source, output, arch):
    """Accept only plain docker-save archives. Rebuild without repository tags or other metadata."""
    with tarfile.open(source, "r:") as src, tarfile.open(fileobj=output, mode="w|") as dst:
        files = {}
        for i, member in enumerate(src):
            check(i < 2048 and len(member.name) <= 255, "Archive too complex")
            if member.isdir():
                continue
            check(member.isreg() and not member.sparse and member.name not in files and
                  member.size <= LIMIT, "Invalid archive member")
            files[member.name] = member

        def file(name, limit):
            check(name in files and files[name].size <= limit, "Missing or oversized image metadata")
            return src.extractfile(files[name])

        def add(name, data):
            item = tarfile.TarInfo(name)
            item.size = len(data)
            dst.addfile(item, io.BytesIO(data))

        manifest = json.load(file("manifest.json", MIB))
        check(isinstance(manifest, list) and len(manifest) == 1, "Export exactly one image")
        entry = manifest[0]
        config = file(entry["Config"], MIB).read()
        info = json.loads(config)
        check(info.get("architecture") == arch and info.get("os") == "linux", "Image platform mismatch")
        runtime = info.get("config") or {}
        check(not runtime.get("Volumes"), "Imported images must not declare volumes")
        check(runtime.get("Cmd") or runtime.get("Entrypoint"), "The image needs a default command")
        layers, ids = entry["Layers"], info["rootfs"]["diff_ids"]
        check(0 < len(layers) == len(ids) <= 128 and
              sum(files[k].size for k in layers) <= LIMIT, "Invalid layer count or size")
        config_name = digest(config) + ".json"
        add(config_name, config)
        names = []
        for i, (path, expected) in enumerate(zip(layers, ids)):
            item = tarfile.TarInfo(f"layer-{i}.tar")
            item.size = files[path].size
            stream = file(path, LIMIT)
            h = hashlib.sha256()
            while block := stream.read(MIB):
                h.update(block)
            check("sha256:" + h.hexdigest() == expected, "Layer mismatch. Use uncompressed docker save.")
            dst.addfile(item, file(path, LIMIT))
            names.append(item.name)
        add("manifest.json", json.dumps([dict(Config=config_name, Layers=names, RepoTags=[])]).encode())
        return "sha256:" + digest(config)


def handle(manager, req):
    store = manager.STORE
    folder = store / "review"
    folder.mkdir(mode=0o700, exist_ok=True)
    action, user = req["action"], req["actor"]
    uid = user["id"]
    check(uid and uid != "fleet-relay", "Use a named property administrator")
    now = int(time.time())
    records = {}
    for path in folder.glob("*.json"):
        item = json.loads(path.read_bytes())
        if item["expires"] <= now:
            (folder / (path.stem + ".tar")).unlink(missing_ok=True)
            path.unlink()
        else:
            records[path.stem] = item
    policies = zones(store)
    if action == "list":
        return dict(zones=list(policies.values()), uplinks=uplinks(store), publishers=security.publishers(),
                    database=security.status(), monitored=monitor.overview(manager), pending=[
            {**{k:v for k,v in item.items() if k not in ("owner","signature")}, "mine":item["owner"] == uid}
            for item in records.values()])
    if action == "retire":
        # Under the manager lock. Archive only a blocked template, never an
        # instance, image, volume or running service.
        name, image = req["name"], req["image"]
        template = manager.catalog().get(name)
        check(template and template["profile"]["image"] == image, "Template changed. Refresh and review again")
        check(image in monitor.blocked(manager), "Only blocked templates can be retired")
        check(all(p["image"] != image for p in manager.profiles().values()),
              "Move all profiles off this image first")
        folder = store / "retired"
        folder.mkdir(mode=0o700, exist_ok=True)
        source = store / "templates" / (name + ".json")
        source.rename(folder / (name + "-" + secrets.token_hex(12) + ".json"))
        manager.sync_dir(folder)
        manager.sync_dir(source.parent)
        manager.sync_dir(store)
        return dict(name=name, image=image)
    if action == "rescan":
        return monitor.queue(manager, req["image"])
    if action == "provision":
        return provision(manager, req, policies)
    if action == "begin":
        key_hash = security.publishers().get(req["publisher"])
        check(key_hash and len(req["signature"]) <= 1368, "Select a trusted publisher and signature")
        security.scanner()
        size = req["size"]
        check(type(size) is int and 0 < size <= LIMIT and len(records) < 6 and
              sum(r["size"] for r in records.values()) + size <= 2 * LIMIT, "Staging limit exceeded")
        check(shutil.disk_usage(folder).free > 3*size + 512*MIB, "Insufficient free space")
        name = req["name"]
        check(re.fullmatch(manager.NAME, name) and name not in manager.catalog() and
              not any(v["name"] == name for v in records.values()), "Template name taken")
        check(type(req["cpu"]) in (float,int) and .1 <= req["cpu"] <= 16 and
              type(req["memory"]) is int and 32 <= req["memory"] <= 32768 and
              type(req["uid"]) is int and 1 <= req["uid"] <= 65535, "Invalid resource limits")
        zone = policies.get(req["vlan"])
        check(zone or req["vlan"] is None, "Unapproved VLAN")
        if zone:
            check(not any(v.get("zone") == zone for v in records.values()) and
                  not any(t["profile"].get("serviceZone", {}).get("zone") == zone
                          for t in manager.catalog().values()), "Service address already reserved")
        authorize(zone, req["rules"])
        key = secrets.token_hex(16)
        item = {k:req[k] for k in ("name", "size", "memory", "cpu", "uid", "rules")}
        item.update(publisher=req["publisher"], keyHash=key_hash, signature=req["signature"], scan=None,
                    id=key, owner=uid, submittedBy=user["name"], expires=now+86400, zone=zone, sha256=None)
        manager.save(folder / (key + ".json"), item)
        (folder / (key + ".tar")).touch(mode=0o600, exist_ok=False)
        return dict(id=key)
    key = req["id"]
    check(key in records, "Request expired or already resolved")
    item = records[key]
    path, meta = folder / (key + ".tar"), folder / (key + ".json")
    if action in ("chunk", "finish"):
        check(uid == item["owner"] and not item["sha256"], "Upload unavailable")
        offset = path.stat().st_size
        if action == "chunk":
            raw = base64.b64decode(req["data"], validate=True)
            check(offset == req["offset"] and 0 < len(raw) <= 512*1024 and
                  offset+len(raw) <= item["size"], "Invalid upload offset")
            with path.open("ab") as out:
                out.write(raw)
            return dict(offset=offset+len(raw))
        check(offset == item["size"], "Incomplete archive")
        with path.open("rb") as f:
            os.fsync(f.fileno())
            h = hashlib.sha256()
            while block := f.read(MIB):
                h.update(block)
        security.verify(path, item)
        with tempfile.NamedTemporaryFile(dir=folder) as out:
            image = prepare(path, out, os.environ.get("LOCAL_WORKLOAD_ARCH", "amd64"))
            out.flush()
            item["scan"] = security.scan(manager, out.name, image)
        item["sha256"] = h.hexdigest()
        manager.save(meta, item)
        return dict(sha256=item["sha256"], passed=item["scan"]["passed"])
    if action == "approve":
        check(uid != item["owner"], "A different administrator must review this request")
        check(item["sha256"] and req["sha256"] == item["sha256"], "Archive SHA-256 mismatch")
        security.approved(item)
        security.verify(path, item)
        name, zone = item["name"], item["zone"]
        check(not zone or policies.get(zone["vlan"]) == zone, "VLAN changed. Submit a new request")
        catalog = manager.catalog()
        check(name not in catalog and len(catalog) < 64, "Template unavailable")
        check(shutil.disk_usage(folder).free > 2*item["size"]+512*MIB, "Insufficient import space")
        with path.open("rb") as f:
            h = hashlib.sha256()
            while block := f.read(MIB):
                h.update(block)
        check(h.hexdigest() == req["sha256"], "Staged file changed")
        with tempfile.NamedTemporaryFile(dir=folder) as out:
            image = prepare(path, out, os.environ.get("LOCAL_WORKLOAD_ARCH", "amd64"))
            out.flush()
            check(item["scan"]["image"] == image, "Scanned image identity changed")
            manager.docker("image", "load", "--input", out.name)
        profile = dict(name=name, uid=item["uid"], image=image, cpu=item["cpu"], memory=item["memory"])
        if zone:
            profile["serviceZone"] = dict(zone=zone, rules=item["rules"])
        network = zone["network"] if zone else "none"
        manager.check_image({**profile, "network":network})
        template = dict(profile=profile, networks=[network] if zone else [network, manager.CONSOLE], bindings=[], services=[])
        manager.save(store / "templates" / (name + ".json"), template)
        monitor.wake.set()
        print("approved", key, image, name, flush=True)
    else:
        check(action == "reject", "Invalid review action")
    path.unlink(missing_ok=True)
    meta.unlink()
    manager.sync_dir(folder)
    return dict(id=key, name=item["name"], image=image if action == "approve" else None)

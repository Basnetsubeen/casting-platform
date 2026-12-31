"""Fixed catalog endpoints. Only opt-in isolated service containers can be wired."""
import ipaddress
import json
import re
from pathlib import Path

from image_review import check, zones, check_policy, timed

SERVICES = {"radius": 1812, "snmp": 1161, "pms": None}
LABEL = "io.casting.appliance.catalog"
PLAN = Path("/etc/network-config-service/ports.json")


def inspect(manager, service):
    check(service in SERVICES, "Select a catalog service")
    ids = manager.docker("ps", "--no-trunc", "-q", "--filter", "label=" + LABEL + "=" + service)
    check(re.fullmatch("[0-9a-f]{64}", ids), "Install one network-ready service in the appliance stack first")
    item, = json.loads(manager.docker("inspect", ids))
    config, host = item["Config"], item["HostConfig"]
    check(item["Id"] == ids and item["State"]["Running"] and
          config["Labels"].get("com.docker.compose.service") == "service-" + service and
          config["Image"] in ("casting-services-" + service + ":local",
                              "casting-platform/catalog-" + service + ":appliance") and
          not host["Privileged"] and host["ReadonlyRootfs"] and "ALL" in (host["CapDrop"] or [])
          and not host["CapAdd"] and not host["PortBindings"], "Unexpected service identity or isolation")
    networks = dict(item["NetworkSettings"]["Networks"])
    check(host["NetworkMode"] in networks, "Service isolation network missing")
    private = networks.pop(host["NetworkMode"])
    bridge, = json.loads(manager.docker("network", "inspect", private["NetworkID"]))
    check(bridge["Driver"] == "bridge" and bridge["Internal"] and not bridge["EnableIPv6"] and
          (bridge.get("Labels") or {}).get(LABEL) == service and len(networks) <= 1,
          "Check the dedicated internal service network")
    return item, networks


def permitted(plan, zone, service):
    """Reject unexpected inbound, outbound, translated and guest access."""
    target = "vlan" + str(zone["vlan"])
    endpoint = str(ipaddress.IPv4Interface(zone["address"]).ip)
    private = {p["portId"] for p in plan["ports"] if p["role"] in ("LAN","CORPORATE","PMS")}
    private.update("vlan" + str(t["id"]) for p in plan["ports"] for t in p.get("tags", [])
                   if t.get("service") == "LAN" and not t.get("off"))
    groups = {"zone:" + z["name"]: z["networks"] for z in plan.get("zones", [])}
    lists = {l["name"]: l["entries"] for l in plan.get("addressLists", [])}
    check(not any(f.get("targetNetwork") == target or f.get("to") == endpoint
                  for k in ("forwards", "mappings") for f in plan.get(k, [])),
          "Remove public translations to this private service")
    allowed = []
    for r in plan.get("rules", []):
        if not any(target in groups.get(r[k], [r[k]]) for k in ("from", "to")) or r.get("off") or r["action"] == "drop":
            continue
        outbound = service == "pms"
        peer, local = (("to","from") if outbound else ("from","to"))
        sources = lists.get(r.get("destinationList" if outbound else "sourceList"), [])
        check(r[peer] in private and r[local] == target and not timed(r) and
              not r.get("portEnd") and r.get("protocol") == ("tcp" if outbound else "udp") and
              (1 <= r.get("port", 0) <= 65535 if outbound else r.get("port") == SERVICES[service]) and
              lists.get(r.get("sourceList" if outbound else "destinationList")) == [endpoint] and
              len(sources) == 1 and ipaddress.IPv4Network(sources[0]).prefixlen >= 24,
              "Use named private client lists (/24 or narrower) and exact service ports")
        allowed.append((r[peer], sources[0], r["port"]))
    check(allowed, "Confirm private firewall rules before connection")
    return allowed


def handle(manager, req):
    service = req["service"]
    item, networks = inspect(manager, service)
    current = zones(manager.STORE)
    attached = next((z for z in current.values() if z["network"] in networks), None)
    check(not networks or attached, "Unexpected attached network. Review the appliance")
    revision = manager.identity([item["Id"], attached, current])
    if req["action"] == "connection":
        policy = None
        if attached:
            try:
                check_policy(dict(zone=attached, rules=[]), PLAN)
                permitted(json.loads(PLAN.read_bytes()), attached, service)
                check(networks[attached["network"]]["IPAddress"] == attached["address"].split("/")[0],
                      "Unexpected address")
                policy = "aligned"
            except (ValueError, OSError, KeyError, TypeError):
                policy = "review"
        return dict(revision=revision, vlan=attached and attached["vlan"], policy=policy)
    check(req["revision"] == revision, "Connection changed. Refresh and review again")
    zone = current.get(req["vlan"])
    check(zone, "Select a provisioned VLAN")
    name, cid = zone["network"], item["Id"]
    if req["action"] == "detach":
        check(attached == zone, "Service is not on this VLAN")
        manager.docker("network","disconnect",networks[name]["NetworkID"],cid)
        after, = json.loads(manager.docker("inspect",cid))
        check(name not in after["NetworkSettings"]["Networks"], "Check the service connection")
        return dict(network=name)
    check(req["action"] == "attach" and not networks, "Disconnect the existing VLAN first")
    check(not any(p.get("network") == name for p in manager.profiles().values()),
          "This network belongs to a custom container")
    spec = dict(zone=zone, rules=[])
    manager.check_image(dict(image=item["Image"],network=name,serviceZone=spec))
    net, = json.loads(manager.docker("network","inspect",name))
    check(net["Driver"] in ("macvlan","ipvlan") and
          (net.get("Labels") or {}).get("io.casting.appliance.network") == "approved",
          "Check the network approval and driver")
    check(not net.get("Containers") and not net.get("EnableIPv6"), "Use a dedicated IPv4 service VLAN")
    check_policy(spec, PLAN)
    before = PLAN.read_bytes()
    rules = permitted(json.loads(before),zone,service)
    check(req["peers"] == [dict(via=v, source=s, target=t) for v,s,t in rules],
          "Preview the exact confirmed service access list first")
    check_policy(spec, PLAN)
    check(before == PLAN.read_bytes(), "Policy changed. Refresh before connecting")
    address = zone["address"].split("/")[0]
    try:
        manager.docker("network","connect","--ip",address,net["Id"],cid)
        linked, = json.loads(manager.docker("inspect",cid))
        entry = linked["NetworkSettings"]["Networks"].get(name)
        check(entry and entry["IPAddress"] == address and entry["NetworkID"] == net["Id"],
              "Network attachment could not be verified")
        check_policy(spec, PLAN)
        check(before == PLAN.read_bytes(), "Policy changed during attachment")
    except Exception:
        try:
            manager.docker("network","disconnect",net["Id"],cid)
        except Exception:
            raise ValueError("Connection unconfirmed. Inspect the service network")
        raise
    return dict(network=name)

"""Exercise the installed six-port gateway. See multiwan/README.md for topology."""
import copy
import json
from pathlib import Path
import runpy
import subprocess
import sys
import time

vm = runpy.run_path(str(Path(__file__).with_name("full-appliance.py")))
run, gateway = vm["run"], vm["gateway"]
NETWORKS = [(2, "Lobby", "10.10.20", "terms"), (6, "Lounge", "10.88.0", "code")]
BOTH = ["port1", "port4"]
FREE = dict(name="Summit Free", downKbps=10000, upKbps=4000, maxDevices=2,
            durationMinutes=180, isFreePlan=True, active=True)


def portals(api, create=False):
    free = next(p for p in api("GET", "wifi/plans") if FREE.items() <= p.items())
    pages = {p["name"]: p for p in api("GET", "wifi/portals")}
    areas = {a["name"]: a for a in api("GET", "wifi/areas")}
    for n, name, prefix, method in NETWORKS:
        design = dict(networkName=name, headline="Summit "+name, welcomeText="",
                      theme="dark", layout="card", brandColor="#442233")
        if create and name not in pages:
            pages[name] = api("POST", "wifi/portals", dict(name=name, design=design))
        page = pages[name]
        assert design.items() <= page["design"].items()
        binding = dict(network="port"+str(n), subnet=prefix+".0/24")
        plan = free["id"] if method == "terms" else None
        if create and name not in areas:
            areas[name] = api("POST", "wifi/areas", dict(
                name=name, kind="PUBLIC", portalId=page["id"], bindings=[binding],
                methods=[method], freePlanId=plan, roomPlanIds=[], vip=[],
                rememberDays=0, landingUrl=None, password=None))
        area = areas[name]
        assert area["bindings"] == [binding] and area["portalId"] == page["id"]
        assert area["methods"] == [method] and area["freePlanId"] == plan


def fixture(config):
    plan = copy.deepcopy(config)
    ports = plan["ports"]
    ports[2].update(vlanIds=[340], tags=[dict(id=340, subnet="10.34.0.0/24")])
    ports[4]["pool"] = dict(start="10.10.40.30", end="10.10.40.45", lease=600)
    plan["routes"] = [dict(portId="port5", gateway="10.10.40.2", destination="10.99.0.0/24", metric=20)]
    plan["rules"] = [{"action": "drop", "protocol": "tcp", "port": 9001, "from": "port2", "to": "port1"}]
    for n, prefix, weight in [(1, "10.0.2", 2), (4, "10.0.4", 1)]:
        ports[n-1].update(
            role="WAN",
            staticWan=dict(address=prefix+".15/24", gateway=prefix+".2", dns=[prefix+".3"]),
            uplink=dict(target=prefix+".90", port=8081, weight=weight, tier=1))
    for n, _, prefix, _ in NETWORKS:
        ports[n-1].update(
            role="HOTSPOT", internet=True, subnet=prefix+".0/24",
            pool=dict(start=prefix+".11", end=prefix+".55", lease=1800),
            qos=dict(downKbps=8000, upKbps=3000, priorityKbps=6000))
    return plan


def wait_for(ids, source=gateway):
    start = time.monotonic()
    while time.monotonic() - start < 50:
        current = source()
        links = current["uplinks"]["links"]
        if len(links) == 2 and [p["id"] for p in links if p["active"]] == ids:
            route = run("ip", "-4", "route", "show", "default", "proto", "196")
            if all(("dev "+p["id"] in route) == p["active"] == p["healthy"] for p in links):
                print("PASS", ids, round(time.monotonic()-start, 2), "seconds", route)
                return current
        time.sleep(1)
    raise AssertionError((current["uplinks"], run("ip", "-4", "route")))


def setup(api, state, plan):
    assert not Path("/home/rollback-evidence").exists() and not api("GET", "rooms")
    vm["property_setting"](not api("GET", "admin/site-config")["payload"])
    if not any(p["name"] == FREE["name"] for p in api("GET", "wifi/plans")):
        api("POST", "wifi/plans", FREE)
    api("PUT", "wifi/portal", dict(methodTerms=True, methodCode=True, termsText="Isolated QA"))

    def send(action, **kwargs):
        return gateway(actor="vm-acceptance", action=action, base=state["base"], **kwargs)

    if state["config"] != plan:
        saved = send("saveDraft", plan=plan)
        assert saved["draft"]["plan"] == plan and saved["config"] == state["config"]
        send("preview", plan=plan)
        print("PASS draft and preview")
        state = send("apply", plan=plan)
        assert state["pending"] and state["config"] == plan
        wait_for(BOTH)
        state = send("confirm", changeId=state["pending"]["id"])
        assert not state["pending"] and not state["draft"]
        print("PASS apply and confirm")
    return state


def probe(api):
    def dashboard():
        return api("GET", "network/gateway")

    before = wait_for(BOTH, dashboard)
    assert "dev port1 weight 2" in run("ip", "-4", "route", "show", "default", "proto", "196")
    for n, _, _, _ in NETWORKS:
        for dev, cap in [(f"port{n}", "8Mbit"), ("ifb-guest" if n == 2 else f"ifb-port{n}", "3Mbit")]:
            classes = run("tc", "class", "show", "dev", dev)
            assert cap in classes, classes
    print("PASS guest shaping on both interfaces and both directions")
    for n, other in [(1, 4), (4, 1)]:
        prefix = f"10.0.{2 if n == 1 else 4}.90"
        fault = f"""table inet summit_fault {{
 chain output {{
 type filter hook output priority -55; policy accept;
 oifname "port{n}" ip daddr {prefix} tcp dport 8081 reject with tcp reset
 }}
}}
"""
        assert "table inet summit_fault" not in run("nft", "list", "tables")
        subprocess.run(["nft", "-f", "-"], input=fault, text=True, check=True)
        try:
            failed = wait_for([f"port{other}"], dashboard)
            assert next(p for p in failed["uplinks"]["links"] if p["id"] == f"port{n}")["failures"] >= 2
            assert f"dev port{other}" in run("ip", "route", "get", "203.0.113.22")
        finally:
            run("nft", "delete", "table", "inet", "summit_fault")
        restored = wait_for(BOTH, dashboard)
        assert next(p for p in restored["uplinks"]["links"] if p["id"] == f"port{n}")["successes"] >= 3
    assert restored["sampledAt"] > before["sampledAt"]
    for n in (1, 4):
        old, new = [s["ports"][n-1]["counters"] for s in (before, restored)]
        assert new["tx"] > old["tx"] and new["rx"] > old["rx"]
    assert len([e for e in restored["history"] if e["event"] == "WAN paths changed"]) >= 4
    print("PASS live topology counters, independent WAN withdrawal, recovery and audit")
    return before


def main(phase):
    if not __debug__ or phase not in ("setup", "probe", "after") or not vm["six_port"]():
        raise SystemExit("Use the six-port QA environment with assertions and setup, probe or after")
    assert Path("/sys/class/dmi/id/sys_vendor").read_text().strip() == "QEMU"
    assert Path("/run/casting-slot-confirmed").is_file() and not Path("/etc/casting-monitor-webhook.json").exists()
    assert json.loads(Path("/srv/casting/commission/site.json").read_text())["device"] in ("summit-a", "summit-b", "a140-a", "a140-b")
    state = gateway()
    assert not state["simulation"] and not state["pending"]
    assert [p["mac"].lower() for p in state["ports"] if p["present"]] == [
        f"52:54:00:00:11:0{i}" for i in range(1, 7)]
    api = vm["authenticated_api"]()
    plan = fixture(state["config"])
    if phase == "setup":
        state = setup(api, state, plan)
        portals(api, create=True)
    assert state["config"] == plan
    portals(api)
    print("PASS portal designs, authentication policies and free plan")
    if phase in ("probe", "after"):
        before = probe(api)
        if phase == "after":
            events = [e for e in before["history"] if e["event"] != "WAN paths changed"]
            assert [e["event"] for e in events[:2]] == ["Confirmation timed out", "Apply requested"]
            assert events[0]["actor"] == "system" and events[0]["changes"][0] == events[1]["changes"][0]
            assert any(e["event"] == "Confirmed" for e in events[2:])
            assert "tcp dport 9002" not in run("nft", "list", "table", "inet", "hotelgw")
            assert "table inet hotelgw_switch" not in run("nft", "list", "tables")
            print("PASS trial firewall reverted and audited after reboot")


if __name__ == "__main__":
    main(sys.argv[1])

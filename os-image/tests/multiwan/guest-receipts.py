"""After the six-port fallback test, exercise two disposable stays on the installed API and proxy."""
import json
import os
from pathlib import Path
import runpy
from time import monotonic, sleep
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

vm = runpy.run_path(str(Path(__file__).with_name("full-appliance.py")))
run = vm["run"]


def guest(path, session=None, data=None, expected=200, port=4000):
    headers = {}
    if session:
        headers.update({"Authorization": "Bearer " + session["proxyToken"],
                        "x-guest-device-id": session["guestDeviceId"]})
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = Request(f"http://127.0.0.1:{port}/api/{path}", headers=headers,
                  data=json.dumps(data).encode() if data is not None else None)
    try:
        with build_opener(ProxyHandler({})).open(req, timeout=30) as response:
            assert response.status == expected, (expected, response.status)
            return None if expected == 204 else json.load(response)
    except HTTPError as error:
        assert error.code == expected, (expected, error.code)


def discovery(session, expected=200):
    return guest("proxy/discovery/" + session["guestSessionId"], session, expected=expected, port=4100)


def receipt(session, mapping, expected=204):
    guest("sessions/" + session["guestSessionId"] + "/discovered", session,
          {**mapping, "retried": False}, expected)


def two_stays():
    admin = vm["authenticated_api"]()
    sessions = []
    for number, address in [("9841", "192.0.2.41"), ("9842", "192.0.2.42")]:
        assert not any(r["roomNumber"] == number for r in admin("GET", "rooms"))
        admin("POST", "rooms", dict(roomNumber=number, chromecastIp=address))
        path = "rooms/" + number
        assert admin("PUT", path + "/guest", {"guestDisplayName": "QA " + number})["checkedIn"]
        code = guest(path + "/pairing-code")["pairingCode"]
        session = guest("pair", data=dict(roomNumber=number, pairingCode=code,
                        guestDeviceId="qa-" + number, discoveryReceipt=True), expected=201)
        assert session["discoveryReceipt"] is True
        assert discovery(session) == dict(roomNumber=number, chromecastIp=address)
        sessions.append(session)
    a, b = sessions
    first, second = discovery(a), discovery(b)
    receipt(a, second, 403)
    receipt(b, second)
    assert not admin("PUT", "rooms/9841/guest", {"guestDisplayName": None})["checkedIn"]
    receipt(a, first, 401)
    discovery(a, 401)
    assert discovery(b) == second
    receipt(b, second)
    admin("PUT", "rooms/9842/guest", {"guestDisplayName": None})
    discovery(b, 401)
    print("PASS two proxy mappings, mismatched receipt refused, checkout revokes only its stay")


def inspect_reload():
    path = "security-service/security.sock"

    def policy(value):
        run("curl", "-fsS", "--max-time", "120", "--unix-socket", "/run/" + path,
            "-X", "PUT", "-H", "Content-Type: application/json",
            "-d", json.dumps(value), "http://localhost/policy")

    def confirmed(state, previous=None):
        until = monotonic() + 180
        while monotonic() < until:
            s = vm["socket"](path, "status")
            if s["state"] == state and not s["applying"] and not s["reloadUnconfirmed"]:
                if state == "off":
                    return
                t = s["traffic"]
                if t and t["version"] and t["version"] != previous:
                    assert t["loaded"] > 0 and t["failed"] == 0
                    return t
            sleep(2)
        raise AssertionError(("inspection timeout", s["state"], s["error"]))

    original = vm["socket"](path, "status")
    assert original["state"] == "off" and not original["applying"]
    rule = dict(mode="block", apps=[], sites=["first.example.org"])
    try:
        policy({"networks": {"port2": rule}})
        initial = confirmed("running")
        pid = ("systemctl", "show", "security-engine", "-p", "MainPID", "--value")
        first_pid = run(*pid)
        # Sites are grouped in one expression, so add a separate app rule.
        rule["apps"].append("netflix")
        policy({"networks": {"port2": rule}})
        refreshed = confirmed("running", initial["version"])
        assert refreshed["loaded"] > initial["loaded"]
        assert first_pid != "0" and run(*pid) == first_pid
    finally:
        policy(original["policy"])
        confirmed("off")
    print("PASS live rule reload, increased rule count, unchanged engine PID, original policy restored")


def weight_repair():
    def route():
        return run("ip", "-4", "route", "show", "default", "proto", "196")
    original = route()
    assert "dev port1 weight 2" in original and "dev port4 weight 1" in original
    def weight(n):
        run("ip", "-4", "route", "replace", "default", "proto", "196", "metric", "42",
            "nexthop", "via", "10.0.2.2", "dev", "port1", "weight", str(n),
            "nexthop", "via", "10.0.4.2", "dev", "port4", "weight", "1")
    try:
        weight(3)
        until = monotonic() + 30
        while route() != original and monotonic() < until:
            sleep(0.5)
        assert route() == original, "WAN weight did not recover"
    finally:
        if route() != original:
            weight(2)
    print("PASS restored the approved WAN weights on unchanged ports")


if __name__ == "__main__":
    if not __debug__ or os.getenv("AURORA_QA_SIX_PORT") != "1":
        raise SystemExit("Isolated QA fixture required")
    assert Path("/sys/class/dmi/id/sys_vendor").read_text().strip() == "QEMU"
    assert Path("/run/casting-slot-confirmed").is_file()
    assert not Path("/etc/casting-monitor-webhook.json").exists()
    assert json.loads(Path("/srv/casting/commission/site.json").read_text())["device"] in ("summit-b", "a140-b")
    assert Path("/home/rollback-evidence/baseline.json").exists()
    assert vm["gateway"]()["config"]["ports"][4]["role"] == "CORPORATE"
    run("/opt/suricata/bin/suricata", "--build-info")
    print("PASS installed security engine executable and dependencies")
    weight_repair()
    inspect_reload()
    two_stays()

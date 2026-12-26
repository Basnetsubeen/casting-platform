"""What the pretend guest makes of what it finds. Its network side is tested by os-image/tests/guest-check/run.sh."""
import importlib.machinery
import importlib.util
import struct
import socket
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

BASE = Path(__file__).resolve().parents[1] / "live-build-config/config"
loader = importlib.machinery.SourceFileLoader("hotel_guest_check", str(BASE / "includes.chroot/usr/local/sbin/hotel-guest-check"))
g = importlib.util.module_from_spec(importlib.util.spec_from_loader("hotel_guest_check", loader))
loader.exec_module(g)

PLAN = {"version": 2, "ports": [
    {"portId": "port1", "interfaceName": "port1", "role": "WAN"},
    {"portId": "port2", "interfaceName": "port2", "role": "HOTSPOT", "subnet": "10.10.20.0/24", "pool": {"start": "10.10.20.50", "end": "10.10.20.149", "lease": 3600}},
    {"portId": "port3", "interfaceName": "port3", "role": "VLAN_TRUNK", "tags": [
        {"id": 30, "subnet": "10.10.30.0/24"},
        {"id": 31, "subnet": "10.10.31.0/24", "service": "GUEST", "signIn": False, "dhcp": False},
        {"id": 32, "subnet": "10.10.32.0/24", "service": "GUEST", "off": True}]},
    {"portId": "port5", "interfaceName": "port5", "role": "CORPORATE", "subnet": "10.10.40.0/24"}]}
NET = g.networks(PLAN)[0]
good = lambda *ids: [{"id": i, "ok": True, "say": "fine"} for i in ids]


def test(visits, **more):
    """Runs one test with these visits, one after another. Returns the result and how often it waited."""
    waited, left = [], list(visits)

    def visit(_net):
        v = left.pop(0)
        if isinstance(v, Exception):
            raise v
        return [dict(c) for c in v]
    found = g.test(more.pop("net", NET), visit, waited.append, **{"up": lambda: True, "link": lambda _: True, "leases": lambda: "", **more})
    return found, len(waited)


class GuestCheck(unittest.TestCase):
    def test_every_guest_network_is_found_with_the_doors_it_must_not_open(self):
        found = g.networks(PLAN)
        self.assertEqual([n["id"] for n in found], ["port2", "vlan31"])  # one is switched off, one is for TVs
        self.assertEqual(found[0]["others"], ["10.10.30.1", "10.10.31.1", "10.10.40.1"])
        self.assertEqual((found[1]["signIn"], found[1]["dhcp"], found[1]["start"], found[1]["end"]), (False, False, "10.10.31.10", "10.10.31.250"))
        self.assertEqual([n["subnet"] for n in g.networks({"ports": [{"interfaceName": "port2", "role": "HOTSPOT"}]})], ["10.10.20.0/24"])

    def test_addresses_in_use_are_counted_without_the_pretend_guest(self):
        rows = [f"2000 aa:bb:cc:00:00:{i:02x} 10.10.20.{50 + i} phone *" for i in range(97)]
        rows += [f"2000 {g.MAC} 10.10.20.147 * *", "900 aa:bb:cc:00:01:01 10.10.20.148 gone *", "2000 aa:bb:cc:00:01:02 10.10.21.5 elsewhere *", "duid 00:01", ""]
        found = g.space("\n".join(rows), NET, 1000)
        self.assertEqual((found["ok"], found["used"], found["total"], found["say"]), (False, 97, 100, "3 of 100 addresses are free."))
        self.assertTrue(g.space("", NET, 1000)["ok"])

    def test_a_fault_has_to_show_twice(self):
        bad = [*good("address"), {"id": "names", "ok": False, "say": "No names."}]
        found, waited = test([bad, good("address", "names")])
        self.assertEqual((found["state"], waited), ("ok", 1))
        found, waited = test([bad, bad])
        self.assertEqual((found["state"], found["say"], waited), ("failed", "No names.", 1))

    def test_a_dead_internet_line_is_not_blamed_on_the_guest_network(self):
        bad = [*good("address", "page"), {"id": "names", "ok": False, "say": "No names."}]
        found, _ = test([bad, bad], up=lambda: False)
        self.assertEqual((found["state"], [c["ok"] for c in found["checks"]]), ("skipped", [True, True, None, True]))

    def test_cached_dns_does_not_prove_firewall_enforcement_during_outage(self):
        found, _ = test([good("address", "names", "closed")], up=lambda: False)
        self.assertEqual(found["state"], "skipped")
        self.assertIsNone(found["checks"][2]["ok"])

    def test_what_could_not_be_tested_is_never_called_fine(self):
        self.assertEqual(test([], link=lambda _: False)[0]["state"], "skipped")
        self.assertEqual(test([], net=g.networks(PLAN)[1])[0]["state"], "skipped")
        self.assertEqual(test([OSError("no veth"), OSError("no veth")])[0]["state"], "skipped")
        found, _ = test([good("address")], leases=lambda: open("/does/not/exist", encoding="utf8").read())
        self.assertIsNone(found["checks"][-1]["ok"])

    def test_answers_of_strangers_and_broken_ones_are_refused(self):
        head = struct.pack("!BBBBI", 2, 1, 6, 0, 7) + bytes(8) + socket.inet_aton("10.10.20.60") + bytes(216) + b"\x63\x82\x53\x63"
        self.assertEqual(g.answer(head + bytes((53, 1, 2, 0, 3, 4, 10, 10, 20, 1, 255)), 7), (2, "10.10.20.60", {53: b"\x02", 3: bytes((10, 10, 20, 1))}))
        for data, ident in ((head, 8), (head[:200], 7), (b"", 7)):
            self.assertIsNone(g.answer(data, ident))
        self.assertEqual(g.answer(head + bytes((53,)), 7), (0, "10.10.20.60", {}))
        self.assertIsNone(g.first_address(b"\0" * 6 + b"\0\1" + b"\0" * 4 + b"\3abc"))
        self.assertIsNone(g.fetch("file:///etc/passwd"))

    def test_only_damaged_networks_recheck_and_superseded_settings_do_not_publish(self):
        nets = [NET, {**NET, "id": "vlan50"}, {**NET, "id": "external", "dhcp": False}]
        calls = []
        def visit(n):
            calls.append(n["id"])
            return {"state": "skipped" if not n["dhcp"] else "failed" if n["id"] == "vlan50" and len(calls) < 5 else "ok"}
        with tempfile.TemporaryDirectory() as folder, patch.object(g.time, "monotonic", return_value=100) as clock:
            schedule, memory = g.Schedule(), g.Memory(folder + "/history")
            first = schedule.measure(nets, "hour", memory, visit)["networks"]
            self.assertEqual(schedule.following(), (160, "retry"))
            clock.return_value = 160
            schedule.measure(nets, "retry", memory, visit)
            self.assertEqual(schedule.following(), (460, "retry"))
            clock.return_value = 460
            last = schedule.measure(nets, "retry", memory, visit)["networks"]
            self.assertEqual(calls, ["port2", "vlan50", "external", "vlan50", "vlan50"])
            self.assertEqual(first[0], last[0])
            self.assertEqual(last[1]["checkedAt"], last[1]["recoveredAt"])
            self.assertEqual([s[1] for s in memory.data["vlan50"]], [0, 0, 1])
            self.assertEqual(schedule.following(), (3700, "hour"))
            self.assertIsNone(schedule.measure(nets, "asked", memory, visit, current=lambda: False))
            self.assertEqual(len(memory.data["port2"]), 1)

    def test_dhcp_identity_options_and_pool(self):
        host = NET["gateway"]
        options = {i:socket.inet_aton(host) for i in (3, 6, 54)}
        options[1] = socket.inet_aton("255.255.255.0")
        self.assertIsNone(g.lease_error(NET, NET["start"], host, options))
        for code in options:
            self.assertTrue(g.lease_error(NET, NET["start"], host, {**options, code: bytes(4)}))
        self.assertTrue(g.lease_error(NET, "10.10.20.180", host, options))
        self.assertTrue(g.lease_error(NET, NET["start"], "10.10.20.2", options))

    def test_never_follows_an_unexpected_redirect_or_tests_an_allowed_host_for_blocking(self):
        host = NET["gateway"]
        options = {i:socket.inet_aton(host) for i in (3, 6, 54)}
        options[1] = socket.inet_aton("255.255.255.0")
        checks = []
        with patch.object(g, "lease", return_value=(NET["start"], host, options)), \
             patch.object(g, "bring_up"), patch.object(g, "settle"), patch.object(g, "release"), \
             patch.object(g, "open_doors", return_value=[]), patch.object(g, "look_up", return_value="10.10.40.1"), \
             patch.object(g, "fetch", return_value=(302, "http://10.10.40.1:5173/?view=portal")) as fetch, \
             patch.object(g, "opens", return_value=False) as opens:
            g.visit("guest0", {**NET, "exempt":[g.ANYWHERE]}, checks.append)
            fetch.assert_called_once_with("http://1.1.1.1/hotspot-detect.html", g.NAME)
            opens.assert_called_once_with("8.8.8.8", 443)
        self.assertFalse(next(c for c in checks if c["id"] == "page")["ok"])

    def test_the_last_48_results_are_kept_and_say_when_a_fault_began(self):
        with tempfile.TemporaryDirectory() as folder:
            m = g.Memory(folder + "/h.json")
            for at, state in enumerate(["ok"] * 50 + ["failed", "skipped", "failed"]):
                m.add([{"id": "port2", "state": state}], at)
            again = g.Memory(folder + "/h.json")
            self.assertEqual((len(again.data["port2"]), again.since("port2")), (48, 50))
            again.add([{"id": "port4", "state": "ok"}], 60)
            self.assertEqual(list(again.data), ["port4"])  # a removed network is forgotten
            Path(folder, "h.json").write_text("[broken")
            self.assertEqual(g.Memory(folder + "/h.json").data, {})

    def test_the_service_gets_only_the_power_to_plug_the_guest_in(self):
        lines = (BASE / "includes.chroot/etc/systemd/system/hotel-guest-check.service").read_text().splitlines()
        for setting in ("CapabilityBoundingSet=CAP_NET_ADMIN", "NoNewPrivileges=yes", "ProtectSystem=strict", "ProtectHome=yes", "PrivateTmp=yes", "PrivateDevices=yes"):
            with self.subTest(setting=setting):
                self.assertIn(setting, lines)
        self.assertIn("ConditionPathExists=!/run/hotel-pair/standby", (BASE / "includes.chroot/etc/systemd/system/hotel-guest-check.service.d/hotel-pair.conf").read_text())
        self.assertIn("systemctl enable hotel-guest-check.service", (BASE / "hooks/live/0031-enable-hotel-guest-check.hook.chroot").read_text())


if __name__ == "__main__":
    unittest.main()

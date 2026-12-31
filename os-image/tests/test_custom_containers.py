import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "workloads"))
spec = importlib.util.spec_from_file_location("workloads", Path(__file__).resolve().parents[1] / "workloads/manager.py")
manager = importlib.util.module_from_spec(spec)
sys.modules["workloads"] = manager
spec.loader.exec_module(manager)
PROFILE = dict(name="site-service", image="sha256:" + "a"*64, uid=1000, memory=64, cpu=.5)


class Workloads(unittest.TestCase):
    def test_profile_boundaries(self):
        for changes in [dict(name="../escape"), dict(privileged=True), dict(uid=0), dict(cpu=float("nan")),
                        dict(memory=1), dict(image="app:latest"), dict(network="host"), dict(data="/etc"),
                        dict(data="/data/../etc"), dict(env={"A=B": "x"}), dict(args="shell"), dict(binds=[])]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                manager.validate({**PROFILE, **changes})

    def test_restricted_deployment(self):
        p = manager.validate(dict(PROFILE, args=["--privileged"], env={"PRIVATE": "abc"}, data="/data"))
        args = manager.create_args(p)
        self.assertEqual(args[-2:], [PROFILE["image"], "--privileged"])
        for arg in ("--cap-drop=ALL", "--security-opt=no-new-privileges", "--read-only", "--pull=never",
                    "none", "1000:1000", "--pids-limit=128", "64m"):
            self.assertIn(arg, args)
        self.assertNotIn("PRIVATE", str(manager.summary({p["name"]: p}, {})))
        self.assertNotIn("abc", str(manager.summary({p["name"]: p}, {})))

    @patch.object(manager, "docker")
    def test_never_control_by_name_alone(self, docker):
        name = PROFILE["name"]
        items = {name: PROFILE}
        for state, action in [("blocked", "restart"), ("blocked", "remove"), ("running", "remove"),
                              ("approved", "exec"), ("running", "deploy")]:
            with self.assertRaises(ValueError):
                manager.apply(items, {name: ("container", state, "none", "")}, name, action)
        docker.assert_not_called()
        manager.apply(items, {name: ("precise-id", "exited", "none", "")}, name, "remove")
        docker.assert_called_once_with("rm", "precise-id")

    @patch.object(manager, "docker")
    def test_collision(self, docker):
        docker.side_effect = ["abc", '[{"Name":"/hotel-addon-site-service","Config":{"Labels":{}},'
                              '"State":{"Status":"running"},"Id":"abc","Image":"sha256:bad","NetworkSettings":{}}]']
        actual = manager.inventory({"site-service": PROFILE})
        self.assertEqual(actual["site-service"][1], "blocked")

    @patch.object(manager, "docker")
    def test_unapproved_network_or_architecture(self, docker):
        import json
        for arch, labels in [("arm64", {"io.casting.appliance.network":"approved"}), ("amd64", {})]:
            docker.side_effect = [json.dumps([dict(Id=PROFILE["image"], Os="linux", Architecture=arch, Config={})]),
                                  json.dumps([dict(Driver="bridge", Internal=True, Labels=labels)])]
            with self.assertRaises(ValueError):
                manager.check_image(dict(PROFILE, network="hotel-net-test"))


class FakeDocker:
    """Remembers what a real Docker would, and refuses what it would refuse."""
    def __init__(self):
        self.boxes, self.nets, self.calls, self.lost = {}, {}, [], False

    def __call__(self, *a):
        self.calls.append(a)
        if a[0] == "ps":
            return "\n".join(self.boxes)
        if a[:2] == ("container", "inspect"):
            return json.dumps([self.boxes[i]["info"] for i in a[2:]])
        if a[:2] == ("image", "inspect"):
            return json.dumps([dict(Id=a[2], Os="linux", Architecture="amd64", Config={})])
        if a[:2] == ("network", "ls"):
            return "\n".join(self.nets)
        if a[:2] == ("network", "inspect"):
            if a[2] not in self.nets:
                raise subprocess.CalledProcessError(1, a)
            return json.dumps([dict(IPAM=dict(Config=[dict(Subnet=self.nets[a[2]])]))])
        if a[:2] == ("network", "rm"):
            assert not any(b["net"] == a[2] and b["info"]["State"]["Status"] == "running" for b in self.boxes.values())
            self.nets.pop(a[2])
            self.lost = False
        elif a[:2] == ("network", "create"):
            self.nets[a[-1]] = a[a.index("--subnet") + 1]
        elif a[0] == "create":
            cid, net = format(len(self.calls), "064x"), a[a.index("--network") + 1]
            assert net == "none" or net in self.nets
            self.boxes[cid] = dict(net=net, args=a, info=dict(Id=cid, Name="/" + a[a.index("--name") + 1], Image=PROFILE["image"], NetworkSettings={},
                State=dict(Status="created"), Config=dict(Labels=dict([a[a.index("--label") + 1].split("=")]))))
            return cid
        elif a[0] == "rm":
            assert self.boxes[a[1]]["info"]["State"]["Status"] != "running"
            del self.boxes[a[1]]
        elif a[0] in ("start", "restart", "stop"):
            if a[0] == "start" and self.lost:
                raise subprocess.CalledProcessError(1, a)
            self.boxes[a[1]]["info"]["State"]["Status"] = "exited" if a[0] == "stop" else "running"
        return ""


class ChosenNetworks(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.docker, root = FakeDocker(), Path(folder.name)
        for name, value in dict(STORE=root, PLAN=root / "ports.plan", docker=self.docker).items():
            p = patch.object(manager, name, value)
            p.start()
            self.addCleanup(p.stop)
        self.gateway({4000: "10.60.0.0/29", 4001: "10.61.0.0/24"})
        for name in ("till-link", "door-link"):
            (root / (name + ".json")).write_text(json.dumps({**PROFILE, "name": name, "network": "console", "data": "/data"}))

    def gateway(self, nets, off=()):
        manager.PLAN.write_text(json.dumps(dict(ports=[dict(portId="port1"), dict(portId="port8", tags=[
            dict(id=i, subnet=s, off=i in off) for i, s in nets.items()])])))

    def row(self, name="till-link"):
        return next(r for r in manager.manage() if r["name"] == name)

    def box(self, name="till-link"):
        return next(b for b in self.docker.boxes.values() if b["info"]["Name"] == "/hotel-addon-" + name)

    def test_chosen_then_switched_on(self):
        self.assertEqual(self.row()["problem"], "choose")
        with self.assertRaisesRegex(ValueError, "network"):
            manager.manage("deploy", "till-link")
        manager.manage("network", "till-link", dict(vlan=4000, address=None))
        self.assertEqual({k: self.row()[k] for k in ("vlan", "address", "problem", "state")},
                         dict(vlan=4000, address="10.60.0.2", problem=None, state="approved"))
        manager.manage("deploy", "till-link")
        made = next(c for c in self.docker.calls if c[:2] == ("network", "create"))
        for part in ("macvlan", "parent=apps.4000", "macvlan_mode=private", "10.60.0.0/29", "10.60.0.1", "io.casting.appliance.network=approved"):
            self.assertIn(part, made)
        args = self.box()["args"]
        self.assertEqual(args[args.index("--ip") + 1], "10.60.0.2")
        # The same address always has the same MAC, so the gateway doesn't see a new device after every change.
        self.assertEqual(args[args.index("--mac-address") + 1], "02:42:0a:3c:00:02")
        self.assertEqual(self.row()["state"], "running")

    def test_moves_a_running_container_and_keeps_its_data(self):
        manager.manage("network", "till-link", dict(vlan=4000, address=None))
        manager.manage("deploy", "till-link")
        manager.manage("network", "till-link", dict(vlan=4001, address="10.61.0.50"))
        self.assertEqual((self.row()["state"], self.row()["address"], self.box()["net"]), ("running", "10.61.0.50", "hotel-apps-vlan4001"))
        self.assertEqual(list(self.docker.nets), ["hotel-apps-vlan4001"])
        self.assertFalse([c for c in self.docker.calls if c[0] == "volume" or "-v" in c])
        manager.manage("stop", "till-link")
        manager.manage("network", "till-link", dict(vlan=4000, address=None))
        self.assertIn(self.row()["state"], ("created", "exited"))

    def test_made_in_the_console_then_given_a_network(self):
        (manager.STORE / "templates").mkdir()
        template = dict(profile={**PROFILE, "name": "connector"}, networks=["none", "console"], bindings=[], services=[])
        (manager.STORE / "templates/connector.json").write_text(json.dumps(template))
        spec = dict(name="pms-east", template="connector", revision=manager.identity(template), memory=64, cpu=.5, network="console", ip="", forwards=[])
        with patch.object(manager, "check_capacity"):
            for more in (dict(ip="10.60.0.5"), dict(forwards=[dict(bind="127.0.0.1", host=20000, target=80, protocol="tcp")])):
                with self.assertRaisesRegex(ValueError, "on the gateway"):
                    manager.manage("create", None, {**spec, **more})
            manager.manage("create", None, spec)
        self.assertEqual((self.row("pms-east")["problem"], self.row("pms-east")["managed"], self.docker.boxes), ("choose", True, {}))
        manager.manage("network", "pms-east", dict(vlan=4000, address=None))
        manager.manage("deploy", "pms-east")
        self.assertEqual(self.row("pms-east")["state"], "running")
        manager.manage("stop", "pms-east")
        manager.manage("remove", "pms-east")
        self.assertNotIn("pms-east", [r["name"] for r in manager.manage()])
        self.assertEqual(list(manager.STORE.glob("**/pms-east*")), [])

    def test_refuses_what_would_not_work(self):
        manager.manage("network", "door-link", dict(vlan=4000, address="10.60.0.3"))
        for vlan, address in [(4002, None), (4000, "10.60.0.1"), (4000, "10.60.0.3"), (4000, "10.60.0.7"), (4000, "10.61.0.9"), (4000, "x"), ("4000", None), (True, None)]:
            with self.subTest(vlan=vlan, address=address), self.assertRaises(ValueError):
                manager.manage("network", "till-link", dict(vlan=vlan, address=address))
        with self.assertRaises(ValueError):
            manager.manage("network", "till-link", dict(vlan=4000, address=None, image="other"))
        with self.assertRaises(ValueError):
            manager.manage("network", "nobody", dict(vlan=4000, address=None))
        self.assertEqual(self.row()["problem"], "choose")

    def test_says_when_the_gateway_changed(self):
        for name in ("till-link", "door-link"):
            manager.manage("network", name, dict(vlan=4000, address=None))
            manager.manage("deploy", name)
        self.gateway({4000: "10.60.0.0/29"}, off=[4000])
        self.assertEqual(self.row()["problem"], "gone")
        self.gateway({4000: "10.70.0.0/29"})
        self.assertEqual(self.row()["problem"], "changed")
        with self.assertRaisesRegex(ValueError, "network"):
            manager.manage("restart", "till-link")
        # Docker keeps one range for each VLAN, so everything on it moves together.
        manager.manage("network", "till-link", dict(vlan=4000, address=None))
        self.assertEqual([(self.row(n)["state"], self.row(n)["problem"]) for n in ("till-link", "door-link")], [("running", None)] * 2)
        self.assertEqual({self.row(n)["address"] for n in ("till-link", "door-link")}, {"10.70.0.2", "10.70.0.3"})

    def test_a_removed_network_can_still_be_switched_off(self):
        manager.manage("network", "till-link", dict(vlan=4000, address=None))
        manager.manage("deploy", "till-link")
        self.gateway({})
        manager.manage("stop", "till-link")
        manager.manage("remove", "till-link")
        manager.manage("revoke", "till-link")
        self.assertEqual([p.name for p in manager.STORE.glob("till-link*")], [])

    def test_comes_back_after_a_power_cut(self):
        for name in ("till-link", "door-link"):
            manager.manage("network", name, dict(vlan=4000, address=None))
            manager.manage("deploy", name)
        manager.manage("stop", "door-link")
        # Docker started before the network was there: it gave up on the container and lost the network.
        self.box()["info"]["State"]["Status"] = "exited"
        self.docker.lost = True
        manager.repair(0)
        self.assertEqual([self.row(n)["state"] for n in ("till-link", "door-link")], ["running", "exited"])
        # The power went while a container was being moved, so there is none.
        self.docker.boxes = {i: b for i, b in self.docker.boxes.items() if "door" in b["info"]["Name"]}
        manager.repair(0)
        self.assertEqual(self.row()["state"], "running")

import importlib.util
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("workloads", Path(__file__).resolve().parents[1] / "workloads/manager.py")
manager = importlib.util.module_from_spec(spec)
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
                manager.apply(items, {name: ("container", state, "none")}, name, action)
        docker.assert_not_called()
        manager.apply(items, {name: ("precise-id", "exited", "none")}, name, "remove")
        docker.assert_called_once_with("rm", "precise-id")

    @patch.object(manager, "docker")
    def test_collision(self, docker):
        docker.side_effect = ["abc", '[{"Name":"/hotel-addon-site-service","Config":{"Labels":{}},'
                              '"State":{"Status":"running"},"Id":"abc","Image":"sha256:bad"}]']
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

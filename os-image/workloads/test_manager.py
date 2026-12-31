import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import manager


class Workloads(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        store = patch.object(manager, "STORE", Path(folder.name))
        store.start()
        self.addCleanup(store.stop)
        self.base = dict(name="example", image="sha256:" + "a"*64, uid=1000, memory=256,
                         cpu=.5, args=["app"], env={"PRIVATE_CONFIG": "hidden"})
        template = dict(profile=self.base, networks=["hotel-net-test", "none"], bindings=["127.0.0.1"],
                        services=[dict(label="Example", protocol="tcp", target=8080),
                                  dict(label="Status", protocol="udp", target=8081)])
        manager.save(manager.STORE / "templates/example.json", template)
        self.spec = dict(name="east", template="example", revision=manager.identity(template),
                         network="hotel-net-test", ip="172.29.99.8", memory=128, cpu=.25,
                         forwards=[dict(bind="127.0.0.1", protocol=svc["protocol"], target=svc["target"],
                                        host=23456) for svc in template["services"]])

    def test_admission(self):
        p = manager.instantiate(self.spec)
        cmd = manager.create_args(p)
        self.assertIn("127.0.0.1:23456:8080/tcp", cmd)
        self.assertIn("127.0.0.1:23456:8081/udp", cmd)
        self.assertIn("--read-only", cmd)
        self.assertIn("--cap-drop=ALL", cmd)
        self.assertIn("172.29.99.8", cmd)
        self.assertNotIn("hidden", json.dumps(manager.manage("templates")))
        for key, value in (("name", "../escape"), ("ip", "bad"), ("memory", 512), ("cpu", 2),
                           ("network", "host"), ("network", "none"), ("network", "hotel-net-other"),
                           ("args", ["other"]), ("revision", "0"*64), ("env", {})):
            with self.subTest(field=key), self.assertRaises(ValueError):
                manager.instantiate({**self.spec, key: value})
        for arg in (dict(host=22), dict(bind="0.0.0.0"), dict(bind="10.1.1.1"), dict(target=80)):
            with self.assertRaises(ValueError):
                manager.instantiate({**self.spec, "forwards": [{**self.spec["forwards"][0], **arg}]})

    @patch.object(manager, "check_image")
    @patch.object(manager, "inventory", return_value={})
    @patch.object(manager, "docker", return_value="a"*64)
    @patch.object(Path, "read_text", return_value="MemTotal: 4096000 kB")
    def test_no_disruption(self, _, docker, inventory, check):
        manager.manage("create", profile=self.spec)
        self.assertEqual(docker.call_count, 1)
        self.assertEqual(docker.call_args.args[0], "create")
        for spec in (self.spec, {**self.spec, "name":"south"}, {**self.spec, "name":"west", "ip":""}):
            with self.assertRaises(ValueError):
                manager.manage("create", profile=spec)
        self.assertEqual(docker.call_count, 1)
        inventory.return_value = {"east": ("abc", "running", "none", "")}
        with self.assertRaises(ValueError):
            manager.manage("remove", "east")
        manager.manage("stop", "east")
        docker.assert_called_with("stop", "abc")
        inventory.return_value = {"east": ("abc", "exited", "none", "")}
        manager.manage("remove", "east")
        docker.assert_called_with("rm", "abc")
        self.assertEqual(manager.profiles(), {})

    @patch.object(manager, "docker", side_effect=["", '[{"NetworkSettings":{"Ports":{}}}]', ""])
    def test_missing_forward_stops_only_new_container(self, docker):
        with self.assertRaisesRegex(ValueError, "Forwarding failed"):
            manager.start_checked("new-id", self.spec)
        docker.assert_called_with("stop", "new-id")


if __name__ == "__main__":
    unittest.main()

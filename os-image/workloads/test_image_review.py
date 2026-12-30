"""Exercise the real review store. Only Docker calls are mocked."""
import base64
import io
import json
import tarfile
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import image_review as review
import manager


def archive():
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w") as tar:
        def add(name, value):
            entry = tarfile.TarInfo(name)
            entry.size = len(value)
            tar.addfile(entry, io.BytesIO(value))
        add("manifest.json", json.dumps([dict(Config="config", Layers=["layer"],
                                              RepoTags=["running:latest"])]).encode())
        config = dict(os="linux", architecture="amd64", config=dict(Cmd=["hello"]),
                      rootfs=dict(diff_ids=["sha256:" + review.digest(b"ok")]))
        add("config", json.dumps(config).encode())
        add("layer", b"ok")
    return out.getvalue()


class ReviewTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        store = patch.object(manager, "STORE", Path(temp.name))
        store.start()
        self.addCleanup(store.stop)
        self.data = archive()
        self.base = dict(name="example", uid=1000, cpu=.5, memory=128, size=len(self.data),
                         vlan=None, rules=[])
        self.key = self.send("begin", **self.base)["id"]

    def send(self, action, user="one", **fields):
        return manager.manage("review", profile=dict(actor=dict(id=user, name=user),
                                                     action=action, **fields))

    def stage(self):
        args = dict(id=self.key, offset=0, data=base64.b64encode(self.data).decode())
        with self.assertRaises(ValueError):
            self.send("chunk", "two", **args)
        self.send("chunk", **args)
        with self.assertRaises(ValueError):
            self.send("chunk", **args)
        return self.send("finish", id=self.key)["sha256"]

    @patch.object(manager, "check_image")
    @patch.object(manager, "docker")
    def test_two_distinct_users_no_tags_no_start(self, docker, check):
        sha = self.stage()
        self.assertTrue(self.send("list")["pending"][0]["mine"])
        for actor, value in (("one", sha), ("two", "0"*64)):
            with self.assertRaises(ValueError):
                self.send("approve", actor, id=self.key, sha256=value)
        docker.assert_not_called()

        def load(*args):
            self.assertEqual(args[:3], ("image", "load", "--input"))
            with tarfile.open(args[3]) as tar:
                self.assertEqual(json.load(tar.extractfile("manifest.json"))[0]["RepoTags"], [])

        docker.side_effect = load
        self.send("approve", "two", id=self.key, sha256=sha)
        docker.assert_called_once()
        self.assertEqual(manager.catalog()["example"]["networks"], ["none"])
        self.assertEqual(self.send("list")["pending"], [])
        with self.assertRaises(ValueError):
            self.send("approve", "two", id=self.key, sha256=sha)

    def test_changed_file_and_corrupt_layer(self):
        sha = self.stage()
        bad = self.data.replace(b"ok", b"no")
        (manager.STORE / "review" / (self.key+".tar")).write_bytes(bad)
        with self.assertRaisesRegex(ValueError, "Staged file changed"):
            self.send("approve", "two", id=self.key, sha256=sha)
        with self.assertRaisesRegex(ValueError, "Layer mismatch"):
            review.prepare(manager.STORE / "review" / (self.key+".tar"), io.BytesIO(), "amd64")
        self.send("reject", id=self.key)
        self.assertFalse(list((manager.STORE / "review").iterdir()))


    def test_start_requires_confirmed_ordered_policy(self):
        path = manager.STORE / "ports.json"
        zone = dict(trunk="port3", vlan=405, address="172.30.45.12/24")
        rule = dict(action="accept", via="port5", source="10.10.40.0/24", protocol="tcp", target=9080)
        forward = dict(rule, action="forward", host=24055, via="port1", source="192.0.2.10/32")
        spec = dict(zone=zone, rules=[dict(rule, action="drop"), rule, forward])
        tag = dict(id=405, subnet="172.30.45.0/24", dhcp=False, service="LAN", internet=False)
        plan = dict(ports=[dict(portId="port3", role="VLAN_TRUNK", vlanIds=[405], tags=[tag])],
                    addressLists=[dict(name="source",entries=[rule["source"]]),
                                  dict(name="pms",entries=["172.30.45.12"])],
                    rules=[{"from":"port5","to":"vlan405","sourceList":"source","destinationList":"pms",
                            "action":action,"protocol":"tcp","port":9080} for action in ("drop","accept")],
                    forwards=[dict(wan="port1", protocol="tcp", port=24055, to="172.30.45.12",
                                   targetNetwork="vlan405", toPort=9080, sources=[forward["source"]])])
        path.write_text(json.dumps(plan))
        review.check_policy(spec, path)
        for invalid in (dict(plan, rules=list(reversed(plan["rules"]))),
                        dict(plan, forwards=[dict(plan["forwards"][0], sources=[])]),
                        dict(plan, ports=[])):
            path.write_text(json.dumps(invalid))
            with self.assertRaises(ValueError):
                review.check_policy(spec, path)
        path.write_text(json.dumps(plan))
        path.with_suffix(".json.pending").touch()
        with self.assertRaises(ValueError):
            review.check_policy(spec, path)

    def test_network_guards(self):
        with self.assertRaisesRegex(ValueError, "Unapproved VLAN"):
            self.send("begin", **{**self.base, "name":"second", "vlan":42})
        rule = dict(via="port1", protocol="tcp", host=21000, action="forward",
                    target=8080, source="10.12.1.10/32")
        zone = dict(vlan=405)
        review.authorize(zone, [rule])
        for rules in ([rule,rule],[dict(rule, source="0.0.0.0/0")],
                      [dict(rule,via="vlan405")],[dict(rule,host=80)]):
            with self.assertRaises(ValueError):
                review.authorize(zone, rules)

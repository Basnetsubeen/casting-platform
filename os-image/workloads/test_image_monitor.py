import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import image_monitor as monitor
import image_security as security
import manager
import refresh_feed

IMAGE = "sha256:" + "a" * 64
ENGINE = "sha256:" + "b" * 64


class ImageMonitor(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        for obj, attr, value in ((manager,"STORE",self.root), (security,"ROOT",self.root)):
            change = patch.object(obj, attr, value)
            change.start()
            self.addCleanup(change.stop)
        (self.root/"trivy.id").write_text(ENGINE)
        self.stamp = int(time.time()) - 1800
        self.feed("db", self.stamp)
        profile = dict(name="demo", image=IMAGE, uid=1000, memory=64, cpu=.25)
        manager.save(self.root/"templates/demo.json",
                     dict(profile=profile, networks=["none"], bindings=[], services=[]))
        manager.save(self.root/"instances/example.json", dict(profile,name="example"))

    def feed(self, name, stamp):
        db = self.root/name
        db.mkdir()
        updated = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(stamp)) + ".123456789Z"
        (db/"metadata.json").write_text(json.dumps({"UpdatedAt":updated}))
        (db/"trivy.db").touch()
        return db

    def scan(self, passed):
        return dict(image=IMAGE,scanner=ENGINE,scanned=int(time.time()),database=security.status(),
                    passed=passed,counts={"HIGH":int(not passed)},unsupported=False,
                    findings=[] if passed else ["CVE-test"])

    def test_retire_requires_matching_blocked_unused_template(self):
        def retire(image=IMAGE):
            return manager.manage("review", profile={"action":"retire", "name":"demo",
                "image":image, "actor":{"id":"operator","name":"operator"}})
        with self.assertRaises(ValueError):
            retire()
        with patch.object(monitor, "inspect", return_value=self.scan(False)):
            self.assertTrue(monitor.cycle(manager))
        with self.assertRaises(ValueError):
            retire()
        (self.root/"instances/example.json").unlink()
        with self.assertRaises(ValueError):
            retire(ENGINE)
        with patch.object(manager, "docker") as docker:
            self.assertEqual(retire()["image"], IMAGE)
            docker.assert_not_called()
        self.assertEqual(manager.catalog(), {})
        self.assertEqual(len(list((self.root/"retired").glob("demo-*.json"))),1)

    def test_fleet_summary_excludes_private_review_fields(self):
        with patch.object(monitor, "inspect", return_value=self.scan(False)):
            self.assertTrue(monitor.cycle(manager))
        row, = manager.manage("review", profile={"action": "monitor"})
        self.assertEqual(set(row), {"image","names","scanned","database","state",
                                    "counts","unsupported","findings"})
        self.assertEqual(row["findings"], ["CVE-test"])
        self.assertCountEqual(row["names"], ["template · demo", "profile · example"])

    def test_daily_and_manual_deduplication_and_retained_results(self):
        with patch.object(monitor, "inspect",return_value=self.scan(False)) as inspect:
            self.assertTrue(monitor.cycle(manager))
            self.assertFalse(monitor.cycle(manager))
            inspect.assert_called_once()
            row, = monitor.overview(manager)
            self.assertEqual(row["state"],"review")
            self.assertEqual(len(row["names"]),2)
            with self.assertRaises(ValueError):
                monitor.queue(manager, ENGINE)
            monitor.queue(manager, IMAGE)
            with self.assertRaises(ValueError):
                monitor.queue(manager, IMAGE)
            inspect.side_effect = OSError()
            self.assertTrue(monitor.cycle(manager))
            self.assertFalse(monitor.cycle(manager))
            row, = monitor.overview(manager)
            self.assertEqual(row["state"],"failed")
            self.assertEqual(row["findings"],["CVE-test"])
            with self.assertRaises(ValueError):
                monitor.guard(manager, IMAGE)
            with patch.object(manager, "docker",return_value="") as docker:
                manager.apply(manager.profiles(), {"example":("id","running",None,None)},"example","stop")
                docker.assert_called_once_with("stop","id")
            inspect.side_effect = None
            inspect.return_value = self.scan(True)
            monitor.queue(manager, IMAGE)
            monitor.cycle(manager)
            monitor.guard(manager, IMAGE)
            self.assertEqual(monitor.overview(manager)[0]["state"],"clear")
            with patch.object(time,"time",return_value=time.time()+monitor.INTERVAL+2):
                self.assertTrue(monitor.cycle(manager))

    @patch.object(refresh_feed, "probe")
    def test_verified_update_only_and_automatic_rescan(self, probe):
        with patch.object(monitor,"inspect",return_value=self.scan(True)) as inspect:
            monitor.cycle(manager)
            candidate = self.feed("candidate",self.stamp + 1200)
            probe.side_effect = RuntimeError()
            with self.assertRaises(RuntimeError):
                refresh_feed.activate(candidate, "sample", ENGINE)
            self.assertEqual(security.status(), self.stamp)
            probe.side_effect = None
            refresh_feed.activate(candidate, "sample", ENGINE)
            self.assertEqual(security.status(),self.stamp + 1200)
            self.assertEqual(monitor.overview(manager)[0]["state"],"pending")
            inspect.return_value = self.scan(False)
            self.assertTrue(monitor.cycle(manager))
            self.assertEqual(monitor.overview(manager)[0]["state"],"review")
            for age in (1, 300000):
                with self.assertRaises(ValueError):
                    refresh_feed.activate(self.feed(str(age), self.stamp-age), "sample", ENGINE)
            self.assertEqual(security.status(), self.stamp+1200)

    def test_feed_failure_never_shows_clear(self):
        with patch.object(monitor,"inspect",return_value=self.scan(True)):
            monitor.cycle(manager)
        (self.root/"active-feed").write_text("../not-a-feed")
        self.assertEqual(monitor.overview(manager)[0]["state"],"stale")
        with self.assertRaises(ValueError):
            monitor.queue(manager, IMAGE)
        self.assertFalse(monitor.cycle(manager))

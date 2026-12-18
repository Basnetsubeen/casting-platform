"""No real service manager, hardware access or alert delivery."""
import importlib.machinery
import importlib.util
import json
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

file = Path(__file__).resolve().parents[1] / "live-build-config/config/includes.chroot/usr/local/sbin/casting-monitor"
loader = importlib.machinery.SourceFileLoader("watch", str(file))
watch = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
loader.exec_module(watch)


class TestMonitor(unittest.TestCase):
    def test_resource_report(self):
        import tempfile
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder)
            missing = watch.resources("unrelated=private", False, base, base)
            self.assertIsNone(missing["memoryFree"])
            self.assertIsNone(missing["confirmed"])
            (base / "proc").mkdir()
            (base / "etc").mkdir()
            (base / "proc/meminfo").write_text("MemTotal: 10000 kB\nMemAvailable: 901 kB\n")
            (base / "proc/uptime").write_text("123.4 200")
            release = base / "etc/casting-release"
            release.write_text("2.3.0")
            sample = watch.resources("rauc.slot=B private=secret", False, base, base)
            self.assertEqual(sample["slot"], "B")
            self.assertFalse(sample["confirmed"])
            self.assertEqual(sample["memoryFree"], 9)
            self.assertEqual(sample["uptime"], 123)
            self.assertEqual(sample["release"], "2.3.0")
            self.assertNotIn("secret", json.dumps(sample))
            release.write_text("invalid release")
            self.assertIsNone(watch.resources("", False, base, base)["release"])

    def setUp(self):
        self.now = 10000
        self.data = {}
        self.calls = []
        self.persisted = []

    def cycle(self, *down, paused=False, error=False):
        self.now += 30

        def execute(*cmd, **kwargs):
            self.assertEqual(self.persisted[-1]["events"][0]["action"], "requested")
            self.calls.append(cmd)
            if error:
                raise subprocess.TimeoutExpired(cmd, 10)

        watch.cycle(self.data, {n: n not in down for n in watch.TARGETS}, self.now, paused,
                    lambda data: self.persisted.append(json.loads(json.dumps(data))),
                    lambda name: ["restart", name], execute)
        self.data = self.persisted[-1]

    def test_transient_and_recheck(self):
        self.cycle("casting-proxy")
        self.cycle()
        for _ in range(2):
            self.cycle("casting-proxy")
        self.assertFalse(self.calls)
        self.cycle("casting-proxy")
        self.assertEqual(self.calls, [("restart", "casting-proxy")])
        self.cycle()
        self.assertIn("incident", self.data["services"]["casting-proxy"])
        self.cycle()
        self.assertEqual([e["action"] for e in self.data["events"]], ["restored","submitted","requested","failed"])

    def test_cooldown_and_budget_survive_reload(self):
        for _ in range(12):
            self.cycle("iptv-hls", error=True)
        self.assertEqual(len(self.calls), 1)
        self.cycle("iptv-hls", error=True)
        self.assertEqual(len(self.calls), 2)
        for _ in range(100):
            self.cycle("iptv-hls")
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(self.data["events"][0]["action"], "rejected")

    def test_docker_deadline_does_not_record_rejection_or_resubmit(self):
        def delayed(*cmd, timeout):
            self.assertEqual(timeout, 32)
            self.calls.append(cmd)
            raise subprocess.TimeoutExpired(cmd, timeout)

        command = ["docker", "restart", "--time", "10", "a" * 64]
        for i in range(6):
            self.now += 30
            watch.cycle(self.data, {n: n != "casting-proxy" or i >= 4 for n in watch.TARGETS},
                        self.now, False, lambda data: None, lambda name: command, delayed)
        self.assertEqual(self.calls, [tuple(command)])
        self.assertEqual([e["action"] for e in self.data["events"]], ["restored", "requested", "failed"])
        self.assertEqual(len(self.data["services"]["casting-proxy"]["attempts"]), 1)

    def test_explicit_docker_error_is_still_rejected(self):
        def failed(*cmd, timeout):
            raise subprocess.CalledProcessError(1, cmd)

        for _ in range(3):
            self.now += 30
            watch.cycle(self.data, {n: n != "casting-proxy" for n in watch.TARGETS}, self.now, False,
                        lambda data: None, lambda name: ["docker", "restart", "a" * 64], failed)
        self.assertEqual(self.data["events"][0]["action"], "rejected")

    def test_no_restart_storm_or_interruption_in_maintenance(self):
        for _ in range(5):
            self.cycle("backend","iptv-probe","portal-service")
            self.cycle("backend", paused=True)
        self.assertFalse(self.calls)
        self.now += 1000
        self.cycle("backend")
        self.assertFalse(self.calls)

    def test_restart_requires_three_new_failures_after_boot_confirmation(self):
        for _ in range(4):
            self.cycle("backend", paused=True)
        self.cycle("backend")
        self.cycle("backend")
        self.assertFalse(self.calls)
        self.cycle("backend")
        self.assertEqual(self.calls, [("restart", "backend")])
        self.cycle("backend", paused=True)
        for _ in range(3):
            self.cycle("backend")
        self.assertEqual(len(self.calls), 1, "A hold must not erase the restart budget")

    def test_no_restart_for_infrastructure_or_active_gateway(self):
        for _ in range(4):
            self.cycle("nftables", "dnsmasq")
        self.assertFalse(self.calls)
        with patch.object(watch, "run", return_value="active"):
            self.assertIsNone(watch.recovery_command("network-config-service"))
            self.assertIsNone(watch.recovery_command("unknown"))
        with patch.object(watch, "run", return_value="failed"):
            self.assertEqual(watch.recovery_command("network-config-service"),
                             ["systemctl","start","--no-block","network-config-service.service"])
        with patch.object(watch, "run", return_value="inactive"):
            self.assertIsNone(watch.recovery_command("portal-service"))

    def test_container_selection(self):
        cid = "b" * 64
        for state in ("exited","paused","restarting","running"):
            with patch.object(watch, "run", side_effect=[cid,state]):
                self.assertEqual(watch.recovery_command("cms"),
                                 ["docker","restart","--time","10",cid] if state == "running" else None)

    def test_container_scope_and_ambiguity(self):
        with patch.object(watch, "run", return_value="b"*64 + "\n" + "c"*64) as lookup:
            self.assertIsNone(watch.recovery_command("casting-proxy"))
            args = lookup.call_args.args
            self.assertIn("label=com.docker.compose.project=casting-platform", args)
            self.assertIn("label=com.docker.compose.service=casting-proxy", args)
            self.assertIn("label=com.docker.compose.oneoff=False", args)
            self.assertEqual(lookup.call_count, 1)

    def test_malformed_or_missing_service(self):
        with patch.object(watch, "run", return_value="{}"):
            self.assertFalse(watch.probe("casting-proxy"))
        with patch.object(watch, "run", side_effect=OSError()):
            self.assertFalse(watch.probe("iptv-hls"))
        with patch.object(watch, "run", return_value='{"running":0}'):
            self.assertTrue(watch.probe("iptv-hls"))

    def test_notifications_deduplicate_retry_and_resolve(self):
        out = []
        config = {"url":"https://test.invalid","property":"Demo"}
        for _ in range(2):
            self.cycle("backend")
        watch.notify(self.data, config, lambda *_: (_ for _ in ()).throw(OSError()))
        def deliver():
            watch.notify(self.data, config, lambda url, payload: out.append(payload))
        deliver()
        self.assertFalse(out)
        for _ in range(6):
            self.cycle("backend")
            deliver()
        self.assertEqual(len(out),1)
        self.assertEqual(out[0]["open"], ["backend"])
        self.cycle()
        self.cycle()
        deliver()
        self.assertEqual(out[1]["restored"], ["backend"])
        with self.assertRaises(ValueError):
            watch.post_alert("http://test.invalid", {})


if __name__ == "__main__":
    unittest.main()

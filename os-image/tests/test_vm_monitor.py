"""Check the VM acceptance test against a delayed watchdog snapshot."""
from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock, patch

runner = runpy.run_path(str(Path(__file__).with_name("full-appliance.py")))
active_monitor = runner["active_monitor"]


class MonitorReadinessTest(unittest.TestCase):
    @patch("time.sleep")
    def test_catalog_transient_timeout(self, sleep):
        rows = [dict(service=s, state="healthy", enabled=True) for s in ("snmp", "radius", "pms")]
        unavailable = [dict(service="snmp", state="unavailable"), *rows[1:]]
        api = Mock(side_effect=[unavailable, rows])
        self.assertEqual(runner["catalog_rows"](api), rows)
        sleep.assert_called_once_with(4)

    @patch("time.monotonic", side_effect=[0, 101])
    def test_catalog_persistent_timeout(self, clock):
        rows = [dict(service=s, state="unavailable") for s in ("snmp", "radius", "pms")]
        with self.assertRaisesRegex(AssertionError, "radius"):
            runner["catalog_rows"](Mock(return_value=rows))

    @patch.object(Path, "exists", return_value=False)
    @patch("time.sleep")
    def test_wait_for_active_fresh_reading(self, sleep, exists):
        api = Mock(side_effect=[dict(stale=False, recovery="paused"), dict(stale=True, recovery="active"),
                                dict(stale=False, recovery="active")])
        self.assertEqual(active_monitor(api), dict(stale=False, recovery="active"))
        self.assertEqual(sleep.call_count, 2)

    @patch.object(Path, "exists", return_value=False)
    @patch("time.sleep")
    @patch("time.monotonic", side_effect=[0, 3, 90])
    def test_lingering_pause_fails(self, clock, sleep, exists):
        with self.assertRaisesRegex(AssertionError, "did not become active"):
            active_monitor(Mock(return_value=dict(stale=False, recovery="paused")))
        sleep.assert_called_once()

    @patch.object(Path, "exists", return_value=False)
    @patch("time.sleep")
    def test_wait_until_all_required_services_are_healthy(self, sleep, exists):
        def sample(state):
            return dict(stale=False, recovery="active", services=[dict(id="backend", state=state)])

        api = Mock(side_effect=[sample("down"), sample("up")])
        self.assertEqual(active_monitor(api, {"backend"}), sample("up"))
        sleep.assert_called_once()

    @patch.object(Path, "exists", return_value=False)
    @patch("time.monotonic", side_effect=[0, 240])
    def test_missing_service_times_out(self, clock, exists):
        api = Mock(return_value=dict(stale=False, recovery="active", services=[]))
        with self.assertRaisesRegex(AssertionError, "backend"):
            active_monitor(api, {"backend"})

    @patch.object(Path, "exists", return_value=False)
    @patch("time.sleep")
    def test_wait_for_previous_episode_to_clear_before_fault_injection(self, sleep, exists):
        def sample(service):
            return dict(stale=False, recovery="active", services=[dict(id="proxy", name="Cast", state="up")],
                        open=[dict(title=service + " needs attention")])

        api = Mock(side_effect=[sample("Cast"), sample("Other")])
        self.assertEqual(active_monitor(api, {"proxy"}, wait_for_clear=True), sample("Other"))
        sleep.assert_called_once()

    @patch.object(Path, "exists", return_value=False)
    @patch("time.monotonic", side_effect=[0, 240])
    def test_existing_incident_blocks_fault_injection(self, clock, exists):
        api = Mock(return_value=dict(stale=False, recovery="active",
                                     services=[dict(id="proxy", name="Cast", state="up")],
                                     open=[dict(title="Cast needs attention")]))
        with self.assertRaisesRegex(AssertionError, "proxy"):
            active_monitor(api, {"proxy"}, wait_for_clear=True)

    def test_freeze_and_resume_the_actual_proxy_worker(self):
        signal = runner["signal_proxy"]
        for sig in ("STOP", "CONT"):
            with patch.dict(signal.__globals__, run=Mock()) as helper:
                signal("fixture", sig, True)
                helper["run"].assert_called_once_with("docker", "kill", "--signal", sig, "fixture")
                helper["run"].reset_mock()
                signal("fixture", sig, False)
                args = helper["run"].call_args.args
                self.assertEqual(args[:3], ("docker", "exec", "fixture"))
                self.assertEqual(args[-1], sig)

    def test_late_docker_recovery_needs_independent_evidence(self):
        verified = runner["verified_restart"]
        late = ["failed", "requested", "restored"]
        self.assertTrue(verified("casting-proxy", late, 1, True))
        self.assertFalse(verified("casting-proxy", late, 1, False))
        self.assertFalse(verified("casting-proxy", late, 2, True))
        self.assertFalse(verified("iptv-probe", late, 1, True))
        self.assertFalse(verified("casting-proxy", ["failed", "requested", "rejected", "restored"], 1, True))

    @patch("time.sleep")
    def test_wait_for_other_services_before_suspension(self, sleep):
        def sample(successes, incident=None):
            return {"services": {"backend": {"ok": True, "successes": 5},
                                 "iptv-hls": {"ok": True, "successes": successes, "incident": incident}}}
        report = Mock(side_effect=[sample(1), sample(2, 123), sample(3)])
        self.assertEqual(runner["settled_watchdog"](report), sample(3))
        self.assertEqual(sleep.call_count, 2)

    @patch("time.monotonic", side_effect=[0, 320])
    def test_persistent_failure_blocks_vm_drill(self, clock):
        report = Mock(return_value={"services": {"backend": {"ok": False}}})
        with self.assertRaisesRegex(AssertionError, "backend"):
            runner["settled_watchdog"](report)

    def test_explicit_maintenance_stops_checks(self):
        for folder in ("/etc", "/run"):
            with self.subTest(folder=folder), patch.object(Path, "exists", lambda p: str(p.parent) == folder):
                api = Mock(return_value=dict(stale=False, recovery="active"))
                with self.assertRaisesRegex(AssertionError, "Maintenance hold"):
                    active_monitor(api)
                api.assert_not_called()


if __name__ == "__main__":
    unittest.main()

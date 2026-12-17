"""Exercise the real boot gate with a fake init system and temporary boot state."""
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

AB = Path(__file__).resolve().parents[1] / "ab"
STUBS = r"""
# Only commands required by this test may run. In particular, never use host systemctl.
mountpoint() { return 0; }
sync() { :; }
sleep() { SECONDS=$((SECONDS+400)); }
curl() { echo '{"ok":true,"ready":true}'; }
timeout() { shift; "$@"; }
rauc() { echo "$*" >> actions; }
grub-editenv() {
  if [[ $2 = set ]]; then echo "$*" >> actions; else cat state; fi
}
journalctl() { return 0; }
systemctl() {
  case "$1" in
    is-failed)
      if [[ $3 = casting-monitor.service ]]; then
        [[ $scenario = monitor-failed ]]
      elif [[ $3 = casting-backup-health.service ]]; then
        [[ $scenario = backup-failed ]]
      else
        [[ $scenario = fault && " $* " = *" iptv-hls "* ]]
      fi ;;
    is-active)
      if [[ $2 = casting-platform.service && $scenario = skipped && ! -e restarted ]]; then
        echo inactive
        return 3
      fi
      if [[ $3 = casting-platform && $scenario = skipped ]]; then
        [[ -e restarted ]]
      else
        return 0
      fi ;;
    list-jobs|--failed) : ;;
    --no-block)
      echo "$*" >> actions
      if [[ $2 = start ]]; then touch restarted; fi ;;
    *) exit 80 ;;
  esac
}
"""


class StartupTest(unittest.TestCase):
    def run_boot(self, scenario, fallback=True, resilient=False):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            (tmp / "cmdline").write_text("root=PARTLABEL=casting-root-a rauc.slot=A rw" + (" casting.resilient=1" if resilient else "") + "\n")
            (tmp / "version").write_text("1.0.3\n")
            (tmp / "state").write_text(f"ORDER=A B\nB_OK={int(fallback)}\nB_TRY=0\n")
            (tmp / "actions").touch()
            if scenario != "pending":
                (tmp / "casting-backup-health-ready").touch()
            if scenario != "monitor-pending":
                (tmp / "casting-monitor").mkdir()
                (tmp / "casting-monitor/ready").touch()
            script = (AB / "casting-boot-health").read_text()
            for source, target in [("/proc/cmdline", "cmdline"), ("/etc/casting-release", "version"),
                                   ("/srv/casting/rauc/boot.log", "./boot.log"), ("/run/", "./")]:
                script = script.replace(source, target)
            result = subprocess.run(["bash", "-c", STUBS + script], cwd=d, timeout=10,
                                    env=dict(os.environ, scenario=scenario), capture_output=True, text=True)
            actions = (tmp / "actions").read_text().splitlines()
            confirmed = (tmp / "casting-slot-confirmed").exists()
            self.assertEqual(result.returncode, 0 if confirmed else 1, result.stderr)
            return confirmed, actions

    def test_resilient_boot(self):
        healthy, actions = self.run_boot("healthy", resilient=True)
        self.assertTrue(healthy)
        self.assertEqual(actions[0], "status mark-good")
        self.assertIn("set boot_fail_count=0 boot_pending=0 repair_attempted=0 confirmed_A=1.0.3 last_good=A",
                      actions[1])
        self.assertEqual(self.run_boot("fault", fallback=False, resilient=True), (False, ["--no-block reboot"]))

    def test_dependency_skipped(self):
        self.assertEqual(self.run_boot("skipped"),
                         (True, ["--no-block start casting-platform.service", "status mark-good"]))

    def test_healthy(self):
        self.assertEqual(self.run_boot("healthy"), (True, ["status mark-good"]))

    def test_reject_incomplete_backup_check_and_persistent_iptv_failure(self):
        for scenario in ("pending", "monitor-pending", "monitor-failed", "backup-failed", "fault"):
            with self.subTest(scenario=scenario):
                self.assertEqual(self.run_boot(scenario),
                                 (False, ["status mark-bad", "--no-block reboot"]))

    def test_do_not_reboot_without_fallback(self):
        self.assertEqual(self.run_boot("fault", False), (False, []))


if __name__ == "__main__":
    unittest.main()

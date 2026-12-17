"""No block devices, mounts, or host service manager calls."""
import importlib.machinery
import importlib.util
import tempfile
import unittest
from contextlib import nullcontext
from pathlib import Path
from unittest.mock import patch, Mock

script = Path(__file__).resolve().parents[1] / "ab/recovery/casting-recovery"
loader = importlib.machinery.SourceFileLoader("recovery", str(script))
recovery = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
loader.exec_module(recovery)
real_run = recovery.run


class RecoveryTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        for name in ("casting-vmlinuz", "casting-initrd", "release"):
            (self.root/"boot").mkdir(exist_ok=True)
            (self.root/"boot"/name).touch()
        (self.root/"etc").mkdir()
        (self.root/"etc/casting-release").write_text("1.0.0")
        self.state = dict(ORDER="A B", last_attempt="A", A_OK="1", B_OK="1", confirmed_B="1.0.0")
        for name in ("output", "offline", "mounted", "env_read", "set_env", "diagnoses",
                     "confirm", "reboot", "log", "run"):
            mock = self.enterContext(patch.object(recovery, name))
            setattr(self, name, mock)
        self.enterContext(patch.object(recovery, "devices", recovery.LABEL, create=True))
        self.env_read.return_value = self.state
        self.mounted.side_effect = lambda *args: nullcontext(self.root)
        self.run.return_value = ("", 0)

    def test_repair_requires_verified_change_and_has_one_retry(self):
        with patch.object(recovery, "boot_files", return_value=False), \
             patch.object(recovery, "packages", return_value=False), \
             patch.object(recovery, "fsck", side_effect=[False, False, True, False, True, False]):
            recovery.repair()
            self.set_env.assert_not_called()
            recovery.repair()
            self.set_env.assert_called_once_with(boot_fail_count=0, boot_pending=0, repair_attempted=1,
                                                 ORDER="A B", A_TRY=0)
            self.state["repair_attempted"] = "1"
            recovery.repair()
            self.reboot.assert_called_once()

    def test_mounted_or_failed_check_stops_repair(self):
        self.offline.side_effect = recovery.Fault("in use")
        with self.assertRaises(recovery.Fault):
            recovery.fsck(self.root)
        self.run.assert_not_called()
        self.offline.side_effect = None
        self.run.side_effect = [("changed", 1), recovery.Fault("second check failed")]
        with self.assertRaises(recovery.Fault):
            recovery.fsck(self.root)
        for check in self.run.call_args_list:
            self.assertIn("readahead_kb=0", check.args)
        self.reboot.assert_not_called()

    def test_restore_rejects_stale_marker(self):
        self.state["confirmed_B"] = "0.9.0"
        with self.assertRaises(recovery.Fault):
            recovery.restore()
        self.set_env.assert_not_called()
        self.state["confirmed_B"] = "1.0.0"
        recovery.restore()
        self.set_env.assert_called_once_with(ORDER="B A", boot_pending=0, boot_fail_count=0, B_TRY=0)

    def test_dpkg_then_audit(self):
        self.output.side_effect = ["unpacked but not yet configured", ""]
        with patch.object(recovery, "package_session", return_value=nullcontext()):
            self.assertTrue(recovery.packages(self.root))
        self.assertEqual(self.run.call_args_list[0].args[-3:], ("dpkg", "--configure", "-a"))
        self.assertEqual(self.run.call_args_list[-1].args[-3:], ("apt-get", "--no-download", "check"))

    def test_efi_repair_idempotent(self):
        backup = self.root/"known-good"
        backup.write_bytes(b"x"*2048)
        (self.root/recovery.EFI.parent).mkdir(parents=True)
        with patch.object(recovery, "BACKUP", backup), patch("shutil.which", return_value=None):
            self.assertTrue(recovery.boot_files(self.root))
            self.assertFalse(recovery.boot_files(self.root))

    def test_cache_requires_exact_metadata_and_trusted_file(self):
        cache = self.root / "var/cache/apt/archives"
        cache.mkdir(parents=True)
        package = cache / "demo_2_all.deb"
        package.touch()
        self.output.side_effect = ["all", "Package: demo\nVersion: 1\nArchitecture: all"]
        with patch.object(Path, "stat", autospec=True, side_effect=Path.stat) as metadata:
            # Simulate a root-owned archive even on an unprivileged development host.
            from types import SimpleNamespace
            import stat
            actual = metadata.side_effect
            metadata.side_effect = lambda f, **kwargs: (
                SimpleNamespace(st_uid=0, st_mode=stat.S_IFREG | 0o644) if f == package else actual(f, **kwargs))
            self.assertEqual(recovery.cached_package(self.root, "demo:all", "1"),
                             "/var/cache/apt/archives/demo_2_all.deb")
        package.chmod(0o666)
        self.output.side_effect = ["all"]
        with self.assertRaises(recovery.Fault):
            recovery.cached_package(self.root, "demo:all", "2")

    def test_restrict_downgrades(self):
        def parse(entry):
            return list(recovery.transactions("Start-Date: today\n"+entry+"\nEnd-Date: today"))[0][1]
        upgrades = "Upgrade: foo:amd64 (1, 2), bar:amd64 (1:2.0~a, 3)"
        self.assertEqual(len(parse(upgrades)), 2)
        for unsafe in (upgrades+"\nRemove: other", upgrades.replace("foo", "linux-image"),
                       upgrades.replace("foo", "--dangerous"), "Upgrade: foo:amd64 (1, 2);echo"):
            self.assertFalse(parse(unsafe))

    def test_offline_environment_only_in_chroot(self):
        with patch("subprocess.run", return_value=Mock(returncode=0, stdout="")) as stub:
            for command, expected in (("chroot", "1"), ("systemctl", "0")):
                real_run(command, "test")
                self.assertEqual(stub.call_args.kwargs["env"]["SYSTEMD_OFFLINE"], expected)


if __name__ == "__main__":
    unittest.main()

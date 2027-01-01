"""Signs of a break-in on the appliance: changed system files and programs that should not be running."""
import importlib.machinery
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

CHROOT = Path(__file__).resolve().parents[1] / "live-build-config/config/includes.chroot"
loader = importlib.machinery.SourceFileLoader("watch", str(CHROOT / "usr/local/sbin/casting-monitor"))
watch = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
loader.exec_module(watch)
REMOTE = "0100000A:01BB"  # 10.0.0.1


class ChangedFiles(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.base = Path(folder.name)
        self.store = self.base / "integrity.json"
        self.write("etc/passwd", "root")
        self.write("root/.ssh/authorized_keys", "staff key")
        self.write("etc/systemd/system/a.service", "unit")

    def write(self, name, text):
        path = self.base / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def check(self, uptime=1000, key=("1.0.0", "A"), **kw):
        return watch.changed_files(list(key), uptime, kw.pop("hold", False), self.store, self.base, **kw)

    def test_reports_changed_added_and_removed_files_until_someone_approves_them(self):
        self.assertEqual(self.check(), [])
        self.assertEqual(self.check(), [])
        self.write("root/.ssh/authorized_keys", "staff key\nintruder key")
        self.write("etc/cron.d/backdoor", "* * * * *")
        self.write("etc/systemd/system/multi-user.target.wants/evil.service", "unit")
        (self.base / "etc/systemd/system/a.service").unlink()
        changed = ["etc/cron.d/backdoor", "etc/systemd/system/a.service",
                   "etc/systemd/system/multi-user.target.wants/evil.service", "root/.ssh/authorized_keys"]
        self.assertEqual(self.check(), changed)
        self.assertEqual(self.check(), changed)
        self.assertEqual(self.check(accept=True), [])
        self.assertEqual(self.check(), [])
        self.assertEqual(self.store.stat().st_mode & 0o777, 0o600)

    def test_approving_one_file_leaves_another_change_in_the_list(self):
        watch.accept_only(["root/.ssh/authorized_keys"], self.store, self.base)
        self.assertFalse(self.store.exists())
        self.check()
        self.write("root/.ssh/authorized_keys", "")
        self.write("var/lib/casting-backup/ssh-authority.pub", "company")
        self.write("etc/passwd", "root\nintruder")
        watch.accept_only(["root/.ssh/authorized_keys", "var/lib/casting-backup/ssh-authority.pub"], self.store, self.base)
        self.assertEqual(self.check(), ["etc/passwd"])
        self.assertEqual(self.store.stat().st_mode & 0o777, 0o600)

    def test_an_update_or_planned_maintenance_approves_the_new_files(self):
        self.check()
        self.write("etc/passwd", "root\nnew")
        self.assertEqual(self.check(key=("1.1.0", "B")), [])
        self.write("etc/passwd", "root\nnewer")
        self.assertEqual(self.check(key=("1.1.0", "B"), hold=True), [])
        self.assertEqual(self.check(key=("1.1.0", "B")), [])

    def test_first_boot_can_finish_and_a_reboot_does_not_hide_a_change(self):
        self.check(uptime=30)
        self.write("etc/passwd", "root\nservice")
        self.assertEqual(self.check(uptime=700), [])
        self.write("etc/passwd", "root\nintruder")
        self.assertIsNone(self.check(uptime=30))
        self.assertEqual(self.check(uptime=400), ["etc/passwd"])

    def test_a_damaged_record_starts_again(self):
        self.store.write_text("[]")
        self.assertEqual(self.check(), [])
        self.assertIn("etc/passwd", json.loads(self.store.read_text())["files"])


class Programs(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.proc = Path(folder.name)

    def process(self, pid, exe, stdin="/dev/null", remote=REMOTE, table="tcp"):
        entry = self.proc / str(pid)
        (entry / "fd").mkdir(parents=True)
        (entry / "net").mkdir()
        os.symlink(exe, entry / "exe")
        os.symlink(stdin, entry / "fd/0")
        (entry / "net" / table).write_text(
            f"header\n 0: 0200000A:9000 {remote} 01 00000000:00000000 00:00000000 00000000 0 0 777 1\n")

    def test_flags_implants_and_reverse_shells_only(self):
        self.process(10, "/usr/local/bin/node", "socket:[777]")
        self.process(11, "/tmp/miner")
        self.process(12, "/dev/shm/x (deleted)")
        self.process(13, "/memfd:payload (deleted)")
        self.process(14, "/memfd:runc_cloned:/proc/self/exe (deleted)")
        self.process(15, "/usr/bin/bash", "socket:[777]")
        self.process(16, "/usr/bin/bash", "socket:[888]")  # not a network socket, as with ssh commands
        self.process(17, "/bin/busybox", "socket:[777]", remote="0100007F:0050")
        self.process(18, "/usr/bin/dash", "/dev/pts/0")
        self.process(19, "/bin/busybox", "socket:[777]", remote="B80D0120000000000000000001000000:01BB", table="tcp6")
        self.process(20, "/usr/bin/dash", "socket:[777]", remote="0000000000000000FFFF00000100000A:01BB", table="tcp6")
        (self.proc / "30").mkdir()  # kernel thread
        (self.proc / "meminfo").write_text("")
        self.assertEqual(sorted(pid for pid, _ in watch.suspicious_programs(self.proc)), [11, 12, 13, 15, 19, 20])

    @unittest.skipUnless(sys.platform == "linux", "needs /proc")
    def test_finds_a_real_program_in_a_temporary_folder(self):
        copy = Path(tempfile.mkdtemp(dir="/tmp")) / "sleep"
        copy.write_bytes(Path("/bin/sleep").read_bytes())
        copy.chmod(0o755)
        child = subprocess.Popen([copy, "30"])
        try:
            self.assertIn(child.pid, [pid for pid, _ in watch.suspicious_programs()])
        finally:
            child.kill()
            child.wait()


class Settings(unittest.TestCase):
    def test_kernel_and_ssh_protections_ship_in_the_image(self):
        kernel = (CHROOT / "etc/sysctl.d/60-casting-hardening.conf").read_text()
        for line in ("net.ipv4.tcp_syncookies = 1", "net.ipv4.conf.all.accept_redirects = 0", "kernel.kptr_restrict = 2"):
            self.assertIn(line, kernel)
        self.assertNotIn("\nnet.ipv4.conf.all.rp_filter", kernel)
        ssh = (CHROOT / "etc/ssh/sshd_config.d/10-casting.conf").read_text()
        for line in ("PasswordAuthentication no", "PermitRootLogin prohibit-password", "MaxAuthTries 4"):
            self.assertIn(line, ssh)

    def test_the_monitor_can_read_home_folders(self):
        self.assertIn("ProtectHome=read-only", (CHROOT / "etc/systemd/system/casting-monitor.service").read_text())


if __name__ == "__main__":
    unittest.main()

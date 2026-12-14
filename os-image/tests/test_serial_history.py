"""Exercise bidirectional rollback detection without booting a VM."""
import runpy
import unittest
from pathlib import Path

verify = runpy.run_path(str(Path(__file__).with_name("verify-ab.py")))["verify"]


def boot(slot, version, fallback=None):
    header = f"slot={slot} version={version} "
    outcome = "confirmed" if fallback is None else f"failed rollback={fallback}"
    mark = "good" if fallback is None else "bad"
    return (f"Command line: BOOT_IMAGE=/kernel root=PARTLABEL=casting-root-{slot.lower()} rauc.slot={slot}\n"
            f"{header}checking\n{header}{outcome}\n"
            f"rauc status: marked slot rootfs.{'AB'.index(slot)} as {mark}\nreboot: machine restart\n")


class HistoryTest(unittest.TestCase):
    def setUp(self):
        self.seq = ["B", "A-", "B", "A", "B-", "A"]
        self.log = (boot("B", "1.0.0") + boot("A", "1.0.1", "B") + boot("B", "1.0.0")
                    + boot("A", "1.0.2") + boot("B", "1.0.3", "A") + boot("A", "1.0.2"))

    def test_both_directions(self):
        verify(self.log, self.seq)

    def test_wrong_recovery_version(self):
        with self.assertRaisesRegex(SystemExit, "last good release"):
            verify(self.log.replace(boot("A", "1.0.2"), boot("A", "1.9.2"), 1), self.seq)

    def test_inconsistent_history(self):
        for log in [self.log + "Failed unmounting live medium",
                    self.log.replace("marked slot rootfs.0 as bad", ""),
                    self.log.replace("failed rollback=B", "confirmed"),
                    self.log.replace("reboot: machine restart", "", 1),
                    self.log.replace("rauc.slot=A", "rauc.slot=B", 1)]:
            with self.subTest(log=log), self.assertRaises(SystemExit):
                verify(log, self.seq)


if __name__ == "__main__":
    unittest.main()

"""The reset button erases a property's data and nothing the device needs to start again."""
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "device-status/deploy/casting-factory-reset"


class FactoryReset(unittest.TestCase):
    def test_erases_property_data_and_keeps_the_system(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            gone = ["var/lib/docker/volumes/db/data", "etc/network-config-service/ports.json", "var/lib/portal-service/dnsmasq.leases",
                    "var/lib/pms-service/state.json", "var/lib/hotel-pair/pair.json", "var/lib/hotel-update/state.json", "var/lib/device-manager/adb/key", "srv/casting/device-status/factory-reset"]
            kept = ["srv/casting/commission/platform.env", "var/lib/casting-backup/backup.age", "opt/casting-platform/.env", "etc/hotelgw/port-map"]
            for name in gone + kept:
                (root / name).parent.mkdir(parents=True, exist_ok=True)
                (root / name).write_text("x")
            # Installed servers link this folder to the data disk.
            (root / "var/lib/device-status").symlink_to(root / "srv/casting/device-status")
            subprocess.run(["bash", SCRIPT, temp], check=True, capture_output=True)
            for name in gone:
                self.assertFalse((root / name).exists(), name)
            for name in kept:
                self.assertTrue((root / name).exists(), name)
            self.assertTrue((root / "var/lib/casting-backup/awaiting-restore").exists())
            self.assertTrue((root / "var/lib/docker").is_dir())
            self.assertTrue((root / "var/lib/device-status").is_symlink())

    def test_the_request_is_erased_last_so_a_power_cut_cannot_leave_half(self):
        folders = [word for word in SCRIPT.read_text().split("for dir in", 1)[1].split("; do")[0].split() if word.startswith("/")]
        self.assertEqual(folders[-1], "/var/lib/device-status")

    def test_runs_before_anything_opens_the_files(self):
        unit = (ROOT / "device-status/deploy/casting-factory-reset.service").read_text()
        before = {name for line in unit.splitlines() if line.startswith("Before=") for name in line[7:].split()}
        for name in ["docker", "containerd", "network-config-service", "portal-service", "pms-service", "device-manager", "security-service", "headend-service", "hotel-pair", "hotel-update", "device-status"]:
            self.assertIn(name + ".service", before)


if __name__ == "__main__":
    unittest.main()

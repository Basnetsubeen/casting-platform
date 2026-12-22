"""Exercise the preflight checks without running either image builder."""
import subprocess
import tempfile
import unittest
from pathlib import Path


class RecoveryCommissioning(unittest.TestCase):
    def test_never_stage_fleet_authority(self):
        root = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as folder:
            temp = Path(folder)
            # A regression must never stage files in the working tree or build a real disk.
            for script in ("build.sh", "ab/state-image.sh"):
                copy = temp / "os-image" / script
                copy.parent.mkdir(parents=True, exist_ok=True)
                copy.write_bytes((root / script).read_bytes())
            root = temp / "os-image"
            env = temp / "commission.env"
            keys = temp / "authorized_keys"
            keys.write_text("mock public key")
            disk = temp / "invalid-output"
            for name in ("FLEET_RECOVERY_MLDSA_PRIVATE_KEY", "FLEET_LICENSE_MLDSA_PRIVATE_KEY",
                         "FLEET_RECOVERY_PRIVATE_KEY", "FLEET_RECOVERY_ADMIN_ID",
                         "FLEET_ADMIN_TOTP", "FLEET_REVIEWER_ID", "FLEET_REVIEWER_TOTP"):
                env.write_text(f"export {name}=must-not-appear-in-logs\n")
                for command in (
                    [root / "build.sh", "--env-file", env, "--authorized-keys", keys],
                    [root / "ab/state-image.sh", env, keys, disk],
                ):
                    with self.subTest(command=command, name=name):
                        result = subprocess.run(
                            ["bash", *command], capture_output=True, text=True, timeout=5,
                            env={"PATH": "/usr/bin:/bin"},
                        )
                        self.assertNotEqual(result.returncode, 0)
                        self.assertIn("Fleet recovery authority", result.stderr)
                        self.assertNotIn("must-not-appear", result.stdout + result.stderr)
                        self.assertFalse(disk.exists())

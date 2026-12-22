"""An appliance runs for months, so container logs must not be able to fill its disk."""
import json
import unittest
from pathlib import Path

CONFIG = Path(__file__).resolve().parents[1] / "live-build-config/config/includes.chroot/etc/docker/daemon.json"


class LogLimits(unittest.TestCase):
    def test_every_container_log_is_rotated(self):
        config = json.loads(CONFIG.read_text())
        self.assertEqual(config["log-driver"], "json-file")
        self.assertEqual(config["log-opts"], {"max-size": "10m", "max-file": "3"})


if __name__ == "__main__":
    unittest.main()

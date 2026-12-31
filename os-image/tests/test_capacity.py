import runpy
import struct
import subprocess
import sys
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "ab" / "capacity.py"
capacity = runpy.run_path(str(SCRIPT))


class CapacityTests(unittest.TestCase):
    def test_current_factory_geometry(self):
        for builder in ("build-root.sh", "build-staged-root.sh"):
            self.assertIn("truncate -s 6G", SCRIPT.with_name(builder).read_text())
        self.assertIn("truncate -s 16G", SCRIPT.with_name("state-image.sh").read_text())
        self.assertEqual(capacity["disk_bytes"](6 << 30, 16 << 30), 36_576_428_032)
        self.assertEqual(capacity["disk_bytes"]((1 << 20) + 1, 1), 73 << 20)

    def test_drive_labels_are_decimal(self):
        for size, code in [("32", 1), ("64", 0), ("0", 2)]:
            result = subprocess.run([sys.executable, str(SCRIPT), "--disk-gb", size], capture_output=True)
            self.assertEqual(result.returncode, code)

    def test_filesystem_usage_and_truncation(self):
        header = bytearray(1024)
        struct.pack_into("<H", header, 56, 0xef53)
        for offset, value in [(4, 250), (12, 50), (24, 2)]:
            struct.pack_into("<I", header, offset, value)
        read = capacity["ext4_usage"]
        self.assertEqual(read(header, 250*4096), (200*4096, 50*4096))
        with self.assertRaises(ValueError):
            read(header, 249*4096)
        with self.assertRaises(ValueError):
            read(bytes(1024), 250*4096)


if __name__ == "__main__":
    unittest.main()

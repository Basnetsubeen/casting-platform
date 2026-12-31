import runpy
from pathlib import Path
import tempfile
import unittest

profile = runpy.run_path(str(Path(__file__).resolve().parents[1] / "ab/pilot_profile.py"))


class PilotProfile(unittest.TestCase):
    def test_reads_only_selected_links_and_excludes_guest_ticks(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "net").mkdir()
            (root / "stat").write_text("cpu 20 5 20 40 5 0 5 5 10 15\n")
            (root / "meminfo").write_text("MemTotal: 2048 kB\nMemAvailable: 512 kB\n")
            (root / "net/dev").write_text("a\nb\nport1: 1 0 2 3 0 0 0 0 4 0 5 6\nlo: 1 0 0\n")
            self.assertEqual(profile["snapshot"]({"port1"}, root)[1:], (100, 45, 1.5, {"port1": (1, 4, 2, 5, 3, 6)}))

    def test_counter_reset_and_removed_link_stay_unknown(self):
        before = (10, 1000, 850, 120, {"wan": (10, 0, 0, 0, 0, 5)})
        after = (12, 1100, 900, 130, {"wan": (4, 2500000, 0, 0, 2, 1)})
        sample = profile["interval"](before, after, ["wan", "lan"])
        self.assertEqual(sample["cpu_busy_pct"], 50)
        self.assertEqual(sample["wan.tx_mbps"], 10)
        self.assertIsNone(sample["wan.rx_mbps"])
        self.assertIsNone(sample["lan.tx_mbps"])
        result = profile["summarise"]([sample])
        self.assertEqual(result["wan.rx_drops"]["observed_total"], 2)
        self.assertEqual(result["wan.tx_drops"], {"valid": 0, "missing": 1})

    def test_percentile_and_peak(self):
        data = profile["summarise"]([{"cpu_busy_pct": i} for i in range(1, 21)])
        self.assertEqual((data["cpu_busy_pct"]["p95"], data["cpu_busy_pct"]["peak"]), (19, 20))

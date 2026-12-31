"""Verify that restored guest evidence must match independent host logs."""
import runpy
import tempfile
import unittest
from pathlib import Path

compare = runpy.run_path(str(Path(__file__).with_name("signed-rollback.py")))["compare_logs"]


class EvidenceTest(unittest.TestCase):
    def test_nft_policy_with_live_counters(self):
        drops = runpy.run_path(str(Path(__file__).with_name("full-appliance.py")))["drops_tcp"]
        rule = 'iifname "port2" tcp dport 9001 counter packets 234 bytes 90382 drop comment "policy 0"'
        self.assertTrue(drops(rule, 9001))
        self.assertTrue(drops("tcp dport 9001 drop", 9001))
        self.assertFalse(drops(rule, 9002))
        self.assertFalse(drops(rule.replace("drop", "accept"), 9001))
        self.assertFalse(drops(rule.replace("tcp", "udp"), 9001))

    def test_evidence_chain(self):
        with tempfile.TemporaryDirectory() as root:
            logs = []
            for phase in ("baseline", "candidate", "restored"):
                path = Path(root, phase)
                data = "EVIDENCE baseline " + "a"*64 + "\n"
                if phase != "baseline":
                    data += "EVIDENCE candidate " + "b"*64 + "\n"
                path.write_text(data + f"PASS {phase} confirmed gateway\n")
                logs.append(path)
            compare(logs)
            with self.assertRaises(SystemExit):
                compare(logs[:2])
            with self.assertRaises(AssertionError):
                compare(logs[::-1])
            valid = logs[2].read_text()
            for bad in [valid.replace("a"*64, "c"*64), valid.replace("b"*64, "d"*64),
                        valid.replace("PASS", "FAIL"), valid + "Traceback\n",
                        valid.split("\n", 1)[1], data + valid]:
                logs[2].write_text(bad)
                with self.assertRaises(AssertionError):
                    compare(logs)

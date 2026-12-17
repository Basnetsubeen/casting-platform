"""Verify that restored guest evidence must match independent host logs."""
import runpy
import tempfile
import unittest
from pathlib import Path

compare = runpy.run_path(str(Path(__file__).with_name("signed-rollback.py")))["compare_logs"]


class EvidenceTest(unittest.TestCase):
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

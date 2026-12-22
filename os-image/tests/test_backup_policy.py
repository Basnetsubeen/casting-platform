import importlib.machinery
import importlib.util
from unittest.mock import patch
from pathlib import Path
import unittest

PROGRAM = Path(__file__).resolve().parents[1] / "live-build-config/config/includes.chroot/usr/local/sbin/casting-backup"
loader = importlib.machinery.SourceFileLoader("backup_policy", str(PROGRAM))
policy = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
loader.exec_module(policy)

class RecipientTests(unittest.TestCase):
    def test_hybrid_recovery_and_verification(self):
        old = "age1" + "a"*58
        hybrid = "age1pq1" + "a"*1952
        with patch.object(Path, "exists", return_value=False):
            policy.check_recipients([old], False)
            policy.check_recipients([hybrid, hybrid], True)
            for dest, required in [([old], True), ([hybrid, old], False), ([old, hybrid], True),
                                   ([], False), ([hybrid[:-1]], False), ([old], "false")]:
                with self.assertRaises(policy.BackupError):
                    policy.check_recipients(dest, required)
        with patch.object(Path, "exists", return_value=True):
            with self.assertRaises(policy.BackupError):
                policy.check_recipients([old], False)

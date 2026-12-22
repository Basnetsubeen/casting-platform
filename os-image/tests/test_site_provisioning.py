"""Exercise issuance policy without root access, device mappings or real keys."""
import base64
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

OS = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("issue_site", OS / "ab/issue-site.py")
issuer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(issuer)


class Provisioning(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.work, self.inventory, self.public = [self.root / item for item in ("ram", "vault", "public")]
        for folder in (self.work, self.inventory, self.public):
            folder.mkdir(mode=0o700)
        for name, token in [("admin", "a"), ("recovery", "b")]:
            (self.public / (name + ".pub")).write_text("age1" + token * 58)
        key = b"\0\0\0\x0bssh-ed25519\0\0\0\x20" + bytes(range(32))
        self.operator = "ssh-ed25519 " + base64.b64encode(key).decode()
        (self.public / "operator.pub").write_text(self.operator + " comment\n")
        self.payloads = {}
        for mock in (patch.object(issuer.os, "geteuid", return_value=0),
                     patch.object(issuer, "private_directory"),
                     patch.object(issuer.subprocess, "run", side_effect=self.tool)):
            mock.start()
            self.addCleanup(mock.stop)

    def tool(self, argv, **kwargs):
        if argv[0] == "openssl":
            Path(argv[argv.index("-out") + 1]).write_bytes(b"stub certificate")
            return
        self.assertEqual(argv[:2], ["age", "-r"])
        self.assertEqual(len(argv), 3)
        self.payloads[argv[2]] = json.loads(kwargs["input"])
        return subprocess.CompletedProcess(argv, 0, stdout=b"age-encryption.org/v1\nstub")

    def issue(self, site="site-a", device="unit-a"):
        issuer.issue(site, device, self.work, self.inventory, self.public)

    def next_work(self):
        self.work = self.root / "other"
        self.work.mkdir(mode=0o700)

    def test_independent_issuance(self):
        previous = set()
        for suffix in ("a", "b"):
            if suffix == "b":
                self.next_work()
            self.issue("site-" + suffix, "unit-" + suffix)
            device = self.inventory / ("unit-" + suffix)
            admin, recovery = [self.payloads["age1" + c * 58] for c in ("a", "b")]
            self.assertTrue(admin.keys().isdisjoint({"disk", "maintenance"}))
            self.assertNotIn("password", recovery)
            self.assertEqual(admin["issuance"], recovery["issuance"])
            self.assertEqual((device / "issued.json").read_bytes(), (self.work / "site.json").read_bytes())
            self.assertEqual(recovery["disk"], (self.work / "offline.key").read_text())
            env = dict(line.split("=", 1) for line in (self.work / "platform.env").read_text().splitlines())
            self.assertNotIn("ADMIN_PASSWORD", env)
            self.assertIn(env["POSTGRES_PASSWORD"], env["DATABASE_URL"])
            for credential, verifier in [(admin["password"], env["ADMIN_SCRYPT"]),
                                         (recovery["maintenance"], (self.work / "recovery.scrypt").read_text().strip())]:
                salt, digest = verifier.split(":")
                self.assertEqual(hashlib.scrypt(credential.encode(), salt=bytes.fromhex(salt),
                                                n=16384, r=8, p=1, dklen=64).hex(), digest)
            secrets = {admin["password"], recovery["disk"], recovery["maintenance"],
                       env["JWT_SECRET"], env["PROXY_SHARED_SECRET"], env["POSTGRES_PASSWORD"]}
            self.assertEqual(len(secrets), 6)
            self.assertTrue(previous.isdisjoint(secrets))
            previous.update(secrets)
            for f in device.iterdir():
                for secret in secrets:
                    self.assertNotIn(secret.encode(), f.read_bytes())

    def test_failed_encryption_keeps_reservation(self):
        with patch.object(issuer, "envelope", side_effect=ValueError("encryption failed")):
            with self.assertRaises(ValueError):
                self.issue()
        destination = self.inventory / "unit-a"
        self.assertTrue((destination / "reservation.json").is_file())
        self.assertFalse((destination / "issued.json").exists())
        self.assertFalse((self.work / "offline.key").exists())
        self.next_work()
        with self.assertRaises(FileExistsError):
            self.issue("another-site")

    def test_reject_unsafe_inputs_before_reservation(self):
        for name in ("../unit", ".", "/tmp", "a b", "UPPER", "", "a" * 49):
            with self.assertRaises(ValueError):
                self.issue(device=name)
        with self.assertRaises(ValueError):
            issuer.operator_key(self.operator + "\n" + self.operator)
        (self.public / "admin.pub").write_bytes((self.public / "recovery.pub").read_bytes())
        with self.assertRaises(ValueError):
            self.issue()
        self.assertFalse(any(self.inventory.iterdir()))


class Custody(unittest.TestCase):
    def test_private_pipe(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "site.json"
            record = dict(site="qa", device="a", issuance="serial", created="date",
                          ssh_sha256="key", console_pem_sha256="certificate")
            path.write_text(json.dumps(record))
            cmd = [sys.executable, OS / "ab/check-handoff.py", "admin", "qa", "a", path]
            secret = "z" * 40
            data = dict(record, username="admin", password=secret)
            for payload, valid in [(data, True), (dict(data, device="b"), False),
                                   (dict(data, disk="a" * 64), False), ({}, False)]:
                proc = subprocess.run(cmd, input=json.dumps(payload), capture_output=True, text=True)
                self.assertEqual(proc.returncode == 0, valid)
                self.assertNotIn(secret, proc.stdout + proc.stderr)


class ReleaseStage(unittest.TestCase):
    def test_release_excludes_credentials(self):
        for flag in ("--authorized-keys", "--env-file"):
            proc = subprocess.run(["bash", OS / "build.sh", "--release-stage", flag, "private"],
                                  capture_output=True, text=True)
            self.assertEqual(proc.returncode, 2)
            self.assertIn("takes no site credentials", proc.stderr)


if __name__ == "__main__":
    unittest.main()

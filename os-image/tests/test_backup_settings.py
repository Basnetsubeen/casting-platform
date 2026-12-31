"""A replacement device gets the settings and keys that live outside the database."""
import importlib.machinery
import importlib.util
import json
import os
import shutil
import stat
import tarfile
import tempfile
from types import SimpleNamespace
import unittest
from pathlib import Path
from unittest.mock import patch

PROGRAM = Path(__file__).resolve().parents[1] / "live-build-config/config/includes.chroot/usr/local/sbin/casting-backup"
loader = importlib.machinery.SourceFileLoader("backup_settings", str(PROGRAM))
backup = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
loader.exec_module(backup)
VPN, RULES, CA = "etc/network-config-service/vpn.key", "var/lib/security-service/state.json", "var/lib/security-service/tls/ca.pem"
TV = "var/lib/device-manager/.android/adbkey"


class BackupSettings(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)
        # Stands in for age: the archive format is what is tested here.
        fake = self.dir / "age"
        fake.write_text('#!/bin/sh\nif [ "$1" = -d ]; then cat "$4"; else cat; fi\n')
        fake.chmod(0o755)
        for target, value in (("AGE", str(fake)), ("RESERVE", 0)):
            patcher = patch.object(backup, target, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def put(self, root, files):
        for name, text in files.items():
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            (root / name).write_text(text)

    def archive(self, settings):
        dump = self.dir / "dump"
        dump.write_bytes(b"dump")
        return backup.encrypted_backup(None, self.dir, ["age1x"], dump, b"{}", settings, {}, 16)

    def read(self, archive, name="stage"):
        stage = self.dir / name
        stage.mkdir()
        return stage, backup.read_backup(archive, self.dir / "identity", stage)

    def test_round_trip_to_a_new_device(self):
        old, new = self.dir / "old", self.dir / "new"
        self.put(old, {VPN: "vpn", RULES: "rules", CA: "ca", TV: "tv", "var/lib/security-service/countries.json": "large list"})
        self.put(new, {RULES: "first start", "etc/group": "root:x:0:\nsystemd-network:x:4321:\n"})
        settings = backup.read_settings(old)
        self.assertEqual(set(settings), {VPN, RULES, CA, TV})
        stage, (_, media) = self.read(self.archive(settings))
        self.assertEqual(media, {})
        previous = backup.write_settings(new, stage)
        self.assertEqual([(new / n).read_text() for n in (VPN, RULES, CA, TV)], ["vpn", "rules", "ca", "tv"])
        self.assertEqual([stat.S_IMODE((new / n).stat().st_mode) for n in (VPN, RULES, CA, TV)], [0o640, 0o600, 0o644, 0o600])
        if os.geteuid() == 0:
            self.assertEqual((new / VPN).stat().st_gid, 4321)
        # A restore that fails later puts the device back as it was.
        backup.undo_settings(new, previous)
        self.assertEqual((new / RULES).read_text(), "first start")
        self.assertFalse((new / VPN).exists())

    def test_routing_identity_remains_private(self):
        name = "etc/network-config-service/routing.key"
        self.put(self.dir / "old", {name: "test identity"})
        stage, _ = self.read(self.archive(backup.read_settings(self.dir / "old")))
        backup.write_settings(self.dir / "new", stage)
        key = self.dir / "new" / name
        self.assertEqual(key.read_text(), "test identity")
        self.assertEqual(stat.S_IMODE(key.stat().st_mode), 0o600)

    def test_older_archive_still_restores(self):
        stage, _ = self.read(self.archive({}))
        self.assertEqual(backup.write_settings(self.dir / "new", stage), {})

    def test_no_other_file_can_be_written(self):
        for name in ("settings/etc/shadow", "settings/../etc/shadow", "settings/" + VPN + "/x"):
            made = self.dir / "bad.tar"
            with tarfile.open(made, "w") as tar:
                source = self.dir / "dump2"
                source.write_text("x")
                tar.add(source, arcname=name)
            with self.assertRaises(backup.BackupError), tempfile.TemporaryDirectory() as stage:
                backup.read_backup(made, self.dir / "identity", Path(stage))

    def test_a_linked_file_is_refused(self):
        root = self.dir / "old"
        self.put(root, {"secret": "x"})
        (root / VPN).parent.mkdir(parents=True)
        (root / VPN).symlink_to(root / "secret")
        with self.assertRaises(backup.BackupError):
            backup.read_settings(root)

    @unittest.skipUnless(shutil.which("node"), "needs node")
    def test_accepts_every_kind_of_internet_line_and_no_foreign_port(self):
        self.put(self.dir / "dist", {
            "validate.js": "export const validatePortsConfig = () => {}, validateZoneCompatibility = () => {};",
            "types.js": "export const PHYSICAL_PORTS = [{ portId: 'port1', interfaceName: 'port1' }], USB_PORT = 'port7', DEFAULT_ZONE_CONFIG = {}, defaultPortsConfig = () => ({ ports: [] });"})
        (self.dir / "package.json").write_text('{"type":"module"}')
        check = lambda **port: backup.gateway_defaults(SimpleNamespace(gateway_tools=self.dir), json.dumps({"ports": [port]}).encode())
        for port in ({"portId": "port1", "interfaceName": "port1"}, {"portId": "port1", "interfaceName": "pppoe1", "pppoe": {}}, {"portId": "port7", "interfaceName": "port7"}):
            self.assertEqual(check(**port), {"ports": []})
        for port in ({"portId": "port1", "interfaceName": "eth0"}, {"portId": "port1", "interfaceName": "pppoe1"}, {"portId": "eth0", "interfaceName": "eth0"}):
            with self.assertRaises(Exception):
                check(**port)


if __name__ == "__main__":
    unittest.main()

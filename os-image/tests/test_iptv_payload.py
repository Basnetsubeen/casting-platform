"""Offline tests for the payload check used by build.sh and prepare-root.sh."""
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ab"))
from iptv_payload import validate


class IptvPayloadTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.source = Path(temp.name) / "source"
        self.root = Path(temp.name) / "root"
        self.output = self.root / "opt/iptv-hls"
        self.unit = self.root / "etc/systemd/system/iptv-hls.service"
        self.node = self.root / "usr/local/bin/node"
        for file in (self.unit, self.node, self.source / "deploy/iptv-hls.service", self.source / "src/index.ts",
                     self.source / "src/encoder.ts", self.source / "tsconfig.json", self.output / "dist/index.js",
                     self.output / "dist/encoder.js", self.source / "dist/encoder.js", self.source / "dist/index.js",
                     self.output / "package.json", self.output / "package-lock.json",
                     self.source / "package.json", self.source / "package-lock.json"):
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text("fixture")
        self.unit.write_text("ExecStart=/usr/local/bin/node /opt/iptv-hls/dist/index.js\n")

    def test_fresh_then_stale(self):
        validate(self.source, self.root, record=True)
        validate(self.source, self.root)
        for file in (self.source / "src/index.ts", self.output / "dist/index.js", self.node,
                     self.output / "package-lock.json", self.output / "build-hashes.json"):
            with self.subTest(path=file):
                content = file.read_bytes()
                file.write_text("changed")
                with self.assertRaises(ValueError):
                    validate(self.source, self.root)
                file.write_bytes(content)

    def test_stale_compiled_module(self):
        (self.output / "dist/index.js").write_text("previous build")
        with self.assertRaisesRegex(ValueError, "compiler output"):
            validate(self.source, self.root, record=True)

    def test_probe_uses_its_own_manifest_and_rejects_stale_code(self):
        from shutil import copytree
        probe = self.root / "opt/iptv-probe"
        copytree(self.output, probe)
        (self.source / "deploy/iptv-probe.service").write_text("probe")
        self.unit.with_name("iptv-probe.service").write_text("ExecStart=/usr/local/bin/node /opt/iptv-probe/dist/index.js\n")
        validate(self.source, self.root, record=True)
        validate(self.source, self.root, record=True, service="iptv-probe")
        validate(self.source, self.root, service="iptv-probe")
        (probe / "dist/index.js").write_text("stale")
        validate(self.source, self.root)
        with self.assertRaisesRegex(ValueError, "build hashes"):
            validate(self.source, self.root, service="iptv-probe")

    def test_wrong_runtime(self):
        self.unit.write_text("ExecStart=/usr/bin/node /opt/iptv-hls/dist/index.js\n")
        with self.assertRaisesRegex(ValueError, "bundled Node"):
            validate(self.source, self.root, record=True)

    def test_partial_then_obsolete_modules(self):
        encoder = self.output / "dist/encoder.js"
        encoder.rename(encoder.with_name("obsolete.js"))
        with self.assertRaisesRegex(ValueError, "encoder.js.*obsolete.js"):
            validate(self.source, self.root, record=True)

    def test_older_live_image_without_provenance(self):
        with self.assertRaisesRegex(ValueError, "Rebuild"):
            validate(self.source, self.root)


if __name__ == "__main__":
    unittest.main()

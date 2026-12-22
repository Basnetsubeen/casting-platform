import io
import os
import runpy
import tarfile
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

stage = runpy.run_path(str(Path(__file__).parents[1] / "ab/snapshot-stage.py"))


class StageSnapshot(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        (self.root / "empty").mkdir()
        self.payload = self.root / "tool"
        self.payload.write_bytes(b"original")
        self.payload.chmod(0o755)
        (self.root / "link").symlink_to("tool")
        (self.root / "._tool").write_bytes(b"metadata")
        (self.root / ".DS_Store").touch()

    def test_directory_clock_drift(self):
        stream = io.BytesIO()
        original = tarfile.TarFile.add

        def capture(archive, *args, **kwargs):
            os.utime(self.root / "empty", (1, 1))
            return original(archive, *args, **kwargs)

        with patch.object(tarfile.TarFile, "add", capture):
            stage["snapshot"](self.root, stream)
        stream.seek(0)
        with tarfile.open(fileobj=stream) as archive:
            self.assertEqual(archive.getnames(), ["empty", "link", "tool"])
            self.assertEqual(archive.getmember("link").linkname, "tool")
            self.assertEqual(archive.getmember("tool").mode, 0o755)
            self.assertEqual(archive.extractfile("tool").read(), b"original")

    def test_changed_input_aborts(self):
        original = tarfile.TarFile.add

        def capture(archive, *args, **kwargs):
            original(archive, *args, **kwargs)
            self.payload.write_bytes(b"replacement")

        with patch.object(tarfile.TarFile, "add", capture), self.assertRaisesRegex(RuntimeError, "Stage changed"):
            stage["snapshot"](self.root, io.BytesIO())

    def test_reject_special_files(self):
        os.mkfifo(self.root / "pipe")
        with self.assertRaisesRegex(ValueError, "Unexpected staged object"):
            stage["snapshot"](self.root, io.BytesIO())

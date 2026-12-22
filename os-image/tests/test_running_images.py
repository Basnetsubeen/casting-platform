"""Verify the VM health check against release and rollback image pins."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

spec = spec_from_file_location("appliance", Path(__file__).with_name("full-appliance.py"))
appliance = module_from_spec(spec)
spec.loader.exec_module(appliance)


class RunningImages(TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.image = "casting-platform/backend:qa-134 sha256:" + "a" * 64
        (self.root / "backend.tar.id").write_text(self.image + "\n")

    def check(self, current):
        with patch.object(appliance, "run", side_effect=["container", current]):
            appliance.check_images(["backend"], self.root)

    def test_accepts_release_specific_tag_and_digest(self):
        self.check(self.image)

    def test_rejects_previous_image_under_same_tag(self):
        with self.assertRaises(AssertionError):
            self.check(self.image[:-1] + "b")

    def test_rejects_unexpected_service(self):
        other = self.image.replace("/backend:", "/cms:")
        (self.root / "backend.tar.id").write_text(other)
        with self.assertRaises(AssertionError):
            self.check(other)

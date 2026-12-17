"""Exercise the actual slot loader with an isolated image store and no Docker daemon."""
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "live-build-config/config/includes.chroot"
LOADER = ROOT / "opt/casting-platform/load-images.sh"
SERVICES = ["backend", "casting-proxy", "cms", "db", "tv-landing"]
DOCKER = """#!/bin/sh
set -eu
echo "$*" >>calls
case "$1" in
  image) cat "ids/$5" 2>/dev/null ;;
  ps) test "$*" = 'ps -aq --filter label=com.docker.compose.project=casting-platform'
      if test -f present; then echo container; fi ;;
  tag) cp "ids/$2" "ids/$3" ;;
  load) read -r name expected < "$3.id"
        if test -f damaged; then expected=wrong; fi
        echo "$expected" > "ids/$name" ;;
  *) exit 91 ;;
esac
"""


class SlotImages(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for name in ("images", "ids"):
            (self.root / name).mkdir()
        for service in SERVICES:
            image = self.root / "images" / (service + ".tar")
            image.write_bytes(b"test")
            Path(str(image) + ".id").write_text(f"{service} id-{service}\n")
        for command, body in [("docker", DOCKER), ("docker-compose", """#!/bin/sh
echo "compose $*" >>calls
test "$*" = 'down --timeout 20' && test ! -f failure
""")]:
            file = self.root / command
            file.write_text(body)
            file.chmod(0o755)

    def load(self, success=True):
        script = LOADER.read_text().replace("cd /opt/casting-platform", "cd .")
        result = subprocess.run(["/bin/sh", "-c", script], cwd=self.root, capture_output=True,
                                env={"PATH": f"{self.root}:/usr/bin:/bin"})
        self.assertEqual(result.returncode == 0, success, result.stderr)
        calls = (self.root / "calls").read_text().splitlines()
        (self.root / "calls").unlink()
        return [c for c in calls if c.startswith(("load ", "compose ", "tag "))]

    def test_first_boot_then_same_release(self):
        self.assertEqual(len(self.load()), 5)
        (self.root / "present").touch()
        self.assertEqual(self.load(), [])

    def test_changed_images_retire_old_containers_once_and_prefer_cached_ids(self):
        self.load()
        (self.root / "present").touch()
        for service in ("backend", "cms"):
            (self.root / "ids" / service).write_text("old")
        (self.root / "ids/id-cms").write_text("id-cms")
        self.assertEqual(self.load(), ["compose down --timeout 20", "load -i images/backend.tar", "tag id-cms cms"])
        self.assertEqual(self.load(), [])

    def test_bad_import_or_failed_shutdown_aborts(self):
        (self.root / "present").touch()
        (self.root / "failure").touch()
        self.assertEqual(self.load(False), ["compose down --timeout 20"])
        (self.root / "failure").unlink()
        (self.root / "damaged").touch()
        self.assertEqual(self.load(False), ["compose down --timeout 20", "load -i images/backend.tar"])

    def test_stop_keeps_named_volumes(self):
        unit = (ROOT / "etc/systemd/system/casting-platform.service").read_text()
        self.assertIn("ExecStop=/usr/bin/docker-compose down --timeout 20", unit.splitlines())

    def test_compose_request_timeout_is_bounded_inside_service_deadlines(self):
        unit = (ROOT / "etc/systemd/system/casting-platform.service").read_text().splitlines()
        self.assertIn("Environment=COMPOSE_HTTP_TIMEOUT=150", unit)
        self.assertIn("TimeoutStartSec=10min", unit)
        self.assertIn("TimeoutStopSec=180", unit)

"""An update must never leave a hotel without a working system, and never restart it in the day."""
import http.server
import importlib.machinery
import importlib.util
import json
import tempfile
import threading
import unittest
from pathlib import Path

FILE = Path(__file__).resolve().parents[1] / "live-build-config/config/includes.chroot/usr/local/sbin/hotel-update"
loader = importlib.machinery.SourceFileLoader("hotel_update", str(FILE))
u = importlib.util.module_from_spec(importlib.util.spec_from_loader("hotel_update", loader))
loader.exec_module(u)

BUNDLE = bytes(range(256)) * 5000


class Store(http.server.BaseHTTPRequestHandler):
    """A download server that can cut the line half way, as hotel internet does."""
    cut, asked = 0, []

    def log_message(self, *_):
        pass

    def do_GET(self):
        start = int((self.headers.get("Range") or "bytes=0-")[6:-1])
        Store.asked.append((self.path, start))
        if self.path == "/missing.raucb":
            return self.send_error(404)
        data = b"signature" if self.path.endswith(".mldsa") else BUNDLE
        self.send_response(206 if start else 200)
        self.send_header("Content-Length", str(len(data) - start))
        self.end_headers()
        part = data[start:]
        if Store.cut and not self.path.endswith(".mldsa"):
            part, Store.cut = part[:Store.cut], 0
        self.wfile.write(part)


class Host(u.Host):
    """The appliance, without one."""

    def __init__(self):
        self.version, self.sure, self.side, self.boots, self.pair, self.time, self.space = "1.3.0", True, "A", 1, False, 1000.0, 1 << 40
        self.ran, self.fails, self.installed = [], {}, b""

    release = lambda self: self.version
    confirmed = lambda self: self.sure
    slot = lambda self: self.side
    boot = lambda self: str(self.boots)
    paired = lambda self: self.pair
    now = lambda self: self.time
    free = lambda self, _: self.space
    signed = lambda self: True

    def run(self, *command, timeout=0):
        self.ran.append(command[0] if command[0] != "systemctl" else " ".join(command))
        if command[0] == "casting-install-update":
            self.installed = Path(command[1]).read_bytes()
            assert Path(command[1] + ".mldsa").read_bytes() == b"signature"
        return self.fails.get(self.ran[-1], (0, ""))


class Updating(unittest.TestCase):
    def setUp(self):
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Store)
        self.server.handle_error = lambda *_: None  # the updater hangs up when storage is short
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        Store.cut, Store.asked = 0, []
        self.base = f"http://127.0.0.1:{self.server.server_port}"
        self.keep = tempfile.TemporaryDirectory()
        self.host = Host()
        self.up = self.fresh()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.keep.cleanup()

    def fresh(self):
        up = u.Updater(Path(self.keep.name), self.host)
        up.schemes = ("http", "https")
        return up

    def offer(self, version="1.4.0", start=5000, end=9000, path="/r.raucb"):
        self.up.offer({"version": version, "url": self.base + path, "restart": {"from": start, "to": end}})
        self.up.tick()
        if start == 0:
            self.up.tick()

    def step(self):
        return self.up.status()["step"]

    def restarted(self, version, sure=True):
        self.host.boots += 1
        self.host.version, self.host.sure = version, sure
        self.up = self.fresh()
        self.up.tick()

    def test_installs_at_once_and_restarts_only_at_night(self):
        self.offer()
        self.assertEqual((self.step(), self.host.installed), ("waiting", BUNDLE))
        self.assertEqual(self.host.ran, ["systemctl start casting-backup.service", "casting-install-update"])
        self.assertEqual(list(Path(self.keep.name, "download").iterdir()), [])
        self.host.time = 9500  # the night has passed without a new one being set
        self.up.tick()
        self.assertEqual(self.step(), "waiting")
        self.host.time = 5500
        self.up.offer({"version": "1.4.0", "url": self.base + "/r.raucb", "restart": {"from": 5000, "to": 9000}})
        self.up.tick()
        self.assertEqual((self.step(), self.host.ran[-1]), ("restarting", "systemctl reboot"))
        self.restarted("1.4.0", sure=False)
        self.assertEqual(self.step(), "checking")
        self.host.sure = True
        self.up.tick()
        self.assertEqual(self.step(), "done")

    def test_a_release_that_fails_its_checks_is_not_tried_again(self):
        self.offer(start=0)
        self.assertEqual(self.step(), "restarting")
        self.restarted("1.4.0", sure=False)
        self.restarted("1.3.0")
        self.assertEqual(self.step(), "returned")
        self.host.ran.clear()
        self.offer(start=0)
        self.assertEqual((self.step(), self.host.ran), ("returned", []))
        self.offer("1.4.1", start=0)
        self.assertEqual(self.step(), "restarting")

    def test_goes_on_where_a_cut_download_stopped(self):
        Store.cut = 100_000
        self.offer()
        self.assertEqual(self.step(), "downloading")
        self.assertIn("internet", self.up.status()["problem"])
        self.up = self.fresh()  # a restart in between changes nothing
        self.host.time += 700
        self.up.tick()
        self.assertEqual((self.step(), self.host.installed), ("waiting", BUNDLE))
        self.assertEqual([a for a in Store.asked if a[0] == "/r.raucb"], [("/r.raucb", 0), ("/r.raucb", 100_000)])

    def test_a_withdrawn_update_is_taken_back(self):
        self.offer()
        self.up.offer({"version": None})
        self.up.tick()
        self.assertEqual((self.step(), self.host.ran[-1]), ("idle", "rauc"))
        self.host.time = 5500
        self.up.tick()
        self.assertNotIn("systemctl reboot", self.host.ran)

    def test_a_newer_update_replaces_one_that_waits(self):
        self.offer()
        self.offer("1.5.0")
        self.assertEqual(self.host.ran[2:], ["rauc", "systemctl start casting-backup.service", "casting-install-update"])
        self.assertEqual(self.up.status()["version"], "1.5.0")

    def test_a_bad_signature_is_refused_for_good(self):
        self.host.fails["casting-install-update"] = (1, "checking\nsignature verification failed")
        self.offer()
        self.assertEqual(self.step(), "refused")
        self.assertIn("signature verification failed", self.up.status()["problem"])
        self.host.ran.clear()
        self.host.time += 1e6
        self.up.tick()
        self.assertEqual(self.host.ran, [])
        self.assertEqual(list(Path(self.keep.name, "download").iterdir()), [])

    def test_waits_when_the_backup_fails_or_storage_is_short(self):
        self.host.fails["systemctl start casting-backup.service"] = (1, "")
        self.offer()
        self.assertNotIn("casting-install-update", self.host.ran)
        self.assertIn("backup", self.up.status()["problem"])
        self.host.fails.clear()
        self.up.tick()
        self.assertNotIn("casting-install-update", self.host.ran)  # not before the pause is over
        self.host.time += 700
        self.up.tick()
        self.assertEqual(self.step(), "waiting")
        self.host.space = 1000
        self.offer("1.5.0")
        self.assertIn("storage", self.up.status()["problem"])

    def test_leaves_devices_alone_that_it_must_not_touch(self):
        self.offer("1.2.9")
        self.assertEqual(self.step(), "idle")
        self.host.pair = True
        self.offer()
        self.assertEqual(self.step(), "paired")
        self.host.pair, self.host.sure = False, False
        self.up.tick()
        self.assertEqual(self.host.ran, [])
        self.host.side = None
        self.offer()
        self.assertEqual((self.step(), self.host.ran), ("unsupported", []))

    def test_staff_can_restart_early_but_only_when_an_update_waits(self):
        with self.assertRaises(u.Refused):
            self.up.restart_now()
        self.offer()
        self.up.restart_now()
        self.assertEqual((self.step(), self.host.ran[-1]), ("restarting", "systemctl reboot"))

    def test_a_restart_that_is_not_accepted_is_tried_again(self):
        self.host.fails["systemctl reboot"] = (1, "")
        self.offer(start=0)
        self.assertEqual((self.step(), self.host.ran[-1]), ("waiting", "systemctl reboot"))
        self.assertIn("restart", self.up.status()["problem"])
        self.host.fails.clear()
        self.up.tick()
        self.assertEqual(self.step(), "restarting")

    def test_refuses_what_is_not_an_offer(self):
        up = u.Updater(Path(self.keep.name), self.host)
        good = {"version": "1.4.0", "url": "https://x.example/r.raucb", "restart": {"from": 1, "to": 2}}
        up.offer(good)
        for bad in ({"url": "http://x.example/r"}, {"url": "file:///etc/shadow"}, {"version": "1.4"}, {"version": "../1.4.0"}, {"restart": {"from": "1", "to": 2}}, {"restart": None}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                up.offer({**good, **bad})

    def test_a_damaged_state_file_starts_clean(self):
        Path(self.keep.name, "state.json").write_text("{")
        self.up = self.fresh()
        self.offer()
        self.assertEqual(self.step(), "waiting")
        self.assertEqual(json.loads(Path(self.keep.name, "state.json").read_text())["step"], "waiting")

    def test_a_missing_file_names_the_address_as_the_cause(self):
        self.offer(path="/missing.raucb")
        self.assertIn("404", self.up.status()["problem"])


if __name__ == "__main__":
    unittest.main()

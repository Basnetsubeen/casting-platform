"""The root shell behind the console's command line, driven through its real socket."""
import base64
import http.client
import json
import os
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

BASE = Path(__file__).resolve().parents[1] / "live-build-config/config"
PROGRAM = BASE / "includes.chroot/usr/local/sbin/os-shell"


class Local(http.client.HTTPConnection):
    def __init__(self, path):
        super().__init__("localhost", timeout=20)
        self.path = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.path)


@unittest.skipUnless(shutil.which("setsid") and Path("/proc").exists(), "needs Linux")
class OsShell(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.TemporaryDirectory()
        cls.path = cls.dir.name + "/shell.sock"
        cls.server = subprocess.Popen([sys.executable, "-B", str(PROGRAM)], env={**os.environ, "OS_SHELL_SOCKET": cls.path, "FLEET_SECRET": "never"}, stdout=subprocess.DEVNULL)
        for _ in range(100):
            if os.path.exists(cls.path):
                break
            time.sleep(0.05)

    @classmethod
    def tearDownClass(cls):
        cls.server.terminate()
        cls.server.wait()
        cls.dir.cleanup()

    def ask(self, method, path, body=None):
        c = Local(self.path)
        c.request(method, path, None if body is None else json.dumps(body))
        r = c.getresponse()
        out = r.status, json.loads(r.read())
        c.close()
        return out

    def open(self, owner="a", cols=80, rows=24):
        key = self.ask("POST", f"/shells?owner={owner}", {"cols": cols, "rows": rows})[1]["id"]
        self.addCleanup(self.ask, "DELETE", f"/shells/{key}?owner={owner}")
        return key

    def type(self, key, text, owner="a"):
        return self.ask("POST", f"/shells/{key}/input?owner={owner}", {"text": text})

    def lines(self, r, seen):
        """What the shell sends. It says something every ten seconds, so a time limit has to be here or a lost word waits for ever."""
        until = time.monotonic() + 30
        while True:
            yield json.loads(r.readline())
            if time.monotonic() > until:
                self.fail(f"Not seen in 30 seconds. Last printed: {bytes(seen())[-600:]!r}\n" + subprocess.run(["ps", "-eo", "pid,ppid,pgid,tpgid,stat,wchan:20,args", "--forest"], capture_output=True, text=True).stdout[-3000:])

    def read(self, key, want, start=0, owner="a"):
        """Everything printed from `start` until `want` shows up, or the shell ends."""
        c = Local(self.path)
        c.request("GET", f"/shells/{key}/output?owner={owner}&from={start}")
        r, text, at = c.getresponse(), b"", start
        try:
            for line in self.lines(r, lambda: text):
                if "ended" in line:
                    return text.decode(errors="replace"), at, line["ended"]
                at = line["at"]
                text += base64.b64decode(line.get("data", ""))
                if want and want.encode() in text:
                    return text.decode(errors="replace"), at, None
        finally:
            r.close()
            c.close()

    def test_only_its_own_user_can_open_the_socket(self):
        self.assertEqual(stat.S_IMODE(os.stat(self.path).st_mode), 0o600)

    def test_it_is_a_real_terminal_with_every_right_of_the_service(self):
        key = self.open()
        self.type(key, 'tty; echo "me=$(id -u) term=$TERM size=$(stty size) secret=[$FLEET_SECRET]"\r')
        text, _, _ = self.read(key, "secret=[]")
        self.assertIn("/dev/pts/", text)
        self.assertIn(f"me={os.getuid()} term=xterm-256color size=24 80 secret=[]", text)

    def test_a_new_size_reaches_the_program(self):
        key = self.open()
        self.assertEqual(self.ask("PUT", f"/shells/{key}/size?owner=a", {"cols": 132, "rows": 50})[0], 200)
        self.type(key, 'echo "size=$(stty size)"\r')
        self.assertIn("size=50 132", self.read(key, "size=50")[0])

    def test_ctrl_c_stops_a_program_and_the_shell_goes_on(self):
        key = self.open()
        self.type(key, "echo be''gun; sleep 60\r")
        _, at, _ = self.read(key, "begun")
        self.type(key, "\x03")
        self.type(key, "echo af''ter\r")
        self.assertIn("after", self.read(key, "after", at)[0])

    def test_someone_who_comes_back_gets_what_was_missed_and_nothing_twice(self):
        key = self.open()
        self.type(key, "echo o''ne\r")
        first, at, _ = self.read(key, "one")
        self.type(key, "echo t''wo\r")
        time.sleep(0.5)
        again, _, _ = self.read(key, "two", at)
        self.assertIn("one", first)
        self.assertNotIn("one", again)

    def test_a_flood_keeps_the_newest_output_and_its_place(self):
        key = self.open()
        self.type(key, "seq 1 400000; echo do''ne\r")
        time.sleep(3)
        text, at, _ = self.read(key, "done")
        self.assertLess(len(text), (1 << 20) + 200)
        self.assertGreater(at, 1 << 20)
        self.assertIn("400000", text)

    def test_a_slow_screen_makes_the_program_wait_and_misses_nothing(self):
        key = self.open()
        c = Local(self.path)
        c.request("GET", f"/shells/{key}/output?owner=a")
        r = c.getresponse()
        self.type(key, "echo; seq 1 600000; echo do''ne\r")
        time.sleep(2)
        text = b""
        for line in self.lines(r, lambda: text):
            text += base64.b64decode(line.get("data", ""))
            if b"done" in text:  # Not only at the end: some prompts add hundreds of hidden bytes.
                break
        r.close()
        c.close()
        numbers = [int(n) for n in text.replace(b"\r", b"").split(b"\n") if n.isdigit()]
        wrong = next((i for i, n in enumerate(numbers) if n != i + 1), None)
        self.assertEqual((wrong, len(numbers)), (None, 600000), numbers[max(0, (wrong or 0) - 3):(wrong or 0) + 3])

    def test_another_account_cannot_see_type_in_or_close_a_shell(self):
        key = self.open()
        for method, path, body in (("GET", "/output", None), ("POST", "/input", {"text": "id\r"}), ("PUT", "/size", {"cols": 80, "rows": 24}), ("DELETE", "", None)):
            with self.subTest(method=method):
                self.assertEqual(self.ask(method, f"/shells/{key}{path}?owner=b", body)[0], 404)
        self.type(key, "echo al''ive\r")
        self.assertIn("alive", self.read(key, "alive")[0])

    def test_exit_ends_it_and_says_how(self):
        key = self.open()
        self.type(key, "exit 7\r")
        self.assertEqual(self.read(key, None)[2], 7)
        self.assertEqual(self.type(key, "id\r")[0], 409)

    def test_closing_ends_the_shell_and_what_runs_in_it_but_not_a_detached_job(self):
        key = self.open()
        self.type(key, "nohup sleep 98 >/dev/null 2>&1 & sleep 97 & echo pids=$!.$(pgrep -n -x sleep || echo).; sleep 96\r")
        time.sleep(0.7)
        running = lambda n: subprocess.run(["pgrep", "-f", f"^sleep {n}$"], capture_output=True).returncode == 0
        self.assertTrue(running(96) and running(97) and running(98))
        self.ask("DELETE", f"/shells/{key}?owner=a")
        for _ in range(40):
            if not running(96) and not running(97):
                break
            time.sleep(0.1)
        self.assertFalse(running(96) or running(97))
        self.assertTrue(running(98))
        subprocess.run(["pkill", "-f", "^sleep 98$"])

    def test_a_wrong_request_is_refused_and_the_service_goes_on(self):
        key = self.open()
        for method, path, body in (("POST", "/shells?owner=a", {"cols": 0, "rows": 24}), ("POST", "/shells?owner=a", {"cols": "80", "rows": 24}), ("POST", "/shells", {"cols": 80, "rows": 24}),
                                   ("POST", f"/shells/{key}/input?owner=a", {"text": 5}), ("PUT", f"/shells/{key}/size?owner=a", {"cols": True, "rows": 24}), ("POST", "/shells?owner=a", [])):
            with self.subTest(body=body):
                self.assertEqual(self.ask(method, path, body)[0], 400)
        self.assertEqual(self.ask("GET", "/health")[0], 200)

    def test_the_oldest_forgotten_shell_makes_room_for_a_new_one(self):
        first = self.open("room")
        for _ in range(8):
            self.open("room")
        self.assertEqual(self.type(first, "id\r", "room")[0], 404)

    def test_many_shells_at_once_keep_apart(self):
        keys, seen = [self.open("m") for _ in range(4)], {}

        def one(i, key):
            self.type(key, f"echo sh''ell-{i}\r", "m")
            seen[i] = self.read(key, f"shell-{i}", owner="m")[0]
        threads = [threading.Thread(target=one, args=v) for v in enumerate(keys)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        for i in range(4):
            self.assertEqual([n for n in range(4) if f"shell-{n}" in seen[i]], [i])


class Unit(unittest.TestCase):
    def test_it_starts_with_the_device_and_comes_second_to_the_hotel(self):
        lines = (BASE / "includes.chroot/etc/systemd/system/os-shell.service").read_text().splitlines()
        for setting in ("RuntimeDirectoryMode=0700", "RuntimeDirectoryPreserve=yes", "Slice=user.slice", "KillMode=process", "Restart=always"):
            self.assertIn(setting, lines)
        self.assertIn("systemctl enable os-shell.service", (BASE / "hooks/live/0033-enable-os-shell.hook.chroot").read_text())
        build = (BASE.parents[1] / "build.sh").read_text()
        self.assertTrue("- /run/os-shell:/run/os-shell" in build, "the image doesn't give the backend the socket")


if __name__ == "__main__":
    unittest.main()

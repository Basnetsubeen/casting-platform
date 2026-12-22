"""Exercise a dedicated HLS process on the disposable four-port QA guest only."""
from concurrent.futures import ThreadPoolExecutor
import argparse
import http.client
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import tempfile
import threading
import time


class Local(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.host)


def counters():
    values = list(map(int, Path("/proc/stat").read_text().splitlines()[0].split()[1:9]))
    return sum(values), values[3] + values[4]


def exercise(dist, target, independent=False, silent_kind="RADIO"):
    root = Path(target)
    sock = str(root / "worker.sock")
    children = []
    stopped = threading.Event()
    cut = threading.Event()
    groups = ["239.255.75.1", "239.255.75.2"]

    def spawn(*args, **options):
        child = subprocess.Popen(args, **options)
        children.append(child)
        return child

    def query(path, body=None):
        # Keep transport behaviour identical for both sampling modes.
        conn = Local(sock, timeout=5)
        try:
            conn.request("PUT" if body else "GET", path, json.dumps(body) if body else None,
                         {"Content-Type": "application/json", "Connection": "close"})
            response = conn.getresponse()
            return response.status, response.read()
        finally:
            conn.close()

    def relay():
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sender:
            sender.bind(("127.0.0.1", 0))
            sender.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton("127.0.0.1"))
            sender.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 0)
            while not stopped.is_set() and (chunk := tx.stdout.read(1316)):
                if not cut.is_set():
                    sender.sendto(chunk, (groups[0], 5010))
                sender.sendto(chunk, (groups[1], 5010))

    def start(name, kind):
        body = dict(kind=kind, interfaceName="lo", maxChannels=4, maxConversions=0,
                    sources=[dict(url=f"udp://{g}:5010", video="copy", audioIsAac=True) for g in groups])
        status, raw = query("/channels/" + name, body)
        assert status == 200 and json.loads(raw)["result"] == "started", (status, raw)

    def playlist(name):
        status, raw = query(f"/channels/{name}/index.m3u8")
        assert status in (200, 503), (name, status)
        return raw if status == 200 else b""

    def segments(text):
        return [int(n) for n in re.findall(rb"^seg(\d+)\.ts\r?$", text, re.M)]

    def media(name, n):
        status, data = query(f"/channels/{name}/seg{n}.ts")
        assert status == 200 and data[:1] == b"G", (name, n, status)
        return data

    def verify(samples):
        for name, data in samples.items():
            raw = subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "stream=codec_name",
                                           "-of", "json", "pipe:0"], input=data, timeout=20)
            codecs = {s["codec_name"] for s in json.loads(raw)["streams"]}
            video = name == "tv" or (name == "silent" and silent_kind == "TV")
            assert codecs == ({"aac", "h264"} if video else {"aac"}), (name, codecs)

    try:
        worker = spawn("/usr/local/bin/node", str(dist / "index.js"), start_new_session=True,
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       env=dict(PATH="/usr/local/bin:/usr/bin:/bin", RUNTIME_DIRECTORY=target, IPTV_HLS_SOCKET_PATH=sock))
        deadline = time.monotonic() + 25
        while not Path(sock).exists():
            assert worker.poll() is None and time.monotonic() < deadline
            time.sleep(.25)
        # Encode once before adding pressure. Keep the synthetic headend independent
        # of the CPU cost of real-time H.264 encoding on an emulated processor.
        clip = str(root / "sample.ts")
        subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i",
                        "testsrc2=size=160x96:rate=12", "-f", "lavfi", "-i", "sine=frequency=440",
                        "-t", "10", "-c:v", "libx264", "-threads", "1", "-preset", "ultrafast", "-g", "12",
                        "-c:a", "aac", "-f", "mpegts", clip], timeout=40, check=True)
        tx = spawn("ffmpeg", "-nostdin", "-loglevel", "error", "-stream_loop", "-1", "-re", "-i",
                   clip, "-c", "copy", "-f", "mpegts", "pipe:1", stdout=subprocess.PIPE)
        thread = threading.Thread(target=relay, daemon=True)
        thread.start()
        # Three continuously runnable tasks on four vCPUs, bounded even if the harness disconnects.
        load = [spawn("timeout", "140", "nice", "-n", "10", "python3", "-c", "while True: pass") for _ in range(3)]
        before = counters()
        begin = time.monotonic()
        start("tv", "TV")
        start("radio", "RADIO")
        names = ["tv", "radio"]
        seen = {}
        while True:
            lists = {name: segments(playlist(name)) for name in names}
            for name in names:
                if lists[name]:
                    seen.setdefault(name, round(time.monotonic() - begin, 3))
            if all(len(nums) >= 3 for nums in lists.values()):
                break
            assert time.monotonic() - begin < 35, lists
            time.sleep(.15)
        assert not any(row.get("failover") for row in json.loads(query("/status")[1])["channels"])
        verify({n: media(n, lists[n][-1]) for n in names})
        last = {n: segments(playlist(n))[-1] for n in names}
        print("Primary ready", seen, "cut after", last, flush=True)
        def read_backup(name):
            text = playlist(name)
            nums = segments(text)
            if not nums or (name in last and (nums[-1] <= last[name] or b"#EXT-X-DISCONTINUITY\n" not in text)):
                return None
            data = media(name, nums[-1])
            return data, nums[-1], round(time.monotonic() - fault, 3)

        def player(name):
            # Open each connection and read the healthy programme before
            # the cut, as a real TV or radio would do.
            assert segments(playlist(name))
            barrier.wait(15)
            assert cut.wait(15)
            while time.monotonic() - fault < 40:
                result = read_backup(name)
                if result:
                    return result
                time.sleep(.12)
            raise AssertionError(name + " did not switch")

        ready, samples, switched = {}, {}, {}
        def record(name, result):
            samples[name], switched[name], ready[name] = result
            print("Backup media", name, ready[name], "seconds", flush=True)

        with ThreadPoolExecutor(max_workers=2) as pool:
            if independent:
                barrier = threading.Barrier(3)
                players = {name: pool.submit(player, name) for name in names}
                barrier.wait(15)
            fault = time.monotonic()
            cut.set()
            start("silent", silent_kind)
            while len(ready) < 3:
                for name in names + ["silent"]:
                    if name in ready:
                        continue
                    if independent and name in players:
                        if players[name].done():
                            record(name, players[name].result())
                        continue
                    result = read_backup(name)
                    if result:
                        record(name, result)
                assert time.monotonic() - fault < 40, ready
                time.sleep(.12)
        verify(samples)
        rows = json.loads(query("/status")[1])["channels"]
        assert len(rows) == 3 and all(r.get("failover") and r["state"] == "ready" for r in rows), rows
        # Reject a stale playlist that was served just once.
        deadline = time.monotonic() + 12
        while not all(segments(playlist(n))[-1] > switched[n] for n in switched):
            assert time.monotonic() < deadline, switched
            time.sleep(.2)
        after = counters()
        busy = round(100 * (1 - (after[1] - before[1]) / (after[0] - before[0])), 1)
        assert all(p.poll() is None for p in load) and busy >= 70, busy
        assert thread.is_alive() and tx.poll() is None
        print("RESULT", json.dumps(dict(cpuBusy=busy, silentKind=silent_kind, primarySeconds=seen, backupSeconds=ready)), flush=True)
    finally:
        stopped.set()
        for child in reversed(children):
            child.terminate()
        for child in children:
            try:
                child.wait(6)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
        if children:
            try:
                os.killpg(children[0].pid, 9)
            except ProcessLookupError:
                pass


if __name__ == "__main__":
    if not __debug__ or Path("/sys/class/dmi/id/sys_vendor").read_text().strip() != "QEMU":
        raise SystemExit("Requires the isolated QA VM and enabled assertions")
    assert Path("/run/casting-slot-confirmed").exists() and os.cpu_count() == 4
    assert not Path("/etc/casting-monitor-webhook.json").exists()
    for i in range(1, 5):
        assert Path(f"/sys/class/net/port{i}/address").read_text().strip() == f"52:54:00:00:11:0{i}"
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dist", type=Path, nargs="?", default=Path("/opt/iptv-hls/dist"))
    parser.add_argument("--independent", action="store_true",
                        help="Poll TV and radio concurrently while tuning the silent channel")
    parser.add_argument("--silent-kind", choices=("TV", "RADIO"), default="RADIO",
                        help="Type of channel tuned after the primary is cut")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(dir="/run") as work:
        exercise(args.dist, work, independent=args.independent, silent_kind=args.silent_kind)

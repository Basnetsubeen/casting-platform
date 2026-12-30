"""Run only inside a disposable QA appliance. See FULL-VM.md."""
import copy
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from urllib.request import Request, build_opener, ProxyHandler


def alert_title(label):
    """Same wording as backend/src/alerts/checks.ts."""
    return label + (" need" if label.lower().endswith("s") else " needs") + " attention"


def run(*args):
    return subprocess.check_output(args, text=True).strip()


def socket(path, route, body=None):
    args = ["curl", "-fsS", "--max-time", "120", "--unix-socket", "/run/" + path]
    if body:
        args += ["-H", "Content-Type: application/json", "-d", json.dumps(body)]
    return json.loads(run(*args, "http://localhost/" + route))


def gateway(**command):
    return socket("network-config-service/network-config.sock", "gateway", command)


def installed_slot():
    for slot in ("A", "B"):
        if "rauc.slot=" + slot in Path("/proc/cmdline").read_text().split():
            return slot
    return None


def check_images(services, directory=Path("/opt/casting-platform/images")):
    # Slots share Docker storage. A tag alone cannot prove which release is
    # running after an interrupted update. Check the image IDs used by running containers.
    expected = []
    for service in services:
        tag, digest = (directory / (service + ".tar.id")).read_text().split()
        if service == "db":
            assert tag == "postgres:16", tag
        else:
            assert tag.startswith("casting-platform/" + service + ":"), tag
        assert re.fullmatch("sha256:[a-f0-9]{64}", digest), service
        expected.append(tag + " " + digest)
    ids = run("docker", "ps", "-q", "--no-trunc").splitlines()
    assert len(ids) == len(services), (len(ids), len(services))
    actual = run("docker", "container", "inspect", "--format", "{{.Config.Image}} {{.Image}}", *ids).splitlines()
    assert sorted(actual) == sorted(expected), (actual, expected)
    print("PASS", len(services), "running images match slot pins", flush=True)


def catalog_rows(api):
    # Under emulation the API can time out before the individual daemons reply.
    # Retry transient states only. Never infer the configured state of a missing row.
    deadline = time.monotonic() + 100
    while True:
        rows = api("GET", "ops/services")
        assert len(rows) == 3 and {r["service"] for r in rows} == {"radius", "snmp", "pms"}, rows
        pending = [r["service"] for r in rows if r["state"] in ("unavailable", "starting", "degraded")]
        if not pending:
            return rows
        if time.monotonic() >= deadline:
            raise AssertionError(f"Catalogue did not become ready for {pending}")
        print("Waiting for catalogue", pending, flush=True)
        time.sleep(4)


def drops_tcp(rules, port):
    # nft prints the live packet/byte counters between the port and verdict.
    return bool(re.search(rf"\btcp dport {port} (?:counter packets [0-9]+ bytes [0-9]+ )?drop\b", rules))


def six_port():
    return os.environ.get("AURORA_QA_SIX_PORT") == "1"


def health():
    units = ("systemd-networkd systemd-resolved nftables ssh avahi-daemon docker "
             "ssh-host-keys lock-down-live-console "
             "network-config-service device-manager portal-service pms-service security-service device-status iptv-probe iptv-hls headend-service hotel-multicast "
             "dnsmasq casting-platform-load-images casting-platform casting-backup-control.socket "
             "portal-block casting-backup-request.path casting-restore-verify.path "
             "casting-monitor.timer casting-backup.timer casting-backup-health.timer").split()
    if installed_slot():
        assert not Path("/.dockerenv").exists()
        assert subprocess.run(["systemd-detect-virt", "--container", "--quiet"]).returncode == 1
        units.remove("lock-down-live-console")
        units.extend(["rauc", "casting-boot-health"])
        assert Path("/run/casting-slot-confirmed").exists()
        assert Path("/var/lib/casting-monitor").samefile("/srv/casting/casting-monitor")
        assert not Path("/run/live/medium").is_mount()
        root = run("findmnt", "-no", "SOURCE", "/")
        assert Path(root).samefile("/dev/disk/by-partlabel/casting-root-" + installed_slot().lower())
        assert run("findmnt", "-no", "FSTYPE", "/") == "ext4"
        assert "boot=live" not in Path("/proc/cmdline").read_text()
        if "compatible=casting-gateway-amd64-luks2-" in Path("/etc/rauc/system.conf").read_text():
            mapping = Path("/dev/mapper/casting-state")
            assert mapping.samefile(run("findmnt", "-nro", "SOURCE", "--mountpoint", "/srv/casting"))
            backing = Path("/dev/disk/by-partlabel/casting-state").resolve(strict=True)
            run("cryptsetup", "isLuks", "--type", "luks2", str(backing))
            device = run("findmnt", "-nro", "MAJ:MIN", "--mountpoint", "/srv/casting")
            assert (Path("/sys/dev/block") / device / "slaves" / backing.name).exists()
            for folder in ("/home", "/var/lib/docker", "/etc/network-config-service", "/srv/casting/commission",
                           "/var/lib/portal-service", "/var/lib/pms-service", "/var/lib/device-manager",
                           "/var/lib/casting-monitor", "/var/lib/casting-backup"):
                assert Path(folder).stat().st_dev == mapping.stat().st_rdev, folder
            print("PASS LUKS2 backing and persistent mounts", flush=True)
    else:
        assert "noeject" in Path("/proc/cmdline").read_text().split()
    for name in units:
        assert run("systemctl", "is-active", name) == "active", name
    failed = run("systemctl", "--failed", "--no-legend", "--plain")
    assert not failed, failed
    assert "passwordauthentication no" in run("sshd", "-T").splitlines()
    assert "--autologin" not in run("systemctl", "show", "-p", "ExecStart", "getty@tty1")
    assert not Path("/etc/sudoers.d/live").exists()
    for name in ("/root/.ssh/authorized_keys", "/opt/casting-platform/.env"):
        assert run("stat", "-Lc", "%a:%u", name) == "600:0"
    print("PASS systemd services, timers, backup socket and SSH policy", flush=True)
    for path, route in [
        ("network-config-service/network-config.sock", "health"),
        ("device-manager/device-manager.sock", "health"),
        ("portal-service/portal.sock", "ready"),
        ("pms-service/pms.sock", "status"),
        ("security-service/security.sock", "health"),
        ("device-status/status.sock", "health"),
        ("iptv-probe/probe.sock", "results"),
        ("iptv-hls/hls.sock", "status"),
        ("headend-service/headend.sock", "status"),
    ]:
        assert run("stat", "-Lc", "%a:%u", "/run/" + path) == "600:0"
        response = socket(path, route)
        if route == "ready":
            assert response["ready"] and response["subnet"] == "10.10.20.0/24"
        if route == "health":
            assert response["ok"]
        print("PASS", path, route, flush=True)
    services = ["db", "backend", "cms", "tv-landing", "casting-proxy"]
    overlay = Path("/opt/casting-platform/docker-compose.override.yml")
    if overlay.is_file() and "# Generated by stage-catalog.sh" in overlay.read_text().splitlines():
        services.extend(f"catalog-{name}" for name in ("radius", "snmp", "pms"))
        if "  console-tls:" in overlay.read_text().splitlines():
            services.append("console-tls")
        for row in catalog_rows(authenticated_api()):
            assert row["state"] == ("healthy" if row["enabled"] else "stopped"), row
            print("PASS", row["service"], row["detail"], flush=True)
    check_images(services)
    for url in ["4000/health", "4100/health", "3000/casting-api/health",
                "3000/config", "3000/management", "3000/tablet", "5173/"]:
        content = run("curl", "-fsS", "--max-time", "90", "http://127.0.0.1:" + url)
        if url.endswith("/health"):
            assert json.loads(content)["ok"]
        else:
            assert "<html" in content.lower()
        print("PASS", url, flush=True)
    # A missing file comes back as the TV page, so the type is what proves the clip is there.
    kind = run("curl", "-fsS", "--max-time", "30", "-o", "/dev/null", "-w", "%{content_type}", "http://127.0.0.1:5173/cast-test.mp4")
    assert kind == "video/mp4", kind
    print("PASS", "casting test clip", flush=True)


def authenticated_api():
    env = dict(line.split("=", 1) for line in Path("/opt/casting-platform/.env").read_text().splitlines()
               if "=" in line and not line.startswith("#"))
    headers = {"Content-Type": "application/json"}

    def api(method, path, data=None):
        binary = isinstance(data, bytes)
        request_headers = dict(headers)
        if data is None:
            request_headers.pop("Content-Type", None)
        if binary:
            request_headers["Content-Type"] = "application/octet-stream"
        payload = data if binary or data is None else json.dumps(data).encode()
        req = Request("http://127.0.0.1:4000/api/" + path, method=method, headers=request_headers,
                      data=payload)
        with build_opener(ProxyHandler({})).open(req, timeout=120) as response:
            return None if response.status == 204 else json.load(response)

    password = env.get("ADMIN_PASSWORD")
    if not password and env.get("ADMIN_SCRYPT"):
        # Only an isolated QA guest receives this temporary test fixture.
        if Path("/sys/class/dmi/id/sys_vendor").read_text().strip() != "QEMU":
            raise RuntimeError("Disposable QEMU guest required")
        credential = Path("/run/qa/admin.secret")
        if (credential.is_symlink() or credential.stat().st_uid != 0 or credential.stat().st_mode & 0o077
                or run("findmnt", "-nro", "FSTYPE", "-T", str(credential)) != "tmpfs"):
            raise RuntimeError("Missing private QA credential in tmpfs")
        password = credential.read_text().strip()
    login = api("POST", "auth/login", {"username": env.get("ADMIN_USERNAME", "admin"),
                                         "password": password})
    headers["Authorization"] = "Bearer " + login["token"]
    return api


def active_monitor(api, required=(), *, wait_for_clear=False):
    # The watchdog and API can still show the unconfirmed boot for one cycle each.
    deadline = time.monotonic() + (240 if required else 90)
    while True:
        if any(Path(folder, "casting-monitor.pause").exists() for folder in ("/etc", "/run")):
            raise AssertionError("Maintenance hold is active")
        monitor = api("GET", "ops/monitor")
        missing = set(required) - {item["id"] for item in monitor.get("services", []) if item["state"] == "up"}
        # After reboot the API can report "up" one sample before a persisted
        # incident clears. Never count that old incident as a new fault.
        if wait_for_clear and not missing:
            open_titles = {a["title"] for a in monitor["open"]}
            missing.update(s["id"] for s in monitor["services"] if s["id"] in required
                           and s["name"] + " needs attention" in open_titles)
        if not monitor["stale"] and monitor["recovery"] == "active" and not missing:
            return monitor
        if time.monotonic() >= deadline:
            raise AssertionError(f"Monitor did not become active, last state {monitor['recovery']}, stale={monitor['stale']}, waiting for {sorted(missing)}")
        time.sleep(3)


def signal_proxy(cid, sig, main_is_node):
    # A signal from inside the PID namespace can leave PID 1 running.
    # Use Docker for that case. Older images launch Node as a child of npm.
    if main_is_node:
        run("docker", "kill", "--signal", sig, cid)
    else:
        run("docker", "exec", cid, "sh", "-ec", """
            found=0
            for path in /proc/[0-9]*; do
                [ "$(cat "$path/comm" 2>/dev/null)" = node ] || continue
                kill "-$1" "${path##*/}"
                found=1
            done
            test "$found" = 1
        """, "sh", sig)


def verified_restart(name, actions, attempts, changed):
    # Docker may restart a worker after its client has stopped waiting.
    # Require independent identity, budget and probe evidence in both cases.
    expected = ["failed", "requested", "submitted", "restored"]
    pending = name == "casting-proxy" and actions == ["failed", "requested", "restored"]
    return changed and attempts == 1 and (actions == expected or pending)


def settled_watchdog(report):
    # One healthy read may still have an open incident from the previous boot.
    deadline = time.monotonic() + 320
    while True:
        data = report()
        waiting = [key for key, row in data["services"].items()
                   if not row["ok"] or row.get("incident") or row.get("successes", 0) < 2]
        if not waiting:
            return data
        if time.monotonic() >= deadline:
            raise AssertionError(f"Services still settling before recovery test: {waiting}")
        time.sleep(8)


def recover(name):
    # Run only with the disposable test profile checked in main().
    assert name in ("iptv-probe", "iptv-hls", "casting-proxy")
    if name == "iptv-hls":
        assert installed_slot() and not socket("iptv-hls/hls.sock", "status")["channels"], "Use an idle test guest"
        assert socket("iptv-probe/probe.sock", "results")["targetCount"] == 0, "Use an empty test lineup"
    assert not Path("/etc/casting-monitor-webhook.json").exists()
    api = authenticated_api()

    def report():
        data = json.loads(Path("/var/lib/casting-monitor/status.json").read_text())
        assert not data["maintenance"] and -1 <= time.time() - data["at"] < 100
        return data

    def identity():
        if name in ("iptv-probe", "iptv-hls"):
            return run("systemctl", "show", "-p", "MainPID", "--value", name)
        return run("docker", "inspect", "--format", "{{.State.StartedAt}}", cid)

    def signal_guest(sig):
        if name in ("iptv-probe", "iptv-hls"):
            run("systemctl", "kill", "--kill-who=main", "--signal=" + sig, name)
        else:
            signal_proxy(cid, sig, main_is_node)

    active_monitor(api)
    settled_watchdog(report)
    snapshot = active_monitor(api, {name}, wait_for_clear=True)
    data = report()
    assert all(row["ok"] and not row.get("incident") for row in data["services"].values())
    assert not data["services"][name]["attempts"], "Use a fresh copy with no attempts in the last hour"
    label = next(s["name"] for s in snapshot["services"] if s["id"] == name and s["state"] == "up")
    title = alert_title(label)
    assert not any(a["title"] == title for a in snapshot["open"])
    if name == "casting-proxy":
        cid = run("docker-compose", "-f", "/opt/casting-platform/docker-compose.yml", "ps", "-q", name)
        assert len(cid) == 64 and run("docker", "inspect", "--format", "{{.State.Status}}", cid) == "running"
        main_is_node = run("docker", "exec", cid, "cat", "/proc/1/comm") == "node"
    before = identity()
    assert before and before != "0"
    start = data["at"]
    alert = None
    print("Suspending", name, flush=True)
    try:
        signal_guest("STOP")
        if name == "casting-proxy":
            probe = subprocess.run(["curl", "-s", "--noproxy", "*", "--max-time", "4", "-o", "/dev/null",
                                    "http://127.0.0.1:4100/health"])
            assert probe.returncode == 28, "Expected a timeout from the suspended casting proxy"
            print("PASS casting proxy health probe timed out", flush=True)
        deadline = time.monotonic() + 360
        while time.monotonic() < deadline:
            time.sleep(6)
            data = report()
            actions = [e["action"] for e in reversed(data["events"]) if e["name"] == name and e["at"] > start]
            current = api("GET", "ops/monitor")
            assert not current["stale"]
            if not alert:
                alert = next((a["id"] for a in current["open"] if a["title"] == title), None)
                if alert:
                    print("PASS staff incident opened for", label, flush=True)
            if "restored" in actions and alert and any(a["id"] == alert for a in current["history"]):
                attempts = len(data["services"][name]["attempts"])
                assert verified_restart(name, actions, attempts, identity() != before), actions
                assert any(s["id"] == name and s["state"] == "up" for s in current["services"])
                print("PASS", name, "restarted once, two healthy readings, staff incident cleared", flush=True)
                return
        raise AssertionError((name, actions, bool(alert)))
    finally:
        if identity() == before:
            signal_guest("CONT")


def property_setting(create):
    api = authenticated_api()
    assert api("GET", "network/gateway")["base"] == gateway()["base"]
    expected = {"backend", "casting-proxy", "cms", "tv-landing", "iptv-probe", "iptv-hls"}
    active_monitor(api, expected)
    assert api("GET", "dm/health")["ok"]
    assert api("GET", "ops/backup-status")["available"]
    for route in ("ops/backups", "ops/system-info", "pms/status", "admin/iptv/channels",
                  "admin/iptv/settings", "wifi/plans", "services"):
        assert api("GET", route) is not None, route
    print("PASS gateway, devices, backups, operations, PMS, IPTV, Wi-Fi and services APIs", flush=True)
    path = "admin/site-config"
    marker = {"hotspot": {"portalTitle": "Virtual appliance acceptance"}}
    if create:
        assert not api("GET", path)["payload"]
        api("PUT", path, marker)
    assert api("GET", path)["payload"] == marker
    print("PASS authenticated PostgreSQL property setting", flush=True)


def verify_playback():
    """Use the installed worker over its Unix socket. No channel or hotel records are edited."""
    import hashlib
    import re
    import socket as net
    import threading

    assert installed_slot() and not Path("/etc/casting-monitor-webhook.json").exists()
    runtime = Path("/usr/local/bin/node")
    pid = run("systemctl", "show", "iptv-hls", "-p", "MainPID", "--value")
    assert pid.isdecimal() and pid != "0" and Path("/proc", pid, "exe").samefile(runtime)
    worker = Path("/opt/iptv-hls")
    manifest = json.loads((worker / "build-hashes.json").read_text())["payload"]
    files = [runtime, Path("/etc/systemd/system/iptv-hls.service"), *(worker / "dist").rglob("*.js")]
    assert (worker / "dist/index.js") in files
    assert set(manifest) == {str(path.relative_to("/")) for path in files}
    for path in files:
        assert path.is_file() and not path.is_symlink(), path
        with path.open("rb") as stream:
            assert hashlib.file_digest(stream, "sha256").hexdigest() == manifest[str(path.relative_to("/"))], path
    print("PASS installed IPTV worker, unit and active runtime", run(str(runtime), "-v"), flush=True)
    api = authenticated_api()
    service = "iptv-hls/hls.sock"
    first = socket(service, "status")
    assert not first["channels"] and first["max"] >= 2
    monitor = active_monitor(api)
    assert any(s["id"] == "iptv-hls" and s["state"] == "up" for s in monitor["services"])
    assert not any(a["title"] == "TV streaming needs attention" for a in monitor["open"])
    primary, backup = "239.255.74.1", "239.255.74.2"
    active = []
    cut = threading.Event()

    probe = "iptv-probe/probe.sock"
    previous = socket(probe, "results")
    assert previous["targetCount"] == 0 and previous["results"] == {}, "Use an empty test lineup"

    def targets(interface, sources):
        result = run("curl", "-fsS", "--max-time", "12", "--unix-socket", "/run/" + probe,
                     "-X", "PUT", "-H", "Content-Type: application/json",
                     "-d", json.dumps({"interfaceName": interface, "sources": sources}),
                     "-o", "/dev/null", "-w", "%{http_code}", "http://localhost/targets")
        assert result == "204"

    def signals(expected):
        urls = ["udp://" + group + ":5004" for group in (primary, backup)]
        before = socket(probe, "results")["results"]
        targets("lo", urls)
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            time.sleep(1)
            sample = socket(probe, "results")["results"]
            if all(key in sample and sample[key]["checkedAt"] != before.get(key, {}).get("checkedAt") for key in urls):
                assert [sample[key]["status"] for key in urls] == [expected, "healthy"], sample
                assert (sample[urls[1]]["video"], sample[urls[1]]["audio"]) == ("h264", "aac")
                print("PASS signal probe, primary", expected, "and backup healthy", flush=True)
                return
        raise AssertionError("Signal probe did not sample both test feeds")

    def relay(pipe):
        with net.socket(net.AF_INET, net.SOCK_DGRAM) as sender:
            sender.bind(("127.0.0.1", 0))
            sender.setsockopt(net.IPPROTO_IP, net.IP_MULTICAST_IF, net.inet_aton("127.0.0.1"))
            sender.setsockopt(net.IPPROTO_IP, net.IP_MULTICAST_TTL, 0)
            sender.setsockopt(net.IPPROTO_IP, net.IP_MULTICAST_LOOP, 1)
            while chunk := pipe.read(1316):
                if not cut.is_set():
                    sender.sendto(chunk, (primary, 5004))
                sender.sendto(chunk, (backup, 5004))

    def request(channel, path="", method="GET", payload=None):
        args = ["curl", "-sS", "--max-time", "12", "--unix-socket", "/run/" + service, "-X", method,
                "-w", "%{http_code}", "http://localhost/channels/" + channel + path]
        if payload:
            args.extend(["-H", "Content-Type: application/json", "-d", json.dumps(payload)])
        raw = subprocess.check_output(args)
        return int(raw[-3:]), raw[:-3]

    def start(kind):
        channel = "qa-" + kind.lower()
        sources = [{"url": "udp://" + group + ":5004", "audioIsAac": True} for group in (primary, backup)]
        began = time.monotonic()
        code, data = request(channel, method="PUT", payload={
            "kind": kind, "interfaceName": "lo", "maxChannels": first["max"], "sources": sources,
            "maxConversions": first["maxConversions"] if first["maxConversions"] != first["autoMaxConversions"] else "auto"})
        assert code == 200 and json.loads(data)["result"] == "started", (channel, code, data)
        active.append(channel)
        return channel, began

    def media(channel, switched, began, after=-1):
        # Count from the original request or fault, including time spent checking the other stream.
        limit = 32 if after < 0 else 40
        while time.monotonic() - began < limit:
            code, playlist = request(channel, "/index.m3u8")
            assert code in (200, 503), (channel, code, socket(service, "status")["channels"])
            numbers = [int(i) for i in re.findall(rb"^seg(\d+)\.ts\r?$", playlist, re.M)]
            if numbers and max(numbers) > after and (after < 0 or b"#EXT-X-DISCONTINUITY" in playlist.splitlines()):
                elapsed = time.monotonic() - began
                assert elapsed < limit, (channel, elapsed, limit)
                break
            time.sleep(0.5)
        else:
            raise AssertionError("No new HLS segment for " + channel)
        current = next(c for c in socket(service, "status")["channels"] if c["id"] == channel)
        assert current["state"] == "ready" and bool(current.get("failover")) == switched, current
        code, segment = request(channel, "/seg%d.ts" % max(numbers))
        assert code == 200
        samples.append((channel, switched, segment))
        print("PASS", channel, "backup" if switched else "primary", "segment", max(numbers),
              "observed within %.2fs" % elapsed, flush=True)
        return max(numbers)

    def incident(resolved=None):
        deadline = time.monotonic() + 150
        while time.monotonic() < deadline:
            for channel in active:
                assert request(channel, "/index.m3u8")[0] == 200
            sample = api("GET", "ops/monitor")
            if not sample["stale"]:
                for alert in sample["history" if resolved else "open"]:
                    if resolved:
                        if alert["id"] == resolved and alert["clearedAt"]:
                            return resolved
                    elif alert["title"] == "TV streaming needs attention" and "2 streams are using an alternate feed" in alert["detail"]:
                        assert "udp:" not in alert["detail"] and "239." not in alert["detail"]
                        return alert["id"]
            time.sleep(5)
        raise AssertionError("Timed out waiting for IPTV incident " + ("clear" if resolved else "open"))

    # Keep diagnostic encoding and decoding outside the live switchover.
    # Otherwise a slow ffprobe can starve the simulated viewer on TCG.
    import tempfile
    samples = []
    clip = tempfile.TemporaryDirectory()
    source = str(Path(clip.name) / "sample.ts")
    subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i",
                    "testsrc2=size=160x96:rate=12", "-f", "lavfi", "-i", "sine=frequency=440",
                    "-t", "10", "-c:v", "libx264", "-threads", "1", "-preset", "ultrafast", "-g", "12",
                    "-c:a", "aac", "-f", "mpegts", source], timeout=60, check=True)
    tx = subprocess.Popen(["ffmpeg", "-nostdin", "-loglevel", "error", "-stream_loop", "-1",
                           "-re", "-i", source, "-c", "copy", "-f", "mpegts", "pipe:1"],
                          stdout=subprocess.PIPE)
    thread = threading.Thread(target=relay, args=(tx.stdout,), daemon=True)
    thread.start()
    try:
        tv, tuned = start("TV")
        last = media(tv, False, tuned)
        signals("healthy")
        lost = time.monotonic()
        cut.set()
        # Read the live playlist immediately, before the discontinuity rolls
        # out of its sliding window while the independent probe samples.
        media(tv, True, lost, last)
        signals("unhealthy")
        radio, tuned = start("RADIO")
        media(radio, True, tuned)
        opened = incident()
        print("PASS staff warning for alternate feeds", flush=True)
    finally:
        tx.kill()
        tx.wait(timeout=10)
        thread.join(timeout=5)
        clip.cleanup()
        for channel in active:
            request(channel, method="DELETE")
        active.clear()
        targets(previous["interfaceName"], [])
    assert socket(probe, "results")["targetCount"] == 0
    assert not socket(service, "status")["channels"]
    incident(opened)
    for channel, switched, segment in samples:
        probe = subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "stream=codec_name",
                                         "-of", "json", "pipe:0"], input=segment, timeout=20)
        codecs = {s["codec_name"] for s in json.loads(probe)["streams"]}
        assert codecs == ({"aac"} if channel == "qa-radio" else {"h264", "aac"}), codecs
        print("PASS codecs", channel, "backup" if switched else "primary", sorted(codecs), flush=True)
    print("PASS stream cleanup and staff incident resolution", flush=True)


def main(phase):
    if not __debug__ or phase not in ("health", "save", "interrupt", "verify", "recover-iptv-probe",
                                      "recover-casting-proxy", "recover-iptv-hls", "verify-recovery", "verify-playback"):
        raise SystemExit("Use a documented VM phase with Python assertions enabled")
    assert "QEMU" in Path("/sys/class/dmi/id/sys_vendor").read_text()
    assert run("findmnt", "-n", "-o", "FSTYPE", "-T", "/var/lib/docker") == "ext4"
    assert run("docker", "info", "--format", "{{.Driver}}") == "overlay2"
    data = "/dev/disk/by-partlabel/casting-state" if installed_slot() else "/dev/vda2"
    assert int(run("blockdev", "--getsize64", data)) > 15 * 1024**3
    state = gateway()
    assert not state["simulation"] and not state["pending"]
    roles = ["WAN", "HOTSPOT", "VLAN_TRUNK", "CORPORATE"]
    if six_port():
        assert phase in ("health", "interrupt", "verify-playback"), "Use the six-port gateway fixture for setup and verification"
        roles = ["WAN", "HOTSPOT", "VLAN_TRUNK", "WAN", "CORPORATE", "HOTSPOT"]
    assert [p["mac"].lower() for p in state["ports"] if p["present"]] == [
        f"52:54:00:00:11:0{i}" for i in range(1, len(roles) + 1)]
    assert [p["role"] for p in state["config"]["ports"]] == roles
    if phase != "interrupt":
        health()
    if phase == "verify-playback":
        return verify_playback()
    if phase.startswith("recover-"):
        return recover(phase[len("recover-"):])
    if phase == "verify-recovery":
        api = authenticated_api()
        snapshot = active_monitor(api)
        report = json.loads(Path("/var/lib/casting-monitor/status.json").read_text())
        boot = int(next(line.split()[1] for line in Path("/proc/stat").read_text().splitlines()
                        if line.startswith("btime ")))
        for name in ("iptv-probe", "casting-proxy"):
            events = [e for e in report["events"] if e["name"] == name and e["at"] < boot]
            assert [e["action"] for e in events[:4]] == ["restored", "submitted", "requested", "failed"]
            row = report["services"][name]
            assert row["ok"] and not row.get("incident")
            attempt = events[2]["at"]
            if report["at"] - attempt < 3600:
                assert attempt in row["attempts"]
            label = next(s["name"] for s in snapshot["services"] if s["id"] == name and s["state"] == "up")
            assert any(e["title"] == alert_title(label) for e in snapshot["history"])
            print("PASS recovery history and restart limit across reboot", name, flush=True)
        return
    if phase == "health":
        return
    if phase != "interrupt":
        property_setting(phase == "save")
    plan = copy.deepcopy(state["config"])

    def send(action, **kwargs):
        return gateway(actor="vm-acceptance", action=action, base=state["base"], **kwargs)

    if phase == "save":
        assert not state["draft"]
        plan["ports"][2].update(vlanIds=[340], tags=[dict(id=340, subnet="10.34.0.0/24")])
        plan["ports"][3]["pool"] = dict(start="10.10.40.30", end="10.10.40.45", lease=600)
        plan["routes"] = [dict(portId="port4", gateway="10.10.40.2", destination="10.99.0.0/24", metric=20)]
        plan["rules"] = [{"action": "drop", "protocol": "tcp", "port": 9001, "from": "port2", "to": "port1"}]
        saved = send("saveDraft", plan=plan)
        assert saved["draft"]["plan"] == plan and saved["config"] == state["config"]
        send("preview", plan=plan)
        state = send("apply", plan=plan)
        state = send("confirm", changeId=state["pending"]["id"])
        assert not state["pending"] and not state["draft"]
        assert state["config"] == plan
        print("PASS save, review, apply and confirm", flush=True)
    elif phase == "interrupt":
        assert plan["rules"][0]["port"] == 9001
        plan["rules"][0]["port"] = 9002
        state = send("apply", plan=plan)
        assert state["pending"] and state["config"] == plan
        assert drops_tcp(run("nft", "list", "table", "inet", "hotelgw"), 9002)
        print("PASS unconfirmed change is active. Reboot now.", flush=True)
    else:
        assert state["pending"] is None, "Gateway rollback is still pending"
        assert "table inet hotelgw_switch" not in run("nft", "list", "tables"), "Traffic still on hold"
        history = state["history"]
        assert history[0]["actor"] == "system" and history[0]["event"] == "Restored after restart"
        assert history[1]["event"] == "Apply requested" and history[2]["event"] == "Confirmed"
        assert plan["rules"][0]["port"] == 9001
        assert "10.34.0.1/24" in run("ip", "-4", "addr", "show", "vlan340")
        assert "10.99.0.0/24 via 10.10.40.2 dev port4" in run("ip", "route")
        assert "PoolSize=16" in Path("/etc/systemd/network/10-port4.network").read_text()
        rules = run("nft", "list", "table", "inet", "hotelgw")
        assert drops_tcp(rules, 9001) and "tcp dport 9002" not in rules
        print("PASS reboot, rollback audit, confirmed VLAN, route, DHCP pool and firewall")


if __name__ == "__main__":
    main(sys.argv[1])

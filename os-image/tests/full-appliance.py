"""Run only inside a disposable four-port appliance. See FULL-VM.md."""
import copy
import json
import subprocess
import sys
import time
from pathlib import Path
from urllib.request import Request, build_opener, ProxyHandler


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


def health():
    units = ("systemd-networkd systemd-resolved nftables ssh avahi-daemon docker "
             "ssh-host-keys lock-down-live-console "
             "network-config-service device-manager portal-service pms-service iptv-probe iptv-hls "
             "dnsmasq casting-platform-load-images casting-platform casting-backup-control.socket "
             "portal-block casting-backup-request.path casting-restore-verify.path "
             "casting-monitor.timer casting-backup.timer casting-backup-health.timer").split()
    if installed_slot():
        units.remove("lock-down-live-console")
        units.extend(["rauc", "casting-boot-health"])
        assert Path("/run/casting-slot-confirmed").exists()
        assert Path("/var/lib/casting-monitor").samefile("/srv/casting/casting-monitor")
        assert not Path("/run/live/medium").is_mount()
        root = run("findmnt", "-no", "SOURCE", "/")
        assert Path(root).samefile("/dev/disk/by-partlabel/casting-root-" + installed_slot().lower())
        assert run("findmnt", "-no", "FSTYPE", "/") == "ext4"
        assert "boot=live" not in Path("/proc/cmdline").read_text()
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
        ("iptv-probe/probe.sock", "results"),
        ("iptv-hls/hls.sock", "status"),
    ]:
        assert run("stat", "-Lc", "%a:%u", "/run/" + path) == "600:0"
        response = socket(path, route)
        if route == "ready":
            assert response["ready"] and response["subnet"] == "10.10.20.0/24"
        if route == "health":
            assert response["ok"]
        print("PASS", path, route, flush=True)
    containers = run("docker", "ps", "--format", "{{.Image}}").splitlines()
    assert sorted(containers) == sorted(["postgres:16"] + [
        f"casting-platform/{svc}:appliance" for svc in ("backend", "cms", "tv-landing", "casting-proxy")
    ]), containers
    for url in ["4000/health", "4100/health", "3000/casting-api/health",
                "3000/config", "3000/management", "3000/tablet", "5173/"]:
        content = run("curl", "-fsS", "--max-time", "90", "http://127.0.0.1:" + url)
        if url.endswith("/health"):
            assert json.loads(content)["ok"]
        else:
            assert "<html" in content.lower()
        print("PASS", url, flush=True)


def authenticated_api():
    env = dict(line.split("=", 1) for line in Path("/opt/casting-platform/.env").read_text().splitlines()
               if "=" in line and not line.startswith("#"))
    headers = {"Content-Type": "application/json"}

    def api(method, path, data=None):
        req = Request("http://127.0.0.1:4000/api/" + path, method=method, headers=headers,
                      data=json.dumps(data).encode() if data else None)
        with build_opener(ProxyHandler({})).open(req, timeout=120) as response:
            return json.load(response)

    login = api("POST", "auth/login", {"username": env.get("ADMIN_USERNAME", "admin"),
                                         "password": env["ADMIN_PASSWORD"]})
    headers["Authorization"] = "Bearer " + login["token"]
    return api


def recover(name):
    # Run only with the disposable test profile checked in main().
    assert name in ("iptv-probe", "casting-proxy")
    assert not Path("/etc/casting-monitor-webhook.json").exists()
    api = authenticated_api()

    def report():
        data = json.loads(Path("/var/lib/casting-monitor/status.json").read_text())
        assert not data["maintenance"] and -1 <= time.time() - data["at"] < 100
        return data

    def identity():
        if name == "iptv-probe":
            return run("systemctl", "show", "-p", "MainPID", "--value", name)
        return run("docker", "inspect", "--format", "{{.State.StartedAt}}", cid)

    def signal_guest(sig):
        if name == "iptv-probe":
            run("systemctl", "kill", "--kill-who=main", "--signal=" + sig, name)
        else:
            # PID 1 may be npm. Freeze the actual Node workers in this container.
            run("docker", "exec", cid, "sh", "-ec", """
                found=0
                for path in /proc/[0-9]*; do
                    [ "$(cat "$path/comm" 2>/dev/null)" = node ] || continue
                    kill "-$1" "${path##*/}"
                    found=1
                done
                test "$found" = 1
            """, "sh", sig)

    data = report()
    assert all(row["ok"] and not row.get("incident") for row in data["services"].values())
    assert not data["services"][name]["attempts"], "Use a fresh copy with no attempts in the last hour"
    snapshot = api("GET", "ops/monitor")
    assert snapshot["recovery"] == "active" and not snapshot["stale"]
    label = next(s["name"] for s in snapshot["services"] if s["id"] == name and s["state"] == "up")
    title = label + " needs attention"
    assert not any(a["title"] == title for a in snapshot["open"])
    if name == "casting-proxy":
        cid = run("docker-compose", "-f", "/opt/casting-platform/docker-compose.yml", "ps", "-q", name)
        assert len(cid) == 64 and run("docker", "inspect", "--format", "{{.State.Status}}", cid) == "running"
    before = identity()
    assert before and before != "0"
    start = data["at"]
    alert = None
    print("Suspending", name, flush=True)
    try:
        signal_guest("STOP")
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
                assert actions == ["failed", "requested", "submitted", "restored"], actions
                assert len(data["services"][name]["attempts"]) == 1 and identity() != before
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
    monitor = api("GET", "ops/monitor")
    assert not monitor["stale"] and monitor["recovery"] == "active", monitor["recovery"]
    expected = {"backend", "casting-proxy", "cms", "tv-landing", "iptv-probe", "iptv-hls"}
    assert expected <= {item["id"] for item in monitor["services"] if item["state"] == "up"}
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


def main(phase):
    if not __debug__ or phase not in ("health", "save", "interrupt", "verify", "recover-iptv-probe",
                                      "recover-casting-proxy", "verify-recovery"):
        raise SystemExit("Use a documented VM phase with Python assertions enabled")
    assert "QEMU" in Path("/sys/class/dmi/id/sys_vendor").read_text()
    assert run("findmnt", "-n", "-o", "FSTYPE", "-T", "/var/lib/docker") == "ext4"
    assert run("docker", "info", "--format", "{{.Driver}}") == "overlay2"
    data = "/dev/disk/by-partlabel/casting-state" if installed_slot() else "/dev/vda2"
    assert int(run("blockdev", "--getsize64", data)) > 15 * 1024**3
    state = gateway()
    assert not state["simulation"] and not state["pending"]
    assert [p["mac"].lower() for p in state["ports"] if p["present"]] == [
        f"52:54:00:00:11:0{i}" for i in range(1, 5)]
    assert [p["role"] for p in state["config"]["ports"]] == [
        "WAN", "HOTSPOT", "VLAN_TRUNK", "CORPORATE"]
    if phase != "interrupt":
        health()
    if phase.startswith("recover-"):
        return recover(phase[len("recover-"):])
    if phase == "verify-recovery":
        api = authenticated_api()
        report = json.loads(Path("/var/lib/casting-monitor/status.json").read_text())
        snapshot = api("GET", "ops/monitor")
        assert snapshot["recovery"] == "active" and not snapshot["stale"]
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
            assert any(e["title"] == label + " needs attention" for e in snapshot["history"])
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
        assert "tcp dport 9002 drop" in run("nft", "list", "table", "inet", "hotelgw")
        print("PASS unconfirmed change is active. Reboot now.", flush=True)
    else:
        history = state["history"]
        assert history[0]["actor"] == "system" and history[0]["event"] == "Confirmation timed out"
        assert history[1]["event"] == "Apply requested" and history[2]["event"] == "Confirmed"
        assert plan["rules"][0]["port"] == 9001
        assert "10.34.0.1/24" in run("ip", "-4", "addr", "show", "vlan340")
        assert "10.99.0.0/24 via 10.10.40.2 dev port4" in run("ip", "route")
        assert "PoolSize=16" in Path("/etc/systemd/network/10-port4.network").read_text()
        rules = run("nft", "list", "table", "inet", "hotelgw")
        assert "tcp dport 9001 drop" in rules and "tcp dport 9002" not in rules
        print("PASS reboot, rollback audit, confirmed VLAN, route, DHCP pool and firewall")


if __name__ == "__main__":
    main(sys.argv[1])

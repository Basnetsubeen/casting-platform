"""Inside the isolated acceptance VM only. Requires a fresh test property."""
import base64
import hashlib
import json
import re
import runpy
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.request import ProxyHandler, build_opener

vm = runpy.run_path(str(Path(__file__).with_name("full-appliance.py")))
run = vm["run"]
HOME = Path("/home/rollback-evidence")
PHOTO = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def fingerprint():
    slot = vm["installed_slot"]()
    version = Path("/etc/casting-release").read_text().strip()
    flags = dict(line.split("=", 1) for line in run("grub-editenv", "/boot/efi/EFI/BOOT/grubenv", "list").splitlines())
    assert flags["ORDER"].split()[0] == flags["last_good"] == slot
    assert flags["confirmed_" + slot] == version
    assert flags["boot_fail_count"] == flags["boot_pending"] == flags["repair_attempted"] == "0"
    running = set(run("docker", "inspect", "-f", "{{.Image}}", *run("docker", "ps", "-q").split()).splitlines())
    images = {}
    for marker in Path("/opt/casting-platform/images").glob("*.tar.id"):
        name, expected = marker.read_text().split()
        assert run("docker", "image", "inspect", "-f", "{{.Id}}", name) == expected
        images[name] = expected
    assert len(images) == len(running) and running == set(images.values()), "A running container differs from this release"
    worker = digest(Path("/opt/iptv-hls/dist/runner.js").read_bytes())
    print("PASS confirmed", slot, version, "running containers match release, IPTV", worker[:12], flush=True)
    return dict(slot=slot, version=version, images=images, worker=worker)


def write_stay(api, number, suffix):
    assert not any(room["roomNumber"] == number for room in api("GET", "rooms"))
    path = "rooms/" + number
    room = api("POST", "rooms", dict(roomNumber=number, chromecastIp="192.0.2." + number[-2:]))
    guest = "Fixture " + suffix
    assert api("PUT", path + "/guest", dict(guestDisplayName=guest))["checkedIn"]
    message = api("POST", "ops/" + path + "/messages", dict(title="QA " + suffix, body="Synthetic request"))
    at = (datetime.now(timezone.utc) + timedelta(hours=12)).isoformat(timespec="seconds").replace("+00:00", "Z")
    api("PUT", "ops/" + path + "/wake-up", dict(at=at))
    upload = api("POST", "library/uploads", dict(name=suffix+".png", size=len(PHOTO)))
    url = "library/uploads/" + upload["id"]
    assert api("PUT", url + "?offset=0", PHOTO)["received"] == len(PHOTO)
    item = api("POST", url + "/finish", dict(title="QA " + suffix))["item"]
    return dict(number=number, id=room["id"], guest=guest, message=message, wake=at, media=item["id"])


def verify_stay(api, stay):
    number = stay["number"]
    room, = [r for r in api("GET", "rooms") if r["roomNumber"] == number]
    assert room["id"] == stay["id"] and room["guestDisplayName"] == stay["guest"]
    path = "rooms/" + number
    assert api("GET", path + "/guest-experience")["checkedIn"]
    assert stay["message"] in api("GET", "ops/" + path + "/messages")
    call, = [c for c in api("GET", "ops/wake-ups")["upcoming"] if c["room"] == number]
    assert datetime.fromisoformat(call["at"]) == datetime.fromisoformat(stay["wake"])
    assert any(item["id"] == stay["media"] for item in api("GET", "library")["items"])
    with build_opener(ProxyHandler({})).open("http://127.0.0.1:4000/media/files/"+stay["media"], timeout=60) as f:
        assert f.read() == PHOTO
    print("PASS room", number, "stay, guest message, wake-up and uploaded media bytes", flush=True)


def network():
    config = vm["gateway"]()["config"]
    assert "10.34.0.1/24" in run("ip", "-4", "addr", "show", "vlan340")
    management = "port5" if vm["six_port"]() else "port4"
    assert f"10.99.0.0/24 via 10.10.40.2 dev {management}" in run("ip", "route")
    assert "PoolSize=16" in Path(f"/etc/systemd/network/10-{management}.network").read_text()
    assert "tcp dport 9001 drop" in run("nft", "list", "table", "inet", "hotelgw")
    return digest(json.dumps(config, sort_keys=True).encode())


def compare_logs(paths):
    """Compare guest evidence against host-side digests from earlier boots."""
    if not __debug__ or len(paths) < 3:
        raise SystemExit("Supply baseline, candidate and at least one restored log with assertions enabled")
    expected = {}
    for index, path in enumerate(paths):
        text = Path(path).read_text()
        phase = ("baseline", "candidate", "restored")[min(index, 2)]
        assert "Traceback" not in text and f"PASS {phase} confirmed gateway" in text, path
        rows = re.findall(r"^EVIDENCE (baseline|candidate) ([0-9a-f]{64})$", text, re.M)
        assert [name for name, _ in rows] == ["baseline", "candidate"][:index+1], path
        for name, checksum in rows:
            assert checksum == expected.setdefault(name, checksum), f"{name} evidence changed in {path}"
    print("PASS both evidence files match their first recorded SHA-256 digests")


def main(phase):
    if not __debug__ or phase not in ("baseline", "candidate", "restored", "fallback", "upgrade"):
        raise SystemExit("Run with assertions enabled and specify baseline, candidate, restored, fallback or upgrade")
    assert Path("/home").is_mount() and Path("/home").samefile("/srv/casting/home")
    assert vm["installed_slot"]() and Path("/run/casting-slot-confirmed").is_file()
    assert not Path("/etc/casting-monitor-webhook.json").exists(), "Use an isolated test property"
    vm["main"]("health")
    identity = fingerprint()
    if phase != "baseline":
        baseline = json.loads((HOME / "baseline.json").read_bytes())["identity"]
        if phase == "candidate":
            assert all(baseline[k] != identity[k] for k in ("version", "slot", "worker", "images"))
        elif phase == "upgrade":
            # A root-only maintenance release preserves all pinned application images.
            assert identity["slot"] != baseline["slot"]
            run("dpkg", "--compare-versions", identity["version"], "gt", baseline["version"])
            assert identity["images"] == baseline["images"] and identity["worker"] == baseline["worker"]
        else:
            assert baseline == identity
    api = vm["authenticated_api"]()
    if phase == "baseline":
        assert not HOME.exists() and not api("GET", "rooms")
        HOME.mkdir(mode=0o700)
    vm["property_setting"](False)
    for suffix, number in [("baseline", "9811"), ("candidate", "9822")]:
        path = HOME / (suffix + ".json")
        if phase == suffix:
            assert not path.exists()
            record = dict(boot=Path("/proc/sys/kernel/random/boot_id").read_text().strip(),
                          identity=identity, network=network(), stay=write_stay(api, number, suffix))
            with path.open("x") as stream:
                json.dump(record, stream, sort_keys=True)
            run("sync", "-f", str(path))
        record = json.loads(path.read_bytes())
        assert network() == record["network"]
        verify_stay(api, record["stay"])
        if phase == suffix:
            assert record["identity"] == identity
        elif suffix == "candidate":
            assert all(record["identity"][k] != identity[k] for k in ("version", "slot", "worker", "images"))
        if phase != suffix:
            assert record["boot"] != Path("/proc/sys/kernel/random/boot_id").read_text().strip()
        print("EVIDENCE", suffix, digest(path.read_bytes()), flush=True)
        if phase in ("baseline", "fallback", "upgrade"):
            break
    print("PASS", phase, "confirmed gateway, VLAN, route, DHCP, firewall and shared home", flush=True)


if __name__ == "__main__":
    if sys.argv[1:2] == ["compare"]:
        compare_logs(sys.argv[2:])
    else:
        main(sys.argv[1])

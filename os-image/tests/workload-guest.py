"""Real appliance lifecycle check with a locally loaded, pinned Alpine image."""
import json
import re
import runpy
import sys
import time
from pathlib import Path
from urllib.error import HTTPError

vm = runpy.run_path(str(Path(__file__).with_name("full-appliance.py")))
run = vm["run"]
NAME = "qa-alpine"
CID = "hotel-addon-" + NAME
PATH = "ops/workloads"


def main(phase, digest):
    if not __debug__ or phase not in ("deploy", "after") or not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
        raise SystemExit("Expected deploy|after and a full test image ID")
    assert Path("/sys/class/dmi/id/sys_vendor").read_text().strip() == "QEMU"
    assert Path("/run/casting-slot-confirmed").exists()
    assert Path("/home/rollback-evidence/baseline.json").exists()
    assert not Path("/etc/casting-monitor-webhook.json").exists()
    assert run("systemctl", "is-active", "casting-workloads") == "active"
    api = vm["authenticated_api"]()

    def state(expected, action=None):
        rows = (api("POST", PATH + "/" + NAME + "/" + action) if action else api("GET", PATH))
        row, = rows
        assert row["name"] == NAME and row["image"] == digest and row["state"] == expected, row
        print("PASS custom container", action or "inspect", expected, flush=True)

    def http():
        limit = time.monotonic() + 90
        while time.monotonic() < limit:
            if run("docker", "exec", CID, "sh", "-c", "wget -T 5 -qO- http://127.0.0.1:8088/ || true") == "hello":
                print("PASS isolated Alpine HTTP service answered", flush=True)
                return
            time.sleep(2)
        raise AssertionError("HTTP failed")

    marker = Path("/home/rollback-evidence/workload.id")
    if phase == "deploy":
        assert api("GET", PATH) == [] and not marker.exists()
        try:
            api("POST", PATH + "/" + NAME + "/deploy")
        except HTTPError as exc:
            assert exc.code == 503
        else:
            raise AssertionError("Unregistered deployment accepted")
        filename = Path("/run/qa/profile.json")
        filename.write_text(json.dumps(dict(name=NAME, image=digest, uid=1000, cpu=.25, memory=48,
            args=["sh", "-ec", "set -eu\nprintf 'HTTP/1.0 200 OK\\r\\nContent-Length: 5\\r\\n\\r\\nhello' >/tmp/reply\nwhile :; do nc -l -p 8088 </tmp/reply >/dev/null; done"])))
        run("casting-workloads", "approve", str(filename))
        state("approved")
        state("running", "deploy")
        http()
        state("running", "restart")
        state("exited", "stop")
        state("running", "start")
        http()
        info, = json.loads(run("docker", "inspect", CID))
        hc = info["HostConfig"]
        assert not hc["Privileged"] and hc["NetworkMode"] == "none" and hc["ReadonlyRootfs"]
        assert hc["Memory"] == 48*1024**2 and hc["PidsLimit"] == 128
        assert hc["CapDrop"] in (["ALL"], ["CAP_ALL"])
        assert info["Config"]["User"] == "1000:1000"
        marker.write_text(info["Id"])
        print("PASS independent image under enforced limits", flush=True)
    else:
        state("running")
        assert run("docker", "inspect", "-f", "{{.Id}}", CID) == marker.read_text()
        http()
        print("PASS same custom service survived OS rollback", flush=True)
        state("exited", "stop")
        state("approved", "remove")
        run("casting-workloads", "revoke", NAME)
        assert api("GET", PATH) == []
        print("PASS custom profile revoked", flush=True)


if __name__ == "__main__":
    main(*sys.argv[1:])

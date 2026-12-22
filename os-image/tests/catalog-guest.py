"""Exercise only the disposable, isolated four-port A/B appliance."""
import json
from pathlib import Path
import runpy
import sys
import time

vm = runpy.run_path(str(Path(__file__).with_name("full-appliance.py")))
run = vm["run"]


def main(phase):
    if not __debug__ or phase not in ("exercise", "after"):
        raise SystemExit("Use exercise or after with assertions enabled.")
    assert Path("/sys/class/dmi/id/sys_vendor").read_text().strip() == "QEMU"
    assert Path("/run/casting-slot-confirmed").exists()
    assert Path("/home/rollback-evidence/baseline.json").is_file()
    assert not Path("/etc/casting-monitor-webhook.json").exists()
    assert "kexalgorithms sntrup761x25519-sha512@openssh.com" in run("sshd", "-T").splitlines()
    assert Path("/etc/rauc/release-pq.pem").is_file()
    api = vm["authenticated_api"]()

    def rows():
        return {row["service"]: row for row in api("GET", "ops/services")}

    def wait(service, state, starts=0):
        deadline = time.monotonic() + 180
        while time.monotonic() < deadline:
            row = rows()[service]
            if row["state"] == state and row["starts"] >= starts:
                print("PASS", service, state, row["detail"], flush=True)
                return
            time.sleep(3)
        raise AssertionError(row)

    def change(service, action):
        api("POST", f"ops/services/{service}/{action}")

    ids = {}
    for service in ("pms", "radius", "snmp"):
        cid = run("docker", "ps", "-q", "--no-trunc", "--filter", "label=com.docker.compose.project=casting-platform",
                  "--filter", "label=com.docker.compose.service=service-" + service)
        assert len(cid) == 64
        info = json.loads(run("docker", "inspect", cid))[0]
        hc = info["HostConfig"]
        assert hc["NetworkMode"] == "none" and not hc["Privileged"] and hc["ReadonlyRootfs"]
        assert hc["CapDrop"] in (["ALL"], ["CAP_ALL"]) and info["Config"]["User"] == "node"
        assert hc["Memory"] > 0 and hc["PidsLimit"] == 64
        ids[service] = cid
    print("PASS catalogue resource limits, no external network, unprivileged daemons", flush=True)
    if phase == "exercise":
        for name in ids:
            wait(name, "healthy")
        change("pms", "restart")
        wait("pms", "healthy", 2)
        before = rows()["snmp"]["starts"]
        run("docker", "exec", ids["snmp"], "node", "-e", """
          const fs=require("fs"),pid=Number(fs.readFileSync("/tmp/snmp.pid","utf8"));
          if(pid<=1||fs.readFileSync("/proc/"+pid+"/comm","utf8").trim()!=="snmpd") process.exit(1);
          process.kill(pid,"SIGKILL");
        """)
        wait("snmp", "healthy", before + 1)
        print("PASS automatic recovery after SNMP daemon failure", flush=True)
        change("radius", "stop")
        wait("radius", "stopped")
    else:
        assert rows()["radius"]["state"] == "stopped", "Operator intent was lost"
        change("radius", "start")
        for name in ids:
            wait(name, "healthy")
        print("PASS service state persisted across rollback", flush=True)


if __name__ == "__main__":
    main(sys.argv[1])

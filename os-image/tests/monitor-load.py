"""Exercise the installed watchdog on the isolated, synthetic four-NIC guest."""
import json
import math
import multiprocessing
import os
from pathlib import Path
import runpy
import statistics
import time

STATUS = Path("/var/lib/casting-monitor/status.json")


def consume(seconds):
    # Independent hard stop even if the test runner loses its connection.
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        sum(range(8000))


def usage():
    fields = list(map(int, Path("/proc/stat").read_text().splitlines()[0].split()[1:9]))
    return sum(fields), fields[3] + fields[4]


def status():
    data = json.loads(STATUS.read_text())
    assert not data["maintenance"] and -1 <= time.time() - data["at"] < 90, "Stale or paused monitor"
    return data


def main():
    if not __debug__ or Path("/sys/class/dmi/id/sys_vendor").read_text().strip() != "QEMU":
        raise SystemExit("Disposable QEMU appliance with assertions enabled required")
    assert Path("/run/casting-slot-confirmed").exists()
    assert Path("/home/rollback-evidence/baseline.json").exists()
    assert not Path("/etc/casting-monitor-webhook.json").exists()
    vm = runpy.run_path(str(Path(__file__).with_name("full-appliance.py")))
    ports = vm["gateway"]()["ports"]
    assert [p["mac"].lower() for p in ports if p["present"]] == [f"52:54:00:00:11:0{i}" for i in range(1, 5)]
    cpus = len(os.sched_getaffinity(0))
    assert 1 <= cpus <= 4
    monitor = runpy.run_path("/usr/local/sbin/casting-monitor")
    vm["settled_watchdog"](status)
    api = vm["authenticated_api"]()
    services = api("GET", "ops/services")
    assert all(r["state"] == "healthy" for r in services)
    counts = {r["service"]: r["starts"] for r in services}
    assert set(counts) == {"pms", "radius", "snmp"}
    initial = status()
    jobs = [multiprocessing.Process(target=consume, args=(230,)) for _ in range(cpus)]
    times, misses, ticks = [], [], set()
    try:
        for job in jobs:
            job.start()
        total, idle = usage()
        start = time.monotonic()
        while time.monotonic() - start < 180:
            at = time.monotonic()
            readings = monitor["sample"]()
            assert set(readings) == set(monitor["TARGETS"])
            elapsed = time.monotonic() - at
            times.append(elapsed)
            failed = [key for key, ok in readings.items() if not ok]
            misses.extend(failed)
            snapshot = status()
            if snapshot["at"] > initial["at"] and snapshot["at"] not in ticks:
                ticks.add(snapshot["at"])
                misses.extend("timer:" + name for name in monitor["TARGETS"]
                              if not snapshot["services"][name]["ok"])
            print("sweep", len(times), round(elapsed, 3), "seconds, failures", failed, flush=True)
            time.sleep(max(0, 9 - elapsed))
        end_total, end_idle = usage()
        busy = 100 * (1 - (end_idle - idle) / (end_total - total))
        assert all(job.is_alive() for job in jobs)
    finally:
        for job in jobs:
            if job.pid:
                job.terminate()
                job.join(timeout=4)
    after = status()
    attempts = [name for name, row in after["services"].items()
                if any(t > initial["at"] for t in row["attempts"])]
    events = [e for e in after["events"] if e["at"] > initial["at"]]
    print("CPU %.1f%%, %d checks, median %.3fs, p95 %.3fs, max %.3fs, %d watchdog samples" %
          (busy, len(times) * len(readings), statistics.median(times),
           sorted(times)[math.ceil(.95 * len(times)) - 1], max(times), len(ticks)), flush=True)
    print("Misses", misses, "recoveries", attempts, "watchdog events", events, flush=True)
    assert busy >= 85 and len(ticks) >= 3 and len(times) >= 10
    assert not misses and not attempts and not events
    final = api("GET", "ops/services")
    assert {row["service"] for row in final} == set(counts)
    for row in final:
        assert row["starts"] == counts[row["service"]] and row["state"] == "healthy", row
    print("PASS CPU load without missed checks or service restarts")


if __name__ == "__main__":
    main()

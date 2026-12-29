"""Sample an Aurora Linux host in place. Read kernel counters only, write JSON to stdout."""
import argparse
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import time


def snapshot(ports, proc=Path("/proc")):
    cpu = list(map(int, (proc / "stat").read_text().splitlines()[0].split()[1:9]))
    mem = {row.split(":")[0]: int(row.split()[1]) for row in (proc / "meminfo").read_text().splitlines()
           if row.startswith(("MemAvailable:", "MemTotal:"))}
    net = {}
    for line in (proc / "net/dev").read_text().splitlines()[2:]:
        name, _, numbers = line.strip().rpartition(":")
        if name in ports:
            fields = list(map(int, numbers.split()))
            net[name] = tuple(fields[i] for i in (0, 8, 2, 10, 3, 11))
    return (time.monotonic(), sum(cpu), cpu[3] + cpu[4],
            (mem["MemTotal"] - mem["MemAvailable"]) / 1024, net)


def interval(a, b, ports):
    seconds, ticks = b[0] - a[0], b[1] - a[1]
    idle = b[2] - a[2]
    sample = {"cpu_busy_pct": 100 * (ticks - idle) / ticks if ticks > 0 and 0 <= idle <= ticks else None,
              "used_memory_mib": b[3]}
    for port in ports:
        for i, field in enumerate(("rx_mbps", "tx_mbps", "rx_errors", "tx_errors", "rx_drops", "tx_drops")):
            key = f"{port}.{field}"
            sample[key] = None
            if port not in a[4] or port not in b[4] or seconds <= 0:
                continue
            delta = b[4][port][i] - a[4][port][i]
            if delta >= 0:
                sample[key] = delta * 8 / seconds / 1e6 if i < 2 else delta
    return sample


def summarise(samples):
    result = {}
    for key in samples[0]:
        values = sorted(row[key] for row in samples if row[key] is not None)
        metric = {"valid": len(values), "missing": len(samples) - len(values)}
        if values:
            if key.endswith(("_drops", "_errors")):
                metric["observed_total"] = sum(values)
            else:
                metric["p95"] = round(values[math.ceil(len(values) * .95) - 1], 3)
                metric["peak"] = round(values[-1], 3)
        result[key] = metric
    return result


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--samples", type=int, default=60)
    p.add_argument("--interval", type=int, default=2, help="Seconds between samples")
    p.add_argument("--port", action="append", required=True, help="Linux interface, repeat for each physical port")
    args = p.parse_args()
    if not 1 <= args.samples <= 3600 or not 1 <= args.interval <= 60:
        p.error("Choose 1–3600 samples at 1–60 seconds each.")
    ports = set(args.port)
    before = snapshot(ports)
    if ports - before[4].keys():
        p.error("A requested interface is absent. Check the controller port assignments.")
    start = before[0]
    stamp = datetime.now(timezone.utc).isoformat()
    rows = []
    for _ in range(args.samples):
        time.sleep(args.interval)
        after = snapshot(ports)
        rows.append(interval(before, after, sorted(ports)))
        before = after
    print(json.dumps({"started_utc": stamp, "seconds": round(before[0] - start, 3),
                      "intervals": len(rows), "metrics": summarise(rows)}, indent=2))


if __name__ == "__main__":
    main()

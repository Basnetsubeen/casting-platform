#!/usr/bin/env python3
"""Two small appliances on one hotel network. One is switched off, unplugged, frozen and restarted, and the other takes over.

  python3 os-image/tests/pair/drill.py                  every step
  python3 os-image/tests/pair/drill.py up               the named steps, on devices that stay up in between
Steps: up unplugged power back switch cable frozen shutdown split attack remove down
"""
import json, subprocess, sys, tempfile, time
from pathlib import Path

ROOT, IMAGE = Path(__file__).resolve().parents[3], "hotel-pair-drill"
NETS = {"wan": ("198.51.100", "port1"), "guest": ("10.10.20", "port2"), "cable": ("169.254.212", "port4"), "staff": ("10.10.40", "port5")}
ACTIVE_ADDRESS = {"port1": "198.51.100.2/24", "port5": "10.10.40.1/24"}
failed = []


def sh(*command, check=True, **options):
    done = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True, **options)
    if check and done.returncode:
        raise SystemExit(" ".join(command)[:200] + "\n" + done.stderr[-1500:])
    return done.stdout.strip()


docker = lambda *a, **o: sh("docker", *a, **o)
on = lambda box, *a, **o: docker("exec", box, *a, **o)


def check(name, ok, more=""):
    print(("PASS " if ok else "FAIL ") + name + (f"  ({more})" if more != "" else ""), flush=True)
    if not ok:
        failed.append(name)


def until(what, seconds=60):
    end = time.time() + seconds
    while time.time() < end:
        try:
            if what():
                return True
        except (ValueError, TypeError, KeyError, SystemExit):
            pass
        time.sleep(0.3)
    return False


def status(box):
    return json.loads(on(box, "curl", "-s", "-m", "2", "--unix-socket", "/run/hotel-pair/pair.sock", "http://x/status"))


def tell(box, **sent):
    return json.loads(on(box, "curl", "-s", "-m", "20", "--unix-socket", "/run/network-config-service/network-config.sock", "-H", "content-type: application/json", "-d", json.dumps(sent), "http://x/pair"))


role = lambda box: status(box)["role"]
serving = lambda box: role(box) == "active"
protected = lambda box: serving(box) and status(box)["problem"] is None
addresses = lambda box: {i["ifname"]: a["local"] for i in json.loads(on(box, "ip", "-j", "-4", "address")) for a in i["addr_info"] if i["ifname"].startswith("port")}


def rows(box):
    db = on(box, "docker", "ps", "-qf", "label=com.docker.compose.service=db")
    n, last = on(box, "docker", "exec", db, "psql", "-qAtU", "casting", "casting_platform", "-c", "SELECT count(*), extract(epoch FROM max(at)) FROM beat").split("|")
    return int(n), float(last)


def writing(box):
    first = rows(box)[0]
    time.sleep(1)
    return rows(box)[0] > first


def watched(since, until_=None):
    """Longest time without internet, and every moment two devices answered as the gateway."""
    lines = [json.loads(l) for l in on("pair-client", "cat", "/watch.log").splitlines() if l.endswith("]")]
    lines = [l for l in lines if since - 1 <= l[0] <= (until_ or 9e12)]
    good, gap = since, 0.0
    for at, _, online in lines:
        if online:
            gap, good = max(gap, at - good), at
    return round(gap, 1), [l for l in lines if len(l[1]) > 1]


def one_gateway(since, limit, name):
    time.sleep(1)
    gap, both = watched(since)
    check(f"{name}: hotel offline for at most {limit} seconds", gap <= limit, f"{gap} seconds")
    check(f"{name}: never two gateways", not both, both[:2] or "")


def device(name, last):
    docker("create", "--name", name, "--hostname", name, "--privileged", "--cgroupns", "private", "--tmpfs", "/run", "--tmpfs", "/tmp", "-v", "pair-drill-images:/images:ro", "--network", "none", IMAGE)
    docker("network", "disconnect", "none", name)
    for net, (prefix, port) in NETS.items():
        docker("network", "connect", "--ip", f"{prefix}.{last}", "--driver-opt", "com.docker.network.endpoint.ifname=" + port, "pair-" + net, name)


def wire(box, net, state):
    """Pulls a cable out, or puts it back. Works on the far end, so the device loses its link like it would for real."""
    index = on(box, "cat", f"/sys/class/net/{NETS[net][1]}/iflink")
    docker("run", "--rm", "--privileged", "--network", "host", IMAGE, "sh", "-c", f"for i in /sys/class/net/*; do [ $(cat $i/ifindex) = {index} ] && ip link set $(basename $i) {state}; done; true")


def up():
    docker("build", "-q", "-t", IMAGE, "-f", str(ROOT / "os-image/tests/pair/Dockerfile"), str(ROOT))
    for net, (prefix, _) in NETS.items():
        docker("network", "create", "--subnet", prefix + ".0/24", "--gateway", prefix + ".254", "-o", "com.docker.network.bridge.enable_ip_masquerade=false", "pair-" + net)
    docker("volume", "create", "pair-drill-images")
    docker("pull", "-q", "postgres:16", check=False)
    subprocess.run("docker save postgres:16 | docker run --rm -i -v pair-drill-images:/images debian:12-slim sh -c 'cat > /images/postgres.tar'", shell=True, check=True)
    make = "import('/opt/network-config-service/dist/gateway.js').then(async g => { const { DEFAULT_ZONE_CONFIG: z } = await import('/opt/network-config-service/dist/types.js');" \
           "const c = g.firstBootPlan(['port1','port2','port3','port4','port5','port6'], z); c.ports[0].staticWan = { address: '198.51.100.2/24', gateway: '198.51.100.9', dns: ['198.51.100.9'] };" \
           "c.ports[3].role = 'PAIR'; console.log(JSON.stringify(c)) })"
    plan = docker("run", "--rm", IMAGE, "node", "-e", make)
    device("pair-a", 101)
    device("pair-b", 102)
    with tempfile.NamedTemporaryFile("w", suffix=".json") as file:
        file.write(plan)
        file.flush()
        docker("cp", file.name, "pair-a:/etc/network-config-service/ports.json")
    docker("run", "-d", "--name", "pair-outside", "--network", "pair-wan", "--ip", "198.51.100.9", IMAGE, "python3", "-m", "http.server", "80")
    docker("create", "--name", "pair-client", "--cap-add", "NET_ADMIN", "--cap-add", "NET_RAW", "--network", "none", IMAGE, "sh", "-c", "ip route replace default via 10.10.40.1; exec python3 /watch.py")
    docker("network", "disconnect", "none", "pair-client")
    docker("network", "connect", "--ip", "10.10.40.50", "--driver-opt", "com.docker.network.endpoint.ifname=staff0", "pair-staff", "pair-client")
    docker("cp", str(ROOT / "os-image/tests/pair/watch.py"), "pair-client:/watch.py")
    docker("start", "pair-a", "pair-client")
    check("the first device serves", until(lambda: addresses("pair-a").get("port5") == "10.10.40.1" and writing("pair-a"), 90))
    docker("start", "pair-b")
    check("a new device starts by itself", until(lambda: status("pair-b")["paired"] is False and tell("pair-b", action="switch"), 40))
    key = tell("pair-a", action="create", port="port4").get("key", "")
    check("a typing mistake is refused", "key" in tell("pair-b", action="join", key=key[:-1] + ("2" if key[-1] != "2" else "3")).get("message", ""))
    start = time.time()
    tell("pair-b", action="join", key=key)
    check("the spare goes silent", until(lambda: role("pair-b") == "spare" and "port5" not in addresses("pair-b"), 20), addresses("pair-b"))
    check("the spare has a complete copy", until(lambda: protected("pair-a"), 90), f"{time.time() - start:.0f} seconds")


def unplugged():
    """Every hotel cable of the working device comes out. Only right after `up`: a device that has just taken over doesn't hand back for ten minutes."""
    start = time.time()
    for net in ("staff", "guest"):
        wire("pair-a", net, "down")
    check("hotel cables out: it hands over", until(lambda: serving("pair-b") and role("pair-a") == "spare", 25), f"{time.time() - start:.1f} seconds")
    one_gateway(start, 10, "hotel cables out")
    for net in ("staff", "guest"):
        wire("pair-a", net, "up")
    check("hotel cables back: protected again", until(lambda: protected("pair-b"), 90))
    tell("pair-b", action="switch")
    check("and switched back by hand", until(lambda: protected("pair-a"), 90))


def power():
    n, _ = rows("pair-a")
    start = time.time()
    docker("kill", "pair-a")
    check("power cut: the spare takes over", until(lambda: serving("pair-b"), 20), f"{time.time() - start:.1f} seconds")
    check("power cut: the apps run again", until(lambda: writing("pair-b"), 60), f"{time.time() - start:.0f} seconds")
    db = on("pair-b", "docker", "ps", "-qf", "label=com.docker.compose.service=db")
    lost = float(on("pair-b", "docker", "exec", db, "psql", "-qAtU", "casting", "casting_platform", "-c", f"SELECT {start} - extract(epoch FROM max(at)) FROM beat WHERE at < to_timestamp({start} + 1)"))
    check("power cut: the copy ends within a second of the cut", lost < 1 and rows("pair-b")[0] >= n, f"{max(lost, 0):.2f} seconds")
    one_gateway(start, 10, "power cut")


def back():
    start = time.time()
    docker("start", "pair-a")
    check("the first device comes back as the spare", until(lambda: role("pair-a") == "spare", 40) and "port5" not in addresses("pair-a"))
    check("and copies everything again", until(lambda: protected("pair-b"), 90), f"{time.time() - start:.0f} seconds")
    one_gateway(start, 1, "coming back")


def pair_of():
    return ("pair-a", "pair-b") if serving("pair-a") else ("pair-b", "pair-a")


def switch():
    now, then = pair_of()
    start = time.time()
    tell(now, action="switch")
    check("planned switch: the other one serves", until(lambda: serving(then) and role(now) == "spare", 30), f"{time.time() - start:.1f} seconds")
    check("planned switch: the apps run again", until(lambda: writing(then), 60), f"{time.time() - start:.0f} seconds")
    n, _ = rows(then)
    ids = on(then, "docker", "exec", on(then, "docker", "ps", "-qf", "label=com.docker.compose.service=db"), "psql", "-qAtU", "casting", "casting_platform", "-c", f"SELECT count(*) FROM beat WHERE at BETWEEN to_timestamp({start} - 5) AND to_timestamp({start})")
    check("planned switch: nothing written before it is lost", int(ids) > 20, f"{ids} rows in the last 5 seconds")
    one_gateway(start, 6, "planned switch")
    check("planned switch: protected again", until(lambda: protected(then), 90), f"{time.time() - start:.0f} seconds")


def cable():
    now, then = pair_of()
    start = time.time()
    wire(now, "cable", "down")
    check("cable out: it says so", until(lambda: "cable between" in (status(now)["problem"] or ""), 15), status(now)["problem"])
    time.sleep(12)
    check("cable out: the spare stays silent", role(then) == "spare" and serving(now))
    one_gateway(start, 1, "cable out")
    wire(now, "cable", "up")
    check("cable back: protected again", until(lambda: protected(now), 60), status(now)["problem"] or "")


def frozen():
    """The pair program stops without a word while the gateway goes on."""
    now, then = pair_of()
    start = time.time()
    on(now, "systemctl", "kill", "-s", "STOP", "hotel-pair")
    time.sleep(9)
    check("frozen: the spare hears the gateway still answer and waits", role(then) == "spare", status(then)["why"])
    check("frozen: then the device goes silent and the spare takes over", until(lambda: serving(then), 45), f"{time.time() - start:.0f} seconds")
    check("frozen: the first one ends up as the spare", until(lambda: role(now) == "spare", 30))
    one_gateway(start, 10, "frozen")
    check("frozen: protected again", until(lambda: protected(then), 90))


def shutdown():
    now, then = pair_of()
    start = time.time()
    subprocess.Popen(["docker", "stop", "-t", "40", now], stdout=subprocess.DEVNULL)
    check("shutdown: the spare takes over at once", until(lambda: serving(then), 20), f"{time.time() - start:.1f} seconds")
    one_gateway(start, 6, "shutdown")
    check("shutdown: the apps run again", until(lambda: writing(then), 60))
    until(lambda: docker("inspect", "-f", "{{.State.Running}}", now) == "false", 45)
    docker("start", now)
    check("shutdown: protected again", until(lambda: protected(then), 120), f"{time.time() - start:.0f} seconds")


def split():
    """Every connection between the two breaks at once and both keep power. The spare's own side of the hotel network is gone too."""
    now, then = pair_of()
    start = time.time()
    for net in ("cable", "staff", "guest"):
        wire(then, net, "down")
    time.sleep(10)
    check("split: the cut-off spare does not start serving", role(then) == "spare" and serving(now), status(then)["why"])
    for net in ("staff", "guest", "cable"):
        wire(then, net, "up")
    one_gateway(start, 1, "split")
    check("split: protected again", until(lambda: protected(now), 60))


def attack():
    """From the staff network: listen, replay, forge, flood, look for open doors, and claim the gateway's address during a power cut."""
    now, then = pair_of()
    start = time.time()
    docker("cp", str(ROOT / "os-image/tests/pair/attack.py"), "pair-client:/attack.py")
    found = json.loads(on("pair-client", "python3", "/attack.py", "talk"))
    check("attack: recorded, replayed, forged and flooded messages change nothing", found["recorded"] > 5 and serving(now) and role(then) == "spare", found)
    check("attack: no door of the pair is open on the hotel network", found["open"] == [], found["open"])
    check("attack: the spare answers nobody", found["spare"] == [], found["spare"])
    check("attack: protected all along", until(lambda: protected(now), 15))
    one_gateway(start, 1, "attack")
    claim = subprocess.Popen(["docker", "exec", "pair-client", "python3", "/attack.py", "claim"])
    time.sleep(1)
    docker("kill", now)
    check("attack: a stranger claiming the gateway's address can't keep the spare out", until(lambda: serving(then), 20))
    claim.wait()
    docker("start", now)
    check("attack: protected again", until(lambda: protected(then), 120))


def remove():
    now, then = pair_of()
    tell(now, action="remove")
    check("removed: the first device goes on alone", until(lambda: status(now)["paired"] is False, 10) and writing(now))
    check("removed: the spare stays silent for good", until(lambda: role(then) == "removed", 10))
    docker("restart", "-t", "1", then)
    check("removed: also after a restart", until(lambda: role(then) == "removed" and "port5" not in addresses(then), 40))


def down():
    for box in ("pair-a", "pair-b", "pair-client", "pair-outside"):
        docker("rm", "-fv", box, check=False)
    for net in NETS:
        docker("network", "rm", "pair-" + net, check=False)
    docker("volume", "rm", "pair-drill-images", check=False)


STEPS = ["up", "unplugged", "power", "back", "switch", "cable", "frozen", "shutdown", "split", "attack", "remove", "down"]
steps = sys.argv[1:] or STEPS
for step in steps:
    if step not in STEPS:
        raise SystemExit(__doc__)
    print(f"== {step}", flush=True)
    globals()[step]()
print("ALL-PASS" if not failed else "FAILED: " + "; ".join(failed))
sys.exit(bool(failed))

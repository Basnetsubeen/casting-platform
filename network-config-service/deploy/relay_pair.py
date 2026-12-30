#!/usr/bin/python3
"""Single-copy relay pair. All packet forwarding and encryption stays in Linux."""
import json
import os
import select
import socket
import subprocess
import threading
import time
from pathlib import Path

CONTROL = "10.254.246.2"
REMOTE = ["10.254.246." + str(n) for n in (1, 3, 4, 5)]
PORT = 51904
STATUS = Path("/run/aurora-continuity/status.json")
PERIOD = 0.035
TIMEOUT = 0.150
PAUSE_LIMIT = 0.45


def bind(ip, dev):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, dev.encode() + b"\0")
    s.bind((ip, PORT))
    s.setblocking(False)
    return s


def send(s, message, target):
    try:
        s.sendto(message, (target, PORT))
    except OSError:
        # No route while a cable or a peer is down. Age out via the same deadline.
        pass


def provision(run, dev, key, port):
    if key.stat().st_mode & 0o077:
        raise ValueError("Private keys need mode 0600")
    run("ip", "link", "add", dev, "type", "wireguard")
    run("ip", "link", "set", dev, "alias", "aurora-continuity")
    run("wg", "set", dev, "listen-port", port, "private-key", key)
    run("ip", "link", "set", dev, "mtu", 1360, "up")
    Path("/proc/sys/net/ipv4/conf", dev, "rp_filter").write_text("2")


def edge(args, run, reconcile, selectors):
    dev = "au-relay"
    peers = [(args.keys / f"leg{i}.peer").read_text().strip() for i in range(4)]
    if len(set(peers)) != 4:
        raise ValueError("Each path needs a distinct relay key")
    rules = {}
    for i, line in enumerate(args.lines):
        rules[12240+i] = ["fwmark", "0xa710", "ipproto", "udp", "dport", 51901+i,
                          "lookup", 12400 + int(line[-1])]
    rules[12242] = ["fwmark", "0xa710", "prohibit"]
    reconcile(rules)
    provision(run, dev, args.keys/"au-relay.key", 51905)
    run("wg", "set", dev, "fwmark", "0xa710")
    run("ip", "addr", "add", f"{args.egress}/32", "dev", dev)
    run("ip", "addr", "add", CONTROL+"/29", "dev", dev)
    Path("/proc/sys/net/ipv4/conf", dev, "src_valid_mark").write_text("1")

    def connect(i, reset=False):
        key = peers[i]
        if reset:
            run("wg", "set", dev, "peer", key, "remove")
        host = args.relay if i < 2 else args.secondary
        run("wg", "set", dev, "peer", key, "allowed-ips", REMOTE[i]+"/32",
            "endpoint", f"{host}:{51901+i%2}")

    for i in range(4):
        connect(i)
    retry = [time.monotonic()+2]*4
    # Stagger repair of rebooted relays. Avoid recycling both peers on
    # one failed ISP. A longer grace period covers a partial restart.
    next_reset = 0
    delays = [2]*4
    run("ip", "route", "add", "default", "dev", dev, "src", args.egress, "table", 12250)
    selectors(args, rules)
    reconcile(rules)
    sock = bind(CONTROL, dev)
    last, latency = [0.0]*4, [None]*4
    STATUS.parent.mkdir(mode=0o700, exist_ok=True)
    upstream_down = [0.0]*4
    confirmed = 0
    active = None
    switches, publish, check = [], 0, 0
    pending = {}
    sent_at = [0.0]*4
    streak = [0]*4
    jitter_until = 0
    while True:
        now = time.monotonic()
        if now >= check:
            reconcile(rules)
            if not run("ip", "-4", "route", "show", "table", 12250, "default", check=False):
                run("ip", "route", "replace", "default", "dev", dev, "src", args.egress, "table", 12250)
            check = now + 2
        healthy = [i for i in range(4) if last[i] and now-last[i] < TIMEOUT]
        # Correlate both legs of a relay or both ends of an ISP. Two
        # independent fresh witnesses justify moving before TCP retries.
        correlated = False
        if active is not None and now-last[active] > 0.095:
            for sibling in (active ^ 1, active ^ 2):
                witnesses = [k for k in range(4) if k not in (active, sibling)]
                if now-last[sibling] > 0.095 and all(
                        now-last[k] < 0.065 and streak[k] >= 3 for k in witnesses):
                    correlated = True
                    healthy = witnesses
                    break
        # A late reply or a recent move warrants a short hold-down on
        # cross-relay moves. A negative upstream response always wins.
        if active not in healthy:
            # No pre-emption when a flapping path returns. Prefer another
            # line on the same hub to avoid moving the upstream next hop.
            choices = sorted(healthy, key=lambda i: (now-last[i] > TIMEOUT/2,
                                                      active is not None and active//2 != i//2, i))
            pick = next((i for i in choices if streak[i] >= 3 and now-last[i] <= 2*PERIOD), None)
            if (active is not None and pick is not None and active//2 != pick//2
                    and not correlated and now < jitter_until and last[active] and now-last[active] < 0.26):
                pick = active
            # If every path paused together, scheduling delay is more likely
            # than four simultaneous failures. Keep only the encrypted route
            # during a bounded grace period. Never report this as healthy.
            if (pick is None and active is not None and last[active]
                    and now-last[active] < PAUSE_LIMIT):
                pick = active
            if active != pick:
                print("Available paths", healthy, "probe age ms", [round((now-t)*1000) for t in last], flush=True)
                if pick is not None:
                    # Moving the longest-prefix default leaves all four specific
                    # health addresses and the hotel's NAT state intact.
                    run("wg", "set", dev, "peer", peers[pick], "allowed-ips", REMOTE[pick]+"/32,0.0.0.0/0")
                elif active is not None:
                    run("wg", "set", dev, "peer", peers[active], "allowed-ips", REMOTE[active]+"/32")
                event = dict(at=int(time.time()*1000), previous=active, current=pick)
                switches = (switches+[event])[-12:]
                print("Relay path", json.dumps(event), flush=True)
                if active is not None:
                    jitter_until = max(jitter_until, now+2)
                active, publish, confirmed = pick, 0, 0
        # A rebooted hub loses ephemeral state while the edge still has a
        # valid session. Re-handshake only a silent standby, with backoff.
        for i in range(4):
            if i in healthy or now-upstream_down[i] < TIMEOUT:
                retry[i], delays[i] = now+2, 2
            elif (i != active and now >= max(next_reset, retry[i])
                  and ((i ^ 1) not in healthy or now-last[i] > 10)
                  and ((i ^ 2) in healthy or not healthy)):
                connect(i, reset=True)
                next_reset = now + 0.25
                retry[i] = now+delays[i]
                delays[i] = min(30, 2*delays[i])
        pending = {k:v for k,v in pending.items() if now-v[1] < TIMEOUT}
        # Halve standby probe traffic when the selected path is responding.
        # Accelerate all paths on the first sign of trouble.
        stable = active is not None and now-confirmed < 2*PERIOD
        for i, dest in enumerate(REMOTE):
            if stable and i != active and now-sent_at[i] < 2*PERIOD:
                continue
            sent_at[i] = now
            token = os.urandom(12)
            pending[token] = (i, now, i == active)
            send(sock, (b"A" if i == active else b"P")+token, dest)
        if now >= publish:
            paths = [dict(relay=i//2+1, line=args.lines[i%2], healthy=i in healthy,
                          upstreamDown=now-upstream_down[i] < TIMEOUT,
                          latencyMs=latency[i] if i in healthy else None) for i in range(4)]
            temp = STATUS.with_suffix(".tmp")
            temp.write_text(json.dumps(dict(at=int(time.time()*1000), active=active, ready=active is not None and now-confirmed < TIMEOUT, paths=paths, events=switches)))
            temp.replace(STATUS)
            publish = now + 0.4
        deadline = now + PERIOD
        while select.select([sock], [], [], max(0, deadline-time.monotonic()))[0]:
            reply, source = sock.recvfrom(64)
            token = reply[1:]
            if token not in pending:
                continue
            i, sent, granted = pending.pop(token)
            stamp = time.monotonic()
            if source != (REMOTE[i], PORT) or stamp-sent >= TIMEOUT:
                continue
            if reply[:1] == b"N":
                # The hub's upstream is common to both of its ISP paths.
                for path in (i, i ^ 1):
                    upstream_down[path], last[path] = stamp, 0
                continue
            if reply[:1] != (b"A" if granted else b"P"):
                continue
            if sent < upstream_down[i]:
                continue
            upstream_down[i] = 0
            if granted and active == i:
                confirmed = stamp
            if 0.12 < stamp-last[i] < PAUSE_LIMIT or stamp-sent > 0.08:
                jitter_until = stamp + 5
            streak[i] = 1 if stamp-last[i] >= TIMEOUT else min(streak[i]+1, 3)
            last[i] = stamp
            latency[i] = round((stamp-sent)*1000, 1)


def check_upstream(targets, health):
    # The tunnel may work while the provider beyond the relay has failed.
    # Never wait for TCP on the thread responsible for return-path leases.
    slow_until = 0
    while True:
        start = time.monotonic()
        # Give the confirmation probe a longer deadline when scheduling
        # or TCP connects have been slow. A single timeout never evicts a hub.
        last, failures = health[0]
        timeout = 0.125 if failures and start < slow_until else 0.040
        try:
            with socket.create_connection(targets[0], timeout=timeout):
                end = time.monotonic()
                if end-start > 0.015 or (last and end-last > 0.09):
                    slow_until = end+5
                health[0] = (end, 0)
            time.sleep(0.060)
        except OSError:
            if time.monotonic()-start > 0.05 or start-last > 0.08:
                slow_until = time.monotonic()+5
            health[0] = (last, failures+1)
            time.sleep(0.01)
        targets.append(targets.pop(0))


def hub(args, run):
    # The provider routes the site's /32 via a leased on-link next hop.
    # Only the edge owns conntrack. Either hub can therefore return traffic.
    net, vip, ip = args.internet, str(args.next_hop)+"/32", str(args.egress)
    run("nft", "-f", "-", data=f"""
table inet aurora_continuity {{
 chain input {{
  type filter hook input priority -50; policy accept;
  iifname "au-path*" ip saddr {CONTROL} udp dport {PORT} accept
  iifname "au-path*" drop
 }}
 chain forward {{
  type filter hook forward priority -50; policy drop;
  iifname "au-path*" ip daddr {{ 0.0.0.0/8,10.0.0.0/8,100.64.0.0/10,127.0.0.0/8,169.254.0.0/16,172.16.0.0/12,192.168.0.0/16,198.18.0.0/15,224.0.0.0/3 }} drop
  iifname "au-path*" oifname "{net}" ip saddr {ip} accept
  iifname "{net}" oifname "au-path*" ip daddr {ip} accept
 }}
}}
""")
    sockets = {}
    for j in range(2):
        i = 2*(args.node-1)+j
        name = "au-path"+str(j+1)
        provision(run, name, args.keys/f"leg{i}.key", 51901+j)
        run("wg", "set", name, "peer", (args.keys/"au-relay.peer").read_text().strip(),
            "allowed-ips", CONTROL+"/32,"+ip+"/32")
        run("ip", "addr", "add", REMOTE[i]+"/32", "dev", name)
        run("ip", "route", "add", CONTROL+"/32", "dev", name, "metric", j+1)
        sockets[bind(REMOTE[i], name)] = name
    health = [(0.0, 0)]
    threading.Thread(target=check_upstream, args=(args.probe, health), daemon=True).start()
    announcement = None
    active, renew, lease = None, 0, 0
    try:
        while True:
            ready = select.select(list(sockets), [], [], PERIOD)[0]
            now = time.monotonic()
            if announcement and announcement.poll() is not None:
                if announcement.returncode:
                    raise RuntimeError("Next-hop announcement failed")
                announcement = None
            last_ok, failures = health[0]
            reachable = last_ok > 0 and now-last_ok < PAUSE_LIMIT and failures < 2
            if active and (now > lease or not reachable):
                print("Releasing return path", "missed grants" if reachable else "upstream down", flush=True)
                run("ip", "addr", "del", vip, "dev", net, check=False)
                run("ip", "route", "del", ip+"/32", "dev", active, check=False)
                active = None
            for sock in ready:
                msg, source = sock.recvfrom(64)
                if source != (CONTROL, PORT) or len(msg) != 13 or msg[:1] not in (b"A", b"P"):
                    continue
                if not reachable:
                    send(sock, b"N"+msg[1:], CONTROL)
                    continue
                dev = sockets[sock]
                if msg[:1] == b"A":
                    if active != dev:
                        run("ip", "route", "replace", ip+"/32", "dev", dev)
                    if not active or now >= renew:
                        run("ip", "addr", "replace", vip, "dev", net, "valid_lft", 2, "preferred_lft", 2)
                        renew = now + 0.5
                    if not active:
                        announcement = subprocess.Popen(["arping", "-U", "-c", "1", "-I", net, str(args.next_hop)])
                        print("Holding return route", flush=True)
                    active, lease = dev, now + PAUSE_LIMIT
                elif active == dev:
                    # A standby message on the former active path withdraws
                    # the grant early, including on one-way outages.
                    lease = min(lease, now + PERIOD)
                send(sock, msg, CONTROL)
    finally:
        if active:
            run("ip", "addr", "del", vip, "dev", net, check=False)

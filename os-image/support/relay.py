#!/usr/bin/env python3
"""Reconcile an exclusively owned Linux WireGuard relay in a dedicated network namespace."""
import base64
import ipaddress
import json
import os
import subprocess
import sys
import time
import urllib.request

DEVICE = "wg-support"


def run(*args, data=None):
    return subprocess.run(args, text=True, input=data, check=True, capture_output=True).stdout


def plan(doc, now):
    if not now-30000 <= doc["at"] <= now+3000:
        raise ValueError("stale relay manifest")
    peers, addresses, rules = {}, set(), []

    def peer(row, subnet):
        address = str(ipaddress.IPv4Address(row["address"]))
        key = row["key"]
        if not address.startswith(subnet) or len(base64.b64decode(key, validate=True)) != 32:
            raise ValueError("invalid peer")
        if key in peers or address in addresses:
            raise ValueError("duplicate identity")
        peers[key] = address
        addresses.add(address)
        return address

    sites = {peer(p, "10.252.") for p in doc["sites"]}
    for g in doc["grants"]:
        remaining = min(60000, int(g["until"])-now)
        if remaining <= 0:
            continue
        src = peer(g, "10.253.")
        dst, port = g["target"], g["port"]
        if dst not in sites or type(port) != int or port not in (22,443):
            raise ValueError("invalid target")
        rules.append(f"{src} . {dst} . {port} timeout {remaining}ms")
    return peers, rules


def firewall(rules):
    entries = "elements = { "+", ".join(rules)+" }" if rules else ""
    return f"""table inet support {{}}
delete table inet support
table inet support {{
 set tickets {{
  type ipv4_addr . ipv4_addr . inet_service
  flags timeout
  {entries}
 }}
 chain input {{
  type filter hook input priority -50; policy accept;
  iifname "{DEVICE}" drop
 }}
 chain output {{
  type filter hook output priority -50; policy accept;
  oifname "{DEVICE}" drop
 }}
 chain forward {{
  type filter hook forward priority -50; policy drop;
  iifname "{DEVICE}" oifname "{DEVICE}" ip saddr . ip daddr . tcp dport @tickets ct state new,established accept
  iifname "{DEVICE}" oifname "{DEVICE}" ip daddr . ip saddr . tcp sport @tickets ct state established accept
 }}
}}
"""


def apply(doc):
    peers, _ = plan(doc, int(time.time()*1000))
    # Never permit a new identity until its exact /32 is installed.
    current = run("wg", "show", DEVICE, "allowed-ips").splitlines()
    for line in current:
        key, *routes = line.split()
        if key not in peers or routes != [peers[key]+"/32"]:
            run("wg", "set", DEVICE, "peer", key, "remove")
        else:
            del peers[key]
    if peers:
        # addconf preserves live handshakes. The relay private key stays in the kernel.
        config = "".join(f"[Peer]\nPublicKey = {k}\nAllowedIPs = {v}/32\n" for k,v in peers.items())
        run("wg","addconf",DEVICE,"/dev/stdin",data=config)
    _, rules = plan(doc, int(time.time()*1000))
    run("nft", "-f", "-", data=firewall(rules))


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args):
        return None


def main():
    # Install before bringing up wg-support or enabling forwarding.
    run("nft", "-f", "-", data=firewall([]))
    api = os.environ["FLEET_ORIGIN"]
    if not api.startswith("https://"):
        raise ValueError("HTTPS required")
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    req = urllib.request.Request(api+"/api/fleet/support/relay",
                                 headers={"Authorization":"Bearer "+os.environ["FLEET_WG_TOKEN"]})
    while True:
        try:
            with opener.open(req,timeout=8) as res:
                apply(json.loads(res.read(16*1024*1024)))
        except Exception as exc:
            print("Relay refresh failed", type(exc).__name__, file=sys.stderr, flush=True)
            run("nft", "-f", "-", data=firewall([]))
        time.sleep(10)


if __name__ == "__main__":
    main()

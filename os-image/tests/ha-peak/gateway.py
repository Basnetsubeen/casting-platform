"""Only runs inside the disconnected peak fixture. Uses real pair elections,
ARP ownership checks, settings transfer and restoration. DB readiness is a fixture."""
import base64
import importlib.machinery
import importlib.util
import ipaddress
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import time
import traceback

assert "peak=" in Path("/proc/cmdline").read_text()
loader = importlib.machinery.SourceFileLoader("pair", "hotel-pair")
p = importlib.util.module_from_spec(importlib.util.spec_from_loader("pair", loader))
loader.exec_module(p)
side = sys.argv[1]
me, them = p.addresses(side)
secret = bytes.fromhex(Path("key").read_text().strip())
config = {"port": "eth2", "side": side, "secret": secret.hex()}
n, flows = map(int, Path("counts").read_text().split())
expected = n * (flows + 1)
p.RUN.mkdir(parents=True, exist_ok=True)
p.QUIET.touch()
for book in ("passwd", "group"):
    p.write(p.ROOT / "etc" / book, Path("/etc",book).read_text())
p.write(p.ROOT / "etc/casting-release", "peak-fixture")
plan = {"version":2, "ports":[
    {"interfaceName":"wan", "role":"WAN", "staticWan":{"address":"192.0.2.1/24"}},
    {"interfaceName":"lan", "role":"HOTSPOT", "subnet":"10.40.0.0/16"}]}
dual = Path("dual").exists()
if dual:
    plan["ports"][0]["portId"] = "port1"
    plan["ports"].append({"portId":"port4","interfaceName":"wan2","role":"WAN","staticWan":{"address":"198.51.100.1/24"}})
p.write(p.PLAN, json.dumps(plan))
first = not p.STATE.exists()
if first:
    p.write(p.STATE, json.dumps({"was":"active" if side == "a" else "spare", "term":7, "copied":True}))
    if side == "a":
        entries = [{"ip":str(ipaddress.IPv4Address("10.40.0.2")+i), "mac":"02:00:00:00:00:50"} for i in range(n)]
        p.write(p.ROOT / "var/lib/portal-service/allowlist.json", json.dumps({"entries":entries,"blocked":[]}))
        p.write(p.ROOT / "var/lib/portal-service/dnsmasq.leases", "2000000000 02:00:00:00:00:50 10.40.0.2 phone *\n")
# Real encrypted dedicated cable. Keys are different on every run.
key = lambda who: base64.b64encode(p.derive(secret,"tunnel "+who)).decode()
p.write(p.RUN / "wg",key(side)+"\n")
pub = p.must("wg","pubkey",input=key(p.other(side))+"\n")
def ip(*args):
    p.must("ip",*args)
ip("addr","add",p.LINK+me+"/30","dev","eth2")
ip("link","add",p.TUNNEL,"type","wireguard")
p.must("wg","set",p.TUNNEL,"listen-port","51830","private-key",str(p.RUN/"wg"),"peer",pub,
       "allowed-ips",p.INSIDE+them+"/32","endpoint",p.LINK+them+":51830","persistent-keepalive","1")
ip("addr","add",p.INSIDE+me+"/30","dev",p.TUNNEL)
ip("link","set",p.TUNNEL,"up")
def quiet(conf):
    p.must("nft","-f","-",input=p.quiet_rules(conf,[]))
p.silence = quiet
quiet(config)

def failed(*_):
    traceback.print_exc()
    print("HA FAILED")
    os._exit(1)
threading.excepthook = lambda args: failed()

class Gateway(p.Pair):
    def follow(self):
        # Simulate ready PostgreSQL, but require the real allowlist and lease copy.
        while not self.stop.wait(1):
            if not self.following():
                continue
            try:
                self.copier.once(self.progress,self.following)
                if p.live_scope() and (p.ROOT/"var/lib/portal-service/dnsmasq.leases").is_file():
                    self.fresh = time.monotonic()
            except OSError:
                pass

    def start_serving(self):
        try:
            begin = time.monotonic()
            term = self.machine.term
            assert first and side == "a" and term == 7 or not first and term >= 9 or side == "b" and term == 8
            assert "10.40.0.2 phone" in (p.ROOT/"var/lib/portal-service/dnsmasq.leases").read_text()
            # No new forwarded traffic after a power cut. A reconnect or loose
            # TCP pickup cannot mask a missing session in the recovered table.
            outs = '{ "wan", "wan2" }' if dual else '"wan"'
            new = f'iifname "lan" oifname {outs} ct state new accept;' if term == 7 else ''
            # Only the first owner assigns a provider. Successors must route by
            # the imported mark alone, even though the main default is WAN 1.
            choose = """
    iifname "lan" ct state new ct mark set 0x01000000
    iifname "lan" ct state new ip saddr & 0.0.0.1 == 0.0.0.1 ct mark set 0x04000000
""" if dual and term == 7 else ""
            pin = 'iifname "lan" meta mark set ct mark and 0x07000000' if dual else ""
            p.must("nft","-f","-",input=f"""
table ip fixture {{
 chain pin {{ type filter hook prerouting priority -150; policy accept;
    {choose}
    {pin}
 }}
 chain forward {{ type filter hook forward priority filter; policy drop;
    ct state established accept; {new}
 }}
 chain post {{ type nat hook postrouting priority srcnat; oifname {outs} masquerade; }}
}}""")
            assert not p.must("conntrack","-L","--src-nat","-o","save")
            self.restore_flows()
            count = int(Path("/proc/sys/net/netfilter/nf_conntrack_count").read_text())
            print("HA kernel count",count,"restore ms",round(1000*(time.monotonic()-begin)))
            if term > 7:
                assert count >= expected
            ip("address","add","10.40.0.1/16","dev","lan")
            ip("address","add","192.0.2.1/24","dev","wan")
            if dual:
                ip("address","add","198.51.100.1/24","dev","wan2")
                for port,dev,hop in [(1,"wan","192.0.2.2"),(4,"wan2","198.51.100.2")]:
                    table = str(12400+port)
                    ip("route","add","default","via",hop,"dev",dev,"table",table)
                    ip("rule","add","priority",str(12310+port),"fwmark",hex(port<<24)+"/0x07000000","lookup",table)
                ip("route","add","default","via","192.0.2.2")
            else:
                ip("route","add","93.184.216.34","via","192.0.2.2")
            # Route the simulated clients through their shared traffic generator.
            ip("route","add","10.40.0.2/32","dev","lan")
            ip("route","replace","10.40.0.0/16","via","10.40.0.2","dev","lan")
            ip("route","add","10.41.0.0/16","via","10.40.0.2","dev","lan")
            subprocess.Popen(["python3","-Bu","load.py","services",str(term)])
            self.apps = subprocess.Popen(["node","apps.cjs","gateway",str(term)])
            for _ in range(100):
                if Path("/tmp/apps").exists():
                    break
                time.sleep(.05)
            assert Path("/tmp/apps").exists()
            p.must("nft","delete","table","inet","hotel_pair")
            threading.Thread(target=p.announce,daemon=True).start()
            os.sync()
            print("HA OWNER",term)
        except Exception:
            failed()

def monitor(pair):
    while True:
        time.sleep(2)
        status = pair.status()
        print("HA state",status["role"],pair.machine.term,status["heard"],status["sessions"],
              Path("/proc/sys/net/netfilter/nf_conntrack_count").read_text().strip(),status["why"])
        if status["role"] == "spare" and status["sessions"].get("count") == expected and status["sessions"]["state"] == "current":
            if pair.machine.able(time.monotonic()) and status["ready"]:
                if dual:
                    assert status["sessions"]["lines"] == {"port1": (n-n//2)*(flows+1), "port4": (n//2)*(flows+1)}
                print("HA SYNC",pair.machine.term)
        if hasattr(pair,"apps") and pair.apps.poll() is not None:
            failed()

gateway = Gateway()
gateway.begin(config,False)
threading.Thread(target=monitor,args=(gateway,),daemon=True).start()
gateway.loop()

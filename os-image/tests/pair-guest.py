"""Isolated signed-rollback QA clone only. Inject a local DHCP client on the guest port."""
import base64
import hashlib
import hmac
import json
import runpy
import socket
import struct
import subprocess
import sys
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, build_opener, ProxyHandler

vm=runpy.run_path(str(Path(__file__).with_name("full-appliance.py")))
run=vm["run"]
state=Path("/home/rollback-evidence/pair.json")
mac="02:11:00:ca:fe:01"
guest=bytes.fromhex(mac.replace(":",""))
leases=Path("/var/lib/portal-service/dnsmasq.leases")


def dhcp():
    iface=next(i["ifname"] for i in json.loads(run("ip","-j","-4","a"))
               if any(a["local"]=="10.10.20.1" for a in i["addr_info"]))
    run("ip","link","add","pairtest","type","dummy")
    try:
        run("ip","link","set","pairtest","up")
        run("tc","qdisc","add","dev","pairtest","clsact")
        run("tc","filter","add","dev","pairtest","egress","matchall","action","mirred","ingress","redirect","dev",iface)
        with socket.socket(socket.AF_PACKET,socket.SOCK_RAW,socket.htons(3)) as cap, socket.socket(socket.AF_PACKET,socket.SOCK_RAW) as tx:
            tx.bind(("pairtest",0))
            cap.bind((iface,0))
            cap.settimeout(15)
            xid=bytes.fromhex("3476abcd")
            def send(options,kind):
                payload=(bytes([1,1,6,0])+xid+bytes.fromhex("00008000")+bytes(16)+guest+bytes(202)
                         +bytes.fromhex("638253633501")+options+b"\xff").ljust(300,b"\0")
                udp=struct.pack("!4H",68,67,len(payload)+8,0)+payload
                ip=struct.pack("!BBHHHBBHII",69,0,len(udp)+20,0,0,64,17,0,0,0xffffffff)
                total=sum(struct.unpack("!10H",ip))
                while total>65535:
                    total=(total>>16)+(total&65535)
                tx.send(b"\xff"*6+guest+b"\x08\x00"+ip[:10]+struct.pack("!H",65535-total)+ip[12:]+udp)
                until=time.monotonic()+15
                while time.monotonic()<until:
                    buf=cap.recv(2048)[42:]
                    if buf[0:1]==b"\x02" and buf[4:8]==xid and bytes([53,1,kind]) in buf[240:]:
                        return buf[16:20]
                raise RuntimeError("Missing DHCP reply")
            addr=send(b"\x01",2)
            assert send(bytes([3,50,4])+addr+bytes([54,4,10,10,20,1]),5)==addr
            print("PASS DHCP offer and ACK",socket.inet_ntoa(addr),flush=True)
            return socket.inet_ntoa(addr)
    finally:
        run("ip","link","del","pairtest")


def sql(query):
    name=run("docker","ps","--filter","ancestor=postgres:16","--format","{{.Names}}")
    return subprocess.check_output(["docker","exec","-i",name,"sh","-ec",
        'exec psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],input=query,text=True).strip()


def token(room,stay,receiver):
    def encode(obj):
        return base64.urlsafe_b64encode(obj).rstrip(b"=")
    secret=next(s.split("=",1)[1] for s in Path("/opt/casting-platform/.env").read_text().splitlines() if s.startswith("JWT_SECRET="))
    claims=dict(sid="qa-pair-session1",gdid="qa-phone",scope="cast:proxy",roomNumber=room,
                stay=stay,receiver=receiver,exp=int(time.time()+14400))
    msg=encode(b'{"alg":"HS256","typ":"JWT"}')+b"."+encode(json.dumps(claims).encode())
    return (msg+b"."+encode(hmac.digest(secret.encode(),msg,"sha256"))).decode()


def streams():
    import re
    import threading
    import http.client

    class Local(http.client.HTTPConnection):
        def connect(self):
            self.sock=socket.socket(socket.AF_UNIX)
            self.sock.settimeout(25)
            self.sock.connect("/run/iptv-hls/hls.sock")

    def query(path,body=None,stop=False):
        conn=Local("localhost")
        try:
            conn.request("DELETE" if stop else "PUT" if body else "GET",path,json.dumps(body) if body else None,
                         {"Content-Type":"application/json","Connection":"close"} if body else {"Connection":"close"})
            response=conn.getresponse()
            return response.status,response.read()
        finally:
            conn.close()

    clip="/run/qa/test.ts"
    subprocess.run(["ffmpeg","-nostdin","-v","error","-y","-f","lavfi","-i","testsrc2=size=160x96:rate=12",
                    "-f","lavfi","-i","sine=frequency=440","-t","10","-c:v","libx264","-threads","1","-preset","ultrafast",
                    "-g","12","-c:a","aac","-f","mpegts",clip],timeout=80,check=True)
    tx=subprocess.Popen(["ffmpeg","-nostdin","-v","error","-stream_loop","-1","-re","-i",clip,"-c","copy",
                        "-f","mpegts","pipe:1"],stdout=subprocess.PIPE)
    def feed():
        with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as s:
            s.bind(("127.0.0.1",0))
            s.setsockopt(socket.IPPROTO_IP,socket.IP_MULTICAST_IF,socket.inet_aton("127.0.0.1"))
            s.setsockopt(socket.IPPROTO_IP,socket.IP_MULTICAST_TTL,0)
            while chunk:=tx.stdout.read(1316):
                s.sendto(chunk,("239.55.99.177",5000))
    threading.Thread(target=feed,daemon=True).start()
    try:
        for kind in ["TV","RADIO"]:
            name="/channels/qa"+kind.lower()
            # Use one subscription at a time, including on a repeated drill.
            # A 410 means the worker stopped and this ticket cannot recover.
            assert query(name,stop=True)[0]==204
            try:
                for attempt in range(3):
                    status,body=query(name,dict(kind=kind,interfaceName="lo",maxChannels=4,maxConversions=0,
                        sources=[dict(url="udp://239.55.99.177:5000",video="copy",audioIsAac=True)]))
                    assert status==200 and json.loads(body)["result"]=="started",(status,body[:150])
                    for _ in range(20):
                        time.sleep(1)
                        code,playlist=query(name+"/index.m3u8")
                        if code==410:
                            print(kind,"first segment timeout, restarting worker",flush=True)
                            break
                        urls=re.findall(rb"^seg\d+\.ts",playlist,re.M)
                        if code==200 and urls:
                            code,packet=query(name+"/"+urls[-1].decode())
                            assert code==200 and packet[:1]==b"G" and len(packet)>188
                            print("PASS",kind,"HLS playlist and transport stream segment",flush=True)
                            break
                    else:
                        raise RuntimeError("No HLS playlist")
                    if code==200:
                        break
                    assert query(name,stop=True)[0]==204
                else:
                    raise RuntimeError("HLS feed unavailable")
            finally:
                query(name,stop=True)
    finally:
        tx.terminate()
        tx.wait(timeout=15)


def main(mode):
    assert __debug__ and state.parent.is_dir() and vm["installed_slot"]()
    if mode=="dhcp":
        dhcp()
        return
    assert mode in ("seed","verify") and Path("/run/casting-slot-confirmed").exists()
    if mode=="seed" and not state.exists():
        address=dhcp()
        assert address.startswith("10.10.20.")
        row=sql("""BEGIN;
INSERT INTO "WifiSession"(id,mac,ip,method,"planId","downKbps","upKbps","startedAt","expiresAt")
 VALUES('qa-pair-session1','%s','%s','TERMS','qa',2048,1024,now(),now()+interval '4 hours');
INSERT INTO "CastSession"(id,"guestDeviceId","guestSessionId","roomId","expiresAt")
 SELECT 'qa-pair-session1','qa-phone','qa-pair-session1',id,now()+interval '4 hours' FROM "Room"
 WHERE "isActive" AND "chromecastIp" IS NOT NULL ORDER BY "roomNumber" LIMIT 1;
INSERT INTO "IptvChannel"(id,number,name,kind,source,"isActive",convert)
 VALUES ('qa-pair-session1',977,'QA continuity','TV','udp://239.55.99.177:5000',true,false);
SELECT "roomNumber","stayId","chromecastIp" FROM "Room" JOIN "CastSession" c ON "Room".id=c."roomId" WHERE c.id='qa-pair-session1';
COMMIT;"""%(mac,address))
        room,stay,receiver=row.split("|")
        state.touch(mode=0o600)
        state.write_text(json.dumps(dict(address=address,room=room,token=token(room,stay,receiver))))
    data=json.loads(state.read_text())
    address=data["address"]
    assert mac+" "+address+" " in leases.read_text()
    if mode=="verify":
        assert dhcp()==address
    for _ in range(45):
        if mac+" . "+address in run("nft","list","set","inet","hotelgw_portal","allowed"):
            break
        time.sleep(2)
    else:
        raise RuntimeError("Wi-Fi authorization not restored")
    assert vm["drops_tcp"](run("nft", "list", "table", "inet", "hotelgw"), 9001)
    print("PASS persistent lease, Wi-Fi authorization and firewall",flush=True)
    req=Request("http://127.0.0.1:4000/api/sessions/qa-pair-session1/authorize-proxy",
                headers={"authorization":"Bearer "+data["token"],"x-guest-device-id":"qa-phone"})
    with build_opener(ProxyHandler({})).open(req,timeout=50) as res:
        mapping=json.load(res)
        assert mapping["authorized"] and mapping["roomNumber"]==data["room"]
    discovery=Request("http://127.0.0.1:4100/api/proxy/discovery/qa-pair-session1",headers=req.headers)
    for attempt in range(5):
        try:
            with build_opener(ProxyHandler({})).open(discovery,timeout=50) as res:
                assert json.load(res)["roomNumber"]==data["room"]
            break
        except HTTPError as e:
            if e.code!=503 or attempt==4:
                raise
            print("Transient discovery 503, retrying",flush=True)
            time.sleep(3)
    print("PASS original casting bearer authorizes same room via proxy",flush=True)
    assert "QA continuity" in run("curl","-fsS","http://127.0.0.1:4000/api/iptv/channels")
    print("PASS IPTV guest channel catalogue",flush=True)
    vm["health"]()
    streams()


if __name__=="__main__":
    main(sys.argv[1])

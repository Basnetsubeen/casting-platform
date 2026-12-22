"""Root only inside disposable Linux VM. WG sockets remain on an isolated loopback."""
import tempfile
import subprocess
import time
import json
import sys
from pathlib import Path

def run(*args,data=None):
    return subprocess.check_output(args,input=data,text=True).strip()

spaces=[]
servers=[]
def net(space,*args,data=None):
    return run("ip","netns","exec",space,*args,data=data)

def main(work):
    for space in ("transit","hub","site","engineer"):
        run("ip","netns","add",space)
        spaces.append(space)
        net(space,"ip","link","set","lo","up")
    keys={}
    for i,(name,addr) in enumerate([("hub","10.252.0.0"),("site","10.252.0.5"),("engineer","10.253.0.6")]):
        net("transit","ip","link","add","wg-support","type","wireguard")
        net("transit","ip","link","set","wg-support","netns",name)
        secret=run("wg","genkey")
        keys[name]=run("wg","pubkey",data=secret)
        net(name,"wg","set","wg-support","listen-port",str(51000+i),"private-key","/dev/stdin",data=secret)
        net(name,"ip","addr","add",addr+"/32","dev","wg-support")
        net(name,"ip","link","set","wg-support","up")
        if name!="hub":
            net(name,"wg","set","wg-support","peer",keys["hub"],"endpoint","127.0.0.1:51000",
                "allowed-ips","10.252.0.0/15","persistent-keepalive","1")
        net(name,"ip","route","add","10.252.0.0/15","dev","wg-support")
    net("hub","sysctl","-w","net.ipv4.ip_forward=1")
    def publish(port,ttl=60000):
        at=int(time.time()*1000)
        doc=dict(at=at,sites=[dict(key=keys["site"],address="10.252.0.5")],
             grants=[dict(key=keys["engineer"],address="10.253.0.6",target="10.252.0.5",port=port,until=at+ttl)] if port else [])
        net("hub","python3","-c","import relay,json,sys;relay.apply(json.load(sys.stdin))",data=json.dumps(doc))
    # Temporary host, client and certificate identities only. No access to a
    # shell or existing accounts via any pre-existing key is permitted.
    host, client, cert, key = [str(work/n) for n in ("host","client","server.crt","server.key")]
    for path in (host,client):
        run("ssh-keygen","-q","-t","ed25519","-N","","-f",path)
    run("openssl","req","-x509","-newkey","ec","-pkeyopt","ec_paramgen_curve:prime256v1",
        "-nodes","-keyout",key,"-out",cert,"-days","1","-subj","/CN=qa",
        "-addext","subjectAltName=IP:10.252.0.5")
    (work/"known_hosts").write_text("10.252.0.5 "+Path(host+".pub").read_text())
    config=work/"sshd_config"
    config.write_text(f"""ListenAddress 10.252.0.5
PidFile {work}/sshd.pid
HostKey {host}
AuthorizedKeysFile {client}.pub
AuthenticationMethods publickey
AllowUsers root
PermitRootLogin prohibit-password
PasswordAuthentication no
DisableForwarding yes
PermitTTY no
ForceCommand /usr/bin/printf vpn-ok
""")
    for command in [["/usr/sbin/sshd","-D","-e","-f",str(config)],
                    ["openssl","s_server","-quiet","-www","-accept","10.252.0.5:443","-cert",cert,"-key",key]]:
        servers.append(subprocess.Popen(["ip","netns","exec","site",*command],
                                         stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL))
    def allowed(port):
        try:
            if port==443:
                return bool(net("engineer","curl","--noproxy","*","-fs","--max-time","6",
                                "--cacert",cert,"https://10.252.0.5/"))
            return net("engineer","ssh","-nT","-F","/dev/null","-i",client,
                       "-o","BatchMode=yes","-o","IdentitiesOnly=yes","-o","ConnectTimeout=5",
                       "-o","StrictHostKeyChecking=yes","-o","UserKnownHostsFile="+str(work/"known_hosts"),
                       "root@10.252.0.5","true")=="vpn-ok"
        except subprocess.CalledProcessError:
            return False
    publish(443)
    for _ in range(15):
        if allowed(443):
            break
        time.sleep(1)
    else:
        raise RuntimeError("No HTTPS port connectivity")
    assert not allowed(22)
    print("PASS WireGuard verified TLS, SSH denied",flush=True)
    publish(22)
    assert allowed(22) and not allowed(443)
    print("PASS key-authenticated SSH forced command, HTTPS denied",flush=True)
    publish(22,3000)
    time.sleep(4)
    assert not allowed(22)
    publish(22)
    assert allowed(22)
    publish(None)
    assert not allowed(22)
    print("PASS kernel expiry without refresh and explicit revocation",flush=True)

if __name__=="__main__":
    assert __debug__ and sys.argv[1:]==["--disposable"]
    try:
        with tempfile.TemporaryDirectory(dir="/run") as d:
            main(Path(d))
    finally:
        for proc in servers:
            proc.terminate()
            proc.wait()
        for space in reversed(spaces):
            run("ip","netns","del",space)

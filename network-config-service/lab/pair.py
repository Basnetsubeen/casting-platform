"""Run three snapshot guests linked solely by two inherited socket pairs."""
import socket,subprocess,sys
a,b=socket.socketpair()
c,d=socket.socketpair()
jobs=[]
try:
    for role,links in [('peer',[a]),('backup',[c]),('edge',[b,d])]:
        cmd=['qemu-system-aarch64','-machine','virt','-accel','tcg,tb-size=48','-cpu','max','-smp','2','-m',('544' if role=='edge' else '352'),'-monitor','none','-display','none','-no-reboot','-snapshot',
             '-kernel','kernel','-initrd','initrd','-append','root=/dev/vda rw console=ttyAMA0 fsck.mode=skip net.ifnames=0 apparmor=0 role='+role,
             '-drive','if=virtio,format=raw,file=root.ext4','-drive','if=virtio,format=raw,file=test.tar,readonly=on',
             '-serial','file:'+role+'.log']
        for i,link in enumerate(links):
            cable='cable'+str(i)
            cmd+=['-netdev','socket,id='+cable+',fd='+str(link.fileno()),'-device','virtio-net-device,netdev='+cable+',mac=52:54:00:00:01:0'+str(len(jobs)+i+1)]
        jobs.append(subprocess.Popen(cmd,pass_fds=tuple(link.fileno() for link in links)))
        for link in links: link.close()
    status=jobs[2].wait(timeout=840)
    if status:
        print("QEMU exit",status,"peer",jobs[0].poll(),flush=True)
        print(open("/sys/fs/cgroup/memory.events").read(),flush=True)
        sys.exit(1)
    out=open('edge.log',errors='replace').read()
    print('\n'.join(s for s in out.splitlines() if 'LAB ' in s))
    if open('mode').read()=='concurrent':
        remote=open("peer.log",errors="replace").read()
        for n in (22,24,25):
            if f"172.{n}.0.0/24" not in remote: sys.exit(f"Missing remote advertisement {n}")
        if "172.23.0.0/24" in remote: sys.exit("Unapproved export")
        # Check the last complete receiver table after the edge reverts.
        tables=remote.split("Displayed ")
        if len(tables)<2 or any(f"172.{n}.0.0/24" in tables[-2] for n in (22,24,25)):
            sys.exit("Redistributed prefixes still present after rollback")
        print("LAB receiver verified three exports, no denied route and final withdrawal")
        inside=open("backup.log",errors="replace").read()
        if "R(n) 172.26.0.0/24" not in inside or "Link State ID: 172.26.0.0 (External Network Number)" not in inside:
            sys.exit("Missing OSPF or RIP export")
        if "172.20.0.0" in inside: sys.exit("Unapproved reverse export")
        print("LAB interior router received the approved BGP prefix via OSPF and RIP")
    if open('mode').read() in ('bfd','bfd-rapid'):
        remote=open("peer.log",errors="replace").read()
        if '172.22.0.0/24' not in remote or '172.23.0.0/24' in remote:
            sys.exit("Received routes differ from simulation")
        print("LAB receiver verified simulated permit and denial")
    if open('mode').read()=='interior':
        remote=open("peer.log",errors="replace").read()
        for n in (24,25):
            if f"Link State ID: 172.{n}.0.0 (External Network Number)" not in remote:
                sys.exit(f"Missing OSPF export {n}")
        for n in (22,25):
            if f"R(n) 172.{n}.0.0/24" not in remote: sys.exit(f"Missing RIP export {n}")
        if '172.23.0.0' in remote: sys.exit("Unapproved OSPF prefix in RIP")
        print("LAB confirmed RIP and EIGRP into OSPF, then OSPF and EIGRP into RIP")
    if 'LAB PASS' not in out: sys.exit(1)
finally:
    for job in jobs:
        if job.poll() is None: job.terminate()
        job.wait()

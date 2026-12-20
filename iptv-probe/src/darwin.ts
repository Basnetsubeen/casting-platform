import { spawn } from "node:child_process";
import type { JoinFn } from "./probe.js";

// Darwin's libuv reuseAddr and FFmpeg use different socket options. A
// group-specific rejoin after FFmpeg starts can therefore fail with EADDRINUSE.
// Use the system socket API on development Macs only. Preserve UDP boundaries
// and do not bind the wildcard address, which would mix channels on one port.
const listener = `
import socket, sys, time
group, port, iface, ms = sys.argv[1:]
with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind((group, int(port)))
    s.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP,
                 socket.inet_aton(group) + socket.inet_aton(iface))
    end = time.monotonic() + int(ms) / 1000
    while True:
        remaining = end - time.monotonic()
        if remaining <= 0:
            break
        s.settimeout(remaining)
        try:
            packet = s.recv(65535)
        except socket.timeout:
            break
        sys.stdout.buffer.write(len(packet).to_bytes(2, "big") + packet)
        sys.stdout.buffer.flush()
`;

export const sharedJoin: JoinFn = (group,port,iface,ms,emit) =>
  new Promise((resolve,reject)=>{
    const child=spawn("python3",["-I","-c",listener,group,String(port),iface,String(ms)],{
      stdio:["ignore","pipe","ignore"],timeout:ms+1500,killSignal:"SIGKILL",
    });
    let pending=Buffer.alloc(0);
    child.stdout.on("data",(chunk:Buffer)=>{
      pending=Buffer.concat([pending,chunk]);
      while (pending.length>=2) {
        const end=pending.readUInt16BE(0)+2;
        if (pending.length<end) break;
        emit(pending.subarray(2,end));
        pending=pending.subarray(end);
      }
    });
    child.once("error",reject);
    child.once("close",code=>code===0 ? resolve() : reject(new Error("Unable to share multicast socket")));
  });

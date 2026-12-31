// Fixed destination inside the isolated veth fixture. Echo handshake establishes conntrack.
import { createSocket } from "node:dgram";
const socket = createSocket("udp4");
const send = (data, port = 9955) => socket.send(data, port, "192.0.2.2");
const payload = Buffer.alloc(1200);
let packets = 0;
const paced = process.argv[3] !== "peak";
const duration = paced ? 60000 : 6000;
if (process.argv[2] === "denied") {
  socket.send("deny", 12127, "192.0.2.2", err => { if (err) throw err; socket.close(); });
} else if (process.argv[2] === "receive") {
  let timer;
  socket.on("message", (data, remote) => {
    if (data.length === payload.length) packets++;
    else {
      socket.send("ready", remote.port, remote.address);
      timer ??= setTimeout(() => { console.log(packets, socket.getRecvBufferSize()); socket.close(); }, duration + 500);
    }
  });
  socket.bind(9955, () => {
    if (process.argv[3] === "buffered") socket.setRecvBufferSize(2 * 1024 * 1024);
  });
} else {
  const start = setInterval(() => send("begin"), 50);
  socket.once("message", () => {
    clearInterval(start);
    // Let the final batch finish asynchronous address resolution and
    // drain the local socket before closing it and reporting submissions.
    function finish() {
      if (socket.getSendQueueCount()) return setImmediate(finish);
      console.log(packets);
      socket.close();
    }
    const begin = performance.now();
    const end = begin + duration;
    // 25,000 packets/s (240 Mbps of UDP payload), with bounded catch-up.
    if (paced) {
      const clock = setInterval(() => {
        const time = performance.now();
        const target = Math.min(packets + 64, Math.floor((time-begin)*25));
        while (packets < target) { send(payload); packets++; }
        if(time >= end) { clearInterval(clock); setImmediate(finish); }
      }, 1);
      return;
    }
    function batch() {
      for(let i=0;i<32;i++) send(payload);
      packets += 32;
      if(performance.now()<end) setImmediate(batch);
      else setImmediate(finish);
    }
    batch();
  });
}

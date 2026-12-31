import { createSocket } from "node:dgram";
import { connect } from "node:net";
import { writeFileSync, renameSync, existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
const role = process.argv[2],
  guest = role === "wifi";
if (guest && !process.env.CONTINUITY_RELAY) {
  const heartbeat = createSocket("udp4");
  setInterval(() => heartbeat.send("route", 9450, "203.0.113.9"), 125);
}
const sockets = [],
  size = 1024;
let maxGap = 0;
const report = () => {
  const path = "/tmp/" + role;
  const counts = sockets.map((s) => s.bytes);
  writeFileSync(
    path + ".new",
    JSON.stringify({
      connections: counts.length,
      min: Math.min(...counts),
      max: Math.max(...counts),
      bytes: counts.reduce((a, b) => a + b, 0),
      maxGap,
    }),
  );
  renameSync(path + ".new", path);
};
for (let i = 0; i < (guest ? 256 : 64); i++) {
  const socket = connect(9700, guest ? "203.0.113.9" : "172.19.0.1");
  const byte = (i % 253) + 1;
  const state = { socket, data: Buffer.alloc(size, byte), last: 0, bytes: 0 };
  sockets.push(state);
  socket.setNoDelay();
  socket.on("data", (chunk) => {
    const now = performance.now();
    if (state.last) maxGap = Math.max(maxGap, Math.round(now - state.last));
    state.last = now;
    assert.ok(chunk.every((b) => b === byte));
    state.bytes += chunk.length;
  });
  socket.on("close", () => {
    throw Error(role + " socket closed " + i);
  });
  if (i % 32 === 31) await sleep(50);
}
while (!existsSync("/tmp/finish")) {
  for (const s of sockets) if (s.socket.writableLength < 65536) s.socket.write(s.data);
  report();
  await sleep(100);
}
process.exit(0);

// Simulated time source, only in the isolated outside namespace of the edge VM.
import { createSocket } from "node:dgram";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

assert.match(readFileSync("/proc/cmdline", "utf8"), /\brole=edge\b/);
const server = createSocket("udp4");
const stamp = () => (BigInt(Date.now() + 2208988800000) << 32n) / 1000n;
server.on("message", (request, sender) => {
  if (sender.address !== "192.0.2.1" || request.length < 48 || (request[0] & 7) !== 3) return;
  const reply = Buffer.alloc(48);
  reply[0] = (request[0] & 56) | 4;
  reply[1] = 2;
  reply[2] = request[2];
  reply.writeInt8(-18, 3);
  reply.writeUInt32BE(64, 8);
  reply.write("LAB1", 12);
  reply.writeBigUInt64BE(stamp(), 16);
  request.copy(reply, 24, 40, 48);
  reply.writeBigUInt64BE(stamp(), 32);
  reply.writeBigUInt64BE(stamp(), 40);
  console.log("LAB time request from", sender.address);
  server.send(reply, sender.port, sender.address);
});
server.bind(123, "192.0.2.2", () => console.log("LAB local NTP fixture ready"));

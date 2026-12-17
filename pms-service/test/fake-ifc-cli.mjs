// Dev-only fake Oracle IFC for manual end-to-end checks. Needs `npm run build` first.
// Usage: node test/fake-ifc-cli.mjs [port=5010]
// pms-service (FIAS, connect mode) dials 127.0.0.1:<port>. On DR it answers DS, one GI for room 101, DE.
// Type on stdin:  gi <room> <Last> <First> <Title>  |  go <room>  |  quit
import net from "node:net";
import readline from "node:readline";
import { encode, FiasDecoder } from "../dist/fias/codec.js";

const port = Number(process.argv[2]) || 5010;
const socks = new Set();
const send = (type, fields = {}) => { for (const s of socks) s.write(encode({ type, fields }, "utf-8")); };
const guest = (room, last, first, title) => ({ RN: room, "G#": `R${room}`, GN: last, GF: first, GT: title });

net.createServer((s) => {
  socks.add(s);
  console.log("pms-service connected");
  const dec = new FiasDecoder("utf-8");
  s.on("data", (d) => {
    for (const r of dec.push(d)) {
      console.log("<-", r.type);
      if (r.type === "LA") send("LA");
      if (r.type === "DR") { send("DS"); send("GI", guest("101", "Basnet", "Subin", "MR")); send("DE"); }
    }
  });
  s.on("error", () => {});
  s.on("close", () => { socks.delete(s); console.log("pms-service disconnected"); });
}).listen(port, "127.0.0.1", () => console.log(`fake IFC listening on 127.0.0.1:${port}`));

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const [cmd, room, ...rest] = line.trim().split(/\s+/);
  if (cmd === "gi" && room) send("GI", guest(room, rest[0] ?? "Guest", rest[1] ?? "", rest[2] ?? ""));
  else if (cmd === "go" && room) send("GO", { RN: room, "G#": `R${room}` });
  else if (cmd === "quit") process.exit(0);
  else console.log("commands: gi <room> <Last> <First> <Title> | go <room> | quit");
});

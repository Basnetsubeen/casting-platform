// Writes the gateway's own shaping commands for 2,000 guest devices, for shaping.sh. Usage: npx tsx test/print-shaping.mts <dir>
import { mkdirSync, writeFileSync } from "node:fs";
import { guestNetFrom, isBestEffort, tcAddDevice, tcChangeDevice, tcDelDevice, tcSetupCommands } from "../src/generators.js";

const dir = process.argv[2];
mkdirSync(dir, { recursive: true });
const net = guestNetFrom([{ role: "WAN", interfaceName: "port1" }, { role: "HOTSPOT", interfaceName: "port2", subnet: "10.10.0.0/20" }])!;
const devices = Array.from({ length: 2000 }, (_, i) => ({ mac: "", ip: `10.10.${8 + (i >> 8)}.${i & 255}`, downKbps: 10_000, upKbps: 5_000 }));
const guest = devices.find((d) => d.ip === "10.10.9.37")!;
const batch = (cmds: string[][]) => cmds.map((c) => c.slice(1).join(" ") + "\n").join("");
writeFileSync(dir + "/setup.sh", tcSetupCommands(net).map((c) => c.join(" ") + (isBestEffort(c) ? " 2>/dev/null || true" : "")).join("\n"));
writeFileSync(dir + "/add", batch(devices.flatMap((d) => tcAddDevice(net, d))));
writeFileSync(dir + "/slower", batch(devices.flatMap((d) => tcChangeDevice(net, { ...d, downKbps: 4_000 }))));
writeFileSync(dir + "/lift", batch(tcChangeDevice(net, { ...guest, downKbps: 9_000_000, upKbps: 9_000_000 })));
writeFileSync(dir + "/remove", batch(devices.flatMap((d) => tcDelDevice(net, d.ip))));

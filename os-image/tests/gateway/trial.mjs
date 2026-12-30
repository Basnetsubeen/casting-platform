// Leave a real, unconfirmed change on disk for the next boot.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { run, log, until, state, change, listen, tcp, addr } from "./clients.mjs";
import { setTimeout as sleep } from "node:timers/promises";

const previous = JSON.parse(readFileSync("/var/lib/gateway-test.json", "utf8"));
const initial = await until(state, 55);
assert.equal(initial.simulation, false);
assert.equal(initial.base, previous.base);
const edit = structuredClone(initial.config);
edit.rules[0].port = 9001;
edit.forwards = [];
edit.ports[2].vlanIds.push(321);
edit.ports[2].tags.push({ id: 321, subnet: "10.33.0.0/24" });
const peer = run("wg pubkey", run("wg genkey") + "\n");
edit.vpn.staff.push({ name: "Trial", address: "10.88.0.3", publicKey: peer, access: ["port4"] });
const applied = change(initial, "apply", edit);
assert.ok(applied.pending);
writeFileSync(
  "/var/lib/trial.json",
  JSON.stringify({
    id: applied.pending.id,
    boot: readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim(),
  }),
);
await until(() => run("wg show wg-hotel peers").includes(peer));
await until(() => run("ip -4 addr show vlan321").includes("10.33.0.1"));
addr("room4", "client4", "10.45.0");
addr("room5", "client5", "10.10.40");
for (const port of [9000, 9001]) listen("room4", port);
await sleep(350);
tcp(null, "10.45.0.2", 9000, true);
tcp("room5", "10.45.0.2", 9000, false);
tcp("room5", "10.45.0.2", 9001, true);
assert.ok(!run("ip -4 addr show port1").includes("192.0.2.19"));
assert.ok(!run("nft list table inet hotelgw").includes("8443"));
log("unconfirmed policy edit, VIP removal, added WireGuard peer and VLAN live");

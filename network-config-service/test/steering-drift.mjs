// Run only in an empty, disposable Docker network namespace. See docs/REFERENCE_REVIEW.md.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { Uplinks } from "../dist/uplinks.js";
import { upgrade } from "../dist/plan.js";
import { defaultPortsConfig, DEFAULT_ZONE_CONFIG } from "../dist/types.js";

assert.equal(process.env.AURORA_ROUTING_FIXTURE, "isolated");
assert(existsSync("/.dockerenv"));
// Linux can supply inactive tunnel templates even with --network none.
const templates = new Set(["lo", "bonding_masters", "erspan0", "gre0", "gretap0", "ip6_vti0", "ip6gre0", "ip6tnl0", "ip_vti0", "sit0", "tunl0"]);
assert(readdirSync("/sys/class/net").every(name => templates.has(name)));
const ip = (...args) => execFileSync("ip", args, { encoding: "utf8" });
const allRules = () => ip("-N", "-4", "rule", "show").split("\n");
const rules = () => allRules().filter(line => /\bproto 196\b/.test(line)).sort().join("\n");
const others = () => allRules().filter(line => !/\bproto 196\b/.test(line));
const initial = others();
assert.equal(rules(), "");
assert.equal(ip("-4", "route", "show"), "");
assert(JSON.parse(ip("-j", "link", "show")).every(link => link.ifname === "lo" || !link.flags.includes("UP")));
const plan = upgrade(defaultPortsConfig(), DEFAULT_ZONE_CONFIG);
for (const [i, prefix] of [[0, "192.0.2"], [3, "198.51.100"]]) {
  const port = plan.ports[i];
  Object.assign(port, {
    role: "WAN", staticWan: { address: prefix + ".2/24", gateway: prefix + ".1", dns: [prefix + ".1"] },
    uplink: { target: "203.0.113.9", port: 443, weight: i ? 1 : 3, tier: 1 },
  });
  ip("link", "add", port.interfaceName, "type", "dummy");
  ip("addr", "add", port.staticWan.address, "dev", port.interfaceName);
  ip("link", "set", port.interfaceName, "up");
}
let carrier = true;
const mutations = [];
const manager = new Uplinks({ async run(cmd, args) {
  assert.equal(cmd, "ip");
  if (args.includes("rule") && !args.includes("show")) mutations.push(args.join(" "));
  return { stdout: ip(...args), stderr: "" };
} }, async () => [carrier ? 5 : "down", 8], 0);
const tick = () => manager.refresh(plan);
await tick();
const approved = rules();
assert.match(approved, /12311:.*lookup 12401/);
ip("-4", "rule", "add", "priority", "12299", "from", "203.0.113.90", "lookup", "main", "proto", "195");
assert(initial.every(line => others().includes(line)));
ip("-4", "rule", "add", "priority", "12311", "from", "203.0.113.91", "lookup", "main", "proto", "195");
const unrelated = others();
ip("-4", "rule", "del", "priority", "12311", "proto", "196");
ip("-4", "rule", "add", "priority", "12311", "fwmark", "0x1000000/0x7000000", "lookup", "12404", "proto", "196");
assert.equal(rules().split("\n").length, approved.split("\n").length);
assert.notEqual(rules(), approved);
mutations.length = 0;
await tick();
assert.equal(rules(), approved);
await tick();
assert.equal(manager.snapshot().repairs, 1);
assert.equal(mutations.length, 2);
assert(mutations.every(line => line.includes("priority 12311 ")));
carrier = false;
await tick();
assert.doesNotMatch(rules(), /12311:/);
carrier = true;
for (let i = 0; i < 4; i++) await tick();
assert.equal(rules(), approved);
assert.deepEqual(others(), unrelated);
assert.equal(manager.snapshot().repairs, 1);
// A rule marked with the same protocol outside our reserved range also belongs to someone else.
ip("-4", "rule", "add", "priority", "12298", "from", "203.0.113.92", "lookup", "main", "proto", "196");
const foreign = rules().split("\n").find(line => line.startsWith("12298:"));
assert(foreign);
ip("-4", "rule", "add", "priority", "12321", "from", "203.0.113.93", "lookup", "12404", "proto", "196");
await tick();
assert.equal(manager.snapshot().repairs, 2);
assert.equal(rules(), foreign + "\n" + approved);
await manager.refresh(upgrade(defaultPortsConfig(), DEFAULT_ZONE_CONFIG));
assert.equal(rules(), foreign);
assert.deepEqual(others(), unrelated);
manager.close();
console.log("PASS same-count policy repair, no repeat writes, carrier withdrawal, recovery and unrelated rule preservation");

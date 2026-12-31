// Three cold boots of one disposable disk. No host network or bridge.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
assert.match(readFileSync("/proc/cmdline", "utf8"), /\bgateway_persistence\b/);
const phase = readFileSync("/run/lab/phase", "utf8").trim();
const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: "utf8", timeout: 60000 });
const request = (body) =>
  JSON.parse(
    run(
      "curl",
      "-sS",
      "--fail-with-body",
      "--unix-socket",
      "/run/network-config-service/network-config.sock",
      "http://localhost/gateway",
      ...(body ? ["-H", "Content-Type: application/json", "-d", JSON.stringify(body)] : []),
    ),
  );
let s;
for (let i = 0; i < 90; i++) {
  try {
    s = request();
    break;
  } catch {
    await sleep(500);
  }
}
assert(s && !s.simulation && !s.pending);
assert.deepEqual(
  s.ports.filter((p) => p.present).map((p) => [p.portId, p.mac]),
  [1, 2, 3, 4].map((i) => ["port" + i, "52:54:00:12:34:0" + i]),
);
assert.deepEqual(
  s.config.ports.map((p) => p.role),
  ["WAN", "HOTSPOT", "VLAN_TRUNK", "CORPORATE"],
);
assert.equal(s.legacy, false);
const send = (action, plan) =>
  request({ actor: "commissioning", action, plan, base: s.base, changeId: s.pending?.id });
const prefix = "10.48.0.0/24";
if (phase === "draft") {
  assert.equal(s.draft, null);
  const plan = structuredClone(s.config);
  plan.ports[3].subnet = prefix;
  plan.ports[3].pool = { start: "10.48.0.10", end: "10.48.0.20", lease: 600 };
  plan.ports[2].tags = [{ id: 340, subnet: "10.34.0.0/24" }];
  plan.ports[2].vlanIds = [340];
  plan.routes = [{ portId: "port4", gateway: "10.48.0.2", destination: "10.99.0.0/24", metric: 20 }];
  plan.rules = [{ action: "drop", from: "port4", to: "port1", protocol: "tcp", port: 9001 }];
  const saved = send("saveDraft", plan);
  assert.deepEqual(saved.config, s.config);
  assert.deepEqual(saved.draft.plan, plan);
  assert.equal(saved.base, s.base);
  assert.equal(saved.pending, null);
  console.log("LAB four PCI ports mapped, saved draft without changing live configuration");
} else if (phase === "confirm") {
  assert.equal(s.draft.stale, false);
  assert.equal(s.draft.plan.ports[3].subnet, prefix);
  assert.equal(s.config.ports[3].subnet, "10.10.40.0/24");
  assert.doesNotMatch(run("ip", "-4", "addr", "show", "port4"), /10\.48\./);
  send("preview", s.draft.plan);
  s = send("apply", s.draft.plan);
  assert.ok(s.pending);
  s = send("confirm");
  assert.equal(s.draft, null);
  assert.equal(s.pending, null);
  console.log("LAB draft survived first reboot, reviewed, applied and confirmed");
} else {
  assert.equal(phase, "verify");
  assert.equal(s.config.ports[3].subnet, prefix);
  assert.equal(s.draft, null);
  assert.equal(s.history[0].event, "Confirmed");
  assert.equal(s.history[0].actor, "commissioning");
  assert.match(run("ip", "-4", "addr", "show", "port4"), /10\.48\.0\.1\/24/);
  assert.match(run("ip", "route"), /10\.99\.0\.0\/24 via 10\.48\.0\.2 dev port4/);
  assert.match(run("ip", "-4", "addr", "show", "vlan340"), /10\.34\.0\.1\/24/);
  assert.match(run("nft", "list", "table", "inet", "hotelgw"), /\btcp dport 9001 (?:counter packets [0-9]+ bytes [0-9]+ )?drop\b/);
  assert.match(readFileSync("/etc/systemd/network/10-port4.network", "utf8"), /PoolSize=11/);
  console.log("LAB second reboot restored management, DHCP config, VLAN, route, firewall and history");
}

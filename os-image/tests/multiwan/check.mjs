import { defaultPortsConfig, DEFAULT_ZONE_CONFIG as z } from "../../../network-config-service/dist/types.js";
import { upgrade, checkPlan } from "../../../network-config-service/dist/plan.js";
import { generateNftablesRuleset } from "../../../network-config-service/dist/generators/nftables.js";
import { generateNetworkdFiles } from "../../../network-config-service/dist/generators/networkd.js";
import { SystemCommandRunner } from "../../../network-config-service/dist/apply.js";
import { Gateway } from "../../../network-config-service/dist/gateway.js";
import { Enforcer } from "../../../portal-service/dist/enforcer.js";
import { SystemCommandRunner as Runner } from "../../../portal-service/dist/runner.js";
import { buildResponder } from "../../../portal-service/dist/app.js";
import { writeFileSync as write, readlinkSync, readFileSync } from "node:fs";
import { promisify } from "node:util";
import { execFile, execFileSync, spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
assert.equal(readFileSync("/sys/class/dmi/id/sys_vendor", "utf8").trim(), "QEMU");
assert.notEqual(readlinkSync("/proc/self/ns/net"), readlinkSync("/proc/1/ns/net"));
assert.equal(process.cwd(), "/run/meridian");
const c = upgrade(defaultPortsConfig(), z);
const [wan, g, wan2, h] = c.ports;
const [a, b, x, y] = process.argv.slice(2);
for (const [p, prefix, weight] of [
  [wan, "192.0.2", 2],
  [wan2, "198.51.100", 1],
]) {
  delete p.tags;
  Object.assign(p, {
    role: "WAN",
    mode: "ACCESS",
    vlanIds: [],
    staticWan: { address: prefix + ".2/24", gateway: prefix + ".1", dns: [prefix + ".1"] },
    uplink: { target: "203.0.113.9", port: 8081, weight, tier: 1 },
  });
}
Object.assign(h, { role: "HOTSPOT", internet: true, subnet: "172.20.0.0/24" });
for (const p of [g, h]) {
  const base = p.subnet.slice(0, -4);
  p.pool = { start: base + "11", end: base + "55", lease: 1800 };
  p.qos = { downKbps: p === g ? 8000 : 5000, upKbps: 3000, priorityKbps: 6000 };
}
assert.deepEqual(checkPlan(c), []);
const run = (cmd, ...args) =>
  execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const ns = (pid) => ["-t", pid, "-n"];
const children = [];
const launch = (cmd, ...args) => {
  const child = spawn(cmd, args, { stdio: "inherit" });
  children.push(child);
  return child;
};
const http = (pid, id) =>
  launch(
    "nsenter",
    ...ns(pid),
    "python3",
    "-c",
    `from http.server import HTTPServer,BaseHTTPRequestHandler
class Service(BaseHTTPRequestHandler):
 def log_message(self,*args):pass
 def do_GET(self):
  self.send_response(200)
  self.end_headers()
  if self.path=='/payload':return self.wfile.write(bytes(1048576))
  self.wfile.write(b'${id}')
HTTPServer(('',8081),Service).serve_forever()`,
  );
const runner = new Runner();
const enforcer = new Enforcer(
  { run: (cmd, ...args) => (cmd === "systemctl" ? { code: 0 } : runner.run(cmd, ...args)) },
  async () => c.ports,
  { stateDir: process.cwd(), nftPath: "p.nft", dnsmasqConfPath: "test.conf", leasesPath: "dnsmasq.leases" },
);
const responder = buildResponder((ip) => enforcer.portalUrl(ip));
const test = (pid, url) =>
  run("nsenter", ...ns(pid), "curl", "--noproxy", "*", "-fsS", "--max-time", "2", url);
write("test-ports.json", JSON.stringify(c));
async function ready(pid, id) {
  for (let attempt = 0; attempt < 20; attempt++) {
    let value;
    try {
      value = test(pid, "http://127.0.0.1:8081/");
    } catch {}
    if (value === id) return;
    await wait(400);
  }
  throw Error("HTTP fixture did not start on " + id);
}
const manager = new Gateway({ portsConfigPath: "test-ports.json" }, z, new SystemCommandRunner(), {
  simulation: false,
  guestPath: "guest.json",
});
async function probe(expected, upCount = 4) {
  await manager.monitor();
  const snapshot = await manager.state();
  const links = snapshot.uplinks.links;
  assert.equal(snapshot.ports.filter((p) => p.present && p.state === "up" && p.counters).length, upCount);
  console.log(
    "probe",
    links.map((p) => [p.id, p.latency, p.active]),
  );
  assert.deepEqual(
    links.filter((p) => p.active).map((p) => p.id),
    expected,
  );
}
try {
  write("g.nft", generateNftablesRuleset(c, z));
  run("nft", "-f", "g.nft");
  for (const p of [wan, wan2]) {
    const launchFile = generateNetworkdFiles(c, z).find(
      (f) => f.filename === "10-" + p.interfaceName + ".network",
    ).content;
    const key = (k) => launchFile.match(new RegExp("^" + k + "=(.+)$", "m"))[1];
    run(
      "ip",
      "route",
      "add",
      "default",
      "via",
      key("Gateway"),
      "dev",
      p.interfaceName,
      "onlink",
      "table",
      key("Table"),
    );
    run(
      "ip",
      "rule",
      "add",
      "from",
      key("From"),
      "to",
      key("To"),
      "priority",
      key("Priority"),
      "lookup",
      key("Table"),
    );
  }
  const serverA = http(a, "A"),
    serverB = http(b, "B");
  await enforcer.start();
  await responder.listen({ port: 8080, host: "0.0.0.0" });
  launch(
    "dnsmasq",
    "-k",
    "-C",
    "test.conf",
    "--no-resolv",
    "--no-hosts",
    "--pid-file=/run/meridian/test.pid",
    "--log-facility=-",
  );
  await wait(1200);
  await ready(a, "A");
  await ready(b, "B");
  const both = ["port1", "port3"],
    backup = ["port3"];
  await probe(both);
  const entries = [];
  for (const [pid, gateway] of [
    [x, "10.10.20.1"],
    [y, "172.20.0.1"],
  ]) {
    const ip = run("nsenter", ...ns(pid), "python3", "os-image/tests/multiwan/client.py", gateway);
    const mac = await enforcer.lookup(ip);
    assert.ok(mac);
    const { stdout: redirect } = await promisify(execFile)("nsenter", [
      ...ns(pid),
      "curl",
      "--noproxy",
      "*",
      "-sS",
      "-D",
      "-",
      "-m",
      "12",
      "http://203.0.113.9/",
    ]);
    assert.ok(redirect.includes("http://" + gateway + ":5173/?view=portal"), redirect);
    assert.throws(() => test(pid, "http://203.0.113.9:8081/"));
    entries.push({ mac, ip, downKbps: pid === x ? 10000 : 4000, upKbps: 5000 });
    console.log("PASS DHCP, option 114, redirect & captive block", ip);
  }
  await enforcer.apply(entries);
  const fetch = (pid, i) => test(pid, "http://203.0.113." + i + ":8081/");
  let paths = "";
  for (let i = 10; i <= 40; i++) {
    paths += fetch(x, i) + fetch(y, i);
    if (i >= 15 && paths.includes("A") && paths.includes("B")) break;
  }
  console.log("ECMP", paths);
  assert.match(paths, /A/);
  assert.match(paths, /B/);

  assert.match(run("tc", "class", "show", "dev", "port2"), /parent 1:ffff .*prio 0 .*ceil 8Mbit/);
  assert.match(run("tc", "class", "show", "dev", "ifb-port4"), /parent 1:ffff .*prio 4 .*ceil 3Mbit/);
  const [bytes, elapsed] = run(
    "nsenter",
    ...ns(y),
    "curl",
    "--noproxy",
    "*",
    "-fsS",
    "--max-time",
    "30",
    "-o",
    "/dev/null",
    "-w",
    "%{size_download} %{time_total}",
    "http://203.0.113.37:8081/payload",
  )
    .split(" ")
    .map(Number);
  assert.equal(bytes, 1048576);
  assert.ok(elapsed > 1.85, "4 Mbps device ceiling exceeded");
  console.log("PASS metered transfer", bytes, elapsed);
  const live = await manager.state();
  console.log(
    "Topology",
    live.ports.filter((p) => p.present),
  );
  assert.ok(live.ports.filter((p) => p.present).every((p) => p.counters.rx > 0 && p.counters.tx > 0));
  const stats = await enforcer.counters();
  console.log("QoS bytes", stats);
  assert.equal(stats.length, 2);
  assert.ok(stats.every((p) => p.down > 0 && p.up > 0));
  http(y, "guest");
  await ready(y, "guest");
  assert.throws(() => test(x, "http://" + entries[1].ip + ":8081/"));
  console.log("PASS inter-guest isolation");
  serverA.kill();
  await wait(300);
  // A broken provider rule cannot borrow the other provider's working listener.
  run("ip", "route", "replace", "default", "via", "198.51.100.1", "dev", "port3", "onlink", "table", "12401");
  await probe(both);
  await probe(backup);
  run("ip", "route", "replace", "default", "via", "192.0.2.1", "dev", "port1", "onlink", "table", "12401");
  const restarted = http(a, "A");
  await ready(a, "A");
  await probe(backup);
  await probe(backup);
  await probe(both);
  run("nsenter", ...ns(a), "ip", "link", "set", "test0", "down");
  await probe(backup, 3);
  assert.equal((await manager.state()).uplinks.links[0].failures, 1);
  run("nsenter", ...ns(a), "ip", "link", "set", "test0", "up");
  await probe(backup);
  await probe(backup);
  await probe(both);
  console.log("PASS provider pinning and first-sample link loss");
  restarted.kill();
  await wait(300);
  await probe(both);
  await probe(backup);
  for (const pid of [x, y]) assert.equal(fetch(pid, 35), "B");
  const restored = http(a, "A");
  await ready(a, "A");
  await probe(backup);
  await probe(backup);
  await probe(both);
  // A higher tier remains available to probe while never carrying the normal traffic.
  wan2.uplink.tier = 2;
  write("test-ports.json", JSON.stringify(c));
  await probe(["port1"]);
  for (const pid of [x, y]) assert.equal(fetch(pid, 36), "A");
  await enforcer.apply([entries[1]]);
  assert.throws(() => fetch(x, 38));
  assert.equal(fetch(y, 38), "A");
  console.log("PASS standby priority and independent sign-out");
  serverB.kill();
  restored.kill();
  await wait(300);
  await probe(["port1"]);
  await probe([]);
  assert.equal(run("ip", "route", "show", "default"), "");
  const revived = http(b, "B");
  await ready(b, "B");
  await probe([]);
  await probe([]);
  await probe(backup);
  assert.equal(fetch(y, 39), "B");
  revived.kill();
  assert.ok((await manager.state()).history.filter((row) => row.event === "WAN paths changed").length >= 4);
  console.log("PASS topology, failover, failback and complete outage");
} finally {
  manager.close();
  for (const child of children) child.kill();
  await responder.close();
}

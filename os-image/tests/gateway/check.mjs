// Only run in the isolated QEMU guest.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
assert.equal(process.platform, "linux");
assert.equal(readFileSync("/sys/block/vdb/ro", "utf8").trim(), "1", "Require the read-only guest test drive");
assert.equal(import.meta.url, "file:///run/lab/check.mjs");
const run = (line, input) => {
  const [cmd, ...args] = line.split(" ");
  return execFileSync(cmd, args, {
    encoding: "utf8",
    input,
    timeout: 90000,
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
};
const ns = (name) => "ip netns exec " + name + " ";
const log = (...args) => console.log("LAB", ...args);
async function until(fn, seconds = 25) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    try {
      const value = fn();
      if (value) return value;
    } catch (e) {
      if (Date.now() >= end) throw e;
    }
    if (Date.now() >= end) throw Error("Timed out waiting for " + fn);
    await sleep(500);
  }
}
const curl = "curl --max-time 80 -sS --fail-with-body --unix-socket ";
const gw = "/run/network-config-service/network-config.sock ";
function state() {
  return JSON.parse(run(curl + gw + "http://localhost/gateway"));
}
function change(s, action, plan) {
  return JSON.parse(
    run(
      curl + gw + "-H Content-Type:application/json -d @- http://localhost/gateway",
      JSON.stringify({ action, plan, actor: "offline-appliance", base: s.base, changeId: s.pending?.id }),
    ),
  );
}
const listen = (room, port) =>
  spawn("ip", ["netns", "exec", room, "nc", "-k", "-l", "-p", String(port)], { stdio: "ignore" }).unref();
function tcp(room, host, port, pass) {
  const [cmd, ...args] = ((room ? ns(room) : "") + "nc -nvz -w 2 " + host + " " + port).split(" ");
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 6000 });
  assert.equal(r.status, pass ? 0 : 1, room + " -> " + host + ":" + port + " " + r.stderr);
  if (!pass) assert.match(r.stderr, /timed out/i);
}
function addr(room, dev, network) {
  run("ip -n " + room + " addr add " + network + ".2/24 dev " + dev);
  run("ip -n " + room + " route add default via " + network + ".1");
}
function lease(n) {
  const dev = "client" + n;
  run(
    ns("room" + n) + "timeout 30 dhclient -4 -1 -v -pf /run/d" + n + ".pid -lf /run/d" + n + ".leases " + dev,
  );
  const link = JSON.parse(run("ip -n room" + n + " -j -4 address show " + dev))[0];
  return link.addr_info[0];
}
const init = await until(state, 55);
assert.equal(init.simulation, false);
assert.equal(init.ports.filter((p) => p.present).length, 6);
const c = init.config;
c.ports[1].subnet = "10.25.0.0/23";
c.ports[2].tags.push({ id: 320, subnet: "10.32.0.0/24" });
c.ports[2].vlanIds.push(320);
Object.assign(c.ports[3], { role: "PMS", subnet: "10.45.0.0/24" });
Object.assign(c.ports[5], {
  role: "LAN",
  subnet: "10.60.0.0/24",
  internet: true,
  pool: { start: "10.60.0.50", end: "10.60.0.65", lease: 900 },
});
c.routes = [{ portId: "port4", destination: "10.99.0.0/24", gateway: "10.45.0.2", metric: 10 }];
c.rules = [
  { action: "accept", from: "port5", to: "port4", protocol: "tcp", port: 9000 },
  { action: "drop", from: "port6", to: "port1", protocol: "tcp", port: 9001 },
];
change(init, "preview", c);
log("preview passed");
const applied = change(init, "apply", c);
const baseline = change(applied, "confirm");
assert.equal(baseline.pending, null);
log("applied and confirmed");
await until(() => run("ip -4 route").includes("default via 192.0.2.1 dev port1"));
const guest = lease(2),
  lan = lease(6);
assert.match(guest.local, /^10\.25\.[01]\./);
assert.equal(guest.prefixlen, 23);
assert.match(lan.local, /^10\.60\.0\.(5\d|6[0-5])$/);
assert.match(run("ip -n room2 route"), /default via 10\.25\.0\.1/);
assert.match(run("ip -n room6 route"), /default via 10\.60\.0\.1/);
log("DHCP", run("ip -4 -br addr show port1"), guest.local, lan.local);
addr("room4", "client4", "10.45.0");
addr("room5", "client5", "10.10.40");
run("ip -n room4 addr add 10.99.0.10/32 dev lo");
function route() {
  assert.match(run("ip route get 10.99.0.10"), /via 10\.45\.0\.2 dev port4/);
  run("ping -c 1 -W 2 10.99.0.10");
}
route();
log("static route via PMS next hop");
for (const tag of [30, 320]) {
  const name = "tv" + tag;
  run("ip netns add " + name);
  run("ip -n room3 link add link client3 name " + name + " type vlan id " + tag);
  run("ip -n room3 link set " + name + " netns " + name);
  run("ip -n " + name + " link set " + name + " up");
  addr(name, name, tag === 30 ? "10.10.30" : "10.32.0");
  listen(name, 9000);
}
for (const room of ["room1", "room4"]) for (const port of [9000, 9001]) listen(room, port);
await sleep(350);
for (const host of ["10.10.30.2", "10.32.0.2"]) tcp(null, host, 9000, true);
tcp("tv30", "10.32.0.2", 9000, false);
tcp("tv320", "10.10.30.2", 9000, false);
log("802.1Q VLANs 30 and 320 reachable locally, isolated both ways");
tcp("room5", "10.45.0.2", 9000, true);
tcp(null, "10.45.0.2", 9001, true);
tcp("room5", "10.45.0.2", 9001, false);
tcp("room6", "192.0.2.1", 9000, true);
tcp(null, "192.0.2.1", 9001, true);
tcp("room6", "192.0.2.1", 9001, false);
log("management allow, default deny, WAN NAT and explicit deny");
tcp("room2", "192.0.2.1", 9000, false);
const http = run(ns("room2") + "curl -sS -m 5 -o /dev/null -w %{http_code} http://192.0.2.1/");
assert.match(http, /^30[1278]$/);
const mac = JSON.parse(run("ip -n room2 -j link show client2"))[0].address;
run(
  curl +
    "/run/portal-service/portal.sock -X PUT -H Content-Type:application/json -d @- http://localhost/allowlist",
  JSON.stringify({ entries: [{ mac, ip: guest.local, downKbps: 10000, upKbps: 5000 }] }),
);
tcp("room2", "192.0.2.1", 9000, true);
tcp("room2", "10.45.0.2", 9000, false);
log("guest redirect", http, "and allowlist, PMS remains private");
// Exercise the early boot policy without the running portal's ACL.
// The custom guest prefix already has an authenticated path to WAN.
run("systemctl stop portal-service");
run("nft -f /run/lab/portal-block.nft");
tcp("room2", "192.0.2.1", 9000, false);
tcp(null, "192.0.2.1", 9000, true);
log("early boot block protects custom guest subnet while portal is down");
const ports = structuredClone(c.ports);
ports[5] = { ...ports[2], portId: "port6", interfaceName: "port6" };
ports[2] = { portId: "port3", interfaceName: "port3", mode: "ACCESS", role: "SPARE", vlanIds: [] };
const test = change(baseline, "apply", { ...c, ports, routes: [], rules: [] });
function trunk(parent) {
  for (const tag of [30, 320]) {
    const dev = JSON.parse(run("ip -j link show vlan" + tag))[0];
    assert.equal(dev.link, parent);
  }
}
trunk("port6");
log("live VLAN reassignment to port6");
assert.ok(test.pending);
assert.doesNotMatch(run("ip route"), /10\.99\.0\.0\/24/);
tcp("room5", "10.45.0.2", 9000, false);
log("unconfirmed change active, waiting for production timeout");
await sleep(Math.max(0, test.pending.deadline - Date.now() + 500));
const restored = await until(() => {
  const s = state();
  return !s.pending && s;
}, 60);
assert.equal(restored.base, baseline.base);
assert.equal(restored.history[0].event, "Confirmation timed out");
assert.equal(restored.history[0].actor, "system");
assert.deepEqual(restored.history[0].changes, [test.pending.id]);
route();
trunk("port3");
tcp(null, "10.32.0.2", 9000, true);
tcp("room2", "192.0.2.1", 9000, true);
tcp("room6", "192.0.2.1", 9000, true);
tcp("room5", "10.45.0.2", 9000, true);
tcp("room5", "10.45.0.2", 9001, false);
log("automatic rollback restored route, firewall and audit record");

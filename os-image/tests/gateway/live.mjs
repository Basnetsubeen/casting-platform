// Offline guest only. Each phase runs the same data-path checks on a different boot.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { run, ns, log, until, state, change, listen, tcp, addr, lease, curl } from "./clients.mjs";

const phase = readFileSync("/run/lab/phase", "utf8").trim();
assert.ok(["install", "verify", "recover"].includes(phase));
const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
const saved = "/var/lib/gateway-test.json";
const key = "/var/lib/test-client.key";
const probe = "203.0.113.9";
const primary = "192.0.2.1",
  secondary = "198.51.100.2";
log(phase, boot);
run("ip -n room6 addr add " + secondary + "/24 dev client6");
for (const peer of ["room1", "room6"]) {
  run("ip -n " + peer + " addr add " + probe + "/32 dev lo");
  listen(peer, 443);
  listen(peer, 9001);
  // Report the connection's observed source address independently on each ISP.
  spawn(
    "ip",
    [
      "netns",
      "exec",
      peer,
      "python3",
      "-c",
      `
import socketserver
class Echo(socketserver.BaseRequestHandler):
    def handle(self):
        self.request.sendall((self.client_address[0]+"\\n").encode())
with socketserver.TCPServer(("",9000),Echo) as server:
    server.serve_forever()
`,
    ],
    { stdio: "ignore" },
  ).unref();
}
const initial = await until(() => {
  const s = state();
  return !s.pending && s;
}, 90);
assert.equal(initial.simulation, false);
assert.equal(initial.ports.filter((p) => p.present).length, 6);
if (phase === "install") {
  const plan = structuredClone(initial.config);
  for (const [index, address, gateway] of [
    [0, "192.0.2.10", primary],
    [5, "198.51.100.1", secondary],
  ]) {
    Object.assign(plan.ports[index], {
      role: "WAN",
      staticWan: { address: address + "/24", gateway, dns: [gateway] },
      uplink: { target: probe, port: 443, tier: index ? 2 : 1, weight: 1, maxMs: 200 },
    });
  }
  plan.ports[1].subnet = "10.25.0.0/23";
  plan.ports[2].tags.push({ id: 320, subnet: "10.32.0.0/24" });
  plan.ports[2].vlanIds.push(320);
  Object.assign(plan.ports[3], {
    role: "LAN",
    subnet: "10.45.0.0/24",
    internet: true,
    pool: { start: "10.45.0.50", end: "10.45.0.65", lease: 900 },
  });
  plan.rules = [
    { action: "accept", from: "port5", to: "port4", protocol: "tcp", port: 9000 },
    { action: "drop", from: "port4", to: "port1", protocol: "tcp", port: 9001 },
  ];
  plan.nat = [{ name: "Staff", from: "port4", wan: "port1", address: "192.0.2.11" }];
  plan.forwards = [
    {
      name: "Restricted",
      protocol: "tcp",
      port: 8443,
      to: "10.45.0.2",
      toPort: 9000,
      wan: "port1",
      address: "192.0.2.19",
      sources: [primary],
    },
  ];
  writeFileSync(key, run("wg genkey") + "\n", { mode: 0o600, flag: "wx" });
  const publicKey = run("wg pubkey", readFileSync(key));
  plan.vpn = {
    port: 51830,
    subnet: "10.88.0.0/24",
    sites: [],
    staff: [{ name: "Lab", publicKey, address: "10.88.0.2", access: ["port4"] }],
  };
  change(initial, "preview", plan);
  const live = change(change(initial, "apply", plan), "confirm");
  assert.equal(live.pending, null);
  const gateway = await until(() => run("wg show wg-hotel public-key"));
  writeFileSync(saved, JSON.stringify({ boot, base: live.base, config: live.config, gateway }), {
    flag: "wx",
  });
  log("live policy confirmed");
} else {
  const expected = JSON.parse(readFileSync(saved, "utf8"));
  assert.notEqual(expected.boot, boot);
  assert.equal(initial.pending, null);
  assert.equal(initial.base, expected.base);
  assert.deepEqual(initial.config, expected.config);
  await until(() => run("wg show wg-hotel public-key") === expected.gateway);
  log("confirmed revision, complete plan and WireGuard identity survived cold boot");
}
if (phase === "recover") {
  const trial = JSON.parse(readFileSync("/var/lib/trial.json", "utf8"));
  assert.notEqual(boot, trial.boot);
  assert.ok(
    initial.history.some(
      (entry) =>
        entry.actor === "system" &&
        entry.event === "Restored after restart" &&
        entry.changes.includes(trial.id),
    ),
  );
  assert.equal(run("wg show wg-hotel peers"), initial.config.vpn.staff[0].publicKey);
  assert.ok(!JSON.parse(run("ip -j link")).some((link) => link.ifname === "vlan321"));
  log("unconfirmed peer and VLAN removed, rollback recorded");
}
const active = (id) =>
  state()
    .uplinks.links.filter((l) => l.active)
    .map((l) => l.id)
    .join() === id;
await until(() => active("port1"));
const guest = lease(2),
  staff = lease(4);
assert.match(guest.local, /^10\.25\.[01]\./);
assert.equal(guest.prefixlen, 23);
assert.match(staff.local, /^10\.45\.0\.(5\d|6[0-5])$/);
for (const [n, gw] of [
  [2, "10.25.0.1"],
  [4, "10.45.0.1"],
])
  assert.ok(run("ip -n room" + n + " route").includes("default via " + gw));
log("DHCP leases and routes", guest.local, staff.local);
run("ip -n room4 addr add 10.45.0.2/24 dev client4");
addr("room5", "client5", "10.10.40");
for (const port of [9000, 9001]) listen("room4", port);
for (const tag of [30, 320]) {
  const dev = "tv" + tag;
  run("ip netns add " + dev);
  run("ip -n room3 link add link client3 name " + dev + " type vlan id " + tag);
  run("ip -n room3 link set " + dev + " netns " + dev);
  run("ip -n " + dev + " link set " + dev + " up");
  addr(dev, dev, tag === 30 ? "10.10.30" : "10.32.0");
  listen(dev, 9000);
}
await sleep(350);
for (const host of ["10.10.30.2", "10.32.0.2"]) tcp(null, host, 9000, true);
tcp("tv30", "10.32.0.2", 9000, false);
tcp("tv320", "10.10.30.2", 9000, false);
log("tagged VLANs reachable and isolated both ways");
tcp("room5", "10.45.0.2", 9000, true);
tcp(null, "10.45.0.2", 9001, true);
tcp("room5", "10.45.0.2", 9001, false);
tcp(null, probe, 9001, true);
tcp("room4", probe, 9001, false);
log("firewall allow, implicit deny and explicit deny");
const vip = "192.0.2.19";
tcp("room1", vip, 8443, true);
run("ip -n room1 addr add 192.0.2.3/24 dev client1");
const denied = spawnSync(
  "ip",
  ["netns", "exec", "room1", "nc", "-s", "192.0.2.3", "-nvz", "-w", "2", vip, "8443"],
  { encoding: "utf8", timeout: 6000 },
);
assert.equal(denied.status, 1);
assert.match(denied.stderr, /timed out/i);
log("VIP DNAT to LAN service, unlisted source denied");

const vpn = ns("room1");
run(vpn + "ip link add staff type wireguard");
run(vpn + "ip addr add 10.88.0.2/24 dev staff");
run(
  vpn +
    "wg set staff private-key " +
    key +
    " peer " +
    run("wg show wg-hotel public-key") +
    " allowed-ips 10.45.0.0/24,10.32.0.0/24 endpoint 192.0.2.10:51830",
);
run(vpn + "ip link set staff up");
for (const net of ["10.45.0.0/24", "10.32.0.0/24"]) run(vpn + "ip route add " + net + " dev staff");
tcp("room1", "10.45.0.2", 9000, true);
assert.ok(Number(run("wg show wg-hotel latest-handshakes").split("\t")[1]) > 0);
tcp("room1", "10.32.0.2", 9000, false);
log("WireGuard handshake, staff access and VLAN restriction");
const observed = (room) => run(ns(room) + "nc -w 1 " + probe + " 9000");
assert.equal(observed("room4"), "192.0.2.11");
tcp("room2", probe, 9000, false);
const mac = JSON.parse(run("ip -n room2 -j link show client2"))[0].address;
run(
  curl +
    "/run/portal-service/portal.sock -X PUT -H Content-Type:application/json -d @- http://localhost/allowlist",
  JSON.stringify({ entries: [{ mac, ip: guest.local, downKbps: 10000, upKbps: 5000 }] }),
);
assert.equal(observed("room2"), "192.0.2.10");
log("explicit source NAT and guest masquerade verified at ISP");
async function transition(label, command, id) {
  const start = performance.now();
  run(command);
  await until(() => active(id) && observed("room2") === (id === "port1" ? "192.0.2.10" : "198.51.100.1"));
  const elapsed = Math.round(performance.now() - start);
  assert.equal(observed("room4"), id === "port1" ? "192.0.2.11" : "198.51.100.1");
  log(label, id, "guest and LAN verified, guest observed by", elapsed, "ms");
}
run(
  vpn + "nft -f -",
  "table inet test { chain in { type filter hook input priority 0; policy accept; }\n}\n",
);
await transition("upstream silent", vpn + "nft add rule inet test in ip daddr " + probe + " drop", "port6");
tcp(null, probe, 9001, true);
tcp("room4", probe, 9001, false);
await transition("upstream restored", vpn + "nft delete table inet test", "port1");
await transition("carrier down", "ip -n room1 link set client1 down", "port6");
await transition("carrier restored", "ip -n room1 link set client1 up", "port1");
tcp("room1", "10.45.0.2", 9000, true);
tcp("room1", vip, 8443, true);
log("WireGuard and VIP reachable again after primary recovery");

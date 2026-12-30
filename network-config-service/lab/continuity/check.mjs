import assert from "node:assert/strict";
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { run, log, until, state, change, addr, curl, tcp } from "./clients.mjs";
const read = (f) => readFileSync(f, "utf8").trim();
const init = await until(state, 60);
assert.equal(init.simulation, false);
assert.equal(init.ports.filter((p) => p.present).length, 6);
const c = structuredClone(init.config);
for (const [i, address, gateway] of [
  [0, "192.0.2.10", "192.0.2.1"],
  [5, "198.51.100.1", "198.51.100.2"],
]) {
  Object.assign(c.ports[i], {
    role: "WAN",
    staticWan: { address: address + "/24", gateway, dns: [gateway] },
    uplink: { target: "203.0.113.9", port: 9400, tier: i ? 2 : 1, weight: 1, maxMs: 200 },
  });
}
Object.assign(c.ports[3], { role: "LAN", subnet: "10.45.0.0/24" });
c.nat = [{ name: "Transit", from: "port2", wan: "routed", address: "203.0.113.77" }];
c.ports[2].tags[0].internet = true;
c.nat.push({ ...c.nat[0], from: "vlan30", name: "Cast receivers" });
c.vpn = {
  port: 51830,
  subnet: "10.88.0.0/24",
  staff: [],
  sites: [
    {
      name: "Office",
      publicKey: read("hub.pub"),
      endpoint: "203.0.113.9:51831",
      networks: ["172.19.0.0/24"],
      access: ["port4"],
    },
  ],
};
change(init, "preview", c);
const trial = change(init, "apply", c);
const active = (id) => state().uplinks.links.find((x) => x.active)?.id === id;
await until(() => active("port1") && state().uplinks.links.every((l) => l.healthy));
change(trial, "confirm");
log("gateway confirmed");
addr("room2", "client2", "10.10.20");
run("ip -n room2 addr add 10.10.20.3/24 dev client2");
addr("room4", "client4", "10.45.0");
tcp("room2", "203.0.113.9", 9700, false);
const mac = JSON.parse(run("ip -n room2 -j link show client2"))[0].address;
run(
  curl +
    "/run/portal-service/portal.sock -X PUT -H Content-Type:application/json -d @- http://localhost/allowlist",
  JSON.stringify({ entries: [{ mac, ip: "10.10.20.2", downKbps: 100000, upKbps: 100000 }] }),
);
tcp("room2", "203.0.113.9", 9700, true);
await until(() => {
  tcp("room4", "172.19.0.1", 9700, true);
  return true;
}, 16);
log("guest and VPN connected");
// Model the casting proxy's published port on a separate container interface.
run("ip netns add proxy");
run("ip link add docker0 type veth peer name veth0 netns proxy");
run("ip addr add 172.22.0.1/24 dev docker0");
run("ip link set docker0 up");
run("ip -n proxy link set veth0 up");
addr("proxy", "veth0", "172.22.0");
run(
  "nft -f -",
  `table ip published {
 chain prerouting {
  type nat hook prerouting priority -100;
  iifname "port2" ip daddr 10.10.20.1 tcp dport 4100 dnat to 172.22.0.2:4100
 }
}
`,
);
run("ip -n room3 link add link client3 name tv type vlan id 30");
run("ip -n room3 addr add 10.10.30.20/24 dev tv");
run("ip -n room3 link set tv up");
run("ip -n room3 route add default via 10.10.30.1");
const child = (cmd, ...args) => {
  const proc = spawn(cmd, args, { stdio: ["ignore", "inherit", "inherit"] });
  proc.on("exit", (code) => {
    if (!existsSync("/tmp/finish")) {
      console.error("Unexpected exit", cmd, args, code);
      process.exit(1);
    }
  });
};
const result = (name) => (existsSync("/tmp/" + name) ? JSON.parse(read("/tmp/" + name)) : null);
const counts = () =>
  Object.fromEntries(["wifi", "vpn", "guest", "tv", "receiver"].map((k) => [k, result(k)]));
const cpu = () => {
  const v = read("/proc/stat").split("\n")[0].split(/\s+/).slice(1, 9).map(Number);
  return [v.reduce((a, b) => a + b), v[3] + v[4]];
};
child("ip", "netns", "exec", "proxy", "node", "traffic.cjs", "edge");
await until(() => result("ready"));
child("ip", "netns", "exec", "room3", "node", "traffic.cjs", "receiver");
child("ip", "netns", "exec", "room2", "node", "traffic.cjs", "guest");
child("ip", "netns", "exec", "room2", "node", "flows.mjs", "wifi");
child("ip", "netns", "exec", "room4", "node", "flows.mjs", "vpn");
await until(
  () =>
    result("wifi")?.min > 0 &&
    result("vpn")?.min > 0 &&
    result("guest")?.calls > 3 &&
    result("tv")?.segments >= 4 &&
    result("receiver")?.seconds >= 4,
);
const handshake = run("wg show wg-hotel latest-handshakes");
log("active", JSON.stringify(counts()));
const before = cpu();
for (let i = 0; i < 2; i++) child("sha256sum", "/dev/zero");
const cycle = async (label, cmd, target) => {
  const start = performance.now();
  run(cmd);
  await until(() => active(target), 30);
  const moved = performance.now();
  // Check all original sockets, even the slowest. The minimum across the
  // group must exceed the fastest socket's count taken after failover.
  const prev = counts();
  log(label, target, "monitor ms", Math.round(moved - start));
  try {
    await until(() => {
      const now = counts();
      return (
        now.wifi.min > prev.wifi.max &&
        now.vpn.min > prev.vpn.max &&
        now.guest.calls > prev.guest.calls &&
        now.guest.echoes > prev.guest.echoes &&
        now.tv.segments > prev.tv.segments &&
        now.receiver.seconds > prev.receiver.seconds
      );
    }, 10);
  } catch (e) {
    log("stuck", JSON.stringify(prev), JSON.stringify(counts()));
    throw e;
  }
  assert.equal(active(target), true);
  log("all original flows advanced", Math.round(performance.now() - start), JSON.stringify(counts()));
};
for (let i = 0; i < 4; i++) {
  const silent = i % 2 === 0;
  await cycle(
    "cut " + i,
    silent ? "tc qdisc add dev port1 root netem loss 100%" : "ip link set cable down",
    "port6",
  );
  await sleep(1500);
  await cycle("return " + i, silent ? "tc qdisc del dev port1 root" : "ip link set cable up", "port1");
}
const after = cpu(),
  busy = Math.round(100 * (1 - (after[1] - before[1]) / (after[0] - before[0])));
const final = counts();
log(
  "CPU %",
  busy,
  "final",
  JSON.stringify(final),
  "same handshake",
  run("wg show wg-hotel latest-handshakes") === handshake,
);
assert.ok(busy >= 85);
assert.equal(final.wifi.connections, 256);
assert.equal(final.vpn.connections, 64);
assert.ok(final.tv.paths.peer > 0 && final.tv.paths.backup > 0);
assert.equal(final.tv.stalls, 0);
assert.ok(final.receiver.minBuffer > 0);
writeFileSync("/tmp/finish", "1");
await until(() => result("isolation"));
log("portal isolation and wrong-room denial verified");
process.exit(0);

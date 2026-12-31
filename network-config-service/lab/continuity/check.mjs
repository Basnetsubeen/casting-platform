import assert from "node:assert/strict";
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { run, log, until, state, change, addr, curl, tcp } from "./clients.mjs";
const relay = process.env.CONTINUITY_RELAY === "1";
const paired = process.env.RELAY_PAIR === "1";
const third = process.env.THIRD_WAN === "1";
const allReady = () => {
  const pair = state().relay;
  return pair?.ready && pair.paths.every(p => p.healthy) && pair;
};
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
if (third) {
  const {key} = JSON.parse(run(curl + "/run/network-config-service/network-config.sock -H Content-Type:application/json -d @- http://localhost/line-key",JSON.stringify({secret:"lab-only"})));
  c.ports[4] = {mode:"ACCESS",vlanIds:[],portId:"port5",interfaceName:"pppoe5",role:"WAN",name:"Third ISP",
    pppoe:{user:"labhotel", key, dns:["9.9.9.9"]},
    uplink:{target:"203.0.113.9",port:9400,tier:3,weight:1,maxMs:200}};
}
Object.assign(c.ports[3], { role: third ? "CORPORATE" : "LAN", subnet: "10.45.0.0/24" });
c.nat = [{ name: "Transit", from: "port2", wan: "routed", address: "203.0.113.77" }];
c.ports[2].tags[0].internet = true;
c.nat.push({ ...c.nat[0], from: "vlan30", name: "Cast receivers" });
if (relay) {
  for (const n of c.nat) Object.assign(n, {wan: "relay", address: "10.254.246.2"});
}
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
if (relay) assert.throws(() => change(init, "apply", c), /409/);
const first = structuredClone(c);
if (relay) {
  delete first.nat;
  delete first.vpn;
}
const trial = change(init, "apply", first);
const active = (id) => state().uplinks.links.find((x) => x.active)?.id === id;
await until(() => active("port1") && state().uplinks.links.every((l) => l.healthy));
change(trial, "confirm");
log("gateway confirmed");
if (relay) {
  run("systemctl start aurora-continuity");
  const policy = () => run("ip -4 rule show").includes("lookup 12250");
  await until(policy);
  run("ip -4 rule del priority 12250 protocol 242");
  await until(() => run("ip -4 rule show").includes("12250:"));
  log("relay policy restored");
  if (paired) await until(allReady);
  else await until(() => ["au-path1","au-path2","au-relay"].every(dev => Number(run("wg show " + dev + " latest-handshakes").split("\t").pop()) > 0));
  const enable = change(state(), "apply", c);
  await until(() => active("port1") && state().uplinks.links.every(l => l.healthy));
  change(enable, "confirm");
  await until(() => run("ip -4 rule show").includes("12250:"));
  log("relay commissioned");
}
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
await until(() => {
  tcp("room2", "203.0.113.9", 9700, true);
  return true;
}, 20);
await until(() => {
  tcp("room4", "172.19.0.1", 9700, true);
  return true;
}, 16);
log("guest and VPN connected");
if (relay) {
  // Compare the same 8 MiB in each direction including transport headers,
  // retransmits and health traffic. Counters are IP bytes on both uplinks.
  run("nft -f -", `table ip overhead {
    chain outbound { type filter hook postrouting priority 120; oifname { "port1", "port6", "pppoe5" } udp dport { 51901, 51902, 51906 } counter; }
    chain inbound { type filter hook prerouting priority -200; iifname { "port1", "port6", "pppoe5" } udp sport { 51901, 51902, 51906 } counter; }
  }\n`);
  run("ip netns exec room2 python3 -", `
import socket, threading
s = socket.create_connection(("203.0.113.9",9700), 10)
payload = bytes(range(256))*32768
sender = threading.Thread(target=s.sendall,args=(payload,))
sender.start()
assert s.makefile('rb').read(len(payload)) == payload
sender.join()
s.close()
`);
  const wire = [...run("nft list table ip overhead").matchAll(/bytes (\d+)/g)].map(m => +m[1]);
  assert.equal(wire.length, 2);
  assert.ok(wire.every(n => n >= 8388608));
  if (paired) assert.ok(wire[0]+wire[1] < 16777216 * 1.30, "Encrypted wire budget");
  log("wire IP bytes", wire, "total", wire[0]+wire[1], "payload", 16777216);
  run("nft delete table ip overhead");
}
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
      console.error("Unexpected exit", cmd, args, code, JSON.stringify(counts()));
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
  if (label === "relay upstream loss") {
    const pair = await until(allReady);
    const lost = pair.paths[pair.active].relay;
    run("python3 -", `import socket
s=socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
s.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, b"port1")
s.sendto(b"${lost}", ("203.0.113.65",9451))`);
    await until(() => {
      const r = state().relay;
      return r?.ready && r.paths[r.active].relay !== lost && r.paths.filter(p => p.relay === lost).every(p => p.upstreamDown);
    }, 3);
    assert.ok(state().uplinks.links.every(l => l.healthy));
  } else run(cmd);
  if (label.startsWith("poweroff ")) {
    log(label);
    const old = label.endsWith("alpha") ? 1 : 2;
    await until(() => {
      const pair = state().relay;
      return pair?.ready && pair.paths[pair.active].relay !== old &&
        pair.paths.filter(p => p.relay === old).every(p => !p.healthy);
    }, 6);
  }
  if (relay) log("fault", label, Date.now());
  if (paired && (label.startsWith("cut ") || label === "backup loss")) {
    await until(() => {
      const pair = state().relay;
      return pair?.ready && pair.paths[pair.active].line === target;
    }, 5);
  }
  await until(() => active(target), 30);
  const moved = performance.now();
  // Check all original sockets, even the slowest. The minimum across the
  // group must exceed the fastest socket's count taken after failover.
  const prev = counts();
  if (relay) log("reverse drops", run("nstat -az TcpExtIPReversePathFilter IpOutNoRoutes IpInDiscards UdpRcvbufErrors").replace(/\s+/g, " "));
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
if (paired) {
  for (let i = 0; i < 2; i++) {
    const pair = await until(allReady);
    const current = pair.paths[pair.active].relay;
    await cycle(current === 1 ? "poweroff alpha" : "poweroff beta", "true", "port1");
    const restored = await until(allReady, 45);
    assert.notEqual(restored.paths[restored.active].relay, current);
    log("relay recovered", JSON.stringify(restored));
  }
  await cycle("relay upstream loss", "", "port1");
  await until(allReady);
}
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
if (relay) {
  // Remove the secondary ISP too. The preferred route is already port1.
  await cycle("backup loss", "tc qdisc add dev port6 root netem loss 100%", "port1");
  if (third) {
    assert.equal(state().relay.paths.length, 6);
    await cycle("third ISP", "tc qdisc add dev port1 root netem loss 100%", "port5");
    await until(()=>{const r=state().relay;return r?.ready && r.paths[r.active].line==="pppoe5"});
    assert.equal(run("ip -4 -o addr show dev pppoe5").includes("198.51.101.2"),true);
    log("PPPoE carried all sessions during dual ISP loss");
    await cycle("primary restored", "tc qdisc del dev port1 root", "port1");
  }
  await sleep(2200);
  await cycle("backup return", "tc qdisc del dev port6 root", "port1");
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
if (relay) {
  assert.equal(final.tv.paths.relay, final.tv.segments);
  assert.ok(final.guest.slowest < 1000 && final.guest.maxGap < 1000);
  assert.ok(final.receiver.gap < 2000);
  assert.ok(final.wifi.maxGap < 1000 && final.vpn.maxGap < 1000, "Sub-second flow continuity");
  assert.equal(final.tv.retries, 0);
  assert.equal(run("wg show wg-hotel latest-handshakes"), handshake);
  log("encrypted paths", run("wg show all transfer").replace(/\S{40,}/g, "peer"));
} else assert.ok(final.tv.paths.peer > 0 && final.tv.paths.backup > 0);
assert.equal(final.tv.stalls, 0);
assert.ok(final.receiver.minBuffer > 0);
writeFileSync("/tmp/finish", "1");
await until(() => result("isolation"));
log("portal isolation and wrong-room denial verified");
if (relay) {
  const udp = result("datagrams");
  log("UDP echo", JSON.stringify(udp));
  if (paired) assert.ok(udp.sent > 1000 && udp.received >= 0.97 * udp.sent && udp.maxGap < 500);
  else assert.ok(udp.sent > 1000 && udp.received >= 0.999 * udp.sent && udp.maxGap < 500);
  if (paired) {
    run("nft -f -", `table ip disconnect {
      chain output { type filter hook output priority -50; udp dport { 51901, 51902, 51906 } drop; }
      chain leak { type filter hook postrouting priority 120; iifname "port2" oifname { "port1", "port6", "pppoe5" } ip daddr 203.0.113.9 tcp dport 9400 counter; }
    }\n`);
    await until(() => {
      const r = state().relay;
      return r && r.active === null && !r.ready && r.paths.every(p => !p.healthy);
    });
    run("ip netns exec room2 python3 -", `
import socket, errno
with socket.socket() as s:
    s.settimeout(2)
    error = s.connect_ex(("203.0.113.9", 9400))
    assert error in (errno.EHOSTUNREACH, errno.ETIMEDOUT, errno.EAGAIN), error
`);
    assert.match(run("nft list chain ip disconnect leak"), /counter packets 0 bytes 0/);
    run("nft delete table ip disconnect");
    await until(allReady);
    tcp("room2", "203.0.113.9", 9400, true);
    log("both relays unreachable, direct fallback blocked, service restored");
  }
  // Removing the relay must never fall through to direct NAT.
  run("systemctl stop aurora-continuity");
  assert.ok(!run("ip -4 rule show").includes("lookup 12250"));
  assert.ok(!existsSync("/sys/class/net/au-relay"));
  tcp("room2", "203.0.113.9", 9400, false);
  log("relay stopped and direct fallback blocked");
}
process.exit(0);

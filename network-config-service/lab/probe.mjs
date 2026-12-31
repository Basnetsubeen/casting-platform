import { changeRoutes, reportRoutes, routingAction } from "../../backend/src/fleet/routing.ts";
import { simulatePolicy } from "../dist/route-simulation.js";
import { firstBootPlan, Gateway } from "../dist/gateway.js";
import { DEFAULT_ZONE_CONFIG as zones } from "../dist/types.js";
import { applyPortsConfig, SystemCommandRunner } from "../dist/apply.js";
import { execSync } from "node:child_process";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
const run = (cmd) => execSync(cmd, { encoding: "utf8", timeout: 9000 }).trim();
const paths = {
  portsConfigPath: "/tmp/ports.json",
  networkdDir: "/etc/systemd/network",
  nftablesConfPath: "/tmp/appliance.nft",
};
const base = firstBootPlan(
  [1, 2, 3, 4, 5, 6].map((n) => "port" + n),
  zones,
);
Object.assign(base.ports[3], { role: "LAN", subnet: "10.20.0.0/24", dhcp: false });
base.ports[0].staticWan = { address: "192.0.2.1/24", gateway: "192.0.2.2", dns: ["192.0.2.2"] };
base.mappings = [
  { name: "Host", wan: "port1", address: "192.0.2.4", to: "10.10.40.3", tcp: ["8091"], sources: ["192.0.2.2"] },
];
base.nat = [{ name: "Staff", from: "port5", wan: "port1", address: "192.0.2.3" }];
base.forwards = [
  { name: "Web", protocol: "tcp", port: 8088, to: "10.10.40.2", toPort: 8089, sources: ["192.0.2.2"] },
];
const runner = new SystemCommandRunner();
const invoke = runner.run.bind(runner);
runner.run = async (cmd, args, timeoutMs) => {
  try {
    return await invoke(cmd, args, timeoutMs);
  } catch (error) {
    if (!["vtysh", "systemctl"].includes(cmd) || args[0] === "start")
      console.log("LAB command failed", cmd, args, error.message);
    throw error;
  }
};
await applyPortsConfig(base, zones, runner, paths, "firewall");
const options = { loopGuard: run("cat mode") === "loop", simulation: false, guestPath: "/tmp/guest.json", timeoutMs: 120000 };
const gw = new Gateway(paths, zones, runner, options);
process.env.FLEET_ROUTING_ENABLED = "1";
const send = async (cmd) => {
  const result = cmd ? await gw.run(JSON.parse(JSON.stringify(cmd))) : { status: 200, body: await gw.state() };
  if (result.status !== 200) console.error("LAB rejected", result.status, result.body?.error);
  return result;
};
const change = async (action, plan) => {
  const s = await gw.state();
  const report = reportRoutes(s);
  const change = plan
    ? { action, settings: reportRoutes({ ...s, config: plan }).settings }
    : { action, changeId: report.pending.id };
  const rollout = "7defba1c-1783-46a8-bb3d-d1651f1f127a";
  const res = await changeRoutes(
    routingAction.parse({ kind: "routing", rollout, base: report.base, change }),
    "pilot",
    send,
  );
  if (res.state !== "completed")
    console.log("LAB task failure", res.outcome, run("vtysh -c 'show running-config' || true"));
  assert.equal(res.state, "completed", res.outcome);
};
const mode = run("cat mode");
if (mode === "wan") {
  const { exercise } = await import("./wan.mjs");
  await exercise(base, zones, run, runner);
  console.log("LAB PASS");
  process.exit(0);
}
if (mode === "firewall") {
  const { benchmark } = await import("./firewall.mjs");
  await benchmark(base, zones, run);
  console.log("LAB PASS");
  process.exit(0);
}
if (mode === "loop") {
  const { exercise } = await import("./loop.mjs");
  await exercise(gw, base, paths, zones, runner, options, run);
  console.log("LAB PASS");
  await sleep(250);
  process.exit(0);
}
if (mode === "clock") {
  const expectClock = async (value, attempts) => {
    for (let i = 0; i < attempts; i++) {
      await gw.monitor();
      await sleep(1000);
      if ((await gw.state()).timeSynchronized === value) {
        console.log("LAB clock synchronized", value);
        return;
      }
    }
    console.log(run("journalctl -u systemd-timesyncd -n 12 --no-pager"));
    throw Error("Missing clock transition to " + value);
  };
  await expectClock("no", 4);
  run("systemctl start systemd-timesyncd");
  await expectClock("yes", 65);
  const journal = run("journalctl --no-pager -u systemd-timesyncd -n 16");
  console.log(journal);
  assert.match(journal, /(?:[Ss]ynchroniz|[Cc]ontact)[^\n]*192\.0\.2\.2/);
  gw.close();
  console.log("LAB PASS");
  await sleep(250);
  process.exit(0);
}
const loaded = mode === "adaptive" || mode === "rapid" || mode === "loaded";
const revised = { ...base, forwards: [{ ...base.forwards[0], port: 8087 }] };
if (!loaded) {
  run(
    "ip netns exec inside nc -l -w 5 8089 >/tmp/in & sleep .45; echo TEST | ip netns exec outside nc -N -w 2 192.0.2.1 8088; wait",
  );
  assert.equal(run("cat /tmp/in"), "TEST");
  assert.match(
    run(
      "ip netns exec outside nc -lnv -w 5 8090 >/tmp/out 2>&1 & sleep .45; echo TEST | ip netns exec inside nc -N -w 2 192.0.2.2 8090; wait; cat /tmp/out",
    ),
    /192\.0\.2\.3/,
  );
  run("ip -n inside addr add 10.10.40.3/24 dev ve");
  run(
    "ip netns exec inside nc -l -w 5 10.10.40.3 8091 >/tmp/mapped & sleep .5; echo MAPPED | ip netns exec outside nc -N -w 2 192.0.2.4 8091; wait",
  );
  assert.equal(run("cat /tmp/mapped"), "MAPPED");
  assert.match(
    run(
      "ip netns exec outside nc -lnv -w 5 8092 >/tmp/back 2>&1 & sleep .5; echo TEST | ip netns exec inside nc -s 10.10.40.3 -N -w 2 192.0.2.2 8092; wait; cat /tmp/back",
    ),
    /192\.0\.2\.4/,
  );
  console.log("LAB SNAT DNAT and two-way one-to-one mapping passed");

  await change("apply", revised);
  run(
    "ip netns exec inside nc -l -w 5 8089 >/tmp/new & sleep .4; echo NEW | ip netns exec outside nc -N -w 2 192.0.2.1 8087; wait",
  );
  assert.equal(run("cat /tmp/new"), "NEW");
  await change("revert");
  assert.equal((await gw.state()).config.forwards[0].port, 8088);
  console.log("LAB central DNAT trial and manual rollback passed");
}
const peers = ["peer", "backup"].map((role, i) => ({
  endpoint: "10.20.0." + (i + 2),
  publicKey: run("cat " + role + ".publicKey"),
}));
const adaptive = mode === "adaptive" || mode === "bfd-adaptive";
const bfd = adaptive || loaded || mode === "bfd" || mode === "bfd-rapid";
const concurrent = bfd || run("cat mode") === "concurrent";
const extra = [
  { protocol: "ospf", area: "0.0.0.0", slots: [2], imports: ["172.22.0.0/24", "172.23.0.0/24"] },
  { protocol: "rip", slots: [2], imports: ["172.24.0.0/24"] },
  { protocol: "eigrp", local: 90, slots: [2], imports: ["172.25.0.0/24"] },
];
if (run("cat mode") === "interior") {
  const [ospf, rip, eigrp] = extra;
  async function checkInterior(destination) {
    for (let i = 0; i < 35; i++) {
      const state = await gw.state();
      if (state.routing === "learned") {
        assert.equal(state.routingPeers.length, 3);
        assert.ok(state.routingPeers.every((n) => n.authenticated && n.established));
        for (const n of destination === "ospf" ? [24, 25, 27] : [22, 23, 25, 28])
          run("ping -c1 -W2 172." + n + ".0.1");
        console.log("LAB interior sessions ready, traffic verified with target", destination);
        return;
      }
      await sleep(500);
    }
    throw Error("Interior routing did not converge for " + destination);
  }
  for (const [target, source, octet] of [
    [ospf, rip, 27],
    [rip, ospf, 28],
  ]) {
    if (target === rip) options.timeoutMs = 45000;
    const dynamic = {
      ...target,
      slots: [1],
      imports: ["172." + octet + ".0.0/24"],
      link: "port4",
      peer: peers[0].endpoint,
      peers,
      fast: true,
      additional: [source, eigrp],
      redistribute: [source, eigrp].map((row) => ({
        from: row.protocol,
        to: target.protocol,
        prefixes: [row.imports[0]],
      })),
    };
    console.log("LAB starting", source.protocol, "and EIGRP into", target.protocol);
    await change("apply", { ...base, dynamic });
    await checkInterior(target.protocol);
    await sleep(11500);
    if (target === ospf) await change("confirm");
  }
  const pending = (await gw.state()).pending;
  if (pending) await sleep(Math.max(0, pending.deadline - Date.now() + 500));
  await gw.recover();
  const restored = await gw.state();
  assert.equal(restored.pending, null);
  assert.equal(restored.config.dynamic.protocol, "ospf");
  await checkInterior("ospf");
  console.log("LAB expired trial restored the confirmed three-protocol policy");
  gw.close();
  console.log("LAB PASS");
  await sleep(250);
  process.exit(0);
}
const secure = {
  ...base,
  dynamic: {
    ...(concurrent ? { fast: true, additional: extra } : {}),
    ...(bfd ? { bfd: true } : {}),
    ...(adaptive ? { bfdAdaptive: true } : {}),
    ...(adaptive || mode === "rapid" || mode === "bfd-rapid" ? { bfdIntervalMs: 100 } : {}),
    protocol: "bgp",
    peer: peers[0].endpoint,
    peers,
    local: 64512,
    remote: 64513,
    link: "port4",
    imports: ["172.20.0.0/24"],
    exports: [],
  },
};
async function waitFor(dev, healthy = true) {
  const started = Date.now();
  for (let attempt = 0; attempt < 60; attempt++) {
    if (
      run("ip route show exact 172.20.0.0/24").includes(dev) &&
      (!healthy || (await gw.state()).routing === "learned")
    ) {
      run("ping -c1 -W2 172.20.0.1");
      console.log("LAB traffic via", dev, Date.now() - started, "ms");
      return;
    }
    await sleep(250);
  }
  console.log(
    run(
      "wg show all latest-handshakes; ip route; vtysh -c 'show bgp ipv4 unicast summary json'; vtysh -c 'show bgp ipv4 unicast' || true",
    ),
  );
  console.log("LAB debug", JSON.stringify((await gw.state()).routingPeers));
  console.log(run("vtysh -c 'show running-config' || true"));
  throw Error("Missing " + dev);
}
async function verifyAll(count) {
  const state = await gw.state();
  assert.match(run("vtysh -c 'show ip rip status'"), /Timeout after 20 seconds/);
  console.log("LAB active sessions", JSON.stringify(state.routingPeers));
  assert.equal(state.routingPeers.length, count);
  assert.ok(state.routingPeers.every((n) => n.established && n.authenticated));
  for (const n of [20, 22, 23, 24, 25]) run("ping -c1 -W2 172." + n + ".0.1");
  assert.equal(run("ip route show exact 172.21.0.0/24"), "");
  console.log("LAB all four protocols carrying traffic, denied prefix absent");
}
const advertised = () => run("vtysh -c 'show bgp ipv4 unicast neighbors 10.254.250.2 advertised-routes'");
console.log("LAB starting dual secure BGP", concurrent ? "with OSPF, RIP and EIGRP" : "");
await change("apply", secure);
if (concurrent) {
  if (bfd) await sleep(4500);
  const active = run("vtysh -c 'show running-config'");
  assert.match(active, /timers basic 5 20 15/);
  console.log(
    "LAB active timers",
    active
      .split("\n")
      .filter((line) => /interval|timers|hold-time/.test(line))
      .join(", "),
  );
  assert.match(active, /ip ospf dead-interval 4/);
  assert.match(active, /timers 1 3/);
}
assert.equal(reportRoutes(await gw.state()).pending.rollout, "7defba1c-1783-46a8-bb3d-d1651f1f127a");
await waitFor("aur-r1");
if (concurrent) {
  await verifyAll(5);
  assert.doesNotMatch(advertised(), /172\.2[2-5]\./);
}
await change("confirm");
assert.equal(run("ip route show exact 172.21.0.0/24"), "");
// virtio enumeration can reverse the two NICs. Cut the cable with the primary MAC.
const cable = run("bridge fdb show br port4 | awk '/52:54:00:00:01:01/ {print $3;exit}'");
assert.match(cable, /^eth[01]$/);
if (loaded) {
  const { stress } = await import("./stress.mjs");
  await stress({ run, cable, gw, interval: secure.dynamic.bfdIntervalMs ?? 200 });
  await verifyAll(5);
  gw.close();
  console.log("LAB PASS");
  await sleep(250);
  process.exit(0);
}
run("ip link set " + cable + " down");
await waitFor("aur-r2", false);
assert.equal((await gw.state()).routing, "waiting");
run("ip link set " + cable + " up");
await waitFor("aur-r1");
console.log("LAB authenticated primary failure, backup forwarding and failback passed");
if (bfd) {
  const check = (profile, protocol, prefix, failed) =>
    simulatePolicy(base, profile, { protocol, prefix, failed }).simulation.scenario;
  const result = check(secure.dynamic, "bgp", "172.20.0.0/24", [1]);
  assert.equal(result.preferred, 2);
  assert.deepEqual(check(secure.dynamic, "bgp", "172.21.0.0/24", []).paths, []);
  assert.equal(check(secure.dynamic, "bgp", "172.20.0.0/24", [1, 2]).unreachable.length, 5);
  console.log("LAB policy predicted alternate, denied prefix and five unavailable networks");
  for (let n = 0; n < 2; n++) {
    run("ip link set " + cable + " down");
    await waitFor("aur-r2", false);
    const s = await gw.state();
    console.log("LAB BFD during outage", JSON.stringify(s.routingPeers));
    assert.equal(s.routingPeers[0].bfd, "down");
    assert.equal(s.routingPeers[1].bfd, "up");
    run("ip link set " + cable + " up");
    await waitFor("aur-r1");
  }
  await gw.monitor();
  await gw.monitor();
  const s = await gw.state();
  console.log("LAB route watch", JSON.stringify(s.routingWatch));
  assert.ok(s.routingWatch.online);
  assert.equal(s.routingWatch.alerts[0].prefix, "172.20.0.0/24");
  assert.equal(s.history.filter((n) => n.event === "Route instability detected").length, 1);
  assert.equal(reportRoutes(s).routingWatch.total, 1);
  await verifyAll(5);
  const separate = {
    ...secure.dynamic,
    slots: [1],
    redistribute: [{ from: "ospf", to: "bgp", prefixes: ["172.22.0.0/24"] }],
  };
  const exported = check(separate, "ospf", "172.22.0.0/24", []);
  assert.deepEqual(exported.destinations.find((d) => d.protocol === "bgp").peers, [1]);
  assert.deepEqual(check(separate, "ospf", "172.23.0.0/24", []).destinations[0].peers, []);
  await change("apply", { ...secure, dynamic: separate });
  if (adaptive) {
    run("tc qdisc replace dev " + cable + " root netem delay 95ms");
    for (let i = 0; i < 12; i++) {
      await gw.monitor();
      await sleep(1000);
    }
    run("tc qdisc del dev " + cable + " root");
    assert.ok((await gw.state()).pending);
    assert.ok(!(await gw.state()).history.some((row) => row.event.startsWith("BFD timer")));
    console.log("LAB adaptive timers frozen during unconfirmed impaired trial");
  } else await sleep(12000);
  const bfdPeers = JSON.parse(run("vtysh -c 'show bfd peers json'"));
  const expected = secure.dynamic.bfdIntervalMs ?? 200;
  assert.equal(bfdPeers.length, 2);
  assert.ok(
    bfdPeers.every(
      (n) => n.status === "up" && n["remote-transmit-interval"] === expected && n["receive-interval"] === expected,
    ),
  );
  console.log("LAB independent BFD sessions negotiated", expected, "ms");
  await waitFor("aur-r1");
  await verifyAll(4);
  assert.match(advertised(), /172\.22\.0\.0\/24/);
  assert.doesNotMatch(advertised(), /172\.23\./);
  console.log("LAB independent OSPF session up and live exports match simulation");
  const other = cable === "eth1" ? "eth0" : "eth1";
  run("ip link set " + other + " down");
  const lostAt = Date.now();
  while (run("ip route show exact 172.22.0.0/24") && Date.now() - lostAt < 9000) await sleep(75);
  assert.equal(run("ip route show exact 172.22.0.0/24"), "");
  console.log("LAB OSPF withdrawal", Date.now() - lostAt, "ms");
  run("ping -c1 -W2 172.20.0.1");
  assert.equal((await gw.state()).routing, "waiting");
  while (/172\.22\./.test(advertised()) && Date.now() - lostAt < 5000) await sleep(75);
  assert.doesNotMatch(advertised(), /172\.22\./);
  run("ip link set " + other + " up");
  await waitFor("aur-r1");
  await verifyAll(4);
  console.log("LAB interior cable loss withdrew OSPF exports, BGP path survived, sessions recovered");
  await change("revert");
  await waitFor("aur-r1");
  await verifyAll(5);
  if (adaptive) {
    const reverted = await gw.state();
    assert.equal(reverted.config.dynamic.bfdAdaptive, true);
    assert.equal(reverted.config.dynamic.bfdIntervalMs, 100);
    assert.equal(reverted.pending, null);
    assert.ok(reverted.routingPeers.filter((row) => row.bfd).every((row) => row.bfdDetectMs === 300));
    console.log("LAB confirmed adaptive policy and rapid timers restored");
  }
  assert.equal((await gw.state()).routingWatch.total, 0);
  console.log("LAB reverted authenticated sessions, no stale alarms");
  console.log("LAB PASS");
  await sleep(200);
  process.exit(0);
}
if (concurrent) {
  const exchange = {
    ...secure,
    dynamic: {
      ...secure.dynamic,
      slots: [1],
      redistribute: [
        { from: "ospf", to: "bgp", prefixes: ["172.22.0.0/24"] },
        { from: "rip", to: "bgp", prefixes: ["172.24.0.0/24"] },
        { from: "eigrp", to: "bgp", prefixes: ["172.25.0.0/24"] },
      ],
    },
  };
  console.log("LAB starting filtered redistribution");
  await change("apply", exchange);
  await waitFor("aur-r1");
  await verifyAll(4);
  await sleep(5000);
  const out = advertised();
  console.log("LAB export", out);
  for (const n of [22, 24, 25]) assert.ok(out.includes("172." + n + ".0.0/24"));
  assert.doesNotMatch(out, /172\.23\.|172\.21\.|0\.0\.0\.0\/0/);
  console.log("LAB exact redistribution passed");
  await change("revert");
  await waitFor("aur-r1");
  await verifyAll(5);
  assert.doesNotMatch(advertised(), /172\.2[2-5]\./);
  console.log("LAB rollback restored five sessions and withdrew exports");
  const reverse = {
    ...secure,
    dynamic: {
      ...secure.dynamic,
      slots: [1],
      imports: ["172.20.0.0/24", "172.26.0.0/24"],
      redistribute: ["ospf", "rip"].map((to) => ({ from: "bgp", to, prefixes: ["172.26.0.0/24"] })),
    },
  };
  console.log("LAB starting BGP into OSPF and RIP");
  await change("apply", reverse);
  await waitFor("aur-r1");
  await verifyAll(4);
  run("ping -c1 -W2 172.26.0.1");
  await sleep(10500);
  console.log(run("vtysh -c 'show ip ospf database external' -c 'show ip rip'"));
  await change("revert");
  await waitFor("aur-r1");
  await verifyAll(5);
  assert.equal(run("ip route show exact 172.26.0.0/24"), "");
  console.log("LAB reverse policy reverted and extra import withdrawn");
  gw.close();
  console.log("LAB PASS");
  await sleep(250);
  process.exit(0);
}
options.timeoutMs = 18000;
await change("apply", {
  ...revised,
  dynamic: { ...secure.dynamic, peers: [peers[0], { ...peers[1], publicKey: run("cat unknown.publicKey") }] },
});
await sleep(6500);
assert.match(run("wg show aur-r2 latest-handshakes"), /\s0$/);
await assert.rejects(change("confirm"), /Waiting for a learned route/);
await sleep(12000);
await gw.recover();
assert.equal((await gw.state()).config.forwards[0].port, 8088);
options.timeoutMs = 120000;
await waitFor("aur-r1");
console.log("LAB wrong backup key refused, timed rollback restored both peers and NAT");
await change("apply", base);
await change("confirm");
assert.equal(run("wg show interfaces"), "");
let failures = 0;
for (const fields of [
  { protocol: "bgp", local: 64512, remote: 64513, exports: [] },
  { protocol: "ospf", area: "0.0.0.0" },
  { protocol: "rip" },
  { protocol: "eigrp", local: 90 },
]) {
  const dynamic = {
    ...(run("cat mode") === "authenticated" ? { peers } : {}),
    link: "port4",
    peer: "10.20.0.2",
    imports: ["172.20.0.0/24"],
    ...fields,
  };
  console.log("LAB starting", fields.protocol, dynamic.peers ? "authenticated" : "legacy");
  try {
    await change("apply", { ...base, dynamic });
    for (let i = 0; i < 44 && (await gw.state()).routing !== "learned"; i++) await sleep(1000);
    console.log("LAB routes", run("ip -j route"));
    if (dynamic.peers) console.log("LAB peer checks", JSON.stringify((await gw.state()).routingPeers));
    assert.equal((await gw.state()).routing, "learned");
    assert.equal(run("ip route show exact 172.21.0.0/24"), "");
    run("ping -c1 -W2 172.20.0.1");
    if (dynamic.peers) {
      const details = (await gw.state()).routingPeers;
      assert.equal(details.length, 2);
      assert.ok(details.every((p) => p.authenticated && p.established));
      assert.ok(details.some((p) => p.active));
      const commands = {
        bgp: "show bgp ipv4 unicast summary",
        ospf: "show ip ospf neighbor",
        rip: "show ip rip status",
        eigrp: "show ip eigrp neighbors",
      };
      console.log("LAB neighbors", run("vtysh -c '" + commands[fields.protocol] + "' || true"));
    }
    await change("confirm");
    console.log("LAB learned and confirmed", fields.protocol);
  } catch (e) {
    console.log("LAB failed", fields.protocol, e.message);
    run("journalctl -u 'aurora-route@*' --no-pager -n 25; vtysh -c 'show running-config' || true")
      .split("\n")
      .forEach((line) => console.log(line));
    failures++;
    if ((await gw.state()).pending) await change("revert");
  }
}
if ((await gw.state()).config.dynamic) {
  await change("apply", base);
  await change("confirm");
}
assert.equal(run("ip route show exact 172.20.0.0/24"), "");
assert.equal(failures, 0);
options.timeoutMs = 5000;
await change("apply", {
  ...revised,
  dynamic: {
    protocol: "bgp",
    link: "port4",
    peer: "10.20.0.99",
    local: 64512,
    remote: 64513,
    exports: [],
    imports: ["172.20.0.0/24"],
  },
});
await assert.rejects(change("confirm"), /Waiting for a learned route/);
await sleep(5100);
await gw.recover();
const recovered = await gw.state();
assert.equal(recovered.config.dynamic, undefined);
assert.equal(recovered.pending, null);
assert.equal(recovered.config.forwards[0].port, 8088);
run(
  "ip netns exec inside nc -l -w 5 8089 >/tmp/rollback & sleep .4; echo RESTORED | ip netns exec outside nc -N -w 2 192.0.2.1 8088; wait",
);
assert.equal(run("cat /tmp/rollback"), "RESTORED");
console.log("LAB missing peer refused, timed rollback restored forwarding");
gw.close();
console.log("LAB PASS");

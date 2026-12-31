// Disposable router VM only. Compare the same plan, payload and trial durations across builds.
import { provisionCapacity, connectionCapacity } from "../dist/capacity.js";
import { checkPlan } from "../dist/plan.js";
import { generateNftablesRuleset } from "../dist/generators/nftables.js";
import { existsSync, writeFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";

export async function benchmark(plan, zones, run) {
  const trunk = plan.ports.find(p => p.role === "VLAN_TRUNK");
  for (let n = 0; n < 48; n++) {
    trunk.tags.push({ id:200+n, service:"GUEST", subnet:"10.80."+n+".0/24", internet:true });
    trunk.vlanIds.push(200+n);
  }
  plan.rules = Array.from({length:128}, (_, n) => ({
    from:"port2", to:"port1", protocol:"udp", port:12000+n, action:"drop",
  }));
  assert.deepEqual(checkPlan(plan), []);
  const rules = generateNftablesRuleset(plan, zones);
  writeFileSync("/tmp/scale.nft", rules);
  const before = performance.now();
  run("nft -f /tmp/scale.nft");
  console.log("LAB firewall bytes", rules.length, "install ms", Math.round(performance.now()-before));
  // Make sure the fixture can actually route traffic from both guest segments.
  for (const [zone, other] of [["guest","10.80.0.2"],["conference","10.10.20.2"]]) {
    run("ip netns exec "+zone+" ping -c 1 -W 1 192.0.2.2");
    assert.throws(() => run("ip netns exec "+zone+" ping -c 1 -W 1 "+other));
  }
  run("ip netns exec guest node forward.mjs denied");
  assert.match(run('nft -n list chain inet hotelgw forward | grep "policy 127"'), /counter packets [1-9]\d* bytes \d+ drop comment "policy 127"/);
  console.log("LAB two guest paths passed, cross-zone blocked, last deny counted");
  // A wrongly addressed guest must not reach the WAN, even with an
  // address that is valid on the neighbouring segment.
  run("ip -n guest addr add 10.80.0.22/32 dev ve");
  assert.throws(() => run("ip netns exec guest ping -I 10.80.0.22 -c 1 -W 1 192.0.2.2"));
  assert.match(run("nft list chain inet hotelgw forward | grep guest_prefix"), /counter packets [1-9]/);
  assert.match(run("nft list chain inet hotelgw forward | grep guest_local"), /counter packets (?:[2-9]|[1-9]\d+) bytes/);
  console.log("LAB source binding and isolation counters passed");
  const exec = promisify(execFile);
  // Keep each simulated guest below the per-address connection limiter.
  console.log("LAB connection budget", JSON.stringify(await provisionCapacity()));
  const areas = [["guest","10.10.20"],["conference","10.80.0"]];
  for (const [zone, prefix] of areas) {
    for (let i=100; i<132; i++) run("ip -n "+zone+" addr add "+prefix+"."+i+"/32 dev ve");
  }
  const http = (zone,prefix) => exec("ip",["netns","exec",zone,"node","connections.mjs",prefix],{timeout:30000});
  const server = http("outside","outside");
  const ready = async () => {
    for (let poll=0; poll<100; poll++) {
      if (existsSync("/tmp/tcp-ready")) return;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    throw Error("Local HTTP receiver did not start");
  };
  await Promise.race([server.then(()=>{ throw Error("Local HTTP receiver exited"); }), ready()]);
  const start = performance.now();
  const [, ...clients] = await Promise.all([server, ...areas.map(([zone,prefix])=>http(zone,prefix))]).catch(error=>{
    console.error("LAB TCP trace",run("cat /proc/sys/net/netfilter/nf_conntrack_count /proc/sys/net/netfilter/nf_conntrack_max; nft list chain inet hotelgw forward | grep 'counter packets [1-9]' | head; ip netns exec outside ss -s; ip netns exec guest ss -s; ip netns exec conference ss -s"));
    throw error;
  });
  const duration = performance.now()-start;
  const ms = clients.flatMap(r=>JSON.parse(r.stdout)).sort((a,b)=>a-b);
  assert.equal(ms.length,8000);
  const capacity = await connectionCapacity();
  console.log("LAB after burst",JSON.stringify(capacity));
  assert.ok(capacity && capacity.used < capacity.limit);
  console.log("LAB TCP",ms.length,"new connections, 64 guests, end-to-end per second",Math.round(ms.length*1000/duration),
    "ms p50",ms[3999],"p95",ms[7599],"p99",ms[7919],"max",ms.at(-1));
  // Count local receive-queue drops separately from the forwarding path.
  const queueDrops = () => {
    const [keys, values] = run("ip netns exec outside cat /proc/net/snmp | grep '^Udp:'").split("\n").map(row=>row.trim().split(/\s+/));
    const drops = Number(values[keys.indexOf("RcvbufErrors")]);
    assert.ok(Number.isSafeInteger(drops));
    return drops;
  };
  for (let n = 0; n < 5; n++) {
    const pace = n === 4 ? "buffered" : n === 3 ? "paced" : "peak";
    const timeout = n >= 3 ? 70000 : 15000;
    // Only the disposable fixture. Use an explicit per-socket buffer for this
    // aggregate receiver. Guest limits on a deployed gateway are untouched.
    if (pace === "buffered") run("test $(cat /proc/sys/net/core/rmem_max) -ge 2097152 || sysctl -w net.core.rmem_max=2097152");
    const beforeDrops = queueDrops();
    const receiver = exec("ip", ["netns","exec","outside","node","forward.mjs","receive", pace], { timeout });
    const sender = exec("ip", ["netns","exec","guest","node","forward.mjs","send", pace], { timeout });
    const [sink, source] = await Promise.all([receiver,sender]);
    const [rx, bytes] = sink.stdout.trim().split(" ").map(Number);
    const tx = Number(source.stdout);
    const dropped = queueDrops() - beforeDrops;
    console.log("LAB", pace, "receive buffer bytes",bytes,"queue drops",dropped,"other missing",tx-rx-dropped);
    assert.ok(rx > 0 && tx >= rx);
    if (n >= 3) {
      console.log("LAB paced 60s sent", tx, "received", rx, "loss %", (100*(tx-rx)/tx).toFixed(4));
      assert.ok(tx >= 1400000);
      assert.ok(tx - rx - dropped <= tx*0.001, "more than 0.1% lost outside receive queue");
      if (pace === "buffered") assert.ok(rx >= tx*0.999, "more than 0.1% lost end to end");
      continue;
    }
    console.log("LAB forward", n+1, "datagrams sent", tx, "received", rx, "payload Mbps", (rx*1200*8/6e6).toFixed(2));
  }
}

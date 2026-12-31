// Only runs inside the disposable appliance, with both upstreams in private namespaces.
import { Uplinks } from "../dist/uplinks.js";
import { checkPlan } from "../dist/plan.js";
import { generateNftablesRuleset } from "../dist/generators/nftables.js";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";

export async function exercise(plan, zones, run, runner) {
  Object.assign(plan.ports[5], {
    role: "WAN", staticWan: { address:"198.51.100.1/24", gateway:"198.51.100.2", dns:["198.51.100.2"] }
  });
  for (const i of [0,5]) plan.ports[i].uplink = {
    target:"203.0.113.9", port:443, tier:i ? 2 : 1, weight:1, maxMs:100
  };
  plan.steering = [
    { name:"Calls", from:"port2", protocol:"udp", port:3478, wan:"best" },
    { name:"Downloads", from:"port2", wan:"port1" }
  ];
  assert.deepEqual(checkPlan(plan), []);
  writeFileSync("/tmp/dual.nft",generateNftablesRuleset(plan,zones));
  run("nft -f /tmp/dual.nft");
  const monitor = new Uplinks(runner);
  const round = async (count, expected) => {
    for (let i=0; i<count; i++) await monitor.refresh(plan);
    const links = monitor.snapshot().links;
    console.log("LAB WAN",JSON.stringify(links.map(l=>[l.id,l.latency,l.active])));
    assert.deepEqual(links.filter(l=>l.active).map(l=>l.id),[expected]);
    assert.ok(run("ip route get 203.0.113.9").includes("dev "+expected));
    run("ip netns exec guest ping -c 1 -W 1 203.0.113.9");
  };
  try {
    await round(4,"port1");
    monitor.held = "port1";
    run("ip netns exec outside nft 'add table inet test; add chain inet test input { type filter hook input priority 0; policy accept; }; add rule inet test input drop'");
    const started = performance.now();
    for (let i=0; i<5; i++) await monitor.refresh(plan);
    assert.equal(monitor.snapshot().links[0].active,true);
    await round(1,"port6");
    console.log("LAB WAN upstream silence during speed test, six rounds incl guest ping ms", Math.round(performance.now()-started));
    assert.match(run("nft list chain inet hotelgw best_line"), /ct mark set 0x0?6000000/);
    assert.doesNotMatch(run("nft list chain inet hotelgw line_port1"), /ct mark set/);
    run("ip netns exec outside nft delete table inet test");
    monitor.held = null;
    await round(2,"port6");
    await round(1,"port1");
    assert.match(run("nft list chain inet hotelgw line_port1"), /ct mark set 0x0?1000000/);
    run("ip -n outside link set ve down");
    await round(1,"port6");
    run("ip -n outside link set ve up");
    await round(3,"port1");
    console.log("LAB WAN recovered from both silence and carrier failure");
  } finally { monitor.close(); }
}

import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { Gateway } from "../dist/gateway.js";

export async function exercise(gw, base, paths, zones, runner, options, run) {
  const sample = async (accept) => {
    for (let n = 0; n < 55; n++) {
      await gw.monitor();
      const state = (await gw.state()).loopGuard;
      if (state.phase === "error") {
        console.log(
          "LAB failure",
          JSON.stringify(state),
          JSON.stringify(JSON.parse(run("nft -j list ruleset")).nftables.filter((i) => i.chain?.family === "netdev")),
        );
        throw Error("Cable check failed");
      }
      if (state.phase === "live" && accept(state)) return state;
      await sleep(300);
    }
    throw Error("Timeout " + JSON.stringify((await gw.state()).loopGuard));
  };
  const cable = (a, b) =>
    run(
      `set -e; ip link del ${a}; ip link del ${b}; ip link add ${a} type veth peer name ${b}; ip link set ${a} up; ip link set ${b} up`,
    );
  cable("port3", "port6");
  await sample((s) => s.rows.some((r) => r.status === "protected"));
  assert.doesNotMatch(run("nft list tables"), /aurora_cable/);
  console.log("LAB protected pair alert only");
  run("ip link del port3; ip link add port6 type dummy; ip link set port6 up");
  cable("port2", "port6");
  const isolated = (s) => s.rows.some((r) => r.status === "isolated" && r.port === "port2" && r.peer === "port6");
  await sample(isolated);
  const table = run("nft list tables | grep aurora_cable");
  assert.match(table, /^table netdev aurora_cable_port2_port6_/);
  run(
    "ip addr add 10.10.20.1/24 dev port2; ip addr add 10.50.50.1/24 dev port6; ping -I port2 -c1 -W1 10.10.20.99 || true; ping -I port6 -c1 -W1 10.50.50.99 || true",
  );
  const rules = run("nft list " + table);
  console.log("LAB quarantine", rules);
  assert.equal(rules.match(/counter packets [1-9]\d*/g)?.length, 2);
  gw.close();
  gw = new Gateway(paths, zones, runner, options);
  await sample(isolated);
  run("nft delete " + table);
  await sample((s) => isolated(s) && run("nft list tables").includes(table));
  assert.ok((await gw.state()).history.some((e) => e.event === "Port isolation repaired"));
  console.log("LAB missing isolation automatically repaired");
  run("ip link set port2 down; sleep 1; ip link set port2 up");
  const first = await sample(isolated);
  await sample((s) => s.sampledAt > first.sampledAt + 9100 && isolated(s));
  console.log("LAB service restart and reconnected loop stayed blocked");
  run(
    "set -e; ip link set port2 down; ip netns add fixed; ip link set port6 netns fixed; ip -n fixed addr add 10.10.20.2/24 dev port6; ip -n fixed link set port6 up; ip link set port2 up",
  );
  await sample((s) => s.rows.some((r) => r.clean === 1));
  assert.match(run("nft list tables"), /aurora_cable/);
  const beforeBounce = await sample((s) => s.rows.some((r) => r.clean === 2));
  run("ip link set port2 down; sleep 0.3; ip link set port2 up");
  await sample((s) => s.sampledAt > beforeBounce.sampledAt && s.rows.some((r) => r.clean === 1));
  assert.match(run("nft list tables"), /aurora_cable/);
  console.log("LAB link bounce restarted the clean-check counter");
  await sample((s) => s.rows.some((r) => r.clean === 2));
  await sample((s) => !s.rows.length);
  assert.doesNotMatch(run("nft list tables"), /aurora_cable/);
  run(
    "set -e; nft list table inet hotelgw; ip neigh flush dev port2; ping -c1 -W1 10.10.20.2 || ip neigh show dev port2 | grep '10.10.20.2 lladdr'",
  );
  const final = await gw.state();
  assert.equal(final.loopGuard.restored.length, 1);
  assert.equal(final.loopGuard.restored[0].port, "port2");
  const history = final.history.map((e) => e.event);
  for (const name of ["Port isolated", "Port restored", "Cable loop on protected ports"])
    assert.equal(history.filter((e) => e === name).length, 1);
  console.log("LAB traffic restored after recabling and three independent scans", history);
  gw.close();
}

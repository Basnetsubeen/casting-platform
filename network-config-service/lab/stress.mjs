import { createSocket } from "node:dgram";
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { execFile, spawn } from "node:child_process";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

function read(name) {
  if (!existsSync("/tmp/" + name)) return;
  return JSON.parse(readFileSync("/tmp/" + name, "utf8"));
}
async function until(test, timeout, label) {
  const end = performance.now() + timeout;
  for (;;) {
    for (const role of ["edge", "guest"]) if (read(role + "-error")) throw Error(read(role + "-error"));
    if (test()) return;
    if (performance.now() > end) throw Error("Timed out: " + label);
    await sleep(10);
  }
}
function cpu() {
  const v = readFileSync("/proc/stat", "utf8").split("\n")[0].split(/\s+/).slice(1, 9).map(Number);
  return [v.reduce((a, b) => a + b), v[3] + v[4]];
}
export async function stress({ run, cable, gw, interval }) {
  const children = [];
  const start = (cmd, args, stdio = "inherit") => children.push(spawn(cmd, args, { stdio }));
  const exec = promisify(execFile);
  const probe = createSocket("udp4");
  let last = 0,
    maxGap = 0,
    replies = 0;
  const seen = {};
  let cut, restored, failover, failback;
  const now = () => Math.floor(performance.now());
  probe.on("message", (data) => {
    const [role, sent] = data.toString().split(":");
    if (last) maxGap = Math.max(maxGap, now() - last);
    last = now();
    replies++;
    if (role === "backup" && Number(sent) >= cut && !failover)
      failover = { ms: last - seen.peer.at, elapsed: last - cut };
    if (role === "peer" && Number(sent) >= restored && !failback) failback = last - restored;
    seen[role] = { sent: Number(sent), at: last };
  });
  const ping = setInterval(() => probe.send(String(now()), 9401, "172.20.0.1"), 20);
  const sessions = () => JSON.parse(run("vtysh -c 'show bfd peers json'"));
  try {
    assert.equal(
      sessions().filter(
        (p) => p.status === "up" && p["remote-transmit-interval"] === interval && p["receive-interval"] === interval,
      ).length,
      2,
    );
    console.log("LAB timers verified", interval);
    start("ip", ["netns", "exec", "outside", "node", "traffic.cjs", "outside"]);
    start("node", ["traffic.cjs", "edge"]);
    await until(() => read("ready"), 40000, "edge");
    start("ip", ["netns", "exec", "guest", "node", "traffic.cjs", "guest"]);
    await until(() => seen.peer && read("guest")?.echoes >= 3 && read("tv")?.segments >= 4, 30000, "traffic");
    console.log("LAB guest traffic established", JSON.stringify(read("guest")), JSON.stringify(read("tv")));
    const before = cpu();
    const peak = existsSync("saturate");
    console.log("LAB load", peak ? "two foreground workers per router" : "background workers");
    for (let i = 0; i < 2; i++) {
      if (peak) start("sha256sum", ["/dev/zero"], "ignore");
      else start("nice", ["-n", "19", "sha256sum", "/dev/zero"], "ignore");
    }
    await sleep(5500);
    last = maxGap = replies = 0;
    const times = [];
    for (let i = 0; i < 10; i++) {
      const prev = read("guest"),
        previousBackup = read("tv").paths.backup;
      await until(() => now() - seen.peer.at < 100, 3000, "preferred traffic before cut");
      failover = undefined;
      cut = now();
      await exec("ip", ["link", "set", cable, "down"]);
      await until(() => failover, 5000, "backup packets");
      times.push(failover.ms);
      console.log("LAB packet gap", i + 1, failover.ms, "ms");
      assert.match((await exec("ip", ["route", "show", "exact", "172.20.0.0/24"])).stdout, /aur-r2/);
      await until(
        () =>
          read("tv").paths.backup > previousBackup &&
          read("guest").calls > prev.calls &&
          read("guest").echoes > prev.echoes,
        6000,
        "guest activity",
      );
      await sleep(650);
      failback = undefined;
      restored = now();
      await exec("ip", ["link", "set", cable, "up"]);
      await until(() => failback, 24000, "failback packets");
      console.log(
        "LAB cycle",
        i + 1,
        "backup",
        failover.ms,
        "ms return",
        failback,
        "ms command to backup",
        failover.elapsed,
        "ms",
      );
      await sleep(1700 + (i % 4) * 103);
      const result = await exec("vtysh", ["-c", "show bfd peers json"]);
      assert.equal(JSON.parse(result.stdout).filter((p) => p.status === "up").length, 2);
    }
    const after = cpu();
    const busy = 100 * (1 - (after[1] - before[1]) / (after[0] - before[0]));
    const tv = read("tv"),
      guest = read("guest");
    console.log(
      "LAB CPU busy",
      busy.toFixed(1),
      "% echoes",
      replies,
      "max gap",
      maxGap,
      "ms failovers",
      JSON.stringify(times),
    );
    console.log("LAB guest", JSON.stringify(guest), "tv", JSON.stringify(tv));
    assert.ok(busy > 85 && tv.paths.backup && tv.paths.peer && !tv.stalls && guest.maxGap < 2000);
    writeFileSync("/tmp/finish", "");
    await until(() => read("isolation"), 8000, "post-failure room isolation");
    console.log("LAB unregistered IP and wrong-room credential blocked before and after cuts");
    children.forEach((c) => c.kill());
    await gw.monitor();
    await gw.monitor();
    const s = await gw.state();
    assert.equal(s.routing, "learned");
    assert.equal(s.routingWatch.total, 1);
    assert.equal(s.history.filter((n) => n.event === "Route instability detected").length, 1);
    console.log("LAB single instability alert", JSON.stringify(s.routingWatch));
  } catch (e) {
    console.error(
      "LAB stress error",
      String(e),
      JSON.stringify(read("guest")),
      JSON.stringify(read("tv")),
      JSON.stringify(seen),
    );
    throw e;
  } finally {
    clearInterval(ping);
    probe.close();
    children.forEach((c) => c.kill());
  }
}

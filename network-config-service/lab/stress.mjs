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
  const impaired = existsSync("impaired");
  const bulk = createSocket("udp4");
  const received = { peer: 0, backup: 0 };
  bulk.on("message", (data) => {
    const [name, bytes] = data.toString().split(":");
    if (Object.hasOwn(received, name)) received[name] = Math.max(received[name], Number(bytes));
  });
  let pump, monitor, monitorError, tick;
  const adaptive = readFileSync("mode", "utf8").trim() === "adaptive";
  const check = async (ms) => {
    const rows = JSON.parse((await exec("vtysh", ["-c", "show bfd peers json"])).stdout);
    console.log(
      "LAB per-path timers",
      rows.map((s) => [s.interface, s.status, s["receive-interval"], s["transmit-interval"]]),
    );
    for (const [link, target] of [
      ["aur-r1", ms],
      ["aur-r2", 100],
    ]) {
      const s = rows.find((s) => s.interface === link);
      assert.equal(s.status, "up");
      assert.equal(s["receive-interval"], target);
      assert.equal(s["transmit-interval"], target);
      assert.equal(s["detect-multiplier"], target === 200 ? 4 : 3);
    }
  };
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
    if (impaired) {
      console.log(
        "LAB utilities",
        run("command -v ping; command -v tc; timedatectl show -p NTPSynchronized || true"),
      );
      const payload = Buffer.alloc(1200, 3);
      pump = setInterval(() => {
        for (let i = 0; i < 16; i++) bulk.send(payload, 9402, "172.20.0.1");
      }, 3);
      await exec("tc", ["qdisc", "replace", "dev", cable, "root", "netem", "delay", "65ms", "35ms", "loss", "1%"]);
      console.log("LAB impaired", run(`tc qdisc show dev ${cable}`));
      console.log("LAB overlay", run("ping -n -I aur-r1 -i 0.2 -c 5 -W 1 10.254.250.2 || true"));
      if (adaptive) {
        monitor = setInterval(() => {
          if (!tick)
            tick = gw
              .monitor()
              .catch((e) => {
                monitorError = e;
              })
              .finally(() => {
                tick = undefined;
              });
        }, 500);
        await sleep(15500);
        const state = await gw.state();
        console.log("LAB sync status", state.timeSynchronized);
        assert.equal(state.timeSynchronized, "no");
        assert.equal(state.routing, "learned");
        await check(200);
      } else await sleep(13000);
    } else await sleep(5500);
    if (impaired) {
      const blackout = async (loss) =>
        exec("tc", ["qdisc", "change", "dev", cable, "root", "netem", "delay", "65ms", "35ms", "loss", loss]);
      let switches = 0;
      for (let trial = 0; trial < 3; trial++) {
        const mark = now();
        await blackout("100%");
        await sleep(340);
        await blackout("1%");
        const duration = now() - mark;
        await sleep(1200);
        if (seen.backup?.sent >= mark) switches++;
        await until(
          () => seen.peer.sent > mark + duration && now() - seen.peer.at < 100,
          20000,
          "primary after burst",
        );
        await sleep(1500);
        await until(() => now() - seen.peer.at < 100, 20000, "preferred route after burst");
        console.log("LAB short interruption", duration, "ms");
      }
      console.log("LAB short interruptions using backup", switches, "of 3");
      if (adaptive) assert.equal(switches, 0);
    }
    last = maxGap = replies = 0;
    const begin = now();
    const initial = received.peer + received.backup;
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
    if (impaired) {
      const rate = ((received.peer + received.backup - initial) * 8) / (now() - begin) / 1000;
      const stats = (await exec("tc", ["-s", "qdisc", "show", "dev", cable])).stdout;
      console.log("LAB delivered Mbps", rate.toFixed(2), JSON.stringify(received), stats.replaceAll("\n", " "));
      assert.ok(rate > 10 && received.backup > 0);
      assert.match(stats, /dropped [1-9]/);
      await exec("tc", ["qdisc", "del", "dev", cable, "root"]);
    }
    if (adaptive && impaired) {
      const deadline = now() + 60000;
      let stable = false;
      while (!stable && now() < deadline) {
        await sleep(2000);
        const { stdout } = await exec("vtysh", ["-c", "show bfd peers json"]);
        const entry = JSON.parse(stdout).find((s) => s.interface === "aur-r1");
        stable = entry?.status === "up" && entry["receive-interval"] === 100 && entry["detect-multiplier"] === 3;
      }
      console.log("LAB return to rapid after impairment", now() - deadline + 60000, "ms");
      clearInterval(monitor);
      await tick;
      if (monitorError) throw monitorError;
      const events = (await gw.state()).history.filter((row) => row.event.startsWith("BFD timer"));
      console.log("LAB adaptation history", JSON.stringify(events));
      await check(100);
      assert.equal(events.length, 2);
      assert.ok(events.every((row) => row.actor === "system" && row.event === "BFD timer adjusted"));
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
    clearInterval(monitor);
    clearInterval(pump);
    if (pump) bulk.close();
    clearInterval(ping);
    probe.close();
    children.forEach((c) => c.kill());
  }
}

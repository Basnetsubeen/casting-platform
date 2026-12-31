import { expect, it } from "vitest";
import { Uplinks } from "../src/uplinks.js";
import { checkPlan, upgrade } from "../src/plan.js";
import { defaultPortsConfig, DEFAULT_ZONE_CONFIG as z } from "../src/types.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { Gateway, parseRelay } from "../src/gateway.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

it("requires fresh authenticated relay status and four distinct paths", () => {
  const paths = [1,1,2,2].map((relay,i) => ({ relay, line: i%2 ? "port6" : "port1", healthy: true, latencyMs: 15 }));
  const read = (extra: object, now = 10000) => parseRelay(JSON.stringify({
    paths, active: 0, ready: true, at: 10000, events: [], secret: "private", ...extra
  }), now);
  expect(read({})?.ready).toBe(true);
  expect(read({})).not.toHaveProperty("secret");
  expect(read({}, 13001)).toMatchObject({ready:false, stale:true});
  expect(read({}, 9999)?.ready).toBe(false);
  expect(read({active:null})?.ready).toBe(false);
  expect(read({ready:false})?.ready).toBe(false);
  expect(read({paths: [...paths.slice(0,3), paths[2]]})).toBeNull();
  const six = [1,2].flatMap(relay => ["port1","port6","pppoe5"].map(line=>({...paths[0], relay,line})));
  expect(read({paths:six, active:5})?.ready).toBe(true);
  expect(read({active:5})).toBeNull();
  expect(read({paths:six.slice(1)})).toBeNull();
  expect(read({paths:six.map(p=>p.line==="pppoe5"?{...p,line:"pppoe1"}:p)})).toBeNull();
  paths[0].healthy = false;
  expect(read({})?.ready).toBe(false);
  expect(parseRelay("bad data")).toBeNull();
});

function dual() {
  const c = upgrade(defaultPortsConfig(), z);
  for (const [i, prefix] of [
    [0, "192.0.2"],
    [3, "198.51.100"],
  ] as const) {
    Object.assign(c.ports[i], {
      role: "WAN",
      staticWan: { address: prefix + ".2/24", gateway: prefix + ".1", dns: [prefix + ".1"] },
      uplink: { target: "203.0.113.9", port: 443, weight: i ? 1 : 3, tier: 1 },
    });
  }
  Object.assign(c.ports[5], {
    role: "HOTSPOT",
    subnet: "172.20.0.0/24",
    internet: true,
    qos: { downKbps: 20000, upKbps: 8000, priorityKbps: 5000 },
  });
  c.rules = [{ action: "drop", from: "port6", to: "port1", port: 445, protocol: "tcp" }];
  return c;
}
it("pins probes, isolates guest networks and blocks the selected service through both providers", () => {
  const c = dual();
  expect(checkPlan(c)).toEqual([]);
  const files = generateNetworkdFiles(c, z);
  for (const n of [1, 4]) {
    const data = files.find((f) => f.filename === "10-port" + n + ".network")!.content;
    expect(data).toContain("Table=1240" + n);
    expect(data).toContain("To=203.0.113.9/32");
    expect(data.split("[Route]")[0]).not.toContain("Gateway=");
  }
  const rules = generateNftablesRuleset(c, z);
  expect(rules).toContain('iifname "port6" oifname "port2" drop');
  // Once for each line, and once for connections opened by SSL inspection.
  expect(rules.match(/tcp dport 445 counter drop/g)).toHaveLength(3);
  expect(rules.match(/masquerade/g)).toHaveLength(2);
});
it("refuses incomplete, overlapping and invalid uplinks and guest budgets", () => {
  for (const change of [
    { uplink: undefined },
    { staticWan: dual().ports[0].staticWan },
    { qos: dual().ports[5].qos },
    ...["127.0.0.1", "172.20.0.88", "192.0.2.1", "198.51.100.2"].map((target) => ({
      uplink: { ...dual().ports[3].uplink, target },
    })),
  ]) {
    const c = dual();
    Object.assign(c.ports[3], change);
    expect(checkPlan(c).length).toBeGreaterThan(0);
  }
  const c = dual();
  c.ports[5].qos!.upKbps = 0;
  expect(checkPlan(c).length).toBeGreaterThan(0);
});
function fixture(clock?:()=>number) {
  let table = "";
  let policy: string[] = [];
  const writes: string[] = [];
  const failures = new Set<string>();
  const runner = {
    run: async (cmd: string, args: string[]) => {
      const command = [cmd, ...args].join(" ");
      if (args.includes("rule")) {
        if (args[2] === "del") policy.splice(policy.findIndex(r => r.startsWith("priority " + args[4] + " ")), 1);
        if (args[2] === "add") {
          policy.push(command.replace("ip -4 rule add ", ""));
          policy.sort();
        }
        return { stdout: policy.join("\n"), stderr: "" };
      }
      if (args.includes("replace") || args.includes("flush")) {
        writes.push(command);
        table = args.includes("flush") ? "" : command;
      }
      return { stdout: table, stderr: "" };
    },
  };
  const manager = new Uplinks(
    runner,
    async (ports) => ports.map((p) => (failures.has(p.portId) ? null : 15)),
    0, clock,
  );
  const c = dual();
  const tick = async () => {
    await manager.refresh(c);
    return manager
      .snapshot()
      .links.filter((l) => l.active)
      .map((l) => l.id);
  };
  return {
    writes,
    policy: () => policy,
    losePolicy: () => { policy = []; },
    tick,
    failures,
    c,
    manager,
    drift: (from: string, to: string) => { table = table.replace(from, to); },
    loseRoute: () => {
      table = "";
    },
  };
}
it("repairs steering drift even when the rule count and default route are unchanged", async () => {
  const { tick, policy, manager, writes } = fixture();
  await tick();
  const original = [...policy()];
  policy().reverse();
  await tick();
  expect(manager.snapshot().repairs).toBe(0);
  for (const index of [1, 3]) {
    const before = writes.length;
    policy()[index] = policy()[index].replace(/lookup \d+/, "lookup 12406");
    await tick();
    expect(policy()).toEqual(original);
    expect(writes.length).toBe(before);
    await tick();
  }
  expect(manager.snapshot().repairs).toBe(2);
});

it("repairs wrong WAN gateways and weights without rewriting a healthy path", async () => {
  const {tick, drift, writes} = fixture();
  await tick();
  drift("192.0.2.1", "192.0.2.19");
  await tick();
  drift("weight 3", "weight 2");
  await tick();
  await tick();
  expect(writes).toEqual([writes[0], writes[0], writes[0]]);
});
it("weights paths, repairs route loss, damps flapping and removes its default on rollback", async () => {
  const { writes, tick, failures, manager, loseRoute } = fixture();
  const both = ["port1", "port4"];
  expect(await tick()).toEqual(both);
  expect(writes[0]).toContain("dev port1 weight 3 nexthop via 198.51.100.1 dev port4 weight 1");
  await tick();
  expect(writes).toHaveLength(1);
  loseRoute();
  await tick();
  expect(writes).toHaveLength(2);
  failures.add("port1");
  expect(await tick()).toEqual(both);
  expect(await tick()).toEqual(["port4"]);
  failures.clear();
  await tick();
  expect(await tick()).toEqual(["port4"]);
  expect(await tick()).toEqual(both);
  await manager.refresh(defaultPortsConfig());
  expect(writes.at(-1)).toContain("flush exact default proto 196");
  expect(manager.snapshot().links).toHaveLength(0);
});
it("routes marked connections to their own line only while it is healthy, and repairs the rules", async () => {
  const { tick, failures, policy, losePolicy, manager } = fixture();
  await tick();
  const line = (n: number) => `priority ${12310 + n} fwmark 0x0${n}000000/0x07000000 lookup ${12400 + n} proto 196`;
  const own = (n: number, from: string) => `priority ${12320 + n} from ${from} lookup ${12400 + n} proto 196`;
  const inside = "priority 12300 lookup main suppress_prefixlength 0 proto 196", both = [own(1, "192.0.2.2"), own(4, "198.51.100.2")], first = [inside, line(1), ...both];
  expect(policy()).toEqual([inside, line(1), line(4), ...both]);
  failures.add("port4");
  await tick();
  await tick();
  expect(policy()).toEqual(first);
  losePolicy();
  await tick();
  expect(policy()).toEqual(first);
  await manager.refresh(defaultPortsConfig());
  expect(policy()).toEqual([]);
});
it("keeps a higher tier on standby and withdraws the last failed path", async () => {
  const { c, tick, failures, writes } = fixture();
  c.ports[3].uplink!.tier = 2;
  expect(await tick()).toEqual(["port1"]);
  failures.add("port1");
  await tick();
  expect(await tick()).toEqual(["port4"]);
  failures.add("port4");
  await tick();
  expect(await tick()).toEqual([]);
  expect(writes.at(-1)).toContain("flush exact default proto 196");
});

it("persists confirmed multi-WAN and guest budgets and rolls back an interrupted trial", async () => {
  const dir = await mkdtemp(join(tmpdir(), "uplinks-"));
  try {
    const service = () =>
      new Gateway(
        {
          portsConfigPath: join(dir, "ports.json"),
          networkdDir: join(dir, "networkd"),
          nftablesConfPath: join(dir, "gateway.nft"),
        },
        z,
        { run: async () => ({ stdout: "", stderr: "" }) },
        { simulation: true, guestPath: "" },
      );
    const plan = dual();
    const g = service();
    const actor = "engineer";
    expect((await g.run({ actor, action: "apply", base: (await g.state()).base, plan })).status).toBe(200);
    const trial = await g.state();
    expect(
      (await g.run({ actor, action: "confirm", base: trial.base, changeId: trial.pending!.id })).status,
    ).toBe(200);
    const restarted = service();
    await restarted.startup();
    expect((await restarted.state()).config).toMatchObject(plan);
    const edited = dual();
    edited.ports[0].uplink!.tier = 2;
    edited.ports[5].qos!.upKbps = 1000;
    expect((await restarted.run({ actor, action: "apply", base: trial.base, plan: edited })).status).toBe(
      200,
    );
    const restored = service();
    await restored.startup();
    expect((await restored.state()).config).toMatchObject(plan);
    expect((await restored.state()).pending).toBeNull();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("withdraws on carrier loss in one sample and preserves the route on sampler failure", async () => {
  const writes: string[] = [];
  let lost = false,
    broken = false;
  const manager = new Uplinks(
    {
      run: async (_, args) => {
        if (args[1] === "route") writes.push(args.join(" "));
        return { stdout: "", stderr: "" };
      },
    },
    async () => {
      if (broken) throw Error("sampler offline");
      return [lost ? "down" : 5, 8];
    },
  );
  const plan = dual();
  await manager.refresh(plan);
  lost = true;
  await manager.refresh(plan);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toContain("dev port4");
  expect(writes[1]).not.toContain("dev port1");
  expect(manager.snapshot().links[0]).toMatchObject({ failures: 1, active: false });
  const previous = manager.snapshot().links;
  broken = true;
  await expect(manager.refresh(plan)).rejects.toThrow("sampler offline");
  expect(manager.snapshot().links).toEqual(previous);
  expect(manager.snapshot().error).toBeTruthy();
  broken = lost = false;
  for (let i = 0; i < 2; i++) await manager.refresh(plan);
  expect(writes).toHaveLength(2);
  expect(manager.snapshot().error).toBeNull();
  await manager.refresh(plan);
  expect(writes[2]).toContain("dev port1");
});

it("retries a failed atomic switch without reporting an uninstalled route", async () => {
  let fail = false,
    lost = false;
  const manager = new Uplinks(
    {
      run: async () => {
        if (fail) throw Error("route unavailable");
        return { stdout: "", stderr: "" };
      },
    },
    async () => [5, lost ? "down" : 6],
  );
  const plan = dual();
  await manager.refresh(plan);
  fail = lost = true;
  await expect(manager.refresh(plan)).rejects.toThrow("route unavailable");
  expect(manager.snapshot().links.map((l) => l.active)).toEqual([true, true]);
  fail = false;
  await manager.refresh(plan);
  expect(manager.snapshot().links.map((l) => l.active)).toEqual([true, false]);
  expect(manager.snapshot().error).toBeNull();
});

it("revalidates changes outside the WAN ports before sampling", async () => {
  const { c, tick, writes, manager } = fixture();
  await tick();
  c.ports[5].qos!.upKbps = 0;
  await expect(tick()).rejects.toThrow("Invalid multi-WAN configuration");
  expect(manager.snapshot().links.every((r) => r.active)).toBe(true);
  expect(writes).toHaveLength(1);
});

it("takes a line out of service when it answers too slowly, and still shows the reading", async () => {
  const c = dual();
  c.ports[0].uplink!.maxMs = 100;
  const manager = new Uplinks({ run: async () => ({ stdout: "", stderr: "" }) }, async (ports) => ports.map((p) => (p.portId === "port1" ? 250 : 15)));
  await manager.refresh(c);
  expect(manager.snapshot().links.map((l) => [l.id, l.healthy, l.latency])).toEqual([["port1", false, 250], ["port4", true, 15]]);
});
it("keeps a line in use while our own speed test slows it, but not when its cable is pulled", async () => {
  const c = dual();
  let answer: number | null | "down" = 10;
  const manager = new Uplinks({ run: async () => ({ stdout: "", stderr: "" }) }, async (ports) => ports.map((p) => (p.portId === "port1" ? answer : 15)));
  const healthy = () => manager.snapshot().links.find((l) => l.id === "port1")!.healthy;
  await manager.refresh(c);
  manager.held = "port1"; answer = null;
  for (let i = 0; i < 5; i++) await manager.refresh(c);
  expect(healthy()).toBe(true);
  expect(manager.take().get("port1")).toEqual({ checks: 2, lost: 1, total: 10 });
  answer = "down"; await manager.refresh(c);
  expect(healthy()).toBe(false);
  manager.held = null; answer = 10;
  for (let i = 0; i < 3; i++) await manager.refresh(c);
  answer = null; await manager.refresh(c); await manager.refresh(c);
  expect(healthy()).toBe(false);
  expect(manager.take().get("port1")).toEqual({ checks: 6, lost: 3, total: 30 });
});

const answers = (c: ReturnType<typeof dual>, read: () => Record<string, number | null | "down">) => {
  const ran: string[] = [];
  const manager = new Uplinks({ run: async (_c, args) => { ran.push(args.join(" ")); return { stdout: "", stderr: "" }; } }, async (ports) => { const now = read(); return ports.map((p) => now[p.portId]); });
  const link = (id: string) => manager.snapshot().links.find((l) => l.id === id)!;
  return { manager, ran, link, times: async (n: number) => { for (let i = 0; i < n; i++) await manager.refresh(c); } };
};
it("withdraws silent upstreams during a speed test and recovers without waiting for the test to finish", async () => {
  const c = dual();
  c.ports[3].uplink!.tier = 2;
  let primary: number | null = 10;
  const { manager, times, link } = answers(c, () => ({port1: primary, port4: 20}));
  await times(1);
  manager.held = "port1";
  primary = null;
  await times(5);
  expect(link("port1").active).toBe(true);
  primary = 650;
  await times(1);
  primary = null;
  await times(6);
  expect(link("port1").active).toBe(false);
  expect(link("port4").active).toBe(true);
  primary = 10;
  await times(3);
  expect(link("port1").active).toBe(true);
  expect(link("port4").active).toBe(false);
});

it("uses slow lines when no line is within its limit, instead of leaving the hotel offline", async () => {
  const c = dual();
  c.ports[0].uplink!.maxMs = c.ports[3].uplink!.maxMs = 100;
  let slow: Record<string, number | null> = { port1: 250, port4: 300 };
  const { link, times } = answers(c, () => slow);
  await times(1);
  expect([link("port1"), link("port4")].map((l) => [l.healthy, l.active])).toEqual([[false, true], [false, true]]);
  slow = { port1: 250, port4: null };
  await times(2);
  expect([link("port1").active, link("port4").active]).toEqual([true, false]);
});
it("measures jitter, loss and call quality over half a minute", async () => {
  const c = dual();
  let n = 0;
  const { link, times } = answers(c, () => ({ port1: n++ % 2 ? 60 : 20, port4: n % 10 ? 20 : null }));
  await times(40);
  expect(link("port1")).toMatchObject({ jitter: 40, loss: 0 });
  expect(link("port4")).toMatchObject({ jitter: 0, loss: 10 });
  expect(link("port1").score).toBeGreaterThan(4);
  expect(link("port4").score).toBeLessThan(3.5);
});
it("moves traffic off a line that loses too much, and back only once it is clearly better", async () => {
  const c = dual();
  c.ports[0].uplink!.maxLoss = 5;
  let n = 0, every = 10;
  const { link, times } = answers(c, () => ({ port1: ++n % every ? 20 : null, port4: 30 }));
  await times(15);
  expect(link("port1").healthy).toBe(true);
  await times(15);
  expect(link("port1")).toMatchObject({ healthy: false, active: false });
  every = 1e9;
  await times(60);
  expect(link("port1").healthy).toBe(false);
  await times(70);
  expect(link("port1")).toMatchObject({ healthy: true, active: true });
});
it("sends calls over the line that is best now, without jumping between two that are alike", async () => {
  const c = dual();
  c.steering = [{ name: "Calls", from: "port6", protocol: "udp", port: 3478, wan: "best" }];
  expect(checkPlan(c)).toEqual([]);
  let now: Record<string, number | null> = { port1: 20, port4: 22 };
  const { ran, times } = answers(c, () => now), moves = () => ran.filter((r) => r.includes("best_line")).map((r) => r.match(/0x0(\d)000000/)![1]);
  await times(30);
  expect(moves()).toEqual(["1"]);
  now = { port1: 26, port4: 20 };
  await times(130);
  expect(moves()).toEqual(["1"]);
  now = { port1: 400, port4: 20 };
  await times(130);
  expect(moves()).toEqual(["1", "4"]);
});
it("commits steering changes together and retries the whole transaction after an error", async () => {
  const c = dual();
  c.ports[0].uplink!.maxMs = 100;
  c.steering = [
    { name:"Calls", from:"port6", protocol:"udp", port:3478, wan:"best" },
    { name:"Downloads", from:"port6", wan:"port1" },
  ];
  const batches: string[] = [];
  let up = true;
  const manager = new Uplinks({run:async (cmd,args) => {
    if (cmd === "nft" && args[0].includes("flush")) {
      batches.push(args[0]);
      if (batches.length === 2) throw Error("busy");
    }
    return { stdout:"", stderr:"" };
  }}, async () => [up ? 5 : "down", 10]);
  await manager.refresh(c);
  up = false;
  await expect(manager.refresh(c)).rejects.toThrow("busy");
  expect(manager.snapshot().error).toBeTruthy();
  await manager.refresh(c);
  expect(manager.snapshot().error).toBeNull();
  expect(batches).toHaveLength(3);
  expect(batches[2]).toEqual(batches[1]);
  expect(batches[2]).toContain("flush chain inet hotelgw best_line");
  expect(batches[2]).toContain("flush chain inet hotelgw line_port1");
});

it("sends calls elsewhere at once when their line fails, and again after the rules were replaced", async () => {
  const c = dual();
  c.steering = [{ name: "Calls", from: "port6", wan: "best" }];
  let now: Record<string, number | null> = { port1: 20, port4: 40 };
  const { ran, times } = answers(c, () => now), moves = () => ran.filter((r) => r.includes("best_line")).map((r) => r.match(/0x0(\d)000000/)![1]);
  await times(3);
  now = { port1: null, port4: 40 };
  await times(2);
  expect(moves()).toEqual(["1", "4"]);
  c.rules = [];
  await times(1);
  expect(moves()).toEqual(["1", "4", "4"]);
});

it("anticipates a sustained delay rise before the limit without changing default routes", async () => {
  const c = dual();
  c.ports[0].uplink!.maxMs = 100;
  c.steering = [{ name: "Calls", from: "port6", wan: "best" }];
  let delay = 20;
  const { times, link, ran } = answers(c, () => ({port1: delay, port4: 30}));
  await times(32);
  delay = 95; await times(1);
  delay = 20; await times(24);
  expect(link("port1").forecast).toBeNull();
  expect(link("port1").preferred).toBe(true);
  delay = 50; await times(8);
  delay = 80; await times(8);
  expect(link("port1")).toMatchObject({ healthy: true, active: true, forecast: { delay: 110, risk: true } });
  expect(link("port4").preferred).toBe(true);
  expect(ran.filter(s => s.includes("best_line"))).toHaveLength(2);
  expect(ran.filter(s => s.includes("route replace"))).toHaveLength(1);
  delay = 20; await times(40);
  expect(link("port4").preferred).toBe(true);
});

it("keeps the last usable WAN when its delay is rising", async () => {
  const c = dual();
  c.ports[0].uplink!.maxMs = 100;
  c.steering = [{ name: "Calls", from: "port6", wan: "best" }];
  let delay = 20;
  const { times, link } = answers(c, () => ({port1: delay, port4: "down"}));
  for (delay of [20,50,80]) await times(8);
  expect(link("port1")).toMatchObject({preferred:true, healthy:true, forecast:{risk:true}});
});

it("damps repeated WAN drops, protects fresh traffic and immediately uses the last usable line", async () => {
  let now=0;
  const { tick, failures, manager, c } = fixture(()=>now);
  c.ports[3].uplink!.tier = 2;
  expect(await tick()).toEqual(["port1"]);
  const bounce = async () => {
    failures.add("port1");
    await tick();
    expect(await tick()).toEqual(["port4"]);
    failures.clear();
    await tick(); await tick();
    return tick();
  };
  for(let n=0;n<2;n++) expect(await bounce()).toEqual(["port1"]);
  expect(await bounce()).toEqual(["port4"]);
  expect(manager.snapshot().links[0]).toMatchObject({healthy:true,active:false,stabilizing:15});
  now=14900;
  expect(await tick()).toEqual(["port4"]);
  failures.add("port4"); await tick();
  expect(await tick()).toEqual(["port1"]);
  expect(manager.snapshot().links[0].stabilizing).toBeUndefined();
  failures.clear();await tick();await tick();
  expect(await tick()).toEqual(["port4"]);
  now=15001;
  expect(await tick()).toEqual(["port1"]);
  now=80000;
  expect(await bounce()).toEqual(["port1"]);
});

it("keeps outbound firewall policy on the relay and blocks unprotected fallback before established traffic", () => {
  const c = dual();
  c.nat = [{ name: "Guests", wan: "relay", from: "port6", address: "10.254.246.2" }];
  expect(checkPlan(c)).toEqual([]);
  const rules = generateNftablesRuleset(c,z);
  const forward = rules.slice(rules.indexOf("chain forward {"));
  expect(forward).toContain('iifname "port6" oifname "au-relay" ip saddr 172.20.0.0/24 tcp dport 445 counter drop');
  expect(forward).toContain('iifname "port6" oifname { "port1", "port4" } counter drop');
  expect(forward.indexOf("Relay required")).toBeLessThan(forward.indexOf("ct state established,related accept"));
  expect(rules).not.toContain('oifname "relay"');
  expect(checkPlan({...c,steering:[{name:"Calls",from:"port6",wan:"port1"}]})).not.toEqual([]);
  expect(checkPlan({...c,vpn:{port:51830,subnet:"10.254.246.0/24",staff:[],sites:[]}})).not.toEqual([]);
  c.nat[0].address = "203.0.113.77";
  expect(checkPlan(c)).not.toEqual([]);
});

it("uses one provider-routed SNAT address on both lines without assigning it to a NIC", () => {
  const c = dual();
  c.nat = [{ name: "Guests", from: "port6", wan: "routed", address: "203.0.113.77" }];
  expect(checkPlan(c)).toEqual([]);
  expect(generateNetworkdFiles(c,z)).toEqual(generateNetworkdFiles(dual(),z));
  const rules = generateNftablesRuleset(c,z);
  expect(rules).toContain('oifname { "port1", "port4" } ip saddr 172.20.0.0/24 snat to 203.0.113.77');
  expect(rules.indexOf("snat to 203.0.113.77")).toBeLessThan(rules.indexOf("masquerade"));
});
it("refuses ambiguous or unroutable shared addresses and preserves local SNAT checks", () => {
  const c = dual();
  const shared = { name: "Guests", from: "port6", wan: "routed", address: "203.0.113.77" };
  for (const address of ["127.0.0.1","224.1.1.1","10.10.20.3","172.20.0.9","192.0.2.5","203.0.113.9"]) {
    expect(checkPlan({ ...c, nat:[{...shared,address}] })).not.toEqual([]);
  }
  expect(checkPlan({ ...c, nat:[{...shared,wan:"port4"}] })).not.toEqual([]);
  expect(checkPlan({ ...c, nat:[shared,{...shared,wan:"port4",address:"198.51.100.3"}] })).not.toEqual([]);
  expect(checkPlan({ ...c, nat:[shared], vpn:{port:51831,subnet:"203.0.113.0/24",staff:[],sites:[]} })).not.toEqual([]);
});

it("refreshes only known site VPN paths after a change and retries on failure", async () => {
  const c = dual();
  const key = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
  c.vpn = { subnet:"10.88.0.0/24",port:51830,staff:[],sites:[
    { name:"Remote",publicKey:key,endpoint:"203.0.113.10:51831",networks:["172.19.0.0/24"],access:["port5"] }
  ] };
  const commands: string[][] = [];
  let drop = false, fail = false;
  const monitor = new Uplinks({run:async(cmd,args)=>{
    if(cmd==="wg") {
      commands.push(args);
      if(fail) throw Error("not ready");
      return {stdout:"staff\t192.0.2.1:3333\n"+key+"\t203.0.113.10:51831\n",stderr:""};
    }
    return {stdout:"",stderr:""};
  }},async()=>[drop?"down":1,1]);
  const refresh = ["set","wg-hotel","peer",key,"endpoint","203.0.113.10:51831"];
  await monitor.refresh(c);
  await monitor.refresh(c);
  expect(commands).toEqual([["show","wg-hotel","endpoints"],refresh]);
  drop=fail=true;
  await expect(monitor.refresh(c)).rejects.toThrow("not ready");
  fail=false;
  await monitor.refresh(c);
  expect(commands.at(-1)).toEqual(refresh);
  expect(commands.length).toBe(5);
  monitor.close();
});

import { expect, it } from "vitest";
import { Uplinks, tcpProbe } from "../src/uplinks.js";
import { checkPlan, upgrade } from "../src/plan.js";
import { defaultPortsConfig, DEFAULT_ZONE_CONFIG as z } from "../src/types.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { Gateway } from "../src/gateway.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
  expect(rules.match(/tcp dport 445 drop/g)).toHaveLength(2);
  expect(rules.match(/masquerade/g)).toHaveLength(2);
});
it("refuses incomplete, overlapping and invalid uplinks and guest budgets", () => {
  for (const change of [
    { uplink: undefined },
    { staticWan: undefined },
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
it("never tests an uplink over the other provider", async () => {
  const probe = tcpProbe({ run: async () => ({ stdout: '[{"dev":"port4"}]', stderr: "" }) });
  await expect(probe(dual().ports[0] as Parameters<typeof probe>[0])).resolves.toBeNull();
});
function fixture() {
  let table = "";
  const writes: string[] = [];
  const failures = new Set<string>();
  const runner = {
    run: async (cmd: string, args: string[]) => {
      const command = [cmd, ...args].join(" ");
      if (args.includes("replace") || args.includes("flush")) {
        writes.push(command);
        table = args.includes("flush") ? "" : command;
      }
      return { stdout: table, stderr: "" };
    },
  };
  const manager = new Uplinks(runner, async (p) => (failures.has(p.portId) ? null : 15));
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
    tick,
    failures,
    c,
    manager,
    loseRoute: () => {
      table = "";
    },
  };
}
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

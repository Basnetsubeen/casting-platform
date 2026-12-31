import { expect, it, vi } from "vitest";
import { candidates, LoopGuard } from "../src/loop-guard.js";
import { defaultPortsConfig, type PortsConfig } from "../src/types.js";

function plan(): PortsConfig {
  const p = defaultPortsConfig();
  p.version = 2;
  p.ports.forEach((port) => Object.assign(port, { role: "IPTV", mode: "ACCESS", vlanIds: [] }));
  return p;
}
it("prefers a spare and protects trunks, bonded links, routes and infrastructure", () => {
  const p = plan();
  p.ports[0].role = "SPARE";
  p.ports[1].role = "HOTSPOT";
  expect(candidates(p)).toEqual(["port1", "port6", "port5", "port4", "port3", "port2"]);
  p.ports[0].bond = { mode: "BACKUP", with: ["port2"] };
  p.ports[2].mode = "TRUNK";
  p.routes = [{ portId: "port4", alternate: "port5", destination: "10.0.0.0/8", gateway: "10.0.0.1" }];
  p.dynamic = { link: "port6" } as PortsConfig["dynamic"];
  expect(candidates(p)).toEqual([]);
  for (const role of ["WAN", "PMS", "PAIR", "LAN", "CORPORATE", "MGMT", "VLAN_TRUNK"] as const) {
    const config = plan();
    config.ports[0].role = role;
    expect(candidates(config)).not.toContain("port1");
  }
  expect(candidates(defaultPortsConfig())).toEqual([]);
});
it("holds quarantine through trial changes, missing probes and malformed reports", async () => {
  const calls: string[] = [];
  const run = vi.fn(async (name: string, args: string[]) => {
    calls.push(name + " " + args.join(" "));
    if (name === "nft")
      return {
        stdout: JSON.stringify({ nftables: [{ table: { family: "netdev", name: "aurora_cable_port1_port2_5_0" } }] }),
        stderr: "",
      };
    return { stdout: "link port1 5 1\npair port1 port2\nseen port1\n", stderr: "" };
  });
  const guard = new LoopGuard({ run }),
    record = vi.fn();
  const p = plan();
  p.ports[0].role = "MGMT";
  expect(await guard.validateChange(p)).toBe(false);
  await guard.tick(p, true, record);
  expect(run).toHaveBeenCalledTimes(1);
  await guard.tick(p, false, record);
  await new Promise((resolve) => setTimeout(resolve, 5));
  await guard.tick(p, false, record);
  expect(guard.snapshot().phase).toBe("error");
  expect(calls.some((c) => /delete|create/.test(c))).toBe(false);
  expect(record).toHaveBeenCalledTimes(1);
});

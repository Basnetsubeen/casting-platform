import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { describeChanges } from "../src/describe.js";
import { firstBootPlan, Gateway } from "../src/gateway.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { checkPlan } from "../src/plan.js";
import { savePortsConfig } from "../src/store.js";
import { APPS_PORT, DEFAULT_ZONE_CONFIG as z, networks, type PortsConfig, type VlanNetwork } from "../src/types.js";

const pms: VlanNetwork = { id: 4000, name: "Property system link", service: "LAN", subnet: "10.60.0.0/29", internet: true };
const fresh = () => firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], z);
function plan(...tags: VlanNetwork[]): PortsConfig {
  const c = fresh();
  c.ports.push({ portId: APPS_PORT, interfaceName: APPS_PORT, role: "VLAN_TRUNK", mode: "TRUNK", vlanIds: tags.map((t) => t.id), tags });
  return c;
}
const files = (c: PortsConfig) => new Map(generateNetworkdFiles(c, z).map((f) => [f.filename, f.content]));

it("makes the two ends that join containers to the gateway, only when a hotel has such a network", () => {
  expect(checkPlan(plan(pms))).toEqual([]);
  const made = files(plan(pms));
  expect(made.get("10-port8.netdev")).toBe("[NetDev]\nName=port8\nKind=veth\n\n[Peer]\nName=apps\n");
  expect(made.get("10-apps.network")).toMatch(/Name=apps\n[\s\S]*LinkLocalAddressing=no/);
  expect(made.get("10-port8.network")).toContain("VLAN=vlan4000");
  expect(made.get("20-vlan4000.network")).toContain("Address=10.60.0.1/29");
  expect([...files(fresh()).keys()].filter((f) => /port8|apps/.test(f))).toEqual([]);
});
it("is a network like any other to the firewall", () => {
  expect(networks(plan(pms)).at(-1)).toMatchObject({ id: "vlan4000", role: "LAN", internet: true });
  const c = plan(pms); c.rules = [{ name: "Tills to the link", from: "port5", to: "vlan4000", protocol: "tcp", port: 5010, action: "accept" }];
  expect(checkPlan(c)).toEqual([]);
  const rules = generateNftablesRuleset(c, z);
  expect(rules).toMatch(/iifname "port5" oifname "vlan4000".*tcp dport 5010.*accept/);
  expect(rules).toMatch(/iifname "vlan4000" oifname "port1" ip saddr 10\.60\.0\.0\/29.*accept/);
  // Nothing arrives there without a VLAN, so nothing is let in.
  expect(rules).not.toContain('"port8"');
});
it("takes only networks for containers, which get their addresses from the container manager", () => {
  const refuses = (c: PortsConfig, why: RegExp) => expect(checkPlan(c).join("\n")).toMatch(why);
  refuses(plan({ ...pms, service: "GUEST", subnet: "10.60.0.0/24" }), /only for containers/i);
  refuses(plan({ ...pms, service: undefined }), /only for containers/i);
  refuses(plan({ ...pms, pool: { start: "10.60.0.2", end: "10.60.0.5", lease: 3600 } }), /only for containers/i);
  const joined = plan(pms); joined.ports.at(-1)!.bond = { with: ["port4"], mode: "LACP" }; refuses(joined, /only for containers/i);
  const other = fresh(); other.ports.push({ portId: APPS_PORT, interfaceName: APPS_PORT, role: "SPARE", mode: "ACCESS", vlanIds: [] }); refuses(other, /only for containers/i);
  const lent = plan(pms); lent.ports[2].bond = { with: [APPS_PORT], mode: "LACP" }; refuses(lent, /port/i);
});
it("says what changes in plain words", () => {
  expect(describeChanges(fresh(), plan(pms))).toEqual(["Add container network Property system link (inside this device, 10.60.0.0/29)"]);
  expect(describeChanges(plan(pms), fresh())).toEqual(["Remove Property system link (inside this device, 10.60.0.0/29)"]);
  expect(describeChanges(plan(pms), plan({ ...pms, internet: false })).join()).toMatch(/^Change Property system link: /);
});
it("stays in the plan, and is never counted as a socket on the box", async () => {
  const dir = await mkdtemp(join(tmpdir(), "apps-"));
  try {
    const paths = { portsConfigPath: join(dir, "ports.json"), networkdDir: join(dir, "net"), nftablesConfPath: join(dir, "nft.conf") };
    await savePortsConfig(plan(pms), paths.portsConfigPath);
    const state = await new Gateway(paths as never, z, { run: async () => ({ stdout: "", stderr: "" }) }, { simulation: true, guestPath: join(dir, "guest") }).state();
    expect(state.config.ports.at(-1)).toMatchObject({ portId: APPS_PORT, tags: [{ id: 4000 }] });
    expect(state.ports.map((p) => p.portId)).not.toContain(APPS_PORT);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

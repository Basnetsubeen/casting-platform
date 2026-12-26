import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { describeChanges } from "../src/describe.js";
import { firstBootPlan } from "../src/gateway.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { dial, peerFile, why } from "../src/pppoe.js";
import { checkPlan } from "../src/plan.js";
import { DEFAULT_ZONE_CONFIG as z, type PortsConfig } from "../src/types.js";
import { loadPortsConfig } from "../src/store.js";
import { Uplinks } from "../src/uplinks.js";

const KEY = "a".repeat(32), up = { target: "192.0.2.80", port: 443, weight: 1, tier: 1 };
/** Port 1 dials in with PPPoE, port 4 is a cable or 4G modem that hands out an address. */
function plan(): PortsConfig {
  const c = firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], z);
  Object.assign(c.ports[0], { interfaceName: "pppoe1", pppoe: { user: "hotel@isp.example", key: KEY, dns: ["9.9.9.9"] }, uplink: { ...up } });
  c.ports[3] = { portId: "port4", interfaceName: "port4", role: "WAN", mode: "ACCESS", vlanIds: [], uplink: { ...up, tier: 2 } };
  return c;
}
const file = (c: PortsConfig, name: string) => generateNetworkdFiles(c, z).find((f) => f.filename === name)?.content ?? "";

it("lets automatic and PPPoE lines back each other up", () => {
  expect(checkPlan(plan())).toEqual([]);
  const alone = plan(); alone.ports[3] = { portId: "port4", interfaceName: "port4", role: "SPARE", mode: "ACCESS", vlanIds: [] }; delete alone.ports[0].uplink;
  expect(checkPlan(alone)).toEqual([]);
});
it("refuses a PPPoE line with the wrong interface, a fixed address as well, or on another role", () => {
  const bad = (change: (c: PortsConfig) => void) => { const c = plan(); change(c); return checkPlan(c).length; };
  expect(bad((c) => { c.ports[0].interfaceName = "port1"; })).toBeGreaterThan(0);
  expect(bad((c) => { c.ports[3].interfaceName = "pppoe4"; })).toBeGreaterThan(0);
  expect(bad((c) => { c.ports[0].staticWan = { address: "198.51.100.2/28", gateway: "198.51.100.1", dns: ["9.9.9.9"] }; })).toBeGreaterThan(0);
  expect(bad((c) => { c.ports[4].pppoe = c.ports[0].pppoe; })).toBeGreaterThan(0);
  expect(bad((c) => { c.ports[0].pppoe!.user = 'a"\nplugin evil.so'; })).toBeGreaterThan(0);
  expect(bad((c) => { c.ports[3].uplink!.target = "10.10.20.9"; })).toBeGreaterThan(0);
  expect(bad((c) => { delete c.ports[3].uplink; })).toBeGreaterThan(0);
});
it("keeps each line's own default route apart, so only the line check decides which is used", () => {
  const c = plan();
  expect(file(c, "10-port4.network")).toMatch(/DHCP=ipv4[\s\S]*\[DHCPv4\]\nRouteTable=12404/);
  expect(file(c, "10-pppoe1.network")).toMatch(/Name=pppoe1[\s\S]*KeepConfiguration=static[\s\S]*DNS=9\.9\.9\.9[\s\S]*Destination=0\.0\.0\.0\/0\nScope=link\nTable=12401/);
  expect(file(c, "10-port1.network")).not.toMatch(/DHCP=|Address=/);
  c.ports[3] = { portId: "port4", interfaceName: "port4", role: "SPARE", mode: "ACCESS", vlanIds: [] }; delete c.ports[0].uplink;
  expect(file(c, "10-pppoe1.network")).toContain("Destination=0.0.0.0/0\nScope=link");
  expect(file(c, "10-pppoe1.network")).not.toContain("Table=");
});
it("dials over the provider's VLAN when there is one", () => {
  const c = plan(); c.ports[0].pppoe!.vlan = 35;
  expect(checkPlan(c)).toEqual([]);
  expect(file(c, "20-line1.netdev")).toContain("Id=35");
  expect(file(c, "10-port1.network")).toContain("VLAN=line1");
  expect(peerFile(c.ports[0], "x")).toContain("nic-line1");
});
it("filters and translates on the dialled interface, and makes room for the PPPoE header", () => {
  const rules = generateNftablesRuleset(plan(), z);
  expect(rules).toContain('oifname "pppoe1" masquerade');
  expect(rules).toContain('oifname "pppoe*" tcp flags syn / syn,rst tcp option maxseg size > 1452 tcp option maxseg size set 1452');
  // The second line asks for its address too.
  expect(rules).toContain('iifname "port4" udp sport 67 udp dport 68 accept');
  expect(rules).not.toContain('iifname "pppoe1" udp sport 67');
});
it("writes a root-only file for each line, dials again only when it changed, and hangs up a removed line", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ppp-")), ran: string[] = [], run = { run: async (c: string, a: string[]) => { ran.push([c, ...a].join(" ")); return { stdout: "", stderr: "" }; } };
  try {
    const c = plan();
    await dial(c, { [KEY]: 'p"a\\ss' }, run, dir);
    expect(ran).toEqual(["systemctl restart hotel-pppoe@1.service"]);
    const text = await readFile(join(dir, "hotel-1"), "utf8");
    expect(text).toContain('user "hotel@isp.example"');
    expect(text).toContain('password "p\\"a\\\\ss"');
    expect(text).toContain("ifname pppoe1");
    expect((await stat(join(dir, "hotel-1"))).mode & 0o777).toBe(0o600);
    await dial(c, { [KEY]: 'p"a\\ss' }, run, dir);
    expect(ran.at(-1)).toBe("systemctl start hotel-pppoe@1.service");
    await expect(dial(c, {}, run, dir)).rejects.toThrow("password");
    delete c.ports[0].pppoe; c.ports[0].interfaceName = "port1";
    await dial(c, {}, run, dir);
    expect(ran.at(-1)).toBe("systemctl stop hotel-pppoe@1.service");
    expect(await readdir(dir)).toEqual([]);
  } finally { await rm(dir, { recursive: true }); }
});
it("still has its own interface after a restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ppp-")), path = join(dir, "ports.json");
  try {
    await writeFile(path, JSON.stringify(plan()));
    expect((await loadPortsConfig(path)).ports[0].interfaceName).toBe("pppoe1");
    expect(checkPlan(await loadPortsConfig(path))).toEqual([]);
  } finally { await rm(dir, { recursive: true }); }
});
it("says why a line won't connect", () => {
  expect(why("Connect: pppoe1\nCHAP authentication failed: wrong\nConnection terminated.")).toBe("password");
  expect(why("Timeout waiting for PADO packets\nUnable to complete PPPoE Discovery")).toBe("silent");
  expect(why("CHAP authentication failed\nlocal  IP address 100.64.0.2")).toBe(null);
});
it("describes the change without the password", () => {
  const was = firstBootPlan(["port1", "port2", "port3", "port4", "port5", "port6"], z), text = describeChanges(was, plan()).join("\n");
  expect(text).toContain("PPPoE as hotel@isp.example");
  expect(text).not.toContain(KEY);
});

function fixture() {
  const c = plan(), ran: string[] = [], asked: string[][] = [];
  let routes = [{ dst: "default", gateway: "192.168.8.1", dev: "port4", table: "12404" }, { dst: "default", dev: "pppoe1", table: "12401" }], rules: string[] = [], table = "";
  const addresses: Record<string, string> = { pppoe1: "100.64.0.2", port4: "192.168.8.20" }, dead = new Set<string>();
  const run = async (cmd: string, args: string[]) => {
    const line = [cmd, ...args].join(" "), out = (stdout: string) => ({ stdout, stderr: "" });
    if (line.startsWith("ip -j -4 addr")) return out(JSON.stringify(Object.entries(addresses).map(([ifname, local]) => ({ ifname, addr_info: [{ local, scope: "global" }] }))));
    if (line.startsWith("ip -j -4 route")) return out(JSON.stringify(routes));
    if (args.includes("rule")) {
      if (args[2] === "del") rules = rules.filter(r => !r.startsWith("priority " + args[4] + " "));
      if (args[2] === "add") rules.push(line.slice(15));
      return out(rules.join("\n"));
    }
    if (args.includes("replace") || args.includes("flush")) { ran.push(line); table = args.includes("flush") ? "" : line; }
    return out(table);
  };
  const manager = new Uplinks({ run }, async (ports) => { asked.push(ports.map((p) => p.portId + " " + p.from)); return ports.map((p) => (dead.has(p.portId) ? null : 10)); }, 0);
  const tick = async (n = 1) => { while (n--) await manager.refresh(c); return manager.snapshot().links.filter((l) => l.active).map((l) => l.id); };
  return { c, ran, asked, tick, dead, addresses, manager, rules: () => rules, gateway: (v: string) => { routes = routes.map((r) => (r.dev === "port4" ? { ...r, gateway: v } : r)); } };
}
it("uses the address and router each line has now, and follows them when they change", async () => {
  const f = fixture();
  expect(await f.tick()).toEqual(["port1"]);
  expect(f.asked[0]).toEqual(["port1 100.64.0.2", "port4 192.168.8.20"]);
  expect(f.ran.at(-1)).toMatch(/metric 42 nexthop dev pppoe1 weight 1$/);
  // Traffic that starts from a line's own address leaves on that line: speed tests and VPN replies.
  expect(f.rules()).toContain("priority 12321 from 100.64.0.2 lookup 12401 proto 196");
  expect(f.rules()).toContain("priority 12324 from 192.168.8.20 lookup 12404 proto 196");
  f.dead.add("port1");
  expect(await f.tick(2)).toEqual(["port4"]);
  expect(f.ran.at(-1)).toMatch(/nexthop via 192\.168\.8\.1 dev port4 weight 1 onlink$/);
  f.gateway("192.168.8.254"); f.addresses.port4 = "192.168.8.99";
  f.dead.add("port4"); await f.tick(); f.dead.delete("port4"); await f.tick();
  expect(f.ran.at(-1)).toContain("via 192.168.8.254 dev port4");
  expect(f.rules()).toContain("priority 12324 from 192.168.8.99 lookup 12404 proto 196");
});
it("treats a line without an address as down, and asks nothing through it", async () => {
  const f = fixture(); delete f.addresses.pppoe1;
  expect(await f.tick()).toEqual(["port4"]);
  expect(f.asked[0]).toEqual(["port4 192.168.8.20"]);
  expect(f.manager.snapshot().links[0]).toMatchObject({ id: "port1", healthy: false });
  f.addresses.pppoe1 = "100.64.0.3";
  expect(await f.tick(4)).toEqual(["port1"]);
});

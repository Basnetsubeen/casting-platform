import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { Enforcer } from "../src/enforcer.js";
import { guestEntries, guestNetworks, nftRuleset, tcSetupCommands } from "../src/generators.js";
import { FakeRunner } from "./fake-runner.js";

const A = { mac: "aa:bb:cc:dd:ee:01", ip: "10.10.20.37", downKbps: 10000, upKbps: 5000 };
const B = { mac: "aa:bb:cc:dd:ee:02", ip: "10.10.20.38", downKbps: 10000, upKbps: 5000 };
const ports = [{ role: "WAN", interfaceName: "port1" }, { role: "HOTSPOT", interfaceName: "port2" }];
const nets = (six: string[], more = {}) => guestNetworks(guestEntries([ports[0], { ...ports[1], ...more }], undefined, [], six));

it("changes nothing for a guest network without IPv6", () => {
  expect(nftRuleset(nets([]), [A])).not.toContain("icmpv6");
  expect(tcSetupCommands(nets([])[0]).flat()).not.toContain("ipv6");
});
it("sends IPv6 uploads through the same limits", () =>
  expect(tcSetupCommands(nets(["port2"])[0]).map((c) => c.join(" "))).toContain("tc filter add dev port2 parent ffff: protocol ipv6 u32 match u32 0 0 action mirred egress redirect dev ifb-guest"));
it("only stops blocked devices where nobody signs in", () =>
  expect(nftRuleset(nets(["port2"], { signIn: false }), [], [A.mac])).not.toContain("icmpv6"));

describe("signing in", () => {
  let dir: string, runner: FakeRunner, enforcer: Enforcer;
  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "portal-six-"));
    runner = new FakeRunner();
    enforcer = new Enforcer(runner, async () => guestEntries(ports, undefined, [], ["port2"]), { nftPath: path.join(dir, "portal.nft"), dnsmasqConfPath: path.join(dir, "dnsmasq.conf"), leasesPath: path.join(dir, "leases"), stateDir: dir });
    await enforcer.start();
    runner.take();
  });
  const rules = () => readFileSync(path.join(dir, "portal.nft"), "utf8");
  const open = () => /set six \{[^}]*?elements = \{ ([^}]*) \}/.exec(rules())?.[1] ?? "";
  it("turns unknown devices away at once, so their sign-in page opens over IPv4", () => {
    expect(rules()).toContain('iifname "port2" oifname "port1" meta nfproto ipv6 ether saddr != @six meta l4proto tcp reject with tcp reset');
    expect(open()).toBe("");
  });
  it("opens IPv6 for a device only when its speed limit counts for it", async () => {
    await enforcer.apply([A]);
    const calls = runner.take(), class_ = calls.findIndex((c) => c.startsWith("tc class add dev port2"));
    for (const [dev, side] of [["port2", "dst_mac"], ["ifb-guest", "src_mac"]]) {
      const at = calls.indexOf(`tc filter add dev ${dev} parent 1: protocol ipv6 prio 3 handle 0x25 flower ${side} ${A.mac} flowid 1:25`);
      expect(at).toBeGreaterThan(class_);
    }
    expect(open()).toBe(A.mac);
    runner.failOn = (c) => c.includes("flower") && c.includes(B.mac);
    await enforcer.apply([A, B]);
    expect(open()).toBe(A.mac);
    expect(rules()).toContain(`${B.mac} . ${B.ip}`);
  });
  it("closes it with the sign-in, and lets go of the limit in the order the kernel needs", async () => {
    await enforcer.apply([A]);
    runner.take();
    await enforcer.apply([]);
    const calls = runner.take();
    expect(open()).toBe("");
    const filter = calls.indexOf("tc filter del dev port2 parent 1: protocol ipv6 prio 3 handle 0x25 flower");
    expect(filter).toBeGreaterThanOrEqual(0);
    expect(filter).toBeLessThan(calls.indexOf("tc class del dev port2 classid 1:25"));
  });
  it("follows a device to its new address, and one address to its new device", async () => {
    await enforcer.apply([A]);
    await enforcer.apply([{ ...A, ip: B.ip }]);
    expect(runner.take()).toContain(`tc filter add dev port2 parent 1: protocol ipv6 prio 3 handle 0x26 flower dst_mac ${A.mac} flowid 1:26`);
    await enforcer.apply([{ ...B, ip: B.ip }]);
    const calls = runner.take();
    expect(calls).toContain(`tc filter add dev port2 parent 1: protocol ipv6 prio 3 handle 0x26 flower dst_mac ${B.mac} flowid 1:26`);
    expect(open()).toBe(B.mac);
  });
  it("counts a device with two addresses once, and does nothing when nothing changed", async () => {
    const twice = [A, { ...A, ip: B.ip }];
    await enforcer.apply(twice);
    expect(runner.take().filter((c) => c.includes("flower") && c.includes("add dev port2"))).toHaveLength(1);
    await enforcer.apply(twice);
    expect(runner.take().filter((c) => c.startsWith("tc"))).toEqual([]);
  });
});
it("never mistakes an IPv6 neighbour for a guest's address", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "portal-six-")), runner = new FakeRunner();
  writeFileSync(path.join(dir, "leases"), "");
  const enforcer = new Enforcer(runner, async () => ports, { nftPath: path.join(dir, "p.nft"), dnsmasqConfPath: path.join(dir, "d.conf"), leasesPath: path.join(dir, "leases"), stateDir: dir });
  await enforcer.start();
  runner.answers = [{ prefix: "ip -j neigh", stdout: JSON.stringify(["fe80::1", A.ip].map((dst) => ({ dst, lladdr: A.mac, state: ["REACHABLE"] }))) }];
  expect(await enforcer.ipOf(A.mac)).toBe(A.ip);
  expect(await enforcer.lookup(A.ip)).toBe(A.mac);
});

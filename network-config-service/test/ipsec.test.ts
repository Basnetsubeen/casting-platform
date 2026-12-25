import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeChanges } from "../src/describe.js";
import { firstBootPlan } from "../src/gateway.js";
import { generateNetworkdFiles } from "../src/generators/networkd.js";
import { generateNftablesRuleset } from "../src/generators/nftables.js";
import { parseTunnels, saveTunnelKey, swanctl, TunnelKeys, writeTunnels } from "../src/ipsec.js";
import { checkPlan } from "../src/plan.js";
import { DEFAULT_ZONE_CONFIG as zones, type PortsConfig } from "../src/types.js";

const KEY = "a".repeat(32);
const plan = (more: object = {}): PortsConfig => ({
  ...firstBootPlan(["port1", "port2", "port3", "port4", "port5"], zones),
  tunnels: [{ id: 1, name: "Head office", remote: "198.51.100.9", key: KEY, networks: ["172.20.0.0/16"], access: ["port5"], ...more }],
}) as PortsConfig;

describe("IPsec links", () => {
  it("accepts a link and refuses ones that can't work", () => {
    expect(checkPlan(plan())).toEqual([]);
    expect(checkPlan(plan({ remote: "vpn.example.com", theirId: "fw.example.com", ourId: "hotel.example.com" }))).toEqual([]);
    expect(checkPlan(plan({ access: ["port2"] })).join()).toContain("can't open the guest network");
    expect(checkPlan(plan({ access: [] })).length).toBe(1);
    expect(checkPlan(plan({ networks: ["10.10.40.0/24"] })).join()).toContain("overlaps");
    // Without an address the other side has to say who it is.
    expect(checkPlan(plan({ remote: undefined })).join()).toContain("their ID");
    // Nothing that could break out of the settings file.
    for (const bad of ["a b", 'x"y', "a}\nb", "a#b"]) expect(checkPlan(plan({ theirId: bad })).length).toBeGreaterThan(0);
    const two = plan(); two.tunnels!.push({ ...two.tunnels![0], networks: ["172.21.0.0/16"], name: "Other" });
    expect(checkPlan(two).length).toBeGreaterThan(0);
  });
  it("makes one interface and route for each link", () => {
    const files = Object.fromEntries(generateNetworkdFiles(plan(), zones).map((f) => [f.filename, f.content]));
    expect(files["35-ipsec1.netdev"]).toContain("Kind=xfrm");
    expect(files["35-ipsec1.netdev"]).toContain("InterfaceId=1001");
    expect(files["35-ipsec1.network"]).toContain("Destination=172.20.0.0/16");
  });
  it("opens the link's own networks and nothing else", () => {
    const rules = generateNftablesRuleset(plan(), zones);
    expect(rules).toContain('iifname "ipsec1" oifname "port5" ip saddr { 172.20.0.0/16 } ip daddr 10.10.40.0/24 accept;');
    expect(rules).toContain('iifname "port5" oifname "ipsec1" ip saddr 10.10.40.0/24 ip daddr { 172.20.0.0/16 } accept;');
    // Only the other side may knock.
    expect(rules).toContain('iifname "port1" ip saddr { 198.51.100.9 } udp dport { 500, 4500 } accept');
    expect(generateNftablesRuleset(plan({ remote: "vpn.example.com" }), zones)).toContain('iifname "port1" udp dport { 500, 4500 } accept');
    expect(generateNftablesRuleset(firstBootPlan(["port1", "port2", "port3", "port4", "port5"], zones), zones)).not.toContain("4500");
  });
  it("writes settings with the key encoded, and refuses a key it does not have", () => {
    const text = swanctl(plan({ theirId: "fw.example.com" }), { [KEY]: 'odd "key" }' })!;
    expect(text).toContain("remote_addrs = 198.51.100.9");
    expect(text).toContain("local_ts = 10.10.40.0/24");
    expect(text).toContain("remote_ts = 172.20.0.0/16");
    expect(text).toContain("secret = 0s" + Buffer.from('odd "key" }').toString("base64"));
    expect(text).not.toContain("odd");
    expect(() => swanctl(plan(), {})).toThrow(/key/);
    expect(swanctl(firstBootPlan(["port1", "port2", "port5"], zones), {})).toBeNull();
  });
  it("waits for a side whose address is not known", () => {
    const text = swanctl(plan({ remote: undefined, theirId: "branch.example.com" }), { [KEY]: "x".repeat(20) })!;
    expect(text).toContain("remote_addrs = %any");
    expect(text).toContain("start_action = none");
  });
  it("keeps keys in their own private file and never changes one", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ipsec-"));
    try {
      const path = join(dir, "keys.json");
      const own = await saveTunnelKey(undefined, path), typed = await saveTunnelKey("their-long-shared-key", path);
      expect(own.secret!.length).toBeGreaterThanOrEqual(40);
      // A key the person typed is not repeated.
      expect(typed).toEqual({ key: typed.key });
      expect(typed.key).toMatch(/^[a-f0-9]{32}$/);
      expect((await TunnelKeys(path))[typed.key]).toBe("their-long-shared-key");
      expect((await stat(path)).mode & 0o077).toBe(0);
      const conf = join(dir, "ipsec.conf"), config = plan({ key: typed.key });
      expect(await writeTunnels(config, conf, path)).toBe(true);
      expect(await writeTunnels(config, conf, path)).toBe(false);
      expect((await stat(conf)).mode & 0o077).toBe(0);
      expect(await writeTunnels({ ...config, tunnels: undefined }, conf, path)).toBe(true);
      await expect(readFile(conf)).rejects.toThrow();
    } finally { await rm(dir, { recursive: true }); }
  });
  it("describes a change without the key", () => {
    const was = firstBootPlan(["port1", "port2", "port3", "port4", "port5"], zones);
    const text = describeChanges(was, plan()).join("\n");
    expect(text).toContain("Head office");
    expect(text).not.toContain(KEY);
    expect(describeChanges(plan(), plan({ key: "b".repeat(32) })).join()).toContain("new key");
  });
  it("says whether a link is up and, if not, why", () => {
    const sas = "list-sa event {link-1 {uniqueid=3 version=2 state=ESTABLISHED local-host=198.51.100.2 established=125 child-sas {net-7 {name=net uniqueid=7 state=INSTALLED bytes-in=1200 packets-in=9 bytes-out=3400 packets-out=11 install-time=125}}}}\nlist-sas reply {}\n";
    expect(parseTunnels([1], sas, "")).toEqual([{ id: 1, up: true, seconds: 125, rx: 1200, tx: 3400, reason: null }]);
    const log = "08[IKE] <link-1|4> received AUTHENTICATION_FAILED notify error\n09[IKE] <link-2|5> received NO_PROPOSAL_CHOSEN notify error\n10[IKE] <link-3|6> giving up after 5 retransmits\n11[IKE] <link-4|7> received TS_UNACCEPTABLE notify, no CHILD_SA built\n";
    const why = parseTunnels([1, 2, 3, 4, 5], "list-sas reply {}\n", log).map((t) => t.reason);
    expect(why).toEqual(["key", "settings", "silent", "networks", null]);
  });
});

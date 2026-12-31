import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import snmpLib from "net-snmp";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { Equipment } from "../src/equipment.js";
import { openSnmp, SnmpRefused, type Snmp } from "../src/snmp.js";

type Tree = Record<string, unknown>;
const IF = "1.3.6.1.2.1.2.2.1.", IFX = "1.3.6.1.2.1.31.1.1.1.", LLDP = "1.0.8802.1.1.2.1.", MAC = Buffer.from("aabbcc000001", "hex");
const macIndex = [...MAC].join(".");
/** One interface of a switch, as it reports it. */
const port = (i: number, name: string, o: { up?: boolean; mbps?: number; in?: number; out?: number; errors?: number; duplex?: number } = {}): Tree => ({
  [IF + "2." + i]: name, [IF + "3." + i]: 6, [IF + "7." + i]: 1, [IF + "8." + i]: o.up === false ? 2 : 1, [IF + "14." + i]: o.errors ?? 0, [IF + "20." + i]: 0,
  [IFX + "1." + i]: name, [IFX + "18." + i]: "", [IFX + "15." + i]: o.mbps ?? 1000, [IFX + "6." + i]: big(o.in ?? 0), [IFX + "10." + i]: big(o.out ?? 0), ["1.3.6.1.2.1.10.7.2.1.19." + i]: o.duplex ?? 3,
});
const big = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
const sys = (name: string, seconds = 1000): Tree => ({ "1.3.6.1.2.1.1.1.0": "Example switch", "1.3.6.1.2.1.1.3.0": seconds * 100, "1.3.6.1.2.1.1.5.0": name, "1.3.6.1.2.1.1.6.0": "Floor 1 riser" });
/** The switch hears a neighbour on a port. */
const hears = (p: number, name: string, ip: string, cap = 0x20): Tree => ({
  [LLDP + "3.7.1.3." + p]: "gi" + p, [LLDP + "4.1.1.9.0." + p + ".1"]: name, [LLDP + "4.1.1.8.0." + p + ".1"]: "uplink", [LLDP + "4.1.1.12.0." + p + ".1"]: Buffer.from([cap, 0]), [`${LLDP}4.2.1.3.0.${p}.1.1.4.${ip}`]: 2,
});
const learned = (i: number, mac = macIndex): Tree => ({ ["1.3.6.1.2.1.17.1.4.1.2." + i]: i, ["1.3.6.1.2.1.17.7.1.2.2.1.2.30." + mac]: i });

function network() {
  const trees = new Map<string, Tree | Error>(), asked: string[] = [];
  const open = (to: { address: string }): Snmp => {
    asked.push(to.address);
    const tree = trees.get(to.address), fail = () => { if (!tree) throw new Error("timeout"); if (tree instanceof Error) throw tree; return tree; };
    return {
      get: async (oids) => { const t = fail(); return oids.map((o) => t[o] ?? null); },
      walk: async (oid) => { const t = fail(); return new Map(Object.entries(t).filter(([k]) => k.startsWith(oid + ".")).map(([k, v]) => [k.slice(oid.length + 1), v])); },
      close: () => undefined,
    };
  };
  const clock = { now: Date.parse("2026-12-24T10:00:00Z") }, file = path.join(mkdtempSync(path.join(tmpdir(), "eq-")), "equipment.json");
  const guest = { networks: ["10.10.20.0/24"] as string[] | null };
  const make = () => new Equipment(file, { open, guestNetworks: async () => guest.networks, now: () => clock.now });
  return { trees, asked, clock, file, guest, make };
}
const V3 = { version: "3", user: "monitor", auth: "sha256", authKey: "auth-secret-1", priv: "aes", privKey: "priv-secret-1" } as const;
const add = (e: Equipment, address: string, name = "Switch " + address, o: object = {}) => e.add({ name, kind: "switch", address, ...V3, ...o });

describe("switches and access points", () => {
  it("persists the as-built record across restarts and refuses unsafe document links", async () => {
    const n=network(), e=n.make();
    n.trees.set("10.10.10.2",sys("edge"));
    const row=await add(e,"10.10.10.2","Edge",{kind:"gateway"});
    const asBuilt={tag:"Rack 06", notes:"Patch panel 4", document:"https://docs.example/site/edge"};
    await e.change(row.id,{asBuilt,kind:"isp"});
    const next=n.make();
    await next.load();
    expect(next.view().items[0]).toMatchObject({kind:"isp",asBuilt});
    for(const document of ["javascript:alert(1)","https://name:pass@example.org/", "https://docs.example/?token=yes"])
      await expect(e.change(row.id,{asBuilt:{...asBuilt,document}})).rejects.toThrow();
  });
  it("reads a switch and never gives its passwords back", async () => {
    const n = network(), e = n.make();
    n.trees.set("10.10.10.2", { ...sys("core"), ...port(1, "gi1"), ...port(2, "gi2", { up: false }) });
    const one = await add(e, "10.10.10.2", "Core switch");
    expect(one).toMatchObject({ name: "Core switch", status: "online", system: { name: "core", uptime: 1000 }, ports: { total: 2, up: 1 }, user: "monitor", version: "3" });
    expect(JSON.stringify([one, e.view(), e.detail(one.id)])).not.toMatch(/secret/);
    expect(statSync(n.file).mode & 0o777).toBe(0o600);
    expect(readFileSync(n.file, "utf8")).toContain("auth-secret-1");
  });

  it("asks only equipment on the hotel's own networks", async () => {
    const n = network(), e = n.make();
    await expect(add(e, "8.8.8.8")).rejects.toThrow(/private/i);
    await expect(add(e, "10.10.20.9")).rejects.toThrow(/guest/i);
    n.guest.networks = null;
    await expect(add(e, "10.10.10.2")).rejects.toThrow(/guest networks/i);
    expect(n.asked).toEqual([]);
  });

  it("works out speed and errors from counters, and nothing right after a restart", async () => {
    const n = network(), e = n.make();
    n.trees.set("10.10.10.2", { ...sys("core", 1000), ...port(1, "gi1", { in: 0, out: 0 }) });
    const { id } = await add(e, "10.10.10.2");
    n.clock.now += 60_000;
    n.trees.set("10.10.10.2", { ...sys("core", 1060), ...port(1, "gi1", { in: 750_000_000, out: 75_000_000, errors: 600 }) });
    await e.poll();
    expect(e.detail(id)!.list[0]).toMatchObject({ name: "gi1", inMbps: 100, outMbps: 10, errors: 600 });
    expect(e.view().items[0].issues.map((i) => i.id)).toContain("errors:1");
    n.clock.now += 60_000;
    n.trees.set("10.10.10.2", { ...sys("core", 5), ...port(1, "gi1", { in: 10, out: 10 }) });
    await e.poll();
    expect(e.detail(id)!.list[0]).toMatchObject({ inMbps: null, errors: null });
    expect(e.events()[0]).toMatchObject({ kind: "restarted", equipment: id });
  });

  it("keeps the last speed when read again at once, instead of dividing by a moment", async () => {
    const n = network(), e = n.make(), at = (seconds: number, bytes: number) => n.trees.set("10.10.10.2", { ...sys("core", seconds), ...port(1, "gi1", { in: bytes }) });
    at(1000, 0);
    const { id } = await add(e, "10.10.10.2");
    n.clock.now += 60_000; at(1060, 750_000_000); await e.poll();
    n.clock.now += 50; at(1060, 780_000_000); await e.recheck(id);
    expect(e.detail(id)!.list[0]).toMatchObject({ inMbps: 100, history: [[expect.any(Number), 100, 0]] });
    n.clock.now += 59_950; at(1120, 1_500_000_000); await e.poll();
    expect(e.detail(id)!.list[0]).toMatchObject({ inMbps: 100 });
  });

  it("measures what each cable between equipment carries now, and claims nothing before that", async () => {
    const n = network(), e = n.make();
    const at = (uptime: number, bytes: number) => n.trees.set("10.10.10.2", { ...sys("core", uptime), ...port(1, "gi1", { in: bytes, out: bytes / 2 }), ...hears(1, "floor-1", "10.10.10.3") });
    at(1000, 0); await add(e, "10.10.10.2", "Core");
    expect(e.view().links[0].mbps).toBeUndefined();
    n.clock.now += 60_000; at(1060, 750_000_000); await e.poll();
    expect(e.view().links[0].mbps).toBe(150);
  });

  it("calls it offline after three misses, and counts the day", async () => {
    const n = network(), e = n.make();
    n.trees.set("10.10.10.2", { ...sys("core"), ...port(1, "gi1") });
    const { id } = await add(e, "10.10.10.2", "Core switch");
    n.trees.delete("10.10.10.2");
    for (let i = 0; i < 2; i++) { n.clock.now += 60_000; await e.poll(); }
    expect(e.view().items[0].status).toBe("online");
    expect(e.health()).toEqual({ total: 1, offline: 0, faults: 0, unknown: 0 });
    n.clock.now += 60_000; await e.poll();
    expect(e.view().items[0]).toMatchObject({ status: "offline", ports: null });
    expect(e.health()).toMatchObject({ offline: 1 });
    expect(e.events()[0]).toMatchObject({ kind: "down", name: "Core switch" });
    expect(e.days(7)[id]).toEqual([[expect.stringMatching(/^2026-12-2\d$/), 4, 1]]);
  });

  it("says so when one never answered, or refuses the password", async () => {
    const n = network(), e = n.make();
    await add(e, "10.10.10.3");
    for (let i = 0; i < 4; i++) { n.clock.now += 60_000; await e.poll(); }
    expect(e.view().items[0]).toMatchObject({ status: "unknown", problem: expect.stringMatching(/no answer/i) });
    expect(e.health()).toMatchObject({ offline: 0, unknown: 1 });
    n.trees.set("10.10.10.3", new SnmpRefused("bad user"));
    await e.poll();
    expect(e.view().items[0]).toMatchObject({ status: "unknown", problem: expect.stringMatching(/refused/i) });
  });

  it("finds the socket a device is plugged into, behind the access point it uses", async () => {
    const n = network(), e = n.make();
    n.trees.set("10.10.10.2", { ...sys("core"), ...port(1, "gi1"), ...hears(1, "floor-1", "10.10.10.3"), ...learned(1), ["1.3.6.1.2.1.17.7.1.2.2.1.2.30.1.2.3.4.5.6"]: 1 });
    n.trees.set("10.10.10.3", { ...sys("floor-1"), ...port(7, "gi7"), ...port(8, "gi8"), ...learned(7), ...hears(7, "ap-1", "10.10.10.9", 0x10) });
    const core = await add(e, "10.10.10.2", "Core"), floor = await add(e, "10.10.10.3", "Floor 1");
    expect(e.where(["AA:BB:CC:00:00:01", "00:00:00:00:00:99"])).toEqual({ "AA:BB:CC:00:00:01": { equipment: floor.id, name: "Floor 1", port: "gi7", label: "", through: "ap-1" } });
    expect(e.view().links).toContainEqual({ from: core.id, port: "gi1", to: floor.id, name: "Floor 1", kind: "switch" });
    expect(e.view().suggested).toEqual([{ address: "10.10.10.9", name: "ap-1", kind: "ap", from: floor.id, on: "Floor 1", port: "gi7" }]);
  });

  it("remembers what was plugged in after a switch stops, so its faults can be explained", async () => {
    const n = network(), e = n.make();
    n.trees.set("10.10.10.2", { ...sys("core"), ...port(1, "gi1"), ...hears(1, "floor-1", "10.10.10.3") });
    n.trees.set("10.10.10.3", { ...sys("floor-1"), ...port(7, "gi7"), ...learned(7) });
    await add(e, "10.10.10.2", "Core"); const floor = await add(e, "10.10.10.3", "Floor 1");
    n.trees.delete("10.10.10.3");
    for (let i = 0; i < 3; i++) { n.clock.now += 60_000; await e.poll(); }
    expect(e.view().items[1]).toMatchObject({ status: "offline", ports: null });
    expect(e.where(["AA:BB:CC:00:00:01"])).toEqual({ "AA:BB:CC:00:00:01": { equipment: floor.id, name: "Floor 1", port: "gi7", label: "" } });
    expect(e.view().links).toContainEqual(expect.objectContaining({ port: "gi1", to: floor.id }));
  });

  it("adds a neighbour it found with the same sign-in", async () => {
    const n = network(), e = n.make();
    n.trees.set("10.10.10.2", { ...sys("core"), ...port(1, "gi1"), ...hears(1, "ap-1", "10.10.10.9", 0x10) });
    n.trees.set("10.10.10.9", { ...sys("ap-1"), ...port(1, "eth0") });
    await add(e, "10.10.10.2");
    expect(await e.accept("10.10.10.9")).toMatchObject({ name: "ap-1", kind: "ap", status: "online", user: "monitor" });
    expect(e.view().suggested).toEqual([]);
    await expect(e.accept("10.10.10.77")).rejects.toThrow(/no longer/i);
  });

  it("names the cable faults: half duplex, slow uplink, lost uplink, a full power budget", async () => {
    const n = network(), e = n.make(), poe = "1.3.6.1.2.1.105.1.3.1.1.";
    n.trees.set("10.10.10.2", { ...sys("core"), ...port(1, "gi1", { mbps: 100 }), ...port(2, "gi2", { duplex: 2 }), ...hears(1, "floor-1", "10.10.10.3"), [poe + "2.1"]: 370, [poe + "4.1"]: 350 });
    await add(e, "10.10.10.2");
    expect(e.view().items[0].issues.map((i) => i.id).sort()).toEqual(["duplex:2", "power:1", "slow:1"]);
    n.clock.now += 60_000;
    n.trees.set("10.10.10.2", { ...sys("core", 1060), ...port(1, "gi1", { up: false }) });
    await e.poll();
    expect(e.view().items[0].issues).toMatchObject([{ id: "uplink:1", text: expect.stringContaining("floor-1") }]);
  });

  it("keeps its list, days and events over a restart", async () => {
    const n = network(), e = n.make();
    n.trees.set("10.10.10.2", { ...sys("core"), ...port(1, "gi1") });
    const { id } = await add(e, "10.10.10.2", "Core");
    await e.save();
    const again = n.make(); await again.load();
    expect(again.view().items).toMatchObject([{ id, name: "Core", status: "unknown" }]);
    expect(Object.keys(again.days(7))).toEqual([id]);
    await again.change(id, { name: "Main switch" });
    expect(again.view().items[0]).toMatchObject({ name: "Main switch", status: "online" });
    expect(await again.remove(id)).toBe(true);
    expect(again.view().items).toEqual([]);
  });

  it("serves it, refusing a bad request with a reason", async () => {
    const n = network(), e = n.make();
    n.trees.set("10.10.10.2", { ...sys("core"), ...port(1, "gi1") });
    const app = buildApp({ store: { resolve: () => undefined } as never, monitor: {} as never, equipment: e, logger: false });
    const post = (payload: object) => app.inject({ method: "POST", url: "/equipment", payload });
    expect((await post({ name: "x", kind: "switch", address: "10.10.10.2", ...V3, authKey: "short" })).json().message).toMatch(/8 characters/);
    expect((await post({ name: "x", kind: "switch", address: "10.10.10.2", ...V3 })).statusCode).toBe(201);
    expect((await post({ name: "y", kind: "switch", address: "10.10.10.2", ...V3 })).statusCode).toBe(409);
    expect((await app.inject("/equipment")).json().items).toHaveLength(1);
    expect((await app.inject("/health")).json()).toEqual({ ok: true, equipment: { total: 1, offline: 0, faults: 0, unknown: 0 } });
  });
});

describe("the real protocol", () => {
  it("signs in with encrypted SNMPv3, and reads nothing with a wrong password", async () => {
    const PORT = 16161, agent = snmpLib.createAgent({ port: PORT, address: "127.0.0.1", disableAuthorization: false, accessControlModelType: 0 } as never, () => undefined);
    agent.getAuthorizer().addUser({ name: "monitor", level: 3, authProtocol: snmpLib.AuthProtocols.sha256, authKey: "auth-secret-1", privProtocol: snmpLib.PrivProtocols.aes, privKey: "priv-secret-1" } as never);
    agent.registerProvider({ name: "sysName", type: snmpLib.MibProviderType.Scalar, oid: "1.3.6.1.2.1.1.5", scalarType: snmpLib.ObjectType.OctetString, maxAccess: snmpLib.MaxAccess["read-only"] } as never);
    agent.getMib().setScalarValue("sysName", "core");
    const to = { address: "127.0.0.1", port: PORT, ...V3 }, quick = { timeout: 400, retries: 0 };
    try {
      const good = openSnmp(to, quick);
      expect(String((await good.get(["1.3.6.1.2.1.1.5.0"]))[0])).toBe("core");
      expect([...(await good.walk("1.3.6.1.2.1.1.5")).keys()]).toEqual(["0"]);
      good.close();
      const bad = openSnmp({ ...to, authKey: "wrong-secret-1" }, quick);
      // test/snmpd.sh checks that a real switch's refusal is told apart from silence. This agent never refuses, it only stays silent.
      await expect(bad.get(["1.3.6.1.2.1.1.5.0"])).rejects.toThrow();
      bad.close();
    } finally { agent.close(); }
  });
});

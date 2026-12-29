import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Equipment } from "../src/equipment.js";
import { SnmpRefused, type Snmp } from "../src/snmp.js";
import { holds, withPort } from "../src/vlans.js";

const IF = "1.3.6.1.2.1.2.2.1.", IFX = "1.3.6.1.2.1.31.1.1.1.", LLDP = "1.0.8802.1.1.2.1.", Q = "1.3.6.1.2.1.17.7.1.4.", OWN = "02:AA:00:00:00:01", IDX = "2.170.0.0.0.1";
const NETS = [{ vlan: 20, name: "Guest Wi-Fi", guest: true }, { vlan: 30, name: "TV network", guest: false }];
type Cable = { to?: string; ip?: string; ap?: boolean; own?: boolean; up?: boolean };
type Box = { cables: Record<number, Cable>; vlans: Record<number, number[]> | null; readOnly?: boolean; silent?: boolean; stubborn?: boolean };
const bits = (ports: number[]) => ports.reduce((b, p) => withPort(b, p, true), Buffer.alloc(3));

/** Switches with a table of networks for each socket. Bridge port n is interface 100 + n, as on many real ones. */
function hotel(boxes: Record<string, Box>) {
  const tree = (ip: string) => {
    const b = boxes[ip], t: Record<string, unknown> = { "1.3.6.1.2.1.1.3.0": 100_000, "1.3.6.1.2.1.1.5.0": ip };
    for (let n = 1; n <= 24; n++) {
      const c = b.cables[n], i = 100 + n;
      Object.assign(t, { [IF + "2." + i]: "gi" + n, [IF + "3." + i]: 6, [IF + "7." + i]: 1, [IF + "8." + i]: c && c.up !== false ? 1 : 2, [IFX + "1." + i]: "gi" + n, ["1.3.6.1.2.1.17.1.4.1.2." + n]: i });
      if (c?.own) t["1.3.6.1.2.1.17.7.1.2.2.1.2.1." + IDX] = n;
      if (c?.to) Object.assign(t, { [LLDP + "3.7.1.3." + n]: "gi" + n, [`${LLDP}4.1.1.9.0.${n}.1`]: c.to, [`${LLDP}4.1.1.12.0.${n}.1`]: Buffer.from([c.ap ? 0x10 : 0x20, 0]), [`${LLDP}4.2.1.3.0.${n}.1.1.4.${c.ip}`]: 2 });
    }
    for (const [v, ports] of Object.entries(b.vlans ?? {})) Object.assign(t, { [`${Q}2.1.4.0.${v}`]: bits(ports), [`${Q}3.1.2.${v}`]: bits(ports), [`${Q}3.1.3.${v}`]: bits([]), [`${Q}3.1.4.${v}`]: bits([]) });
    return t;
  };
  const sets: string[] = [], open = ({ address }: { address: string }): Snmp => {
    const b = boxes[address]; if (!b || b.silent) { const no = async () => { throw new Error("timeout"); }; return { get: no, walk: no, set: no, close: () => undefined }; }
    return { get: async (o) => o.map((k) => tree(address)[k] ?? null), walk: async (oid) => new Map(Object.entries(tree(address)).filter(([k]) => k.startsWith(oid + ".")).map(([k, v]) => [k.slice(oid.length + 1), v])), close: () => undefined,
      set: async (oid, value) => { if (b.readOnly) throw new SnmpRefused("no access"); sets.push(oid); if (!b.stubborn) b.vlans![Number(oid.split(".").pop())] = Array.from({ length: 24 }, (_, i) => i + 1).filter((p) => holds(value as Buffer, p)); } };
  };
  const clock = { now: 1_800_000_000_000 }, e = new Equipment(path.join(mkdtempSync(path.join(tmpdir(), "vl-")), "e.json"), { open, guestNetworks: async () => ["10.10.20.0/24"], own: () => OWN, now: () => clock.now });
  const add = (address: string, name: string, o: object = {}) => e.add({ name, kind: "switch", address, version: "3", user: "u", auth: "sha256", authKey: "auth-secret-1", priv: "aes", privKey: "priv-secret-1", networks: true, ...o } as never);
  return { boxes, sets, clock, e, add, found: () => e.carries(NETS).found.map((f) => [f.kind, f.name, f.port, f.vlan]) };
}
const two = () => hotel({
  "10.10.10.2": { cables: { 1: { own: true }, 24: { to: "Floor 1", ip: "10.10.10.3" }, 2: { to: "AP a", ip: "10.10.10.21", ap: true } }, vlans: { 20: [1, 2, 24], 30: [1, 24] } },
  "10.10.10.3": { cables: { 24: { to: "Core", ip: "10.10.10.2", own: true }, 1: { to: "AP b", ip: "10.10.10.22", ap: true }, 2: { to: "AP c", ip: "10.10.10.23", ap: true }, 5: {} }, vlans: { 20: [1, 2, 24], 30: [5, 24] } },
});
const both = async (h: ReturnType<typeof two>, o?: object) => { await h.add("10.10.10.2", "Core", o); await h.add("10.10.10.3", "Floor 1", o); };

describe("networks across switches", () => {
  it("reads and writes one socket's bit the way switches count them", () => {
    const b = withPort(Buffer.alloc(3), 9, true);
    expect([...b]).toEqual([0, 0x80, 0]);
    expect([holds(b, 9), holds(b, 8), holds(b, 40)]).toEqual([true, false, false]);
    expect([...withPort(withPort(b, 1, true), 9, false)]).toEqual([0x80, 0, 0]);
    expect(withPort(Buffer.alloc(1), 24, true)).toHaveLength(3);
  });

  it("finds nothing where every network reaches the sockets that use it", async () => {
    const h = two(); await both(h);
    expect(h.e.carries(NETS)).toEqual({ found: [], networks: [{ ...NETS[0], switches: 2, points: 3 }, { ...NETS[1], switches: 2, points: 0 }], read: 2, unread: [], points: 3 });
    expect(h.e.detail(h.e.view().items[1].id)!.list.find((p) => p.name === "gi5")).toMatchObject({ networks: [30] });
  });

  it("finds a network that stops at a cable between two switches, at the end that drops it", async () => {
    const h = two(); await both(h);
    h.boxes["10.10.10.3"].vlans![30] = [5]; await h.e.poll(); h.clock.now += 300_000; await h.e.poll();
    expect(h.found()).toEqual([["uplink", "Floor 1", "gi24", 30]]);
    h.boxes["10.10.10.3"].vlans![30] = [5, 24]; h.boxes["10.10.10.2"].vlans![30] = [1]; h.clock.now += 300_000; await h.e.poll();
    expect(h.found()).toEqual([["link", "Core", "gi24", 30]]);
  });

  it("says nothing about a network that no socket behind the cable uses", async () => {
    const h = two(); h.boxes["10.10.10.3"].vlans![30] = [24]; h.boxes["10.10.10.2"].vlans![30] = [1]; await both(h);
    expect(h.found()).toEqual([]);
  });

  it("compares each access point's socket with the others, and needs most of them to agree", async () => {
    const h = two(); h.boxes["10.10.10.3"].vlans![20] = [1, 24]; await both(h);
    expect(h.e.carries(NETS).found).toMatchObject([{ kind: "point", name: "Floor 1", port: "gi2", point: "AP c", vlan: 20, others: 2, able: true, id: expect.stringMatching(/\/102\/20$/) }]);
    h.boxes["10.10.10.3"].vlans![20] = [24]; h.clock.now += 300_000; await h.e.poll();
    expect(h.found()).toEqual([]);
  });

  it("finds a new network that no switch carries, but only when every switch could be read", async () => {
    const h = two(); await both(h); const more = [...NETS, { vlan: 31, name: "Conference", guest: true }];
    expect(h.e.carries(more).found).toMatchObject([{ kind: "nowhere", name: "Core", port: "gi1", vlan: 31, able: false }]);
    h.boxes["10.10.10.3"].vlans = null; h.clock.now += 300_000; await h.e.poll();
    expect(h.e.carries(more)).toMatchObject({ found: [], unread: ["Floor 1"] });
    h.boxes["10.10.10.3"].silent = true; for (let i = 0; i < 3; i++) { h.clock.now += 300_000; await h.e.poll(); }
    expect(h.e.carries(more)).toMatchObject({ found: [], unread: ["Floor 1"] });
  });

  it("adds the network to that one socket, keeps the others, and can take it back", async () => {
    const h = two(); h.boxes["10.10.10.3"].vlans![20] = [1, 24]; await both(h);
    const { id } = h.e.carries(NETS).found[0];
    expect(await h.e.carry({ networks: NETS, id, careful: true })).toMatchObject({ ok: true, message: "Guest Wi-Fi (VLAN 20) now reaches socket gi2 on Floor 1." });
    expect(h.boxes["10.10.10.3"].vlans).toEqual({ 20: [1, 2, 24], 30: [5, 24] });
    expect(h.sets).toEqual([Q + "3.1.2.20"]); expect(h.found()).toEqual([]);
    await h.e.uncarry({ id });
    expect(h.boxes["10.10.10.3"].vlans![20]).toEqual([1, 24]);
    await expect(h.e.uncarry({ id })).rejects.toThrow(/wasn’t added/);
  });

  it("refuses what it may not or need not do", async () => {
    const h = two(); h.boxes["10.10.10.3"].vlans = { 20: [1, 24], 30: [5] }; await both(h, { networks: false });
    const [ap, up] = h.e.carries(NETS).found, go = (id: string, careful = false) => h.e.carry({ networks: NETS, id, careful });
    expect([up.vlan, ap.vlan]).toEqual([30, 20]);
    await expect(go(ap.id)).rejects.toThrow(/may not add networks/);
    for (const i of h.e.view().items) await h.e.change(i.id, { networks: true });
    await expect(go(up.id, true)).rejects.toThrow(/person/);
    h.boxes["10.10.10.3"].readOnly = true; await expect(go(ap.id)).rejects.toThrow(/may only read/);
    h.boxes["10.10.10.3"].readOnly = false; h.boxes["10.10.10.3"].stubborn = true; await expect(go(ap.id)).rejects.toThrow(/did not keep/);
    h.boxes["10.10.10.3"].stubborn = false; h.boxes["10.10.10.3"].vlans![20] = [1, 2, 24]; await expect(go(ap.id)).rejects.toThrow(/no longer missing/);
    expect((await go(up.id)).ok).toBe(true);
  });

  it("stops after five sockets on one switch in an hour, because that points at the switch", async () => {
    const h = two(), b = h.boxes["10.10.10.3"]; for (let n = 6; n <= 11; n++) b.cables[n] = { to: "AP " + n, ip: "10.10.10." + (30 + n), ap: true };
    for (let n = 12; n <= 23; n++) b.cables[n] = { to: "AP " + n, ip: "10.10.10." + (30 + n), ap: true };
    b.vlans![20] = [1, 2, 24, ...Array.from({ length: 12 }, (_, i) => i + 12)]; await both(h);
    const found = h.e.carries(NETS).found; expect(found).toHaveLength(6);
    for (const f of found.slice(0, 5)) await h.e.carry({ networks: NETS, id: f.id, careful: true });
    await expect(h.e.carry({ networks: NETS, id: found[5].id, careful: true })).rejects.toThrow(/last hour/);
  });
});

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Equipment } from "../src/equipment.js";
import { SnmpRefused, type Snmp } from "../src/snmp.js";
import { powerOf } from "../src/socket-power.js";

const IF = "1.3.6.1.2.1.2.2.1.", IFX = "1.3.6.1.2.1.31.1.1.1.", LLDP = "1.0.8802.1.1.2.1.", PSE = "1.3.6.1.2.1.105.1.1.1.", TV = "AA:BB:CC:00:00:01";
const V3 = { version: "3", user: "hotel", auth: "sha256", authKey: "auth-secret-1", priv: "aes", privKey: "priv-secret-1" } as const;
const H = 3_600_000;

/** A switch with an access point on socket 1, a TV on 2, another switch on 3 and a laptop on 4. */
function hotel() {
  const ports = [1, 2, 3, 4].map((i) => ({ i, up: true, bytes: 0 })), power: Record<string, [admin: number, state: number]> = { "1.1": [1, 3], "1.2": [1, 3], "1.3": [1, 3], "1.4": [1, 2] };
  const s = { ports, power, macs: { [TV]: 2, "AA:BB:CC:00:00:04": 4 } as Record<string, number>, neighbours: { 1: ["ap-1", 0x10], 3: ["floor-2", 0x20] } as Record<number, [string, number]>, sets: [] as string[],
    off: new Set<number>(), /** Takes the order and does nothing. */ deaf: false,
    ap: true, answers: true, refuse: false, stuck: 0, /** Which socket really loses power. */ wires: (at: string) => Number(at.split(".")[1]) };
  const big = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; }, uptime = { t: 1000 };
  const tree = (): Record<string, unknown> => ({ "1.3.6.1.2.1.1.3.0": (uptime.t += 60) * 100, "1.3.6.1.2.1.1.5.0": "core",
    ...Object.fromEntries(ports.flatMap(({ i, up, bytes }) => [[IF + "2." + i, "gi1/0/" + i], [IF + "3." + i, 6], [IF + "7." + i, s.off.has(i) ? 2 : 1], [IF + "8." + i, up && !s.off.has(i) ? 1 : 2], [IFX + "1." + i, "gi1/0/" + i], [IFX + "15." + i, 1000], [IFX + "6." + i, big(bytes)], [IFX + "10." + i, big(bytes)], ["1.3.6.1.2.1.17.1.4.1.2." + i, i]])),
    ...Object.fromEntries(Object.entries(s.macs).map(([m, i]) => ["1.3.6.1.2.1.17.7.1.2.2.1.2.30." + m.split(":").map((x) => parseInt(x, 16)).join("."), i])),
    ...Object.fromEntries(Object.entries(s.neighbours).flatMap(([i, [name, cap]]) => [[LLDP + "3.7.1.3." + i, "gi1/0/" + i], [`${LLDP}4.1.1.9.0.${i}.1`, name], [`${LLDP}4.1.1.12.0.${i}.1`, Buffer.from([cap, 0])], [`${LLDP}4.2.1.3.0.${i}.1.1.4.10.10.10.${10 + Number(i)}`, 2]])),
    ...Object.fromEntries(Object.entries(power).flatMap(([at, [admin, state]]) => [[PSE + "3." + at, admin], [PSE + "6." + at, state]])) });
  const open = (to: { address: string }): Snmp => {
    const see = () => { if (to.address === "10.10.10.11" ? !s.ap : !s.answers) throw new Error("timeout"); return to.address === "10.10.10.11" ? { "1.3.6.1.2.1.1.3.0": 100_000, "1.3.6.1.2.1.1.5.0": "ap-1" } as Record<string, unknown> : tree(); };
    return { get: async (oids) => { const t = see(); return oids.map((o) => t[o] ?? null); },
      walk: async (oid) => new Map(Object.entries(see()).filter(([k]) => k.startsWith(oid + ".")).map(([k, v]) => [k.slice(oid.length + 1), v])),
      set: async (oid, value) => {
        see(); if (s.refuse) throw new SnmpRefused("noAccess");
        if (oid.startsWith(IF + "7.")) { const i = Number(oid.split(".").at(-1)); s.sets.push(`socket ${i}=${value}`); if (!s.deaf) s.off[value === 2 ? "add" : "delete"](i); return; }
        if (value === 1 && s.stuck-- > 0) throw new Error("timeout");
        const at = oid.slice((PSE + "3.").length); s.sets.push(at + "=" + value); power[at] = [value, value === 1 ? 3 : 1];
        const p = ports.find((x) => x.i === s.wires(at)); if (p) p.up = value === 1;
      }, close: () => undefined };
  };
  const clock = { now: Date.parse("2026-12-26T10:00:00Z") }, file = path.join(mkdtempSync(path.join(tmpdir(), "sp-")), "equipment.json");
  const make = () => new Equipment(file, { open, guestNetworks: async () => [], macs: () => [TV], self: () => ["02:00:00:00:00:01"], now: () => clock.now, wait: async () => undefined });
  const later = async (e: Equipment, minutes = 6) => { clock.now += minutes * 60_000; await e.poll(); };
  return { s, clock, file, make, later };
}
async function ready(restarts = true, closes = true) {
  const h = hotel(), e = h.make();
  const core = await e.add({ name: "Core", kind: "switch", address: "10.10.10.2", ...V3, restarts, closes }), ap = await e.add({ name: "AP lobby", kind: "ap", address: "10.10.10.11", ...V3 });
  await h.later(e);
  return { ...h, e, core: core.id, ap: ap.id };
}

describe("which power belongs to a socket", () => {
  it("reads it from the name, and never guesses", () => {
    expect(powerOf("gi1/0/5", ["gi1/0/5", "te1/1/5"], ["1.4", "1.5"])).toBe("1.5");
    expect(powerOf("te1/1/5", ["gi1/0/5", "te1/1/5"], ["1.5"])).toBeNull(); // the same number, on the uplink module
    expect(powerOf("gi2/0/5", ["gi2/0/5"], ["1.5", "2.5"])).toBe("2.5");
    expect(powerOf("Port 7", ["Port 7"], ["1.7"])).toBe("1.7");
    expect(powerOf("Port 7", ["Port 7"], ["1.7", "2.7"])).toBeNull(); // two units, and the name says nothing
    expect(powerOf("mgmt", ["mgmt"], ["1.1"])).toBeNull();
    expect(powerOf("gi1/0/9", ["gi1/0/9"], ["1.5"])).toBeNull();
  });
});

describe("restarting what a socket powers", () => {
  it("switches a dead access point's socket off and on again", async () => {
    const h = await ready();
    h.s.ap = false; delete h.s.neighbours[1]; h.s.ports[0].up = false;
    for (let i = 0; i < 3; i++) await h.later(h.e);
    expect(await h.e.restart({ id: h.ap }, true)).toEqual({ ok: true, message: "Power to Core, socket gi1/0/1, was off for 5 seconds and is on again. It needs a few minutes to start." });
    expect(h.s.sets).toEqual(["1.1=2", "1.1=1"]);
  });
  it("finds a hotel device by what was plugged in before it died", async () => {
    const h = await ready();
    h.s.macs = {}; h.s.ports[1].up = false; await h.later(h.e); await h.e.stop();
    const again = h.make(); await again.load(); await again.poll();
    await again.restart({ mac: TV.toLowerCase() }, true);
    expect(h.s.sets).toEqual(["1.2=2", "1.2=1"]);
  });
  it("does nothing unless staff allowed it for that switch, with encryption", async () => {
    const h = await ready(false);
    await expect(h.e.restart({ id: h.ap }, false)).rejects.toThrow("Core may not switch power. Allow it under Change, on that switch.");
    await expect(h.e.change(h.core, { version: "2c", community: "public", restarts: true })).rejects.toThrow();
    expect(await h.e.change(h.core, { restarts: true })).toMatchObject({ restarts: true });
    expect(await h.e.change(h.core, { version: "2c", community: "public" })).toMatchObject({ restarts: false });
    expect(h.s.sets).toEqual([]);
  });
  it("never cuts off a switch, a stranger, or something with its own power", async () => {
    const h = await ready();
    await expect(h.e.restart({ id: h.core }, false)).rejects.toThrow("Only an access point can be restarted this way.");
    await expect(h.e.restart({ mac: "AA:BB:CC:00:00:99" }, false)).rejects.toThrow("It isn’t known which socket this is plugged into.");
    h.s.power["1.2"] = [1, 2];
    await expect(h.e.restart({ mac: TV }, false)).rejects.toThrow(/doesn’t get its power from the socket/);
    h.s.power["1.2"] = [1, 3]; h.s.neighbours[2] = ["floor-9", 0x20]; await h.later(h.e);
    await expect(h.e.restart({ mac: TV }, false)).rejects.toThrow("Something else is plugged into that socket now.");
    expect(h.s.sets).toEqual([]);
  });
  it("leaves an access point alone while it still carries traffic, unless a person insists", async () => {
    const h = await ready();
    h.s.ap = false;
    for (let i = 0; i < 3; i++) { h.s.ports[0].bytes += 60_000_000; await h.later(h.e, 1); }
    await expect(h.e.restart({ id: h.ap }, true)).rejects.toThrow("Not restarted, because it still carries traffic.");
    expect((await h.e.restart({ id: h.ap }, false)).ok).toBe(true);
  });
  it("tries the same one once in six hours, and no more than three an hour on one switch", async () => {
    const h = await ready();
    await h.e.restart({ id: h.ap }, true);
    await expect(h.e.restart({ id: h.ap }, true)).rejects.toThrow(/last six hours/);
    await expect(h.e.restart({ id: h.ap }, false)).rejects.toThrow(/a few minutes/);
    h.clock.now += 6 * H + 1; await h.e.poll();
    expect((await h.e.restart({ id: h.ap }, true)).ok).toBe(true);
    // Written down before the power goes, so a crash in between still counts.
    expect(Object.keys(JSON.parse(readFileSync(h.file, "utf8")).restarted)).toContain(h.ap);
  });
  it("stops for good when the wrong socket goes dark", async () => {
    const h = await ready();
    h.s.wires = () => 4;
    await expect(h.e.restart({ mac: TV }, true)).rejects.toThrow(/did not lose its link/);
    expect(h.s.power["1.2"]).toEqual([1, 3]);
    expect(h.e.detail(h.core)).toMatchObject({ restarts: false });
  });
  it("says so when the switch only lets this gateway read", async () => {
    const h = await ready(); h.s.refuse = true;
    await expect(h.e.restart({ id: h.ap }, false)).rejects.toThrow(/may only read/);
  });
  it("puts the power back later when it could not at once, also after a restart of this service", async () => {
    const h = await ready(); h.s.stuck = 99;
    await expect(h.e.restart({ id: h.ap }, true)).rejects.toThrow(/still off/);
    expect(h.e.detail(h.core)!.issues).toContainEqual(expect.objectContaining({ level: "critical", text: expect.stringContaining("Power is still off at gi1/0/1") }));
    const again = h.make(); await again.load(); h.s.stuck = 0; await again.poll();
    expect(h.s.power["1.1"]).toEqual([1, 3]);
    expect(again.detail(h.core)!.issues.some((i) => /still off/.test(i.text))).toBe(false);
  });
  it("does not pass the permission on to a switch it finds", async () => {
    const h = await ready();
    h.s.neighbours[3] = ["floor-2", 0x20];
    const found = h.e.view().suggested[0];
    expect(await h.e.accept(found.address)).toMatchObject({ restarts: false });
  });
});

const ROUTER = "AA:BB:CC:00:00:04";
describe("switching off the socket of a stranger's router", () => {
  it("switches off the one socket it is plugged into, says where that is, and puts it back when asked", async () => {
    const h = await ready();
    expect(await h.e.close({ mac: ROUTER.toLowerCase(), careful: true })).toMatchObject({ ok: true, name: "Core", port: "gi1/0/4" });
    expect(h.s.sets).toEqual(["socket 4=2"]);
    expect(h.e.view().closed).toEqual([{ mac: ROUTER, equipment: h.core, name: "Core", port: "gi1/0/4", label: "", at: h.clock.now }]);
    // The switch forgets the router, and this service is restarted. Neither loses the socket.
    delete h.s.macs[ROUTER]; h.clock.now += 3_600_000;
    const again = h.make(); await again.load(); await again.poll();
    expect(await again.reopen(ROUTER)).toMatchObject({ ok: true });
    expect(h.s.off.size).toBe(0);
    expect(again.view().closed).toEqual([]);
    await expect(again.reopen(ROUTER)).rejects.toThrow(/not switched off/);
  });

  it("never touches a socket that others depend on, or that it was not allowed to", async () => {
    const h = await ready(), no = async (mac: string, why: RegExp, careful = true) => { await expect(h.e.close({ mac, careful })).rejects.toThrow(why); expect(h.s.sets).toEqual([]); };
    await no(TV, /hotel’s own/, false);
    h.s.macs["AA:BB:CC:00:00:77"] = 1; h.s.macs["AA:BB:CC:00:00:78"] = 3; await h.later(h.e);
    await no("AA:BB:CC:00:00:77", /behind ap-1/, false);
    await no("AA:BB:CC:00:00:78", /behind floor-2/, false);
    await no("AA:BB:CC:00:00:79", /isn’t known which socket/, false);
    // The router and one of the hotel's TVs share a small switch.
    h.s.macs[ROUTER] = 2; await h.later(h.e);
    await no(ROUTER, /hotel’s own/, false);
    // Many rooms behind one socket: only a person may decide that.
    h.s.macs[ROUTER] = 4; for (let i = 0; i < 6; i++) h.s.macs["AA:BB:CC:00:01:0" + i] = 4; await h.later(h.e);
    await no(ROUTER, /6 other devices/);
    await h.e.change(h.core, { closes: false });
    await no(ROUTER, /may not switch sockets off/, false);
  });

  it("still switches off a router that says it is one", async () => {
    const h = await ready();
    h.s.neighbours[4] = ["home-router", 0x08]; await h.later(h.e);
    expect((await h.e.close({ mac: ROUTER, careful: true })).ok).toBe(true);
  });

  it("follows a router to its next socket, and gives both back", async () => {
    const h = await ready(), next = { i: 5, up: true, bytes: 0 };
    await h.e.close({ mac: ROUTER, careful: true });
    h.s.ports.push(next); h.s.macs[ROUTER] = 5; await h.later(h.e);
    await h.e.close({ mac: ROUTER, careful: true });
    expect([...h.s.off]).toEqual([4, 5]);
    await h.e.reopen(ROUTER);
    expect(h.s.off.size).toBe(0);
  });

  it("stops by itself after three on one switch in an hour", async () => {
    const h = await ready();
    for (const i of [5, 6, 7, 8]) { h.s.ports.push({ i, up: true, bytes: 0 }); h.s.macs["AA:BB:CC:00:02:0" + i] = i; }
    await h.later(h.e);
    for (const i of [5, 6, 7]) await h.e.close({ mac: "AA:BB:CC:00:02:0" + i, careful: true });
    await expect(h.e.close({ mac: "AA:BB:CC:00:02:08", careful: true })).rejects.toThrow(/Three were switched off/);
    await h.e.close({ mac: "AA:BB:CC:00:02:08", careful: false });
    expect(h.e.view().closed).toHaveLength(4);
  });

  it("says what went wrong, and never claims a socket is off when it is not", async () => {
    const h = await ready();
    h.s.refuse = true;
    await expect(h.e.close({ mac: ROUTER, careful: true })).rejects.toThrow(/ifAdminStatus/);
    h.s.refuse = false; h.s.deaf = true;
    await expect(h.e.close({ mac: ROUTER, careful: true })).rejects.toThrow(/stayed on/);
    expect(h.e.view().closed).toEqual([]);
    h.s.deaf = false; await h.e.close({ mac: ROUTER, careful: true });
    h.s.answers = false;
    await expect(h.e.reopen(ROUTER)).rejects.toThrow(/doesn’t answer/);
    expect(h.e.view().closed).toHaveLength(1);
    h.s.answers = true;
    // Taking the switch off the list must not leave a dead socket behind.
    await h.e.remove(h.core);
    expect(h.s.off.size).toBe(0);
  });
});

describe("sockets that follow a timetable", () => {
  const DESK = { name: "gi1/0/4" };
  const desk = async () => { const h = await ready(false, false); return { ...h, off: [{ equipment: h.core, ...DESK }] }; };
  it("switches a socket off once, says so, and on again when it is no longer listed", async () => {
    const h = await desk();
    expect(await h.e.rest(h.off)).toEqual({ sockets: [{ equipment: h.core, name: "gi1/0/4", off: true }] });
    await h.e.rest(h.off); await h.later(h.e); await h.e.rest(h.off);
    expect(h.s.sets).toEqual(["socket 4=2"]);
    expect(h.e.detail(h.core)!.list.filter((p) => p.resting).map((p) => p.name)).toEqual(["gi1/0/4"]);
    expect(h.e.detail(h.core)!.issues).toEqual([]);
    expect(await h.e.rest([])).toEqual({ sockets: [] });
    expect(h.s.sets).toEqual(["socket 4=2", "socket 4=1"]);
  });
  it("never cuts off a switch, an access point, the hotel's TVs, a crowd or this device", async () => {
    const h = await desk(), why = async (name: string) => (await h.e.rest([{ equipment: h.core, name }])).sockets[0];
    expect(await why("gi1/0/1")).toMatchObject({ off: false, why: expect.stringContaining("ap-1") });
    expect(await why("gi1/0/2")).toMatchObject({ off: false, why: expect.stringContaining("hotel’s own TVs") });
    expect(await why("gi1/0/3")).toMatchObject({ off: false, why: expect.stringContaining("floor-2") });
    for (let i = 0; i < 6; i++) h.s.macs["AA:BB:CC:00:01:0" + i] = 4;
    await h.later(h.e);
    expect(await why("gi1/0/4")).toMatchObject({ off: false, why: expect.stringContaining("7 devices") });
    h.s.macs = { "02:00:00:00:00:01": 4 }; await h.later(h.e);
    expect(await why("gi1/0/4")).toMatchObject({ off: false, why: expect.stringContaining("this device") });
    expect(await why("gi9/0/9")).toMatchObject({ off: false, why: expect.stringContaining("no socket") });
    expect((await h.e.rest([{ equipment: "gone", name: "x" }])).sockets[0]).toMatchObject({ off: false, why: expect.stringContaining("no longer on the list") });
    expect(h.s.sets).toEqual([]);
  });
  it("leaves what a person did at the switch as it is", async () => {
    const h = await desk();
    h.s.off.add(4); await h.later(h.e);
    expect((await h.e.rest(h.off)).sockets[0]).toMatchObject({ off: true, why: expect.stringContaining("already off") });
    await h.e.rest([]); expect(h.s.sets).toEqual([]);
    h.s.off.delete(4); await h.later(h.e); await h.e.rest(h.off);
    h.s.off.delete(4); await h.later(h.e); // Someone needed it tonight.
    expect((await h.e.rest(h.off)).sockets[0]).toMatchObject({ off: false, why: expect.stringContaining("at the switch") });
    expect(h.s.sets).toEqual(["socket 4=2"]);
  });
  it("switches everything on again when nobody has confirmed the timetable for a while, also after a restart", async () => {
    const h = await desk(); await h.e.rest(h.off);
    const again = h.make(); await again.load();
    await h.later(again, 10); expect(h.s.off.has(4)).toBe(true);
    await h.later(again, 10); expect(h.s.off.has(4)).toBe(false);
    expect(again.detail(h.core)!.list.some((p) => p.resting)).toBe(false);
  });
  it("tries again until a switch that was away takes the order", async () => {
    const h = await desk(); await h.e.rest(h.off);
    h.s.answers = false; for (let i = 0; i < 3; i++) await h.later(h.e, 1);
    expect((await h.e.rest([])).sockets).toEqual([{ equipment: h.core, name: "gi1/0/4", off: true, why: expect.stringContaining("doesn’t answer") }]);
    h.s.answers = true; await h.later(h.e, 1);
    expect(await h.e.rest([])).toEqual({ sockets: [] }); expect(h.s.off.has(4)).toBe(false);
  });
  it("does not open a socket that was closed because of a stranger's router", async () => {
    const h = await ready(false, true), off = [{ equipment: h.core, ...DESK }];
    await h.e.rest(off); h.s.off.delete(4); await h.later(h.e); await h.e.close({ mac: ROUTER, careful: false });
    await h.e.rest([]); expect(h.s.off.has(4)).toBe(true);
  });
  it("needs encryption, and gives the socket back when the switch comes off the list", async () => {
    const h = await desk(); await h.e.rest(h.off); await h.e.remove(h.core);
    expect(h.s.off.has(4)).toBe(false);
    const k = await desk(); await k.e.change(k.core, { version: "2c", community: "public" });
    expect((await k.e.rest(k.off)).sockets[0]).toMatchObject({ off: false, why: expect.stringContaining("SNMP version 3") });
  });
});

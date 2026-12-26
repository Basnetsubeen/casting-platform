import { describe, expect, it } from "vitest";
import { answer, investigate, pathOf, type Facts, type Thing } from "../src/investigate.js";

const now = Date.UTC(2026, 11, 25, 9), MIN = 60_000;
const thing = (room: number, kind: "cast" | "tv", over: Partial<Thing> = {}): Thing => ({ id: `${kind}-${room}`, name: `Room ${room} ${kind === "cast" ? "Chromecast" : "TV"}`, kind, room: String(room), mac: `${kind}${room}`, network: "vlan30",
  model: kind === "cast" ? "Google Chromecast" : "LG 55US662H", firmware: "1.0", status: "online", since: null, wifi: kind === "cast" ? -50 : null, playing: false, failing: [], ...over });
const rooms = (floor: number, n = 10) => Array.from({ length: n }, (_, i) => floor * 100 + i + 1);
const gear = (id: string, name: string, status: "online" | "offline" = "online", since = now - 5 * MIN) => ({ id, name, kind: "switch", status, since, issues: [] as string[] });
const place = (equipment: string, name: string, port = "gi1/1", through?: string) => ({ equipment, name, port, label: "", ...(through ? { through } : {}) });
const facts = (over: Partial<Facts>): Facts => ({ now, devices: null, where: null, equipment: null, networks: {}, lines: null, alerts: null, before: null, ...over });
const hotel = (floors = [1, 2, 3, 4]) => floors.flatMap((f) => rooms(f)).flatMap((r) => [thing(r, "cast"), thing(r, "tv")]);
const off = (d: Thing, minutes = 5): Thing => ({ ...d, status: "offline", since: now - minutes * MIN });

describe("finding the cause", () => {
  it("says nothing is wrong only when it could look", () => {
    expect(investigate(facts({ devices: hotel(), where: {}, equipment: { items: [], links: [] }, lines: [], alerts: [], before: [] }))).toMatchObject({ cases: [], problems: 0, missing: [] });
    expect(investigate(facts({})).missing).toEqual(["TVs and Chromecasts", "Switches and access points", "Internet lines", "Alerts"]);
  });

  it("blames the switch that stopped, not the twenty devices behind it", () => {
    const devices = hotel().map((d) => (d.room!.startsWith("3") ? off(d) : d)), where = Object.fromEntries(devices.map((d) => [d.mac!, place("s" + d.room![0], `Floor ${d.room![0]} switch`)]));
    const items = [gear("core", "Core switch"), gear("s1", "Floor 1 switch"), gear("s2", "Floor 2 switch"), gear("s3", "Floor 3 switch", "offline"), gear("s4", "Floor 4 switch")];
    const { cases, problems } = investigate(facts({ devices, where, equipment: { items, links: [{ from: "core", port: "te1/3", to: "s3", name: "Floor 3 switch" }] }, lines: [], alerts: [] }));
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({ kind: "equipment", title: "Floor 3 switch stopped answering", sure: "certain", level: "critical", explains: 21 });
    expect(cases[0].devices).toHaveLength(20);
    expect(cases[0].rooms).toHaveLength(10);
    expect(cases[0].steps[0].text).toContain("te1/3 on Core switch");
    expect(problems).toBe(21);
  });

  it("follows a chain to the first thing that stopped", () => {
    const items = [gear("core", "Core switch"), gear("s1", "Floor 1 switch", "offline"), gear("ap", "Floor 1 access point", "offline")];
    const links = [{ from: "core", port: "te1/1", to: "s1", name: "Floor 1 switch" }, { from: "s1", port: "gi1/23", to: "ap", name: "Floor 1 access point" }, { from: "ap", port: "gi1/1", to: "s1", name: "Floor 1 switch" }];
    const { cases } = investigate(facts({ devices: [], where: {}, equipment: { items, links }, lines: [], alerts: [] }));
    expect(cases.map((c) => c.title)).toEqual(["Floor 1 switch stopped answering"]);
    expect(cases[0].why.join(" ")).toContain("Floor 1 access point");
  });

  it("finds one shared socket when the switch itself still works", () => {
    const devices = hotel([1]).map((d) => (Number(d.room) >= 106 && d.kind === "cast" ? off(d) : d));
    const where = Object.fromEntries(devices.map((d) => [d.mac!, d.kind === "cast" ? place("s1", "Floor 1 switch", Number(d.room) >= 106 ? "gi1/24" : "gi1/23", Number(d.room) >= 106 ? "Access point B" : "Access point A") : place("s1", "Floor 1 switch", "gi1/" + d.room)]));
    const [c] = investigate(facts({ devices, where, equipment: { items: [gear("s1", "Floor 1 switch")], links: [] }, lines: [], alerts: [] })).cases;
    expect(c).toMatchObject({ kind: "socket", title: "5 Chromecasts behind Access point B went offline together", sure: "likely" });
    expect(c.why).toContain("All 5 devices behind Access point B are offline, and none of the other 15 are.");
    expect(c.not).toContain("Floor 1 switch still answers.");
  });

  it("finds a firmware that breaks devices all over the hotel", () => {
    const devices = hotel().map((d) => (d.kind === "cast" && Number(d.room) % 2 ? { ...off(d), firmware: "2.0" } : d));
    const [c] = investigate(facts({ devices, where: {}, equipment: { items: [], links: [] }, lines: [], alerts: [] })).cases;
    expect(c).toMatchObject({ kind: "firmware", sure: "likely", explains: 20 });
    expect(c.title).toBe("20 Chromecasts on firmware 2.0 are offline");
  });

  it("never calls a TV that is switched off a problem", () => {
    const devices = hotel().map((d) => (d.kind === "tv" && Number(d.room) % 4 === 0 ? off(d) : d)), found = investigate(facts({ devices, where: {}, equipment: { items: [], links: [] }, lines: [], alerts: [] }));
    expect(found).toMatchObject({ cases: [], problems: 0, quiet: 8 });
  });

  it("keeps single faults apart from shared ones, and says it looked for a link", () => {
    const devices = hotel().map((d) => (["cast-104", "cast-207"].includes(d.id) ? off(d, d.id === "cast-104" ? 5 : 300) : d));
    const [c] = investigate(facts({ devices, where: {}, equipment: { items: [], links: [] }, lines: [], alerts: [] })).cases;
    expect(c).toMatchObject({ kind: "single", title: "2 Chromecasts are offline, each on its own", sure: "possible", level: "medium" });
    expect(c.not.join(" ")).toContain("They don’t share a switch, network, model or floor.");
  });

  it("says which TV stands in another room, and what that does to a guest", () => {
    const base = { devices: hotel(), where: {}, equipment: { items: [], links: [] }, lines: [], alerts: [] }, one = { device: "tv-104", seems: "106", by: "usual" as const, equipment: "s1", name: "Floor 1 switch", socket: "gi1/6", since: now - 90 * MIN };
    const [c] = investigate(facts({ ...base, places: [one] })).cases;
    expect(c).toMatchObject({ kind: "place", product: "tv", level: "high", title: "Room 104 TV is plugged in at room 106", devices: ["tv-104"], sure: "likely", explains: 1, since: one.since });
    expect(c.why.join(" ")).toContain("gi1/6 on Floor 1 switch");
    expect(investigate(facts({ ...base, places: [one, { ...one, device: "tv-106", seems: "104", by: "label" }] })).cases).toMatchObject([{ title: "2 TVs are in the wrong room", explains: 2 }]);
    expect(investigate(facts({ ...base, places: [{ ...one, device: "gone" }] })).cases).toEqual([]);
  });

  it("groups weak Wi-Fi and offers the check a person can run", () => {
    const devices = hotel().map((d) => (d.kind === "cast" && Number(d.room) < 104 ? { ...d, status: "degraded" as const, wifi: -83, failing: ["wifi"] } : d));
    const [c] = investigate(facts({ devices, where: {}, equipment: { items: [], links: [] }, lines: [], alerts: [] })).cases;
    expect(c).toMatchObject({ kind: "wifi", title: "Weak Wi-Fi at 3 Chromecasts on floor 1", explains: 3 });
    expect(c.steps.some((s) => s.do?.act === "check" && s.do.ids.length === 3)).toBe(true);
  });

  it("puts a change made just before the fault next to it", () => {
    const devices = hotel().map((d) => (d.room!.startsWith("2") ? off(d) : d)), before = [{ at: now - 9 * MIN, what: "Networks and VLANs", id: "a" }, { at: now - 90 * MIN, what: "Casting page", id: "b" }];
    const [c] = investigate(facts({ devices, where: {}, equipment: { items: [], links: [] }, lines: [], alerts: [], before })).cases;
    expect(c.changes).toEqual([before[0]]);
  });

  it("does not offer a restart while a guest is casting, or to a device that can't hear it", () => {
    const devices = hotel().map((d) => (["cast-101", "cast-102", "cast-103"].includes(d.id) ? { ...d, status: "degraded" as const, failing: ["dns"], playing: d.id === "cast-101" } : d));
    const [c] = investigate(facts({ devices, where: {}, equipment: { items: [], links: [] }, lines: [], alerts: [] })).cases;
    expect(c.steps.find((s) => s.do?.act === "restart")?.do?.ids).toEqual(["cast-102", "cast-103"]);
  });

  it("reports a line that failed, and that guests still have the other one", () => {
    const lines = [{ id: "port1", name: "Fibre", state: "down" as const, lost: 100, ms: null, usual: 15 }, { id: "port3", name: "5G backup", state: "up" as const, lost: 0, ms: 38, usual: 38 }];
    const [c] = investigate(facts({ devices: [], where: {}, equipment: { items: [], links: [] }, lines, alerts: [] })).cases;
    expect(c).toMatchObject({ kind: "line", title: "Fibre stopped working", level: "high", sure: "certain" });
    expect(c.why).toContain("5G backup still works, so guests stay online.");
  });

  it("joins alerts with one title pattern into one case", () => {
    const alert = (n: number) => ({ id: "a" + n, kind: "iptv", severity: "critical", title: `Channel ${n} has no healthy feed`, detail: "Check the headend.", at: now - 10 * MIN, page: "iptv" });
    const probe = { id: "p", kind: "service", severity: "critical", title: "IPTV signal checks need attention", detail: "No valid response within three seconds", at: now - 11 * MIN, page: "system" };
    const { cases } = investigate(facts({ devices: [], where: {}, equipment: { items: [], links: [] }, lines: [], alerts: [alert(3), alert(4), alert(40)] }));
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({ kind: "channels", title: "3 TV channels have no signal", explains: 3 });
    // When the checker itself has stopped, the channels are not known to be down.
    const both = investigate(facts({ devices: [], where: {}, equipment: { items: [], links: [] }, lines: [], alerts: [alert(3), alert(4), alert(40), probe] })).cases;
    expect(both).toHaveLength(1);
    expect(both[0]).toMatchObject({ title: "The channel signal checker stopped", explains: 4 });
  });
});

describe("the way to a device", () => {
  it("lists each hop from the internet to the room", () => {
    const equipment = { items: [gear("core", "Core switch"), gear("s1", "Floor 1 switch")], links: [{ from: "core", port: "te1/25", to: "s1", name: "Floor 1 switch" }, { from: "s1", port: "gi1/24", to: "core", name: "Core switch" }] };
    const f = facts({ devices: hotel([1]), equipment, where: { cast104: place("s1", "Floor 1 switch", "gi1/23", "Access point A") }, networks: { vlan30: "Tower TVs" }, lines: [{ id: "port1", name: "Fibre", state: "up", lost: 0, ms: 15, usual: 15 }] });
    expect(pathOf(f, "cast-104")!.map((h) => [h.kind, h.name, h.state])).toEqual([["internet", "Fibre", "ok"], ["gateway", "This device", "ok"], ["equipment", "Core switch", "ok"], ["equipment", "Floor 1 switch", "ok"], ["ap", "Access point A", "none"], ["device", "Room 104 Chromecast", "ok"]]);
    expect(pathOf(f, "tv-104")!.map((h) => h.name)).toEqual(["Fibre", "This device", "Room 104 TV"]);
    expect(pathOf(f, "nope")).toBeNull();
  });
});

describe("answering without the internet", () => {
  const devices = hotel().map((d) => (d.room!.startsWith("3") ? off(d) : d)), f = facts({ devices, where: {}, equipment: { items: [], links: [] }, lines: [{ id: "port1", name: "Fibre", state: "up", lost: 0, ms: 15, usual: 15 }], alerts: [], before: [] });
  it("answers about a room", () => {
    expect(answer(f, "why is casting broken in room 304?")).toMatchObject({ source: "rules", room: "304" });
    expect(answer(f, "why is casting broken in room 304?").text).toContain("20 devices on floor 3 went offline together");
    expect(answer(f, "Is 104 ok").text).toBe("Room 104 works. Its Chromecast and TV answer, and nothing that is wrong in the hotel affects it.");
  });
  it("answers about a product, and in general", () => {
    expect(answer(f, "is the internet slow?").text).toBe("The internet works. Fibre answers in 15 ms with nothing lost.");
    expect(answer(f, "what is wrong").text).toContain("1 cause explains all 20 problems.");
    expect(answer(facts({}), "what is wrong").text).toContain("can’t be read");
  });
});

it("sends a failed guest test to the page that names the network", () => {
  const [c] = investigate(facts({ devices: [], where: {}, equipment: { items: [], links: [] }, lines: [], alerts: [{ kind: "service", severity: "critical", title: "Guest networks need attention", detail: "1 of 2 guest networks failed a test: the sign-in page.", at: now }] })).cases;
  expect(c).toMatchObject({ product: "gateway", level: "high", steps: [{ href: "/network/guest-test" }] });
});

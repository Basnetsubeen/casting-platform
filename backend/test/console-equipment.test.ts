import { expect, it } from "vitest";
import { behind, knots, pieces, routeTo, span, tree, worked } from "../../cms/app/lib/equipment.js";

const item = (id: string, kind = "switch") => ({ id, name: id.toUpperCase(), kind });
const link = (from: string, port: string, to: string | null, name = to?.toUpperCase() ?? "?", kind = "switch") => ({ from, port, to, name, kind });

it("draws each cable once, from the equipment most others hang off", () => {
  const t = tree([item("ap", "ap"), item("floor"), item("core"), item("alone")], [link("core", "1", "floor"), link("floor", "24", "core"), link("core", "2", "ap"), link("core", "3", null, "Unlisted")]);
  expect(t).toMatchObject([{ id: "core", under: [{ id: "floor", port: "1", back: "24", under: [] }, { id: "ap", port: "2", back: undefined }, { id: null, name: "Unlisted", port: "3" }] }, { id: "alone", under: [] }]);
});
it("survives a ring of switches", () => {
  const t = tree([item("a"), item("b"), item("c")], [link("a", "1", "b"), link("b", "2", "c"), link("c", "3", "a")]);
  const names = (n: { id: string | null; under: unknown[] }[]): (string | null)[] => n.flatMap((v) => [v.id, ...names(v.under as never)]);
  expect(names(t).sort()).toEqual(["a", "b", "c"]);
});
it("gives the share of checks answered, and nothing before the first check", () => {
  expect(worked([["2026-12-23", 1440, 1440], ["2026-12-24", 1440, 1296]])).toBe(95);
  expect(worked([["2026-12-24", 100_000, 99_999]])).toBe(99.99);
  expect(worked([])).toBeNull();
  expect(worked(undefined)).toBeNull();
});
it("writes how long it has run", () => { expect([span(90), span(7300), span(200_000)]).toEqual(["1 min", "2 h 1 min", "2 d 7 h"]); });

const map = tree([item("core"), item("f1"), item("ap1", "ap"), item("f2")], [
  { ...link("core", "te1", "f1"), mbps: 840 }, link("f1", "gi24", "core"), { ...link("f1", "gi1", "ap1"), mbps: 0 }, link("core", "te2", "f2"), link("f2", "gi23", null, "Stranger", "ap"),
]);
it("lists every piece with the one above it, also those nobody added", () => {
  const all = pieces(map);
  expect(all.map((p) => [p.node.name, all.find((q) => q.key === p.parent)?.node.name ?? null])).toEqual([["CORE", null], ["F1", "CORE"], ["AP1", "F1"], ["F2", "CORE"], ["Stranger", "F2"]]);
  expect(new Set(all.map((p) => p.key)).size).toBe(all.length);
});
it("keeps the measured traffic of a cable, whichever end reported it", () => {
  const by = Object.fromEntries(pieces(map).map((p) => [p.node.name, p.node.mbps]));
  expect(by).toMatchObject({ F1: 840, AP1: 0 });
  expect(by.F2).toBeUndefined();
  expect(pieces(tree([item("a"), item("b")], [link("a", "1", "b"), { ...link("b", "9", "a"), mbps: 12 }]))[1].node.mbps).toBe(12);
});
it("says what loses its connection when a piece stops", () => expect(pieces(map).map((p) => behind(p.node))).toEqual([4, 1, 0, 1, 0]));
it("finds the way from the main switch to a piece", () => {
  expect(routeTo(pieces(map), "ap1")).toEqual(["core", "f1", "ap1"]);
  expect(routeTo(pieces(map), "nothing")).toEqual([]);
});

const full = (id: string, status: "online" | "offline" | "unknown", kind = "switch", issues: string[] = []) => ({ ...item(id, kind), status, place: "", ports: status === "online" ? { total: 24, up: 9 } : null, issues: issues.map((text) => ({ id: text, level: "warning" as const, text })) });
const hotel = [full("core", "online"), full("f1", "offline"), full("ap1", "offline", "ap"), full("f2", "online", "switch", ["gi3 has errors."])];
const say = (v: ReturnType<typeof knots>, key: string) => v.find((k) => k.key === key)!;
it("shows the state of each piece, its cable, and what a fault takes with it", () => {
  const v = knots(pieces(map), hotel);
  expect(v.map((k) => [k.name, k.tone])).toEqual([["CORE", "ok"], ["F1", "bad"], ["AP1", "bad"], ["F2", "warn"], ["Stranger", "none"]]);
  expect(say(v, "core").says).toEqual(["Working", "9 of 24 sockets in use", "If it stops, 4 pieces lose their connection."]);
  expect(say(v, "ap1").says).toEqual(["Not answering", "Socket gi1", "0 Mbps now", "It hangs off F1, which doesn’t answer either."]);
  expect(say(v, "f2").says).toContain("gi3 has errors.");
  expect(say(v, "f1")).toMatchObject({ flow: 840 });
  expect(say(v, "f2").flow).toBeNull();
});
it("follows one network: where it is missing, and where nobody can tell", () => {
  const v = knots(pieces(map), hotel, { network: { vlan: 30, name: "Guests", guest: true, switches: 1, points: 0, missing: [{ kind: "port", where: "F2, gi23", equipment: "f2" }] }, unread: ["Core switch"] });
  expect(v.map((k) => k.tone)).toEqual(["ok", "none", "none", "warn", "none"]);
  expect(say(v, "f2").says).toContain("Guests is missing at F2, gi23");
  expect(say(knots(pieces(map), hotel, { network: { vlan: 30, name: "Guests", guest: true, switches: 1, points: 0, missing: [] }, unread: ["CORE"] }), "core")).toMatchObject({ tone: "none", says: expect.arrayContaining(["It doesn’t say which networks it carries"]) });
});
it("lights the way to a device, and dims the rest", () => {
  const v = knots(pieces(map), hotel, { route: ["core", "f1"] });
  expect(v.map((k) => [!!k.lit, !!k.dim])).toEqual([[true, false], [true, false], [false, true], [false, true], [false, true]]);
});

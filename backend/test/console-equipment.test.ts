import { expect, it } from "vitest";
import { span, tree, worked } from "../../cms/app/lib/equipment.js";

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

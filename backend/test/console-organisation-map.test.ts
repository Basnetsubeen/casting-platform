import { describe, expect, it } from "vitest";
import { indexTree, orgMap, type HotelNow } from "../../cms/app/fleet/tree";

const unit = (id: string, parentId: string | null, kind: "REGION" | "CLIENT" | "BRAND" | "GROUP") => ({ id, parentId, kind, name: id.toUpperCase() });
const hotel = (id: string, unitId: string | null) => ({ id, unitId, name: "Hotel " + id, region: "", siteGroup: "", brand: null });
const now = (state: HotelNow["state"], worst: string | null = null, score: number | null = null): HotelNow => ({ state, worst, score });
const units = [unit("apac", null, "REGION"), unit("acme", "apac", "CLIENT"), unit("gold", "acme", "BRAND"), unit("emea", null, "REGION")];

describe("the organisation in 3D", () => {
  it("hangs every part and hotel off the hub, in the order of the tree", () => {
    const m = orgMap(indexTree({ units, rows: [hotel("1", "gold"), hotel("2", "acme"), hotel("3", null)] }), new Map());
    expect(m.shape).toEqual([
      { key: "", parent: null, kind: "hub" }, { key: "u:apac", parent: "", kind: "REGION" }, { key: "u:acme", parent: "u:apac", kind: "CLIENT" }, { key: "u:gold", parent: "u:acme", kind: "BRAND" },
      { key: "h:1", parent: "u:gold", kind: "hotel" }, { key: "h:2", parent: "u:acme", kind: "hotel" }, { key: "u:emea", parent: "", kind: "REGION" }, { key: "h:3", parent: "", kind: "hotel" },
    ]);
  });
  it("shows a part by its hotels, and never calls an unknown one fine", () => {
    const m = orgMap(indexTree({ units, rows: [hotel("1", "gold"), hotel("2", "acme"), hotel("3", "apac")] }), new Map([["1", now("silent")], ["2", now("ok", null, 97)]]));
    const by = Object.fromEntries(m.knots.map((k) => [k.key, k]));
    expect(by["h:1"]).toMatchObject({ tone: "bad", says: ["Hotel", "Not reporting"] });
    expect(by["h:2"]).toMatchObject({ tone: "ok", says: ["Hotel", "No large fault", "Health 97"] });
    expect(by["h:3"]).toMatchObject({ tone: "none", says: ["Hotel", "Not known"] });
    expect(by["u:gold"]).toMatchObject({ tone: "bad", says: ["Brand", "1 hotel, 1 needs you"] });
    expect(by["u:apac"]).toMatchObject({ tone: "warn", says: ["Region", "3 hotels, 1 needs you"] });
    expect(by["u:emea"]).toMatchObject({ tone: "none", says: ["Region", "No hotels"] });
    expect(orgMap(indexTree({ units: [units[0]], rows: [hotel("1", "apac"), hotel("2", "apac")] }), new Map([["1", now("ok")]])).knots.find((k) => k.key === "u:apac")!.tone).toBe("none");
  });
  it("keeps a large organisation readable: hotels in trouble stay, the rest are counted", () => {
    const rows = Array.from({ length: 400 }, (_, i) => hotel(String(i), "gold")), m = orgMap(indexTree({ units, rows }), new Map(rows.map((r, i) => [r.id, now(i % 100 ? "ok" : "bad", "No internet")])));
    expect(m.shape.filter((s) => s.kind === "hotel")).toHaveLength(4);
    expect(m.left).toBe(396);
    expect(m.knots.find((k) => k.key === "u:gold")!.says).toContain("400 hotels, 4 need you");
  });
});

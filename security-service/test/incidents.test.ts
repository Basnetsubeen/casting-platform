import { describe, expect, test } from "vitest";
import { incidentsOf } from "../src/incidents.js";
import type { Threat } from "../src/inspector.js";

const H = 3_600_000, T0 = 1_800_000_000_000;
let id = 0;
const threat = (over: Partial<Threat>): Threat => ({ id: ++id, at: T0, last: T0, count: 1, sid: 2_000_001, title: "ET MALWARE T", category: "x", severity: "Major", blocked: true, outgoing: true, network: "port5", device: { ip: "10.0.0.5", mac: "02:00:00:00:00:05" }, remote: "203.0.113.1", port: 443, ...over });

describe("incidents", () => {
  test("one device's events become one story, in the order of an attack", () => {
    const [one, ...rest] = incidentsOf([
      threat({ at: T0 + 2 * H, last: T0 + 2 * H, tactic: "Command_And_Control", technique: "T1071", blocked: false, severity: "Critical" }),
      threat({ at: T0, last: T0, tactic: "Initial_Access", technique: "T1190", outgoing: false, sid: 2_000_002 }),
      threat({ at: T0 + 3 * H, last: T0 + 3 * H, sid: 1_000_001, category: "Decoy", title: "Called the decoy address" }),
    ], {});
    expect(rest).toEqual([]);
    expect(one).toMatchObject({ device: { ip: "10.0.0.5" }, from: T0, to: T0 + 3 * H, events: 3, state: "open", level: "high", stages: ["Initial access", "Discovery", "Command and control"], techniques: ["T1071", "T1190"] });
    expect(one.advice).toBe("infected");
  });
  test("other devices, and the same device days later, are other incidents", () => {
    expect(incidentsOf([threat({}), threat({ device: { ip: "10.0.0.6", mac: null } }), threat({ at: T0 + 40 * H, last: T0 + 40 * H })], {})).toHaveLength(3);
  });
  test("a device whose address changed is still the same device", () => {
    expect(incidentsOf([threat({}), threat({ at: T0 + H, last: T0 + H, device: { ip: "10.0.0.77", mac: "02:00:00:00:00:05" } })], {})).toMatchObject([{ events: 2, device: { ip: "10.0.0.77" } }]);
  });
  test("a stopped attempt from outside is less urgent than a device acting by itself", () => {
    const [outside] = incidentsOf([threat({ outgoing: false, tactic: "Initial_Access" })], {}), [inside] = incidentsOf([threat({ blocked: false, tactic: "Command_And_Control" })], {});
    expect(outside.score).toBeLessThan(inside.score); expect(outside.advice).toBe("attacked"); expect(outside.level).toBe("low");
  });
  test("closing one keeps it closed until something new happens", () => {
    const first = threat({ id: 900 });
    const cases = { "900": { at: T0 + H, by: "sam", note: "Rebuilt the laptop" } };
    expect(incidentsOf([first], cases)[0]).toMatchObject({ id: "900", state: "closed", note: "Rebuilt the laptop", by: "sam" });
    expect(incidentsOf([first, threat({ at: T0 + 2 * H, last: T0 + 2 * H })], cases)[0].state).toBe("open");
  });
  test("the most urgent come first, open before closed", () => {
    const list = incidentsOf([threat({ id: 1, device: { ip: "10.0.0.1", mac: null }, outgoing: false }), threat({ id: 2, device: { ip: "10.0.0.2", mac: null }, blocked: false, severity: "Critical" }), threat({ id: 3, device: { ip: "10.0.0.3", mac: null }, blocked: false, severity: "Critical" })], { "3": { at: T0 + 1, by: "x", note: "" } });
    expect(list.map((i) => i.id)).toEqual(["2", "1", "3"]);
  });
});

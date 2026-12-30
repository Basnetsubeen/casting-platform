import { describe, expect, it } from "vitest";
import { KIND_IDS } from "../src/events.js";
import { ruleSchema } from "../src/automation.js";
import { describe as sentence, fits, hrefFor, KINDS, RECIPES } from "../../cms/app/lib/events.js";
import { find } from "../../cms/app/lib/products.js";
import { decide, type Plan } from "../../cms/app/lib/gateway.js";

describe("console events", () => {
  it("knows every kind the server sends, and a page for each", () => {
    expect(Object.keys(KINDS).sort()).toEqual([...KIND_IDS].sort());
    for (const kind of KIND_IDS) { const [, product, page] = hrefFor({ kind, product: "system" }).split("/"); expect(find(product, page ?? ""), kind).toBeDefined(); }
  });
  it("offers only recipes the server accepts, all on trial", () => {
    for (const { rule } of RECIPES) {
      expect(ruleSchema.safeParse(rule).error?.issues, rule.name).toBeUndefined();
      expect(rule.trial).toBe(true);
      expect(rule.actions.every((a) => fits(rule.when.kind, a.do))).toBe(true);
    }
  });
  it("says what an automation does in a sentence", () => {
    expect(sentence({ ...RECIPES[0].rule, when: { kind: "threat", level: "high", network: "port3", count: 3, minutes: 10, from: 1320, to: 360 } }, () => "Staff")).toBe("A threat is found 3 times in 10 minutes, high or worse, on Staff, from 22:00 to 06:00");
  });
});

describe("which policy decides", () => {
  const d = { version: 2, routes: [], ports: [{ portId: "port1", role: "WAN" }, { portId: "port2", role: "HOTSPOT", subnet: "10.10.10.0/24", internet: true }, { portId: "port3", role: "CORPORATE", subnet: "10.10.20.0/24", internet: true }, { portId: "port4", role: "LAN", subnet: "10.10.30.0/24", internet: false }],
    rules: [{ from: "port3", to: "port4", protocol: "tcp", port: 554, action: "accept", sourceList: "Office" }, { from: "port3", to: "port4", protocol: "tcp", port: 500, portEnd: 600, action: "drop" }, { from: "port3", to: "port1", protocol: "udp", action: "drop" }] } as unknown as Plan;
  it("takes the first match, and names earlier ones that only cover some addresses", () => {
    expect(decide(d, "port3", "port4", { protocol: "tcp", port: 554 })).toMatchObject({ allow: false, rule: 1, maybe: [0] });
    expect(decide(d, "port3", "", { protocol: "udp", port: 443 })).toMatchObject({ allow: false, rule: 2 });
  });
  it("looks inside zones and service groups, and only counts hours as maybe", () => {
    const z = { ...d, zones: [{ name: "Back", networks: ["port3", "port4"] }], services: [{ name: "Files", tcp: ["445", "8000-8010"] }],
      rules: [{ from: "zone:Back", to: "zone:Back", protocol: "tcp", port: 22, action: "accept", when: "Nights" }, { from: "zone:Back", to: "zone:Back", protocol: "group", service: "Files", action: "accept" }] } as unknown as Plan;
    expect(decide(z, "port3", "port4", { protocol: "tcp", port: 8005 })).toMatchObject({ allow: true, rule: 1 });
    expect(decide(z, "port3", "port4", { protocol: "tcp", port: 8005, portEnd: 8020 }).allow).toBe(false);
    expect(decide(z, "port3", "port4", { protocol: "udp", port: 445 }).allow).toBe(false);
    expect(decide(z, "port3", "port4", { protocol: "tcp", port: 22 })).toMatchObject({ allow: false, rule: null, maybe: [0] });
    expect(decide(z, "port3", "", { protocol: "tcp", port: 8005 })).toMatchObject({ allow: true, rule: null });
  });
  it("falls back to what always applies", () => {
    expect(decide(d, "port3", "", { protocol: "tcp", port: 443 })).toMatchObject({ allow: true, rule: null });
    expect(decide(d, "port3", "port4", { protocol: "tcp", port: 80 }).allow).toBe(false);
    expect(decide(d, "port2", "port4", { protocol: "tcp", port: 80 }).allow).toBe(false);
    expect(decide(d, "port4", "", { protocol: "tcp", port: 443 }).allow).toBe(false);
  });
});

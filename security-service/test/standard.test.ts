import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { ALWAYS_ALLOWED, CATALOG, LIBRARY, WEB } from "../src/catalog.js";
import { FILE_TYPES } from "../src/files.js";
import type { Network } from "../src/networks.js";
import { policySchema, standardSchema, withStandard } from "../src/policy.js";

const nets: Network[] = [{ id: "port2", role: "HOTSPOT", subnet: "10.10.20.0/24" }, { id: "port5", role: "CORPORATE", subnet: "10.10.40.0/24" }];
const apply = (own: object, standard: object) => withStandard(policySchema.parse(own), standardSchema.parse(standard), nets);

test("head office adds to what the hotel blocks and never takes away", () => {
  const p = apply({ networks: { port2: { mode: "block", apps: ["netflix"], sites: ["a.com"] } }, files: { port2: ["programs"] } },
    { guests: { apps: ["bittorrent", "netflix"], sites: ["b.com"] }, hotel: { apps: ["tiktok"] } });
  expect(p.networks.port2).toEqual({ mode: "block", apps: ["netflix", "bittorrent"], sites: ["a.com", "b.com"] });
  expect(p.networks.port5).toEqual({ mode: "block", apps: ["tiktok"], sites: [] });
  expect(p.files.port2).toEqual(["programs"]);
});
test("threat checks are at least as strong as head office asks", () => {
  expect(apply({ threats: "off" }, { threats: "watch" }).threats).toBe("watch");
  expect(apply({ threats: "block" }, { threats: "watch" }).threats).toBe("block");
  // A hotel can't switch a whole category off underneath the standard.
  expect(apply({ threats: "block", categories: { malware: "off", scans: "block" } }, { threats: "watch" }).categories).toEqual({ scans: "block" });
});
test("an allow-only network loses what head office blocks, and stays allow-only when nothing is left", () => {
  const own = { networks: { port2: { mode: "allow", apps: ["netflix", "zoom"], sites: ["www.netflix.com", "hotel.com"] } } };
  expect(apply(own, { guests: { apps: ["netflix"] } }).networks.port2).toEqual({ mode: "allow", apps: ["zoom"], sites: ["hotel.com"] });
  expect(apply({ networks: { port2: { mode: "allow", apps: ["netflix"], sites: [] } } }, { guests: { apps: ["netflix"] } }).networks.port2).toEqual({ mode: "allow", apps: [], sites: [ALWAYS_ALLOWED[0]] });
});
test("skips apps and settings this version doesn't know, and changes nothing without a standard", () => {
  const own = policySchema.parse({ networks: { port2: { mode: "block", apps: ["netflix"], sites: [] } } });
  expect(apply({}, { guests: { apps: ["tomorrow", "steam"], files: ["future"] }, later: 1 }).networks.port2?.apps).toEqual(["steam"]);
  expect(withStandard(own, standardSchema.parse({}), nets)).toEqual(own);
  expect(standardSchema.safeParse({ guests: { sites: ['x"; sid:1'] } }).success).toBe(false);
});
test("the hub offers the same apps and file types as this service", () => {
  const hub = JSON.parse(readFileSync(new URL("../../cms/app/lib/app-catalog.json", import.meta.url), "utf8"));
  expect(hub.apps).toEqual(CATALOG.map(({ id, name, group, domains }) => ({ id, name, group, ...(domains && { domains }) })));
  expect(hub.files).toEqual(FILE_TYPES.map(({ id, name }) => ({ id, name })));
});
test("the console offers the longer list of apps and the categories of this service", () => {
  const more = JSON.parse(readFileSync(new URL("../../cms/app/lib/app-library.json", import.meta.url), "utf8"));
  expect(more.apps).toEqual(LIBRARY.map(({ id, name, group }) => ({ id, name, group })));
  expect(more.categories).toEqual(WEB.map(({ id, name, note, domains }) => ({ id, name, note, size: domains.length })));
});
test("countries and safe search add up to the stricter of the two", () => {
  const p = apply({ countries: ["XA"], safeSearch: { search: false, youtube: "strict" } }, { countries: ["XB", "XA"], safeSearch: { search: true, youtube: "moderate" } });
  expect(p.countries).toEqual(["XA", "XB"]);
  expect(p.safeSearch).toEqual({ search: true, youtube: "strict" });
});

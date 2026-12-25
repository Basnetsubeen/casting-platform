import { expect, it } from "vitest";
import { find, MOVED, OLD_LINKS, oldLink, pagesFor, PRODUCTS, search } from "../../cms/app/lib/products.js";
import { ROLE_PERMISSIONS } from "../src/permissions.js";

const path = (link: string) => link.split("?")[0];
const paths = PRODUCTS.flatMap((p) => p.groups.flatMap((g) => g.pages.map((v) => "/" + p.id + (v.id ? "/" + v.id : ""))));

it("gives every page one address, and every product an overview except the review list, which starts with what is waiting", () => {
  expect(new Set(paths).size).toBe(paths.length);
  for (const p of PRODUCTS) expect(find(p.id, "")?.page.label).toBe(p.id === "review" ? "Waiting for you" : "Overview");
});

it("keeps the menu to two levels: a short list per product, with tabs for what belongs together", () => {
  for (const p of PRODUCTS) {
    expect(p.groups.reduce((n, g) => n + (g.label ? 1 : g.pages.length), 0), p.id).toBeLessThanOrEqual(14);
    for (const g of p.groups) if (g.label) expect(g.pages.length, g.label).toBeGreaterThan(1);
  }
});

it("sends every address from the old menus to a page that exists", () => {
  for (const sections of Object.values(OLD_LINKS)) for (const link of Object.values(sections)) expect([...paths, "/"]).toContain(path(link));
  for (const [from, to] of Object.entries(MOVED)) { expect(paths).toContain(to); expect(paths).not.toContain("/" + from.replace(/\/$/, "")); }
  expect(oldLink("management", "?section=monitor", "")).toBe("/system/monitor");
  expect(oldLink("admin", "?section=tv-home", "")).toBe("/iptv/classes");
  expect(oldLink("config", "", "#wifi-portal")).toBe("/gateway/portals");
  expect(oldLink("devices", "?section=offline", "")).toBe("/rooms/devices?status=offline");
  // No section, or one nobody knows, still opens something useful.
  expect([oldLink("admin", "", ""), oldLink("config", "?section=nope", ""), oldLink("management", "", "")]).toEqual(["/", "/system", null]);
});

it("shows each role only the pages it may use", () => {
  const see = (role: keyof typeof ROLE_PERMISSIONS) => pagesFor((p) => ROLE_PERMISSIONS[role].includes(p)).map((p) => p.id);
  expect(see("ADMINISTRATOR")).toEqual(PRODUCTS.map((p) => p.id));
  expect(see("CONTENT_EDITOR")).toEqual(["review", "casting", "iptv", "rooms"]);
  expect(see("FRONT_DESK")).not.toContain("security");
});

it("finds a page by its name or by what people call it", () => {
  const all = () => true;
  expect(search("dnat", all)[0].href).toBe("/security/nat");
  expect(search("failover", all).map((v) => v.href)).toContain("/network/spare");
  expect(search("captive", all)[0].href).toBe("/gateway/portals");
  expect(search("dhcp", all)[0].href).toBe("/network/dhcp");
  expect(search("dhcp", () => false)).toEqual([]);
  expect(search("  ", all)).toEqual([]);
});

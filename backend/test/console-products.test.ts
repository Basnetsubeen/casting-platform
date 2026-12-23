import { expect, it } from "vitest";
import { find, OLD_LINKS, oldLink, pagesFor, PRODUCTS, search } from "../../cms/app/lib/products.js";
import { ROLE_PERMISSIONS } from "../src/permissions.js";

const path = (link: string) => link.split("?")[0];
const paths = PRODUCTS.flatMap((p) => p.groups.flatMap((g) => g.pages.filter((v) => !v.to).map((v) => "/" + p.id + (v.id ? "/" + v.id : ""))));

it("gives every page one address and every product an overview", () => {
  expect(new Set(paths).size).toBe(paths.length);
  for (const p of PRODUCTS) expect(find(p.id, "")?.page.label).toBe("Overview");
  for (const p of PRODUCTS) for (const g of p.groups) for (const v of g.pages) if (v.to) expect(paths).toContain(v.to);
});

it("sends every address from the old menus to a page that exists", () => {
  for (const sections of Object.values(OLD_LINKS)) for (const link of Object.values(sections)) expect([...paths, "/"]).toContain(path(link));
  expect(oldLink("management", "?section=monitor", "")).toBe("/management/monitor");
  expect(oldLink("admin", "?section=tv-home", "")).toBe("/iptv/classes");
  expect(oldLink("config", "", "#wifi-portal")).toBe("/gateway/portals");
  expect(oldLink("devices", "?section=offline", "")).toBe("/management/devices?status=offline");
  // No section, or one nobody knows, still opens something useful.
  expect([oldLink("admin", "", ""), oldLink("config", "?section=nope", ""), oldLink("management", "", "")]).toEqual(["/iptv", "/management", null]);
});

it("shows each role only the pages it may use", () => {
  const see = (role: keyof typeof ROLE_PERMISSIONS) => pagesFor((p) => ROLE_PERMISSIONS[role].includes(p)).map((p) => p.id);
  expect(see("ADMINISTRATOR")).toEqual(PRODUCTS.map((p) => p.id));
  expect(see("CONTENT_EDITOR")).toEqual(["casting", "iptv", "rooms"]);
  expect(see("FRONT_DESK")).not.toContain("security");
});

it("finds a page by its name or by what people call it", () => {
  const all = () => true;
  expect(search("dnat", all)[0].href).toBe("/security/nat");
  expect(search("captive", all)[0].href).toBe("/gateway/portals");
  expect(search("dhcp", all)[0].href).toBe("/management/dhcp");
  expect(search("dhcp", () => false)).toEqual([]);
  expect(search("  ", all)).toEqual([]);
});

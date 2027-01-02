import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { describeChange } from "../../cms/app/lib/audit.js";
import { DEVICE_ROUTES } from "../src/shield.js";

const src = new URL("../src/", import.meta.url);
const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts") && !f.endsWith(" 2.ts"));
const routes = files.flatMap((f) => [...readFileSync(new URL(encodeURI(f), src), "utf8").matchAll(/app\.(post|put|patch|delete)(?:<[^(]*>)?\(\s*["`](\/api\/[^"`$]+)["`]/g)].map((m) => [m[1].toUpperCase(), m[2]] as const));
// Guests, TVs, iPads, hotel systems and the hub: no console account makes these requests.
const NOT_STAFF = /^\/api\/(auth\/mfa|device\/wait$|emergency\/panel$|fleet|site|casting\/app-start|iptv\/(playback|unlock|watch)|pair|pms\/webhook$|portal\/(brand|signin|sms|return)|room-phone|screen\/pair|tablet|tv\/(announcement-receipt$|landing-receipt$|films|housekeeping|launch|pair|room|speed))/;

it("names every change staff can make", () => {
  const staff = routes.filter(([, r]) => !NOT_STAFF.test(r));
  expect(staff.length).toBeGreaterThan(80);
  expect(staff.filter(([m, r]) => !describeChange(m, r, r.replace(/:\w+/g, "x"))).map((r) => r.join(" "))).toEqual([]);
});
it("lets every TV reach what a TV calls, or the shield turns it away as staff", () => {
  expect(routes.filter(([m, r]) => r.startsWith("/api/tv/") && NOT_STAFF.test(r) && !DEVICE_ROUTES.has(m + " " + r)).map((r) => r.join(" "))).toEqual([]);
});
it("says what was changed and where", () => {
  expect(describeChange("PUT", "/api/rooms/:roomNumber/guest", "/api/rooms/40%201/guest")).toBe("Changed the guest in room 40 1");
  expect(describeChange("POST", "/api/dm/*", "/api/dm/devices/d1/actions/reboot")).toBe("Ran “reboot” on a device");
  expect(describeChange("POST", "/api/dm/*", "/api/dm/devices")).toBe("Added a device");
  expect(describeChange("POST", "/api/dm/*", "/api/dm/equipment/e1/check")).toBe("Checked a switch or access point");
  expect(describeChange("POST", "/api/dm/*", "/api/dm/equipment/e1/restart")).toBe("Restarted an access point through its socket");
  expect(describeChange("PATCH", "/api/dm/*", "/api/dm/equipment/e1")).toBe("Changed a switch or access point");
  expect(describeChange("POST", "/api/dm/*", "/api/dm/air/move")).toBe("Changed an access point’s channel");
  expect(describeChange("DELETE", "/api/dm/*", "/api/dm/air")).toBe("Deleted the Wi-Fi controller");
  expect(describeChange("POST", "/api/fleet/hotels/:id/shell", "/api/fleet/hotels/h1/shell")).toBe("Opened a hotel’s root shell");
  expect(describeChange("POST", "/api/network/gateway", "/api/network/gateway")).toBe("Applied or checked gateway settings");
  expect(describeChange("POST", "/api/network/gateway/pair", "/api/network/gateway/pair")).toBe("Paired, switched or removed the spare device");
  expect(describeChange("POST", "/api/network/gateway/guest-check", "/api/network/gateway/guest-check")).toBe("Tested the guest networks");
  expect(describeChange("DELETE", "/api/menus/items/:itemId", "/api/menus/items/i")).toBe("Deleted a dish");
  expect(describeChange("POST", "/api/fleet/remote/:session/*", "/api/fleet/hotels/perth/console/network/gateway")).toBe("Applied or checked gateway settings, at perth");
  expect(describeChange("POST", "/api/fleet/hotels/:id/console", "/api/fleet/hotels/perth/console")).toBe("Opened the controller of perth");
  expect(describeChange("POST", "/api/hub-console", "/api/hub-console")).toBe("Opened this controller from the hub");
  expect(describeChange("POST", "/api/new-thing", "/api/new-thing")).toBeUndefined();
  expect(describeChange("PUT", "/api/rooms/:roomNumber/guest", "/api/rooms/%zz/guest")).toBe("Changed the guest in room %zz");
});
it("never encodes a request twice: api() already turns the body into JSON", () => {
  const app = new URL("../../cms/app/", import.meta.url), pages = readdirSync(app, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f) && !/ 2\.tsx?$/.test(f));
  expect(pages.length).toBeGreaterThan(50);
  expect(pages.filter((f) => /\bapi(<[^(]*>)?\([^;]*?body: JSON\.stringify/.test(readFileSync(new URL(encodeURI(f), app), "utf8")))).toEqual([]);
});

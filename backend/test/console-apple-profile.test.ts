import { expect, it } from "vitest";
import { appleProfile } from "../../cms/app/lib/apple-profile.js";

const made = { name: "till-1", until: Date.parse("2028-12-31T00:00:00Z"), apple: "QUJD" }, ca = "-----BEGIN CERTIFICATE-----\nREVG\nR0hJ\n-----END CERTIFICATE-----\n";
const value = (xml: string, key: string) => new RegExp(`<key>${key}</key>\\s*<(?:string|data)>([^<]*)<`).exec(xml)?.[1];

it("installs the device's certificate and trusts the hotel's, without its password", () => {
  const xml = appleProfile(made, ca, "signin.hotel.internal", "");
  expect(xml).toContain("<data>QUJD</data>"); expect(xml).toContain("<data>REVGR0hJ</data>");
  expect(xml).not.toMatch(/<key>Password<|com\.apple\.wifi/);
  // The same name each time, so a renewed file replaces the old one on the device.
  expect(value(xml, "PayloadIdentifier")).toBe(value(appleProfile(made, ca, "signin.hotel.internal", ""), "PayloadIdentifier"));
});
it("joins the named Wi-Fi, and only gives the certificate to this hotel's gateway", () => {
  const xml = appleProfile(made, ca, "signin.hotel.internal", "Tom & Sons <staff>"), ids = [...xml.matchAll(/<key>PayloadUUID<\/key>\s*<string>([^<]+)</g)].map((m) => m[1]);
  expect(value(xml, "SSID_STR")).toBe("Tom &amp; Sons &lt;staff&gt;");
  expect(new Set(ids).size).toBe(4);
  for (const id of ids) expect(id).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/);
  expect(ids).toContain(value(xml, "PayloadCertificateUUID"));
  expect(ids).toContain(/PayloadCertificateAnchorUUID<\/key>\s*<array>\s*<string>([^<]+)</.exec(xml)![1]);
  expect(xml).toMatch(/TLSTrustedServerNames<\/key>\s*<array>\s*<string>signin\.hotel\.internal</);
});

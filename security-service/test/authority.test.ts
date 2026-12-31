import { execFileSync } from "node:child_process";
import { createPrivateKey, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Opener } from "../src/opener.js";
import { accept, issue, request } from "../src/tls/x509.js";

// OpenSSL stands in for the company's certificate server: another maker's code, an RSA key and a long name.
// A minute ahead, because the certificates below are made after this line.
const now = Date.now() + 60_000, dir = mkdtempSync(path.join(tmpdir(), "authority-")), at = (f: string) => path.join(dir, f);
const ssl = (...args: string[]) => execFileSync("openssl", args, { stdio: ["ignore", "pipe", "pipe"] }).toString();
const root = (name: string) => ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", at(name + ".key"), "-out", at(name + ".pem"), "-days", "3650", "-subj", `/C=NP/O=Example Hotels, Ltd./OU=IT/CN=${name}`, "-config", at("conf"), "-extensions", "ca");
const CA = "basicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid\n";
function sign(csr: string, { by = "Example Root", ext = CA, days = 1000 } = {}) {
  writeFileSync(at("ask"), csr); writeFileSync(at("ext"), ext);
  ssl("x509", "-req", "-in", at("ask"), "-CA", at(by + ".pem"), "-CAkey", at(by + ".key"), "-set_serial", String(Math.floor(Math.random() * 1e9)), "-days", String(days), "-sha256", "-extfile", at("ext"), "-out", at("signed"));
  return readFileSync(at("signed"), "utf8");
}
beforeAll(() => {
  writeFileSync(at("conf"), "[req]\ndistinguished_name=dn\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n");
  root("Example Root"); root("Other Root");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("an authority signed by the hotel's own", () => {
  test("the request is well formed, asks for an authority, and holds no key", () => {
    const made = request("Hotel network security 1A2B");
    writeFileSync(at("ask"), made.csr);
    const text = ssl("req", "-in", at("ask"), "-noout", "-verify", "-text");
    expect(text).toMatch(/Hotel network security 1A2B/); expect(text).toMatch(/CA:TRUE/); expect(text).toMatch(/Certificate Sign/);
    expect(made.csr).not.toMatch(/PRIVATE/);
  });
  test("a device that trusts only the company's authority accepts the sites it signs", () => {
    const { key, csr } = request("Hotel network security 1A2B");
    const chain = accept(sign(csr), key, now);
    const [leaf, own] = issue("www.example.com", { key, cert: chain }, now).cert.split(/(?<=END CERTIFICATE-----\n)/);
    writeFileSync(at("leaf"), leaf); writeFileSync(at("own"), own);
    expect(ssl("verify", "-CAfile", at("Example Root.pem"), "-untrusted", at("own"), at("leaf"))).toMatch(/OK/);
    expect(new X509Certificate(leaf).checkIssued(new X509Certificate(own))).toBe(true);
  });
  test("a company that changes the name while signing is followed", () => {
    const { key, csr } = request("Hotel network security 1A2B");
    writeFileSync(at("ask"), csr);
    // Some servers write the name again in their own way, so the issuer has to be copied, not made from its text.
    const cert = accept(sign(csr), key, now), leaf = new X509Certificate(issue("a.example", { key, cert }, now).cert);
    expect(leaf.issuer).toBe(new X509Certificate(cert).subject);
  });
  test("takes the whole chain in any order, and leaves other text out", () => {
    const { key, csr } = request("Hotel"), own = sign(csr), top = readFileSync(at("Example Root.pem"), "utf8");
    expect(accept(`Bag Attributes\n${top}\n${own}`, key, now).match(/BEGIN CERTIFICATE/g)).toHaveLength(2);
    expect(new X509Certificate(accept(top + own, key, now)).checkPrivateKey(createPrivateKey(key))).toBe(true);
    // A certificate that isn't part of the chain would only confuse the device.
    expect(accept(own + readFileSync(at("Other Root.pem"), "utf8"), key, now).match(/BEGIN CERTIFICATE/g)).toHaveLength(1);
  });
  test("refuses what would break every website, in plain words", () => {
    const { key, csr } = request("Hotel"), other = request("Hotel");
    for (const [pem, why] of [
      ["hello", /no certificate/i], [readFileSync(at("Example Root.key"), "utf8"), /private key/i], [sign(other.csr), /this request/i],
      [sign(csr, { ext: "basicConstraints=critical,CA:FALSE\n" }), /may not sign/i], [sign(csr, { ext: CA + "extendedKeyUsage=clientAuth\n" }), /websites/i],
      [sign(csr, { days: 20 }), /30 days/], ["-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n", /read/i],
    ] as const) expect(() => accept(pem, key, now), String(why)).toThrow(why);
    expect(() => accept(sign(csr), key, now + 1200 * 86_400_000)).toThrow(/30 days|ended/);
  });
});

describe("the opener's certificate", () => {
  const opener = () => new Opener({ run: async () => ({ code: 0, stdout: Buffer.from(""), stderr: Buffer.from("") }) } as never, mkdtempSync(path.join(dir, "tls-")), () => now);
  test("changes only when the signed certificate arrives", async () => {
    const o = opener(); await o.newCertificate();
    const before = (await o.certificate())!, csr = await o.request();
    expect(await o.request()).toBe(csr);
    expect([await o.certificate(), await o.asked()]).toEqual([before, true]);
    await expect(o.install("nonsense")).rejects.toThrow(/no certificate/i);
    expect((await o.certificate())!.fingerprint).toBe(before.fingerprint);
    await o.install(sign(csr));
    expect(await o.certificate()).toMatchObject({ signedBy: "Example Root", name: expect.stringMatching(/^Hotel network security/) });
    expect(await o.asked()).toBe(false);
    await expect(o.install(sign(csr))).rejects.toThrow(/request first/i);
  });
  test("a power cut between the certificate and its key is put right", async () => {
    const o = opener(), folder = (o as unknown as { dir: string }).dir; await o.newCertificate();
    const csr = await o.request(); writeFileSync(path.join(folder, "ca.pem"), accept(sign(csr), readFileSync(path.join(folder, "next.key"), "utf8"), now));
    await o.start([], { networks: [], groups: [], sites: [], badCertificates: "block" });
    const found = (await o.certificate())!;
    expect(new X509Certificate(found.pem).checkPrivateKey(createPrivateKey(readFileSync(path.join(folder, "ca.key"))))).toBe(true);
    expect(await o.asked()).toBe(false);
  });
  test("one made here afterwards drops the old request", async () => {
    const o = opener(); await o.newCertificate(); await o.request(); await o.newCertificate();
    expect([(await o.certificate())!.signedBy, await o.asked()]).toEqual([null, false]);
  });
});

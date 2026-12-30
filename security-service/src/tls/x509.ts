import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, X509Certificate, type KeyObject } from "node:crypto";
import { isIPv4 } from "node:net";

/** A certificate and its key, as PEM text. */
export interface Pair { cert: string; key: string }
const DAY = 86_400_000;

// Just enough DER to write two kinds of certificate and a request for one. Node can read certificates but not make them.
function der(tag: number, ...parts: (Buffer | number[])[]): Buffer {
  const body = Buffer.concat(parts.map((p) => Buffer.from(p as Buffer))), n = body.length;
  return Buffer.concat([Buffer.from([tag, ...(n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255])]), body]);
}
const seq = (...parts: (Buffer | number[])[]) => der(0x30, ...parts);
const oid = (...bytes: number[]) => der(0x06, bytes);
const ECDSA_SHA256 = seq(oid(0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02));
const name = (cn: string) => seq(der(0x31, seq(oid(0x55, 0x04, 0x03), der(0x0c, Buffer.from(cn)))));
const time = (at: number) => der(0x17, Buffer.from(new Date(at).toISOString().replace(/^\d\d|[-:T]|\.\d+/g, "")));
const extension = (id: number, critical: boolean, value: Buffer) => seq(oid(0x55, 0x1d, id), ...(critical ? [der(0x01, [0xff])] : []), der(0x04, value));
const keyId = (spki: Buffer) => createHash("sha256").update(spki).digest().subarray(0, 20);
const spkiOf = (key: KeyObject) => createPublicKey(key).export({ type: "spki", format: "der" });

const pem = (kind: string, data: Buffer) => `-----BEGIN ${kind}-----\n${data.toString("base64").replace(/.{64}(?=.)/g, "$&\n")}\n-----END ${kind}-----\n`;

/** Where the content of the DER value at `at` starts, and where the value ends. */
function span(b: Buffer, at = 0): [number, number] {
  const n = b[at + 1], more = n < 128 ? 0 : n & 127, from = at + 2 + more;
  return [from, from + (more ? b.readUIntBE(at + 2, more) : n)];
}
/** The values inside a DER value. Only for certificates OpenSSL has already read. */
function inside(b: Buffer): Buffer[] {
  const found: Buffer[] = [];
  for (let [at, end] = span(b); at < end;) { const to = span(b, at)[1]; found.push(b.subarray(at, to)); at = to; }
  return found;
}
/** An authority's name and key number exactly as in its certificate. Devices compare the bytes, not the text. */
function signer(cert: X509Certificate): { name: Buffer; keyId: Buffer | null } {
  const [, , , , , subject, , ...rest] = inside(inside(cert.raw)[0]);
  const listed = rest.find((v) => v[0] === 0xa3), id = listed && inside(inside(listed)[0]).map(inside).find((e) => e[0].equals(oid(0x55, 0x1d, 0x0e)))?.at(-1);
  return { name: subject, keyId: id ? inside(id)[0].subarray(2) : null };
}

function write(subject: string, spki: Buffer, issuer: Buffer, by: KeyObject, from: number, to: number, extensions: Buffer[]) {
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x40; // positive, and never shorter
  const body = seq(der(0xa0, der(0x02, [2])), der(0x02, serial), ECDSA_SHA256, issuer, seq(time(from), time(to)), name(subject), spki, der(0xa3, seq(...extensions)));
  return pem("CERTIFICATE", seq(body, ECDSA_SHA256, der(0x03, [0], sign("sha256", body, by))));
}

/** The hotel's own authority. It can sign sites only, not other authorities. */
export function makeAuthority(subject: string, now: number, years = 5): Pair {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" }), spki = spkiOf(privateKey);
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    cert: write(subject, spki, name(subject), privateKey, now - DAY, now + years * 365 * DAY, [
      extension(0x13, true, seq(der(0x01, [0xff]), der(0x02, [0]))), extension(0x0f, true, der(0x03, [1, 0x06])), extension(0x0e, false, der(0x04, keyId(spki)))]),
  };
}

export class BadCertificate extends Error {}
/** A key that stays here, and a request the hotel's own certificate server can sign. */
export function request(subject: string): { key: string; csr: string } {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const wanted = seq(extension(0x13, true, seq(der(0x01, [0xff]), der(0x02, [0]))), extension(0x0f, true, der(0x03, [1, 0x06])));
  const body = seq(der(0x02, [0]), name(subject), spkiOf(privateKey), der(0xa0, seq(oid(0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x09, 0x0e), der(0x31, wanted))));
  return { key: privateKey.export({ type: "pkcs8", format: "pem" }) as string, csr: pem("CERTIFICATE REQUEST", seq(body, ECDSA_SHA256, der(0x03, [0], sign("sha256", body, privateKey)))) };
}
/** The signed certificate and those above it, in order. Refuses anything that would make devices warn about every website. */
export function accept(text: string, key: string, now: number): string {
  if (/PRIVATE KEY/.test(text)) throw new BadCertificate("This file holds a private key. Upload only the signed certificate, and keep the key secret.");
  const blocks = text.match(/-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----/g) ?? [];
  if (!blocks.length) throw new BadCertificate("There is no certificate in this file. Choose Base-64 (PEM) when you download it.");
  let all: X509Certificate[];
  try { all = blocks.slice(0, 10).map((b) => new X509Certificate(b)); } catch { throw new BadCertificate("The certificate can’t be read."); }
  const by = createPrivateKey(key), own = all.find((c) => c.checkPrivateKey(by));
  if (!own) throw new BadCertificate("This certificate wasn’t made from this request. Sign the latest request and upload the result.");
  if (!own.ca) throw new BadCertificate("This certificate may not sign others. Sign the request as a subordinate certificate authority.");
  if (own.keyUsage && !own.keyUsage.some((use) => ["1.3.6.1.5.5.7.3.1", "2.5.29.37.0"].includes(use))) throw new BadCertificate("This certificate isn’t allowed to sign for websites. Sign the request without an extended key usage.");
  if (Date.parse(own.validFrom) > now) throw new BadCertificate("This certificate isn’t valid yet. Check the clock on the certificate server.");
  if (Date.parse(own.validTo) < now + 30 * DAY) throw new BadCertificate("This certificate has to work for at least 30 days from now.");
  const chain = [own];
  for (let next: X509Certificate | undefined = own; next;) {
    const last: X509Certificate = next;
    next = all.find((c) => !chain.includes(c) && last.checkIssued(c) && last.verify(c.publicKey));
    if (next) chain.push(next);
  }
  return chain.map((c) => pem("CERTIFICATE", c.raw)).join("");
}

let site: { key: string; spki: Buffer } | null = null;
/** A month-long certificate for one site, followed by the authority's own. Sites share one key, made again at each start. */
export function issue(host: string, authority: Pair, now: number): Pair {
  if (!site) { const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" }); site = { key: privateKey.export({ type: "pkcs8", format: "pem" }) as string, spki: spkiOf(privateKey) }; }
  const by = createPrivateKey(authority.key), above = signer(new X509Certificate(authority.cert));
  const alt = isIPv4(host) ? der(0x87, host.split(".").map(Number)) : der(0x82, Buffer.from(host));
  const cert = write(host.slice(0, 64), site.spki, above.name, by, now - DAY, now + 30 * DAY, [
    extension(0x13, true, seq()), extension(0x0f, true, der(0x03, [7, 0x80])), extension(0x25, false, seq(oid(0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x01))),
    extension(0x11, false, seq(alt)), ...(above.keyId ? [extension(0x23, false, seq(der(0x80, above.keyId)))] : [])]);
  return { key: site.key, cert: cert + authority.cert };
}

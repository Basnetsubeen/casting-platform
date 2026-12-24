import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, X509Certificate, type KeyObject } from "node:crypto";
import { isIPv4 } from "node:net";

/** A certificate and its key, as PEM text. */
export interface Pair { cert: string; key: string }
const DAY = 86_400_000;

// Just enough DER to write two kinds of certificate. Node can read certificates but not make them.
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

function write(subject: string, spki: Buffer, issuer: string, by: KeyObject, from: number, to: number, extensions: Buffer[]) {
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x40; // positive, and never shorter
  const body = seq(der(0xa0, der(0x02, [2])), der(0x02, serial), ECDSA_SHA256, name(issuer), seq(time(from), time(to)), name(subject), spki, der(0xa3, seq(...extensions)));
  const cert = seq(body, ECDSA_SHA256, der(0x03, [0], sign("sha256", body, by)));
  return `-----BEGIN CERTIFICATE-----\n${cert.toString("base64").replace(/.{64}(?=.)/g, "$&\n")}\n-----END CERTIFICATE-----\n`;
}

/** The hotel's own authority. It can sign sites only, not other authorities. */
export function makeAuthority(subject: string, now: number, years = 5): Pair {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" }), spki = spkiOf(privateKey);
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    cert: write(subject, spki, subject, privateKey, now - DAY, now + years * 365 * DAY, [
      extension(0x13, true, seq(der(0x01, [0xff]), der(0x02, [0]))), extension(0x0f, true, der(0x03, [1, 0x06])), extension(0x0e, false, der(0x04, keyId(spki)))]),
  };
}

let site: { key: string; spki: Buffer } | null = null;
/** A month-long certificate for one site, followed by the authority's own. Sites share one key, made again at each start. */
export function issue(host: string, authority: Pair, now: number): Pair {
  if (!site) { const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" }); site = { key: privateKey.export({ type: "pkcs8", format: "pem" }) as string, spki: spkiOf(privateKey) }; }
  const by = createPrivateKey(authority.key), issuer = /CN=(.*)/.exec(new X509Certificate(authority.cert).subject)![1];
  const alt = isIPv4(host) ? der(0x87, host.split(".").map(Number)) : der(0x82, Buffer.from(host));
  const cert = write(host.slice(0, 64), site.spki, issuer, by, now - DAY, now + 30 * DAY, [
    extension(0x13, true, seq()), extension(0x0f, true, der(0x03, [7, 0x80])), extension(0x25, false, seq(oid(0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x01))),
    extension(0x11, false, seq(alt)), extension(0x23, false, seq(der(0x80, keyId(spkiOf(by)))))]);
  return { key: site.key, cert: cert + authority.cert };
}

import { createPrivateKey, createPublicKey, hkdfSync, sign, verify } from "node:crypto";
import { z } from "zod";
import type { PrismaClient, SiteLicense } from "@prisma/client";
import { hotelId } from "./report.js";

export function extend(base: Date, months: number) {
  const end = new Date(base);
  end.setUTCDate(1);
  end.setUTCMonth(end.getUTCMonth() + months + 1, 0);
  end.setUTCDate(Math.min(base.getUTCDate(), end.getUTCDate()));
  return end;
}
export const licensedChange = (kind: string) =>
  ["publish", "policy", "create", "edit", "remove", "restart"].includes(kind);

// Separate signing domain. A dedicated high-entropy seed allows independent JWT rotation.
function key() {
  const secret = process.env.FLEET_LICENSE_SECRET || process.env.FLEET_JWT_SECRET;
  if (!secret || secret.length < 32) throw Error("Missing license signing secret");
  const seed = hkdfSync("sha256", secret, "fleet", "site-license-v1", 32);
  return createPrivateKey({
    type: "pkcs8",
    format: "der",
    key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(seed)]),
  });
}
export const pin = () => createPublicKey(key()).export({ type: "spki", format: "der" }).toString("base64");
const grant = z
  .object({
    hotelId,
    term: z.enum(["temporary", "annual"]),
    revision: z.number().int().positive(),
    expires: z.string().datetime(),
  })
  .strict();
export function issue({ hotelId, revision, term, expires }: SiteLicense) {
  const body = Buffer.from(JSON.stringify({ hotelId, revision, term, expires })).toString("base64url");
  return body + "." + sign(null, Buffer.from(body), key()).toString("base64url");
}
export function validate(value: string, id: string, publicPin: string) {
  const [body, sig, extra] = value.split(".");
  const pub = createPublicKey({ type: "spki", format: "der", key: Buffer.from(publicPin, "base64") });
  if (
    extra !== undefined ||
    !body ||
    !sig ||
    pub.asymmetricKeyType !== "ed25519" ||
    !verify(null, Buffer.from(body), pub, Buffer.from(sig, "base64url"))
  )
    throw Error("Invalid license signature");
  const data = grant.parse(JSON.parse(Buffer.from(body, "base64url").toString()));
  if (data.hotelId !== id) throw Error("License site mismatch");
  return data;
}
const slot = (id: string) => "license:" + id;
export async function storeGrant(db: PrismaClient, id: string, value: string, publicPin: string) {
  const data = validate(value, id, publicPin);
  return db.$transaction(
    async (tx) => {
      const where = { id: slot(id) };
      const old = await tx.siteConfig.findUnique({ where });
      if (old) {
        const prior = z.object({ revision: z.number(), value: z.string() }).parse(old.payload);
        if (prior.revision > data.revision || (prior.revision === data.revision && prior.value !== value))
          throw Error("Old license revision");
        if (prior.value === value) return data.revision;
      }
      const payload = { revision: data.revision, value };
      await tx.siteConfig.upsert({ where, create: { ...where, payload }, update: { payload } });
      return data.revision;
    },
    { isolationLevel: "Serializable" },
  );
}
export async function localPermission(db: PrismaClient, id: string) {
  const publicPin = process.env.FLEET_LICENSE_PIN;
  if (!publicPin) return true; // legacy installations still checked by hub at dispatch
  const row = await db.siteConfig.findUnique({ where: { id: slot(id) } });
  // Explicit opt-in for an existing site during initial enrollment only.
  // Once a signed record exists an expired grant must never fall back.
  if (!row) return process.env.FLEET_LICENSE_MIGRATION === "1";
  const { value } = z.object({ value: z.string() }).parse(row.payload);
  return Date.parse(validate(value, id, publicPin).expires) > Date.now();
}

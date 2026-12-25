import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { z } from "zod";

/** A key on a staff member's phone, computer or security key. Only its public half is kept. */
export type Passkey = { id: string; key: string; /** The address it was made on. It signs for no other. */ origin: string; name: string; counter: number; addedAt: string; usedAt: string | null };
export const MAX_PASSKEYS = 10;

const bytes = (max: number) => z.string().min(1).max(max).regex(/^[\w-]+$/);
export const madeKey = z.object({ id: bytes(1400), key: bytes(1400), clientData: bytes(4000), authData: bytes(4000) }).strict();
export const usedKey = z.object({ id: bytes(1400), clientData: bytes(4000), authData: bytes(4000), signature: bytes(2000) }).strict();

const raw = (s: string) => Buffer.from(s, "base64url"), sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest();
const TOUCHED_AND_UNLOCKED = 0x01 | 0x04, HOLDS_KEY = 0x40;

/** The browser writes the address of the page itself, so a copy of the sign-in page on another address fails here. */
function saidBy(clientData: Buffer, type: "webauthn.create" | "webauthn.get", challenge: string, origin: string): boolean {
  try {
    const c = JSON.parse(clientData.toString()) as { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
    return c.type === type && c.challenge === challenge && c.origin === origin && c.crossOrigin !== true;
  } catch { return false; }
}
const forSite = (auth: Buffer, origin: string) => auth.length >= 37 && auth.subarray(0, 32).equals(sha256(new URL(origin).hostname)) && (auth[32] & TOUCHED_AND_UNLOCKED) === TOUCHED_AND_UNLOCKED;

function readKey(der: string): KeyObject | null {
  try {
    const key = createPublicKey({ key: raw(der), format: "der", type: "spki" }), d = key.asymmetricKeyDetails;
    return (key.asymmetricKeyType === "ec" && d?.namedCurve === "prime256v1") || (key.asymmetricKeyType === "rsa" && (d?.modulusLength ?? 0) >= 2048) ? key : null;
  } catch { return null; }
}

/** The new key, or null when the answer isn't for this request and address. */
export function acceptKey(made: z.infer<typeof madeKey>, challenge: string, origin: string, name: string, now: Date): Passkey | null {
  const auth = raw(made.authData);
  if (!saidBy(raw(made.clientData), "webauthn.create", challenge, origin) || !forSite(auth, origin) || !(auth[32] & HOLDS_KEY) || auth.length < 55) return null;
  if (!auth.subarray(55, 55 + auth.readUInt16BE(53)).equals(raw(made.id)) || !readKey(made.key)) return null;
  return { id: made.id, key: made.key, origin, name, counter: auth.readUInt32BE(33), addedAt: now.toISOString(), usedAt: null };
}

/** The keys with this use noted, or null when the signature isn't from one of them. */
export function useKey(keys: Passkey[], used: z.infer<typeof usedKey>, challenge: string, now: Date): Passkey[] | null {
  const found = keys.find((k) => k.id === used.id), auth = raw(used.authData), said = raw(used.clientData), key = found && readKey(found.key);
  if (!found || !key || !saidBy(said, "webauthn.get", challenge, found.origin) || !forSite(auth, found.origin)) return null;
  const counter = auth.readUInt32BE(33);
  // A count that doesn't go up means the key was copied. Phones that sync their keys always send 0.
  if ((counter || found.counter) && counter <= found.counter) return null;
  try { if (!verify("sha256", Buffer.concat([auth, sha256(said)]), key, raw(used.signature))) return null; } catch { return null; }
  return keys.map((k) => (k === found ? { ...k, counter, usedAt: now.toISOString() } : k));
}

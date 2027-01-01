// The browser's half of backend/src/staff-devices.ts: a key of its own, and the only way to open what the hotel sealed for it.
import { fromBase64 as bytes, toBase64Url as text } from "./save-file";

export type Sealed = { key: string; iv: string; data: string };
const CURVE = { name: "ECDH", namedCurve: "P-256" };

/** `own` stays in this tab while the person is away at their company's sign-in page. */
export async function newKey(): Promise<{ key: string; own: string }> {
  const pair = await crypto.subtle.generateKey(CURVE, true, ["deriveBits"]);
  return { key: text(await crypto.subtle.exportKey("raw", pair.publicKey)), own: JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey)) };
}
export async function unseal<T>(own: string, sealed: Sealed): Promise<T> {
  const mine = await crypto.subtle.importKey("jwk", JSON.parse(own) as JsonWebKey, CURVE, false, ["deriveBits"]);
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: await crypto.subtle.importKey("raw", bytes(sealed.key), CURVE, false, []) }, mine, 256);
  const key = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: new TextEncoder().encode("hotel-device") }, await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]), { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(sealed.iv) }, key, bytes(sealed.data)))) as T;
}

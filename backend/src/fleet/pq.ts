import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from "node:crypto";

// Separate pins and signing keys for each purpose. Only an absent setting means legacy.
export function pqKey(encoded: string | undefined, role: "public" | "private") {
  if (!encoded) return;
  const key = Buffer.from(encoded, "base64");
  if (key.toString("base64") !== encoded) throw Error("Invalid ML-DSA key encoding");
  const result =
    role === "private"
      ? createPrivateKey({ key, type: "pkcs8", format: "der" })
      : createPublicKey({ key, type: "spki", format: "der" });
  if (String(result.asymmetricKeyType) !== "ml-dsa-65") throw Error("Expected ML-DSA-65");
  return result;
}

type Purpose = "controller-reset" | "site-license";
function envelope(purpose: Purpose, data: Buffer, ed: KeyObject, pq: KeyObject) {
  function spki(key: KeyObject) {
    return (key.type === "public" ? key : createPublicKey(key))
      .export({ type: "spki", format: "der" })
      .toString("base64");
  }
  return Buffer.from(
    JSON.stringify(["casting-hybrid-v1", purpose, spki(ed), spki(pq), data.toString("base64url")]),
  );
}

export function authorize(purpose: Purpose, data: Buffer, ed: KeyObject, pq?: KeyObject) {
  if (!pq) return sign(null, data, ed).toString("base64url");
  const payload = envelope(purpose, data, ed, pq);
  return [
    "pq1",
    sign(null, payload, ed).toString("base64url"),
    sign(null, payload, pq).toString("base64url"),
  ].join(".");
}

export function authorized(purpose: Purpose, data: Buffer, signature: string, ed: KeyObject, pq?: KeyObject) {
  if (ed.asymmetricKeyType !== "ed25519") return false;
  const payload = pq ? envelope(purpose, data, ed, pq) : data;
  function valid(text: string, size: number, key: KeyObject) {
    const bytes = Buffer.from(text, "base64url");
    return bytes.length === size && bytes.toString("base64url") === text && verify(null, payload, key, bytes);
  }
  if (!pq) return valid(signature, 64, ed);
  const parts = signature.split(".");
  return parts.length === 3 && parts[0] === "pq1" && valid(parts[1], 64, ed) && valid(parts[2], 3309, pq);
}

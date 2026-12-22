import { randomBytes } from "node:crypto";

/**
 * The example values are public, so anyone could sign their own administrator session with one.
 * A missing or example key is replaced by a random one: the site keeps working and sessions end on restart.
 */
export function signingKey(value = process.env.JWT_SECRET) {
  if (!value || value.startsWith("change-me")) return { secret: randomBytes(32).toString("base64url"), weak: true };
  return { secret: value, weak: value.length < 32 };
}

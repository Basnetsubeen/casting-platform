import { z } from "zod";

// The only workload fields permitted on a Fleet heartbeat. No upload queue,
// error strings, publisher configuration, environment or network details.
export const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const count = z.number().int().min(0).max(1_000_000);
const stamp = z.number().int().positive().max(9999999999).nullable();
const image = z.strictObject({
  image: digest,
  names: z.array(z.string().regex(/^(template|profile) · [a-z][a-z0-9-]{0,39}$/)).min(1).max(128),
  state: z.enum(["clear","review","failed","scanning","stale","queued","pending"]),
  scanned: stamp, database: stamp, unsupported: z.boolean(),
  counts: z.strictObject({ CRITICAL: count, HIGH: count, UNKNOWN: count, MEDIUM: count, LOW: count }).nullable(),
  findings: z.array(z.string().max(140).regex(/^[^\x00-\x1f]*$/)).max(3),
});
export const images = z.array(image).max(128).refine(rows => {
  const names = rows.flatMap(r => r.names);
  return names.length <= 128 && new Set(names).size === names.length &&
    new Set(rows.map(r => r.image)).size === rows.length;
});
export type Evidence = z.infer<typeof images>;

const windows = z.array(z.strictObject({
  id: z.guid(), source: digest, replacement: digest,
  starts: z.iso.datetime(), ends: z.iso.datetime(),
})).max(8);

// A notification can never execute an operation on a controller. Expire it
// locally if the authenticated hub stops answering, including after revocation.
let notices: z.infer<typeof windows> = [];
let until = 0;
export function receiveWindows(value: string | null) {
  notices = [];
  if (!value || value.length > 4096) return;
  try {
    notices = windows.parse(JSON.parse(Buffer.from(value, "base64url").toString()));
    until = Date.now() + 180000;
  } catch { /* An invalid notice must not interrupt reporting. */ }
}
export function patchWindows() {
  return Date.now() < until ? notices : [];
}

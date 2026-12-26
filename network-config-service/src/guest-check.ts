import { z } from "zod";

const check = z.object({ id: z.string(), ok: z.boolean().nullable(), say: z.string(), ms: z.number().optional(), used: z.number().optional(), total: z.number().optional(), /** Break-in attempts behind this check. */ tried: z.number().optional() });
/** Written by hotel-guest-check, which joins every guest network as a phone would. */
const status = z.object({
  at: z.number(), running: z.boolean(), next: z.number(),
  last: z.object({
    at: z.number(), why: z.enum(["start", "hour", "change", "asked"]), /** False when the network settings couldn't be read. */ read: z.boolean(),
    networks: z.array(z.object({
      id: z.string(), signIn: z.boolean(), state: z.enum(["ok", "failed", "skipped"]), say: z.string(), since: z.number().nullable(),
      /** [when, 1 worked, 0 failed, null not tested] */ history: z.array(z.tuple([z.number(), z.number().nullable()])), checks: z.array(check),
    })),
  }).nullable(),
  /** Who else hands out addresses. Null when that couldn't be searched, and missing on an older image. `own` is this device's own question coming back through a loop. */
  servers: z.object({
    at: z.number(), searched: z.array(z.string()),
    found: z.array(z.object({ network: z.string(), mac: z.string(), address: z.string(), guest: z.boolean(), own: z.boolean(), first: z.number(), last: z.number() })),
  }).nullable().default(null),
});
export type GuestCheck = z.infer<typeof status>;

/** Null when the pretend guest has stopped. It writes every half minute, except during a test. */
export function readGuestCheck(text: string, now = Date.now()): GuestCheck | null {
  try {
    const found = status.parse(JSON.parse(text));
    return Math.abs(now - found.at) < (found.running ? 30 : 2) * 60_000 ? found : null;
  } catch {
    return null;
  }
}

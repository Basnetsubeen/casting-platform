import { z } from "zod";

/** Where a hotel is, to about a kilometre, its clock and the weather there. */
export const place = z.strictObject({
  lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180),
  zone: z.string().max(64).refine((v) => { try { new Intl.DateTimeFormat("en", { timeZone: v }); return true; } catch { return false; } }),
  /** A WMO weather code. Left out when the hotel has no fresh reading. */
  weather: z.strictObject({ code: z.number().int().min(0).max(99), temp: z.number().int().min(-150).max(150), unit: z.enum(["C", "F"]) }).optional(),
});
export type Place = z.infer<typeof place>;

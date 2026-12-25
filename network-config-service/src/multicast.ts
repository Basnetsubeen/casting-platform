import { z } from "zod";

/** Written every five seconds by hotel-multicast. */
const report = z.object({
  at: z.number(),
  networks: z.array(z.object({ id: z.string(), up: z.boolean(), querier: z.string().nullable() })),
  channels: z.array(z.object({ group: z.string(), networks: z.array(z.string()), listed: z.boolean(), passing: z.boolean(), mbps: z.number().nullable() })),
  /** Channels seen where channels come from that are not on the list. */
  refused: z.array(z.string()),
});
/** Null when the service has stopped or its report is old. */
export function readMulticast(text: string, now = Date.now()) {
  try {
    const found = report.parse(JSON.parse(text));
    return Math.abs(now - found.at) < 20_000 ? found : null;
  } catch {
    return null;
  }
}

import { z } from "zod";

export const version = z.string().regex(/^\d{1,9}\.\d{1,9}\.\d{1,9}$/);
/** Newest last. */
export const compare = (a: string, b: string) => { const x = a.split(".").map(Number), y = b.split(".").map(Number); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };
export const steps = ["idle", "downloading", "installing", "waiting", "restarting", "checking", "done", "returned", "refused", "paired", "unsupported"] as const;
/** What a hotel's own update service says. `release` is what it runs now. */
export const updateState = z.object({
  step: z.enum(steps), version: version.nullable(), release: version.nullable(), problem: z.string().max(400).nullable(),
  percent: z.number().int().min(0).max(100).nullable(), at: z.number().int().positive().nullable(),
});
export type UpdateState = z.infer<typeof updateState>;
export const offer = z.union([z.object({ version, url: z.url({ protocol: /^https$/ }).max(2000) }), z.object({ version: z.null() })]);
export type Offer = z.infer<typeof offer>;

/** The next time guests are asleep, by the hotel's own clock: 02:00 to 05:00. */
export function tonight(now = new Date()) {
  const from = new Date(now), to = new Date(now);
  from.setHours(2, 0, 0, 0); to.setHours(5, 0, 0, 0);
  if (now >= to) { from.setDate(from.getDate() + 1); to.setDate(to.getDate() + 1); }
  return { from: from.getTime() / 1000, to: to.getTime() / 1000 };
}

interface Parts {
  /** Undefined body reads its state. */
  device: (offer?: object) => Promise<unknown>;
  hub: (state: UpdateState) => Promise<unknown>;
}
/** Carries the hub's choice to the update service on this device, and its progress back. */
export class UpdateClient {
  private told = "";
  private wanted: Offer | null = null;
  constructor(private readonly parts: Parts) {}
  /** `chosen` is the release the hub wants here, or "none". Null when the hub is too old to send updates. */
  async offered(chosen: string | null) {
    if (!chosen) return;
    const read = updateState.safeParse(await this.parts.device().catch(() => null));
    if (!read.success) return;
    const key = chosen + JSON.stringify({ ...read.data, at: null });
    if (key !== this.told) {
      const answer = offer.safeParse(await this.parts.hub(read.data));
      if (!answer.success) return;
      this.wanted = answer.data;
      this.told = key;
    }
    // Sent every time, because the night it may restart in moves on.
    if (this.wanted) await this.parts.device(this.wanted.version ? { ...this.wanted, restart: tonight() } : this.wanted);
  }
}

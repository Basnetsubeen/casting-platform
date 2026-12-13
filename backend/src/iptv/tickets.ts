import { randomBytes } from "node:crypto";

const hour = 60 * 60_000;
type Entry = { channelId: string; ip: string; phone: boolean; expiresAt: number; verifiedAt: number };

/** Per-device watch tickets, in memory: a restart makes players ask for a new one. */
export class Tickets {
  private readonly entries = new Map<string, Entry>(); // insertion order = issue order

  constructor(private readonly now: () => number = Date.now) {}

  issue(channelId: string, ip: string, phone: boolean): string {
    const now = this.now();
    let mine: string[] = [];
    for (const [ticket, e] of this.entries) {
      if (e.expiresAt <= now) this.entries.delete(ticket);
      else if (e.ip === ip) mine.push(ticket);
    }
    for (; mine.length >= 2; mine = mine.slice(1)) this.entries.delete(mine[0]);
    const ticket = randomBytes(18).toString("base64url");
    this.entries.set(ticket, { channelId, ip, phone, expiresAt: now + (phone ? 2 : 6) * hour, verifiedAt: now });
    return ticket;
  }

  check(ticket: string, ip: string): { channelId: string; phone: boolean } | null {
    const e = this.entries.get(ticket);
    if (!e || e.ip !== ip || e.expiresAt <= this.now()) return null;
    return { channelId: e.channelId, phone: e.phone };
  }

  /** True (and restarts the timer) when the guest's access was last confirmed `ms` or more ago. */
  due(ticket: string, ms: number): boolean {
    const e = this.entries.get(ticket);
    if (!e || this.now() - e.verifiedAt < ms) return false;
    e.verifiedAt = this.now();
    return true;
  }

  drop(ticket: string): void {
    this.entries.delete(ticket);
  }
}

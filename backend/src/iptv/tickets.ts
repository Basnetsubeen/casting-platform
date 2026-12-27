import { randomBytes } from "node:crypto";

const hour = 60 * 60_000;
export type Viewer = { wifiSessionId?: string; room: string; tvId?: string; stayId?: string; codeId?: string };
type Entry = { viewer?: Viewer; channelId: string; ip: string; phone: boolean; expiresAt: number; verifiedAt: number; lastSeen: number; past?: Past; /** The language this guest chose. */ sound?: string };
/** An earlier programme: its ticket opens these times and never keeps the live channel going. */
export type Past = { from: number; to: number };

/** Per-device watch tickets, in memory: a restart makes players ask for a new one. */
export class Tickets {
  private readonly entries = new Map<string, Entry>(); // insertion order = issue order

  /** `onLeave` hears the channel of every ticket that expires, is evicted or is dropped. */
  constructor(private readonly now: () => number = Date.now, private readonly onLeave: (channelId: string) => void = () => {}) {}

  private remove(ticket: string, silent = false) {
    const e = this.entries.get(ticket);
    if (!e) return;
    this.entries.delete(ticket);
    if (!silent) this.onLeave(e.channelId);
  }

  issue(channelId: string, ip: string, phone: boolean, past?: Past, sound?: string, viewer?: Viewer): string {
    const now = this.now();
    const ticket = randomBytes(18).toString("base64url");
    // Added before evicting, so re-watching the evicted channel doesn't report it as unused.
    this.entries.set(ticket, { channelId, ip, phone, viewer, expiresAt: now + (phone ? 2 : 6) * hour, verifiedAt: now, lastSeen: 0, ...(past && { past }), ...(sound && { sound }) });
    const mine: string[] = [];
    for (const [t, e] of this.entries) {
      if (e.expiresAt <= now) this.remove(t);
      else if (e.ip === ip) mine.push(t);
    }
    for (const t of mine.slice(0, -2)) this.remove(t);
    return ticket;
  }

  check(ticket: string, ip: string): { channelId: string; phone: boolean; past?: Past; sound?: string } | null {
    const e = this.entries.get(ticket);
    if (!e || e.ip !== ip || e.expiresAt <= this.now()) return null;
    e.lastSeen = this.now();
    return { channelId: e.channelId, phone: e.phone, ...(e.past && { past: e.past }), ...(e.sound && { sound: e.sound }) };
  }

  /** True when the guest's access was last confirmed `ms` or more ago. */
  due(ticket: string, ms: number): boolean {
    const e = this.entries.get(ticket);
    return !!e && this.now() - e.verifiedAt >= ms;
  }

  /** Call only after a passed re-check: restarts the `due` timer. */
  verified(ticket: string): void {
    const e = this.entries.get(ticket);
    if (e) e.verifiedAt = this.now();
  }

  /** Whether any unexpired ticket still points at the channel. */
  hasChannel(channelId: string): boolean {
    const now = this.now();
    for (const e of this.entries.values()) if (e.channelId === channelId && !e.past && e.expiresAt > now) return true;
    return false;
  }

  hasRecentViewer(channelId: string): boolean {
    const now = this.now();
    for (const e of this.entries.values()) {
      if (e.channelId === channelId && !e.past && e.expiresAt > now && e.lastSeen > 0 && e.lastSeen > now - 30_000) return true;
    }
    return false;
  }

  /** Devices that fetched anything in the last 30 s, counted once per IP. */
  viewers(): number {
    const since = this.now() - 30_000;
    return new Set([...this.entries.values()].filter((e) => e.lastSeen > since).map((e) => e.ip)).size;
  }

  /** Drops this IP's tickets for every channel but `channelId`. */
  /** Drops this IP's tickets for other channels without `onLeave`; returns the channels no ticket holds any more, for the caller to stop. */
  dropOthers(ip: string, channelId: string): string[] {
    const left = new Set<string>();
    for (const [t, e] of this.entries) if (e.ip === ip && e.channelId !== channelId) { left.add(e.channelId); this.remove(t, true); }
    return [...left].filter((c) => !this.hasChannel(c));
  }

  bindings(): [string, Viewer][] {
    const result: [string, Viewer][] = [];
    const now = this.now();
    for (const [key, e] of this.entries) {
      if (e.expiresAt <= now) this.remove(key);
      else if (e.viewer) result.push([key, e.viewer]);
    }
    return result;
  }

  viewer(ticket: string) {
    const e = this.entries.get(ticket);
    return e && e.expiresAt > this.now() ? e.viewer : undefined;
  }

  endRoom(room: string) {
    for (const [ticket, entry] of this.entries)
      if (entry.viewer?.room === room) this.remove(ticket);
  }

  drop(ticket: string): void {
    this.remove(ticket);
  }
}

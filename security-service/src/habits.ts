import { z } from "zod";

const HOUR = 3_600_000, DAY = 24 * HOUR, MB = 1024 * 1024;
/** A device has to be busy on this many different days before anything about it counts as unusual. */
export const LEARN_DAYS = 7;
const MAX_DEVICES = 5000, FORGET = 60, PER_DAY = 3;
export const UPLOAD_SID = 1_000_006, SERVICE_SID = 1_000_007, COUNTRY_SID = 1_000_008, SWEEP_SID = 1_000_009;

/** What one device sent out since the last look, by service and country. */
export interface Use { ip: string; service: string; country: string; up: number }
const habit = z.object({
  ip: z.string(), network: z.string(), first: z.number(), last: z.number(),
  /** Different days it was busy, and the newest of them. */
  days: z.number(), day: z.number(),
  /** The hour being counted, what it sent in it, and the most it ever sent in one. */
  hour: z.number(), up: z.number(), top: z.number(),
  /** Other hotel devices it called in one hour, at most. */
  hosts: z.number(),
  /** Each with the last day it was seen. */
  services: z.record(z.string(), z.number()), countries: z.record(z.string(), z.number()),
  found: z.tuple([z.number(), z.number()]),
});
type Habit = z.infer<typeof habit>;
export const habitsFile = z.record(z.string(), habit).catch(() => ({}));
export interface Finding { mac: string; ip: string; sid: number; title: string; severity: "Major" | "Minor"; technique: string; remote: string; port: number | null }

/** Phones make up a hardware address for each network. There is no lasting device behind it to learn. */
const madeUp = (mac: string) => /^.[26ae]/i.test(mac);
const size = (n: number) => (n >= 1024 * MB ? (n / 1024 / MB).toFixed(1) + " GB" : Math.round(n / MB) + " MB");

/**
 * Learns what each hotel-owned device usually does and reports what doesn't fit. Guests' devices and TVs never get here.
 * Whatever is reported is learned too, so the same thing is said once.
 */
export class Habits {
  private devices: Record<string, Habit> = {};
  private called = new Map<string, Set<string>>();
  dirty = false;
  constructor(private readonly clock: () => number) {}
  load(data: unknown) { this.devices = habitsFile.parse(data); }
  save() { this.dirty = false; return this.devices; }
  /** After a device was replaced or given another job. */
  forget(mac: string) { const known = mac in this.devices; delete this.devices[mac]; this.called.delete(mac); this.dirty ||= known; return known; }

  private of(mac: string, ip: string, network: string): Habit | null {
    const now = this.clock(), day = Math.floor(now / DAY), hour = Math.floor(now / HOUR);
    if (!this.devices[mac] && Object.keys(this.devices).length >= MAX_DEVICES) {
      const [oldest, h] = Object.entries(this.devices).reduce((a, b) => (b[1].last < a[1].last ? b : a));
      if (now - h.last < DAY) return null;
      delete this.devices[oldest];
    }
    const h = (this.devices[mac] ??= { ip, network, first: now, last: now, days: 1, day, hour, up: 0, top: 0, hosts: 0, services: {}, countries: {}, found: [day, 0] });
    // On another network it has another job, so it starts again.
    if (h.network !== network) { delete this.devices[mac]; return this.of(mac, ip, network); }
    if (h.hour !== hour) {
      h.top = Math.max(h.top, h.up); h.hosts = Math.max(h.hosts, this.called.get(mac)?.size ?? 0);
      h.hour = hour; h.up = 0; this.called.delete(mac);
    }
    if (h.day !== day) {
      h.day = day; h.days++;
      // Old habits fade: the busiest hour by half in a month, the rest after two months unused.
      h.top *= 0.977;
      for (const list of [h.services, h.countries]) for (const [k, seen] of Object.entries(list)) if (day - seen > FORGET) delete list[k];
    }
    h.ip = ip; h.last = now;
    this.dirty = true;
    return h;
  }
  private report(h: Habit, out: Finding[], finding: Omit<Finding, "ip">) {
    if (h.days <= LEARN_DAYS) return;
    if (h.found[0] !== h.day) h.found = [h.day, 0];
    if (h.found[1] >= PER_DAY) return;
    h.found[1]++;
    out.push({ ...finding, ip: h.ip });
  }

  /** `who` gives the hardware address and network of a device, or nothing when it isn't known. */
  look(uses: Use[], calls: [string, string][], who: (ip: string) => { mac: string; network: string } | undefined): Finding[] {
    const out: Finding[] = [];
    const known = (ip: string) => { const w = who(ip); return w && !madeUp(w.mac) ? { mac: w.mac, h: this.of(w.mac, ip, w.network) } : undefined; };
    for (const u of uses) {
      const { mac, h } = known(u.ip) ?? {};
      if (!mac || !h || !u.up) continue;
      const usual = Math.max(100 * MB, 5 * h.top), before = h.up;
      h.up += u.up;
      if (before <= usual && h.up > usual) this.report(h, out, { mac, sid: UPLOAD_SID, title: `Sent ${size(h.up)} in an hour, when its busiest was ${size(h.top)}`, severity: "Major", technique: "T1048", remote: "Internet", port: null });
      // A few services or countries is a habit. A computer that uses dozens has none worth holding it to.
      const service = u.service === "udp 443" ? "tcp 443" : u.service;
      if (u.up >= 2048) {
        if (!(service in h.services) && Object.keys(h.services).length <= 6) this.report(h, out, { mac, sid: SERVICE_SID, title: `Used ${service.toUpperCase()} for the first time`, severity: "Minor", technique: "T1571", remote: "Internet", port: Number(service.split(" ")[1]) || null });
        if (Object.keys(h.services).length < 100 || service in h.services) h.services[service] = h.day;
      }
      if (u.country && u.up >= 10_240) {
        if (!(u.country in h.countries) && Object.keys(h.countries).length <= 3) this.report(h, out, { mac, sid: COUNTRY_SID, title: `Sent data to a new country (${u.country})`, severity: "Minor", technique: "T1071", remote: u.country, port: null });
        h.countries[u.country] = h.day;
      }
    }
    for (const [ip, to] of calls) {
      const { mac, h } = known(ip) ?? {};
      if (!mac || !h) continue;
      const set = this.called.get(mac) ?? new Set<string>();
      this.called.set(mac, set);
      const before = set.size, usual = Math.max(20, 3 * h.hosts);
      if (before < 2000) set.add(to);
      if (before <= usual && set.size > usual) this.report(h, out, { mac, sid: SWEEP_SID, title: `Called ${set.size} other hotel devices in an hour`, severity: "Major", technique: "T1046", remote: "Hotel networks", port: null });
    }
    return out;
  }

  view() {
    return Object.entries(this.devices).map(([mac, h]) => ({ mac, ip: h.ip, network: h.network, last: h.last, learned: Math.min(LEARN_DAYS, h.days - 1), of: LEARN_DAYS, busiest: Math.max(h.top, h.up),
      services: Object.keys(h.services).sort(), countries: Object.keys(h.countries).sort() })).sort((a, b) => b.last - a.last);
  }
}

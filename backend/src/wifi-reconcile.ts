import type { Experience } from "./alerts/experience.js";
import { TemporaryPortalError, type AllowEntry, type PortalClient } from "./portal-client.js";
import type { WifiStore } from "./wifi-store.js";
import { localDay, type WifiSession } from "./wifi.js";

import { limitsFor } from "./fair-use.js";
import { areaFor, acceptsCode } from "./areas.js";
import { inGuestSubnet } from "./guest-network.js";

type Log = { error: (obj: unknown, msg?: string) => void; info: (obj: unknown, msg?: string) => void };

const USAGE_DAYS = 90;

/**
 * The backend is the source of truth for who is online. Every minute, and right after any
 * change, this ends sessions that ran out, pushes the full allowlist to portal-service and turns
 * its byte counters into usage.
 */
export class WifiReconciler {
  private timer: NodeJS.Timeout | null = null;
  private kickTimer: NodeJS.Timeout | null = null;
  private running: Promise<boolean> | null = null;
  private again = false;
  private purgedDay = "";
  private mayHaveGrants = false;

  constructor(
    private readonly store: WifiStore,
    private readonly client: PortalClient,
    private readonly log: Log,
    private readonly now: () => Date = () => new Date(),
    private readonly experience?: Experience,
  ) {}

  get syncing() { return this.running !== null; }

  /** Runs one pass; overlapping calls queue one follow-up pass instead of running in parallel. */
  async runOnce(): Promise<void> {
    await this.runChecked();
  }

  /** Surface portal and store failures to the recovery worker. */
  async runChecked(): Promise<boolean> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.pass().finally(() => {
      this.running = null;
    });
    const ok = await this.running;
    if (this.again) {
      this.again = false;
      return this.runChecked();
    }
    return ok;
  }

  /** Work that follows every pass, such as telling access points which codes still work. */
  after: () => Promise<void> = async () => {};

  private reading: { at: number; bytes: Map<string, { down: number; up: number }> } | null = null;
  private rates = new Map<string, { downKbps: number; upKbps: number }>();
  /** What each device uses now, by MAC: the gateway's counters against the reading before. */
  async live(): Promise<Map<string, { downKbps: number; upKbps: number }>> {
    const at = this.now().getTime(), last = this.reading;
    if (last && at - last.at < 4000) return this.rates;
    const bytes = new Map((await this.client.counters()).map((c) => [c.mac, { down: c.down, up: c.up }]));
    this.reading = { at, bytes };
    // An old reading would give an average over minutes, not a speed now.
    this.rates = !last || at - last.at > 60_000 ? new Map() : new Map([...bytes].flatMap(([mac, b]) => {
      const was = last.bytes.get(mac), kbps = (n: number) => Math.max(0, Math.round((n * 8) / (at - last.at)));
      return was ? [[mac, { downKbps: kbps(b.down - was.down), upKbps: kbps(b.up - was.up) }] as const] : [];
    }));
    return this.rates;
  }

  /** Debounced runOnce, for right after a sign-in or staff change. */
  kick(): void {
    if (this.kickTimer) clearTimeout(this.kickTimer);
    this.kickTimer = setTimeout(() => {
      this.kickTimer = null;
      void this.runOnce();
    }, 500);
  }

  start(intervalMs = 60_000): void {
    this.timer ??= setInterval(() => void this.runOnce(), intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.kickTimer) clearTimeout(this.kickTimer);
    this.timer = this.kickTimer = null;
  }

  private async pass(): Promise<boolean> {
    let ok = true;
    const now = this.now();
    let active: WifiSession[] = [];
    try {
      active = await this.endFinished(now);
    } catch (error) {
      this.log.error({ error }, "Wi-Fi reconcile: could not read sessions");
      return false;
    }

    const byIp = new Map<string, WifiSession>();
    const apply = async (retryOf?: Set<string>) => {
      const limits = await limitsFor(this.store, active, now);
      byIp.clear();
      // Newest session wins an IP: two sign-ins at once can both commit, and one repeated IP
      // would make portal-service refuse the whole list.
      for (const s of active) {
        const held = byIp.get(s.ip);
        if (inGuestSubnet(s.ip) && (!held || s.startedAt > held.startedAt)) byIp.set(s.ip, s);
      }
      const entries = new Map<string, AllowEntry>([...byIp].map(([ip, s]) => { const { downKbps, upKbps } = limits.get(s.id)!; return [ip, { mac: s.mac, ip, downKbps, upKbps }]; }));
      // shortcut: usage is read once a minute, so a device can pass its allowance by up to a minute.
      // A listed printer or phone keeps its address even if a guest session claims the same one.
      for (const d of await this.fixedDevices()) { entries.set(d.ip, d); byIp.delete(d.ip); }
      const blocked = new Set((await this.store.deviceRules()).filter(r => r.blocked).map(r => r.mac));
      for (const s of active) {
        if (byIp.get(s.ip)?.id !== s.id || blocked.has(s.mac)) this.experience?.cancel("wifi", s.id);
      }
      if (entries.size) this.mayHaveGrants = true;
      await this.client.putAllowlist([...entries.values()], [...blocked]);
      this.mayHaveGrants = entries.size > 0;
      for (const s of byIp.values()) {
        if (retryOf?.has(s.id)) this.experience?.markRetried("wifi",s.id);
        this.experience?.finish("wifi", s.id);
      }
    };
    try {
      await apply();
    } catch (error) {
      // Re-read expiry and revocations before retrying. Keep usage accounting
      // outside the retry so each counter is processed once per pass.
      const transient = error instanceof TypeError || error instanceof TemporaryPortalError ||
        (error instanceof Error && error.name === "TimeoutError");
      const restored = transient && this.mayHaveGrants && await this.experience?.retry("wifi", async () => {
        active = await this.endFinished(this.now());
        await apply(new Set(Array.from(byIp.values(),s=>s.id)));
        return true;
      });
      if (!restored) {
        for (const s of byIp.values()) this.experience?.finish("wifi", s.id, false);
        ok = false;
        this.log.error({ error }, "Wi-Fi reconcile: could not push the allowlist to portal-service");
      }
    }

    try {
      await this.collectUsage(active, now);
    } catch (error) {
      ok = false;
      this.log.error({ error }, "Wi-Fi reconcile: could not read usage counters");
    }

    await this.after().catch((error: unknown) => this.log.error({ error }, "Wi-Fi reconcile: could not update device access"));

    const today = localDay(now);
    if (this.purgedDay !== today) {
      try {
        await this.store.purgeUsageBefore(localDay(new Date(now.getTime() - USAGE_DAYS * 86_400_000)));
        this.purgedDay = today;
      } catch (error) {
        this.log.error({ error }, "Wi-Fi reconcile: could not purge old usage");
      }
    }
    return ok;
  }

  /** Listed devices at their fixed address, or the one they lease now; devices not on the network are skipped. */
  private async fixedDevices(): Promise<AllowEntry[]> {
    const out: AllowEntry[] = [];
    const blocked = new Set((await this.store.deviceRules()).filter((r) => r.blocked).map((r) => r.mac));
    for (const d of await this.store.allowedDevices()) {
      if (blocked.has(d.mac)) continue;
      let ip = d.ip;
      try {
        ip ??= (await this.client.ipOf?.(d.mac)) ?? null;
      } catch (error) {
        this.log.error({ error }, "Wi-Fi reconcile: could not find an allowed device's address");
      }
      if (ip && inGuestSubnet(ip)) out.push({ mac: d.mac, ip, downKbps: d.downKbps, upKbps: d.upKbps });
    }
    return out;
  }

  /** Ends expired sessions and those on revoked or ended codes; returns the ones still active. */
  private async endFinished(now: Date): Promise<WifiSession[]> {
    const still: WifiSession[] = [];
    await this.store.endDeviceRules(now);
    const reconcile = this.experience?.wifiSnapshot();
    const sessions = await this.store.activeSessions();
    const properties = sessions.length ? (await this.store.areas()).filter(a=>a.kind === "PROPERTY") : [];
    const propertyIds = new Set(properties.map(a=>a.id));
    reconcile?.(sessions);
    const blocked = new Set((await this.store.deviceRules()).filter((r) => r.blocked).map((r) => r.mac));
    const codes = new Map((await this.store.codesById([...new Set(sessions.flatMap((s) => s.codeId ?? []))])).map((c) => [c.id, c]));
    for (const s of sessions) {
      const code = s.codeId ? codes.get(s.codeId) : null;
      const site = properties.length ? areaFor(properties,s.ip) : undefined;
      const outside = site ? site.id !== s.areaId || (code && !acceptsCode(site,code.areaIds)) : !!s.areaId && propertyIds.has(s.areaId);
      if (blocked.has(s.mac) || outside) await this.store.endSession(s.id, "DISCONNECTED", now);
      else if ((s.codeId && !code) || code?.revokedAt) await this.store.endSession(s.id, "CODE_REVOKED", now);
      else if (s.expiresAt <= now || (code?.kind === "SHARED" && code.validUntil && code.validUntil <= now)) {
        await this.store.endSession(s.id, "EXPIRED", now);
      } else {still.push(s); continue;}
      this.experience?.cancel("wifi",s.id);
    }
    return still;
  }

  private async collectUsage(active: WifiSession[], now: Date): Promise<void> {
    const byMac = new Map(active.map((s) => [s.mac, s]));
    const day = localDay(now);
    for (const c of await this.client.counters()) {
      const s = byMac.get(c.mac);
      if (!s || s.ip !== c.ip) continue;
      // A counter below the last reading means the tc class was recreated: count it from zero.
      const down = c.down >= s.lastDownCounter ? c.down - s.lastDownCounter : c.down;
      const up = c.up >= s.lastUpCounter ? c.up - s.lastUpCounter : c.up;
      if (down === 0 && up === 0 && c.down === s.lastDownCounter && c.up === s.lastUpCounter) continue;
      await this.store.updateSession(s.id, {
        bytesDown: s.bytesDown + down,
        bytesUp: s.bytesUp + up,
        lastDownCounter: c.down,
        lastUpCounter: c.up,
      });
      if (down || up) await this.store.addUsage(day, s.mac, s.codeId ?? "", s.planId, down, up);
    }
  }
}

declare module "fastify" {
  interface FastifyInstance {
    wifi: WifiStore;
    portal: PortalClient;
    reconciler: WifiReconciler;
  }
}

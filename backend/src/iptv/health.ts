import { forKind, measure, qualityTarget } from "./quality.js";
import { headendRevision } from "../guest-network.js";
import type { PrismaClient } from "@prisma/client";
import { Agent, fetch } from "undici";
import type { ChannelHealth, Health } from "./routes.js";
import { convertible, playsOn, sourceQualifies, type Formats } from "./plays.js";
import { getIptvSettings } from "./settings.js";

export type ProbeResults = {
  results: Record<string, { status: "healthy" | "unhealthy"; checkedAt: string; quality?:unknown } & Partial<Formats>>;
  interfaceFound?: boolean;
  targetCount?: number; // sources the probe holds; 0 after it restarts
};
export type ProbeTargets = { interfaceName: string | null; sources: string[]; pairs?: [string,string,string][] };

const STALE_MS = 15 * 60_000;
const TIMEOUT_MS = 2000;
const unchecked: Health = { status: "unchecked", checkedAt: null };

/** What the probe should watch: every active channel's sources plus the saved interface. */
export const dbTargets = (db: PrismaClient) => async (): Promise<ProbeTargets> => {
  const rows = await db.iptvChannel.findMany({ where: { isActive: true }, select: { source: true, backupSource: true, kind:true } });
  return { interfaceName: (await getIptvSettings(db)).interfaceName, pairs: rows.flatMap(r=>r.backupSource ? [[r.source,r.backupSource,r.kind] as [string,string,string]] : []), sources: rows.flatMap((r) => (r.backupSource ? [r.source, r.backupSource] : [r.source])) };
};

const withTimeout = <T>(p: Promise<T>) => {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("probe timeout")), TIMEOUT_MS); timer.unref(); });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
};

/** Channel health from the host iptv-probe. It never throws into a request: no answer means "unchecked". */
export class ProbeHealth implements ChannelHealth {
  private pairs: [string,string,string][] = [];
  private scheduled = new Map<string,number>();
  private readings = new Map<string, Health>();
  private formats = new Map<string, Formats>(); // not subject to STALE_MS: the last known format stands
  private revision=0;
  private iface:string|null|undefined;
  private watched: Set<string> | null = null; // sources of the last pushed targets; null until the first push
  private lastSuccess: number;
  private found: boolean | null = null;
  private pushed = false; // the probe holds our latest targets
  private targetCount = 0;
  private network = headendRevision();
  private timer: NodeJS.Timeout | null = null;
  private agent: Agent | null = null;
  private readonly now: () => number;
  private readonly base: string;

  constructor(private readonly opts: {
    socketPath: string; url?: string; now?: () => number;
    loadTargets?: () => Promise<ProbeTargets>;
    fetchResults?: () => Promise<ProbeResults>;
    recheck?: (sources:string[]) => Promise<void>;
    pushTargets?: (t: ProbeTargets) => Promise<void>;
  }) {
    this.now = opts.now ?? Date.now;
    this.lastSuccess = this.now();
    this.base = opts.url?.replace(/\/$/, "") || "http://localhost";
  }

  private async call(path: string, init: { method?: string; body?: unknown } = {}) {
    if (!this.opts.url) this.agent ??= new Agent({ connect: { socketPath: this.opts.socketPath } });
    const res = await fetch(`${this.base}${path}`, {
      method: init.method ?? "GET",
      headers: init.body === undefined ? undefined : { "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      dispatcher: this.opts.url ? undefined : this.agent!,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status >= 400) throw new Error(`probe error ${res.status}`);
    return res.status === 204 ? null : res.json();
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.poll(), 10_000);
    this.timer.unref();
    void this.refreshTargets().then(() => this.poll());
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async poll() {
    try {
      const revision=this.revision;
      const raw = (await withTimeout((this.opts.fetchResults ?? (() => this.call("/results") as Promise<ProbeResults>))())) as ProbeResults | null;
      if (revision!==this.revision) return;
      if (!raw || typeof raw.results !== "object" || raw.results === null) throw new Error("bad probe answer");
      const suspects = new Set<string>();
      const next = new Map<string, Health>();
      if (raw.interfaceFound===false) this.readings.clear();
      for (const [source, r] of Object.entries(raw.results)) {
        if (this.watched && !this.watched.has(source)) continue;
        if (r && (r.status === "healthy" || r.status === "unhealthy") && typeof r.checkedAt === "string" && !Number.isNaN(Date.parse(r.checkedAt))) {
          const previous=this.readings.get(source);
          const quality=raw.interfaceFound===false ? undefined : measure(r.quality,r.checkedAt,previous);
          if (this.watched && quality?.faults.length && !quality.confirmed.length &&
              previous?.checkedAt !== r.checkedAt && this.now() - (this.scheduled.get(source) ?? -Infinity) >= 60000 &&
              this.now() - Date.parse(r.checkedAt) <= 30000) suspects.add(source);
          next.set(source,{status:r.status,checkedAt:r.checkedAt,...(quality && {quality})});
        }
        // Merged, not replaced: a window without a PMT reads null/null and a restarted probe reads nothing; keep what we knew.
        // An answer older than the last push may still list a source that was pruned since: skip it.
        if ((r?.video || r?.audio) && (!this.watched || this.watched.has(source))) this.formats.set(source, { video: r.video ?? null, audio: r.audio ?? null });
      }
      this.readings = next;
      this.found = typeof raw.interfaceFound === "boolean" ? raw.interfaceFound : null;
      this.lastSuccess = this.now();
      if (suspects.size && this.found && this.pairs.length) {
        const requests = new Set<string>();
        for (const [p,b,kind] of this.pairs) {
          if (requests.size >= 127) break;
          if (![p,b].some(s=>{
            if (!suspects.has(s)) return false;
            const q = forKind(next.get(s)!,kind).quality;
            return q?.faults.length && !q.confirmed.length;
          })) continue;
          requests.add(p);
          requests.add(b);
        }
        if (requests.size) {
          for (const s of requests) this.scheduled.set(s,this.now());
          const send = this.opts.recheck ?? (async (body:string[])=>{ await this.call("/recheck",{method:"POST",body}); });
          void withTimeout(send([...requests])).catch(()=>{}); // Older probes still use regular sweeps.
        }
      }
      // The probe keeps targets in memory only: a restart leaves it empty, so push again (at most once per poll).
      // Empty results alone could just be a first sweep still running; an older probe without targetCount falls back to that.
      const lost = typeof raw.targetCount === "number" ? raw.targetCount === 0 : next.size === 0;
      if (!this.pushed || this.network !== headendRevision() || (this.targetCount > 0 && lost)) await this.refreshTargets();
    } catch { /* probe down, slow or garbled: keep serving "unchecked" */ }
  }

  private chain: Promise<void> = Promise.resolve();

  /** Serialized: each call reads the DB after the previous push finished, so the last push is the newest snapshot. */
  refreshTargets(): Promise<void> {
    return (this.chain = this.chain.then(() => this.pushOnce()));
  }

  async restoreTargets() {
    await this.refreshTargets();
    return this.pushed && this.targetCount > 0;
  }

  private async pushOnce() {
    this.pushed = false;
    try {
      const network = headendRevision();
      const targets = await this.opts.loadTargets?.();
      if (!targets) return;
      await withTimeout((this.opts.pushTargets ?? ((t) => this.call("/targets", { method: "PUT", body: {interfaceName:t.interfaceName,sources:t.sources} }).then(() => {})))(targets));
      if (this.iface!==undefined && (this.iface!==targets.interfaceName || this.network!==network)) {
        this.readings.clear();
        this.formats.clear();
      }
      this.pairs=targets.pairs ?? [];
      this.scheduled.clear();
      this.iface=targets.interfaceName;
      this.revision++;
      this.network = network;
      this.targetCount = targets.sources.length;
      const keep = (this.watched = new Set(targets.sources)); // formats are pruned only here, for sources the backend no longer watches
      for (const s of this.readings.keys()) if (!keep.has(s)) this.readings.delete(s);
      for (const s of this.formats.keys()) if (!keep.has(s)) this.formats.delete(s);
      this.pushed = true;
    } catch { /* the next refresh or poll will retry */ }
  }

  private reading(source: string): Health {
    const h = this.readings.get(source);
    if (!h?.checkedAt) return unchecked;
    const age = this.now() - Date.parse(h.checkedAt);
    return age >= -10_000 && age <= STALE_MS ? h : unchecked;
  }

  view(c: { kind?:string; source: string; backupSource: string | null }) {
    const primary = forKind(this.reading(c.source),c.kind);
    const backup = c.backupSource ? forKind(this.reading(c.backupSource),c.kind) : null;
    const qualitySwitch=this.found===true && this.now()-this.lastSuccess<=30000
      ? qualityTarget(primary,backup,c.kind,this.now()) : undefined;
    const preferred = primary.status === "unhealthy" && backup && backup.status !== "unhealthy" ? ("backup" as const) : ("primary" as const);
    return { primary, backup, preferred:qualitySwitch ?? preferred, ...(qualitySwitch && {qualitySwitch}) };
  }

  outsideLg(c: { kind: "TV" | "RADIO"; source: string; backupSource: string | null; convert: boolean }) {
    const fp = this.formats.get(c.source) ?? null;
    const fb = c.backupSource ? this.formats.get(c.backupSource) ?? null : null;
    const rank = { healthy: 0, unchecked: 1, unhealthy: 2 };
    const sources = [c.source, ...(c.backupSource ? [c.backupSource] : [])];
    const ranked = (keep: (f: Formats | null) => boolean) => sources
      .filter((s) => keep(this.formats.get(s) ?? null))
      .map((s, i) => ({ s, i, r: rank[this.reading(s).status] }))
      .sort((a, b) => a.r - b.r || a.i - b.i)
      .map((x) => x.s);
    const copy = ranked((f) => sourceQualifies(c.kind, f));
    const converted = c.kind === "TV" && c.convert ? ranked(convertible) : [];
    const order=[...copy,...converted];
    const choice=this.view(c).qualitySwitch;
    const better=choice==="backup" ? c.backupSource : choice==="primary" ? c.source : null;
    if (better && order.includes(better) && order[0]!==better) order.unshift(...order.splice(order.indexOf(better),1));
    return { playsOn: playsOn(c.kind, fp, fb, c.convert), order, aac: (src: string) => this.formats.get(src)?.audio === "aac", convert: (src: string) => converted.includes(src) };
  }

  probeStale() {
    return this.now() - this.lastSuccess > STALE_MS;
  }

  interfaceFound() {
    return this.found;
  }
}

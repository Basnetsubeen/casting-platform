import { forKind, measure, qualityTarget } from "./quality.js";
import { headendRevision } from "../guest-network.js";
import type { PrismaClient } from "@prisma/client";
import { isIPv4 } from "node:net";
import { Agent, fetch } from "undici";
import type { ChannelHealth, Health } from "./routes.js";
import { convertible, playsOn, sourceQualifies, type Formats } from "./plays.js";
import { getIptvSettings } from "./settings.js";
import { readSubtitles, readTracks, type Line } from "./sound.js";

export type ProbeResults = {
  results: Record<string, { status: "healthy" | "unhealthy"; checkedAt: string; quality?:unknown; senders?: unknown; subtitles?: unknown } & Partial<Formats>>;
  interfaceFound?: boolean;
  targetCount?: number; // sources the probe holds; 0 after it restarts
};
export type ProbeTargets = { interfaceName: string | null; sources: string[]; pairs?: [string,string,string][] };

const STALE_MS = 15 * 60_000;
const FULL_MS = 10000, LIVE_MS = 750;

const TIMEOUT_MS = 2000;
const unchecked: Health = { status: "unchecked", checkedAt: null };

/** What the probe should watch: every active channel's sources plus the saved interface. */
export const dbTargets = (db: PrismaClient) => async (): Promise<ProbeTargets> => {
  const rows = await db.iptvChannel.findMany({ where: { isActive: true }, select: { source: true, backupSource: true, kind:true } });
  return { interfaceName: (await getIptvSettings(db)).interfaceName, pairs: rows.flatMap(r=>r.backupSource ? [[r.source,r.backupSource,r.kind] as [string,string,string]] : []), sources: [...new Set(rows.flatMap((r) => (r.backupSource ? [r.source, r.backupSource] : [r.source])))] };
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
  private from = new Map<string, string[]>();
  private formats = new Map<string, Formats>(); // not subject to STALE_MS: the last known format stands
  private revision=0;
  private iface:string|null|undefined;
  private watched: Set<string> | null = null; // sources of the last pushed targets; null until the first push
  private lastSuccess: number;
  private lastFull: number;
  private running = false;
  private found: boolean | null = null;
  private pushed = false; // the probe holds our latest targets
  private targetCount = 0;
  private network = headendRevision();
  private timer: NodeJS.Timeout | null = null;
  private live = new Map<string,{sources:string[];expires:number; notify?:()=>void}>();
  private busy = false;
  private fullDue = 0;
  private fastRetry = 0;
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
    this.lastFull = this.lastSuccess = this.now();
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
    if (res.status >= 400) { await res.body?.cancel(); throw new Error(`probe error ${res.status}`); }
    return res.status === 204 ? null : res.json();
  }

  // One short lease per watched pair, regardless of room count. Never
  // promote a viewer-provided URL or keep a join alive after playback ends.
  focus(c:{id?:string;source:string;backupSource:string|null}, notify?:()=>void) {
    if (!c.backupSource || !this.watched?.has(c.source) || !this.watched.has(c.backupSource)) return;
    const sources=[c.source,c.backupSource];
    const key=JSON.stringify([c.id,...sources]);
    const old=this.live.get(key);
    if (!old && this.live.size>=64) return;
    const idle = this.live.size === 0;
    this.live.set(key,{sources,expires:this.now()+12000, notify:notify ?? old?.notify});
    if (idle && !this.busy) this.schedule(50); // Coalesce a group of guests tuning in.
  }

  // Idle controllers need just a lineup sweep. A live pair temporarily speeds up checks.
  private schedule(delay:number) {
    if (!this.running) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.tick(); }, delay);
    this.timer.unref();
  }

  private async tick() {
    if (!this.running || this.busy) return;
    const now=this.now();
    for (const [key,lease] of this.live) if (lease.expires<=now) this.live.delete(key);
    this.busy=true;
    try {
      if (now>=this.fullDue || this.fullDue-now>FULL_MS) {
        this.fullDue=now+FULL_MS;
        await this.poll();
      }
      if (this.running && this.live.size && now>=this.fastRetry) {
        const sources=[...new Set([...this.live.values()].flatMap(lease=>lease.sources))];
        await this.poll(sources);
      }
    } finally {
      this.busy=false;
      const full = Math.max(10, Math.min(FULL_MS,this.fullDue-this.now()));
      const live = Math.max(10, now + LIVE_MS - this.now(), this.fastRetry - this.now());
      this.schedule(this.live.size ? Math.min(full, live) : full);
    }
  }

  start() {
    if (this.running) return;
    this.running=true;
    this.fullDue=0;
    void this.refreshTargets().then(() => this.tick());
  }

  stop() {
    this.running=false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.live.clear();
  }

  async poll(focused?:string[]) {
    try {
      const revision=this.revision;
      const raw = focused
        ? await this.call("/focus",{method:"POST",body:focused}) as ProbeResults
        : (await withTimeout((this.opts.fetchResults ?? (() => this.call("/results") as Promise<ProbeResults>))())) as ProbeResults | null;
      if (revision!==this.revision) return;
      if (!raw || typeof raw.results !== "object" || raw.results === null) throw new Error("bad probe answer");
      const suspects = new Set<string>();
      if (raw.interfaceFound===false) this.readings.clear();
      if (!focused || raw.interfaceFound===false) this.from.clear();
      else for (const s of focused) this.from.delete(s);
      // A compact live response is not a replacement for the full lineup.
      const next = focused ? this.readings : new Map<string, Health>();
      if (focused) for (const s of focused) if (!Object.hasOwn(raw.results,s)) next.delete(s);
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
        if (raw.interfaceFound!==false && Array.isArray(r?.senders)) this.from.set(source, r.senders.filter((s): s is string => typeof s === "string" && isIPv4(s)).slice(0, 8));
        // Merged, not replaced: a window without a PMT reads null/null and a restarted probe reads nothing; keep what we knew.
        // An answer older than the last push may still list a source that was pruned since: skip it.
        if ((r?.video || r?.audio) && (!this.watched || this.watched.has(source))) {
          const sounds = readTracks(r.tracks), tracks: Line[] = [...(sounds.length > 1 ? sounds : []), ...readSubtitles(r.subtitles)];
          this.formats.set(source, { video: r.video ?? null, audio: r.audio ?? null, ...(tracks.length && { tracks }) });
        }
      }
      this.readings = next;
      this.found = typeof raw.interfaceFound === "boolean" ? raw.interfaceFound : null;
      this.lastSuccess = this.now();
      if (!focused) this.lastFull=this.lastSuccess;
      if (this.found) for (const lease of this.live.values()) {
        if (lease.expires>this.now()) lease.notify?.();
      }
      if (!focused && suspects.size && this.found && this.pairs.length) {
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
      const lost = typeof raw.targetCount === "number" ? raw.targetCount === 0 : !focused && next.size === 0;
      if (!this.pushed || this.network !== headendRevision() || (this.targetCount > 0 && lost)) await this.refreshTargets();
    } catch {
      // A previous-generation probe still supports the ordinary sweep.
      if (focused) this.fastRetry=this.now()+10000;
    }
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
        this.from.clear();
      }
      this.live.clear();
      this.pairs=targets.pairs ?? [];
      this.scheduled.clear();
      this.iface=targets.interfaceName;
      this.revision++;
      this.network = network;
      this.targetCount = targets.sources.length;
      const keep = (this.watched = new Set(targets.sources)); // formats are pruned only here, for sources the backend no longer watches
      for (const s of this.readings.keys()) if (!keep.has(s)) this.readings.delete(s);
      for (const s of this.from.keys()) if (!keep.has(s)) this.from.delete(s);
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
    return { playsOn: playsOn(c.kind, fp, fb, c.convert), order, aac: (src: string) => this.formats.get(src)?.audio === "aac", convert: (src: string) => converted.includes(src), tracks: (src: string) => this.formats.get(src)?.tracks ?? [] };
  }

  /** Which addresses sent this stream in the last check. Empty when the probe can't tell. */
  senders(source: string): string[] {
    return this.reading(source).status === "healthy" ? this.from.get(source) ?? [] : [];
  }

  probeStale() {
    // An active channel can keep /focus answering while the full monitor is down.
    return this.now() - this.lastFull > 45000;
  }

  interfaceFound() {
    return this.found;
  }
}

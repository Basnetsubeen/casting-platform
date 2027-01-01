import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { serviceIds, serviceId, type Signals } from "./signals.js";
import type { Reading, Snapshot } from "./checks.js";

type Sample = Pick<Snapshot, "events" | "recovery" | "services" | "feeds">;
const minute = 60_000;
const rank = { up: 0, unknown: 1, warning: 2, down: 3 };
const states = ["up", "unknown", "warning", "down"] as const;
const allowed = new Set<string>(serviceIds);

// A missed minute stays empty. Neither a missed poll nor a restart counts as uptime.
export class Telemetry {
  private minutes = new Map<number, Map<string, Reading["state"]>>();
  last?: Sample;
  at = 0;

  record(now: number, sample: Snapshot) {
    const bucket = Math.floor(now / minute);
    if (now < this.at) this.minutes.clear();
    for (const t of this.minutes.keys()) if (t <= bucket - 60) this.minutes.delete(t);
    const readings = this.minutes.get(bucket) ?? new Map<string, Reading["state"]>();
    for (const { id, state } of sample.services) {
      if (!allowed.has(id)) continue;
      const prior = readings.get(id);
      if (!prior || rank[state] > rank[prior]) readings.set(id, state);
    }
    this.minutes.set(bucket, readings);
    const { services, recovery, events, feeds } = sample;
    this.last = { services, recovery, events, feeds };
    this.at = now;
  }

  stale(now: number) {
    return !this.at || now < this.at || now - this.at > 90_000;
  }

  trends(now: number) {
    const start = Math.floor(now / minute) - 59;
    const rows = this.last?.services.filter(s => allowed.has(s.id)) ?? [];
    return { start: start * minute, series: Object.fromEntries(rows.map(({id}) => [
      id, Array.from({ length: 60 }, (_, i) => this.minutes.get(start + i)?.get(id) ?? null),
    ])) };
  }

  signals(now: number): Signals | undefined {
    if (!this.last || this.stale(now)) return;
    const services = this.last.services.flatMap(({id,state}) => {
      // Not every release or network can run this test, so no result is not a gap in the hotel’s monitoring.
      if (id === "guest-check" && state === "unknown") return [];
      const key = serviceId.safeParse(id);
      return key.success ? [{id:key.data,state}] : [];
    });
    return services.length ? { checkedAt: this.at, services } : undefined;
  }

  metrics(now: number) {
    const stale = this.stale(now);
    const lines = [
      "# HELP casting_monitor_fresh One when the last committed check is at most 90 seconds old.",
      "# TYPE casting_monitor_fresh gauge",
      "casting_monitor_fresh " + Number(!stale),
      "# HELP casting_monitor_last_check_timestamp_seconds Unix timestamp of the last committed check or zero before the first sample.",
      "# TYPE casting_monitor_last_check_timestamp_seconds gauge",
      "casting_monitor_last_check_timestamp_seconds " + Math.floor(this.at / 1000),
      "# HELP casting_recovery_mode One for the current watchdog mode, including unavailable during stale checks.",
      "# TYPE casting_recovery_mode gauge",
      ...["active", "paused", "observe", "unavailable"].map(mode =>
        'casting_recovery_mode{mode="' + mode + '"} ' + Number(mode === (stale ? "unavailable" : this.last?.recovery))),
      "# HELP casting_service_state One for the current state of each monitored service.",
      "# TYPE casting_service_state gauge",
    ];
    for (const row of this.last?.services ?? []) {
      if (!allowed.has(row.id)) continue;
      for (const state of states) lines.push('casting_service_state{service="' + row.id + '",state="' + state + '"} '
        + Number(state === (stale ? "unknown" : row.state)));
    }
    if (!stale && this.last?.feeds) {
      lines.push("# HELP casting_iptv_channels Number of active TV and radio channels per signal status in a fresh check.",
      "# TYPE casting_iptv_channels gauge");
      for (const key of ["primary", "standbyLost", "backup", "down", "unchecked"] as const)
        lines.push('casting_iptv_channels{status="' + key + '"} ' + this.last.feeds[key]);
    }
    return lines.join("\n") + "\n";
  }
}

// The appliance stores only a digest of a separate, high-entropy scrape credential.
// A hotel's scrapes read committed samples without querying the database or contacting devices.
export function registerMetrics(app: FastifyInstance, data: { metrics(now: number): string | Promise<string> }, digest?: string, setting = "MONITOR_SCRAPE_SHA256") {
  if (!digest) return;
  const parsed = z.string().regex(/^[a-fA-F0-9]{64}$/).safeParse(digest);
  if (!parsed.success) {
    app.log.error(`Invalid ${setting}. Metrics disabled.`);
    return;
  }
  const expected = Buffer.from(parsed.data, "hex");
  app.get("/metrics", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const key = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(req.headers.authorization ?? "");
    if (!key || !timingSafeEqual(expected, createHash("sha256").update(key[1]).digest())) {
      return reply.header("WWW-Authenticate", "Bearer").code(401).send();
    }
    return reply.type("text/plain; version=0.0.4; charset=utf-8").send(await data.metrics(Date.now()));
  });
}

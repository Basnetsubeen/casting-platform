import { createHmac, randomBytes } from "node:crypto";
import type { Snapshot } from "./checks.js";

const paths = {
  wifi: [
    "Wi-Fi",
    "Sign-in → gateway acceptance",
    120,
    "portal-service",
    "Check access policies and portal synchronisation.",
  ],
  cast: [
    "Casting",
    "Pairing → discovery authorised",
    300,
    "casting-proxy",
    "Check receiver assignment and discovery on guest Wi-Fi.",
  ],
  launch: [
    "Receiver",
    "Pairing → reported app launch",
    300,
    "casting-proxy",
    "Check receiver reporting. Guests may pair without launching an app.",
  ],
  iptv: [
    "IPTV",
    "HLS request → player started",
    90,
    "iptv-hls",
    "Compare feed health with the player and channel diagnostics below.",
  ],
  room: [
    "Room devices",
    "Command → matching controller state",
    60,
    "",
    "Check the room controller, device mapping and availability.",
  ],
} as const;
type Path = keyof typeof paths;
type Operation = Exclude<Path, "launch">;
type Point = { at: number; result: "ok" | "failed" | "missing" | "restored" | "retryFailed"; ms: number };
type Pending = { at: number; matches?: (state: string, attributes: Record<string, unknown>) => boolean };
const windowMs = 900_000;
class Track {
  pending = new Map<string, Pending>();
  points: Point[] = [];
  cursor = 0;
  reading = 0;
  retryAfter = 0;
  busy = false;
  record(at: number, result: Point["result"], ms = 0) {
    this.points[this.cursor] = { at, result, ms };
    this.cursor = (this.cursor + 1) % 12000;
    if (result === "ok" || result === "failed") this.reading++;
  }
}

// Process-local, isolated per path. Neither credentials nor identifiers go to
// logs, alerts or fleet. A lost report cannot confirm success or failure.
export class Experience {
  private salt = randomBytes(32);
  private events: Snapshot["events"] = [];
  private tracks = new Map<Path, Track>();
  constructor(
    private clock = Date.now,
    private allowed = () => true,
    private audit?: (id: Operation, result: "attempt" | "restored" | "failed") => void,
    receiverReports = false,
  ) {
    for (const id of Object.keys(paths) as Path[]) {
      if (id !== "launch" || receiverReports) this.tracks.set(id, new Track());
    }
  }
  private key(key: string) {
    return createHmac("sha256", this.salt).update(key).digest("base64url");
  }
  begin(id: Path, key: string, matches?: Pending["matches"]) {
    const track = this.tracks.get(id);
    if (!track) return;
    const digest = this.key(key),
      at = this.clock();
    const prior = track.pending.has(digest)
      ? digest
      : track.pending.size >= 4096
        ? track.pending.keys().next().value
        : undefined;
    if (prior) {
      track.pending.delete(prior);
      track.record(at, "missing");
    }
    track.pending.set(digest, { at, matches });
  }
  finish(id: Path, key: string, ok = true) {
    const track = this.tracks.get(id);
    if (!track || !track.pending.size) return;
    const digest = this.key(key),
      point = track.pending.get(digest);
    if (!point) return;
    track.pending.delete(digest);
    const at = this.clock(),
      ms = at - point.at;
    track.record(at, ms < 0 || ms > paths[id][2] * 1000 ? "missing" : ok ? "ok" : "failed", ms);
  }
  cancel(id: Path, key: string) {
    this.tracks.get(id)?.pending.delete(this.key(key));
  }
  // Capture identity before issuing the GET. A late read must never verify
  // a later command even when the two requested the same value.
  readback(key: string) {
    const pending = this.tracks.get("room")!.pending;
    if (!pending.size) return;
    const digest = this.key(key),
      before = pending.get(digest);
    if (!before?.matches) return;
    return (state: string, attributes: Record<string, unknown>) => {
      if (pending.get(digest) === before && before.matches!(state, attributes)) this.finish("room", key);
    };
  }
  async retry(id: Operation, work: () => Promise<boolean>) {
    const track = this.tracks.get(id)!;
    const now = this.clock();
    if (track.busy || now < track.retryAfter || !this.allowed()) return false;
    track.busy = true;
    track.retryAfter = now + 30000;
    let ok = false;
    try {
      this.audit?.(id, "attempt");
      ok = await work();
      return ok;
    } catch {
      return false;
    } finally {
      track.busy = false;
      this.events.unshift({
        at: Math.floor(this.clock() / 1000),
        name: paths[id][0] + " · service retry",
        action: ok ? "retryOK" : "retryFailed",
      });
      this.events.length = Math.min(this.events.length, 50);
      track.record(this.clock(), ok ? "restored" : "retryFailed");
      this.audit?.(id, ok ? "restored" : "failed");
    }
  }
  report(snapshot: Snapshot, devices?: { configured: boolean; recent: number; unavailable: number }) {
    const now = this.clock();
    if (this.events.length)
      snapshot.events = [...this.events, ...snapshot.events].sort((a, b) => b.at - a.at).slice(0, 100);
    const dependency = (key: string) => snapshot.services.find((s) => s.id === key);
    const gateway = dependency("network-config-service");
    const rows = Array.from(this.tracks, ([id, t]) => {
      const [name, stage, seconds, service, guide] = paths[id];
      for (const [key, point] of t.pending) {
        const expires = point.at + seconds * 1000;
        if (now <= expires && point.at <= now) continue;
        t.pending.delete(key);
        t.record(Math.min(now, expires), "missing");
      }
      const times: number[] = [];
      let failed = 0,
        unconfirmed = 0,
        retried = 0,
        restored = 0;
      for (const p of t.points) {
        if (p.at <= now - windowMs || p.at > now) continue;
        if (p.result === "ok") times.push(p.ms);
        else if (p.result === "failed") failed++;
        else if (p.result === "missing") unconfirmed++;
        else {
          retried++;
          if (p.result === "restored") restored++;
        }
      }
      times.sort((a, b) => a - b);
      const confirmed = times.length,
        total = confirmed + failed;
      const p95 = confirmed ? times[Math.ceil(confirmed * 0.95) - 1] : null;
      // Discovery and app launches include time spent choosing content.
      // Only flag latency on the three machine-controlled paths.
      const limit = id === "wifi" ? 5000 : id === "room" ? 30000 : id === "iptv" ? 10000 : Infinity;
      const slow = times.filter((ms) => ms >= limit).length;
      const issue =
        failed >= 3 && failed >= total * 0.1
          ? "Repeated failures"
          : confirmed >= 10 && slow >= confirmed * 0.25
            ? "Slow confirmations"
            : undefined;
      const key = "experience:path:" + id,
        reading = String(t.reading);
      const local = dependency(service);
      const cause =
        id !== "room" && gateway?.state === "down"
          ? gateway
          : id === "iptv" && dependency("feeds")?.state === "down"
            ? dependency("feeds")
            : local?.state === "down" || local?.state === "warning"
              ? local
              : undefined;
      const coverage = id === "room" ? devices : undefined;
      const advice =
        coverage && !coverage.configured
          ? "Connect a room controller and map its devices to enable state checks."
          : (coverage
              ? coverage.recent +
                " devices checked in the last five minutes, " +
                coverage.unavailable +
                " unavailable. "
              : "") +
            (cause
              ? cause.name + " · " + cause.detail + " "
              : local?.state === "unknown"
                ? local.detail + ". "
                : "") +
            guide;
      if (!total) snapshot.skipped.push(key);
      else (snapshot.readings ??= new Map()).set(key, reading);
      if (issue) {
        snapshot.conditions.push({
          key,
          reading,
          kind: "service",
          page: "monitor",
          severity: "warning",
          title: name + " · " + issue,
          detail: failed + " failed, " + slow + " slow of " + total + " observed outcomes. " + advice,
        });
        if (local?.state === "up") {
          local.state = "warning";
          local.detail = name + " · " + issue + ". " + guide;
        }
      }
      let status = "No activity";
      if (issue) status = issue;
      else if (coverage && !coverage.configured) status = "Not configured";
      else if (coverage?.unavailable) status = "Check devices";
      else if (cause) status = "Check dependency";
      else if (failed) status = "Failures observed";
      else if (retried > restored) status = "Retry failed";
      else if (local?.state === "unknown") status = "Service unverified";
      else if (unconfirmed) status = "Incomplete evidence";
      else if (confirmed) status = "Confirmed";
      else if (t.pending.size) status = "Waiting";
      return {
        id,
        name,
        stage,
        confirmed,
        failed,
        slow,
        pending: t.pending.size,
        unconfirmed,
        p95,
        retried,
        restored,
        advice,
        status,
      };
    });
    return {
      paths: rows,
      retryEnabled: this.allowed() && (snapshot.recovery === "observe" || snapshot.recovery === "active"),
    };
  }
}
declare module "fastify" {
  interface FastifyInstance {
    experience?: Experience;
  }
}

import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Arrival } from "./arrival.js";
import type { Proc, SpawnFn } from "./runner.js";
import { saveWords, type Subtitles } from "./subtitle.js";

type Segment = { number: number; duration: number; at: number; words?: string };
type Published = { number: number; duration: number; join: boolean };
const WINDOW = 6;
const START_MS = 15_000;
const STALL_MS = 16_000;

// FFmpeg owns private rolling windows. Only complete segments can enter the public timeline.
class Feed {
  readonly proc: Proc;
  ended = false;
  segments: Segment[] = [];
  retiring?: Promise<void>;
  retired = false;
  restartAfter?: number;

  private readonly subtitles?: Subtitles;

  constructor(readonly dir: string, readonly started: number, spawn: SpawnFn, args: string[], listen?: (proc: Proc) => Subtitles | undefined) {
    mkdirSync(dir, { recursive: true });
    this.proc = spawn(args);
    this.proc.stderr?.resume();
    this.subtitles = listen?.(this.proc);
    this.proc.once("exit", () => { this.ended = true; });
    this.proc.once("error", () => { this.ended = true; });
  }

  sample(now: number) {
    if (this.ended || this.retiring) return;
    let text: string;
    try {
      text = readFileSync(path.join(this.dir, "index.m3u8"), "utf8");
    } catch { return; }
    for (const match of text.matchAll(/^#EXTINF:([\d.]+),[^\n]*\nseg(\d{1,9})\.ts\r?$/gm)) {
      const number = Number(match[2]);
      const duration = Number(match[1]);
      if (duration > 0 && number > (this.latest?.number ?? -1) && existsSync(this.file(number))) {
        this.segments.push({ number, duration, at: now, words: this.subtitles?.take(this.file(number)) });
        if (this.segments.length > WINDOW) this.segments.shift();
      }
    }
  }

  file(number: number) { return path.join(this.dir, `seg${number}.ts`); }
  get latest() { return this.segments.at(-1); }

  stop(kill: (proc: Proc) => Promise<void>) {
    return this.retiring ??= (this.ended ? Promise.resolve() : kill(this.proc))
      .then(() => {
        rmSync(this.dir, { recursive: true, force: true });
        this.retired = true;
      });
  }
}

// Copy-mode pairs have a single public sequence even when the two headends
// have unrelated timestamps and segment counters. The worker never advertises private paths.
export class Standby {
  private feeds: Feed[] = [];
  private window: Published[] = [];
  private published?: Buffer;

  // Viewers all read the same small playlist. Swap the snapshot only
  // after the atomic rename succeeds, including the discontinuity tag.
  get playlist() { return this.published; }
  get warming() { return !this.ready && this.feeds.some(f => !f.ended && !f.retiring && f.latest); }

  private sequence = 0;
  private discontinuities = 0;
  private target = 1;
  private cursor = -1;
  private lastProgress: number;
  private onBackup = false;
  private ready = false;
  private pending?: { index: number; number: number; until: number };

  prefer(index: number, now: number) {
    const feed = this.feeds[index];
    const latest = feed?.latest;
    if (!this.ready || index === Number(this.onBackup) || !latest || feed.ended || feed.retiring ||
        feed.segments.length < 2 || now - latest.at >= Math.max(2600, latest.duration * 1300)) return false;
    // An alternate completed after the last published segment can be
    // spliced immediately. Otherwise wait for the next fresh boundary.
    if (!this.pending || now >= this.pending.until) {
      this.pending = { index, number: latest.number - (latest.at > this.lastProgress && now - latest.at < 500 ? 1 : 0), until: now + Math.max(6000, latest.duration * 2000) };
    }
    return true;
  }

  private switches = 0;
  private restarts = 0;
  private restartDelay = [3000, 3000];

  protection(now: number) {
    const other = this.feeds[Number(!this.onBackup)];
    const standby = other.ended || other.retiring ? "recovering" :
      other.latest && now - other.latest.at >= this.stallLimit(other) ? "stalled" :
      other.segments.length >= 2 ? "ready" : "warming";
    return { standby, switches: this.switches, restarts: this.restarts };
  }

  constructor(private dir: string, now: number, private spawn: SpawnFn,
              private args: (i: number, dir: string) => string[], private kill: (proc: Proc) => Promise<void>,
              private arrival?: Arrival, private listen?: (i: number, proc: Proc) => Subtitles | undefined) {
    this.lastProgress = now;
    try {
      for (let i = 0; i < 2; i++) {
        const folder = path.join(dir, String(i));
        this.feeds.push(new Feed(folder, now, spawn, args(i, folder), (proc) => this.listen?.(i, proc)));
      }
    } catch (err) {
      void this.stop();
      throw err;
    }
  }

  // Restore redundancy after a stall or exit. Only start on an advancing
  // active channel, after the previous process and private files are gone.
  // The public hard links stay valid while the replacement starts at zero.
  private recoverStandby(now: number, switched: boolean) {
    const index = Number(!this.onBackup);
    const other = this.feeds[index];
    if (other.segments.length >= 3 && !other.retiring) this.restartDelay[index] = 3000;
    const silent = other.latest ? now - other.latest.at >= Math.max(STALL_MS, this.stallLimit(other)) :
      now - other.started >= START_MS;
    if (!other.ended && !other.retiring && !switched && !silent) return;
    other.restartAfter ??= now + (switched ? this.restartDelay[index] : Math.max(30000, this.restartDelay[index]));
    if (!other.retiring) {
      // Never reuse a directory after cleanup failed. The next explicit
      // stop still surfaces the error to the owner of the pair.
      void other.stop(this.kill).catch(() => {});
    }
    if (!other.retired || now < other.restartAfter) return;
    this.restartDelay[index] = Math.min(120000, this.restartDelay[index] * 2);
    try {
      this.feeds[index] = new Feed(other.dir, now, this.spawn, this.args(index, other.dir), (proc) => this.listen?.(index, proc));
      this.restarts++;
    } catch {
      // A failed standby launch must never kill healthy playback.
      other.restartAfter = now + this.restartDelay[index];
    }
  }

  private closeArrival() {
    this.arrival?.close();
    this.arrival = undefined;
  }

  async stop() {
    this.closeArrival();
    await Promise.all(this.feeds.map(feed => feed.stop(this.kill)));
  }

  sample(now: number): "starting" | "primary" | "backup" | "cold" | "failed" {
    const [primary, backup] = this.feeds;
    for (const feed of this.feeds) feed.sample(now);
    let join = false;
    let fault = false;
    // A quality preference is advisory. Keep publishing until a new segment
    // proves the alternate is advancing. Keep both workers for the return path.
    if (this.pending) {
      const { index, number, until } = this.pending;
      const feed = this.feeds[index];
      if (now >= until || feed.ended || feed.retiring || index === Number(this.onBackup)) this.pending = undefined;
      else if (feed.latest && feed.latest.number > number) {
        this.onBackup = Boolean(index);
        this.cursor = feed.latest.number - 1;
        join = true;
        this.pending = undefined;
      }
    }
    if (!join && this.onBackup && !primary.ended && !primary.retiring && primary.latest &&
        primary.segments.length >= 2 && primary.latest.at > this.lastProgress + 400 &&
        now - primary.latest.at < Math.max(2600, primary.latest.duration * 1300) && backup.latest?.at !== now &&
        (backup.ended || now - this.lastProgress >= this.stallLimit(backup))) {
      fault = true;
      this.onBackup = false;
      this.cursor = primary.latest.number - 1;
      this.pending = undefined;
      join = true;
    }
    if (!this.onBackup) {
      const a = primary.latest;
      const b = backup.latest;
      if (a || primary.ended) this.closeArrival();
      // Require advancing standby media. Give slower GOPs more time to finish.
      const margin = this.stallLimit(primary);
      // Under CPU pressure two healthy workers can finish startup seconds
      // apart. Allow that skew until the primary cadence is established.
      const behind = a ? now - a.at >= (primary.segments.length < 3 ? Math.max(3200, margin) : margin)
        : b && (now - backup.segments[0].at >= 2200 ||
          (this.arrival?.silent() && now - b.at < 500) ||
          // On hosts without an observer, a long GOP can already have
          // consumed the entire warm-up budget by the second segment.
          // Require two distinct arrival times and a fresh second segment.
          (!this.arrival && now - primary.started >= 4000 &&
            b.at - backup.segments[0].at >= 1500 && now - b.at < 500));
      if (b && backup.segments.length >= 2 && !backup.ended && now - b.at < Math.max(2600, b.duration * 1300) &&
          (!a || b.at > a.at + 400) && (primary.ended || behind)) {
        this.onBackup = true;
        join = this.sequence > 0;
        // Start at the first standby segment completed after the last primary.
        this.cursor = join && a ? (backup.segments.filter(s => s.at <= a.at + 400).at(-1)?.number ?? -1) : -1;
        this.closeArrival();
        fault = true;
        this.pending = undefined;
      } else if ((primary.ended && backup.ended) || now - this.lastProgress >= (a ? STALL_MS : START_MS)) {
        return "cold";
      }
    }
    const current = this.onBackup ? backup : primary;
    // A quality handoff leaves the other worker running. An exit between
    // primary segments must not tear down a recoverable playlist.
    if (this.onBackup && backup.ended && !primary.ended && !primary.retiring &&
        now - this.lastProgress < STALL_MS) return "backup";
    if (current.ended) return this.onBackup ? "failed" : this.ready ? "primary" : "starting";
    const fresh = current.segments.filter(s => s.number > this.cursor);
    if (fresh.length) {
      if (join) this.switches++;
      for (const segment of fresh) {
        const gap = this.cursor !== -1 && segment.number !== this.cursor + 1;
        const number = this.sequence++;
        linkSync(current.file(segment.number), path.join(this.dir, `seg${number}.ts`));
        if (segment.words) saveWords(this.dir, number, segment.words);
        this.target = Math.max(this.target, Math.round(segment.duration));
        this.window.push({ number, duration: segment.duration, join: join || gap });
        join = false;
        // Keep the same time budget when the headend supplies 1 s GOPs.
        while (this.window.length > (this.target === 1 ? 2 * WINDOW : WINDOW)) {
          if (this.window.shift()!.join) this.discontinuities++;
        }
        this.cursor = segment.number;
        this.lastProgress = now;
      }
      this.publish();
      this.recoverStandby(now, fault);
    } else if (this.onBackup && now - this.lastProgress >= STALL_MS) return "failed";
    // Two short segments give a new player a cushion while keeping startup short.
    if (this.window.length >= 2 || (this.window[0]?.duration ?? 0) >= 3.5) this.ready = true;
    return !this.ready ? "starting" : this.onBackup ? "backup" : "primary";
  }

  private stallLimit(feed: Feed) {
    // Respect sparse keyframes and recent GOP variation, including after
    // a single short segment. One-second feeds get a shorter grace period.
    const recent = feed.segments.slice(-4);
    const longest = Math.max(0, ...recent.map(s => s.duration * 1000));
    // Only tighten the margin on a sustained, regular cadence. Batched
    // writes, sparse keyframes and jitter keep the conservative limit.
    if (recent.length === 4 && longest <= 2100 && recent.every((s, i) =>
      Math.abs(s.duration * 1000 - longest) <= 100 &&
      (!i || Math.abs(s.at - recent[i - 1].at - longest) <= 200))) {
      return longest + 600;
    }
    return Math.max(1800, longest * 1.6);
  }

  private publish() {
    const first = this.window[0].number;
    const lines = ["#EXTM3U", "#EXT-X-VERSION:3", `#EXT-X-TARGETDURATION:${this.target}`,
      `#EXT-X-MEDIA-SEQUENCE:${first}`, `#EXT-X-DISCONTINUITY-SEQUENCE:${this.discontinuities}`];
    for (const item of this.window) {
      if (item.join) lines.push("#EXT-X-DISCONTINUITY");
      lines.push(`#EXTINF:${item.duration},`, `seg${item.number}.ts`);
    }
    const playlist = path.join(this.dir, "index.m3u8");
    const bytes = Buffer.from(lines.join("\n") + "\n");
    writeFileSync(playlist + ".tmp", bytes);
    renameSync(playlist + ".tmp", playlist);
    this.published = bytes;
    // Keep two extra segments for requests in flight when a playlist rolls.
    for (let n = first - 3; n >= 0 && existsSync(path.join(this.dir, `seg${n}.ts`)); n--) {
      rmSync(path.join(this.dir, `seg${n}.ts`), { force: true });
    }
  }
}

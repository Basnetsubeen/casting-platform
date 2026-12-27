import { execFile } from "node:child_process";
import type { CommandRunner } from "./apply.js";
import type { Routing } from "./live-routing.js";
import { paths, programs, uses } from "./transit.js";
import { profileName } from "./routing-preview.js";

type Path = ReturnType<typeof paths>[number];
type Quality = "poor" | "clean" | "mixed" | "unknown";
type Log = (event: string, changes: string[]) => Promise<void>;
type Interval = 100 | 200;
type Window = { path: Path; quality: Quality; at: number };

// iputils, C locale. An absent echo service is not proof that a path is bad.
export function classify(output: string): Quality {
  const count = /^5 packets transmitted, ([1-5]) received,/m.exec(output);
  const stats = /^rtt min\/avg\/max\/mdev = ([\d.]+)\/([\d.]+)\/([\d.]+)\/([\d.]+) ms/m.exec(output);
  if (!count || !stats) return "unknown";
  const [min, avg, max, jitter] = stats.slice(1).map(Number);
  if (![min, avg, max, jitter].every(Number.isFinite) || min > avg || avg > max) return "unknown";
  if (count[1] !== "5" || jitter >= 12 || max >= 85) return "poor";
  return max <= 55 && jitter <= 8 ? "clean" : "mixed";
}

function sample({ link, peer }: Path): Promise<Quality> {
  return new Promise((resolve) => {
    execFile(
      "ping",
      ["-n", "-I", link, "-i", "0.2", "-c", "5", "-W", "1", peer],
      { timeout: 2500, maxBuffer: 8192, env: { ...process.env, LC_ALL: "C" } },
      (error, output) => resolve(error ? "unknown" : classify(output)),
    );
  });
}

export class TimerPolicy {
  private score = 0;
  private last = -Infinity;
  private holdUntil = 0;
  observe(interval: Interval, quality: Quality, now: number): Interval | undefined {
    if (now - this.last > 7000 || now < this.last) this.score = 0;
    this.last = now;
    if (quality === "poor") this.score = Math.min(2, Math.max(0, this.score) + 1);
    else if (quality === "clean") this.score = Math.max(-6, Math.min(0, this.score) - 1);
    else this.score = 0;
    if (now < this.holdUntil) return;
    if (interval === 100 && this.score === 2) return 200;
    if (interval === 200 && this.score === -6) return 100;
  }
  changed(target: Interval, now: number, failed = false) {
    this.score = 0;
    this.holdUntil = now + (failed ? 60000 : target === 200 ? 20000 : 5000);
  }
}

export function allowedTimers(rx: number, tx: number, multiplier: number) {
  return rx === tx && ((rx === 100 && multiplier === 3) || (rx === 200 && multiplier === 4));
}

function active(input: unknown, path: Path): Interval | undefined {
  if (!Array.isArray(input)) return;
  const matches = input.filter((s) => s?.peer === path.peer && s.interface === path.link && !s.multihop);
  const s = matches[0];
  if (matches.length !== 1 || s.status !== "up") return;
  const local = s["receive-interval"],
    remote = s["remote-transmit-interval"];
  if (
    !allowedTimers(local, s["transmit-interval"], s["detect-multiplier"]) ||
    !allowedTimers(remote, s["remote-receive-interval"], s["remote-detect-multiplier"])
  )
    return;
  return local;
}

export class AdaptiveBfd {
  private states = new Map<string, TimerPolicy>();
  private next = 0;
  private batch?: Promise<void>;
  private ready: Window[] = [];
  constructor(
    private probe = sample,
    private clock = () => performance.now(),
  ) {}
  reset() {
    this.states.clear();
    this.next = 0;
    this.batch = undefined;
    this.ready = [];
  }
  // Measurement runs outside the gateway's serialized WAN monitor. Only the
  // monitor may consume a fresh batch and update a live, confirmed profile.
  async tick(p: Routing, runner: CommandRunner, log: Log) {
    if (!p.bfdAdaptive || !p.bfd || !p.peers || p.bfdIntervalMs !== 100) return this.reset();
    const now = this.clock();
    if (!this.batch && now >= this.next) {
      this.next = now + 3000;
      const rows = programs(p).filter((row) => row.protocol === "bgp" || row.protocol === "ospf");
      const targets = paths(p).filter((_, i) => rows.some((row) => uses(row, i)));
      const batch = Promise.all(
        targets.map(async (path) => ({
          path,
          quality: await this.probe(path).catch(() => "unknown" as const),
          at: this.clock(),
        })),
      ).then((windows) => {
        if (this.batch !== batch) return;
        this.ready = windows;
        this.batch = undefined;
      });
      this.batch = batch;
    }
    const windows = this.ready.splice(0).filter((w) => now - w.at < 3500);
    if (!windows.length) return;
    const command = (...lines: string[]) =>
      runner.run("vtysh", ["-d", "bfdd", ...lines.flatMap((line) => ["-c", line])], 500);
    const read = () =>
      command("show bfd peers json")
        .then((r) => JSON.parse(r.stdout) as unknown)
        .catch(() => null);
    const live = await read();
    for (const { path, quality } of windows) {
      const current = active(live, path);
      const state = this.states.get(path.link) ?? new TimerPolicy();
      this.states.set(path.link, state);
      const target = state.observe(current ?? 100, current ? quality : "unknown", now);
      if (!target || !current) continue;
      // Limit serialized work to one tunnel change per monitor pass.
      if (this.clock() - now > 500) return;
      const set = (ms: Interval) =>
        command(
          "configure terminal",
          "bfd",
          "profile " + profileName(p, path.link),
          "receive-interval " + ms,
          "transmit-interval " + ms,
          "detect-multiplier " + (ms === 200 ? 4 : 3),
          "end",
        );
      const details = [
        path.link,
        current + " → " + target + " ms",
        quality === "poor" ? "Repeated loss or delay" : "Stable tunnel",
      ];
      try {
        await set(target);
        if (active(await read(), path) !== target) throw Error("timer readback failed");
      } catch {
        state.changed(target, now, true);
        await set(current).catch(() => null);
        await log("BFD timer change failed", [
          ...details,
          active(await read(), path) === current ? "Previous timer verified" : "Check live timers",
        ]);
        return;
      }
      state.changed(target, now);
      await log("BFD timer adjusted", details);
      return;
    }
  }
}

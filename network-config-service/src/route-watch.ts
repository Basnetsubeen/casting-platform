import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { programs } from "./transit.js";
import type { Routing } from "./live-routing.js";

const windowMs = 120000,
  threshold = 3;
const names: Record<string, string> = { "186": "bgp", "188": "ospf", "189": "rip", "192": "eigrp" };
type Track = { protocol: string; prefix: string; path?: string; changes: number[]; last: number; alert: boolean };
export class RouteChanges {
  private rows = new Map<string, Track>();
  constructor(profile: Routing) {
    for (const p of programs(profile))
      for (const prefix of p.imports)
        this.rows.set(p.protocol + " " + prefix, {
          protocol: p.protocol,
          prefix,
          changes: [],
          last: 0,
          alert: false,
        });
  }

  // Reconcile after a monitor restart. Newer live events always win.
  baseline(lines: string, started: number) {
    const snapshot = new Map<string, string>();
    for (const line of lines.split("\n")) {
      const entry = this.parse(line);
      if (entry) snapshot.set(entry.key, entry.path);
    }
    for (const [key, row] of this.rows) {
      if (row.last >= started) continue;
      row.path = snapshot.get(key) ?? "";
      // A gap in observations cannot count towards the stable interval.
      if (row.alert) row.last = started;
    }
  }
  // Watch exact managed prefixes in the main table. A delete followed by an
  // add is one disruption. A repeated identical replace is just a refresh.
  private parse(line: string) {
    const match = /^(Deleted\s+)?(\d+(?:\.\d+){3}(?:\/\d+)?)\s+.*?\bproto\s+(\w+)/.exec(line.trim());
    if (!match || /\btable (?!main\b|254\b)/.test(line)) return;
    const [, deleted, ip, proto] = match;
    const prefix = ip.includes("/") ? ip : ip + "/32";
    const key = (names[proto] ?? proto) + " " + prefix;
    if (!this.rows.has(key)) return;
    const path = deleted
      ? ""
      : [...line.matchAll(/\b(?:via|dev)\s+([^\s\\]+)/g)]
          .map((m) => m[1])
          .sort()
          .join(" ");
    if (!deleted && !path) return;
    return { key, path };
  }
  observe(line: string, now = Date.now()) {
    const entry = this.parse(line);
    if (!entry) return;
    const { key, path } = entry;
    const row = this.rows.get(key)!;
    if (row.path === path) return;
    if (!path || row.path) {
      row.changes = row.changes.filter((at) => at > now - windowMs && at <= now).slice(-63);
      row.changes.push(now);
      if (row.changes.length >= threshold) row.alert = true;
    }
    row.last = now;
    row.path = path;
  }
  alerts(now = Date.now()) {
    return [...this.rows.values()]
      .filter((row) => row.alert)
      .flatMap((row) => {
        row.changes = row.changes.filter((at) => at > now - windowMs);
        if (row.path && now - row.last >= windowMs) {
          row.alert = false;
          return [];
        }
        return [
          {
            protocol: row.protocol,
            prefix: row.prefix,
            changes: row.changes.length,
            last: row.last,
            withdrawn: !row.path,
          },
        ];
      });
  }
}

// One local netlink subscription per gateway, independent of dashboard polling.
export class RouteWatch {
  private changes?: RouteChanges;
  private stream?: ReturnType<typeof spawn>;
  private retryAt = 0;
  private seeded = false;
  private announced = new Set<string>();
  private online?: boolean;
  configure(profile?: Routing) {
    this.close();
    this.changes = profile ? new RouteChanges(profile) : undefined;
    this.announced.clear();
    this.online = undefined;
    this.retryAt = 0;
    if (this.changes) this.start();
  }
  close() {
    const old = this.stream;
    this.stream = undefined;
    old?.kill();
    this.changes = undefined;
  }
  private start() {
    const child = spawn("ip", ["-4", "-o", "monitor", "route"], { stdio: ["ignore", "pipe", "pipe"] });
    this.stream = child;
    this.seeded = false;
    child.once("spawn", () => {
      if (this.stream !== child) return;
      const now = Date.now();
      execFile(
        "ip",
        ["-4", "-o", "route", "show", "table", "main"],
        { timeout: 3000, maxBuffer: 4 * 1024 * 1024 },
        (error, out) => {
          if (child !== this.stream) return;
          if (error) return failed();
          this.changes?.baseline(out, now);
          this.seeded = true;
        },
      );
    });
    const failed = () => {
      if (this.stream !== child) return;
      this.stream = undefined;
      this.retryAt = Date.now() + 5000;
      child.kill();
    };
    child.on("error", failed).on("close", failed);
    child.stderr.on("data", failed);
    child.stdout.on("error", failed);
    createInterface({ input: child.stdout })
      .on("error", failed)
      .on("line", (line) => {
        if (this.stream === child) this.changes?.observe(line);
      });
  }
  snapshot() {
    if (!this.changes) return;
    const online = !!this.stream && this.seeded;
    const alerts = this.changes.alerts(online ? Date.now() : 0);
    return { online, total: alerts.length, alerts: alerts.slice(0, 16) };
  }
  async tick(log: (event: string, changes: string[]) => Promise<void>) {
    if (!this.changes) return;
    if (!this.stream && Date.now() >= this.retryAt) this.start();
    if (this.stream && !this.seeded) return;
    const online = !!this.stream;
    if (online !== this.online) {
      if (this.online !== undefined || !online)
        await log(online ? "Route monitoring restored" : "Route monitoring unavailable", []);
      this.online = online;
    }
    if (!online) return;
    const current = new Set(this.changes.alerts().map((a) => a.protocol.toUpperCase() + " " + a.prefix));
    const added = [...current].filter((k) => !this.announced.has(k));
    const cleared = [...this.announced].filter((k) => !current.has(k));
    if (added.length) await log("Route instability detected", added);
    if (cleared.length) await log("Routes stable again", cleared);
    this.announced = current;
  }
}

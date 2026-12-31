import { cpus, freemem, loadavg, totalmem } from "node:os";
import { z } from "zod";
import { Refused } from "./monitor.js";
import type { CommandRunner } from "./runner.js";

/** Everything whose state or log staff can read. Only `restart` ones can be restarted: never what carries the network, the firewall or the data. */
type Part = { name: string; container?: boolean; restart?: boolean; /** Its log only: it runs now and then, or isn't a service. */ log?: string[] };
const PARTS: Record<string, Part> = {
  backend: { name: "Main application", container: true, restart: true }, cms: { name: "Staff console", container: true, restart: true },
  "tv-landing": { name: "TV home screen", container: true, restart: true }, "casting-proxy": { name: "Casting", container: true, restart: true },
  db: { name: "Database", container: true },
  "portal-service": { name: "Guest Wi-Fi", restart: true }, "device-manager": { name: "TV control", restart: true },
  "iptv-hls": { name: "TV streaming", restart: true }, "iptv-probe": { name: "TV signal checks", restart: true },
  "headend-service": { name: "TV headend", restart: true }, "hotel-multicast": { name: "TV multicast", restart: true },
  "security-service": { name: "Traffic security", restart: true }, "pms-service": { name: "Property system link", restart: true },
  "casting-workloads": { name: "Containers", restart: true }, dnsmasq: { name: "Addresses and names", restart: true },
  "network-config-service": { name: "Network settings" }, "systemd-networkd": { name: "Network" }, nftables: { name: "Firewall" },
  strongswan: { name: "IPsec links" }, frr: { name: "Learned routes" }, "hotel-pair": { name: "Spare device" }, "hotel-update": { name: "Updates" },
  "device-status": { name: "Device status" }, docker: { name: "Container engine" }, ssh: { name: "SSH" },
  "casting-monitor": { name: "Service monitor", log: ["-u", "casting-monitor.service"] }, "casting-backup": { name: "Backups", log: ["-u", "casting-backup.service"] },
  kernel: { name: "Kernel", log: ["-k"] }, system: { name: "Everything", log: [] },
};
const part = (id: string) => (Object.hasOwn(PARTS, id) ? PARTS[id] : undefined);
export const logQuery = z.strictObject({ service: z.string().max(40), lines: z.coerce.number().int().min(1).max(2000).default(100), errors: z.stringbool().default(false) });

export type Service = { id: string; name: string; state: "running" | "starting" | "stopped" | "failed" | "off" | "unknown"; seconds: number | null; restarts: number | null; memoryMb: number | null; restart: boolean };
const UNIT: Record<string, Service["state"]> = { active: "running", reloading: "running", activating: "starting", deactivating: "stopped", failed: "failed", inactive: "off" };
const BOX: Record<string, Service["state"]> = { running: "running", restarting: "starting", created: "starting", exited: "stopped", paused: "stopped", dead: "failed" };
/** A log line can hold anything a program was sent. Only plain characters reach a screen. */
const plain = (line: string) => { const t = line.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\t/g, "  ").replace(/[\x00-\x1f\x7f-\x9f]/g, ""); return t.length > 600 ? t.slice(0, 600) + "…" : t; };
const rows = (text: string) => text.split("\n").filter((l) => l.trim());
const minute = 60_000, hour = 60 * minute;

/** Services, processes and logs of this device, for the console's command line. */
export class Inside {
  private tries = new Map<string, number[]>();
  constructor(private runner: CommandRunner, private now: () => number, private uptime: () => number, private note: (text: string) => void) {}

  private async containers() {
    const list = await this.runner.run("docker", ["ps", "-a", "-q", "--no-trunc"]);
    const ids = rows(list.stdout.toString()).filter((v) => /^[0-9a-f]{64}$/.test(v));
    if (list.code !== 0 || !ids.length) return [];
    const out = await this.runner.run("docker", ["inspect", "--format", '{{.Id}}\t{{.Name}}\t{{with index .Config.Labels "com.docker.compose.project"}}{{if eq . "casting-platform"}}{{index $.Config.Labels "com.docker.compose.service"}}{{end}}{{end}}\t{{.State.Status}}\t{{.State.StartedAt}}\t{{.RestartCount}}', ...ids]);
    return rows(out.stdout.toString()).map((l) => { const [id, name, service, state, started, restarts] = l.split("\t"); return { id, name: name.slice(1), service, state, started: Date.parse(started), restarts: Number(restarts) }; });
  }

  async services(): Promise<Service[]> {
    const units = Object.keys(PARTS).filter((id) => !PARTS[id].container && !PARTS[id].log);
    const [boxes, shown] = await Promise.all([this.containers(),
      this.runner.run("systemctl", ["show", "-p", "LoadState,ActiveState,NRestarts,ActiveEnterTimestampMonotonic,MemoryCurrent", ...units.map((u) => u + ".service")])]);
    const blocks = shown.stdout.toString().trim().split(/\n\n+/).map((b) => Object.fromEntries(b.split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])));
    return Object.entries(PARTS).filter(([, p]) => !p.log).flatMap(([id, p]): Service[] => {
      const row = { id, name: p.name, restart: !!p.restart };
      if (p.container) {
        const c = boxes.find((b) => b.service === id), state = c ? BOX[c.state] ?? "unknown" : "unknown";
        return [{ ...row, state, seconds: state === "running" ? Math.max(0, Math.round((this.now() - c!.started) / 1000)) : null, restarts: c?.restarts ?? null, memoryMb: null }];
      }
      const u = blocks[units.indexOf(id)];
      if (u?.LoadState === "not-found") return [];
      const state = UNIT[u?.ActiveState] ?? "unknown", memory = Number(u?.MemoryCurrent);
      return [{ ...row, state, seconds: state === "running" ? Math.max(0, Math.round(this.uptime() - Number(u.ActiveEnterTimestampMonotonic) / 1e6)) : null,
        restarts: u ? Number(u.NRestarts) : null, memoryMb: memory > 0 && memory < 1e15 ? Math.round(memory / 1048576) : null }];
    });
  }

  async processes() {
    // The first reading of top is an average since the start. The second is now.
    const [top, ps, df, boxes] = await Promise.all([this.runner.run("top", ["-b", "-n", "2", "-d", "0.7"]), this.runner.run("ps", ["-e", "-o", "pid=,rss=,etimes=,unit=,comm="]),
      this.runner.run("df", ["-P", "-k", "/", "/srv", "/var/lib"]), this.containers()]);
    const table = top.stdout.toString().split(/\n(?=top - )/).at(-1)!.split("\n"), head = table.findIndex((l) => /^\s*PID\s/.test(l)), at = (table[head] ?? "").trim().split(/\s+/).indexOf("%CPU");
    const cpu = new Map(table.slice(head + 1).map((l) => l.trim().split(/\s+/)).map((c) => [Number(c[0]), Number(c[at]) || 0]));
    const processes = rows(ps.stdout.toString()).flatMap((l) => {
      const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(l);
      if (!m) return [];
      const box = /^docker-([0-9a-f]{64})\.scope$/.exec(m[4]), c = box && boxes.find((b) => b.id === box[1]);
      return [{ pid: Number(m[1]), name: plain(m[5]), owner: c ? c.service || c.name : m[4] === "-" ? null : m[4].replace(/\.service$/, ""), cpu: cpu.get(Number(m[1])) ?? 0, memoryMb: Math.round(Number(m[2]) / 1024), seconds: Number(m[3]) }];
    }).sort((a, b) => b.cpu - a.cpu || b.memoryMb - a.memoryMb);
    const seen = new Set<string>();
    const disks = rows(df.stdout.toString()).slice(1).map((l) => l.trim().split(/\s+/)).filter((c) => !seen.has(c[0]) && seen.add(c[0]))
      .map((c) => ({ place: c[5], usedPercent: parseInt(c[4]), freeGb: Math.round(Number(c[3]) / 104857.6) / 10 }));
    return { system: { uptime: Math.round(this.uptime()), load: loadavg().map((v) => Math.round(v * 100) / 100), processors: cpus().length, memoryMb: Math.round(totalmem() / 1048576), memoryFreeMb: Math.round(freemem() / 1048576), disks },
      count: processes.length, processes: processes.slice(0, 100) };
  }

  async logs(q: { service: string; lines: number; errors?: boolean }): Promise<string[]> {
    const p = part(q.service);
    if (!p) throw new Refused("There is no service with that name.");
    let out;
    if (p.container) {
      const c = (await this.containers()).find((b) => b.service === q.service);
      if (!c) throw new Refused(`The log of ${p.name} can’t be read now.`);
      out = await this.runner.run("docker", ["logs", "--timestamps", "--tail", String(q.lines), c.id]);
      // Docker sends what a program wrote as normal and as error output apart. The time in front puts them back in order.
      const all = [...rows(out.stdout.toString()), ...rows(out.stderr)].sort((a, b) => (a.slice(0, 30) < b.slice(0, 30) ? -1 : 1)).slice(-q.lines).map(plain);
      if (out.code === 0) return q.errors ? all.filter((l) => /"level":[56]0|error|fail|fatal/i.test(l)) : all;
    } else {
      out = await this.runner.run("journalctl", ["--no-pager", "-q", "-o", "short-iso", "-n", String(q.lines), ...(q.errors ? ["-p", "err"] : []), ...(p.log ?? ["-u", q.service + ".service"])], { timeoutMs: 12_000 });
      if (out.code === 0) return rows(out.stdout.toString()).map(plain);
    }
    throw new Refused(`The log of ${p.name} can’t be read now.`);
  }

  /** Asks for a restart and answers at once: the main application carries the answer to the person who asked. */
  async restart(id: string) {
    const p = part(id);
    if (!p || p.log) throw new Refused("There is no service with that name.");
    if (!p.restart) throw new Refused(`${p.name} can’t be restarted by itself, because the hotel would lose its network or its data. Restart the device instead.`);
    const before = (this.tries.get(id) ?? []).filter((t) => this.now() - t < hour);
    if (before.some((t) => this.now() - t < minute)) throw new Refused(`${p.name} was restarted less than a minute ago. Wait a moment.`);
    if (before.length >= 5) throw new Refused(`${p.name} was restarted five times in an hour. Read its log to find out why it needs that.`);
    const now = (await this.services()).find((s) => s.id === id);
    if (!now || now.state === "unknown") throw new Refused(`${p.name} can’t be restarted now.`);
    if (now.state === "off") throw new Refused(`${p.name} is off. It runs only when the hotel uses it.`);
    const box = p.container && (await this.containers()).find((b) => b.service === id);
    this.tries.set(id, [...before, this.now()]);
    this.note(`Restarted ${p.name} from the staff console`);
    void (box ? this.runner.run("docker", ["restart", "--time", "10", box.id], { timeoutMs: 60_000 }) : this.runner.run("systemctl", ["restart", "--no-block", id + ".service"]))
      .then((r) => { if (r.code !== 0) console.error(`device-status: ${id} didn't restart: ${r.stderr.slice(0, 300)}`); });
  }
}

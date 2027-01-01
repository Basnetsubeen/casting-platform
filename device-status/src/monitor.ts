import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { evaluate, type Heat, type Internet, type Pair, type Report, type Stopped, type Update } from "./health.js";
import { NAME, TARGETS } from "./internet.js";
import { LIGHTS, type State } from "./lights.js";
import { neighbours, type Neighbour } from "./lldp.js";
import { judge, sfp, type Module, type Reading, type Verdict } from "./ports.js";
import { text, type CommandRunner } from "./runner.js";
import { keep, kept } from "./kept.js";

/** Something the person asked for can't be done. The message is for them. */
export class Refused extends Error {}

type Plan = { portId: string; interfaceName: string; role: string; vlanIds: number[]; bond?: { with: string[] } };
type Joined = { ports: { portId: string; state: string }[] | null }[];
type Gateway = { joined?: Joined; base: string; pending: { id: string; deadline: number } | null; config: { ports: Plan[] } };
type Entry = { at: number; kind: "light" | "port" | "action"; text: string };
/** Ten minutes of internet checks. `ms` is the average answer time, null when nothing answered. */
type Bucket = { at: number; checks: number; failed: number; ms: number | null };
type Saved = { internet: Bucket[]; seen: Record<string, string>; history: Entry[]; pin: { salt: string; hash: string } | null; guesses: number; lockedUntil: number;
  /** Written every few minutes. After a restart it says when this device was last running, and whether it was told to stop. */
  alive: { boot: string; at: number; asked?: boolean } | null; stopped: Stopped | null };
type Port = Verdict & { id: string; role: string; speed: number; devices: number | null; mbpsIn: number | null; mbpsOut: number | null; neighbour: Neighbour | null; module: Module | null };
type Sample = Reading & { at: number; rx: number; tx: number };
export type Step = { name: string; ok: boolean; detail: string };

export interface Options {
  /** "/" on the appliance. Tests and demos use a folder with the same layout. */
  root: string; stateDir: string; now: () => number; runner: CommandRunner;
  gateway: (body?: unknown) => Promise<{ status: number; body: unknown }>;
  inspection: () => Promise<{ state: string; infected: number } | null>;
  pair: () => Promise<Pair | null>; update?: () => Promise<Update | null>;
  connect: (address: string) => Promise<number | null>; resolve: (name: string) => Promise<boolean>;
}

const WINDOW = 10 * 60_000, DAY = 24 * 3_600_000, LOCK = 15 * 60_000, ALIVE = 5 * 60_000;
const hash = (pin: string, salt: string) => scryptSync(pin, Buffer.from(salt, "hex"), 32);

export class Monitor {
  private saved: Saved = { internet: [], seen: {}, history: [], pin: null, guesses: 0, lockedUntil: 0, alive: null, stopped: null };
  private samples = new Map<string, Sample[]>();
  private modules = new Map<string, { at: number; found: Module | null }>();
  private ports: Port[] = [];
  private heat: Heat[] = [];
  private result: ReturnType<typeof evaluate> = { state: "starting", problems: [] };
  private internet: Internet = "unknown";
  private missed = 0;
  private internetAt = 0;
  private latency: number | null = null;
  private bucket: Bucket & { times: number[] } = { at: 0, checks: 0, failed: 0, ms: null, times: [] };
  private settled = false;
  private locatingUntil = 0;
  private leaving = false;
  private report: Report | null = null;
  private uptime = 0;
  private update: Update | null = null;
  private lastChange = "";
  private saving: Promise<unknown> = Promise.resolve();
  lightFitted = false;
  private watchdog = false;
  /** Done once it has read what it knew. A stop can come before that. */
  private met: Promise<void> = Promise.resolve();

  constructor(private readonly o: Options) {}

  private file(path: string) { return fs.readFile(join(this.o.root, path), "utf8").then((t) => t.trim(), () => ""); }
  private async json<T>(path: string): Promise<T | null> { try { return JSON.parse(await this.file(path)) as T; } catch { return null; } }
  /** Something staff did to this device, for its history. */
  note(text: string) { this.log("action", text); }
  private log(kind: Entry["kind"], line: string) { this.saved.history = [{ at: this.o.now(), kind, text: line }, ...this.saved.history].slice(0, 300); }

  async start() {
    this.met = this.meet();
    await this.met;
    await this.tick();
  }
  private async meet() {
    try { this.saved = { ...this.saved, ...(await kept(join(this.o.stateDir, "state.json"), (t) => JSON.parse(t) as object)) }; }
    catch { console.error("device-status: saved state was unreadable, starting a new one"); }
    await this.returned();
  }

  /** A restart nobody asked for is a power cut or a freeze. Staff should hear of it, not work it out from complaints. */
  private async returned() {
    const boot = await this.file("proc/sys/kernel/random/boot_id"), last = this.saved.alive, now = this.o.now();
    if (!boot) return;
    if (last && last.boot !== boot && !last.asked) {
      const up = (Number((await this.file("proc/uptime")).split(" ")[0]) || 0) * 1000, froze = !!(Number(await this.file("sys/class/watchdog/watchdog0/bootstatus")) & 32);
      this.saved.stopped = { back: Math.round(now - up), minutes: Math.max(1, Math.round((now - up - last.at) / 60_000)), froze };
      this.log("action", froze ? "Froze, and restarted by itself" : `Stopped without warning, and was off for up to ${this.saved.stopped.minutes} min. The power went, or it froze`);
    }
    this.saved.alive = { boot, at: now };
  }
  /** Someone asked this to stop. A power cut or a freeze never asks, so the next start on another boot was planned. */
  async goodbye() { await this.met; if (this.saved.alive) { this.saved.alive = { ...this.saved.alive, asked: true }; await this.save(); } }

  /** One at a time: a stop can come while a check is still being saved. */
  private save() {
    const job = this.saving.then(async () => {
      const next = JSON.stringify(this.saved);
      if (next === this.lastChange) return;
      await keep(join(this.o.stateDir, "state.json"), next);
      this.lastChange = next;
    });
    this.saving = job.catch(() => undefined);
    return job;
  }

  private async gatewayState(): Promise<Gateway> {
    const { status, body } = await this.o.gateway();
    if (status !== 200) throw Error("The gateway refused");
    return body as Gateway;
  }

  private async read(plan: Plan): Promise<Sample> {
    const at = "sys/class/net/" + plan.portId + "/";
    const [mac, carrier, speed, duplex, changes, rxErrors, txErrors, packets, rx, tx] = await Promise.all(
      ["address", "carrier", "speed", "duplex", "carrier_changes", "statistics/rx_errors", "statistics/tx_errors", "statistics/rx_packets", "statistics/rx_bytes", "statistics/tx_bytes"]
        .map((k) => this.file(at + k)));
    return { at: this.o.now(), id: plan.portId, role: plan.role, present: !!mac, carrier: carrier === "1", speed: Math.max(0, Number(speed) || 0), duplex,
      changes: Number(changes), errors: Number(rxErrors) + Number(txErrors), packets: Number(packets), rx: Number(rx), tx: Number(tx) };
  }

  /** How many devices were heard on each interface. Only the number is kept, never an address. */
  private async deviceCounts() {
    const counts = new Map<string, number>();
    const out = await this.o.runner.run("ip", ["-j", "-4", "neigh", "show"]);
    if (out.code !== 0) return null;
    for (const row of JSON.parse(text(out) || "[]") as { dev: string; state?: string[] }[])
      if (!row.state?.some((s) => s === "FAILED" || s === "INCOMPLETE")) counts.set(row.dev, (counts.get(row.dev) ?? 0) + 1);
    return counts;
  }

  private async module(id: string): Promise<Module | null> {
    const old = this.modules.get(id);
    if (old && this.o.now() - old.at < 5 * 60_000) return old.found;
    const out = await this.o.runner.run("ethtool", ["-m", id], { timeoutMs: 3000 });
    const found = out.code === 0 ? sfp(text(out)) : null;
    this.modules.set(id, { at: this.o.now(), found });
    return found;
  }

  private async readPorts(saved: Plan[], joined: Joined = []): Promise<Port[]> {
    const counts = await this.deviceCounts().catch(() => null);
    const whole = (p: Plan) => saved.find((v) => v.bond && (v === p || v.bond.with.includes(p.portId)));
    // A joined port is as important as the shared port it belongs to.
    const plans = saved.map((p) => ({ ...p, role: whole(p)?.role ?? p.role }));
    const ports = await Promise.all(plans.map(async (plan) => {
      const now = await this.read(plan);
      const before = (this.samples.get(plan.portId) ?? []).filter((s) => now.at - s.at <= WINDOW && s.role === now.role);
      this.samples.set(plan.portId, [...before, now]);
      if (now.carrier) this.saved.seen[plan.portId] = plan.role;
      const verdict = judge(now, before, this.saved.seen[plan.portId] === plan.role);
      const module = now.present ? await this.module(plan.portId) : null;
      if (module?.weak && verdict.light === "ok")
        Object.assign(verdict, { light: "attention", level: "attention", cause: "weak", text: "Weak light in the fibre cable", fix: "Clean or replace the fibre cable, then the module." });
      const last = before.at(-1), seconds = last ? (now.at - last.at) / 1000 : 0;
      const rate = (key: "rx" | "tx") => now.carrier && last && seconds > 0 && now[key] >= last[key] ? Math.round(((now[key] - last[key]) * 8) / seconds / 10_000) / 100 : null;
      const heard = now.carrier ? neighbours(await fs.readFile(join(this.o.root, "run/systemd/netif/lldp", await this.file(`sys/class/net/${plan.portId}/ifindex`))).catch(() => Buffer.alloc(0))) : [];
      return { id: plan.portId, role: plan.role, ...verdict, speed: now.carrier ? now.speed : 0,
        devices: counts && [plan.interfaceName, ...(plan.vlanIds ?? []).map((v) => "vlan" + v)].reduce((n, dev) => n + (counts.get(dev) ?? 0), 0),
        mbpsIn: rate("rx"), mbpsOut: rate("tx"), neighbour: heard[0] ?? null, module };
    }));
    return ports.map((port, i) => {
      const link = whole(saved[i]);
      if (!link) return port;
      const others = ports.filter((p) => p !== port && (p.id === link.portId || link.bond!.with.includes(p.id)) && p.light !== "lost" && p.light !== "off");
      if (port.light === "off") return others.length ? { ...port, light: "lost" as const, level: "attention" as const, cause: "lost" as const, text: "No cable yet in this joined port", fix: "Connect it to the same switch as the ports it is joined with." } : port;
      if (port.light === "lost" && others.length) return { ...port, level: "attention" as const, text: port.text + ". The joined port carries on" };
      if (port.light === "ok" && joined.some((l) => l.ports?.some((p) => p.portId === port.id && p.state === "not-joined")))
        return { ...port, light: "attention" as const, level: "attention" as const, text: "The switch hasn’t joined this port", fix: "Set up LACP on the switch, with the same ports in one group." };
      return port;
    });
  }

  private async readHeat(): Promise<Heat[]> {
    const names: Record<string, [string, number]> = { coretemp: ["Processor", 100], k10temp: ["Processor", 95], nvme: ["Storage", 85] };
    const hottest = new Map<string, Heat>();
    for (const dir of await fs.readdir(join(this.o.root, "sys/class/hwmon")).catch(() => [])) {
      const at = `sys/class/hwmon/${dir}/`, known = names[await this.file(at + "name")];
      if (!known) continue;
      for (const f of await fs.readdir(join(this.o.root, at)).catch(() => [])) {
        const n = /^temp(\d+)_input$/.exec(f)?.[1];
        if (!n) continue;
        const celsius = Math.round(Number(await this.file(at + f)) / 1000), limit = Math.round(Number(await this.file(`${at}temp${n}_crit`)) / 1000) || known[1];
        // A sensor that reads nonsense tells us nothing.
        if (!(celsius > 0 && celsius < 150)) continue;
        const old = hottest.get(known[0]);
        if (!old || celsius - limit > old.celsius - old.limit) hottest.set(known[0], { name: known[0], celsius, limit });
      }
    }
    return [...hottest.values()];
  }

  private async checkInternet() {
    if (this.o.now() - this.internetAt < 25_000 && this.internetAt) return;
    this.internetAt = this.o.now();
    const [times, names] = await Promise.all([Promise.all(TARGETS.map((t) => this.o.connect(t))), this.o.resolve(NAME)]);
    const answered = times.filter((t): t is number => t !== null);
    this.latency = answered.length ? Math.min(...answered) : null;
    const seen: Internet = !answered.length ? "down" : names ? "ok" : "names";
    this.count(seen === "ok");
    this.missed = seen === "ok" ? 0 : this.missed + 1;
    if (seen === "ok" || this.missed >= 2) this.internet = seen;
  }

  /** The last 24 hours. Only finished buckets are saved, so the disk isn't written on every check. */
  private day(): Bucket[] {
    const { times, ...now } = this.bucket;
    return [...this.saved.internet, ...(now.checks ? [now] : [])].filter((b) => b.at > this.o.now() - DAY);
  }
  private count(ok: boolean) {
    const at = Math.floor(this.o.now() / WINDOW) * WINDOW;
    if (this.bucket.at !== at) {
      this.saved.internet = this.day();
      this.bucket = { at, checks: 0, failed: 0, ms: null, times: [] };
    }
    const b = this.bucket;
    b.checks++;
    if (!ok) b.failed++;
    if (this.latency !== null) b.times.push(this.latency);
    if (b.times.length) b.ms = Math.round(b.times.reduce((n, t) => n + t, 0) / b.times.length);
  }

  async tick() {
    const [gateway, inspection, pair, report, uptime, heat, , update] = await Promise.all([
      this.gatewayState().catch(() => null), this.o.inspection().catch(() => null), this.o.pair().catch(() => null), this.json<Report>("var/lib/casting-monitor/status.json"),
      this.file("proc/uptime"), this.readHeat(), this.checkInternet(), this.o.update?.().catch(() => null)]);
    this.update = update ?? null;
    this.report = report?.services && typeof report.at === "number" ? report : null;
    this.uptime = Number(uptime.split(" ")[0]) || 0;
    this.heat = heat;
    const old = new Map(this.ports.map((p) => [p.id, p.text]));
    // port8 joins containers on this device to its networks. It has no socket, cable or light.
    if (gateway) this.ports = await this.readPorts(gateway.config.ports.filter((p) => p.portId !== "port8"), gateway.joined);
    for (const p of this.ports) if (old.has(p.id) ? old.get(p.id) !== p.text : p.level) this.log("port", `Port ${p.id.replace("port", "")}: ${p.text}`);
    const now = this.o.now();
    const input = { now, uptime: this.uptime, settled: this.settled, locating: now < this.locatingUntil, report: this.report, pendingChange: !!gateway?.pending, inspection, pair, update: this.update, stopped: this.saved.stopped,
      // Old port readings must not look current.
      ports: gateway ? this.ports : [], internet: gateway ? this.internet : "unknown" as const, heat };
    const before = this.result.state;
    this.result = evaluate(input);
    if (["healthy", "standby", "attention"].includes(this.result.state)) this.settled = true;
    if (before !== this.result.state) this.log("light", "Light: " + LIGHTS[this.result.state].label);
    if (this.saved.alive && now - this.saved.alive.at >= ALIVE) this.saved.alive = { ...this.saved.alive, at: now };
    this.watchdog = !!(await this.file("sys/class/watchdog/watchdog0/identity"));
    await this.save();
  }

  state(): State { if (this.leaving) return "starting"; return this.o.now() < this.locatingUntil ? "locate" : this.result.state; }
  history() { return this.saved.history; }
  status() {
    const state = this.state();
    return {
      light: { state, ...LIGHTS[state], fitted: this.lightFitted }, legend: Object.entries(LIGHTS).map(([id, l]) => ({ state: id, ...l })),
      problems: this.result.problems, ports: this.ports, internet: { state: this.internet, latencyMs: this.latency, checkedAt: this.internetAt || null, history: this.day() },
      heat: this.heat, uptimeSeconds: Math.round(this.uptime), release: this.report?.resources?.release ?? null,
      memoryFree: this.report?.resources?.memoryFree ?? null, diskFree: this.report?.resources?.diskFree ?? null,
      pinSet: !!this.saved.pin, stopped: this.saved.stopped, watchdog: this.watchdog, update: this.update, checkedAt: this.o.now(),
    };
  }

  async locate(minutes: number, portId?: string) {
    if (!portId) {
      this.locatingUntil = minutes ? this.o.now() + minutes * 60_000 : 0;
      if (minutes) this.log("action", "Find this device was used");
      await this.tick();
      return;
    }
    if (!this.ports.some((p) => p.id === portId)) throw new Refused("Choose a port on this device.");
    // The command blinks until it ends, so only an early exit is an answer.
    const early = await Promise.race([this.o.runner.run("ethtool", ["-p", portId, "30"], { timeoutMs: 35_000 }), new Promise<null>((r) => setTimeout(r, 700, null).unref())]);
    if (early && early.code !== 0) throw new Refused("This port’s own light can’t blink. Unplug the cable for a moment and watch which port changes here.");
  }

  /** Follows the path outwards and shows the first step that fails. */
  async test(): Promise<Step[]> {
    const wans = this.ports.filter((p) => p.role === "WAN");
    const out = await this.o.runner.run("ip", ["-j", "-4", "route", "show", "default"]);
    const routes = out.code === 0 ? (JSON.parse(text(out) || "[]") as { gateway?: string; dev?: string; nexthops?: { gateway?: string; dev?: string }[] }[]).flatMap((r) => [r, ...(r.nexthops ?? [])]) : [];
    // A PPPoE line has no router of its own to ask.
    const hop = routes.find((r) => r.gateway)?.gateway, dialled = !hop && routes.some((r) => r.dev?.startsWith("pppoe"));
    const [ping, times, names] = await Promise.all([hop ? this.o.runner.run("ping", ["-n", "-c", "2", "-i", "0.3", "-W", "1", hop]) : null,
      Promise.all(TARGETS.map((t) => this.o.connect(t))), this.o.resolve(NAME)]);
    const best = Math.min(...times.map((t) => t ?? Infinity));
    const cable = wans.some((p) => !["lost", "absent", "off"].includes(p.light));
    return [
      { name: "Cable", ok: cable, detail: wans.map((p) => `Port ${p.id.replace("port", "")}: ${p.text}`).join(". ") || "No port is set to internet" },
      { name: "Address from the provider", ok: !!hop || dialled, detail: hop || dialled ? "Received" : "None. Restart the provider’s modem." },
      ...(dialled ? [] : [{ name: "Provider’s modem", ok: ping?.code === 0, detail: !ping ? "Not tested" : ping.code === 0 ? "Answers" : "No answer. Some modems never answer this." }]),
      { name: "Internet", ok: best < Infinity, detail: best < Infinity ? `Answers in ${best} ms` : "No answer. Call the internet provider." },
      { name: "Website names", ok: names, detail: names ? "Work" : "Not found. Check the DNS servers." },
    ];
  }

  async setPin(pin: string | null) {
    if (pin !== null && !/^\d{6,12}$/.test(pin)) throw new Refused("Use 6 to 12 digits.");
    const salt = randomBytes(16).toString("hex");
    Object.assign(this.saved, { pin: pin === null ? null : { salt, hash: hash(pin, salt).toString("hex") }, guesses: 0, lockedUntil: 0 });
    this.log("action", pin === null ? "Console PIN removed" : "Console PIN changed");
    await this.save();
  }

  private async unlock(pin: string) {
    const { pin: stored, lockedUntil } = this.saved;
    if (!stored) throw new Refused("No PIN is set. Set one in the staff console under Device and ports.");
    if (this.o.now() < lockedUntil) throw new Refused("Too many wrong PINs. Try again in 15 minutes.");
    if (timingSafeEqual(hash(pin, stored.salt), Buffer.from(stored.hash, "hex"))) { this.saved.guesses = 0; return; }
    this.saved.guesses++;
    if (this.saved.guesses >= 5) { Object.assign(this.saved, { guesses: 0, lockedUntil: this.o.now() + LOCK }); this.log("action", "Console PIN locked after five wrong tries"); }
    await this.save();
    throw new Refused("Wrong PIN.");
  }

  private async change(body: Record<string, unknown>) {
    const { base } = await this.gatewayState();
    const { status, body: answer } = await this.o.gateway({ ...body, actor: "Console port", base });
    if (status !== 200) throw new Refused((answer as { message?: string }).message ?? "The gateway refused the change.");
    return answer as Gateway;
  }

  /** Back to factory ports. The gateway undoes it after two minutes unless someone keeps it. */
  async resetNetwork(pin: string) {
    await this.unlock(pin);
    const { pending } = await this.change({ action: "factory" });
    if (!pending) throw new Refused("The gateway didn’t start the change.");
    this.log("action", "Network ports set to factory settings");
    await this.tick();
    return { id: pending.id, deadline: pending.deadline };
  }
  async settleNetwork(pin: string, id: string, keep: boolean) {
    await this.unlock(pin);
    await this.change({ action: keep ? "confirm" : "revert", changeId: id });
    this.log("action", keep ? "Factory ports kept" : "Factory ports undone");
    await this.tick();
  }

  async restart(from: "console port" | "reset button" | "staff console" = "console port") {
    this.log("action", from === "reset button" ? "Restarted with the reset button" : "Restarted from the " + from);
    await this.save();
    const out = await this.o.runner.run("systemctl", ["reboot"]);
    if (out.code !== 0) throw new Refused("The device didn’t accept the restart.");
    this.leaving = true;
  }

  /** casting-factory-reset erases everything on the next start, before anything opens the files. */
  async factoryReset() {
    this.log("action", "Factory reset with the reset button");
    await this.save();
    const flag = join(this.o.stateDir, "factory-reset");
    await fs.writeFile(flag, "reset button\n", { mode: 0o600, flush: true });
    const out = await this.o.runner.run("systemctl", ["reboot"]);
    if (out.code !== 0) { await fs.rm(flag); throw new Refused("The device didn’t accept the restart."); }
    this.leaving = true;
  }
}

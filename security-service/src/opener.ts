import { createHash, createPrivateKey, randomBytes, X509Certificate } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { INNER_PORT, OPENED_MARK, OPENED_TABLE } from "./address.js";
import type { Network } from "./networks.js";
import type { Policy } from "./policy.js";
import type { CommandRunner } from "./runner.js";
import type { ToOpener } from "./tls/main.js";
import { accept, BadCertificate, makeAuthority, request } from "./tls/x509.js";
import { forget, keep } from "./kept.js";

const UNITS = ["security-tls.socket", "security-tls.service"];
const DAY = 86_400_000, KEEP = 7 * DAY, MAX_PROBLEMS = 200, MAX_LIVE = 20_000;
const report = z.object({
  client: z.ipv4(), port: z.number().int(), address: z.ipv4(), to: z.number().int(), host: z.string().max(253).nullable(), reason: z.string().max(80).nullable(), inner: z.string().max(30).nullable(),
  action: z.enum(["inspected", "bypassed", "refused", "bad_certificate", "unreachable"]),
});
export const openerState = z.object({
  /** "day network action" to a number. Which sites a device opened is never kept, only sites that failed. */
  counts: z.record(z.string(), z.number()).catch(() => ({})),
  problems: z.array(z.object({ host: z.string(), network: z.string(), action: z.string(), reason: z.string().nullable(), count: z.number(), last: z.number() })).catch(() => []),
}).prefault({ counts: {}, problems: [] });
type State = z.infer<typeof openerState>;

/** Runs the process that opens encrypted connections, holds its certificate and reads its reports. */
export class Opener {
  private link: ((line: string) => void) | null = null;
  private settings = "";
  private live = new Map<string, { address: string; host: string | null; port: number; to: number }>();
  private active = false;
  private startedAt = 0;
  constructor(private readonly runner: CommandRunner, private readonly dir: string, private readonly now: () => number) {}
  private file = (name: string) => path.join(this.dir, name);

  private async must(cmd: string, ...args: string[]) {
    const result = await this.runner.run(cmd, args, { timeoutMs: 30_000 });
    if (result.code !== 0) throw Error(`SSL inspection could not start: ${cmd} ${args[0]} failed`);
    return result.stdout.toString();
  }
  private put(name: string, content: string, mode: number) { return keep(this.file(name), content, mode); }

  async certificate(): Promise<{ pem: string; name: string; fingerprint: string; from: number; until: number; signedBy: string | null } | null> {
    const pem = await this.read("ca.pem");
    if (!pem) return null;
    const cert = new X509Certificate(pem), called = (name: string) => /^CN=(.*)$/m.exec(name)?.[1] ?? name.replace(/\n/g, ", ");
    return { pem, name: called(cert.subject), signedBy: cert.issuer === cert.subject ? null : called(cert.issuer), fingerprint: createHash("sha256").update(cert.raw).digest("hex").toUpperCase().replace(/..(?=.)/g, "$&:"), from: Date.parse(cert.validFrom), until: Date.parse(cert.validTo) };
  }
  private name = () => "Hotel network security " + randomBytes(2).toString("hex").toUpperCase();
  private read = (name: string) => fs.readFile(this.file(name), "utf8").catch(() => null);
  /** Devices that trusted the previous certificate must install this one. */
  async newCertificate() {
    const made = makeAuthority(this.name(), this.now());
    await forget(this.file("next.csr"));
    await this.put("next.key", made.key, 0o600);
    await this.use(made.cert);
  }
  asked = async () => !!(await this.read("next.csr"));
  /** For the hotel's own certificate server to sign. The key stays here, and the same request is given until it is answered. */
  async request() {
    const [csr, key] = await Promise.all([this.read("next.csr"), this.read("next.key")]);
    if (csr && key) return csr;
    const made = request(this.name());
    await this.put("next.key", made.key, 0o600);
    await this.put("next.csr", made.csr, 0o644);
    return made.csr;
  }
  async install(pem: string) {
    const [csr, key] = await Promise.all([this.read("next.csr"), this.read("next.key")]);
    if (!csr || !key) throw new BadCertificate("Make a request first, and sign that one.");
    await this.use(accept(pem, key, this.now()));
  }
  /** The certificate first. Its key follows here, or at the next start if the power goes between them. */
  private async use(cert: string) {
    await this.put("ca.pem", cert, 0o644);
    await this.settle();
    if (!this.active) return;
    await this.prepare();
    await this.must("systemctl", "restart", UNITS[1]);
  }

  private async settle() {
    const [cert, key] = await Promise.all([this.read("ca.pem"), this.read("next.key")]);
    if (!cert || !key || !new X509Certificate(cert).checkPrivateKey(createPrivateKey(key))) return;
    await this.put("ca.key", key, 0o600);
    await forget(this.file("next.csr"));
    await forget(this.file("next.key"));
  }

  private last: [Network[], Policy["tls"]] = [[], { networks: [], groups: [], sites: [], badCertificates: "block" }];
  /** What the opener needs, as one message. Returns whether it changed. */
  private async prepare() {
    const [networks, policy] = this.last;
    const [cert, key] = await Promise.all(["ca.pem", "ca.key"].map((f) => fs.readFile(this.file(f), "utf8")));
    const next = JSON.stringify({ settings: { authority: { cert, key }, networks: networks.flatMap((n, index) => (n.inner ? [{ subnet: n.subnet, index }] : [])),
      groups: policy.groups, sites: policy.sites, badCertificates: policy.badCertificates } } satisfies ToOpener) + "\n";
    const changed = next !== this.settings;
    this.settings = next;
    return changed;
  }

  /** Before the firewall sends it anything. */
  async start(networks: Network[], policy: Policy["tls"]) {
    await fs.mkdir(this.dir, { recursive: true });
    await this.settle();
    if (!(await this.certificate())) await this.newCertificate();
    this.last = [networks, policy];
    if (await this.prepare()) this.link?.(this.settings);
    if (!(await this.must("ip", "-4", "rule", "show", "priority", OPENED_TABLE)).trim())
      await this.must("ip", "-4", "rule", "add", "priority", OPENED_TABLE, "fwmark", `${OPENED_MARK}/${OPENED_MARK}`, "lookup", OPENED_TABLE);
    await this.must("ip", "-4", "route", "replace", "local", "default", "dev", "lo", "table", OPENED_TABLE);
    const up = (await this.runner.run("systemctl", ["is-active", "--quiet", ...UNITS])).code === 0;
    if (!up) {
      await this.runner.run("systemctl", ["reset-failed", ...UNITS]);
      await this.must("systemctl", "start", ...UNITS);
    }
    if (!this.active || !up) this.startedAt = this.now();
    this.active = true;
  }
  /** After the firewall has stopped sending it traffic. */
  async stop() {
    if (this.active || (await this.runner.run("systemctl", ["is-active", "--quiet", UNITS[0]])).code === 0) await this.must("systemctl", "stop", ...UNITS);
    this.active = false;
    this.live.clear();
    this.settings = "";
  }

  /** The opener has connected, or gone. It waits for its settings before it takes any connection. */
  connected(send: ((line: string) => void) | null) {
    this.link = send;
    if (this.settings) send?.(this.settings);
  }
  /** It connects within a second or two of starting. */
  get state(): "off" | "starting" | "running" | "down" { return !this.active ? "off" : this.link ? "running" : this.now() - this.startedAt < 20_000 ? "starting" : "down"; }

  /** One line from the opener, which reads hostile traffic, so it is checked like any outside input. */
  onReport(line: string, state: State, networkOf: (ip: string) => string | undefined) {
    let data; try { data = report.parse(JSON.parse(line)); } catch { return; }
    const { client, address, host, action, reason, inner, port, to } = data, network = networkOf(client), now = this.now();
    if (!network) return;
    if (inner) {
      if (this.live.size >= MAX_LIVE) this.live.delete(this.live.keys().next().value!);
      this.live.set(inner, { address, host, port, to });
    }
    const key = [Math.floor(now / DAY), network, action].join(" ");
    state.counts[key] = (state.counts[key] ?? 0) + 1;
    if (!host || action === "inspected" || (action === "bypassed" && reason !== "bad_certificate")) return;
    const known = state.problems.find((p) => p.host === host && p.network === network && p.action === action);
    if (known) Object.assign(known, { count: known.count + 1, last: now, reason });
    else state.problems.unshift({ host, network, action, reason, count: 1, last: now });
    state.problems = state.problems.filter((p) => now - p.last < KEEP).slice(0, MAX_PROBLEMS);
  }
  /** What the device really connected to, for a packet seen on the loopback interface. */
  origin(ip: string, port: number | undefined) { return this.live.get(ip + ":" + port) ?? null; }
  private say(message: ToOpener) { this.link?.(JSON.stringify(message) + "\n"); }
  /** Closes the connection a packet belongs to. The engine only drops packets, which would leave both ends waiting. */
  close(src: string, srcPort: number | undefined, dest: string, destPort: number | undefined) {
    if (destPort === INNER_PORT) this.say({ stop: `${src}:${srcPort}` });
    else if (srcPort === INNER_PORT) this.say({ stop: `${dest}:${destPort}` });
  }

  summary(state: State) {
    const today = Math.floor(this.now() / DAY), counts: Record<string, Record<string, number>> = {};
    for (const [key, count] of Object.entries(state.counts)) {
      const [day, network, action] = key.split(" ");
      if (Number(day) <= today - 7) delete state.counts[key];
      else (counts[network] ??= {})[action] = (counts[network][action] ?? 0) + count;
    }
    return { state: this.state, counts, problems: state.problems };
  }
}

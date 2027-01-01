import { promises as fs } from "node:fs";
import { isIPv4 } from "node:net";
import path from "node:path";
import { z } from "zod";
import { belongs, deviceOf, gatewayOf, INNER_PORT, innerNet, isPublic, plain } from "./address.js";
import { appRules, HELD_SID, listFiles, LIST_SID, LOOKUP_SID, SEEN_SID } from "./apps.js";
import { APP_IDS, CATALOG, WEB_IDS } from "./catalog.js";
import { DnsWatch } from "./dns-watch.js";
import { engineConfig, EVENTS_SOCKET_DEFAULT } from "./engine-config.js";
import { FILE_SID, FILE_TYPES, fileRules } from "./files.js";
import { PROGRAM_SID, programFiles, programRules, type Program } from "./programs.js";
import { Habits } from "./habits.js";
import { approvable, holdable, Holds, admission, newcomer, matches, type Ban, type Decided, type Decision, type Hold } from "./holds.js";
import { incidentsOf, stageOf, type Case } from "./incidents.js";
import { Lists } from "./lists.js";
import { engineSays, OWN_SID, ownRules, type Own } from "./own.js";
import { mayOpen, networksOf, type Network, type PortEntry } from "./networks.js";
import { Countries, countriesFile } from "./countries.js";
import { arpRuleset, nftRuleset, missingFleetRules } from "./nft.js";
import { Opener, openerState } from "./opener.js";
import { DEFAULT_POLICY, inspects, policySchema, standardSchema, withStandard, type Policy } from "./policy.js";
import { text, type CommandRunner } from "./runner.js";
import { locks, SafeSearch } from "./safesearch.js";
import { Traffic, trafficState } from "./traffic.js";
import { GROUPS } from "./tls/groups.js";
import { actionOf, CATEGORIES, RULE_FILES, signaturesOf, threatRules, type Signature } from "./threats.js";
import { keep, kept } from "./kept.js";

const ENGINE = "/opt/suricata/bin/suricata";
const UNIT = "security-engine.service";
const HOUR = 3_600_000, DAY = 24 * HOUR;
/** The engine reports every 10 seconds. Loading all rules takes well under a minute and a half. */
const REPORT_GAP = 35_000, START_LIMIT = 90_000;
/** ET Open has carried tens of thousands of rules for years. Far fewer means a broken download. */
const MIN_RULES = 5_000;
/** Not a signature: a device called an address nothing uses. Outside the engine's own numbers. */
export const DECOY_SID = 1_000_001, FLOOD_SID = 1_000_002, RANDOM_SID = 1_000_003, TUNNEL_SID = 1_000_004, LISTED_SID = 1_000_005, CLAIM_SID = 1_000_010, GIVER_SID = 1_000_011, ROUTER_SID = 1_000_016, STOPPED_SID = 1_000_017, KNOWN_SID = 1_000_018;
/** What the hotel's own system tells us about a device that attacks it. */
export const TOLD = {
  probe: { sid: 1_000_012, title: "Searched the hotel system for weak spots", severity: "Major", tactic: "Discovery", technique: "T1595" },
  staff: { sid: 1_000_013, title: "Kept trying to open staff controls", severity: "Major", tactic: "Credential access", technique: "T1110" },
  codes: { sid: 1_000_014, title: "Guessed the casting codes of several rooms", severity: "Major", tactic: "Credential access", technique: "T1110" },
  feed: { sid: 1_000_015, title: "Sent its own picture on a TV channel", severity: "Critical", tactic: "Impact", technique: "T1491" },
} as const;
const KEEP_EVENTS = 7 * DAY, MAX_EVENTS = 500;

export interface Threat {
  id: number; at: number; last: number; count: number; sid: number; title: string; category: string; severity: string;
  highConfidence?: boolean;
  blocked: boolean; outgoing: boolean; network: string; device: { ip: string; mac: string | null }; remote: string; port: number | null;
  /** The website, known only where SSL inspection is on. */
  host?: string | null;
  /** Where it fits in an attack, from MITRE ATT&CK, when the signature says. */
  tactic?: string; technique?: string;
}
const label = z.array(z.string().max(100)).optional();
const MAX_PROGRAMS = 1_000, KEEP_PROGRAMS = 90 * DAY;
const address = z.union([z.ipv4(), z.ipv6()]);
const alertEvent = z.object({
  direction: z.string().max(20).optional(), src_ip: address, src_port: z.number().int().optional(), dest_ip: address, dest_port: z.number().int().optional(), proto: z.string().max(12).optional(),
  alert: z.object({
    action: z.string(), signature_id: z.number().int(), signature: z.string().max(300), category: z.string().max(200),
    metadata: z.object({ app: label, net: label, seen: label, file: label, lookup: label, list: label, signature_severity: label, confidence: label, mitre_tactic_name: label, mitre_technique_id: label }).optional(),
  }),
  dns: z.object({ queries: z.array(z.object({ rrname: z.string().max(300) })).optional() }).optional().catch(undefined),
  tls: z.object({ sni: z.string().max(300).optional() }).optional().catch(undefined), http: z.object({ hostname: z.string().max(300).optional() }).optional().catch(undefined),
  // Only files that arrived whole have a fingerprint worth keeping.
  files: z.array(z.object({ filename: z.string().default("").transform((f) => f.split(/[?;]/)[0].split(/[\\/]/).at(-1)!.slice(0, 120)), sha256: z.string().regex(/^[0-9a-f]{64}$/), size: z.number().int().min(0), state: z.literal("CLOSED"), gaps: z.literal(false) }).nullable().catch(null)).optional().catch(undefined),
});
const dropEvent = alertEvent.omit({ alert: true, dns: true, tls: true, http: true, files: true });
const statsEvent = z.object({ stats: z.object({
  decoder: z.object({ pkts: z.number(), bytes: z.number() }),
  ips: z.object({ blocked: z.number() }).optional(),
  detect: z.object({ engines: z.array(z.object({ last_reload: z.string(), rules_loaded: z.number(), rules_failed: z.number() })) }).optional(),
}) });
const saved = z.object({
  policy: policySchema.catch(DEFAULT_POLICY),
  standard: standardSchema.catch(standardSchema.parse({})).default(standardSchema.parse({})),
  threats: z.array(z.custom<Threat>()).catch(() => []),
  apps: z.record(z.string(), z.number()).catch(() => ({})),
  // Holds from before reviews existed carry less.
  isolated: z.array(z.custom<Hold>()).catch(() => []).transform((l) => l.map((d) => ({ ...d, at: d.at ?? (d.until ?? 0) - HOUR, network: d.network ?? null, signal: d.signal ?? (d.by === "staff" ? "staff" as const : "malware" as const), cause: d.cause ?? d.reason }))),
  // Old MAC-only entries have no evidence of which network was authorised.
  // Do not expand them into grants for every protected interface.
  admitted: z.array(admission).catch(() => []).default([]),
  waiting: z.array(newcomer).catch(() => []).default([]),
  banned: z.array(z.custom<Ban>()).catch(() => []).default([]),
  cleared: z.record(z.string(), z.number()).catch(() => ({})).default({}),
  automatic: z.array(z.object({at:z.number(), cause:z.string()})).optional().catch(undefined),
  decided: z.array(z.custom<Decided>()).catch(() => []).default([]),
  /** Connections stopped by country, by day. */
  countries: z.record(z.string(), z.object({ in: z.number(), out: z.number() })).catch(() => ({})).default({}),
  /** What the firewall stopped by itself, by day: from a listed address, in a flood, or in a broken packet. */
  counts: z.record(z.string(), z.record(z.string(), z.number())).catch(() => ({})).default({}),
  /** Names that received data hidden in lookups, blocked for a day. */
  held: z.array(z.object({ name: z.string(), until: z.number() })).catch(() => []).default([]),
  /** Incidents staff have closed, by the number of their first event. */
  cases: z.record(z.string(), z.custom<Case>()).catch(() => ({})).default({}),
  programs: z.array(z.custom<Program>()).catch(() => []).default([]),
  tls: openerState,
  traffic: trafficState,
  rules: z.object({ count: z.number(), blocking: z.number().default(0), updated: z.number().nullable(), error: z.string().nullable() }).catch(() => ({ count: 0, blocking: 0, updated: null, error: null })),
});

export class NotFound extends Error {}
export class Invalid extends Error {}

export class Inspector {
  private state = saved.parse({});
  private networks: Network[] = [];
  private wans: string[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private error: string | null = null;
  private stats: { at: number; packets: number; bytes: number; blocked: number; loaded: number; failed: number; version: string; mbps: number | null } | null = null;
  // A lower bound from the validated threat policy. The engine also loads
  // helper and application signatures, so a total cannot prove exact parity.
  private minimumRules = 0;
  private shortReports = 0;
  private startedAt = 0;
  private active = false;
  /** Set while the engine loads changed rules: when it was asked, and the rules it had. */
  private missedReload: { from: string; retried: boolean; shortfall?: boolean } | null = null;
  private reload: { at: number; from: string } | null = null;
  private lastTry = 0;
  private revived = 0;
  private readonly holds = new Holds(() => this.state, () => this.opts.now());
  private readonly queues: number;
  readonly opener: Opener;
  private readonly flows: Traffic;
  private readonly habits: Habits;
  private measuring = false;
  private unfollow: (() => void) | null = null;
  readonly countries: Countries;
  readonly lists: Lists;
  private readonly lookups: DnsWatch;
  readonly safeSearch: SafeSearch;
  private known: { at: number; list: Signature[] } | null = null;

  constructor(private readonly runner: CommandRunner, private readonly readPorts: () => Promise<PortEntry[]>, private readonly opts: {
    stateDir: string; now: () => number; download: () => Promise<Buffer>; cpus: number; socket?: string;
    /** Follows connections as they end, one line each. Returns how to stop. */
    follow?: (line: (text: string) => void) => () => void;
    registry?: () => Promise<AsyncIterable<string>>; leastBlocks?: number;
    resolve?: (name: string) => Promise<string[]>;
    /** Where portal-service's DNS looks for names to lock. */
    namesDir?: string;
    /** Hardware addresses of this device. In a loop of cables its own answers come back in. */
    own?: () => string[];
    /** Each interface's IPv6 networks now. */
    six?: () => Record<string, string[]>;
    /** Fetches one of the hotel's lists. */
    list?: (url: string) => Promise<string>;
    /** Whether a firewall policy has traffic between hotel networks inspected. */
    between?: () => Promise<boolean>;
  }) {

    this.opener = new Opener(runner, path.join(opts.stateDir, "tls"), opts.now);
    this.countries = new Countries(countriesFile(opts.stateDir), opts.now, opts.registry ?? (async () => { throw Error("no address is set for it"); }), opts.leastBlocks);
    this.lists = new Lists(path.join(opts.stateDir, "lists"), opts.now, opts.list ?? (async () => { throw Error("lists can’t be downloaded here"); }));
    this.lookups = new DnsWatch(opts.now);
    // systemd waits until dnsmasq has started. A signal sent while it starts would end it, and guests would get no addresses.
    this.safeSearch = new SafeSearch(opts.namesDir ?? path.join(opts.stateDir, "names"), opts.resolve ?? (async () => []), () => this.runner.run("systemctl", ["try-reload-or-restart", "dnsmasq"]));
    this.flows = new Traffic(runner, opts.now, (ip) => this.countries.of(ip), (ip) => this.sixes.get(ip) ?? ip);
    this.habits = new Habits(opts.now);
    this.queues = Math.min(8, Math.max(1, Math.floor(opts.cpus / 2)));
  }

  private file = (...parts: string[]) => path.join(this.opts.stateDir, ...parts);
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work);
    this.queue = next.catch(() => undefined);
    return next;
  }
  /** Resolves when queued work has finished. */
  async idle() { await this.queue; }

  async start() {
    await fs.mkdir(this.file("engine"), { recursive: true });
    await fs.mkdir(this.file("check"), { recursive: true });
    try { this.state = (await kept(this.file("state.json"), (t) => saved.parse(JSON.parse(t)))) ?? saved.parse({}); } catch { console.error("Saved security state could not be read. Starting with inspection off."); }
    this.habits.load(await kept(this.file("habits.json"), (t) => JSON.parse(t) as unknown).then((found) => found ?? {}, () => ({})));
    await this.countries.start();
    await this.lists.start(this.state.policy.lists);
    await this.serial(() => this.apply());
  }

  private saving: Promise<void> = Promise.resolve();
  /** One write at a time, so two saves can't share the temporary file. */
  private save() {
    const next = this.saving.catch(() => undefined).then(() => this.write("state.json", JSON.stringify(this.state), 0o600));
    this.saving = next;
    return next;
  }
  private write(name: string, content: string, mode = 0o644) { return keep(this.file(name), content, mode); }
  private async must(cmd: string, args: string[], timeoutMs = 10_000) {
    const result = await this.runner.run(cmd, args, { timeoutMs });
    if (result.code !== 0) throw Error(`${path.basename(cmd)} failed: ${(result.stderr || text(result)).split("\n").find((l) => /error|E:/i.test(l))?.slice(0, 300) ?? "no reason given"}`);
    return result;
  }

  /** What is enforced: the hotel's own policy plus head office's rules. `state.policy` is what the hotel saved. */
  private get policy() { return withStandard(this.state.policy, this.state.standard, this.networks); }
  private get on() { return inspects(this.policy, this.networks.map((n) => n.id)); }

  /** The gateway's networks now, with a place on the loopback interface for those whose connections are opened. */
  private async plan() {
    const { networks, wans } = networksOf(await this.readPorts()), live = this.opts.six?.() ?? {};
    for (const n of networks) {
      // While the line is down there are none. The old ones stay, so the engine isn't restarted for nothing.
      const six = live[n.id]?.length ? live[n.id] : this.networks.find((o) => o.id === n.id)?.six;
      if (six) n.six = six;
    }
    return { between: await this.opts.between?.() ?? false, wans, networks: networks.map((n, i) => (mayOpen(n) && this.policy.tls.networks.includes(n.id) ? { ...n, inner: innerNet(i) } : n)) };
  }

  /** Makes the engine and the firewall match the policy. Runs inside serial(). */
  private async apply() {
    try {
      ({ networks: this.networks, wans: this.wans, between: this.between } = await this.plan());
      await this.placeDecoys();
      await this.safeSearch.apply(this.networks.some((n) => n.role === "HOTSPOT") ? this.policy.safeSearch : { search: false, youtube: "off" });
      const opens = this.networks.some((n) => n.inner);
      if (!this.on) {
        await this.firewall();
        if (this.active || await this.engineUp())
          await this.must("systemctl", ["stop", UNIT], 60_000);
        this.active = false;
        this.minimumRules = this.shortReports = 0;
        this.stats = this.reload = this.missedReload = null;
      } else {
        await this.engine();
        if (opens) await this.opener.start(this.networks, this.policy.tls);
        await this.firewall();
      }
      if (!opens) await this.opener.stop();
      if (this.policy.traffic !== this.measuring) {
        this.unfollow?.();
        this.unfollow = this.policy.traffic ? this.opts.follow?.((line) => this.flows.ended(line, this.state.traffic, this.networks)) ?? null : null;
        if (this.policy.traffic) await this.flows.start(); else this.flows.reset();
        this.measuring = this.policy.traffic;
      }
      this.flows.learning = this.policy.habits;
      this.error = null;
    } catch (error) {
      this.error = (error as Error).message + ". The last working settings were kept.";
      console.error(this.error);
    }
  }

  private async engineUp() { return (await this.runner.run("systemctl", ["is-active", "--quiet", UNIT])).code === 0; }

  private async engine() {
    const { policy } = this;
    const live = this.file("engine"), check = this.file("check");
    const threats = policy.threats === "off" ? "" : await this.buildThreats(policy.threats);
    const lists = Object.fromEntries(policy.lists.map((l) => [l.id, this.lists.of(l)])), held = this.state.held.map((h) => h.name).sort(), programs = this.blockedPrograms();
    // The rules name these tables, so a changed table is always a changed rule file too.
    const tables = { ...listFiles(policy, held, lists), ...programFiles(policy, this.networks, programs) };
    for (const [name, content] of Object.entries(tables))
      for (const dir of [check, live]) if ((await fs.readFile(path.join(dir, name), "utf8").catch(() => null)) !== content) await fs.writeFile(path.join(dir, name), content);
    const next = {
      "suricata.yaml": engineConfig(this.networks, policy, live, this.opts.socket ?? EVENTS_SOCKET_DEFAULT, this.between),
      "apps.rules": appRules(policy, this.networks, lists, held),
      "threats.rules": threats,
      "files.rules": fileRules(policy, this.networks) + programRules(policy, this.networks, programs),
      "own.rules": ownRules(policy.own),
      env: `QUEUES=0:${this.queues - 1}\n`,
    };
    const changed: string[] = [];
    for (const [name, content] of Object.entries(next))
      if ((await fs.readFile(path.join(live, name), "utf8").catch(() => null)) !== content) changed.push(name);
    for (const name of changed) await fs.writeFile(path.join(check, name), next[name as keyof typeof next]);
    // The engine tests each changed file itself before anything live is replaced.
    const config = path.join(changed.includes("suricata.yaml") ? check : live, "suricata.yaml");
    const rules = ["apps.rules", "threats.rules", "files.rules", "own.rules"].filter((name) => changed.includes(name));
    for (const name of rules.length || !changed.length ? rules : ["apps.rules"])
      await this.must(ENGINE, ["-T", "-c", config, "-S", path.join(changed.includes(name) ? check : live, name)], 120_000);
    for (const name of changed) await fs.rename(path.join(check, name), path.join(live, name));
    this.minimumRules = threats ? this.state.rules.count : 0;
    this.shortReports = 0;
    // After a restart of this service a healthy engine keeps running and reconnects by itself.
    const running = await this.engineUp();
    if (running && !this.active) this.startedAt = this.opts.now();
    this.active = true;
    if (!running || changed.includes("suricata.yaml") || changed.includes("env")) {
      this.stats = this.reload = this.missedReload = null;
      this.startedAt = this.opts.now();
      // systemd counts these restarts as crashes and would refuse the sixth within five minutes.
      await this.runner.run("systemctl", ["reset-failed", UNIT]);
      await this.must("systemctl", ["restart", UNIT], 120_000);
      this.startedAt = this.opts.now();
    } else if (rules.length) {
      // The engine answers at once and loads in the background. Its reports say which rules it uses.
      this.missedReload = null;
      this.reload = { at: this.opts.now(), from: this.stats?.version ?? "" };
      await this.must("systemctl", ["reload", UNIT], 30_000);
    }
    // No rule names these any more, except perhaps the ones the engine is still loading. A long list would otherwise leave megabytes behind each time it changes.
    for (const dir of [check, live]) for (const name of await fs.readdir(dir)) if (/\.(?:lst|sha256)$/.test(name) && !(name in tables) && !this.tables.includes(name)) await fs.rm(path.join(dir, name), { force: true });
    this.tables = Object.keys(tables);
  }

  /** The tables of the last change. */
  private tables: string[] = [];

  private doors() {
    const chosen = this.policy.approve;
    return this.networks.filter(n => approvable(n) && chosen.includes(n.id));
  }

  private async firewall() {
    // Loading the table again empties its counters and what the decoys saw.
    await this.collect();
    const now = this.opts.now();
    const changed = this.holds.reconcile(this.doors());
    if (this.holds.expire() || changed) await this.save();
    const applying = this.enforce || this.state.isolated.some(h => h.by === "automatic");
    this.applyingHolds = applying;
    this.enforce = false;
    try {
      const left = (until: number) => Math.max(1, Math.ceil((until - now) / 1000));
      await this.write("security.nft", nftRuleset({
        firewall: this.state.standard.firewall,
        networks: this.networks, wans: this.wans, queues: this.queues, policy: this.policy, blocked: this.countries.blocks(this.policy.countries),
        listed: { block: this.listed("block"), watch: this.listed("watch") },
        isolated: this.state.isolated.map((d) => ({ mac: d.mac, seconds: d.until === null ? null : left(d.until) })),
        admitted: this.state.admitted.map(d => ({network:d.network, mac:d.mac, seconds:d.until === null ? null : left(d.until)})),
        banned: this.state.banned.filter((b) => b.until > now).map((b) => ({ ip: b.ip, seconds: left(b.until) })),
      }));
      await this.must("nft", ["-f", this.file("security.nft")]);
      this.retryAfter = 0;
    } catch (error) {
      if (applying || this.enforce) {
        this.enforce = true;
        this.retryAfter = now + 30_000;
        await this.save();
      }
      throw error;
    } finally {
      this.applyingHolds = false;
    }
    await this.write("arp.nft", arpRuleset(this.networks, this.policy));
    const arp = await this.runner.run("nft", ["-f", this.file("arp.nft")]);
    if (arp.code !== 0) console.error("Claims to the gateway's address can't be watched: " + arp.stderr.slice(0, 200));
  }

  private listed = (action: "block" | "watch") => [...new Set(this.policy.lists.filter((l) => l.action === action).flatMap((l) => this.lists.of(l).addresses))];

  /** Gives the gateway each decoy's address, and takes back those no longer wanted. */
  private async placeDecoys() {
    const wanted = this.networks.flatMap((n) => (this.policy.decoys[n.id] ? [{ dev: n.id, ip: this.policy.decoys[n.id] }] : []));
    const stale = this.decoys.filter((d) => !wanted.some((w) => w.dev === d.dev && w.ip === d.ip));
    for (const d of stale) await this.runner.run("ip", ["addr", "del", d.ip + "/32", "dev", d.dev]);
    for (const d of wanted) await this.must("ip", ["addr", "replace", d.ip + "/32", "dev", d.dev]);
    this.decoys = wanted;
  }
  private decoys: { dev: string; ip: string }[] = [];
  private between = false;

  /** What the firewall counted by itself since the last look. */
  private async collect() {
    const { policy } = this, read = async (...args: string[]) => {
      const r = await this.runner.run("nft", ["-j", ...args]);
      try { return r.code === 0 ? (JSON.parse(text(r)) as { nftables: Record<string, never>[] }).nftables : []; } catch { return []; }
    };
    if (policy.countries.length || policy.lists.length || policy.flood.mode !== "off") {
      const day = String(Math.floor(this.opts.now() / DAY)), at = (this.state.countries[day] ??= { in: 0, out: 0 }), counts = (this.state.counts[day] ??= {});
      for (const row of await read("reset", "counters", "table", "inet", "hotelgw_security")) {
        const c = z.object({ name: z.enum(["country_in", "country_out"]), packets: z.number() }).safeParse(row.counter).data;
        if (c) at[c.name === "country_in" ? "in" : "out"] += c.packets;
        const own = z.object({ name: z.enum(["listed_in", "flood_in", "odd_packets"]), packets: z.number() }).safeParse(row.counter).data;
        if (own?.packets) counts[own.name] = (counts[own.name] ?? 0) + own.packets;
      }
      for (const old of Object.keys(this.state.counts)) if (Number(old) <= Number(day) - 7) delete this.state.counts[old];
      for (const old of Object.keys(this.state.countries)) if (Number(old) <= Number(day) - 7) delete this.state.countries[old];
    }
    if (policy.lists.length) {
      const rows = z.array(z.object({ elem: z.object({ val: z.object({ concat: z.tuple([z.string(), z.ipv4(), z.ipv4(), z.union([z.number(), z.string()])]) }) }) }));
      const elems = (await read("list", "set", "inet", "hotelgw_security", "listed_hits")).flatMap((row) => rows.safeParse((row.set as { elem?: unknown } | undefined)?.elem).data ?? []);
      if (elems.length) await this.runner.run("nft", ["flush", "set", "inet", "hotelgw_security", "listed_hits"]);
      for (const { elem: { val: { concat: [mac, ip, remote, port] } } } of elems) {
        const list = policy.lists.find((l) => l.id === this.lists.named(policy.lists, remote));
        if (list) this.record({ sid: LISTED_SID, title: `Contacted an address on “${list.name}”`, category: "List", severity: "Major", blocked: list.action === "block", outgoing: true, device: { ip, mac }, remote, port: Number(port) || null });
      }
    }
    if (policy.flood.mode !== "off") {
      const rows = z.array(z.object({ elem: z.object({ val: z.object({ concat: z.tuple([z.string(), z.ipv4()]) }) }) }));
      const elems = (await read("list", "set", "inet", "hotelgw_security", "flood_hits")).flatMap((row) => rows.safeParse((row.set as { elem?: unknown } | undefined)?.elem).data ?? []);
      if (elems.length) await this.runner.run("nft", ["flush", "set", "inet", "hotelgw_security", "flood_hits"]);
      for (const { elem: { val: { concat: [mac, ip] } } } of elems)
        this.record({ sid: FLOOD_SID, title: "Opened too many connections at once", category: "Flood", severity: "Major", blocked: policy.flood.mode === "block", outgoing: true, device: { ip, mac }, remote: "Many addresses", port: null });
    }
    if (policy.lists.length || policy.flood.mode !== "off") {
      const rows = z.array(z.object({ elem: z.object({ val: z.object({ concat: z.tuple([z.string(), z.string()]).rest(z.union([z.string(), z.number()])) }) }) }));
      const take = async (set: string) => {
        const elems = (await read("list", "set", "inet", "hotelgw_security", set)).flatMap((row) => rows.safeParse((row.set as { elem?: unknown } | undefined)?.elem).data ?? []);
        if (elems.length) await this.runner.run("nft", ["flush", "set", "inet", "hotelgw_security", set]);
        return elems.map((e) => e.elem.val.concat);
      };
      const hits = policy.lists.length ? await take("listed_six") : [], floods = policy.flood.mode !== "off" ? await take("flood_six") : [], near = hits.length || floods.length ? await this.neighbours() : [];
      const ipOf = (mac: string) => near.find((n) => n.lladdr?.toLowerCase() === mac)?.dst;
      for (const [id, mac, remote, port] of hits) {
        const ip = ipOf(mac), list = policy.lists.find((l) => l.id === this.lists.named(policy.lists, String(remote)));
        if (ip && list) this.record({ sid: LISTED_SID, title: `Contacted an address on “${list.name}”`, category: "List", severity: "Major", blocked: list.action === "block", outgoing: true, device: { ip, mac }, remote: String(remote), port: Number(port) || null }, 1, id);
      }
      for (const [id, mac] of floods) {
        const ip = ipOf(mac);
        if (ip) this.record({ sid: FLOOD_SID, title: "Opened too many connections at once", category: "Flood", severity: "Major", blocked: policy.flood.mode === "block", outgoing: true, device: { ip, mac }, remote: "Many addresses", port: null }, 1, id);
      }
    }
    if (policy.autoIsolate || policy.threats !== "off") await this.impostors(read);
    if (policy.approve.length) {
      const rows = z.array(z.object({ elem: z.object({ val: z.object({ concat: z.tuple([z.string(), z.string()]) }) }) }));
      const elems = (await read("list", "set", "inet", "hotelgw_security", "newcomers")).flatMap((row) => rows.safeParse((row.set as { elem?: unknown } | undefined)?.elem).data ?? []);
      if (elems.length) {
        await this.runner.run("nft", ["flush", "set", "inet", "hotelgw_security", "newcomers"]);
        const near = await this.neighbours();
        const doors = this.doors();
        this.holds.knocked(elems.flatMap(({ elem: { val: { concat: [network, mac] } } }) => {
          const net = doors.find(d => d.id === network);
          if (!net || !/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(mac)) return [];
          const ip = near.find(n => n.dev === network && belongs(n.dst, net) && n.lladdr?.toLowerCase() === mac)?.dst ?? null;
          return [{net, mac, ip}];
        }));
      }
    }
    if (!this.decoys.length) return;
    const hits = z.array(z.object({ elem: z.object({ val: z.object({ concat: z.tuple([z.string(), z.ipv4(), z.ipv4(), z.union([z.number(), z.string()])]) }) }) }));
    const seen = new Map<string, { mac: string; ip: string; decoy: string; ports: number[] }>();
    for (const row of await read("list", "set", "inet", "hotelgw_security", "decoy_hits"))
      for (const { elem } of hits.safeParse((row.set as { elem?: unknown } | undefined)?.elem).data ?? []) {
        const [mac, ip, decoy, port] = elem.val.concat, key = mac + ip + decoy;
        if (!seen.has(key)) seen.set(key, { mac, ip, decoy, ports: [] });
        seen.get(key)!.ports.push(Number(port));
      }
    if (!seen.size) return;
    await this.runner.run("nft", ["flush", "set", "inet", "hotelgw_security", "decoy_hits"]);
    for (const { mac, ip, decoy, ports } of seen.values()) await this.touched(mac, ip, decoy, ports);
  }
  /** Adds one event, or counts it with the same one from the last ten minutes. */
  private record(t: Omit<Threat, "id" | "at" | "last" | "count" | "network">, count = 1, on?: string) {
    const now = this.opts.now(), network = this.networks.find((n) => (on ? n.id === on : belongs(t.device.ip, n)));
    if (!network || this.state.policy.ignored.includes(t.sid)) return false;
    const same = this.state.threats.find((o) => o.sid === t.sid && o.title === t.title && o.blocked === t.blocked && (t.device.mac ? o.device.mac === t.device.mac : o.device.ip === t.device.ip) && now - o.last < 10 * 60_000);
    if (same) { same.count += count; same.last = now; }
    else this.state.threats = [{ id: now * 1000 + (this.state.threats.length % 1000), at: now, last: now, count, network: network.id, ...t }, ...this.state.threats.filter((o) => now - o.last < KEEP_EVENTS)].slice(0, MAX_EVENTS);
    if (t.outgoing && t.device.mac) this.weigh(t.device.mac, network);
    return true;
  }
  /** Several stages of an attack from one device say more than any single sign. */
  private weigh(mac: string, network: Network) {
    if (!this.policy.autoIsolate || this.holds.held(mac) || !holdable(network)) return;
    const now = this.opts.now(), since = this.state.cleared[mac] ?? 0;
    const events = this.state.threats.filter(t => t.device.mac === mac && t.network === network.id &&
      t.last > since && t.last <= now && now - t.last < DAY && !this.policy.ignored.includes(t.sid));
    const story = incidentsOf(events, this.state.cases)[0];
    // A short, high-confidence outbound sequence can warrant action before
    // the broader three-stage threshold. Respect report-only policies.
    if (story?.state === "open" && this.policy.threats === "block") {
      const recent = events.filter(t => t.outgoing && !t.blocked && t.highConfidence &&
        ["Major","Critical"].includes(t.severity) && now - t.last < 10 * 60_000);
      const late = recent.find(t => ["Exfiltration","Impact"].includes(stageOf(t)) && t.severity === "Critical");
      const prior = late && recent.find(t => t.sid !== late.sid && t.last < late.last &&
        t.device.ip === late.device.ip && stageOf(t) === "Command and control");
      if (late && prior) {
        this.cut(mac, late.device.ip, network, "Command and control followed by " + stageOf(late).toLowerCase(),
          "incident", "sequence:" + prior.sid + "/" + late.sid);
        return;
      }
    }
    if (story && story.state === "open" && story.score >= 90 && story.stages.length >= 3 && story.advice === "infected")
      this.cut(mac, story.device.ip, network, "Went through several stages of an attack", "incident", "incident:" + mac);
  }
  /** Cuts a device off if the hotel wants that. The firewall follows in the same round. */
  private cut(mac: string, ip: string | null, network: Network | undefined, reason: string, signal: Hold["signal"], cause: string) {
    if (this.holds.hold(this.policy, network, { mac, ip, reason, signal, cause })) this.enforce = true;
  }
  private enforce = false;
  private applyingHolds = false;
  private retryAfter = 0;
  /** Puts new holds into the firewall at once, outside the usual round. */
  private async act() {
    if (!this.enforce || this.retryAfter) return;
    await this.serial(async () => {
      if (!this.enforce || this.retryAfter) return;
      await this.firewall();
      await this.save();
    });
  }

  /** Devices that gave out addresses, or answered for the gateway's own. Both put themselves between the hotel and the internet. */
  private async impostors(read: (...args: string[]) => Promise<Record<string, never>[]>) {
    const rows = z.array(z.object({ elem: z.object({ val: z.object({ concat: z.array(z.string()).min(2).max(3) }) }) }));
    const seen = async (family: string, table: string, set: string) => {
      const elems = (await read("list", "set", family, table, set)).flatMap((row) => rows.safeParse((row.set as { elem?: unknown } | undefined)?.elem).data ?? []);
      if (elems.length) await this.runner.run("nft", ["flush", "set", family, table, set]);
      return elems.map((e) => e.elem.val.concat);
    };
    const own = new Set(this.opts.own?.() ?? []), routers = await seen("inet", "hotelgw_security", "routers"), near = routers.length ? await this.neighbours() : [];
    for (const [found, sid, title] of [[await seen("inet", "hotelgw_security", "givers"), GIVER_SID, "Gave out addresses as if it were the gateway"], [await seen("arp", "hotelgw_arp", "claims"), CLAIM_SID, "Claimed to be the gateway"], [routers, ROUTER_SID, "Announced itself as an IPv6 router"]] as const)
      for (const [id, mac, given] of found) {
        const at = given ?? near.find((n) => n.lladdr?.toLowerCase() === mac)?.dst, network = this.networks.find((n) => n.id === id), ip = at ?? (network && gatewayOf(network.subnet));
        if (!network || !ip || own.has(mac.toLowerCase())) continue;
        this.record({ sid, title, category: "Impostor", severity: "Critical", blocked: false, outgoing: true, device: { ip, mac }, remote: gatewayOf(network.subnet), port: null, tactic: "Credential access", technique: "T1557" }, 1, id);
        this.cut(mac, at ?? null, network, title, "impostor", String(sid));
      }
  }
  private async touched(mac: string, ip: string, decoy: string, ports: number[]) {
    if (!this.record({ sid: DECOY_SID, title: "Called the decoy address", category: "Decoy", severity: "Major", blocked: true, outgoing: true, device: { ip, mac }, remote: decoy, port: ports[0] ?? null }, ports.length)) return;
    // Apps that look for speakers and printers try one port everywhere. Several ports on one address is a scan.
    if (ports.length >= 3) this.cut(mac, ip, this.networks.find((n) => belongs(ip, n)), "Scanned the decoy address", "decoy", "decoy:" + mac);
  }

  /** Threat rules for the chosen mode, from the downloaded archive. Fetches it the first time. */
  private async buildThreats(mode: "watch" | "block"): Promise<string> {
    if (!this.state.rules.updated) await this.fetchRules().catch(() => undefined);
    if (!this.state.rules.updated) return "";
    const { text: rules, count, blocking } = threatRules(await this.unpack("rules.tar.gz"), mode, this.policy);
    Object.assign(this.state.rules, { count, blocking });
    return rules;
  }
  private async unpack(name: string) {
    // Straight to memory: nothing in the archive is ever written to disk.
    return text(await this.must("tar", ["-xzOf", this.file(name), "--wildcards", ...RULE_FILES.map((f) => "*/" + f)], 30_000));
  }
  private async fetchRules() {
    this.lastTry = this.opts.now();
    try {
      await fs.writeFile(this.file("rules.new"), await this.opts.download());
      const { count } = threatRules(await this.unpack("rules.new"), "watch", { ignored: [], categories: {}, signatures: {} });
      if (count < MIN_RULES) throw Error(`only ${count} usable rules arrived`);
      await fs.rename(this.file("rules.new"), this.file("rules.tar.gz"));
      this.state.rules = { count, blocking: 0, updated: this.opts.now(), error: null };
    } catch (error) {
      this.state.rules.error = `Update failed: ${(error as Error).message}. ${this.state.rules.updated ? "The previous rules were kept." : "No threat rules are loaded yet."}`;
      throw error;
    } finally { await this.save(); }
  }

  /** Looks through every signature. Reading them takes a second or two, so the list stays in memory for a while. */
  async signatures(find: { q?: string; category?: string; action?: string; page?: number }) {
    if (!this.state.rules.updated) return { total: 0, items: [], categories: [] };
    if (this.known?.at !== this.state.rules.updated) this.known = { at: this.state.rules.updated, list: signaturesOf(await this.unpack("rules.tar.gz")) };
    const { policy } = this, mode = policy.threats === "off" ? "watch" : policy.threats, ignored = new Set(policy.ignored);
    const all = this.known.list.map((s) => ({ ...s, action: ignored.has(s.sid) ? ("off" as const) : actionOf(s, mode, { ...policy, ignored: [] }), changed: ignored.has(s.sid) || !!policy.signatures[s.sid] }));
    const words = (find.q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const found = all.filter((s) => (!find.category || s.category === find.category) && (!find.action || (find.action === "changed" ? s.changed : s.action === find.action))
      && words.every((w) => `${s.sid} ${s.title} ${s.cve ?? ""}`.toLowerCase().includes(w)));
    const start = (find.page ?? 0) * 50;
    return { total: found.length, items: found.slice(start, start + 50), categories: CATEGORIES.map(({ id }) => {
      const mine = all.filter((s) => s.category === id);
      return { id, total: mine.length, watch: mine.filter((s) => s.action === "watch").length, block: mine.filter((s) => s.action === "block").length };
    }) };
  }
  traffic() { return { on: this.policy.traffic, ...this.flows.view(this.state.traffic) }; }
  trafficHours(after: number) { return { rows: this.policy.traffic ? this.flows.hours(this.state.traffic, after) : [] }; }
  /** Every 30 seconds while staff want traffic counted. */
  async measure() {
    if (!this.measuring) return;
    if (this.networks.some((n) => n.six)) await this.neighbours();
    await this.flows.sample(this.state.traffic, this.networks);
    if (!this.flows.learning) return;
    const { uses, calls } = this.flows.taken();
    if (!uses.length && !calls.length) return;
    const macs = new Map((await this.neighbours()).flatMap((n) => (n.lladdr ? [[n.dst, n.lladdr] as const] : [])));
    const found = this.habits.look(uses, calls, (ip) => { const mac = macs.get(ip), net = this.networks.find((n) => belongs(ip, n)); return mac && net && mayOpen(net) ? { mac, network: net.id } : undefined; });
    for (const { mac, ip, ...f } of found) this.record({ ...f, category: "Unusual", blocked: false, outgoing: true, device: { ip, mac } });
  }
  habitsOf() { return this.habits.view(); }
  async forgetHabits(mac: string) { if (!this.habits.forget(mac)) throw new NotFound("Nothing is known about that device."); await this.saveHabits(); }
  private async saveHabits() { if (this.habits.dirty) await this.write("habits.json", JSON.stringify(this.habits.save()), 0o600); }
  /** The engine reads new signatures before they are saved, because one it refuses would hold up every later change. */
  private async tryOwn(own: Own) {
    const at = this.file("try");
    await fs.mkdir(at, { recursive: true });
    await fs.writeFile(path.join(at, "suricata.yaml"), engineConfig(this.networks, this.policy, this.file("engine"), this.opts.socket ?? EVENTS_SOCKET_DEFAULT, this.between));
    await fs.writeFile(path.join(at, "own.rules"), ownRules(own));
    const result = await this.runner.run(ENGINE, ["-T", "-c", path.join(at, "suricata.yaml"), "-S", path.join(at, "own.rules")], { timeoutMs: 60_000 });
    if (result.code !== 0) throw new Invalid(engineSays(result.stderr || text(result), own));
  }

  updateRules() {
    return this.serial(async () => {
      await this.fetchRules().then(() => this.apply(), () => undefined);
      await this.save();
    });
  }

  setPolicy(input: unknown) {
    return this.serial(() => this.updatePolicy(input));
  }
  private async updatePolicy(input: unknown) {
    const parsed = policySchema.safeParse(input);
    if (!parsed.success) throw new Invalid(parsed.error.issues.map((i) => i.message).join("; "));
    const unknown = Object.keys(parsed.data.networks).filter((id) => !this.networks.some((n) => n.id === id) && !this.state.policy.networks[id]);
    if (unknown.length) throw new Invalid("Unknown network: " + unknown.join(", "));
    // Checked here and again each time the settings are applied, in case a network later becomes a guest network.
    const closed = this.networks.filter((n) => parsed.data.tls.networks.includes(n.id) && !mayOpen(n));
    if (closed.length) throw new Invalid("SSL inspection is only for staff and private networks of /16 or smaller. Guest and TV networks are never opened.");
    if (this.networks.some((n) => parsed.data.programs.includes(n.id) && !mayOpen(n))) throw new Invalid("Programs are only followed on staff and private networks of /16 or smaller. What guests download is nobody’s business.");
    for (const [id, ip] of Object.entries(parsed.data.decoys)) await this.checkDecoy(id, ip);
    if (parsed.data.own.length && JSON.stringify(parsed.data.own) !== JSON.stringify(this.state.policy.own)) await this.tryOwn(parsed.data.own);
    const doors = this.networks.filter((n) => parsed.data.approve.includes(n.id) && !this.state.policy.approve.includes(n.id));
    if (doors.some((n) => !approvable(n))) throw new Invalid("Guest and management networks can't wait for approval.");
    if (doors.length) {
      // Whoever is on the network now stays on it. Without the list of them, closing the door would cut off the hotel.
      const seen = (await this.neighbours(true)).flatMap(n => {
        const net = doors.find(d => d.id === n.dev && belongs(n.dst, d));
        const mac = n.lladdr?.toLowerCase();
        return net && mac && /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(mac) ? [{net,mac}] : [];
      });
      if (!this.holds.seed(seen)) throw new Invalid("Device approval capacity reached. Revoke unused approvals first.");
    }
    this.state.policy = parsed.data;
    this.holds.reconcile(this.doors());
    await this.changed();
  }
  private async checkDecoy(id: string, ip: string) {
    const n = this.networks.find((x) => x.id === id);
    if (!n) { if (this.state.policy.decoys[id]) return; throw new Invalid("Unknown network: " + id); }
    if (this.state.policy.decoys[id] === ip) return;
    const [base, bits] = n.subnet.split("/"), number = (a: string) => a.split(".").reduce((v, p) => v * 256 + Number(p), 0), size = 2 ** (32 - Number(bits)), first = Math.floor(number(base) / size) * size;
    if (!belongs(ip, n) || number(ip) <= first + 1 || number(ip) >= first + size - 1) throw new Invalid(`Choose an address inside ${n.subnet} that isn’t the gateway’s.`);
    if (n.pool && number(ip) >= number(n.pool.start) && number(ip) <= number(n.pool.end)) throw new Invalid(`${ip} is given out automatically. Choose one outside ${n.pool.start} to ${n.pool.end}.`);
    if (await this.macOf(ip)) throw new Invalid(`A device already uses ${ip}.`);
  }
  /** Rules from the hub, which always sends all of them. */
  async setStandard(input: unknown) {
    const parsed = standardSchema.safeParse(input);
    if (!parsed.success) throw new Invalid(parsed.error.issues.map((i) => i.message).join("; "));
    if (JSON.stringify(parsed.data) === JSON.stringify(this.state.standard)) {
      if (this.error && !this.pending) await this.changed();
      return;
    }
    this.state.standard = parsed.data;
    await this.changed();
  }
  private async changed() {
    await this.save();
    // Loading the rules can take most of a minute, so the caller watches status instead of waiting.
    this.pending++;
    // A first country needs the list. It downloads before the queue, so isolating a device never waits for it.
    const wanted = this.state.policy.lists;
    const list = (this.policy.countries.length && !this.countries.at) || this.lists.due(wanted).length ? Promise.all([this.policy.countries.length && !this.countries.at ? this.countries.refresh() : false, this.lists.refresh(wanted)]).then((r) => r.some(Boolean)) : null;
    void (list ? this.serial(() => this.apply()).then(() => list).then((ready) => (ready ? this.serial(() => this.apply()) : undefined)) : this.serial(() => this.apply())).finally(() => { this.pending--; void this.save(); });
  }
  private pending = 0;

  /** Every 30 seconds: follow port changes, put back a removed table and refresh old rules. */
  async tick() {
    await this.serial(async () => {
      const { networks, wans, between } = await this.plan();
      const moved = JSON.stringify([networks, wans, between]) !== JSON.stringify([this.networks, this.wans, this.between]);
      // systemd restarts a crashed engine five times. After that, one try every ten minutes.
      const now = this.opts.now();
      const revive = (this.opener.state === "down" || (this.status().state === "down" && !(await this.engineUp()))) && now - this.revived >= 10 * 60_000;
      if (revive) this.revived = now;
      const table = moved || revive ? null : await this.runner.run("nft", ["list", "table", "inet", "hotelgw_security"]);
      if (!table || table.code !== 0 ||
          (this.state.standard.firewall?.length && missingFleetRules(text(table), this.state.standard.firewall, networks, wans)))
        await this.apply();
      else {
        await this.collect();
        // A network change by the system takes added addresses away.
        await this.placeDecoys().catch((e: Error) => console.error(e.message));
        if (this.enforce && now >= this.retryAfter) { await this.firewall(); await this.save(); }
        if (locks(this.policy.safeSearch) && now - this.lookedUp > HOUR) { this.lookedUp = now; await this.safeSearch.apply(this.policy.safeSearch); }
      }
      // Retry a missed acknowledgement once, only with a live, reporting engine.
      const missed = this.missedReload;
      if (missed && !missed.retried && !this.reload && !this.pending && this.status().state === "running") {
        missed.retried = true;
        this.reload = { at: now, from: missed.from };
        console.warn("Security engine did not confirm policy. Retrying the live reload once.");
        await this.must("systemctl", ["reload", UNIT], 30_000);
      }
      if (this.holds.expire()) await this.save();
    });
    // Traffic is measured by country too, but nobody waits for that list.
    if (this.policy.traffic && !this.policy.countries.length && this.countries.due) void this.countries.refresh();
    if (this.policy.countries.length && this.countries.due && (await this.countries.refresh())) await this.serial(() => this.apply());
    if (this.lists.due(this.policy.lists).length && (await this.lists.refresh(this.policy.lists))) { this.lookBack(); await this.serial(() => this.apply()); }
    const now = this.opts.now();
    if (this.state.held.some((h) => h.until <= now)) { this.state.held = this.state.held.filter((h) => h.until > now); await this.changed(); }
    if (this.policy.threats !== "off" && now - (this.state.rules.updated ?? 0) > DAY && now - this.lastTry > HOUR) await this.updateRules();
  }

  private lookedUp = 0;

  /** IPv6 addresses seen last, with the IPv4 address of the same device. */
  private sixes = new Map<string, string>();
  /** Devices change their IPv6 addresses all the time, so each goes by its IPv4 one when it has one. */
  private async whose(ip: string) {
    const six = plain(ip);
    if (!six.includes(":") || !this.networks.some((n) => belongs(six, n))) return six;
    if (!this.sixes.has(six)) await this.neighbours();
    return this.sixes.get(six) ?? six;
  }
  private async neighbours(required = false) {
    const result = await this.runner.run("ip", ["-j", "neigh", "show"]);
    let all: { dst: string; dev?: string; lladdr?: string }[] | null = null;
    if (result.code === 0) {
      try {
        const rows = z.array(z.object({ dst: z.string(), dev: z.string().optional(), lladdr: z.string().optional() })).parse(JSON.parse(text(result) || (required ? "" : "[]")));
        if (!required || rows.every((r) => !r.lladdr || r.dev)) all = rows.filter((n) => !n.dst.startsWith("fe80"));
      } catch { /* An unreadable list must not close a door. */ }
    }
    if (!all && required) throw new Invalid("The devices on that network can't be read now, so nothing was changed. Try again.");
    const four = (all ?? []).filter((n) => isIPv4(n.dst)), six = (all ?? []).filter((n) => !isIPv4(n.dst));
    const known = new Map(four.map((n) => [n.lladdr, n.dst]));
    this.sixes = new Map(six.flatMap((n) => { const ip = n.lladdr && known.get(n.lladdr); return ip ? [[n.dst, ip] as const] : []; }));
    return [...four, ...six];
  }
  private async macOf(ip: string) {
    return (await this.neighbours()).find((n) => n.dst === ip)?.lladdr?.toLowerCase() ?? null;
  }

  /** `minutes` null: until staff let it back in. */
  async isolate(target: { ip?: string; mac?: string }, minutes: number | null, automation?: string) {
    const { ip } = target;
    if (ip && !this.networks.some((n) => belongs(ip, n))) throw new NotFound("That address isn't on a hotel network.");
    const mac = target.mac ?? (ip && (await this.macOf(ip)));
    if (!mac) throw new NotFound("That device isn't connected now.");
    await this.serial(async () => {
      const at = this.opts.now();
      this.state.isolated = [...this.state.isolated.filter((d) => d.mac !== mac), { mac, ip: ip ?? null, until: minutes === null ? null : at + minutes * 60_000, by: automation ? "automatic" : "staff", reason: automation ? `Automation: ${automation}` : "Chosen by staff", at,
        network: this.networks.find((n) => ip && belongs(ip, n))?.id ?? null, signal: "staff", cause: "staff", ...(automation ? {} : { kept: { at, by: "staff", note: "" } }) }];
      await this.firewall();
      await this.save();
    });
  }
  release(mac: string) { return this.decide(mac, "release", "staff", ""); }
  /** A person's answer about a device that is cut off. `trust` also means never again by itself. */
  decide(mac: string, decision: Decision, by: string, note: string) {
    return this.serial(async () => {
      if (!this.holds.decide(mac, decision, by, note)) throw new NotFound("That device isn't isolated.");
      const { never } = this.state.policy.respond;
      if (decision === "trust" && !never.includes(mac)) this.state.policy.respond.never = [...never, mac].slice(-200);
      await this.firewall();
      await this.save();
    });
  }
  /** A queued review is valid only for this observation and the current port plan. */
  answer(mac: string, id: string, decision: "admit" | "temporary" | "refuse", by: string, note: string) {
    return this.serial(async () => {
      const w = this.state.waiting.find(x => x.id === id && x.mac === mac);
      if (!w || !this.doors().some(n => matches(w,n)) || !(await this.plan()).networks.some(n => matches(w,n)))
        throw new NotFound("This network or request changed. Refresh the review.");
      if (!this.holds.answer(mac, id, decision, by, note)) throw new Invalid("This request is stale, isolated or over capacity.");
      this.enforce = true;
      await this.save();
      await this.firewall();
    });
  }
  approvals(q: string, offset: number) {
    const now = this.opts.now(), query = q.toLowerCase();
    const found = this.state.admitted.filter(d => (d.until === null || d.until > now)
      && [d.mac,d.network,d.subnet,d.by].some(field => field.toLowerCase().includes(query)));
    return { total:found.length, items:found.slice(offset,offset+50), pending:this.applyingHolds || this.enforce || !!this.retryAfter };
  }
  revoke(id: string, by: string) {
    return this.serial(async () => {
      if (!this.holds.revoke(id, by)) throw new NotFound("Approval no longer exists.");
      this.enforce = true;
      await this.save();
      await this.firewall();
    });
  }
  unban(ip: string) {
    return this.serial(async () => {
      if (!this.holds.unban(ip)) throw new NotFound("That address isn't blocked.");
      await this.firewall();
      await this.save();
    });
  }
  /** The hotel's own system was attacked by a device on the network. It knows the address, and we know the device. */
  async told(ip: string, kind: keyof typeof TOLD) {
    const network = this.networks.find((n) => belongs(ip, n)), mac = network && (await this.macOf(ip)), t = TOLD[kind];
    if (!network || !mac) throw new NotFound("That address isn't on a hotel network.");
    this.record({ sid: t.sid, title: t.title, category: "Hotel system", severity: t.severity, blocked: true, outgoing: true, device: { ip, mac }, remote: gatewayOf(network.subnet), port: null, tactic: t.tactic, technique: t.technique });
    this.cut(mac, ip, network, t.title, "system", String(t.sid) + mac);
    await this.act();
    await this.save();
    return { held: this.holds.held(mac) };
  }
  /** Keeps an attacker from the internet out. */
  private async shut(ip: string, reason: string) {
    if (this.policy.visitors !== "block" || !isPublic(ip)) return;
    const ban = this.holds.ban(ip, reason);
    if (ban) await this.runner.run("nft", ["add", "element", "inet", "hotelgw_security", "banned", `{ ${ip} timeout ${Math.ceil((ban.until - this.opts.now()) / 1000)}s }`]);
  }

  /** The engine closed its connection. systemd restarts it, so it has the usual time to come back. */
  engineGone() {
    this.shortReports = 0;
    this.stats = this.reload = this.missedReload = null;
    this.startedAt = this.opts.now();
  }

  /** One line from the engine. The engine reads hostile traffic, so its reports are checked like any outside input. */
  async onEvent(line: string) {
    let data: { event_type?: unknown };
    try { data = JSON.parse(line); } catch { return; }
    if (data?.event_type === "stats") {
      const parsed = statsEvent.safeParse(data);
      if (!parsed.success) return;
      const { decoder, ips, detect } = parsed.data.stats, at = this.opts.now(), old = this.stats;
      const seconds = old ? (at - old.at) / 1000 : 0;
      this.stats = { at, packets: decoder.pkts, bytes: decoder.bytes, blocked: ips?.blocked ?? 0,
        version: detect?.engines[0]?.last_reload ?? "",
        loaded: detect?.engines[0]?.rules_loaded ?? 0, failed: detect?.engines.reduce((n, engine) => n + engine.rules_failed, 0) ?? 0,
        mbps: old && seconds > 0 && decoder.bytes >= old.bytes ? Math.round(((decoder.bytes - old.bytes) * 8) / seconds / 10_000) / 100 : null };
      const pending = this.reload ?? this.missedReload;
      const complete = this.stats.loaded >= this.minimumRules;
      // Ignore pre-change readings while a normal reload is still in progress.
      const waiting = this.reload && this.stats.version === this.reload.from && at - this.reload.at <= START_LIMIT;
      this.shortReports = complete || waiting ? 0 : Math.min(2, this.shortReports + 1);
      const recoveredBeforeRetry = this.missedReload?.shortfall && !this.missedReload.retried;
      if (pending && complete && this.stats.version && (this.stats.version !== pending.from || recoveredBeforeRetry) && !this.stats.failed) {
        this.reload = this.missedReload = null;
      } else if (!pending && this.shortReports >= 2 && this.stats.version && !this.stats.failed) {
        // Reuse the bounded reload path. Do not restart inspection or isolate devices.
        this.missedReload = { from: this.stats.version, retried: false, shortfall: true };
      } else if (this.reload && at - this.reload.at > START_LIMIT) {
        this.missedReload ??= { from: this.reload.from, retried: false };
        this.reload = null;
      }
      return;
    }
    if (data?.event_type === "drop") {
      const packet = dropEvent.safeParse(data).data;
      if (packet) this.opener.close(packet.src_ip, packet.src_port, packet.dest_ip, packet.dest_port);
      return;
    }
    if (data?.event_type !== "alert") return;
    const parsed = alertEvent.safeParse(data);
    if (!parsed.success) return;
    const { alert } = parsed.data, now = this.opts.now();
    let { src_ip, dest_ip, dest_port } = parsed.data, host: string | null = null, home: { port: number; to: number } | null = null;
    if (dest_port === INNER_PORT || parsed.data.src_port === INNER_PORT) {
      // An opened connection. Name the device and the website, not their places on the loopback interface.
      const out = dest_port === INNER_PORT, site = out ? this.opener.origin(src_ip, parsed.data.src_port) : this.opener.origin(dest_ip, dest_port);
      const device = deviceOf(out ? src_ip : dest_ip, this.networks), far = site?.address ?? "0.0.0.0";
      host = site?.host ?? null;
      home = site;
      [src_ip, dest_ip, dest_port] = out ? [device, far, site?.to] : [far, device, site?.to];
    }
    const app = alert.metadata?.app?.[0], net = alert.metadata?.net?.[0];
    if (alert.signature_id >= SEEN_SID && alert.signature_id < 9_000_000) {
      const seen = alert.metadata?.seen?.[0], { src_port, proto } = parsed.data;
      if (seen && src_port && dest_port && proto && APP_IDS.has(seen)) this.flows.name(plain(src_ip), home?.port ?? src_port, plain(dest_ip), home ? home.to : dest_port, proto, seen);
      return;
    }
    [src_ip, dest_ip] = [await this.whose(src_ip), await this.whose(dest_ip)];
    if (alert.signature_id >= LOOKUP_SID && alert.signature_id < PROGRAM_SID) {
      for (const { rrname } of parsed.data.dns?.queries ?? []) await this.lookedFor(src_ip, rrname);
      return;
    }
    if (alert.signature_id >= LIST_SID && alert.signature_id < HELD_SID) {
      const list = this.policy.lists.find((l) => l.id === alert.metadata?.list?.[0]), at = this.networks.find((n) => belongs(src_ip, n));
      if (!list || !at) return;
      // A list may be about anything, so what a guest looked for isn't kept.
      const name = mayOpen(at) ? parsed.data.dns?.queries?.[0]?.rrname ?? parsed.data.tls?.sni ?? parsed.data.http?.hostname : undefined;
      this.record({ sid: LISTED_SID, title: `Asked for a name on “${list.name}”`, category: "List", severity: "Major", blocked: list.action === "block", outgoing: true, device: { ip: src_ip, mac: await this.macOf(src_ip) }, remote: dest_ip, port: dest_port ?? null, ...(name ? { host: name } : {}) });
      return;
    }
    if (alert.signature_id >= PROGRAM_SID && alert.signature_id < FILE_SID) {
      const at = this.networks.find((n) => belongs(dest_ip, n));
      if (at && mayOpen(at)) for (const f of parsed.data.files ?? []) if (f) await this.downloaded(f, at, dest_ip, host ?? parsed.data.http?.hostname ?? null, src_ip, alert.action === "blocked");
      return;
    }
    const file = alert.signature_id >= FILE_SID && alert.signature_id < SEEN_SID ? FILE_TYPES.find((f) => f.id === alert.metadata?.file?.[0]) : undefined;
    if (file) {
      const at = this.networks.find((n) => n.id === net);
      if (!at) return;
      const key = [Math.floor(now / DAY), at.id, "file:" + file.id].join(" ");
      this.state.apps[key] = (this.state.apps[key] ?? 0) + 1;
      // Only the hotel's own devices are listed one by one.
      if (!mayOpen(at)) return;
      Object.assign(alert, { signature: "Blocked download: " + file.name.toLowerCase(), category: "File control" });
    }
    if (alert.signature_id >= 9_000_000) {
      // Totals only. Which guest tried which app is nobody's business.
      if (app && net && (app === "site" || app === "other" || APP_IDS.has(app) || (app.startsWith("in-") && WEB_IDS.has(app.slice(3)))) && this.networks.some((n) => n.id === net)) {
        const key = [Math.floor(now / DAY), net, app].join(" ");
        this.state.apps[key] = (this.state.apps[key] ?? 0) + 1;
      }
      return;
    }
    if (alert.signature_id >= OWN_SID && alert.signature_id < OWN_SID + 10_000) alert.category = "Own signature";
    const outgoing = this.networks.find((n) => belongs(src_ip, n));
    const network = outgoing ?? this.networks.find((n) => belongs(dest_ip, n));
    if (!network) return;
    const ip = outgoing ? src_ip : dest_ip, blocked = alert.action === "blocked";
    if (this.policy.ignored.includes(alert.signature_id)) return;
    const highConfidence = alert.metadata?.confidence?.[0] === "High";
    const previous = this.state.threats.find(t => t.sid === alert.signature_id && t.device.ip === ip && t.network === network.id &&
      t.outgoing === !!outgoing && t.blocked === blocked && t.highConfidence === highConfidence && now - t.last < 10 * 60_000);
    const severity = alert.metadata?.signature_severity?.[0] ?? "Unknown", tactic = alert.metadata?.mitre_tactic_name?.[0], technique = alert.metadata?.mitre_technique_id?.[0];
    // Never rely on a prior DHCP occupant's identity for an automatic action.
    const mac = outgoing && this.policy.autoIsolate ? await this.macOf(ip) : previous?.device.mac ?? await this.macOf(ip);
    const same = previous?.device.mac === mac ? previous : undefined;
    if (same) { same.count++; same.last = now; }
    else {
      this.state.threats.unshift({ id: now * 1000 + (this.state.threats.length % 1000), at: now, last: now, count: 1, sid: alert.signature_id, title: alert.signature, category: alert.category,
        severity, highConfidence, blocked, outgoing: !!outgoing, network: network.id, device: { ip, mac }, remote: outgoing ? dest_ip : src_ip, port: dest_port ?? null, ...(host ? { host } : {}), ...(tactic ? { tactic } : {}), ...(technique ? { technique } : {}) });
      this.state.threats = this.state.threats.filter((t) => now - t.last < KEEP_EVENTS).slice(0, MAX_EVENTS);
    }
    // The side that opened the connection is the attacker. A website that answers badly is not a visitor.
    if (!outgoing && ["Major", "Critical"].includes(severity) && parsed.data.proto === "TCP" && parsed.data.direction === "to_server") await this.shut(src_ip, alert.signature);
    // Only a device that is itself reaching out to something harmful.
    if (outgoing && mac && /^ET (?:MALWARE|MOBILE_MALWARE|COINMINER|WORM) /.test(alert.signature)
      && ["Major", "Critical"].includes(severity) && alert.metadata?.confidence?.[0] === "High")
      this.cut(mac, ip, outgoing, alert.signature, "malware", String(alert.signature_id));
    else if (outgoing && mac) this.weigh(mac, outgoing);
    await this.act();
  }
  /** Fingerprints the engine stops: from staff and from lists that block, except those staff allowed. */
  private blockedPrograms() {
    const said = (what: "ok" | "block") => this.state.programs.filter((p) => p.decision?.what === what).map((p) => p.sha256), allowed = new Set(said("ok"));
    return [...new Set([...said("block"), ...this.policy.lists.filter((l) => l.action === "block").flatMap((l) => this.lists.of(l).hashes)])].filter((h) => !allowed.has(h)).sort();
  }
  private async downloaded(f: { filename: string; sha256: string; size: number }, at: Network, ip: string, host: string | null, remote: string, stopped: boolean) {
    const now = this.opts.now(), mac = await this.macOf(ip), old = this.state.programs.find((p) => p.sha256 === f.sha256);
    // The name and the content each have a rule, so one download can be reported twice. A stopped one has a single rule.
    const again = !stopped && old && old.device.ip === ip && now - old.last < 5_000, seen = { last: now, network: at.id, device: { ip, mac }, host };
    if (old) Object.assign(old, seen, { count: old.count + (again ? 0 : 1) });
    else {
      // What staff decided about stays. Of the rest, the oldest makes room.
      const keep = this.state.programs.filter((p) => p.decision || now - p.last < KEEP_PROGRAMS);
      while (keep.length >= MAX_PROGRAMS) keep.splice(keep.map((p) => !p.decision).lastIndexOf(true), 1);
      this.state.programs = [{ sha256: f.sha256, name: f.filename || "No name", size: f.size, at: now, count: 1, decision: null, ...seen }, ...keep];
    }
    if (stopped) this.record({ sid: STOPPED_SID, title: "Blocked program: " + (f.filename || "No name"), category: "Programs", severity: "Major", blocked: true, outgoing: true, device: { ip, mac }, remote, port: null, ...(host ? { host } : {}) });
    else this.lookBack();
  }
  /** A list can name a program days after it came in. */
  private lookBack() {
    const open = this.state.programs.filter((p) => !p.told && !p.decision);
    for (const l of open.length ? this.policy.lists : []) {
      const named = new Set(this.lists.of(l).hashes);
      for (const p of open) if (!p.told && named.has(p.sha256))
        p.told = this.record({ sid: KNOWN_SID, title: `Downloaded a program on “${l.name}”: ${p.name}`, category: "Programs", severity: "Critical", blocked: false, outgoing: true, device: p.device, remote: p.host ?? "Unknown", port: null, technique: "T1204", ...(p.host ? { host: p.host } : {}) }) || undefined;
    }
  }
  programs() {
    const blocked = new Set(this.blockedPrograms()), lists = this.policy.lists.map((l) => [l.name, new Set(this.lists.of(l).hashes)] as const);
    return this.state.programs.map(({ told, ...p }) => ({ ...p, blocked: blocked.has(p.sha256), list: lists.find(([, has]) => has.has(p.sha256))?.[0] ?? null }));
  }
  async decideProgram(sha256: string, what: "ok" | "block" | null, by: string) {
    const p = this.state.programs.find((v) => v.sha256 === sha256), before = this.blockedPrograms().join();
    if (!p) throw new NotFound("That program is no longer listed.");
    p.decision = what && { what, by, at: this.opts.now() };
    if (this.blockedPrograms().join() !== before) await this.changed(); else await this.save();
  }

  /** A lookup the engine found unusual. One proves nothing, so most are forgotten within minutes. */
  private async lookedFor(ip: string, name: string) {
    const hit = this.lookups.seen(ip, name);
    if (!hit) return;
    const device = { ip, mac: await this.macOf(ip) }, tunnel = hit.kind === "tunnel", hold = tunnel && this.policy.threats === "block" && this.state.held.length < 50 && !this.state.policy.ignored.includes(TUNNEL_SID);
    const known = this.record(tunnel
      ? { sid: TUNNEL_SID, title: "Data hidden in name lookups", category: "Hidden data", severity: "Critical", blocked: hold, outgoing: true, device, remote: hit.name, port: 53, host: hit.name, technique: "T1048" }
      : { sid: RANDOM_SID, title: "Looked for many made-up names", category: "Made-up names", severity: "Major", blocked: false, outgoing: true, device, remote: "Many names", port: 53, technique: "T1568" });
    if (!known || !hold || this.state.held.some((h) => h.name === hit.name)) return;
    this.state.held.push({ name: hit.name, until: this.opts.now() + DAY });
    await this.changed();
  }
  /** Staff found the name harmless. */
  async letGo(name: string) {
    if (!this.state.held.some((h) => h.name === name)) throw new NotFound("That name isn't blocked.");
    this.state.held = this.state.held.filter((h) => h.name !== name);
    await this.changed();
  }

  incidents() { const now = this.opts.now(); return incidentsOf(this.state.threats.filter((t) => now - t.last < KEEP_EVENTS), this.state.cases); }
  /** Closes or reopens an incident. New events from the device open it again by themselves. */
  async setCase(id: string, change: { closed: boolean; note: string; by: string }) {
    if (!this.incidents().some((i) => i.id === id)) throw new NotFound("That incident is no longer listed.");
    if (change.closed) this.state.cases[id] = { at: this.opts.now(), by: change.by, note: change.note }; else delete this.state.cases[id];
    for (const old of Object.keys(this.state.cases)) if (!this.state.threats.some((t) => String(t.id) === old)) delete this.state.cases[old];
    await this.save();
  }
  onOpened(line: string) { this.opener.onReport(line, this.state.tls, (ip) => this.networks.find((n) => n.inner && belongs(ip, n))?.id); }
  /** Replaces the certificate devices trust. */
  newCertificate() { return this.serial(() => this.opener.newCertificate()); }
  requestCertificate() { return this.serial(() => this.opener.request()); }
  installCertificate(pem: string) { return this.serial(() => this.opener.install(pem)); }

  /** Events arrive one at a time and are saved together. */
  async persist() { await this.save(); await this.saveHabits(); }

  events() {
    const now = this.opts.now(), today = Math.floor(now / DAY);
    const totals = new Map<string, number>();
    for (const [key, count] of Object.entries(this.state.apps)) {
      const [day, network, app] = key.split(" ");
      if (Number(day) <= today - 7) delete this.state.apps[key];
      else totals.set(network + " " + app, (totals.get(network + " " + app) ?? 0) + count);
    }
    return {
      threats: this.state.threats.filter((t) => now - t.last < KEEP_EVENTS),
      apps: [...totals].map(([key, count]) => ({ network: key.split(" ")[0], app: key.split(" ")[1], count })).sort((a, b) => b.count - a.count),
    };
  }

  status() {
    const now = this.opts.now(), { policy, standard, rules, threats } = this.state;
    const reporting = !!this.stats && now >= this.stats.at && now - this.stats.at < REPORT_GAP;
    const state = !this.on ? "off" : reporting ? "running" : this.stats ? "down" : this.pending || now - this.startedAt < START_LIMIT ? "starting" : "down";
    return {
      state: state as "off" | "starting" | "running" | "down", applying: this.pending > 0 || !!this.reload,
      reloadUnconfirmed: !!this.missedReload,
      ruleShortfall: reporting && this.shortReports >= 2 ? this.minimumRules : null,
      error: this.error ?? (this.missedReload ? "The engine has not confirmed the new rules." : null),
      policy, standard, networks: this.networks.map(({ inner, six, ...n }) => ({ ...n, mayOpen: mayOpen(n), mayApprove: approvable(n), mayHold: holdable({ inner, ...n }) })), catalog: CATALOG.map(({ id, name, group, note }) => ({ id, name, group, note })),
      categories: CATEGORIES.map(({ id, name, note }) => ({ id, name, note })), fileTypes: FILE_TYPES.map(({ id, name, note }) => ({ id, name, note })),
      traffic: reporting ? this.stats : null, rules,
      tls: { ...this.opener.summary(this.state.tls), groups: GROUPS.map(({ id, name, note, domains }) => ({ id, name, note, domains })) },
      infected: new Set(threats.filter((t) => t.outgoing && now - t.last < HOUR && ["Major", "Critical"].includes(t.severity)).map((t) => t.device.mac ?? t.device.ip)).size,
      containmentPending: this.applyingHolds || this.enforce || !!this.retryAfter,
      isolated: this.state.isolated.filter((d) => d.until === null || d.until > now),
      waiting: this.state.waiting, banned: this.state.banned.filter((b) => b.until > now), decided: this.state.decided, paused: this.holds.paused,
      countries: { updated: this.countries.at, error: this.policy.countries.length ? this.countries.error : null, stopped: Object.values(this.state.countries).reduce((n, d) => ({ in: n.in + d.in, out: n.out + d.out }), { in: 0, out: 0 }) },
      lists: this.lists.summary(this.policy.lists), held: this.state.held,
      stopped: Object.values(this.state.counts).reduce<Record<string, number>>((sum, day) => { for (const [k, n] of Object.entries(day)) sum[k] = (sum[k] ?? 0) + n; return sum; }, { listed_in: 0, flood_in: 0, odd_packets: 0 }),
      safeSearch: { on: locks(this.policy.safeSearch), missing: this.safeSearch.missing },
    };
  }
}

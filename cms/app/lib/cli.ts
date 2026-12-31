import { networksOf, placeOf, ROLES, type Plan, type Preview, type State } from "./gateway";

/** The console's command line. Every command uses the same requests as the pages, so permissions, checks, undo and the audit log are the same too. */
export type Tone = "bad" | "good" | "dim";
type Tree = Record<string, unknown>;
export type Drafts = { security?: { base: string; now: Tree }; /** As it was last read, for Tab. */ policy?: Tree };
export type Ctx = {
  call: <T>(path: string, method?: string, body?: unknown) => Promise<T>;
  /** The network settings with every edit that isn't applied, shared with the pages. */
  gateway: () => { plan?: Plan; state?: State; locked: boolean; replace: (plan: Plan) => void; act: (action: "preview" | "apply" | "confirm" | "revert") => Promise<unknown> };
  drafts: Drafts;
  print: (text: string, tone?: Tone) => void;
  ask: (question: string) => Promise<string>;
  /** Ends with an error when the person stops the command. */
  sleep: (ms: number) => Promise<void>;
  save: (name: string, base64: string) => void;
  clear: () => void;
};
type Service = { id: string; name: string; state: string; seconds: number | null; restarts: number | null; memoryMb: number | null; restart: boolean };
export type Command = { name: string; use: string; what: string; group: "Look" | "Test" | "Settings" | "Repair" | "Other"; more?: string[]; options?: (before: string[], c: Ctx) => string[]; run: (args: string[], c: Ctx) => Promise<void> | void };

const GATEWAY = "/api/network/gateway", clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const isTree = (v: unknown): v is Tree => typeof v === "object" && v !== null && !Array.isArray(v);
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Splits a line at spaces. "Quoted text" and {JSON} stay whole, and | stands alone. */
export function words(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < line.length) {
    if (/\s/.test(line[i])) { i++; continue; }
    if (line[i] === "|") { out.push("|"); i++; continue; }
    if (line[i] === "{" || line[i] === "[") {
      const start = i;
      let depth = 0, text = false;
      for (; i < line.length; i++) {
        const ch = line[i];
        if (text) { if (ch === "\\") i++; else if (ch === '"') text = false; continue; }
        if (ch === '"') text = true;
        else if (ch === "{" || ch === "[") depth++;
        else if ((ch === "}" || ch === "]") && --depth === 0) { i++; break; }
      }
      if (depth || text) throw Error("A bracket or a quotation mark isn’t closed.");
      out.push(line.slice(start, i));
      continue;
    }
    let word = "", quoted = false;
    for (; i < line.length && (quoted || !/[\s|]/.test(line[i])); i++) {
      if (line[i] === '"' || line[i] === "“" || line[i] === "”") quoted = !quoted;
      else word += line[i];
    }
    if (quoted) throw Error("A quotation mark isn’t closed.");
    out.push(word);
  }
  return out;
}

/* Finding a setting */

const names = (v: unknown) => (isTree(v) ? [v.portId, v.name, v.id, v.id !== undefined && v.subnet !== undefined ? "vlan" + v.id : undefined, v.destination] : [v]).filter((n) => typeof n === "string" || typeof n === "number").map(String);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
function step(node: unknown, word: string): string | number | undefined {
  if (Array.isArray(node)) {
    const at = node.findIndex((v) => names(v).some((n) => same(n, word)));
    return at >= 0 ? at : /^\d+$/.test(word) && Number(word) >= 1 && Number(word) <= node.length ? Number(word) - 1 : undefined;
  }
  return isTree(node) ? (own(node, word) ? word : Object.keys(node).find((k) => same(k, word))) : undefined;
}
/** Everything below here that has this name, so "port4" or "Guest Wi-Fi" works without the way to it. */
function named(node: unknown, word: string, way: (string | number)[] = []): (string | number)[][] {
  if (way.length > 5 || typeof node !== "object" || node === null) return [];
  return Object.entries(node).flatMap(([k, v]) => {
    const at = [...way, Array.isArray(node) ? Number(k) : k];
    return Array.isArray(node) && isTree(v) && names(v).some((n) => same(n, word)) ? [at] : named(v, word, at);
  });
}
const follow = (root: unknown, way: (string | number)[]) => way.reduce<unknown>((v, k) => (v as Tree)[k], root);
export const optionsAt = (node: unknown): string[] => (Array.isArray(node) ? node.map((v, i) => names(v)[0] ?? String(i + 1)) : isTree(node) ? Object.keys(node) : []);
/** Turns what was typed into the way to a setting. */
export function find(root: unknown, typed: string[]): (string | number)[] {
  let way: (string | number)[] = [];
  for (const word of typed) {
    const node = follow(root, way), key = step(node, word);
    if (key !== undefined) { way = [...way, key]; continue; }
    const found = named(node, word);
    if (found.length === 1) { way = [...way, ...found[0]]; continue; }
    if (found.length) throw Error(`“${word}” is the name of more than one thing. Say where it is: ${found.map((f) => String(f[0])).join(", ")}.`);
    const here = optionsAt(node);
    throw Error(`There is no “${word}”${way.length ? " in " + way.map(label(root, way)).join(" ") : ""}.${here.length ? " There is: " + here.slice(0, 14).join(", ") + (here.length > 14 ? "…" : "") + "." : ""}`);
  }
  return way;
}
const label = (root: unknown, way: (string | number)[]) => (k: string | number, i: number) => (typeof k === "string" ? k : names(follow(root, way.slice(0, i + 1)))[0] ?? String(k + 1));

/** Settings that are always a list, also with one thing in it. */
const LISTS = /^(entries|six|hosts|networks|access|sites|tcp|udp|with|dns|servers|days|sources|channels|share|accept|preAuth\w+|except|never|approve|groups|apps|vlanIds)$/;
/** Reads what was typed as the kind of value the setting has. */
export function value(text: string, key: string, old?: unknown): unknown {
  if (/^[{[]/.test(text)) { try { return JSON.parse(text); } catch { throw Error("This isn’t valid JSON: " + text.slice(0, 60)); } }
  if (typeof old === "string") return text;
  if (Array.isArray(old) || (old === undefined && LISTS.test(key))) return text.split(",").map((v) => v.trim()).filter(Boolean).map((v) => value(v, "", (old as unknown[] | undefined)?.[0]));
  if (/^(yes|true)$/i.test(text) || (typeof old === "boolean" && /^on$/i.test(text))) return true;
  if (/^(no|false)$/i.test(text) || (typeof old === "boolean" && /^off$/i.test(text))) return false;
  if (typeof old === "boolean") throw Error(`${key} is yes or no.`);
  if (/^-?\d{1,15}(\.\d+)?$/.test(text) && key !== "name") return Number(text);
  if (typeof old === "number") throw Error(`${key} is a number.`);
  return text;
}
const fresh = (key: string) => { if (!/^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/.test(key) || key in Object.prototype) throw Error(`“${key}” can’t be the name of a setting.`); return key; };

export function setAt(root: unknown, typed: string[], text: string) {
  if (!typed.length) throw Error("Say which setting, then its value.");
  const way = find(root, typed.slice(0, -1)), last = typed[typed.length - 1], node = follow(root, way);
  const key = step(node, last);
  if (key === undefined) {
    // A name further down, such as a whole network, is a place and not a value.
    if (named(node, last).length) throw Error(`${last} holds more than one setting. Say which one, then its value.`);
    if (!isTree(node)) find(node, [last]);
    (node as Tree)[fresh(last)] = value(text, last);
    return;
  }
  const old = (node as Tree)[key];
  if ((isTree(old) || (Array.isArray(old) && old.some(isTree))) && !/^[{[]/.test(text)) throw Error(`${last} holds more than one setting: ${optionsAt(old).slice(0, 14).join(", ")}. Say which one.`);
  (node as Tree)[key] = value(text, String(key), old);
}
export function addAt(root: unknown, typed: string[]) {
  const from = typed.findIndex((w) => /^[{[]/.test(w) || /^[A-Za-z]\w*=/.test(w)), cut = from < 0 ? typed.length - 1 : from;
  if (cut < 1) throw Error("Say which list, then what to add.");
  const place = typed.slice(0, cut), given = typed.slice(cut), parent = follow(root, find(root, place.slice(0, -1))), last = place[place.length - 1];
  let key = step(parent, last);
  if (key === undefined) { if (!isTree(parent)) find(parent, [last]); key = fresh(last); (parent as Tree)[key] = []; }
  const list = (parent as Tree)[key];
  if (!Array.isArray(list)) throw Error(`${last} isn’t a list. Use set to change it.`);
  const model = list.find(isTree) as Tree | undefined;
  const item = from < 0 ? value(given[0], "", list[0]) : /^[{[]/.test(given[0]) ? value(given[0], "")
    : Object.fromEntries(given.map((g) => { const at = g.indexOf("="); if (at < 1) throw Error(`Write it as name=value: ${g}`); const k = fresh(g.slice(0, at)); return [k, value(g.slice(at + 1), k, model?.[k])]; }));
  if (list.some((v) => JSON.stringify(v) === JSON.stringify(item))) throw Error("It is already there.");
  list.push(item);
}
export function removeAt(root: unknown, typed: string[]) {
  if (!typed.length) throw Error("Say what to remove.");
  const way = find(root, typed), node = follow(root, way.slice(0, -1)), key = way[way.length - 1];
  if (Array.isArray(node)) node.splice(Number(key), 1); else delete (node as Tree)[key];
}

/** What is different, one line for each setting. */
export function diff(a: unknown, b: unknown, way: string[] = []): string[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  const at = way.join(" ");
  if (isTree(a) && isTree(b)) return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => diff(a[k], b[k], [...way, k]));
  if (Array.isArray(a) && Array.isArray(b) && [...a, ...b].some(isTree)) {
    if (a.length === b.length) return a.flatMap((v, i) => diff(v, b[i], [...way, names(v)[0] ?? String(i + 1)]));
    const was = a.map((v) => JSON.stringify(v)), now = b.map((v) => JSON.stringify(v));
    return [...a.filter((_, i) => !now.includes(was[i])).map((v) => `${at}: removed ${short(v)}`), ...b.filter((_, i) => !was.includes(now[i])).map((v) => `${at}: added ${short(v)}`)];
  }
  return [`${at}: ${a === undefined ? "not set" : short(a)} → ${b === undefined ? "not set" : short(b)}`];
}

/* Showing things */

export function short(v: unknown): string {
  if (v === undefined || v === null || v === "") return "-";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (Array.isArray(v)) return !v.length ? "none" : v.some((x) => typeof x === "object") ? v.length + (v.length === 1 ? " entry" : " entries") : v.join(", ");
  if (isTree(v)) return Object.entries(v).map(([k, x]) => k + "=" + short(x)).join(" ") || "none";
  // Moments are kept in milliseconds, which nobody can read.
  return typeof v === "number" && v > 1.5e12 && v < 5e12 ? time(v) : String(v);
}
const cell = (v: unknown) => { const t = short(v).replace(/\s+/g, " "); return t.length > 48 ? t.slice(0, 47) + "…" : t; };
export function table(rows: Tree[]): string {
  if (!rows.length) return "Nothing here.";
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => rows.some((r) => short(r[k]) !== "-"));
  const text = [columns, ...rows.map((r) => columns.map((k) => cell(r[k])))], wide = columns.map((_, i) => Math.max(...text.map((r) => r[i].length)));
  return text.map((r) => r.map((t, i) => t.padEnd(wide[i])).join("  ").trimEnd()).join("\n");
}
export function view(v: unknown): string {
  if (Array.isArray(v)) return !v.length ? "Nothing here." : v.some(isTree) ? table(v.map((r, i) => ({ "#": i + 1, ...(isTree(r) ? r : { value: r }) }))) : v.map(short).join("\n");
  if (!isTree(v)) return short(v);
  const keys = Object.keys(v), wide = Math.max(0, ...keys.map((k) => k.length));
  return keys.length ? keys.map((k) => `${k.padEnd(wide)}  ${short(v[k])}`).join("\n") : "Nothing here.";
}
export function age(s: number | null): string {
  if (s === null) return "-";
  const d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60;
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : m ? `${m} min` : `${Math.floor(s)} s`;
}
const time = (ms: number) => new Date(ms).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

/* Settings */

const SECTIONS = ["network", "security"];
/** Parts of the network settings that are only there once they are used. */
const UNUSED = ["addressLists", "forwards", "mappings", "nat", "schedules", "services", "steering", "tunnels", "zones"];
function section(typed: string[]): [string, string[]] {
  const at = SECTIONS.find((s) => typed[0] && same(s, typed[0]));
  if (!at) throw Error("Start with network or security. For example: show network ports.");
  return [at, typed.slice(1)];
}
async function settings(at: string, c: Ctx): Promise<unknown> {
  if (at === "network") { const { plan } = c.gateway(); if (!plan) throw Error("The network settings aren’t loaded. Check that the network settings service runs: services."); return plan; }
  if (!c.drafts.security) { const now = (await c.call<{ status: { policy: Tree } }>("/api/security")).status.policy; return (c.drafts.policy = now); }
  return c.drafts.security.now;
}
async function edit(typed: string[], c: Ctx, change: (root: unknown, rest: string[]) => void) {
  const [at, rest] = section(typed), old = await settings(at, c), next = clone(old);
  if (at === "network" && c.gateway().locked) throw Error(c.gateway().state?.pending ? "The last network change isn’t settled. Type keep or undo first." : "The network settings are busy. Try again in a moment.");
  change(next, rest);
  const lines = diff(old, next, [at]);
  if (!lines.length) return c.print("That is how it is already.", "dim");
  if (at === "network") c.gateway().replace(next as Plan);
  else c.drafts.security = { base: c.drafts.security?.base ?? JSON.stringify(old), now: next as Tree };
  c.print(lines.join("\n"));
  c.print("Not applied yet. Type apply when you are done.", "dim");
}
const isEdited = ({ plan, state }: ReturnType<Ctx["gateway"]>) => !!plan && !!state && JSON.stringify(plan) !== JSON.stringify(state.config);
/** What waits to be applied. The gateway checks the network part and says it in words. */
async function waiting(c: Ctx) {
  const network = isEdited(c.gateway()), s = c.drafts.security;
  if (network) { c.print("Network", "dim"); c.print((await c.gateway().act("preview") as Preview).changes.join("\n")); }
  if (s) { c.print("Security", "dim"); c.print(diff(JSON.parse(s.base), s.now).join("\n") || "Nothing changed."); }
  if (!network && !s) c.print("Nothing waits to be applied.", "dim");
  return { network, security: s };
}
const inSettings = (before: string[], c: Ctx): string[] => {
  if (!before.length) return SECTIONS;
  const root: unknown = same(before[0], "network") ? c.gateway().plan : c.drafts.security?.now ?? c.drafts.policy;
  try { const node = follow(root, find(root, before.slice(1))); return [...new Set([...optionsAt(node), ...(before.length === 1 && root && same(before[0], "network") ? UNUSED : [])])].sort(); } catch { return []; }
};

/* Commands */

let known: Service[] = [];
const services = async (c: Ctx) => (known = await c.call<Service[]>("/api/appliance/services"));
/** Reads the names Tab offers. */
export const learn = (c: Ctx) => Promise.allSettled([services(c), settings("security", c)]);
const LOGS = ["casting-monitor", "casting-backup", "kernel", "system"];
const STATE: Record<string, string> = { ok: "Working", names: "Answers, but website names don’t work", down: "No answer", unknown: "Not checked yet" };
const number = (text: string | undefined, usual: number, min: number, max: number) => {
  if (text === undefined) return usual;
  if (!/^\d+$/.test(text) || Number(text) < min || Number(text) > max) throw Error(`Use a number from ${min} to ${max}.`);
  return Number(text);
};
const need = (text: string | undefined, what: string) => { if (!text) throw Error(what); return text; };

export const COMMANDS: Command[] = [
  { name: "status", use: "status", what: "The device, its ports and what needs attention", group: "Look", run: async (_, c) => {
    type Now = { light: { label: string; meaning: string }; problems: { what: string; fix: string }[]; internet: { state: string; latencyMs: number | null }; uptimeSeconds: number; release: string | null; ports: { id: string; role: string; light: string; text: string; devices: number | null }[] };
    const { status: s } = await c.call<{ status: Now }>("/api/appliance");
    c.print(`${s.light.label}. ${s.light.meaning}`, s.problems.length ? "bad" : "good");
    for (const p of s.problems) c.print(`! ${p.what}. ${p.fix}`);
    c.print(view({ Internet: STATE[s.internet.state] + (s.internet.latencyMs === null ? "" : `, ${s.internet.latencyMs} ms`), "On for": age(s.uptimeSeconds), Version: s.release }));
    c.print(table(s.ports.filter((p) => p.light !== "absent").map((p) => ({ port: p.id, use: ROLES[p.role as keyof typeof ROLES] ?? p.role, link: p.text, devices: p.devices }))));
  } },
  { name: "services", use: "services", what: "Everything that runs, since when, and how often it restarted", group: "Look", run: async (_, c) => {
    c.print(table((await services(c)).map((s) => ({ service: s.id, name: s.name, state: s.state, for: age(s.seconds), restarts: s.restarts, "memory MB": s.memoryMb }))));
  } },
  { name: "processes", use: "processes [how many]", what: "The busiest processes, with memory and storage", group: "Look", run: async ([n], c) => {
    type Found = { system: { load: number[]; processors: number; memoryMb: number; memoryFreeMb: number; disks: { place: string; usedPercent: number; freeGb: number }[] }; count: number; processes: { pid: number; name: string; owner: string | null; cpu: number; memoryMb: number; seconds: number }[] };
    const max = number(n, 15, 1, 100), { system: s, count, processes } = await c.call<Found>("/api/appliance/processes");
    c.print(view({ Load: `${s.load.join(", ")} on ${s.processors} processors`, Memory: `${s.memoryFreeMb} MB free of ${s.memoryMb} MB`, ...Object.fromEntries(s.disks.map((d) => ["Storage " + d.place, `${d.usedPercent}% used, ${d.freeGb} GB free`])), Processes: count }));
    c.print(table(processes.slice(0, max).map((p) => ({ pid: p.pid, process: p.name, service: p.owner, "cpu %": p.cpu, "memory MB": p.memoryMb, for: age(p.seconds) }))));
  } },
  { name: "logs", use: "logs <service> [lines] [errors] [follow]", what: "What a service wrote. Follow keeps going until Ctrl+C", group: "Look", more: ["logs portal-service 50", "logs backend errors", "logs system follow", "logs kernel | match port2"],
    options: (before) => (before.length ? ["errors", "follow"] : [...known.map((s) => s.id), ...LOGS]), run: async (args, c) => {
      const service = need(args[0], "Say which service. Type services to see them all."), rest = args.slice(1), odd = rest.find((r) => !/^(\d+|errors|follow)$/i.test(r));
      if (odd) throw Error(`“${odd}” isn’t an option. Use a number of lines, errors or follow.`);
      const errors = rest.some((r) => same(r, "errors")), read = async (lines: number) => (await c.call<{ lines: string[] }>("/api/appliance/logs?" + new URLSearchParams({ service, lines: String(lines), errors: String(errors) }))).lines;
      let lines = await read(number(rest.find((r) => /^\d+$/.test(r)), 40, 1, 2000));
      c.print(lines.join("\n") || "Nothing was written.");
      if (!rest.some((r) => same(r, "follow"))) return;
      c.print("Waiting for new lines. Ctrl+C stops.", "dim");
      for (let last = lines[lines.length - 1]; ; last = lines[lines.length - 1] ?? last) {
        await c.sleep(2000);
        lines = await read(300);
        const added = lines.slice(lines.lastIndexOf(last) + 1);
        if (added.length) c.print(added.join("\n"));
      }
    } },
  { name: "ports", use: "ports", what: "Each socket: its use, link and traffic since the start", group: "Look", run: async (_, c) => {
    const s = await c.call<State>(GATEWAY);
    c.print(table(s.ports.map((p) => { const set = s.config.ports.find((v) => v.portId === p.portId); return { port: p.portId, name: set?.name, use: set && ROLES[set.role], link: p.present ? p.state : "not fitted", speed: p.speed, mac: p.mac, "in MB": p.counters ? Math.round(p.counters.rx / 1048576) : null, "out MB": p.counters ? Math.round(p.counters.tx / 1048576) : null, dropped: p.counters?.drops }; })));
  } },
  { name: "networks", use: "networks", what: "Every network with its addresses and place", group: "Look", run: async (_, c) => c.print(table(networksOf((await c.call<State>(GATEWAY)).config).map((n) => ({ id: n.id, name: n.name, use: ROLES[n.role], addresses: n.subnet, place: placeOf(n), internet: n.internet, off: n.settings.off })))) },
  { name: "lines", use: "lines", what: "Internet lines: which works, which is used, delay and loss", group: "Look", run: async (_, c) => {
    const s = await c.call<State>(GATEWAY);
    c.print(table((s.uplinks?.links ?? []).map((l) => ({ line: l.id, name: s.config.ports.find((p) => p.portId === l.id)?.name, working: l.healthy, used: l.active, address: s.given?.find((g) => g.id === l.id)?.address ?? s.config.ports.find((p) => p.portId === l.id)?.staticWan?.address, "delay ms": l.latency, "jitter ms": l.jitter, "loss %": l.loss }))));
  } },
  { name: "devices", use: "devices", what: "Addresses the gateway has heard from, on every network", group: "Look", run: async (_, c) => c.print(table((await c.call<{ neighbours: Tree[] }>(GATEWAY + "/tables")).neighbours)) },
  { name: "leases", use: "leases", what: "Addresses DHCP gave out, and until when", group: "Look", run: async (_, c) => c.print(table((await c.call<{ leases: { ends: number }[] }>(GATEWAY + "/leases")).leases.map((l) => ({ ...l, ends: new Date(l.ends).toISOString().slice(0, 16).replace("T", " ") + " UTC" })))) },
  { name: "routes", use: "routes", what: "Where the gateway sends traffic now", group: "Look", run: async (_, c) => c.print(table((await c.call<{ routes: Tree[] }>(GATEWAY + "/tables")).routes)) },
  { name: "history", use: "history", what: "Network changes: who, when and what", group: "Look", run: async (_, c) => c.print((await c.call<State>(GATEWAY)).history.slice(0, 20).map((h) => `${time(h.time)}  ${h.actor}  ${h.event}${h.changes.map((v) => "\n    " + v).join("")}`).join("\n") || "No changes yet.") },

  { name: "ping", use: "ping <address or name>", what: "Whether it answers, how fast, and the way to it", group: "Test", run: async ([target], c) => {
    const r = await c.call<{ address: string; sent: number; received: number; averageMs: number | null; hops: (string | null)[] }>(GATEWAY + "/reach", "POST", { target: need(target, "Say what to reach. For example: ping example.com.") });
    c.print(`${r.address}: ${r.received} of ${r.sent} answered${r.averageMs === null ? "" : `, ${r.averageMs} ms on average`}.`, r.received ? "good" : "bad");
    if (r.hops.length) c.print(r.hops.map((h, i) => `${String(i + 1).padStart(3)}  ${h ?? "no answer"}`).join("\n"));
  } },
  { name: "lookup", use: "lookup <name>", what: "The addresses of a website name", group: "Test", run: async ([name], c) => {
    const r = await c.call<{ addresses: string[]; ms: number }>(GATEWAY + "/lookup", "POST", { name: need(name, "Say which name. For example: lookup example.com.") });
    c.print(r.addresses.length ? `${r.addresses.join("\n")}\nin ${r.ms} ms` : "No address found.", r.addresses.length ? undefined : "bad");
  } },
  { name: "test", use: "test", what: "The internet, step by step from the device", group: "Test", run: async (_, c) => { for (const s of await c.call<{ name: string; ok: boolean; detail: string }[]>("/api/appliance/test", "POST", {})) c.print(`${s.ok ? "OK  " : "FAIL"}  ${s.name}: ${s.detail}`, s.ok ? "good" : "bad"); } },
  { name: "capture", use: "capture <port> [seconds] [address]", what: "Records packet headers and saves a file for Wireshark", group: "Test", more: ["capture port2 20", "capture port4 30 10.10.30.15"], options: (before, c) => (before.length ? [] : (c.gateway().plan?.ports ?? []).map((p) => p.portId)), run: async ([port, seconds, address], c) => {
    const portId = need(port, "Say which port. For example: capture port2 20.").toLowerCase(), time = number(seconds, 10, 1, 60);
    c.print(`Recording ${portId} for ${time} seconds.`, "dim");
    const { dataBase64 } = await c.call<{ dataBase64: string }>(GATEWAY + "/capture", "POST", { portId, seconds: time, address });
    c.save(`${portId}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.pcap`, dataBase64);
    c.print("Saved to your downloads. It holds headers only, never pages or passwords.", "good");
  } },

  { name: "show", use: "show <network|security> [where] [json]", what: "Settings, with your edits that aren’t applied", group: "Settings", more: ["show network", "show network rules", "show network port4", 'show network "Guest Wi-Fi"', "show security json"], options: inSettings, run: async (args, c) => {
    const json = args.length > 1 && same(args[args.length - 1], "json"), typed = json ? args.slice(0, -1) : args;
    const [at, rest] = section(typed), root = await settings(at, c);
    if (at === "network" && rest.length === 1 && !step(root, rest[0]) && UNUSED.some((k) => same(k, rest[0]))) return c.print("Nothing here yet.");
    const v = follow(root, find(root, rest));
    c.print(json ? JSON.stringify(v, null, 2) : view(v));
  } },
  { name: "set", use: "set <where> <value>", what: "Changes one setting. Lists use commas", group: "Settings", more: ['set network "Guest Wi-Fi" internet no', "set network port2 pool lease 3600", "set network Offices entries 192.0.2.10,192.0.2.11", "set security threats block"], options: inSettings, run: async (args, c) => {
    if (args.length < 3) throw Error("Say which setting, then its value. For example: set security threats block.");
    await edit(args.slice(0, -1), c, (root, rest) => setAt(root, rest, args[args.length - 1]));
  } },
  { name: "add", use: "add <list> <name=value …>", what: "Adds an entry to a list", group: "Settings", more: ["add network rules name=Printers from=port2 to=port5 protocol=tcp port=9100 action=accept", "add network addressLists name=Offices entries=192.0.2.10", "add network Offices entries 192.0.2.12"], options: inSettings, run: (args, c) => edit(args, c, addAt) },
  { name: "remove", use: "remove <where>", what: "Removes an entry or a setting", group: "Settings", more: ["remove network rules Printers", "remove network rules 3"], options: inSettings, run: (args, c) => edit(args, c, removeAt) },
  { name: "changes", use: "changes", what: "What waits to be applied. The gateway checks it", group: "Settings", run: async (_, c) => { await waiting(c); } },
  { name: "apply", use: "apply", what: "Applies your edits. Network changes undo themselves unless you keep them", group: "Settings", run: async (_, c) => {
    if (c.gateway().state?.pending) throw Error("The last network change isn’t settled. Type keep or undo first.");
    const w = await waiting(c);
    if (!w.network && !w.security) return;
    if (!same(await c.ask("Apply this? Type yes: "), "yes")) return c.print("Nothing was applied. Your edits are still here.", "dim");
    if (w.security) {
      const now = (await c.call<{ status: { policy: Tree } }>("/api/security")).status.policy;
      if (JSON.stringify(now) !== w.security.base) throw Error("Somebody changed the security settings since you began. Type discard, then make your change again.");
      await c.call("/api/security/policy", "PUT", w.security.now);
      delete c.drafts.security;
      c.print("The security settings are applied.", "good");
    }
    if (w.network) { await c.gateway().act("apply"); c.print("The network change is live. Check that staff and guests are online, then type keep.\nWithout it, the change undoes itself in two minutes.", "good"); }
  } },
  { name: "keep", use: "keep", what: "Keeps the network change that was just applied", group: "Settings", run: async (_, c) => { settled(c); await c.gateway().act("confirm"); c.print("Kept.", "good"); } },
  { name: "undo", use: "undo", what: "Takes the network change back now", group: "Settings", run: async (_, c) => { settled(c); await c.gateway().act("revert"); c.print("Undone. The network is as it was.", "good"); } },
  { name: "discard", use: "discard", what: "Forgets edits that aren’t applied", group: "Settings", run: (_, c) => {
    const g = c.gateway();
    if (g.state?.pending) throw Error("A network change is live. Type keep or undo.");
    const had = isEdited(g) || c.drafts.security;
    if (isEdited(g)) g.replace(g.state!.config);
    delete c.drafts.security;
    c.print(had ? "Your edits are gone. Nothing changed on the device." : "There was nothing to forget.", "dim");
  } },

  { name: "restart", use: "restart <service|device>", what: "Restarts one service, or the whole device. Administrators only", group: "Repair", more: ["restart portal-service", "restart device"], options: (before) => (before.length ? [] : [...known.filter((s) => s.restart).map((s) => s.id), "device"]), run: async ([id], c) => {
    need(id, "Say what to restart. Type services to see them all.");
    if (same(id, "device")) {
      if ((await c.ask("TV, casting, Wi-Fi and internet stop for a few minutes. Type RESTART to go on: ")) !== "RESTART") return c.print("Nothing was restarted.", "dim");
      await c.call("/api/appliance/restart", "POST", {});
      return c.print("The device is restarting. This page answers again when it is back.", "good");
    }
    const s = (await services(c)).find((v) => same(v.id, id));
    if (!s) throw Error(`There is no service called ${id}. Type services to see them all.`);
    if (s.restart && !same(await c.ask(`${s.name} stops for a moment. Type yes to restart it: `), "yes")) return c.print("Nothing was restarted.", "dim");
    await c.call(`/api/appliance/services/${encodeURIComponent(s.id)}/restart`, "POST", {});
    c.print(`Restarting ${s.name}.`, "dim");
    for (let waited = 2; waited <= 60; waited += 2) {
      await c.sleep(2000);
      // The main application answers this question itself, so silence only means it isn't back.
      const now = await services(c).then((all) => all.find((v) => v.id === s.id), () => null);
      if (now?.state === "running" && now.seconds !== null && now.seconds <= waited + 3) return c.print(`${s.name} runs again.`, "good");
    }
    c.print(`${s.name} isn’t back after a minute. Type logs ${s.id} errors to see why.`, "bad");
  } },
  { name: "blink", use: "blink [minutes]", what: "Blinks the light, to find the device in a rack", group: "Repair", run: async ([n], c) => { const minutes = number(n, 5, 0, 30); await c.call("/api/appliance/locate", "POST", { minutes }); c.print(minutes ? `The light blinks blue for ${minutes} min.` : "The light is back to normal."); } },

  { name: "api", use: "api <get|post|put|patch|delete> <address> [JSON]", what: "Any request the console’s pages can make: TVs, casting, codes, plans and the rest", group: "Other", more: ["api get dm/devices | match offline", "api get wifi/plans", 'api patch wifi/plans/ID {"name":"Fast"}'], options: (before) => (before.length ? [] : ["get", "post", "put", "patch", "delete"]), run: async ([how, where, body], c) => {
    const method = (how ?? "").toUpperCase();
    if (!/^(GET|POST|PUT|PATCH|DELETE)$/.test(method)) throw Error("Start with get, post, put, patch or delete.");
    const path = "/api/" + need(where, "Say which address. For example: api get wifi/plans.").replace(/^\/?(api\/)?/, "");
    if (/\/\/|\/\.|[\\#\s]|%2e|%2f/i.test(path)) throw Error("That isn’t an address of this console.");
    if (method === "DELETE" && !same(await c.ask("This can’t be undone. Type yes: "), "yes")) return c.print("Nothing was deleted.", "dim");
    const answer = await c.call<unknown>(path, method, body === undefined ? undefined : value(body, ""));
    c.print(answer === undefined || answer === null ? "Done." : Array.isArray(answer) ? view(answer) : JSON.stringify(answer, null, 2));
  } },
  { name: "help", use: "help [command]", what: "This list, or more about one command", group: "Other", options: (before) => (before.length ? [] : COMMANDS.map((v) => v.name)), run: ([name], c) => {
    if (name) { const k = command(name); c.print(`${k.use}\n${k.what}.${k.more ? "\n\n" + k.more.map((m) => "  " + m).join("\n") : ""}`); return; }
    const wide = Math.max(...COMMANDS.map((v) => v.use.length));
    for (const group of ["Look", "Test", "Settings", "Repair", "Other"]) { c.print(group, "dim"); c.print(COMMANDS.filter((v) => v.group === group).map((v) => `  ${v.use.padEnd(wide)}  ${v.what}`).join("\n")); }
    c.print("Tab completes a word, and the up arrow brings back a command. Add | match text to any command to see only some lines, or | not text to hide them.", "dim");
  } },
  { name: "clear", use: "clear", what: "Empties this window", group: "Other", run: (_, c) => c.clear() },
];
const settled = (c: Ctx) => { if (!c.gateway().state?.pending) throw Error("No network change waits for an answer."); };
function command(typed: string): Command {
  const found = COMMANDS.filter((v) => v.name.startsWith(typed.toLowerCase())), exact = found.find((v) => same(v.name, typed));
  if (exact ?? (found.length === 1)) return exact ?? found[0];
  throw Error(found.length ? `Did you mean ${found.map((v) => v.name).join(" or ")}?` : `There is no command “${typed}”. Type help to see them all.`);
}

/** Runs one line. A line that starts with # is a note. */
export async function run(line: string, c: Ctx) {
  if (!line.trim() || line.trim().startsWith("#")) return;
  const all = words(line), pipe = all.indexOf("|"), typed = pipe < 0 ? all : all.slice(0, pipe), filter = pipe < 0 ? [] : all.slice(pipe + 1);
  if (pipe >= 0 && (filter.length !== 2 || !/^(match|not)$/i.test(filter[0]))) throw Error("After | use match or not, and one word or “a quoted text”.");
  if (!typed.length) throw Error("Type a command before |.");
  const wanted = (l: string) => l.toLowerCase().includes(filter[1].toLowerCase()) === same(filter[0], "match");
  await command(typed[0]).run(typed.slice(1), pipe < 0 ? c : { ...c, print: (text, tone) => { const kept = text.split("\n").filter(wanted); if (kept.length) c.print(kept.join("\n"), tone); } });
}

/** What Tab can put at the end of the line. `start` is the line without its last word. */
export function complete(line: string, c: Ctx): { start: string; options: string[] } {
  const last = /(?:"[^"]*|[^\s"|]*)$/.exec(line)![0], start = line.slice(0, line.length - last.length), part = last.replace(/^"/, "").toLowerCase();
  let before: string[], options: string[] = [];
  try { before = words(start); } catch { return { start, options: [] }; }
  if (before.includes("|")) options = before[before.length - 1] === "|" ? ["match", "not"] : [];
  else if (!before.length) options = COMMANDS.map((v) => v.name);
  else try { options = command(before[0]).options?.(before.slice(1), c) ?? []; } catch { /* Not a command, so nothing to complete. */ }
  return { start, options: options.filter((o) => o.toLowerCase().startsWith(part)).map((o) => (/[\s|"]/.test(o) ? `"${o}"` : o)) };
}

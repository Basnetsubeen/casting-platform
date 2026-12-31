import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { CheckResult } from "./alerts/engine.js";
import { requireSignedIn } from "./auth.js";
import type { HostAnswer } from "./host-service.js";
import { permissionsFor, type Permission } from "./permissions.js";
import { zodMessage } from "./zod-message.js";

export type ReviewProduct = "security" | "gateway" | "casting" | "iptv" | "staff";
export interface ReviewItem {
  id: string; product: ReviewProduct; title: string; detail: string; at: number; level: "critical" | "warning";
  /** What a person needs to decide, such as the device, its address and what it did. */
  facts: { label: string; value: string }[];
  /** The recommended one first. */
  choices: { id: string; label: string; does: string; danger?: boolean }[];
  /** Someone decided to leave it as it is. */
  settled?: { by: string; at: number; note: string };
  /** For emails and the hub: never a guest, a device or an address. */
  alert: string;
}
export interface Past { id: string; at: number; by: string; product: ReviewProduct; title: string; decision: string; note: string; /** The platform put a fault right without anyone. */ fixed?: true }
export interface ReviewSource {
  id: string; name: string; needs: Permission; kind: "security" | "iptv" | "service";
  list: () => Promise<{ items: ReviewItem[]; past: Past[] }>;
  decide: (id: string, choice: string, who: { id: string; name: string }, note: string) => Promise<void>;
}
export class Refused extends Error { constructor(readonly status: number, message: string) { super(message); } }

const body = z.strictObject({ id: z.string().min(1).max(200), choice: z.string().min(1).max(40), note: z.string().trim().max(500).default("") });

/** Everything the platform did by itself and that waits for a person, from every product. */
export function registerReview(app: FastifyInstance, sources: ReviewSource[]) {
  const read = async (wanted: ReviewSource[]) => {
    const parts = await Promise.allSettled(wanted.map((s) => s.list()));
    return wanted.map((source, i) => {
      const p = parts[i];
      if (p.status === "rejected") app.log.debug({ error: p.reason, source: source.id }, "a review source did not answer");
      return { source, found: p.status === "fulfilled" ? p.value : null };
    });
  };
  app.get("/api/ops/review", { preHandler: requireSignedIn }, async (req, reply) => {
    const mine = permissionsFor(req.account!.role), parts = await read(sources.filter((s) => mine.includes(s.needs)));
    const items = parts.flatMap(({ source, found }) => (found?.items ?? []).map(({ alert: _alert, ...i }) => ({ ...i, source: source.id })));
    // A source that didn't answer may be holding something, so it is named instead of counted as nothing.
    const missing = parts.filter((p) => !p.found).map((p) => p.source.name);
    reply.header("Cache-Control", "no-store");
    if ((req.query as { brief?: string }).brief === "1") return { waiting: items.filter((i) => !i.settled).length, missing };
    return { missing, items: items.sort((a, b) => Number(!!a.settled) - Number(!!b.settled) || Number(b.level === "critical") - Number(a.level === "critical") || a.at - b.at),
      past: parts.flatMap((p) => p.found?.past ?? []).sort((a, b) => b.at - a.at).slice(0, 100) };
  });
  app.post("/api/ops/review/:source", { preHandler: requireSignedIn }, async (req, reply) => {
    const source = sources.find((s) => s.id === (req.params as { source: string }).source);
    if (!source) return reply.notFound("Not found");
    if (!permissionsFor(req.account!.role).includes(source.needs)) return reply.forbidden("Your role doesn't include this");
    const b = body.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    try { await source.decide(b.data.id, b.data.choice, { id: req.account!.id, name: req.account!.username }, b.data.note); }
    catch (error) { if (error instanceof Refused) return reply.code(error.status).send({ message: error.message }); throw error; }
    return reply.code(204).send();
  });
  /** One alert for each thing that waits, so the usual emails and reminders cover it. */
  async function check(): Promise<CheckResult> {
    const result: CheckResult = { conditions: [], skipped: [] };
    for (const { source, found } of await read(sources)) {
      const prefix = `review:${source.id}:`;
      if (!found) { result.skipped.push(prefix); continue; }
      const waiting = found.items.filter((i) => !i.settled);
      for (const i of waiting.slice(0, 20)) result.conditions.push({ key: prefix + createHash("sha256").update(i.id + i.at).digest("hex").slice(0, 16), kind: source.kind, severity: i.level, title: i.alert,
        detail: "It stays this way until someone decides. Open Review in the console.", page: "review" });
    }
    return result;
  }
  /** Faults put right without anyone between two moments, for the monthly report. Null when a source can't be read. */
  async function mended(from: number, to: number) {
    const parts = await read(sources.filter((s) => s.kind !== "security"));
    if (parts.some((p) => !p.found)) return null;
    const done = parts.flatMap((p) => p.found!.past).filter((p) => p.fixed && p.at >= from && p.at < to), n = (product: ReviewProduct) => done.filter((p) => p.product === product).length;
    return { mendedCasting: n("casting"), mendedTv: n("iptv"), mendedNetwork: n("gateway") };
  }
  return { check, mended };
}

const hold = z.looseObject({ mac: z.string(), ip: z.string().nullable(), until: z.number().nullable(), by: z.enum(["staff", "automatic"]), reason: z.string(), at: z.number(), network: z.string().nullable(), signal: z.string(),
  kept: z.object({ at: z.number(), by: z.string(), note: z.string() }).optional() });
const statusShape = z.looseObject({
  containmentPending: z.boolean().optional(),
  networks: z.array(z.looseObject({ id: z.string(), name: z.string().nullish(), mayOpen: z.boolean() })), isolated: z.array(hold),
  certificate: z.object({ until: z.number(), signedBy: z.string().nullish() }).nullish(), policy: z.looseObject({ tls: z.looseObject({ networks: z.array(z.string()) }) }).optional().catch(undefined),
  // Missing on an appliance whose security service wasn't upgraded with this console.
  waiting: z.array(z.object({ id:z.uuid().optional(), mac: z.string(), network: z.string(), ip: z.string().nullable(), at: z.number(), last: z.number() })).default([]),
  decided: z.array(z.object({ at: z.number(), by: z.string(), decision: z.string(), mac: z.string(), reason: z.string(), network: z.string().nullable(), note: z.string(), held: z.number() })).default([]),
});
const threatsShape = z.object({ threats: z.array(z.looseObject({ title: z.string(), last: z.number(), count: z.number(), device: z.looseObject({ mac: z.string().nullish() }), outgoing: z.boolean() })) });
const DAY = 86_400_000;
const SAID: Record<string, string> = { contain: "Automatic containment requested", expired: "Timed isolation expired", release: "Let back in", trust: "Let back in and trusted", keep: "Kept out", temporary:"Allowed for one hour", revoke:"Approval withdrawn", lapsed:"Temporary approval expired", admit: "Allowed on the network", refuse: "Kept off the network" };
export const span = (ms: number) => { const m = Math.max(1, Math.round(ms / 60_000)); return m < 60 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`; };

/** Devices the security engine cut off, and new ones waiting at the door. */
export function securityReview(call: (path: string, method?: string, body?: unknown) => Promise<HostAnswer>, names: () => Promise<Map<string, string>>, now = Date.now): ReviewSource {
  const get = async (path: string) => { const { status, body } = await call(path); if (status !== 200) throw new Error("security-service answered " + status); return body; };
  return {
    id: "security", name: "Security", needs: "network.manage", kind: "security",
    async list() {
      const [status, events, known] = await Promise.all([get("/status").then((v) => statusShape.parse(v)), get("/events").then((v) => threatsShape.parse(v).threats), names().catch(() => new Map<string, string>())]);
      const where = (id: string | null) => { const n = status.networks.find((x) => x.id === id); return n?.name || (id ? id.replace(/^port/, "Port ").replace(/^vlan/, "VLAN ") : "Unknown network"); };
      const about = (mac: string, ip: string | null, network: string | null) => [{ label: "Device", value: known.get(mac.toLowerCase()) ?? "Not named" }, { label: "Hardware address", value: mac }, ...(ip ? [{ label: "Address", value: ip }] : []), { label: "Network", value: where(network) }];
      const items: ReviewItem[] = status.isolated.map((d) => {
        const did = events.filter((t) => t.outgoing && t.device.mac?.toLowerCase() === d.mac).sort((a, b) => b.last - a.last).slice(0, 4);
        return {
          id: "hold/" + d.mac, product: "security", at: d.at, level: "critical", title: d.reason,
          detail: status.containmentPending ? "Firewall update pending. Verify containment on the gateway." : d.until === null ? "Cut off from the internet, the hotel’s networks and this gateway until you decide." : `Cut off now. It comes back by itself in ${span(d.until - now())}.`,
          facts: [...about(d.mac, d.ip, d.network), ...(did.length ? [{ label: "What it did", value: did.map((t) => (t.count > 1 ? `${t.title} (${t.count} times)` : t.title)).join("\n") }] : [])],
          choices: [...(d.kept && d.until === null ? [] : [{ id: "keep", label: "Keep it out", does: "It stays cut off, and leaves this list." }]),
            { id: "release", label: "Let it back in", does: "It works again now. A new attack cuts it off again." },
            { id: "trust", label: "Let it in and trust it", does: "It is never cut off by itself again. Threats are still reported.", danger: true }],
          ...(d.kept ? { settled: d.kept } : {}), alert: status.containmentPending ? "Confirm device isolation on the gateway" : "A device was cut off and waits for review",
        };
      });
      for (const w of status.waiting) items.push({
        id: "new/" + w.mac + "/" + (w.id ?? "upgrade"), product: "gateway", at: w.at, level: "warning", title: "A new device wants to join " + where(w.network), detail: w.id ? "Only DHCP is allowed until approved. Approval is specific to this network." : "Update the security service to review network-specific approvals.",
        facts: [...about(w.mac, w.ip, w.network), { label: "Last tried", value: span(now() - w.last) + " ago" }],
        choices: w.id ? [
          { id:"temporary", label:"Allow for 1 hour", does:"Access expires automatically on this network." },
          { id:"admit", label:"Allow until revoked", does:"Access is limited to this network. Review it under Automatic actions.", danger:true },
          { id:"refuse", label:"Block everywhere", does:"It is cut off on every network.", danger:true }
        ] : [],
        alert: "A new device waits for approval",
      });
      const signed = status.policy?.tls.networks.length ? status.certificate : null, days = signed ? Math.ceil((signed.until - now()) / DAY) : Infinity;
      if (days <= 30) items.push({
        id: "certificate", product: "security", at: signed!.until - 30 * DAY, level: days <= 7 ? "critical" : "warning", title: `The SSL inspection certificate ${days <= 0 ? "has ended" : `ends in ${days} ${days === 1 ? "day" : "days"}`}`,
        detail: "After that day every website shows a warning on the networks it opens. " + (signed!.signedBy ? "Get a new request signed" : "Make a new one and install it on the devices") + ", under Security, SSL inspection.",
        facts: [{ label: "Until", value: new Date(signed!.until).toISOString().slice(0, 10) }, ...(signed!.signedBy ? [{ label: "Signed by", value: signed!.signedBy }] : [])],
        // Nothing to decide: a new certificate takes this off the list.
        choices: [], alert: days <= 0 ? "The SSL inspection certificate has ended" : "The SSL inspection certificate ends soon",
      });
      return { items, past: status.decided.map((d) => ({ id: `security/${d.mac}/${d.network}/${d.at}/${d.decision}`, at: d.at, by: d.by, product: ["Network access","New device"].includes(d.reason) ? "gateway" as const : "security" as const, title: `${known.get(d.mac.toLowerCase()) ?? d.mac}: ${d.reason}${d.network ? " · " + d.network : ""}`, decision: SAID[d.decision] ?? d.decision, note: d.note })) };
    },
    async decide(id, choice, who, note) {
      const [what, mac, ticket, extra] = id.split("/");
      const at = what === "hold" && !ticket && ["release", "trust", "keep"].includes(choice) ? ["/holds/", { decision: choice }] as const : what === "new" && z.uuid().safeParse(ticket).success && ["admit","temporary","refuse"].includes(choice) ? ["/waiting/", { id:ticket, decision:choice }] as const : null;
      if (!at || !mac || extra !== undefined) throw new Refused(400, "Choose one of the answers shown.");
      const { status, body } = await call(at[0] + encodeURIComponent(mac), "POST", { ...at[1], by: who.name, note }).catch(() => { throw new Refused(502, "The security service isn't running."); });
      if (status !== 200) throw new Refused(status === 404 ? 409 : status, status === 404 ? "Someone already decided this. Reload the page." : (body as { message?: string })?.message ?? "It did not work. Try again.");
    },
  };
}

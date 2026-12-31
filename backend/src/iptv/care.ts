import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import { Refused, span, type Past, type ReviewItem, type ReviewSource } from "../review.js";
import { zodMessage } from "../zod-message.js";
import type { ProbeHealth } from "./health.js";

const ID = "iptv-care", MIN = 60_000, DAY = 86_400_000;
/** Off the list after ten minutes without a picture, back after five with one. */
const DEAD = 10 * MIN, ALIVE = 5 * MIN;
/** Above this share it is the headend or the network, and an empty TV list would only hide that. */
const MOST = 0.3;
interface Sender { ok: string[]; no: string[]; strange?: { address: string; at: number } }
interface Kept { on: boolean; guard: boolean; hidden: Record<string, { at: number }>; shown: Record<string, number>; senders: Record<string, Sender>; past: Past[] }
const START: Kept = { on: false, guard: false, hidden: {}, shown: {}, senders: {}, past: [] };
type Station = { id: string; number: number; name: string; kind: string; source: string; backupSource: string | null };
type Health = Pick<ProbeHealth, "view" | "probeStale" | "interfaceFound" | "senders">;

const load = async (db: PrismaClient): Promise<Kept> => ({ ...START, ...((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload as Partial<Kept> | undefined) });
/** Channels no guest is offered now, because there is nothing to watch or the picture may not be the hotel's. */
export async function offList(db: PrismaClient): Promise<string[]> {
  const k = await load(db);
  return k.on ? Object.keys(k.hidden) : [];
}
/** The senders a stream may come from. Empty when the hotel doesn't check, or none was learned. */
export async function sendersOf(db: PrismaClient) { const k = await load(db); return (source: string) => (k.guard ? k.senders[source]?.ok ?? [] : []); }

export function registerChannelCare(app: FastifyInstance, db: PrismaClient, health: Health, attack: (ip: string) => Promise<unknown>, now: () => number = Date.now) {
  const save = async (k: Kept) => { const payload = JSON.parse(JSON.stringify({ ...k, past: k.past.slice(0, 50) })); await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload }, update: { payload } }); };
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T,>(work: () => Promise<T>): Promise<T> => { const run = queue.then(work); queue = run.catch(() => undefined); return run; };
  const since = new Map<string, { dead: boolean; at: number; last:number; pair:string }>();
  let unverified = 0;
  let held = false;
  const channels = (): Promise<Station[]> => db.iptvChannel.findMany({ where: { isActive: true }, orderBy: { number: "asc" }, select: { id: true, number: true, name: true, kind: true, source: true, backupSource: true } });
  const log = (k: Kept, title: string, decision: string, by = "Aurora", note = "", fixed?: true) => k.past.unshift({ id: `${title}/${now()}`, at: now(), by, product: "iptv", title, decision, note, fixed });

  const round = () => serial(async () => {
    const k = await load(db);
    held = false;
    unverified = 0;
    if (!k.on) since.clear();
    if (!k.on && !k.guard) return;
    // Without a probe that works and an interface that exists, silence says nothing about a channel.
    if (health.probeStale() || health.interfaceFound() !== true) { since.clear(); return; }
    const all = await channels(), before = JSON.stringify(k), dead: Station[] = [];
    if (k.on) {
      for (const c of all) {
        const v = health.view(c), gone = v.primary.status === "unhealthy" && (!v.backup || v.backup.status === "unhealthy"), works = v.primary.status === "healthy" || v.backup?.status === "healthy";
        // Repeated reads of a frozen probe cannot prove an outage or a recovery.
        // Both inputs must be down, but either one can prove service is back.
        const times = [v.primary,v.backup].flatMap(h =>
          h?.checkedAt && (gone || h.status === "healthy") ? [Date.parse(h.checkedAt)] : []);
        const sample = gone ? Math.min(...times) : Math.max(...times);
        if ((!gone && !works) || (gone && times.length !== (v.backup ? 2 : 1)) ||
            !Number.isFinite(sample) || sample > now()+10000 || now()-sample > 90000) {
          since.delete(c.id); unverified++; continue;
        }
        const pair = JSON.stringify([c.kind,c.source,c.backupSource]);
        const s = since.get(c.id);
        if (!s || s.dead !== gone || s.pair !== pair || sample < s.last || sample-s.last > 150000)
          since.set(c.id, { dead: gone, at: sample, last:sample, pair });
        else s.last=sample;
        const lasted = sample - since.get(c.id)!.at;
        if (gone && lasted >= DEAD && !k.hidden[c.id] && !(now() - (k.shown[c.id] ?? 0) < DAY)) dead.push(c);
        if (works && lasted >= ALIVE && k.hidden[c.id]) { delete k.hidden[c.id]; log(k, `${c.number} ${c.name}`, "Back on the TVs, the picture returned", undefined, undefined, true); }
      }
      const here = new Set(all.map((c) => c.id));
      for (const id of since.keys()) if (!here.has(id)) since.delete(id);
      for (const id of Object.keys(k.hidden)) if (!here.has(id)) delete k.hidden[id];
      for (const [id, at] of Object.entries(k.shown)) if (!here.has(id) || now() - at >= DAY) delete k.shown[id];
      // A small radio lineup can disappear even when the overall threshold is safe.
      const visible = new Map<string,number>();
      for (const c of all) {
        if (!visible.has(c.kind)) visible.set(c.kind,0);
        if (!k.hidden[c.id]) visible.set(c.kind,visible.get(c.kind)!+1);
      }
      for (const c of all) if (!visible.get(c.kind) && k.hidden[c.id]) {
        delete k.hidden[c.id];
        log(k, c.name, "Restored after the lineup shrank");
        visible.set(c.kind,1);
      }
      for (const c of dead) visible.set(c.kind,visible.get(c.kind)!-1);
      held = dead.length>0 && (Object.keys(k.hidden).length + dead.length > Math.floor(all.length * MOST)
        || [...visible.values()].some(n => n <= 0));
      if (!held) for (const c of dead) k.hidden[c.id] = { at: now() };
    }
    if (k.guard) {
      const used = new Set(all.flatMap((c) => [c.source, ...(c.backupSource ? [c.backupSource] : [])]));
      for (const source of Object.keys(k.senders)) if (!used.has(source)) delete k.senders[source];
      for (const source of used) {
        const seen = health.senders(source);
        if (!seen.length) continue;
        const s = k.senders[source];
        // The first one heard is taken as the hotel's own, which is why staff see the list when they turn this on.
        if (!s) { if (seen.length === 1) k.senders[source] = { ok: seen, no: [] }; continue; }
        const strange = seen.find((ip) => !s.ok.includes(ip));
        if (!strange) { if (s.strange && now() - s.strange.at > DAY) delete s.strange; continue; }
        if (s.no.includes(strange)) { await attack(strange).catch(() => undefined); continue; }
        if (s.strange?.address !== strange) s.strange = { address: strange, at: now() };
      }
    }
    if (JSON.stringify(k) !== before) await save(k);
  });

  const may = { preHandler: requirePermission("content.manage") }, root = "/api/admin/iptv/care";
  app.get(root, may, async (_req, reply) => {
    const k = await load(db), all = await channels(), of = (id: string) => all.find((c) => c.id === id);
    return reply.header("Cache-Control", "no-store").send({ on: k.on, guard: k.guard, held: k.on && held, unverified: k.on ? unverified : 0, learned: Object.keys(k.senders).length, sources: new Set(all.flatMap((c) => [c.source, ...(c.backupSource ? [c.backupSource] : [])])).size,
      hidden: Object.entries(k.hidden).flatMap(([id, h]) => { const c = of(id); return c ? [{ id, number: c.number, name: c.name, at: h.at }] : []; }) });
  });
  app.put(root, may, async (req, reply) => {
    const b = z.strictObject({ on: z.boolean(), guard: z.boolean() }).safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    // Turned off, everything returns to the list. Turned on again, the senders are learned afresh.
    await serial(async () => { const k = await load(db); await save({ ...k, ...b.data, ...(b.data.on ? {} : { hidden: {}, shown: {} }), ...(b.data.guard ? {} : { senders: {} }) }); });
    void round().catch((error: unknown) => app.log.warn({ error }, "Channel care failed"));
    return b.data;
  });
  const review: ReviewSource = {
    id: "iptv", name: "TV channels", needs: "content.manage", kind: "iptv",
    async list() {
      const k = await load(db), all = await channels(), items: ReviewItem[] = [];
      if (k.on) for (const [id, h] of Object.entries(k.hidden)) {
        const c = all.find((x) => x.id === id);
        if (c) items.push({ id: "dark/" + id, product: "iptv", at: h.at, level: "warning", title: `${c.number} ${c.name} is off the guest list`, detail: `No signal from ${c.backupSource ? "either of its sources" : "its source"}. It returns after five minutes of verified reception.`,
          facts: [{ label: "Hidden for", value: span(now() - h.at) }, { label: "Backup source", value: c.backupSource ? "Also without a picture" : "None set" }],
          choices: [{ id: "show", label: "Show it anyway", does: "Guests see it in the list for a day, even without a picture." }], alert: "A TV channel has no picture and was taken off the guest list" });
      }
      if (k.guard) for (const [source, s] of Object.entries(k.senders)) {
        const c = all.find((x) => x.source === source || x.backupSource === source);
        if (c && s.strange) items.push({ id: "sender/" + c.id + (c.source === source ? "/main" : "/backup"), product: "iptv", at: s.strange.at, level: "critical", title: `Another device sends a picture on ${c.number} ${c.name}`,
          detail: "Phones, Samsung and Android TVs only play the sender this hotel knows. LG TVs that play the stream directly may show the other one.",
          facts: [{ label: "Known sender", value: s.ok.join(", ") }, { label: "New sender", value: s.strange.address }],
          choices: [{ id: "block", label: "Not ours", does: "It is reported as an attack, and cut off if your security settings say so." }, { id: "accept", label: "It is ours", does: "Both senders are accepted from now on.", danger: true }], alert: "An unknown device sends a picture on a TV channel" });
      }
      return { items, past: k.past };
    },
    decide: async (id, choice, who, note) => {
      const [what, channel, which] = id.split("/");
      if (![`dark/${channel}`, `sender/${channel}/main`, `sender/${channel}/backup`].includes(id)) throw new Refused(400, "Choose one of the answers shown.");
      const c = (await channels()).find((x) => x.id === channel);
      const strange = await serial(async () => {
        const k = await load(db), gone = () => { throw new Refused(409, "This is already settled. Reload the page."); };
        if (!c) return gone();
        const title = `${c.number} ${c.name}`;
        if (what === "dark" && choice === "show") {
          if (!k.hidden[c.id]) return gone();
          delete k.hidden[c.id]; k.shown[c.id] = now(); log(k, title, "Shown anyway", who.name, note); await save(k); return null;
        }
        const s = what === "sender" ? k.senders[(which === "main" ? c.source : c.backupSource) ?? ""] : undefined;
        if (what === "sender" && !s?.strange) return gone();
        if (!s?.strange || !["accept", "block"].includes(choice)) throw new Refused(400, "Choose one of the answers shown.");
        const { address } = s.strange;
        s[choice === "accept" ? "ok" : "no"].push(address); delete s.strange;
        log(k, `${title}: sender ${address}`, choice === "accept" ? "Accepted" : "Not ours", who.name, note); await save(k);
        return choice === "block" ? address : null;
      });
      if (strange) await attack(strange).catch(() => { throw new Refused(502, "Saved, but the security service could not be told. Cut the device off under Security."); });
    },
  };
  return { round, review, start() { const timer = setInterval(() => void round().catch((error: unknown) => app.log.warn({ error }, "Channel care failed")), MIN); timer.unref(); return timer; } };
}

import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { Refused, span, type Past, type ReviewItem, type ReviewSource } from "./review.js";
import { zodMessage } from "./zod-message.js";

const ID = "change-watch", MIN = 60_000, LAST = 30 * MIN, DAY = 24 * 60 * MIN, A_DAY = 2;
/** When the pretend guest is asked to test again, in minutes after the change was kept. */
const TESTS = [0, 4, 12, 25];
/** What was seen before a change is too old after this, such as when the backend was stopped. */
const FRESH = 15 * MIN;
type Version = { id: string; time: number; actor: string | null; changes: string[]; current: boolean };
type Network = { id: string; name: string; state: "ok" | "failed" | "skipped"; say: string; checks: { id: string; ok: boolean | null; say: string }[] };
export type GuestReport = { at: number; networks: Network[] } | null;
type Answer = { status: number; body: unknown };
export interface ChangeHands {
  gateway: () => Promise<{ config: unknown; base: string; pending: { id: string } | null; uplinks: { error: string | null; links: { healthy: boolean }[] } }>;
  versions: () => Promise<Version[]>;
  plan: (id: string) => Promise<unknown>;
  order: (command: { action: "apply" | "confirm" | "revert"; actor: string; base: string; plan?: unknown; changeId?: string }) => Promise<Answer>;
  /** What the pretend guest found last. */
  guests: () => Promise<GuestReport>;
  test: () => Promise<unknown>;
  /** Chromecasts that answer now. They have no switch, so they stay on when a guest leaves. Null when not known. */
  casts: () => Promise<number | null>;
  wait?: (ms: number) => Promise<unknown>;
}
type Seen = { at: number; guests: string[]; casts: number | null; internet: boolean | null };
type Watch = {
  id: string; at: number; actor: string; changes: string[]; /** The settings in force before it. Saved versions miss what a restored backup or the first start put there. */ back: unknown; before: Seen | null;
  /** Tests asked for since `from`, and the networks that failed in the last one. */ from: number; tests: number; last: { at: number; bad: string[] };
  /** Rounds in a row without internet, and with too few Chromecasts. */ out: number; few: number;
  hurt: { guests: string[]; casts: boolean; internet: boolean }; worse: string[];
  state: "watching" | "worse" | "undo" | "going" | "after" | "no-help" | "again"; by?: string; why?: string; tried?: boolean;
};
type Result = { at: number; state: "fine" | "unknown" | "kept" | "undone" | "no-help" | "replaced"; worse?: string[]; saw?: { guests: number; casts: number | null; internet: boolean | null } };
interface Kept { on: boolean; seen: string | null; watch: Watch | null; results: Record<string, Result>; undone: string[]; auto: number[]; past: Past[] }
const print = (plan: unknown) => createHash("sha256").update(JSON.stringify(plan)).digest("hex");
const said = (a: Answer) => (a.body as { message?: string } | null)?.message ?? "The gateway did not answer.";

/**
 * A network change can look fine to the person who made it, and still take the internet from guests or the Chromecasts from the rooms.
 * This compares the half hour after every change with the time before it, and can put the settings before back.
 */
export function registerChangeWatch(app: FastifyInstance, db: PrismaClient, hands: ChangeHands, now: () => number = Date.now) {
  const load = async (): Promise<Kept> => ({ on: false, seen: null, watch: null, results: {}, undone: [], auto: [], past: [], ...((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload as Partial<Kept> | undefined) });
  const save = async (k: Kept) => {
    const results = Object.fromEntries(Object.entries(k.results).sort(([, a], [, b]) => b.at - a.at).slice(0, 40));
    const payload = JSON.parse(JSON.stringify({ ...k, results, past: k.past.slice(0, 50), undone: k.undone.slice(-40) }));
    await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload }, update: { payload } });
  };
  let queue: Promise<unknown> = Promise.resolve(), calm: Seen | null = null, known: { at: number; plan: unknown } | null = null;
  const serial = <T,>(work: () => Promise<T>): Promise<T> => { const run = queue.then(work); queue = run.catch(() => undefined); return run; };
  const wait = hands.wait ?? ((ms: number) => new Promise((done) => setTimeout(done, ms)));
  const log = (k: Kept, w: Watch, by: string, decision: string, note = w.worse.join(" "), fixed = false) => k.past.unshift({ id: `${w.id}/${now()}/${k.past.length}`, at: now(), by, product: "gateway", title: `A network change by ${w.actor} made something worse`, decision, note, ...(fixed && { fixed: true as const }) });
  const end = (k: Kept, w: Watch, state: Result["state"]) => {
    k.results[w.id] = { at: now(), state, ...(w.worse.length && { worse: w.worse }), ...(w.before && { saw: { guests: w.before.guests.length, casts: w.before.casts, internet: w.before.internet } }) };
    k.watch = null;
  };
  /** A full address list is the evening's fault, not the change's. */
  const broken = (n: Network) => n.state === "failed" && n.checks.some((c) => c.ok === false && c.id !== "space");
  const few = (before: number | null, casts: number | null) => before !== null && casts !== null && before - casts >= Math.max(3, before * 0.3);
  const look = async (links: Awaited<ReturnType<ChangeHands["gateway"]>>["uplinks"]) => {
    const [report, casts] = await Promise.all([hands.guests().catch(() => null), hands.casts().catch(() => null)]);
    return { report, casts, internet: links.error || !links.links.length ? null : links.links.some((l) => l.healthy) };
  };
  type Look = Awaited<ReturnType<typeof look>>;
  const ask = async (w: Watch) => { if (w.tests < TESTS.length && now() - w.from >= TESTS[w.tests] * MIN) { w.tests++; await hands.test().catch(() => undefined); } };
  const restart = (w: Watch) => Object.assign(w, { from: now(), tests: 0, last: { at: 0, bad: [] }, out: 0, few: 0 });

  /** What is worse than before the change. Everything has to show more than once. */
  async function compare(w: Watch, { report, casts, internet }: Look) {
    const b = w.before!;
    if (report && report.at > Math.max(w.from, w.last.at)) {
      const bad = report.networks.filter((n) => b.guests.includes(n.id) && broken(n)), twice = bad.filter((n) => w.last.bad.includes(n.id));
      if (bad.length && !twice.length) await hands.test().catch(() => undefined);
      w.last = { at: report.at, bad: bad.map((n) => n.id) };
      if (twice.length) { w.hurt.guests = twice.map((n) => n.id); w.worse.push(...twice.map((n) => `${n.name}: ${n.say}`)); }
    }
    // Not knowing is no bad sign, and no good one either.
    if (internet !== null) w.out = b.internet && !internet ? w.out + 1 : 0;
    if (casts !== null) w.few = few(b.casts, casts) ? w.few + 1 : 0;
    if (w.out >= 3) { w.hurt.internet = true; w.worse.push("No internet line works."); }
    if (w.few >= 5) { w.hurt.casts = true; w.worse.push(`${b.casts! - casts!} of ${b.casts} Chromecasts stopped answering.`); }
  }
  const well = (w: Watch, { report, casts, internet }: Look) => (!w.hurt.internet || internet === true) && (!w.hurt.casts || (casts !== null && !few(w.before!.casts, casts)))
    && (!w.hurt.guests.length || (!!report && report.at > w.from && w.hurt.guests.every((id) => report.networks.some((n) => n.id === id && !broken(n) && n.state !== "skipped"))));

  /** Puts kept settings in force. The gateway undoes them by itself unless this says they work. Returns why not. */
  async function install(k: Kept, plan: unknown, actor: string): Promise<string | null> {
    if (!plan) return "Those settings are no longer kept on the gateway.";
    const applied = await hands.order({ action: "apply", actor, base: (await hands.gateway()).base, plan });
    if (applied.status !== 200) return said(applied);
    const { base, pending } = applied.body as { base: string; pending: { id: string } };
    let answer = applied;
    // A line needs a moment to come up. The gateway waits two minutes in all.
    for (let i = 0; i < 18; i++) {
      answer = await hands.order({ action: "confirm", actor, base, changeId: pending.id });
      if (answer.status === 200) { k.seen = (await hands.versions())[0]?.id ?? k.seen; return null; }
      await wait(5000);
    }
    await hands.order({ action: "revert", actor, base, changeId: pending.id });
    return said(answer);
  }
  async function goBack(k: Kept, w: Watch, by: string) {
    Object.assign(w, { state: "going", by }); await save(k);
    const changed = await hands.plan(w.id), problem = await install(k, w.back, by).catch((error: Error) => error.message);
    if (problem === null) { k.undone.push(print(changed)); Object.assign(restart(w), { state: "after" }); await ask(w); return; }
    Object.assign(w, { state: "worse", tried: true, why: w.hurt.internet && !w.hurt.guests.length && !w.hurt.casts
      ? "The internet was still away with the settings before, so the change is probably not the cause. It is in force again. Check the internet line." : `Going back did not work, so the change is still in force. ${problem}` });
  }

  const round = () => serial(async () => {
    const answer = await Promise.all([hands.gateway(), hands.versions()]).catch(() => null);
    // Without the gateway nothing is known, and nothing can be put back.
    if (!answer) return;
    const [state, versions] = answer, k = await load(), newest = versions[0];
    // Someone is trying a change. Only what was seen before it counts.
    if (state.pending) return;
    if (k.seen === null) { k.seen = newest?.id ?? ""; await save(k); }
    const before = JSON.stringify(k);
    if (newest?.current && newest.id !== k.seen) {
      const earlier = k.watch?.before ?? (calm && newest.time - calm.at < FRESH ? calm : null);
      // More than one change since the last look: the version between them is the one before.
      const back = versions[1]?.id === k.seen || !versions[1] || k.seen === "" ? (known && newest.time - known.at < FRESH ? known.plan : null) : await hands.plan(versions[1].id);
      if (k.watch) end(k, k.watch, "replaced");
      k.seen = newest.id;
      k.watch = { id: newest.id, at: newest.time, actor: newest.actor ?? "someone", changes: newest.changes, back, before: earlier, from: newest.time, tests: 0, last: { at: 0, bad: [] }, out: 0, few: 0, hurt: { guests: [], casts: false, internet: false }, worse: [], state: "watching" };
    }
    known = { at: now(), plan: state.config };
    const w = k.watch, seen = await look(state.uplinks);
    if (!w) calm = { at: now(), guests: (seen.report?.networks ?? []).filter((n) => n.state === "ok").map((n) => n.id), casts: seen.casts, internet: seen.internet };
    else if (w.state === "watching") {
      if (w.before) { await compare(w, seen); if (!w.worse.length) await ask(w); }
      if (w.worse.length) {
        k.auto = k.auto.filter((at) => now() - at < DAY);
        const insisted = k.undone.includes(print(await hands.plan(w.id)));
        if (k.on && w.back && !insisted && k.auto.length < A_DAY) { k.auto.push(now()); await goBack(k, w, "Aurora"); }
        else Object.assign(w, { state: "worse", why: !k.on ? "The change is still in force." : insisted ? "The same settings were put back once already, and someone chose them again. So they stay until you decide." : !w.back ? "The settings before it are not known for certain. Choose a saved version under Network, Change history." : "Two changes were put back today already, so this one waits for you." });
      } else if (now() - w.at >= LAST) end(k, w, w.before ? "fine" : "unknown");
    } else if (w.state === "undo") await goBack(k, w, w.by!);
    else if (w.state === "going") Object.assign(w, { state: "worse", tried: true, why: "Going back was interrupted by a restart. Look at the change history before you try again." });
    else if (w.state === "after") {
      if (well(w, seen)) { log(k, w, w.by!, "Went back to the settings before, and it works again", undefined, w.by === "Aurora"); end(k, w, "undone"); }
      else if (now() - w.from >= 10 * MIN) { log(k, w, w.by!, "Went back to the settings before, but it did not help"); w.state = "no-help"; }
      else await ask(w);
    } else if (w.state === "again") {
      const problem = await hands.plan(w.id).then((plan) => install(k, plan, w.by!)).catch((error: Error) => error.message);
      if (problem === null) { log(k, w, w.by!, "Put the change in force again"); end(k, w, "kept"); } else Object.assign(w, { state: "no-help", why: problem });
    }
    if (JSON.stringify(k) !== before) await save(k);
  });

  const set = (on: boolean) => serial(async () => save({ ...(await load()), on }));
  const view = async () => { const { on, watch: w, results } = await load(); return { on, watch: w && { id: w.id, at: w.at, until: w.at + LAST, actor: w.actor, state: w.state, worse: w.worse, compared: !!w.before }, results }; };
  const may = { preHandler: requirePermission("network.manage") }, root = "/api/ops/change-watch";
  app.get(root, may, async (_req, reply) => reply.header("Cache-Control", "no-store").send(await view()));
  app.put(root, may, async (req, reply) => {
    const b = z.strictObject({ on: z.boolean() }).safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    await set(b.data.on);
    return { on: b.data.on };
  });

  const item = (w: Watch): ReviewItem => {
    const base = { id: "change/" + w.id, product: "gateway" as const, at: w.from, level: "critical" as const, alert: "A network change made something worse",
      facts: [{ label: "Changed by", value: `${w.actor}, ${span(now() - w.at)} ago` }, { label: "What changed", value: w.changes.slice(0, 8).join("\n") || "Not described" }, { label: "What got worse", value: w.worse.join("\n") }] };
    if (w.state === "no-help") return { ...base, title: "Going back did not help, so the change was not the cause", detail: w.why ?? "The settings before the change are in force. Look for another fault, such as a cable or a switch.",
      choices: [{ id: "again", label: "Put the change back", does: "The network works as it did after the change." }, { id: "leave", label: "Leave the earlier settings", does: "It leaves this list." }] };
    return { ...base, title: "A network change made something worse", detail: w.why ?? "",
      choices: [...(w.back ? [{ id: "undo", label: "Go back to the settings before", does: "It takes up to two minutes. If the internet does not come back with them, the change stays." }] : []), { id: "keep", label: "Keep the change", does: "It leaves this list, and is not watched any more." }] };
  };
  const review: ReviewSource = {
    id: ID, name: "Network changes", needs: "network.manage", kind: "service",
    async list() { const k = await load(), w = k.watch; return { past: k.past, items: w && ["worse", "no-help"].includes(w.state) ? [item(w)] : [] }; },
    async decide(id, choice, who, note) {
      await serial(async () => {
        const k = await load(), w = k.watch;
        if (!w || id !== "change/" + w.id || !["worse", "no-help"].includes(w.state)) throw new Refused(409, "This is already settled. Reload the page.");
        if (!item(w).choices.some((c) => c.id === choice)) throw new Refused(400, "Choose one of the answers shown.");
        if (choice === "undo" || choice === "again") Object.assign(w, { state: choice, by: who.name, why: undefined });
        else { log(k, w, who.name, choice === "keep" ? "Kept the change" : "Left the earlier settings", note || undefined); end(k, w, choice === "keep" ? "kept" : "no-help"); }
        await save(k);
      });
      // It can take two minutes, and may cut the connection of the person who asked.
      if (choice === "undo" || choice === "again") later();
    },
  };
  const later = () => void round().catch((error: unknown) => app.log.warn({ error }, "Network changes could not be watched"));
  let timer: NodeJS.Timeout | undefined;
  app.addHook("onClose", async () => clearInterval(timer));
  return { round, set, view, review, start() { timer = setInterval(later, MIN).unref(); } };
}

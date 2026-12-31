import { configRevision, staleConfig, conflictMessage } from "./config-revision.js";
import type { PrismaClient, ReportPlan } from "@prisma/client";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { escape, lasted, type EmailSettings, type Message } from "./alerts/email.js";
import { requirePermission } from "./auth.js";
import { readAvailability, type EquipmentDays } from "./availability.js";
import { figures, readHours, type Figures } from "./month.js";
import { HOTEL_READINGS } from "./trends.js";
import { localDay } from "./wifi.js";
import { zodMessage } from "./zod-message.js";

const AGAIN = 15 * 60_000, TRIES = 8, MOST = 20;
export const SECTIONS = ["availability", "incidents", "usage", "internet", "security", "events"] as const;
const body = z.strictObject({
  name: z.string().trim().min(1, "Give the report a name").max(80).regex(/^[^\p{Cc}]*$/u, "Remove line breaks from the name"),
  every: z.enum(["day", "week", "month"]), weekday: z.number().int().min(0).max(6), hour: z.number().int().min(0).max(23),
  sections: z.array(z.enum(SECTIONS)).min(1, "Choose at least one part").max(SECTIONS.length), recipients: z.array(z.email("Enter email addresses, one on each line")).min(1, "Enter at least one email address").max(20, "At most 20 people"), on: z.boolean(),
});
type When = Pick<z.infer<typeof body>, "every" | "weekday" | "hour">;
/** Null is a time nobody could read. */
type Bar = { label: string; value: number | null; bad?: true };
export type Section = { title: string; note?: string; rows: { label: string; value: string; before?: string; bad?: true }[]; chart?: { title: string; unit: string; bars: Bar[] } };
type Sources = {
  equipment: () => Promise<EquipmentDays>; lines: () => Promise<{ name: string; down: number; up: number }[]>;
  mail: (to: string[], build: (s: Pick<EmailSettings, "hotelName" | "consoleUrl">) => Message) => Promise<{ sent: boolean; error: string | null }>;
};

/** The last day, week or month that is over, once the hour to send it has come. In this server's time, which is the hotel's. */
export function lastPeriod({ every, weekday, hour }: When, now: Date) {
  const [y, m, d] = [now.getFullYear(), now.getMonth(), now.getDate()];
  const start = (back: number, at = 0) => every === "month" ? new Date(y, m - back, 1, at) : every === "week" ? new Date(y, m, d - ((now.getDay() - weekday + 7) % 7) - 7 * back, at) : new Date(y, m, d - back, at);
  const back = now >= start(0, hour) ? 0 : 1;
  return { from: start(back + 1), to: start(back) };
}
/** The bars for a period: three hours each for a day, a day each for a week, a week each for a month. */
export function slotsOf(from: Date, to: Date) {
  const [y, m, d] = [from.getFullYear(), from.getMonth(), from.getDate()], days = Math.round((+to - +from) / 86_400_000), step = days > 8 ? 7 : 1;
  const starts = days <= 1 ? Array.from({ length: 8 }, (_, i) => new Date(y, m, d, i * 3)) : Array.from({ length: Math.ceil(days / step) }, (_, i) => new Date(y, m, d + i * step));
  return starts.map((s, i) => {
    const end = starts[i + 1] ?? to, last = new Date(+end - 1);
    return { from: s, to: end, label: days <= 1 ? String(i * 3).padStart(2, "0") + ":00" : step === 1 ? s.toLocaleDateString("en-GB", { weekday: "short" }) + " " + s.getDate() : `${s.getDate()} to ${last.getDate()}` };
  });
}
const named = (every: string, from: Date, to: Date) => {
  const say = (d: Date, o: Intl.DateTimeFormatOptions) => d.toLocaleDateString("en-GB", o), last = new Date(+to - 1), full = { day: "numeric", month: "long", year: "numeric" } as const;
  return every === "month" ? say(from, { month: "long", year: "numeric" }) : every === "day" ? say(from, full) : `${say(from, { day: "numeric", month: "long" })} to ${say(last, full)}`;
};
const num = (v: number | null | undefined, unit = "") => (v == null ? "No reading" : (Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 10) / 10).toLocaleString("en-GB") + unit);

async function build(db: PrismaClient, src: Sources, sections: readonly string[], from: Date, to: Date, now: number): Promise<Section[]> {
  const length = +to - +from, before = new Date(+from - length), wants = (s: (typeof SECTIONS)[number]) => sections.includes(s);
  const slots = slotsOf(from, to), chart = (title: string, unit: string, bars: Bar[]) => (bars.some((b) => b.value) ? { chart: { title, unit, bars } } : {});
  let mine: Figures = {}, was: Figures = {}, parts: Figures[] = [];
  if (wants("usage") || wants("internet") || wants("security")) {
    const rows = await readHours(db, HOTEL_READINGS, Intl.DateTimeFormat().resolvedOptions().timeZone, before, to), of = (part: typeof rows) => figures(part, HOTEL_READINGS.perHour, 1);
    mine = of(rows.filter((r) => r.at >= from)); was = of(rows.filter((r) => r.at < from)); parts = slots.map((s) => of(rows.filter((r) => r.at >= s.from && r.at < s.to)));
  }
  const row = (key: string, label: string, unit = "") => ({ label, value: num(mine[key], unit), ...(was[key] != null && { before: num(was[key], unit) }) });
  /** One figure nobody could read is said on its line. When none could be read, one sentence says it. */
  const figured = (title: string, rows: Section["rows"]): Section => (rows.some((r) => r.value !== "No reading" || r.before) ? { title, rows } : { title, note: "Nothing was recorded in this time.", rows: [] });
  const over = (key: string, title: string, unit = "") => chart(title, unit, slots.map((s, i) => ({ label: s.label, value: parts[i][key] ?? null })));
  const make: Record<(typeof SECTIONS)[number], () => Promise<Section>> = {
    availability: async () => {
      const { items, equipment } = await readAvailability(db, src.equipment, from, to, now), known = items.filter((i) => i.percent !== null), missed = known.filter((i) => !i.met).length, blind = items.length - known.length;
      return { title: "Availability", note: [known.length ? (missed ? `${missed} of ${known.length} missed their target.` : `All ${known.length} met their target.`) : "Nothing was checked in this time.", blind && `${blind} could not be checked.`, !equipment && "Switches and access points could not be read."].filter(Boolean).join(" "),
        rows: known.map((i) => ({ label: i.name, value: `${i.percent}%, target ${i.target}%` + (i.downMinutes ? `, down ${lasted(i.downMinutes * 60_000)}` : "") + (i.checked < 95 ? `, checked ${i.checked}% of the time` : ""), ...(!i.met && { bad: true as const }) })),
        ...chart("Time down", " min", known.filter((i) => i.downMinutes).sort((a, b) => b.downMinutes - a.downMinutes).slice(0, 10).map((i) => ({ label: i.name, value: i.downMinutes, ...(!i.met && { bad: true as const }) }))) };
    },
    incidents: async () => {
      const all = await db.alert.findMany({ where: { openedAt: { lt: to }, OR: [{ clearedAt: null }, { clearedAt: { gt: from } }] }, orderBy: [{ severity: "asc" }, { openedAt: "asc" }] }), urgent = all.filter((a) => a.severity === "critical").length;
      return { title: "Incidents", note: all.length ? `${all.length} in all, ${urgent} critical.` + (all.length > 15 ? " The first 15 are listed." : "") : "None.",
        rows: all.slice(0, 15).map((a) => ({ label: a.title, value: a.clearedAt && a.clearedAt <= to ? lasted(+a.clearedAt - +a.openedAt) : "Still open at the end", ...(a.severity === "critical" && { bad: true as const }) })),
        ...chart("New incidents", "", slots.map((s) => ({ label: s.label, value: all.filter((a) => a.openedAt >= s.from && a.openedAt < s.to).length }))) };
    },
    usage: async () => ({ ...figured("Guests and casting", [row("guests", "Signed-in devices, on average"), row("casting", "TVs casting at once, on average"), row("phones", "Paired phones, on average"), row("tvs", "TVs online", "%"), row("casts", "Chromecasts online", "%"), row("channels", "Channels with a signal", "%"), row("occupied", "Occupied rooms, on average")]), ...over("guests", "Signed-in devices, on average") }),
    internet: async () => {
      const lines = await src.lines().catch(() => null);
      const s = figured("Internet", [row("downGb", "Downloaded", " GB"), row("upGb", "Uploaded", " GB"), ...(lines ?? []).map((l) => ({ label: `${l.name}, last speed test`, value: `${num(l.down)} down, ${num(l.up)} up Mbps` }))]);
      Object.assign(s, over("downGb", "Downloaded", " GB"));
      return lines ? s : { ...s, note: [s.note, "The internet lines could not be read."].filter(Boolean).join(" ") };
    },
    security: async () => ({ ...figured("Security", [row("rating", "Security rating out of 100, on average"), row("threats", "Threats found"), row("blocked", "Threats blocked")]), ...over("blocked", "Threats blocked") }),
    events: async () => {
      const events = await db.meeting.findMany({ where: { startsAt: { lt: to }, endsAt: { gt: from } }, orderBy: { startsAt: "asc" }, take: 50 }), used = await db.wifiSession.findMany({ where: { codeId: { in: events.map((e) => e.codeId) } }, select: { codeId: true, mac: true }, distinct: ["codeId", "mac"] });
      return { title: "Meetings and events", ...(!events.length && { note: "None." }), rows: events.map((e) => ({ label: e.title + (e.place && ", " + e.place), value: `${used.filter((u) => u.codeId === e.codeId).length} devices used its Wi-Fi` })),
        ...chart("Devices at each event", "", events.slice(0, 10).map((e) => ({ label: e.title, value: used.filter((u) => u.codeId === e.codeId).length }))) };
    },
  };
  return Promise.all(SECTIONS.filter(wants).map((s) => make[s]()));
}

const said = (v: number | null, unit: string) => (v === null ? "No reading" : num(v, unit));
/** Mail programs drop drawings, so each bar is a table cell with a colour. */
function bars({ title, unit, bars: all }: NonNullable<Section["chart"]>) {
  const top = Math.max(...all.map((b) => b.value ?? 0)), cell = "padding:3px 12px 3px 0;font-size:13px;white-space:nowrap";
  return `<p style="margin:14px 0 4px;font-size:13px;font-weight:bold">${escape(title)}</p><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">${all.map((b) => { const wide = Math.round(((b.value ?? 0) / top) * 100);
    return `<tr><td style="${cell}">${escape(b.label)}</td><td width="100%">${wide ? `<table role="presentation" width="${wide}%" cellpadding="0" cellspacing="0"><tr><td height="12" bgcolor="${b.bad ? "#a3211a" : "#2f5fd0"}" style="font-size:1px;line-height:12px">&nbsp;</td></tr></table>` : ""}</td><td align="right" style="${cell};padding:3px 0 3px 12px">${escape(said(b.value, unit))}</td></tr>`; }).join("")}</table>`;
}

function compose(name: string, period: string, sections: Section[], { hotelName, consoleUrl }: Pick<EmailSettings, "hotelName" | "consoleUrl">): Message {
  const link = consoleUrl && consoleUrl.replace(/\/+$/, "") + "/system/reports", cell = "padding:7px 12px 7px 0;border-top:1px solid #dfe3ec;vertical-align:top";
  return {
    subject: `[${hotelName}] ${name}, ${period}`,
    text: [`${name}, ${period}`, ...sections.map((s) => [s.title, s.note, ...s.rows.map((r) => `${r.bad ? "! " : ""}${r.label}: ${r.value}${r.before ? ` (before: ${r.before})` : ""}`)].filter(Boolean).concat(s.chart ? `${s.chart.title}: ${s.chart.bars.map((b) => `${b.label} ${said(b.value, s.chart!.unit)}`).join(", ")}` : []).join("\n")), link && "Open the console: " + link, hotelName].filter(Boolean).join("\n\n"),
    html: `<div style="font-family:sans-serif;font-size:15px;line-height:1.5;color:#1c2333;max-width:680px"><h1 style="font-size:22px;margin:0 0 4px">${escape(name)}</h1><p style="margin:0;color:#59617a">${escape(hotelName)}, ${escape(period)}</p>`
      + sections.map((s) => `<h2 style="font-size:17px;margin:28px 0 6px">${escape(s.title)}</h2>${s.note ? `<p style="margin:0 0 8px">${escape(s.note)}</p>` : ""}` + (s.rows.length ? `<table role="presentation" style="width:100%;border-collapse:collapse;font-size:14px">${s.rows.map((r) =>
        `<tr><td style="${cell}">${escape(r.label)}</td><td style="${cell};${r.bad ? "color:#a3211a;font-weight:bold" : ""}">${r.bad ? "Needs attention: " : ""}${escape(r.value)}</td><td style="${cell};color:#59617a">${r.before ? "before " + escape(r.before) : ""}</td></tr>`).join("")}</table>` : "") + (s.chart ? bars(s.chart) : "")).join("")
      + (link ? `<p style="margin-top:28px"><a href="${escape(link)}">Open the console</a></p>` : "") + "</div>",
  };
}

/** Reports emailed every day, week or month to the people the hotel chooses. Counts only: no guest, room or device address. */
export function registerReports(app: FastifyInstance, db: PrismaClient, src: Sources, clock = Date.now) {
  const edit = { preHandler: requirePermission("config.manage") }, pressed = new Map<string, number>();
  const idOf = (req: { params: unknown }) => (req.params as { id: string }).id, when = (p: ReportPlan) => p as unknown as When;
  let running = false;
  const content = async (p: ReportPlan) => { const { from, to } = lastPeriod(when(p), new Date(clock())); return { from, to, period: named(p.every, from, to), sections: await build(db, src, p.sections, from, to, clock()) }; };
  const send = async (p: ReportPlan) => { const c = await content(p); return src.mail(p.recipients, (s) => compose(p.name, c.period, c.sections, s)); };

  /** Called after each monitoring round. Each period goes out once. A failure is tried again a few times, then left until the next one. */
  async function run() {
    if (running) return;
    running = true;
    try {
      const now = clock();
      for (const p of await db.reportPlan.findMany({ where: { on: true, OR: [{ tryAt: null }, { tryAt: { lte: new Date(now) } }] } })) {
        const due = localDay(lastPeriod(when(p), new Date(now)).to);
        if (due <= p.done) continue;
        // Taken before it is sent, so two servers during an upgrade don't both send it.
        const { count } = await db.reportPlan.updateMany({ where: { id: p.id, done: p.done, tries: p.tries, tryAt: p.tryAt }, data: { tries: { increment: 1 }, tryAt: new Date(now + AGAIN) } });
        if (!count) continue;
        const r = await send(p).catch((error) => { app.log.warn({ error }, "Could not make a report"); return { sent: false, error: "The report could not be made. Its figures could not be read." }; });
        const over = r.sent || p.tries + 1 >= TRIES;
        await db.reportPlan.updateMany({ where: { id: p.id }, data: { error: r.error, ...(r.sent && { sentAt: new Date(now) }), ...(over && { done: due, tries: 0, tryAt: null }) } });
      }
    } catch (error) { app.log.error({ error }, "Scheduled reports failed"); } finally { running = false; }
  }

  const saving = async <T,>(reply: FastifyReply, work: () => Promise<T>) => {
    try { return await work(); } catch (e) {
      if ((e as { code?: string }).code === "P2002") return reply.conflict("Another report has that name.");
      if ((e as { code?: string }).code === "P2025") return reply.conflict(conflictMessage);
      throw e;
    }
  };
  const revision = (p: ReportPlan) =>
    configRevision(p.id, p.name, p.every, p.weekday, p.hour, p.sections, p.recipients, p.on);
  const view = (p: ReportPlan) => ({ ...p, revision: revision(p) });
  // Include the read values in the write predicate so concurrent saves
  // cannot both succeed after loading the same report.
  const match = (p: ReportPlan) => ({
    id: p.id, name: p.name, every: p.every, weekday: p.weekday, hour: p.hour, on: p.on,
    sections: { equals: p.sections }, recipients: { equals: p.recipients },
  });
  app.get("/api/reports", edit, async () =>
    (await db.reportPlan.findMany({ orderBy: { name: "asc" } })).map(view));
  app.post("/api/reports", edit, async (req, reply) => {
    const b = body.safeParse(req.body);
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    if (await db.reportPlan.count() >= MOST) return reply.badRequest(`At most ${MOST} reports.`);
    return saving(reply, async () => reply.code(201).send(view(await db.reportPlan.create({ data: { ...b.data, done: localDay(lastPeriod(b.data, new Date(clock())).to) } }))));
  });
  app.put("/api/reports/:id", edit, async (req, reply) => {
    const b = body.safeParse(req.body), old = await db.reportPlan.findUnique({ where: { id: idOf(req) } });
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    if (!old) return reply.notFound("That report was removed. Reload the page.");
    if (staleConfig(req, revision(old))) return reply.conflict(conflictMessage);
    // A new time or switching it on starts with the next period, not with one that is already over.
    const fresh = (["on", "every", "weekday", "hour"] as const).some((k) => old[k] !== b.data[k]);
    return saving(reply, async () => view(await db.reportPlan.update({ where: match(old), data: { ...b.data, ...(fresh && { done: localDay(lastPeriod(b.data, new Date(clock())).to), tries: 0, tryAt: null, error: null }) } })));
  });
  app.delete("/api/reports/:id", edit, async (req, reply) => {
    const old = await db.reportPlan.findUnique({ where: { id: idOf(req) } });
    if (old && (staleConfig(req, revision(old)) || !(await db.reportPlan.deleteMany({ where: match(old) })).count))
      return reply.conflict(conflictMessage);
    return reply.code(204).send();
  });
  app.get("/api/reports/:id/preview", edit, async (req, reply) => {
    const p = await db.reportPlan.findUnique({ where: { id: idOf(req) } });
    return p ? content(p) : reply.notFound("That report was removed. Reload the page.");
  });
  app.post("/api/reports/:id/send", edit, async (req, reply) => {
    const p = await db.reportPlan.findUnique({ where: { id: idOf(req) } });
    if (!p) return reply.notFound("That report was removed. Reload the page.");
    if (staleConfig(req, revision(p))) return reply.conflict(conflictMessage);
    if (clock() - (pressed.get(p.id) ?? -Infinity) < 60_000) return reply.tooManyRequests("It was sent a moment ago. Wait a minute.");
    pressed.set(p.id, clock());
    const r = await send(p);
    if (!r.sent) { pressed.delete(p.id); return reply.badGateway(r.error ?? "The mail server refused the message."); }
    return r;
  });
  return { run };
}

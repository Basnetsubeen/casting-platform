import type { PrismaClient, Room } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import qrcode from "qrcode-generator";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { currentCode, type RotateCode } from "./cast-pairing.js";
import type { DeviceManagerCall } from "./device-routes.js";
import { occupied } from "./guest-services/occupied.js";
import { pendingScreens } from "./guest-services/turnover.js";
import type { CastGate } from "./meeting-casting.js";

const ID = "cast-page", MIN = 60_000, EVERY = 30_000, SOONEST = 5000, AT_ONCE = 4, REST = 5 * MIN, TRIAL = 10 * MIN;

type Landing = { hotelName: string; welcomeTitle: string; primaryColor: string; secondaryColor: string; remoteHint: string | null; pairingSiteHost: string | null; instructions: { title: string; description: string }[] };
const LANDING = { hotelName: true, welcomeTitle: true, primaryColor: true, secondaryColor: true, remoteHint: true, pairingSiteHost: true,
  instructions: { select: { title: true, description: true }, orderBy: { sortOrder: "asc" } } } as const;

const plain = (s: string) => s.replace(/\*\*/g, "").replace(/[\u0000-\u001f\u007f-\u009f\ud800-\udfff\ufffe\uffff]/g, " ").replace(/\s+/g, " ").trim();
const safe = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const colour = (s: string, other: string) => (/^#[0-9a-f]{6}$/i.test(s) ? s : other);
const light = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179;
};
/** SVG text does not wrap by itself. Widths are estimates, on the safe side: Chinese, Japanese and Korean letters are about twice as wide. */
function lines(text: string, size: number, width: number, most: number) {
  const wide = (s: string) => [...s].reduce((n, c) => n + (c >= "\u1100" ? 1 : 0.56), 0) * size, out = [""];
  for (const word of plain(text).split(/(?<= )|(?<=[\u2e80-\uffef])/)) for (const part of wide(word) > width ? word : [word]) {
    if (wide(out.at(-1)! + part) <= width) out[out.length - 1] += part;
    else if (out.push(part) > most) return [...out.slice(0, most - 1), out[most - 1].slice(0, -1).trimEnd() + "…"];
  }
  return out;
}
/** Same rule as `siteUrl` on the TV page: a bare address has no certificate, so only names get https. */
const pairingUrl = (host: string, room: string, code: string) => {
  const site = host.trim().replace(/\/+$/, "");
  return `${/^https?:\/\//i.test(site) ? "" : /^(localhost|[\d.]+)(:\d+)?$/i.test(site) ? "http://" : "https://"}${site}/?pair=1&room=${encodeURIComponent(room)}&code=${encodeURIComponent(code)}`;
};

/** The hotel's page as one picture, because a Chromecast's own player shows pictures, not web pages. It never names the guest. */
export function castPage(page: Landing, at: { room: string; code: string | null }) {
  const back = colour(page.secondaryColor, "#23262B"), ink = light(back) ? "#111111" : "#ffffff", out: string[] = [];
  let y = 150;
  const write = (text: string, size: number, most: number, more = "", width = 1080) => { for (const line of lines(text, size, width, most)) { if (line) out.push(`<text x="140" y="${y}" font-size="${size}"${more}>${safe(line)}</text>`); y += Math.round(size * 1.25); } };
  write(page.hotelName, 42, 1);
  y += 50; write(page.welcomeTitle, 84, 2, ' font-weight="700"');
  y += 10;
  page.instructions.slice(0, 4).forEach((step, i) => { write(`${i + 1}. ${step.title}`, 36, 1, ' font-weight="700"'); write(step.description, 30, 2); y += 28; });
  y = 1000; if (page.remoteHint) write(page.remoteHint, 26, 1, "", 1640);
  const card: string[] = [];
  if (at.code) {
    let top = 330;
    if (page.pairingSiteHost?.trim()) {
      const qr = qrcode(0, "M");
      qr.addData(pairingUrl(page.pairingSiteHost, at.room, at.code)); qr.make();
      const n = qr.getModuleCount(), rows = Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => (qr.isDark(r, c) ? "1" : "0")).join(""));
      const d = rows.flatMap((row, r) => [...row.matchAll(/1+/g)].map((m) => `M${m.index} ${r}h${m[0].length}v1h-${m[0].length}z`)).join("");
      card.push(`<svg id="qr" x="1330" y="210" width="440" height="440" viewBox="-4 -4 ${n + 8} ${n + 8}" shape-rendering="crispEdges"><path d="${d}"/></svg>`);
      top = 690;
    }
    // shortcut: these two words are English, as the page has no language of its own. Translate when it gets one.
    card.unshift(`<rect x="1310" y="190" width="480" height="${top - 50}" rx="20" fill="#ffffff"/>`);
    card.push(`<g text-anchor="middle" fill="#111111"><text x="1550" y="${top}" font-size="38">${safe(lines("Room " + at.room, 38, 440, 1)[0])}</text><text x="1550" y="${top + 90}" font-size="76" font-weight="700">Code ${at.code}</text></g>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080" font-family="Roboto, Noto Sans, sans-serif"><rect width="1920" height="1080" fill="${back}"/><rect width="28" height="1080" fill="${colour(page.primaryColor, "#8A6A2F")}"/><g fill="${ink}">${out.join("")}</g>${card.join("")}</svg>`;
}

type Box = { id: string; name: string; room: string | null; ip: string; busy: boolean; page: boolean };
type Shown = { shown: boolean; message: string };

/**
 * Keeps the hotel's page on idle Chromecasts in rooms with a guest, instead of Google's own pictures.
 * Opening it can switch some TVs on, so it is off until the hotel chooses it.
 */
export function registerCastPage(app: FastifyInstance, db: PrismaClient, { call, rotate, gate, now = Date.now }: { call: DeviceManagerCall; rotate: RotateCode; gate?: CastGate; now?: () => number }) {
  const shown = new Map<string, { svg: string; until: number }>(), resting = new Map<string, number>(), tried = new Map<string, number>();
  const isOn = async () => ((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload as { on?: boolean } | undefined)?.on === true;
  const landing = (): Promise<Landing | null> => db.hotelLandingPage.findFirst({ select: LANDING });
  async function inventory() {
    const { status, body } = await call("GET", "casting/pages");
    if (status !== 200) throw new Error("device-manager answered " + status);
    const boxes = body as Box[], rooms = await db.room.findMany({ where: { roomNumber: { in: boxes.flatMap((b) => b.room ?? []) } }, include: { tvs: pendingScreens } }), by = new Map(rooms.map((r) => [r.roomNumber, r]));
    return Promise.all(boxes.map(async (box) => {
      const room = box.room === null ? undefined : by.get(box.room);
      const mine = !!room && room.chromecastIp === box.ip;
      const guest = !!room?.isActive && !room.tvs.length && (room.meeting ? !!(await gate?.(room.roomNumber))?.open : occupied(room));
      return { box, room: mine && guest ? room : undefined, hold: room && !mine ? "Phones in this room pair with another address. Correct the Chromecast address of the room." : null };
    }));
  }
  async function put(page: Landing, id: string, room: Room | undefined, showing: boolean): Promise<Shown | null> {
    const code = room && (await currentCode(room, rotate, now()));
    const svg = castPage(page, { room: room?.roomNumber ?? "", code: code?.pairingCode ?? null }), until = code ? +code.pairingCodeUntil : Infinity;
    if (showing && shown.get(id)?.svg === svg) return { shown: true, message: "The page is on the TV." };
    shown.delete(id);
    const { status, body } = await call("POST", `casting/pages/${encodeURIComponent(id)}`, { svg });
    if (status !== 200) return null;
    if ((body as Shown).shown) shown.set(id, { svg, until });
    return body as Shown;
  }
  const off = async (id: string) => { shown.delete(id); tried.delete(id); await call("DELETE", `casting/pages/${encodeURIComponent(id)}`); };

  async function pass() {
    const [on, page, all] = await Promise.all([isOn(), landing(), inventory()]);
    // By time, not by who answers now: a Chromecast is out of reach for a moment after every cast.
    for (const [id, s] of shown) if (s.until <= now()) shown.delete(id);
    for (const ends of [resting, tried]) for (const [id, until] of ends) if (until <= now()) ends.delete(id);
    // Staff look after a Chromecast that is in no room, such as one in the lobby.
    const row = all.filter(({ box }) => box.room !== null && !box.busy);
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (let next = row.shift(); next; next = row.shift()) {
        const { box, room } = next, t = now();
        try {
          if (!on || !room || !page) { if (box.page && !tried.has(box.id)) await off(box.id); continue; }
          if (resting.has(box.id)) continue;
          if (!(await put(page, box.id, room, box.page))?.shown) resting.set(box.id, t + REST);
        } catch (error) { resting.set(box.id, t + REST); app.log.warn({ error }, "The hotel's page was not shown on a Chromecast"); }
      }
    }));
  }
  let busy: Promise<void> | null = null;
  const run = () => (busy ??= pass().finally(() => { busy = null; }));

  app.get("/api/cast-page", { preHandler: requirePermission("content.manage") }, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const [on, page, all] = await Promise.all([isOn(), landing(), inventory().catch(() => null)]);
    return { on, address: !!page?.pairingSiteHost?.trim(), example: page && castPage(page, { room: "101", code: "1234" }),
      devices: all?.map(({ box: { id, name, room, busy: casting, page: showing }, hold }) => ({ id, name, room, busy: casting, page: showing, hold })) ?? null };
  });
  app.put("/api/cast-page", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
    const b = z.strictObject({ on: z.boolean() }).safeParse(req.body);
    if (!b.success) return reply.badRequest("Say whether the page is on.");
    await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload: b.data }, update: { payload: b.data } });
    return b.data;
  });
  app.post("/api/cast-page/show", { preHandler: requirePermission("devices.control") }, async (req, reply) => {
    const b = z.strictObject({ id: z.string().min(1).max(80), show: z.boolean() }).safeParse(req.body);
    if (!b.success) return reply.badRequest("Choose one Chromecast.");
    const { id, show } = b.data;
    if (!show) { await off(id); return { shown: false, message: "The page was taken off." }; }
    const page = await landing(), it = (await inventory()).find((a) => a.box.id === id);
    if (!it) return reply.notFound("That Chromecast is not connected, or it can’t show the page.");
    if (!page) return reply.conflict("Write and save the casting page first.");
    tried.set(id, now() + TRIAL); resting.delete(id);
    return (await put(page, id, it.room, false)) ?? reply.notFound("That Chromecast is not connected, or it can’t show the page.");
  });

  let timer: NodeJS.Timeout | undefined, closed = false;
  app.addHook("onClose", async () => { closed = true; clearTimeout(timer); await busy?.catch(() => undefined); });
  return { run, start() {
    const turn = async () => {
      await run().catch((error: unknown) => app.log.warn({ error }, "The hotel's page on Chromecasts was not checked"));
      if (closed) return;
      // A code that ended no longer pairs, so the next turn comes right after the first one to end.
      const ends = Math.min(...[...shown.values()].map((s) => s.until)) - now() + 250;
      timer = setTimeout(() => void turn(), Math.min(EVERY, Math.max(SOONEST, ends))).unref();
    };
    void turn();
  } };
}

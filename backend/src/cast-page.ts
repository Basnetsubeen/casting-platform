import type { PrismaClient, Room } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { randomBytes } from "node:crypto";
import qrcode from "qrcode-generator";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { currentCode, type RotateCode } from "./cast-pairing.js";
import type { castMedia } from "./cast-media.js";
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

/** One picture or moving clip on the page. `key` names a prepared file, and `seconds` is how long it stays when it takes turns. */
export type Shot = { key: string; seconds: number };
export type Look = { shots: Shot[]; two?: boolean; logo?: string | null; exit?: string };
export const EXIT = "Press HOME on the TV remote", TOP = 650, FADE = 2;
const INK = "#15181d";

/** Pictures that take turns in one part of the page. CSS, because a picture can't run a script. */
function reel(shots: Shot[], name: string, x: number, width: number) {
  const all = shots.reduce((n, s) => n + s.seconds, 0), pc = (t: number) => +((100 * t) / all).toFixed(2);
  let at = 0;
  return shots.map((s, i) => {
    const from = at, to = (at += s.seconds), last = i === shots.length - 1, turn = shots.length > 1;
    const css = !turn ? "" : `<style>@keyframes ${name}${i}{0%{opacity:${i ? 0 : 1}}${i ? `${pc(from)}%{opacity:0}${pc(from + FADE)}%{opacity:1}` : ""}${pc(last ? to - FADE : to)}%{opacity:1}${pc(last ? to : to + FADE)}%{opacity:0}${i || last ? "" : `${pc(all - FADE)}%{opacity:0}100%{opacity:1}`}}</style>`;
    return `${css}<image href="media:${s.key}" x="${x}" width="${width}" height="${TOP}" preserveAspectRatio="xMidYMid slice"${turn ? ` style="animation:${name}${i} ${all}s linear infinite"` : ""}/>`;
  }).join("");
}

/**
 * The hotel's page as one picture, because a Chromecast's own player shows one thing at a time and no web pages:
 * pictures or clips above, the steps, the QR code and the room's code below. It never names the guest.
 */
export function castPage(page: Landing, at: { room: string; code: string | null }, look: Look = { shots: [] }) {
  const back = colour(page.secondaryColor, "#23262B"), accent = colour(page.primaryColor, "#8A6A2F"), ink = light(back) ? "#111111" : "#ffffff";
  const write = (text: string, x: number, y: number, size: number, width: number, most: number, more = "") =>
    lines(text, size, width, most).map((line, i) => (line ? `<text x="${x}" y="${y + i * Math.round(size * 1.25)}" font-size="${size}"${more}>${safe(line)}</text>` : "")).join("");
  const bold = ' font-weight="700"', half = look.two && look.shots.length > 1;
  const top = half
    ? `<svg width="957" height="${TOP}">${reel(look.shots.filter((_, i) => !(i % 2)), "l", 0, 957)}</svg><svg x="963" width="957" height="${TOP}">${reel(look.shots.filter((_, i) => i % 2), "r", 0, 957)}</svg>`
    : `<svg width="1920" height="${TOP}">${reel(look.shots, "w", 0, 1920)}</svg>`;
  const names = lines(page.welcomeTitle, 84, 1080, 2), base = TOP - 50 - (names.length - 1) * 105;
  const head = (look.logo ? `<image href="media:${look.logo}" x="60" y="44" width="420" height="120" preserveAspectRatio="xMinYMin meet"/>` : "")
    + `<g fill="#ffffff">${look.logo ? "" : write(page.hotelName, 60, base - 100, 40, 1080, 1)}${write(page.welcomeTitle, 60, base, 84, 1080, 2, bold)}</g>`;

  // The last step says how to leave. On HDMI the TV keeps its own BACK and MENU buttons, so the words of the TV page would be wrong here.
  const steps = [...page.instructions.slice(0, 3), { title: "Back to TV", description: look.exit || EXIT }];
  const across = at.code ? 2 : 4, room = (at.code ? 1130 : 1800) / across;
  const list = steps.map((step, i) => {
    const x = 60 + (i % across) * room, y = (at.code ? 712 : 780) + Math.floor(i / across) * 170;
    return `<circle cx="${x + 26}" cy="${y + 26}" r="26" fill="${accent}"/><text x="${x + 26}" y="${y + 36}" font-size="28"${bold} text-anchor="middle" fill="${light(accent) ? "#111111" : "#ffffff"}">${i + 1}</text>`
      + write(step.title, x + 72, y + 37, 32, room - 100, 1, bold) + write(step.description, x + 72, y + 76, 25, room - 100, 2);
  }).join("");

  let card = "";
  if (at.code) {
    const host = page.pairingSiteHost?.trim(), mid = host ? 1736 : 1540, wide = host ? 220 : 560;
    // shortcut: these few words are English, as the page has no language of its own. Translate when it gets one.
    card = `<rect x="1220" y="590" width="640" height="450" rx="24" fill="#ffffff"/>`;
    if (host) {
      const qr = qrcode(0, "M");
      qr.addData(pairingUrl(host, at.room, at.code)); qr.make();
      const n = qr.getModuleCount(), rows = Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => (qr.isDark(r, c) ? "1" : "0")).join(""));
      const d = rows.flatMap((row, r) => [...row.matchAll(/1+/g)].map((m) => `M${m.index} ${r}h${m[0].length}v1h-${m[0].length}z`)).join("");
      card += `<svg id="qr" x="1236" y="606" width="380" height="380" viewBox="-4 -4 ${n + 8} ${n + 8}" shape-rendering="crispEdges"><path d="${d}"/></svg><text x="1426" y="1012" font-size="26"${bold} text-anchor="middle" fill="${INK}">Scan with your phone</text>`;
    }
    const number = lines(at.room, 60, wide * 2, 1)[0];
    card += `<g text-anchor="middle" fill="${INK}"><text x="${mid}" y="690" font-size="28">Room</text><text x="${mid}" y="752" font-size="${Math.min(60, Math.floor(wide / (number.length * 0.6)))}"${bold}>${safe(number)}</text>`
      + `<text x="${mid}" y="850" font-size="28">Code</text><text x="${mid}" y="926" font-size="80"${bold}>${at.code}</text></g>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080" font-family="Roboto, Noto Sans, sans-serif">`
    + `<defs><linearGradient id="fill" x2="1" y2="1"><stop stop-color="${accent}"/><stop offset="1" stop-color="${INK}"/></linearGradient><linearGradient id="dim" x2="0" y2="1"><stop offset=".35" stop-opacity="0"/><stop offset="1" stop-opacity=".72"/></linearGradient></defs>`
    + `<rect width="1920" height="1080" fill="${back}"/><rect width="1920" height="${TOP}" fill="url(#fill)"/>${top}<rect width="1920" height="${TOP}" fill="url(#dim)"/>${head}<rect y="${TOP}" width="1920" height="6" fill="${accent}"/><g fill="${ink}">${list}</g>${card}</svg>`;
}

const EXAMPLE = "the console's example";
const saved = z.strictObject({ on: z.boolean(), two: z.boolean(), exit: z.string().trim().min(1).max(60) }).partial();
type Settings = Required<z.infer<typeof saved>>;
type Box = { id: string; name: string; room: string | null; ip: string; busy: boolean; page: boolean };
type Shown = { shown: boolean; message: string };

/**
 * Keeps the hotel's page on idle Chromecasts in rooms with a guest, instead of Google's own pictures.
 * Opening it can switch some TVs on, so it is off until the hotel chooses it.
 */
export function registerCastPage(app: FastifyInstance, db: PrismaClient, { call, rotate, media, gate, now = Date.now }: { call: DeviceManagerCall; rotate: RotateCode; media: ReturnType<typeof castMedia>; gate?: CastGate; now?: () => number }) {
  const shown = new Map<string, { svg: string; until: number }>(), resting = new Map<string, number>(), tried = new Map<string, number>();
  const settings = async (): Promise<Settings> => ({ on: false, two: false, exit: EXIT, ...(saved.safeParse((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload).data) });
  /** A QR code with an address this system no longer has leads nowhere, and nobody at the desk can see why. Only a bare address can be checked: a name is the hotel's own business. */
  const wrongAddress = async (host?: string | null) => {
    const ip = /^(?:http:\/\/)?(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?\/?$/i.exec(host?.trim() ?? "")?.[1];
    if (!ip) return null;
    const own: string[] = await call("GET", "casting/addresses").then(({ status, body }) => (status === 200 ? (body as string[]) : []), () => []);
    return own.length && !own.includes(ip) ? { ip, own } : null;
  };
  // A page with photos is too big for a cast message, so the Chromecast fetches it. Each has one address at a time, and it can't be guessed.
  const views = new Map<string, { token: string; svg: string }>();
  const view = (id: string, svg: string) => {
    let it = views.get(id);
    if (it?.svg !== svg) views.set(id, (it = { token: randomBytes(16).toString("base64url"), svg }));
    return "/api/cast-page/view/" + it!.token;
  };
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
  async function put(page: Landing, look: Look, id: string, room: Room | undefined, showing: boolean): Promise<Shown | null> {
    const code = room && (await currentCode(room, rotate, now()));
    const svg = castPage(page, { room: room?.roomNumber ?? "", code: code?.pairingCode ?? null }, look), until = code ? +code.pairingCodeUntil : Infinity;
    if (showing && shown.get(id)?.svg === svg) return { shown: true, message: "The page is on the TV." };
    shown.delete(id);
    const { status, body } = await call("POST", `casting/pages/${encodeURIComponent(id)}`, { path: view(id, svg) });
    if (status !== 200) return null;
    if ((body as Shown).shown) shown.set(id, { svg, until });
    return body as Shown;
  }
  const off = async (id: string) => { shown.delete(id); tried.delete(id); views.delete(id); await call("DELETE", `casting/pages/${encodeURIComponent(id)}`); };

  async function pass() {
    const [set, page, all] = await Promise.all([settings(), landing(), inventory()]), { on } = set;
    if (on) void media.prepare(set.two).catch((error: unknown) => app.log.warn({ error }, "The pictures for Chromecasts were not prepared"));
    const look = { ...set, ...(await media.look(set.two)) };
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
          if (!(await put(page, look, box.id, room, box.page))?.shown) resting.set(box.id, t + REST);
        } catch (error) { resting.set(box.id, t + REST); app.log.warn({ error }, "The hotel's page was not shown on a Chromecast"); }
      }
    }));
  }
  let busy: Promise<void> | null = null;
  const run = () => (busy ??= pass().finally(() => { busy = null; }));

  app.get("/api/cast-page", { preHandler: requirePermission("content.manage") }, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    const [set, page, all] = await Promise.all([settings(), landing(), inventory().catch(() => null)]);
    // Staff who just chose a picture see it here as soon as it is ready.
    void media.prepare(set.two).catch((error: unknown) => app.log.warn({ error }, "The pictures for Chromecasts were not prepared"));
    const { preparing, failed, links, ...look } = await media.look(set.two);
    return { ...set, preparing, failed, links, wrongAddress: await wrongAddress(page?.pairingSiteHost), address: !!page?.pairingSiteHost?.trim(), example: page && view(EXAMPLE, castPage(page, { room: "101", code: "1234" }, { ...set, ...look })),
      devices: all?.map(({ box: { id, name, room, busy: casting, page: showing }, hold }) => ({ id, name, room, busy: casting, page: showing, hold })) ?? null };
  });
  app.put("/api/cast-page", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
    const b = saved.safeParse(req.body);
    if (!b.success) return reply.badRequest("Say whether the page is on, how many pictures go side by side, and how guests go back to TV in at most 60 letters.");
    const next = { ...(await settings()), ...b.data };
    await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload: next }, update: { payload: next } });
    return next;
  });
  // The Chromecast has no account. The address is the key: random, for one device, and gone with the page.
  app.get<{ Params: { token: string } }>("/api/cast-page/view/:token", async (req, reply) => {
    const it = [...views.values()].find((v) => v.token === req.params.token);
    if (!it) return reply.notFound();
    return reply.headers({ "Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'" }).type("image/svg+xml").send(await media.fill(it.svg));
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
    const set = await settings();
    await media.prepare(set.two).catch((error: unknown) => app.log.warn({ error }, "The pictures for Chromecasts were not prepared"));
    return (await put(page, { ...set, ...(await media.look(set.two)) }, id, it.room, false)) ?? reply.notFound("That Chromecast is not connected, or it can’t show the page.");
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

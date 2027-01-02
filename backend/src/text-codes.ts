import { createHmac, randomBytes, randomInt } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AttemptLimiter } from "./attempt-limiter.js";
import { requirePermission } from "./auth.js";
import { localDay } from "./wifi.js";
import { zodMessage } from "./zod-message.js";

// How international numbers begin. Places inside +1 and +7 are listed by what comes after it, because a text there can cost much more than one to the country they look like.
const STARTS = "AF93 AL355 DZ213 AS1684 AD376 AO244 AI1264 AG1268 AR54 AM374 AW297 AU61 AT43 AZ994 BS1242 BH973 BD880 BB1246 BY375 BE32 BZ501 BJ229 BM1441 BT975 BO591 BA387 BW267 BR55 VG1284 BN673 BG359 BF226 BI257 KH855 CM237 CA1 CV238 KY1345 CF236 TD235 CL56 CN86 CO57 KM269 CG242 CD243 CK682 CR506 CI225 HR385 CU53 CW599 CY357 CZ420 DK45 DJ253 DM1767 DO1809,1829,1849 EC593 EG20 SV503 GQ240 ER291 EE372 SZ268 ET251 FK500 FO298 FJ679 FI358 FR33 GF594 PF689 GA241 GM220 GE995 DE49 GH233 GI350 GR30 GL299 GD1473 GP590 GU1671 GT502 GN224 GW245 GY592 HT509 HN504 HK852 HU36 IS354 IN91 ID62 IR98 IQ964 IE353 IL972 IT39 JM1876,1658 JP81 JO962 KZ76,77 KE254 KI686 KW965 KG996 LA856 LV371 LB961 LS266 LR231 LY218 LI423 LT370 LU352 MO853 MG261 MW265 MY60 MV960 ML223 MT356 MH692 MQ596 MR222 MU230 MX52 FM691 MD373 MC377 MN976 ME382 MS1664 MA212 MZ258 MM95 NA264 NR674 NP977 NL31 NC687 NZ64 NI505 NE227 NG234 MK389 MP1670 NO47 OM968 PK92 PW680 PS970 PA507 PG675 PY595 PE51 PH63 PL48 PT351 PR1787,1939 QA974 RE262 RO40 RU7 RW250 KN1869 LC1758 VC1784 WS685 SM378 ST239 SA966 SN221 RS381 SC248 SL232 SG65 SX1721 SK421 SI386 SB677 SO252 ZA27 KR82 SS211 ES34 LK94 SD249 SR597 SE46 CH41 SY963 TW886 TJ992 TZ255 TH66 TL670 TG228 TO676 TT1868 TN216 TR90 TM993 TC1649 TV688 UG256 UA380 AE971 GB44 US1 UY598 UZ998 VU678 VE58 VN84 VI1340 XK383 YE967 ZM260 ZW263"
  .split(" ").map((c) => ({ iso: c.slice(0, 2), starts: c.slice(2).split(",") }));
/** `dial` is what people there know as their country's code. */
export const COUNTRIES = STARTS.map(({ iso, starts }) => ({ iso, dial: /^[17]/.test(starts[0]) ? starts[0][0] : starts[0] }));
/** Elsewhere a first 0 is only dialled inside the country. */
const KEEPS_ZERO = ["IT", "SM", "CI", "CG"];

/** The number to send to, like +61412345678. Null unless it is a whole number in a country the hotel allows. */
export function dialled(country: string, typed: string, allowed: string[]): string | null {
  const text = typed.replace(/[\s().-]/g, ""), home = COUNTRIES.find((c) => c.iso === country);
  if (!/^\+?\d{4,20}$/.test(text) || !home) return null;
  const local = home.dial === "1" && text.length === 11 && text[0] === "1" ? text.slice(1) : KEEPS_ZERO.includes(country) ? text : text.replace(/^0/, "");
  const all = text[0] === "+" ? text.slice(1) : text.startsWith("00") ? text.slice(2) : home.dial + local;
  if (!/^[1-9]\d{7,14}$/.test(all)) return null;
  const fits = STARTS.flatMap((c) => c.starts.filter((s) => all.startsWith(s)).map((s) => ({ iso: c.iso, size: s.length }))), best = Math.max(...fits.map((f) => f.size));
  return fits.some((f) => f.size === best && allowed.includes(f.iso)) ? "+" + all : null;
}

const settings = z.strictObject({
  on: z.boolean(),
  account: z.string().trim().regex(/^AC[0-9a-fA-F]{32}$/, "The account SID starts with AC and has 34 characters"),
  key: z.string().trim().regex(/^SK[0-9a-fA-F]{32}$/, "The API key SID starts with SK and has 34 characters"),
  secret: z.string().trim().regex(/^[\x21-\x7e]{16,128}$/, "Copy the whole secret of the API key").optional(),
  from: z.string().trim().regex(/^(\+[1-9]\d{7,14}|\d{5,6}|MG[0-9a-fA-F]{32}|(?=.*[A-Za-z])[A-Za-z0-9 ]{1,11})$/, "Send from a number like +61400000000, a name of up to 11 letters, or a messaging service that starts with MG"),
  countries: z.array(z.string().refine((c) => COUNTRIES.some((k) => k.iso === c), "Choose countries from the list")).min(1, "Choose at least one country").max(COUNTRIES.length),
  perDay: z.number().int().min(1).max(5000),
});
export type TextSettings = Required<z.infer<typeof settings>>;
/** `code` is the provider's own error number. Its words can hold the guest's number, so they go no further. */
export type SendText = (s: TextSettings, to: string, text: string) => Promise<{ ok: true } | { ok: false; status: number; code: number | null }>;

export const twilio = async (s: TextSettings, to: string, text: string, ask: (url: string, init: RequestInit) => Promise<Response> = fetch): ReturnType<SendText> => {
  const r = await ask(`https://api.twilio.com/2010-04-01/Accounts/${s.account}/Messages.json`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
    headers: { authorization: "Basic " + Buffer.from(s.key + ":" + s.secret).toString("base64") },
    body: new URLSearchParams({ To: to, [s.from.startsWith("MG") && s.from.length === 34 ? "MessagingServiceSid" : "From"]: s.from, Body: text }),
  });
  if (r.ok) return { ok: true };
  const code = ((await r.json().catch(() => null)) as { code?: unknown } | null)?.code;
  return { ok: false, status: r.status, code: typeof code === "number" ? code : null };
};

/** Not a number, not a mobile, or someone who asked never to get texts. Anything else is the hotel's to fix. */
const THEIR_NUMBER = [21211, 21614, 21610];
/** The rest of a day's texts is for codes, which guests can't do without. */
const FOR_OTHERS = 0.8;
const ID = "text-codes", HOUR = 3_600_000, WORKS = 10 * 60_000, TRIES = 5, PAUSE = 30_000;
const LATER = "We can’t send texts right now. Ask the front desk.";
type Refusal = { status: 400 | 429 | 503; message: string };
export type TextCodes = {
  /** Null while texts are off. */
  countries(): Promise<{ iso: string; dial: string }[] | null>;
  /** Null when it was sent. `words` is the whole text around the code. */
  ask(device: string, country: string, number: string, words: (code: string) => string): Promise<Refusal | null>;
  /** The number the code went to, once. Null when the code isn't right. */
  check(device: string, code: string): string | null;
  /** Any other text. "refused" means this number doesn't take them. */
  send(to: string, text: string): Promise<"sent" | "refused" | "later">;
};
declare module "fastify" { interface FastifyInstance { texts?: TextCodes } }

/** Guests sign in to the Wi-Fi with a code sent to their phone, through the hotel's own account at Twilio. Their number is used for that one text and never stored here. */
export function registerTextCodes(app: FastifyInstance, db: PrismaClient, send: SendText = twilio) {
  // shortcut: codes, limits and today's count live in memory, so a restart forgets them. Keep the count in the database if a hotel must never pass its limit.
  const codes = new Map<string, { code: string; to: string; at: number; tries: number }>(), devices = new AttemptLimiter(3, HOUR), numbers = new AttemptLimiter(3, HOUR), salt = randomBytes(32);
  let day = "", today = 0, problem: { at: string; text: string; code: number | null } | null = null;
  const load = async () => ((await db.siteConfig.findUnique({ where: { id: ID } }))?.payload as TextSettings | undefined) ?? null;
  const count = () => { const now = localDay(new Date()); if (day !== now) { day = now; today = 0; } return today; };

  async function deliver(s: TextSettings, to: string, text: string): Promise<Refusal | null> {
    if (count() >= s.perDay) return { status: 503, message: LATER };
    today++;
    const r = await send(s, to, text).catch(() => null);
    if (r?.ok) { problem = null; return null; }
    if (r && THEIR_NUMBER.includes(r.code!)) return { status: 400, message: "We couldn’t send a text to that number. Check it, or ask the front desk." };
    problem = { at: new Date().toISOString(), code: r?.code ?? null, text: !r ? "Twilio didn’t answer." : r.status === 401 ? `Twilio refused the key (error ${r.code ?? r.status}).` : `Twilio refused the text (error ${r.code ?? r.status}).` };
    app.log.warn({ status: r?.status, code: r?.code }, "A sign-in text could not be sent");
    return { status: 503, message: LATER };
  }

  app.decorate("texts", {
    async countries() {
      const s = await load();
      return s?.on ? s.countries.flatMap((iso) => COUNTRIES.find((c) => c.iso === iso) ?? []) : null;
    },
    async ask(device, country, number, words) {
      const s = await load(), now = Date.now(), to = s && dialled(country, number, s.countries);
      if (!s?.on) return { status: 503, message: LATER };
      if (!to) return { status: 400, message: "Enter a mobile number from one of the countries in the list." };
      for (const [d, c] of codes) if (now - c.at > WORKS) codes.delete(d);
      if (now - (codes.get(device)?.at ?? 0) < PAUSE) return { status: 429, message: "A text is on its way. Wait half a minute before you ask for another." };
      const who = createHmac("sha256", salt).update(to).digest("base64");
      if (devices.blocked(device, now) || numbers.blocked(who, now)) return { status: 429, message: "Too many texts. Try again in an hour, or ask the front desk." };
      if (count() >= s.perDay) { problem = { at: new Date().toISOString(), code: null, text: `Today’s limit of ${s.perDay} texts is used up.` }; return { status: 503, message: LATER }; }
      // All of this before the first wait, so asking many times at once gets no further.
      devices.fail(device, now); numbers.fail(who, now);
      const code = String(randomInt(1_000_000)).padStart(6, "0");
      codes.set(device, { code, to, at: now, tries: 0 });
      const refused = await deliver(s, to, words(code));
      if (refused) codes.delete(device);
      return refused;
    },
    check(device, code) {
      const c = codes.get(device);
      if (!c || Date.now() - c.at > WORKS || ++c.tries > TRIES || c.code !== code) return null;
      codes.delete(device);
      return c.to;
    },
    async send(to, text) {
      const s = await load();
      if (!s?.on || count() >= Math.floor(s.perDay * FOR_OTHERS)) return "later";
      const refused = await deliver(s, to, text);
      return !refused ? "sent" : refused.status === 400 ? "refused" : "later";
    },
  } satisfies TextCodes);

  const it = { preHandler: requirePermission("network.manage") };
  const seen = (s: TextSettings | null) => {
    const { secret, ...rest } = s ?? { secret: "" };
    return { settings: s ? rest : null, hasSecret: !!secret, ready: !!s?.on, today: count(), problem, countries: COUNTRIES };
  };
  app.get("/api/wifi/texts", it, async () => seen(await load()));
  app.put("/api/wifi/texts", it, async (req, reply) => {
    const b = settings.safeParse(req.body), old = await load();
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    const secret = b.data.secret ?? (old?.key === b.data.key && old.account === b.data.account ? old.secret : undefined);
    if (!secret) return reply.badRequest("Enter the secret of this API key");
    const payload = { ...b.data, countries: [...new Set(b.data.countries)], secret };
    await db.siteConfig.upsert({ where: { id: ID }, create: { id: ID, payload }, update: { payload } });
    problem = null;
    return seen(payload);
  });
  app.post("/api/wifi/texts/test", it, async (req, reply) => {
    const b = z.strictObject({ number: z.string().trim().regex(/^\+/, "Start the number with + and the country code").max(40) }).safeParse(req.body), s = await load();
    if (!b.success) return reply.badRequest(zodMessage(b.error));
    if (!s) return reply.conflict("Save the settings first.");
    const to = dialled(s.countries[0], b.data.number, s.countries);
    if (!to) return reply.badRequest("That isn’t a mobile number in one of the chosen countries.");
    const refused = await deliver(s, to, "This is a test from your hotel’s Wi-Fi. Text message sign-in works.");
    if (refused) return reply.code(refused.status).send({ statusCode: refused.status, message: refused.status === 503 ? problem?.text ?? "Today’s limit is used up." : refused.message });
    return reply.code(204).send();
  });
}

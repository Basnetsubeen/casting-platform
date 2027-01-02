import { createHmac } from "node:crypto";
import { z } from "zod";
import { portalDesign, type PortalDesign } from "./wifi-schema.js";
import type { WifiPlan } from "./wifi.js";

export const AREA_KINDS = ["PROPERTY", "ROOMS", "MEETING", "PUBLIC", "STAFF", "OTHER"] as const;
const ipv4Number = (ip: string) => ip.split(".").reduce((n, v) => 256 * n + Number(v), 0);
const cidr = z.string().trim().regex(/^[0-9.]{7,15}\/(?:[89]|[12]\d|3[0-2])$/, "Use addresses like 10.10.20.0/24").refine((v) => {
  const [ip, bits] = v.split("/");
  return z.ipv4().safeParse(ip).success && ipv4Number(ip) % 2 ** (32 - Number(bits)) === 0;
}, "Use an aligned IPv4 network with a prefix from /8 to /32");
const id = z.string().min(1).max(64);
/** How guests can sign in. A text message only in an area: the hotel's own page offers the first three. */
export const WAYS = ["terms", "room", "code", "sms"] as const;
export type Way = (typeof WAYS)[number];
/** `network` names a gateway network, and `subnet` is kept in step with it. Without `network` it is a plain address range. */
const binding = z.object({ network: z.string().regex(/^(port[1-6]|vlan[1-9]\d{0,3})$/).optional(), subnet: cidr }).strict();
export type Binding = z.infer<typeof binding>;

export const areaBody = z.object({
  name: z.string().trim().min(1).max(60),
  kind: z.enum(AREA_KINDS),
  bindings: z.array(binding).max(32).refine((rows) => new Set(rows.map((r) => r.subnet)).size === rows.length, "Each network can be listed once"),
  /** Null shows the hotel's own page. */
  portalId: id.nullable(),
  methods: z.array(z.enum(WAYS)).min(1, "Choose at least one way to sign in").max(WAYS.length).refine((m) => new Set(m).size === m.length, "Each way to sign in can be listed once"),
  freePlanId: id.nullable(),
  /** Offered after room number and surname. One with a price goes on the room bill. */
  roomPlanIds: z.array(id).max(8).refine((m) => new Set(m).size === m.length, "Each plan can be offered once"),
  /** Guests the PMS marks with this level get this plan without paying. */
  vip: z.array(z.object({ level: z.string().trim().min(1).max(20), planId: id }).strict()).max(20),
  /** Devices that signed in for free are signed in again by themselves for this many days. */
  rememberDays: z.number().int().min(0).max(90),
  /** Opened after sign-in instead of the hotel's website. */
  landingUrl: z.url({ protocol: /^https$/, error: "Use an address that starts with https://" }).max(500).nullable(),
  /** A password everyone here can use, typed where an access code goes. */
  password: z.object({ every: z.enum(["day", "week", "month"]), planId: id }).strict().nullable(),
  /** Stay on the page that shows the plan and time left, instead of opening a website after sign-in. */
  stayOnPage: z.boolean().default(false),
  /** The brand's own sign-in page instead of ours. `fallback` is what guests use while that page is down. */
  brand: z.object({
    url: z.url({ protocol: /^https$/, error: "Use an address that starts with https://" }).max(500),
    key: z.string().regex(/^[\x21-\x7e]{24,128}$/, "The shared key needs 24 to 128 letters, numbers or signs, without spaces").optional(),
    fallback: z.enum(["free", "code"]),
  }).strict().nullable().default(null),
}).strict();
export type AreaInput = z.infer<typeof areaBody>;
export type Area = AreaInput & { id: string; secret: string; createdAt: Date };

export const portalInput = z.object({ name: z.string().trim().min(1).max(60), design: portalDesign }).strict();
export type SignInPage = { id: string; name: string; design: PortalDesign; createdAt: Date; updatedAt: Date };

export const promoBody = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{4,20}$/, "Use 4 to 20 letters and numbers"),
  percentOff: z.number().int().min(1).max(100),
  validUntil: z.coerce.date(),
  maxUses: z.number().int().min(1).max(100_000),
  areaIds: z.array(id).max(50),
}).strict();
export type Promo = z.infer<typeof promoBody> & { id: string; uses: number; createdAt: Date };

/** WAITING goes to the PMS next. UNSURE means it may already be on the bill, so it is never sent again by itself. */
export const CHARGE_STATES = ["WAITING", "SENDING", "POSTED", "REFUSED", "MANUAL", "UNSURE", "CANCELLED"] as const;
export type ChargeState = (typeof CHARGE_STATES)[number];
export type Charge = {
  id: string; number: number; codeId: string; planId: string; planName: string; areaId: string | null; areaName: string; roomNumber: string; reservationId: string | null;
  /** Room orders and films are billed the same way as Wi-Fi. */
  kind?: "WIFI" | "ORDER" | "FILM"; amountCents: number; currency: string; promo: string | null; state: ChargeState; attempts: number; nextTry: Date; message: string | null; createdAt: Date; doneAt: Date | null; doneBy: string | null;
};
export type ChargeInput = Pick<Charge, "codeId" | "planId" | "planName" | "areaId" | "areaName" | "roomNumber" | "reservationId" | "amountCents" | "currency" | "promo" | "state">;

/** The area an address belongs to. The narrowest range wins. */
export function areaFor<T extends { bindings: Binding[] }>(areas: T[], source: string): T | undefined {
  const ip = source.replace(/^::ffff:/i, "");
  if (!z.ipv4().safeParse(ip).success) return;
  const value = ipv4Number(ip);
  let best: T | undefined, longest = 0;
  for (const area of areas) for (const { subnet } of area.bindings) {
    const [base, bits] = subnet.split("/"), start = ipv4Number(base);
    if (Number(bits) > longest && value >= start && value < start + 2 ** (32 - Number(bits))) { best = area; longest = Number(bits); }
  }
  return best;
}

/** Property boundaries apply equally to the portal, Wi-Fi controller and reconciliation. */
export function acceptsCode(area: Area | undefined, areaIds: string[]) {
  if (area?.kind === "PROPERTY") return areaIds.length === 1 && areaIds[0] === area.id && area.methods.includes("code");
  return !areaIds.length || (!!area && areaIds.includes(area.id));
}

export function propertyConflict(areas: Area[], data: AreaInput) {
  return areas.find((a) => (a.kind === "PROPERTY" || data.kind === "PROPERTY") &&
    a.bindings.some((b) => data.bindings.some((n) => {
      const [left, l] = b.subnet.split("/"), [right, r] = n.subnet.split("/");
      const size = 2 ** (32 - Math.min(Number(l), Number(r)));
      return Math.floor(ipv4Number(left) / size) === Math.floor(ipv4Number(right) / size);
    })));
}

/** Another area already using one of these ranges. */
export const clash = (areas: Area[], bindings: Binding[], self?: string) =>
  areas.find((a) => a.id !== self && a.bindings.some((b) => bindings.some((n) => n.subnet === b.subnet || (n.network && n.network === b.network))));

// Easy to say at a front desk and hard to mistype.
const WORDS = "AMBER ANCHOR ARROW AUTUMN BAMBOO BEACON BRIDGE BRONZE CANYON CEDAR CLOVER COPPER CORAL COTTON CRYSTAL DESERT EMBER FALCON FEATHER FOREST GARDEN GINGER GRANITE HARBOR HAZEL HONEY INDIGO ISLAND IVORY JASMINE JUNGLE LAGOON LANTERN LEMON LINEN MAPLE MARBLE MEADOW MERCURY MONSOON OCEAN OLIVE ORCHID PALACE PEBBLE PEPPER PLANET PRAIRIE QUARTZ RIBBON RIVER SADDLE SAFFRON SILVER SUMMER SUNSET TIMBER TUNDRA VALLEY VELVET WALNUT WILLOW WINTER ZEPHYR".split(" ");
const pad = (n: number) => String(n).padStart(2, "0");
const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Today's, this week's or this month's password, and when it changes. Hotel time. */
export function passwordNow(area: Pick<Area, "secret" | "password">, now: Date): { text: string; until: Date } | null {
  if (!area.password) return null;
  const { every } = area.password, start = new Date(now.getFullYear(), now.getMonth(), every === "month" ? 1 : now.getDate());
  if (every === "week") start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  const until = new Date(start);
  if (every === "month") until.setMonth(until.getMonth() + 1); else until.setDate(until.getDate() + (every === "week" ? 7 : 1));
  const n = createHmac("sha256", area.secret).update(every + dayOf(start)).digest().readUIntBE(0, 6);
  return { text: WORDS[n % WORDS.length] + String(Math.floor(n / WORDS.length) % 10_000).padStart(4, "0"), until };
}

export const priceAfter = (plan: Pick<WifiPlan, "priceCents">, promo?: Pick<Promo, "percentOff"> | null) => Math.round((plan.priceCents * (100 - (promo?.percentOff ?? 0))) / 100);
export const promoWorks = (p: Promo, areaId: string | undefined, now: Date) => p.validUntil > now && p.uses < p.maxUses && (!p.areaIds.length || (!!areaId && p.areaIds.includes(areaId)));
export const money = (cents: number, currency: string) => new Intl.NumberFormat("en", { style: "currency", currency }).format(cents / 100);

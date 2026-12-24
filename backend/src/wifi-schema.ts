import { z } from "zod";
import { LANGUAGES, PORTAL_FONTS, PORTAL_LAYOUTS, PORTAL_THEMES, LOGO_ALIGNS, TRANSLATED } from "./wifi.js";

export const kbps = z.number().int().min(100).max(10_000_000);
export const DEVICE_KINDS = ["PRINTER", "PHONE", "SCANNER", "OTHER"] as const;
export const MAX_ALLOWED_DEVICES = 200;
export const allowedDeviceBody = z.object({
  name: z.string().trim().min(1).max(60),
  kind: z.enum(DEVICE_KINDS),
  mac: z.string().trim().regex(/^[0-9a-fA-F]{2}([:-][0-9a-fA-F]{2}){5}$/, "Enter a MAC address like aa:bb:cc:dd:ee:ff").transform((m) => m.toLowerCase().replaceAll("-", ":")),
  ip: z.ipv4().nullable().default(null),
  downKbps: kbps,
  upKbps: kbps,
}).strict();
export const dataMb = z.number().int().min(10).max(10_000_000);
export const planBody = z.object({
  name: z.string().trim().min(1).max(60),
  downKbps: kbps,
  upKbps: kbps,
  maxDevices: z.number().int().min(1).max(20),
  durationMinutes: z.number().int().min(30).max(43_200),
  /** On the room bill, in the hotel's currency. 0 is free. */
  priceCents: z.number().int().min(0).max(1_000_000).optional(),
  description: z.string().trim().max(160).optional(),
  dataMb: dataMb.nullable().optional(),
  dataPer: z.enum(["DAY", "STAY"]).optional(),
  slowDownKbps: kbps.optional(),
  slowUpKbps: kbps.optional(),
  isFreePlan: z.boolean().optional(),
  active: z.boolean().optional(),
});
export const mac = z.string().trim().regex(/^[0-9a-fA-F]{2}([:-][0-9a-fA-F]{2}){5}$/, "Enter a MAC address like aa:bb:cc:dd:ee:ff").transform((m) => m.toLowerCase().replaceAll("-", ":"));
/** Limits for up to 500 devices at once. Leaving a field out keeps what each device has. */
export const deviceRulesBody = z.object({
  macs: z.array(mac).min(1).max(500),
  label: z.string().trim().max(60).optional(),
  downKbps: kbps.nullable().optional(),
  upKbps: kbps.nullable().optional(),
  dataMb: dataMb.nullable().optional(),
  blocked: z.boolean().optional(),
  unlimited: z.boolean().optional(),
  until: z.coerce.date().nullable().optional(),
}).strict();
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 18:30");
export const fairUseBody = z.object({
  busy: z.array(z.object({
    days: z.array(z.number().int().min(0).max(6)).min(1, "Choose at least one day").max(7), from: time, to: time,
    percent: z.number().int().min(5).max(95), planIds: z.array(z.string().max(64)).max(50),
  }).strict().refine((w) => w.from !== w.to, "The two times must differ")).max(10),
}).strict();
export const portalBody = z
  .object({
    termsIntro: z.string().trim().min(1).max(64),
    termsTitle: z.string().trim().min(1).max(60),
    termsAccept: z.string().trim().min(1).max(40),
    planHeading: z.string().trim().max(65),
    headlineFont: z.enum(PORTAL_FONTS),
    headline: z.string().trim().max(64),
    helpHeading: z.string().trim().min(1).max(40),
    helpText: z.string().trim().min(1).max(600),
    termsLabel: z.string().trim().min(1).max(24),
    roomLabel: z.string().trim().min(1).max(24),
    codeLabel: z.string().trim().min(1).max(24),
    codePlaceholder: z.string().trim().min(1).max(40),
    roomField: z.string().trim().min(1).max(40),
    surnameField: z.string().trim().min(1).max(40),
    onlineHeading: z.string().trim().min(1).max(80),
    castHeading: z.string().trim().min(1).max(80),
    castNote: z.string().trim().max(160),
    menusHeading: z.string().trim().min(1).max(50),
    pagesHeading: z.string().trim().min(1).max(50),
    tvHeading: z.string().trim().min(1).max(60),
    showNetwork: z.boolean(),
    showHelp: z.boolean(),
    welcomeTv: z.boolean(),
    primaryMethod: z.enum(["terms", "room", "code"]),
    buttonShape: z.enum(["pill", "soft", "square"]),
    hotelName: z.string().trim().min(1).max(80),
    networkName: z.string().trim().max(32),
    logoAssetId: z.string().nullable(),
    backgroundAssetId: z.string().nullable(),
    brandColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a colour like #1f6f5c"),
    font: z.enum(PORTAL_FONTS),
    welcomeText: z.string().max(300),
    termsText: z.string().max(5000),
    termsButton: z.string().trim().min(1).max(40),
    codeButton: z.string().trim().min(1).max(40),
    methodTerms: z.boolean(),
    methodCode: z.boolean(),
    layout: z.enum(PORTAL_LAYOUTS),
    theme: z.enum(PORTAL_THEMES),
    showSpeed: z.boolean(),
    freeNote: z.string().max(200),
    codeHeading: z.string().max(80),
    codeHint: z.string().max(200),
    onlineText: z.string().max(200),
    logoSize: z.number().int().min(24).max(160),
    logoAlign: z.enum(LOGO_ALIGNS),
    logoPlate: z.boolean(),
    showHotelName: z.boolean(),
    backgroundFocusX: z.number().min(0).max(100),
    backgroundFocusY: z.number().min(0).max(100),
    backgroundDim: z.number().int().min(0).max(80),
    welcomeCast: z.boolean(),
    welcomeMenus: z.boolean(),
    welcomePages: z.boolean(),
    methodRoom: z.boolean(),
    roomPlanId: z.string().max(64).nullable(),
    roomHeading: z.string().trim().min(1).max(80),
    roomButton: z.string().trim().min(1).max(40),
    currency: z.string().refine((c) => Intl.supportedValuesOf("currency").includes(c), "Choose a currency"),
    /** What the hotel's own wording is written in. */
    language: z.enum(LANGUAGES),
    blocksHeading: z.string().trim().max(60),
    /** Offers and services shown once a guest is online. */
    blocks: z.array(z.object({
      title: z.string().trim().min(1).max(60), text: z.string().trim().max(160), imageAssetId: z.string().max(64).nullable(),
      url: z.union([z.literal(""), z.url({ protocol: /^https$/, error: "Use an address that starts with https://" })]).refine((v) => v.length <= 500, "That address is too long"),
    }).strict()).max(8),
    /** Wording for other languages, by language code. Anything left out stays in the main language. */
    translations: z.partialRecord(z.enum(LANGUAGES), z.object(Object.fromEntries(TRANSLATED.map((k) => [k, z.string().max(k === "termsText" ? 5000 : k === "helpText" ? 600 : 300)])) as Record<(typeof TRANSLATED)[number], z.ZodString>).partial().strict()),
  })
  .partial();

/** A page of its own holds only what differs from the hotel's page. The currency is the hotel's. */
export const portalDesign = portalBody.omit({ currency: true, methodTerms: true, methodCode: true, methodRoom: true, roomPlanId: true }).strict();
export type PortalDesign = z.infer<typeof portalDesign>;

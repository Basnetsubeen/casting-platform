import { randomInt } from "node:crypto";

export type WifiPlan = {
  id: string;
  name: string;
  downKbps: number;
  upKbps: number;
  maxDevices: number;
  durationMinutes: number;
  /** On the room bill, in the hotel's currency. 0 is free. */
  priceCents: number;
  description: string;
  /** Data before the speed drops, for each guest code or device. Null means no limit. */
  dataMb: number | null;
  /** DAY or STAY */
  dataPer: string;
  slowDownKbps: number;
  slowUpKbps: number;
  isFreePlan: boolean;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type WifiCodeKind = "GUEST" | "SHARED";

export type WifiCode = {
  stayId?: string | null;
  id: string;
  code: string;
  kind: WifiCodeKind;
  planId: string;
  downKbps: number | null;
  upKbps: number | null;
  maxDevices: number | null;
  /** Instead of the plan's allowance. */
  dataMb: number | null;
  validFrom: Date | null;
  validUntil: Date | null;
  firstUsedAt: Date | null;
  /** Staff note such as "Conference room B" — never a guest's name. */
  note: string | null;
  /** Set on codes made by room-and-surname sign-in; revoked at checkout. */
  roomNumber: string | null;
  /** Different devices that may ever use a shared code. Null means no limit. */
  maxUses: number | null;
  /** Areas the code works in. Empty means everywhere. */
  areaIds: string[];
  createdBy: string;
  revokedAt: Date | null;
  createdAt: Date;
};

export type WifiMethod = "TERMS" | "CODE";
export type WifiEndReason = "EXPIRED" | "DISCONNECTED" | "CODE_REVOKED" | "REPLACED";

export type WifiSession = {
  id: string;
  mac: string;
  ip: string;
  method: WifiMethod;
  planId: string;
  codeId: string | null;
  areaId: string | null;
  downKbps: number;
  upKbps: number;
  startedAt: Date;
  expiresAt: Date;
  endedAt: Date | null;
  endReason: WifiEndReason | null;
  bytesDown: number;
  bytesUp: number;
  /** Last cumulative tc counters read for this session, to turn the next read into a delta. */
  lastDownCounter: number;
  lastUpCounter: number;
};

export type Rate = { downKbps: number; upKbps: number };

/** No 0/O, 1/I/L: codes are read off paper and typed on phones. */
export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 8;

export function generateCode(random: (max: number) => number = randomInt, length = CODE_LENGTH): string {
  let out = "";
  for (let i = 0; i < length; i++) out += CODE_ALPHABET[random(CODE_ALPHABET.length)];
  return out;
}

export function normalizeCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]+/g, "");
}

export function resolveRate(plan: WifiPlan, code?: WifiCode | null, override?: Rate | null): Rate {
  if (override) return { ...override };
  return { downKbps: code?.downKbps ?? plan.downKbps, upKbps: code?.upKbps ?? plan.upKbps };
}

const minutes = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);

export const CODE_MESSAGES = {
  UNKNOWN: "That code isn't valid. Check it and try again.",
  REVOKED: "That code is no longer valid. Ask the front desk.",
  NOT_YET: "That code isn't active yet.",
  EXPIRED: "That code has expired. Ask the front desk for a new one.",
  WRONG_AREA: "That code doesn't work in this part of the hotel. Ask the front desk.",
  PLAN_OFF: "That code's plan is switched off. Ask the front desk.",
} as const;

export type CodeRefusal = keyof typeof CODE_MESSAGES | "FULL";
export type CodeCheck = { ok: true; expiresAt: Date } | { ok: false; reason: CodeRefusal; message: string };

const refuse = (reason: keyof typeof CODE_MESSAGES): CodeCheck => ({ ok: false, reason, message: CODE_MESSAGES[reason] });

/** Whether `mac` may sign in with `code` now; `activeOnCode` are the code's devices online. */
export function checkCode(
  code: WifiCode,
  plan: WifiPlan,
  activeOnCode: { mac: string }[],
  mac: string,
  now: Date,
  areaId?: string,
): CodeCheck {
  if (code.revokedAt) return refuse("REVOKED");
  if (code.areaIds.length && !(areaId && code.areaIds.includes(areaId))) return refuse("WRONG_AREA");
  if (!plan.active) return refuse("PLAN_OFF");

  let expiresAt: Date;
  if (code.kind === "SHARED") {
    if (code.validFrom && code.validFrom > now) return refuse("NOT_YET");
    if (!code.validUntil || code.validUntil <= now) return refuse("EXPIRED");
    expiresAt = code.validUntil;
  } else {
    expiresAt = minutes(code.firstUsedAt ?? now, plan.durationMinutes);
    if (expiresAt <= now) return refuse("EXPIRED");
  }

  const limit = code.maxDevices ?? plan.maxDevices;
  const others = activeOnCode.filter((s) => s.mac !== mac).length;
  if (others >= limit) {
    return {
      ok: false,
      reason: "FULL",
      message: `This code is already in use on ${others} device${others === 1 ? "" : "s"}. Ask the front desk.`,
    };
  }
  return { ok: true, expiresAt };
}

/** True when as many different devices as the code allows have used it, and this isn't one of them. */
export async function usedUp(wifi: { devicesOfCode(id: string): Promise<string[]> }, code: WifiCode, mac: string): Promise<boolean> {
  // shortcut: two devices at the very same moment can both take the last use. Count in the database if that ever matters.
  if (!code.maxUses) return false;
  const used = await wifi.devicesOfCode(code.id);
  return !used.includes(mac) && used.length >= code.maxUses;
}

export type CodeStatus = "unused" | "active" | "expired" | "revoked";

export function codeStatus(code: WifiCode, plan: WifiPlan, now: Date): CodeStatus {
  if (code.revokedAt) return "revoked";
  if (code.kind === "SHARED") {
    if (!code.validUntil || code.validUntil <= now) return "expired";
    return code.validFrom && code.validFrom > now ? "unused" : "active";
  }
  if (!code.firstUsedAt) return "unused";
  return minutes(code.firstUsedAt, plan.durationMinutes) <= now ? "expired" : "active";
}

/** When a code stops letting devices on: GUEST from first use (null if unused), SHARED its end date. */
export function codeExpiry(code: WifiCode, plan: WifiPlan): Date | null {
  if (code.kind === "SHARED") return code.validUntil;
  return code.firstUsedAt ? minutes(code.firstUsedAt, plan.durationMinutes) : null;
}

export function termsExpiry(plan: WifiPlan, now: Date): Date {
  return minutes(now, plan.durationMinutes);
}

/** The gateway's local calendar date, YYYY-MM-DD. */
export function localDay(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const PORTAL_FONTS = ["system", "serif", "rounded", "mono"] as const;
export type PortalFont = (typeof PORTAL_FONTS)[number];
export const PORTAL_LAYOUTS = ["card", "cover", "split"] as const;
export type PortalLayout = (typeof PORTAL_LAYOUTS)[number];
export const PORTAL_THEMES = ["light", "dark"] as const;
export const LOGO_ALIGNS = ["left", "center", "right"] as const;
export type LogoAlign = (typeof LOGO_ALIGNS)[number];
export type PortalTheme = (typeof PORTAL_THEMES)[number];

/** Languages a sign-in page can offer. English is what the built-in wording uses. */
export const LANGUAGES = ["en", "ar", "de", "es", "fr", "hi", "id", "it", "ja", "ko", "ne", "nl", "pt", "ru", "th", "tr", "vi", "zh"] as const;
/** Wording guests read, so it can be translated. */
export const TRANSLATED = ["headline", "welcomeText", "helpHeading", "helpText", "termsLabel", "roomLabel", "codeLabel", "codePlaceholder", "roomField", "surnameField", "onlineHeading", "onlineText",
  "castHeading", "castNote", "menusHeading", "pagesHeading", "tvHeading", "termsIntro", "termsTitle", "termsAccept", "termsText", "termsButton", "codeButton", "freeNote", "codeHeading", "codeHint", "roomHeading", "roomButton", "planHeading", "blocksHeading"] as const;
export type PortalBlock = { title: string; text: string; url: string; imageAssetId: string | null };

/** The guest portal's look and sign-in options (Guest gateway → Captive portals). */
export type PortalSettings = {
  termsIntro: string;
  termsTitle: string;
  termsAccept: string;
  planHeading: string;
  headlineFont: PortalFont;
  headline: string;
  helpHeading: string;
  helpText: string;
  termsLabel: string;
  roomLabel: string;
  codeLabel: string;
  codePlaceholder: string;
  roomField: string;
  surnameField: string;
  onlineHeading: string;
  castHeading: string;
  castNote: string;
  menusHeading: string;
  pagesHeading: string;
  tvHeading: string;
  showNetwork: boolean;
  showHelp: boolean;
  welcomeTv: boolean;
  primaryMethod: "terms" | "room" | "code";
  buttonShape: "pill" | "soft" | "square";
  hotelName: string;
  /** Wi-Fi name printed on code cards. */
  networkName: string;
  logoAssetId: string | null;
  backgroundAssetId: string | null;
  brandColor: string;
  font: PortalFont;
  welcomeText: string;
  termsText: string;
  termsButton: string;
  codeButton: string;
  methodTerms: boolean;
  methodCode: boolean;
  /** card: centred card; cover: full-screen photo, sign-in at the bottom; split: photo beside the form. */
  layout: PortalLayout;
  theme: PortalTheme;
  /** Show the plan's speed on the free option and the "online" screen. */
  showSpeed: boolean;
  freeNote: string;
  codeHeading: string;
  codeHint: string;
  onlineText: string;
  /** Logo height in CSS px. */
  logoSize: number;
  logoAlign: LogoAlign;
  /** White rounded backing behind the logo, for dark logos on a dark or busy background. */
  logoPlate: boolean;
  /** Off when the logo already spells the hotel's name; the name stays for screen readers. */
  showHotelName: boolean;
  /** Point of the photo (in % from the top-left) kept in view when the screen crops it. */
  backgroundFocusX: number;
  backgroundFocusY: number;
  /** Darkening over the photo, 0–80 %. */
  backgroundDim: number;
  /** What the "You're online" page offers next: a link to cast to the room TV, menus, and the hotel's info pages. */
  welcomeCast: boolean;
  welcomeMenus: boolean;
  welcomePages: boolean;
  /** Sign in with room number and surname, on roomPlanId; the surname is checked against the name staff entered at check-in. */
  methodRoom: boolean;
  roomPlanId: string | null;
  roomHeading: string;
  roomButton: string;
  currency: string;
  language: (typeof LANGUAGES)[number];
  blocksHeading: string;
  blocks: PortalBlock[];
  translations: Partial<Record<(typeof LANGUAGES)[number], Partial<Record<(typeof TRANSLATED)[number], string>>>>;
};

export const DEFAULT_PORTAL_SETTINGS: PortalSettings = {
  termsIntro: "I agree to the",
  termsTitle: "terms of use",
  termsAccept: "I agree",
  planHeading: "",
  headlineFont: "serif",
  headline: "Welcome.",
  helpHeading: "Need help?",
  helpText: "Check that you’re connected to the hotel Wi-Fi. If you need an access code or help getting online, please contact reception.",
  termsLabel: "Free Wi-Fi",
  roomLabel: "Room",
  codeLabel: "Access code",
  codePlaceholder: "Enter code",
  roomField: "Room",
  surnameField: "Surname",
  onlineHeading: "You're online",
  castHeading: "Cast to your room TV",
  castNote: "Watch your own shows on the big screen",
  menusHeading: "Menus",
  pagesHeading: "Hotel information",
  tvHeading: "Watch hotel TV",
  showNetwork: true,
  showHelp: true,
  welcomeTv: true,
  primaryMethod: "terms",
  buttonShape: "pill",
  hotelName: "Guest Wi-Fi",
  networkName: "",
  logoAssetId: null,
  backgroundAssetId: null,
  brandColor: "#1f6f5c",
  font: "system",
  welcomeText: "Connect to the internet for your stay.",
  termsText: "Use this network lawfully and respectfully. The hotel may limit speed or disconnect devices that disrupt other guests.",
  termsButton: "Connect for free",
  codeButton: "Connect",
  methodTerms: true,
  methodCode: true,
  layout: "card",
  theme: "light",
  showSpeed: true,
  freeNote: "No code needed. One tap and you're online.",
  codeHeading: "Have an access code?",
  codeHint: "Your code is on your key card or from reception.",
  onlineText: "You can close this page and start browsing.",
  logoSize: 52,
  logoAlign: "left",
  logoPlate: false,
  showHotelName: true,
  backgroundFocusX: 50,
  backgroundFocusY: 50,
  backgroundDim: 35,
  welcomeCast: true,
  welcomeMenus: true,
  welcomePages: true,
  methodRoom: false,
  roomPlanId: null,
  roomHeading: "Staying with us?",
  roomButton: "Connect",
  currency: "USD",
  language: "en",
  blocksHeading: "",
  blocks: [],
  translations: {},
};

const NAME_FILLER = new Set(["mr", "mrs", "ms", "miss", "mx", "dr", "prof", "the", "family", "and"]);
const nameWords = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[\u2019']/g, "")
    .split(/[^\p{L}]+/u)
    .filter((w) => w && !NAME_FILLER.has(w));

/** True when every word the guest typed is a whole word of the check-in name (case, accents and titles ignored). */
export function surnameMatches(guestName: string, input: string): boolean {
  const typed = nameWords(input);
  if (typed.length === 0 || typed.some((w) => w.length < 2)) return false;
  const known = new Set(nameWords(guestName));
  return typed.every((w) => known.has(w));
}

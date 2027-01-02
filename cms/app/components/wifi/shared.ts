// Shapes returned by backend/src/wifi-routes.ts and portal-routes.ts (dates arrive as ISO strings).

export type Plan = {
  id: string;
  name: string;
  downKbps: number;
  upKbps: number;
  maxDevices: number;
  durationMinutes: number;
  priceCents: number;
  description: string;
  dataMb: number | null;
  dataPer: "DAY" | "STAY";
  slowDownKbps: number;
  slowUpKbps: number;
  isFreePlan: boolean;
  active: boolean;
};

export type CodeStatus = "unused" | "active" | "expired" | "revoked";

export type CodeRow = {
  id: string;
  code: string;
  kind: "GUEST" | "SHARED";
  planId: string;
  areaIds: string[];
  planName: string;
  downKbps: number | null;
  upKbps: number | null;
  maxDevices: number | null;
  maxUses: number | null;
  dataMb: number | null;
  validFrom: string | null;
  validUntil: string | null;
  firstUsedAt: string | null;
  note: string | null;
  createdBy: string;
  revokedAt: string | null;
  createdAt: string;
  status: CodeStatus;
  expiresAt: string | null;
  devicesOnline: number;
};

export type DeviceRule = { mac: string; label: string; downKbps: number | null; upKbps: number | null; dataMb: number | null; blocked: boolean; unlimited: boolean; until: string | null; updatedBy: string };
export type BusyWindow = { days: number[]; from: string; to: string; percent: number; planIds: string[] };
type Speed = { downKbps: number; upKbps: number };
export type SessionRow = {
  room: string | null;
  area: string | null;
  label: string;
  dataPer: "DAY" | "STAY";
  rule: DeviceRule | null;
  /** The speed it gets now, and why it is slower than its plan. */
  limit: (Speed & { usedBytes: number | null; dataMb: number | null; reason: "data" | "busy" | "line" | null }) | null;
  /** What it uses now. Null while the gateway has no reading. */
  now: Speed | null;
  id: string;
  mac: string;
  ip: string;
  method: "TERMS" | "CODE";
  planName: string;
  code: string | null;
  downKbps: number;
  upKbps: number;
  startedAt: string;
  expiresAt: string;
  bytesDown: number;
  bytesUp: number;
};

export type PortalFont = "system" | "serif" | "rounded" | "mono";
export type PortalLayout = "card" | "cover" | "split";
export type PortalTheme = "light" | "dark";
export type LogoAlign = "left" | "center" | "right";

export const LANGUAGES = ["en", "ar", "de", "es", "fr", "hi", "id", "it", "ja", "ko", "ne", "nl", "pt", "ru", "th", "tr", "vi", "zh"] as const;
export type Language = (typeof LANGUAGES)[number];
export const languageName = (code: string) => new Intl.DisplayNames(undefined, { type: "language" }).of(code) ?? code;
/** Wording guests read, in the order they meet it. Matches TRANSLATED in backend/src/wifi.ts. */
export const WORDING = {
  headline: "Welcome headline", welcomeText: "Welcome text", termsLabel: "Free tab", roomLabel: "Room tab", codeLabel: "Access code tab", planHeading: "Plan heading", freeNote: "Free option note", termsIntro: "Consent text before link",
  termsTitle: "Terms link", termsAccept: "Accept terms button", termsButton: "Terms button", termsText: "Terms of use", roomHeading: "Room sign-in heading", roomField: "Room field", surnameField: "Surname field", roomButton: "Room sign-in button",
  codeHeading: "Access code heading", codePlaceholder: "Code placeholder", codeHint: "Access code hint", codeButton: "Code button", onlineHeading: "Connected heading", onlineText: "Message once online", tvHeading: "TV button", castHeading: "Casting button",
  castNote: "Casting description", menusHeading: "Menu heading", pagesHeading: "Hotel information heading", blocksHeading: "Offers heading", helpHeading: "Help button", helpText: "Help text",
} as const;
export type Wording = keyof typeof WORDING;

export type PortalSettings = {
  currency: string;
  /** What the hotel's own wording is written in. */
  language: Language;
  blocksHeading: string;
  blocks: { title: string; text: string; url: string; imageAssetId: string | null }[];
  translations: Partial<Record<Language, Partial<Record<Wording, string>>>>;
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
  layout: PortalLayout;
  theme: PortalTheme;
  showSpeed: boolean;
  freeNote: string;
  codeHeading: string;
  codeHint: string;
  onlineText: string;
  logoSize: number;
  logoAlign: LogoAlign;
  logoPlate: boolean;
  showHotelName: boolean;
  backgroundFocusX: number;
  backgroundFocusY: number;
  backgroundDim: number;
  welcomeCast: boolean;
  welcomeMenus: boolean;
  welcomePages: boolean;
  methodRoom: boolean;
  roomPlanId: string | null;
  roomHeading: string;
  roomButton: string;
};

/** A page of its own holds only what differs from the hotel's page. */
export type PortalDesign = Partial<Omit<PortalSettings, "currency" | "methodTerms" | "methodCode" | "methodRoom" | "roomPlanId">>;
export type SignInPage = { id: string; name: string; design: PortalDesign };
export type GuestNetwork = { id: string; name: string; subnet: string; internet: boolean; pool: { start: string; end: string } | null; signIn: boolean };
/** One guest network and everything a guest there meets, from backend/src/links.ts. */
export type NetworkLinks = { id: string; name: string; subnet: string; signIn: boolean; dhcp: boolean; nat: boolean; off: boolean; area: { id: string; name: string } | null; page: string; ways: (keyof typeof METHODS | "brand")[]; plans: string[]; codes: number; problems: string[] };

export const AREA_KINDS = { PROPERTY: "Hotel on a shared gateway", ROOMS: "Guest rooms", MEETING: "Meetings and events", PUBLIC: "Public areas", STAFF: "Staff", OTHER: "Something else" } as const;
export const METHODS = { terms: "Free, after accepting the terms", room: "Room number and surname", code: "Access code", sms: "Code by text message" } as const;
export type Area = {
  id: string; name: string; kind: keyof typeof AREA_KINDS; bindings: { network?: string; subnet: string }[]; portalId: string | null; methods: (keyof typeof METHODS)[]; freePlanId: string | null; roomPlanIds: string[];
  vip: { level: string; planId: string }[]; rememberDays: number; landingUrl: string | null; stayOnPage: boolean; brand: { url: string; fallback: "free" | "code"; hasKey?: boolean; key?: string } | null; password: { every: "day" | "week" | "month"; planId: string } | null; passwordNow: { text: string; until: string } | null;
};
export type Promo = { id: string; code: string; percentOff: number; validUntil: string; maxUses: number; uses: number; areaIds: string[] };
export type Charge = {
  id: string; planName: string; areaName: string; roomNumber: string; amountCents: number; currency: string; promo: string | null; message: string | null; createdAt: string; doneBy: string | null;
  state: "WAITING" | "SENDING" | "POSTED" | "REFUSED" | "MANUAL" | "UNSURE" | "CANCELLED";
};
export { money } from "../../lib/money";

export const mbps = (kbps: number) => `${+(kbps / 1000).toFixed(1)} Mbps`;
export const toKbps = (mbpsText: string) => Math.round(parseFloat(mbpsText) * 1000);

export function bytes(n: number): string {
  if (n < 1e6) return `${Math.round(n / 1e3)} kB`;
  if (n < 1e9) return `${(n / 1e6).toFixed(1)} MB`;
  return `${(n / 1e9).toFixed(2)} GB`;
}

export function duration(minutes: number): string {
  if (minutes % 1440 === 0) return `${minutes / 1440} ${minutes === 1440 ? "day" : "days"}`;
  if (minutes % 60 === 0) return `${minutes / 60} h`;
  return `${minutes} min`;
}

export const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";

export const STATUS_CLASS: Record<CodeStatus, string> = {
  unused: "status-degraded",
  active: "status-online",
  expired: "status-offline",
  revoked: "status-offline",
};

export const STATUS_LABEL: Record<CodeStatus, string> = {
  unused: "Not used yet",
  active: "In use",
  expired: "Expired",
  revoked: "Revoked",
};

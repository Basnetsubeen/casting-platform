// Shapes returned by backend/src/wifi-routes.ts and portal-routes.ts (dates arrive as ISO strings).

export type Plan = {
  id: string;
  name: string;
  downKbps: number;
  upKbps: number;
  maxDevices: number;
  durationMinutes: number;
  isFreePlan: boolean;
  active: boolean;
};

export type CodeStatus = "unused" | "active" | "expired" | "revoked";

export type CodeRow = {
  id: string;
  code: string;
  kind: "GUEST" | "SHARED";
  planId: string;
  planName: string;
  downKbps: number | null;
  upKbps: number | null;
  maxDevices: number | null;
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

export type SessionRow = {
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

export type PortalSettings = {
  networkDesigns?: { network?: string; access?:"terms"|"code"|"room"; subnet:string; headline:string; welcomeText:string; networkName:string; brandColor:string; theme:PortalTheme; layout:PortalLayout }[];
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

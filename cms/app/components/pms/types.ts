// Shapes returned by backend/src/pms/routes.ts.

export type PmsAdapter = "manual" | "fias" | "ohip" | "webhook";
export type FiasCfg = { mode: "connect" | "listen"; host: string; port: number; keepAliveSec: number; charset: "utf-8" | "windows-1252" };
export type OhipCfg = { gatewayUrl: string; clientId: string; appKey: string; hotelId: string; pollSec: number; transactionCode?: string; cashierId?: string };

export type PmsConfig = {
  adapter: PmsAdapter;
  fias?: FiasCfg;
  ohip?: OhipCfg;
  clientSecretSet: boolean;
  webhookTokenSet: boolean;
  nameFormat: string;
  welcomeSentence: string;
  ignoreZeros: boolean;
  guestBill: "off" | "view" | "checkout";
  roomStatus?: boolean;
  warning?: string;
};

export type PmsStatus = {
  adapter: PmsAdapter;
  state: "off" | "connecting" | "connected" | "error";
  message: string;
  lastEventAt: string | null;
  lastResyncAt: string | null;
};

export type PmsEvent = {
  at: string;
  type: string;
  room: string | null;
  reservationId: string | null;
  result: string;
  note: string | null;
  guestName: string | null;
};

/** Mirrors backend/src/pms/format.ts for the live example (sample guest only). */
const cap = (s: string) => s.toLocaleLowerCase().replace(/(^|[\s'-])(\S)/gu, (_, sep: string, c: string) => sep + c.toLocaleUpperCase());
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

export function sampleWelcome(nameFormat: string, sentence: string, hotel = "the hotel"): string {
  const map: Record<string, string> = {
    TITLE: "MR", Title: cap("MR"), title: "mr", First: "Sam", FIRST: "SAM", LAST: "TAYLOR", Last: "Taylor",
  };
  const name = squash(nameFormat.replace(/\{(\w+)\}/g, (m, k: string) => (k in map ? map[k] : m)));
  const s = squash(sentence.replace(/\{Name\}/g, name).replace(/\{Hotel\}/g, hotel));
  return name ? s : s.replace(/\s*,$/, "");
}

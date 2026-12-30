import type { FiasConfig, OhipConfig } from "./client.js";
import { welcomeSentence } from "./format.js";

export type PmsAdapter = "manual" | "fias" | "ohip" | "webhook";

/** SiteConfig id "pms". Secrets (ohipSecret, webhookTokenHash) never leave the backend. */
export type PmsSettingsRecord = {
  adapter: PmsAdapter;
  fias?: FiasConfig;
  ohip?: Omit<OhipConfig, "clientSecret">;
  ohipSecret?: string;
  webhookTokenHash?: string;
  nameFormat: string;
  welcomeSentence: string;
  ignoreZeros: boolean;
  /** What guests may do with their bill on the room TV. Only with a link that can read bills. */
  guestBill?: "off" | "view" | "checkout";
  /** Tell the property system when housekeeping changes a room. FIAS only. */
  roomStatus?: boolean;
};

export const billOnTv = (s: PmsSettingsRecord) => (s.adapter === "fias" || s.adapter === "ohip" ? s.guestBill ?? "off" : "off");

export const DEFAULT_PMS_SETTINGS: PmsSettingsRecord = {
  adapter: "manual",
  nameFormat: "{TITLE} {First} {LAST}",
  welcomeSentence: "Welcome {Name}",
  ignoreZeros: true,
};

/** The TV's welcome line; null when no guest is in the room (unchanged no-guest behaviour). */
export async function personalizedWelcome(
  store: { settings(): Promise<PmsSettingsRecord> },
  guestName: string | null | undefined,
  hotelName: string,
): Promise<string | null> {
  const name = guestName?.trim();
  return name ? welcomeSentence((await store.settings()).welcomeSentence, name, hotelName) : null;
}

const noPmsGuest = {
  guestTitle: null,
  guestFirstName: null,
  guestLastName: null,
  guestLanguage: null,
  guestVip: null,
  reservationId: null,
  guestDeparture: null,
};

/**
 * Room fields for a staff guest edit. A new name makes a manual guest matched on any word of it for
 * room Wi-Fi (guestLastName null) and drops the old reservation; an unchanged name (a desk re-save)
 * leaves the guest as it is. null clears everything.
 */
export function staffGuestFields(name: string | null, previousName: string | null) {
  const n = name?.trim() || null;
  if (!n) return { ...noPmsGuest, guestDisplayName: null, guestSource: null };
  if (n === (previousName ?? null)) return { guestDisplayName: n };
  return { ...noPmsGuest, guestDisplayName: n, guestLastName: null, guestSource: "MANUAL" };
}

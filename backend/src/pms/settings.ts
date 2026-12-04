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
};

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

/** Room fields for a staff guest edit: a name makes a manual guest; null clears every guest field. */
export function staffGuestFields(name: string | null) {
  const n = name?.trim() || null;
  if (n) return { guestDisplayName: n, guestLastName: n.split(/\s+/).at(-1)!, guestSource: "MANUAL" };
  return {
    guestDisplayName: null,
    guestTitle: null,
    guestFirstName: null,
    guestLastName: null,
    guestLanguage: null,
    guestVip: null,
    reservationId: null,
    guestDeparture: null,
    guestSource: null,
  };
}

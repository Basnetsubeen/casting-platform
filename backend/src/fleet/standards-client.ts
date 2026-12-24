import { z } from "zod";
import type { WifiStore } from "../wifi-store.js";
import { EMPTY, standardSettings, type StandardSettings } from "./standards.js";

const kept = z.object({ hash: z.string().regex(/^(?:none|[a-z0-9]{3,64})$/), settings: standardSettings });
interface Parts {
  wifi: Pick<WifiStore, "saveStandardHours">;
  load: () => Promise<unknown>; save: (value: object) => Promise<void>;
  fetch: () => Promise<unknown>;
  /** False while the security service can't take them. */
  security: (rules: Omit<StandardSettings, "busy">) => Promise<boolean>;
}
/** Keeps head office's rules applied at one hotel, on top of its own settings. They stay when the hub can't be reached. */
export class StandardsClient {
  private has: z.infer<typeof kept> = { hash: "none", settings: EMPTY };
  private failed = false;
  constructor(private readonly parts: Parts) {}
  /** What the hub is told: the rules in force, and what isn't working. */
  get answer() { return this.has.hash + (this.failed ? "!security" : ""); }
  async start() {
    const saved = kept.safeParse(await this.parts.load().catch(() => null));
    if (!saved.success) return;
    this.has = saved.data;
    await this.apply();
  }
  /** `hash` is null when the hub is too old to have standards. */
  async offered(hash: string | null) {
    if (!hash) return;
    if (hash !== this.has.hash) {
      const next = kept.safeParse(await this.parts.fetch().catch(() => null));
      if (!next.success) return;
      await this.parts.save(next.data);
      this.has = next.data;
    } else if (!this.failed) return;
    await this.apply();
  }
  private async apply() {
    const { busy, ...rules } = this.has.settings;
    await this.parts.wifi.saveStandardHours(busy.map((w) => ({ ...w, planIds: [] })));
    this.failed = !(await this.parts.security(rules).catch(() => false)) && this.needsSecurity();
  }
  /** A hotel without the security service still follows a standard that asks nothing of it. */
  private needsSecurity() {
    const { threats, guests, hotel, countries, safeSearch } = this.has.settings;
    return threats !== "off" || countries.length > 0 || safeSearch.search || safeSearch.youtube !== "off" || [guests, hotel].some((b) => b.apps.length + b.sites.length + b.files.length + b.categories.length > 0);
  }
}

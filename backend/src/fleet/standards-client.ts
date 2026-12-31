import { z } from "zod";
import type { WifiStore } from "../wifi-store.js";
import { EMPTY, fingerprint, standardSettings, type StandardSettings } from "./standards.js";

const kept = z.object({ clearing: z.boolean().optional(), hash: z.string().regex(/^(?:none|[a-z0-9]{3,64})$/), settings: standardSettings });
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
    if (!saved.success || fingerprint(saved.data.settings) !== saved.data.hash) return;
    this.has = saved.data;
    await this.apply();
  }
  /** `hash` is null when the hub is too old to have standards. */
  async offered(hash: string | null) {
    if (!hash) return;
    if (hash !== this.has.hash) {
      const next = kept.safeParse(await this.parts.fetch().catch(() => null));
      if (!next.success || next.data.hash !== hash) return;
      if (fingerprint(next.data.settings) !== hash) return;
      if (!next.data.settings.firewall?.length && (this.has.settings.firewall?.length || this.has.clearing))
        next.data.clearing = true;
      await this.parts.save(next.data);
      this.has = next.data;
    } else if (!this.failed) {
      if (this.has.settings.firewall?.length) await this.reconcile();
      return;
    }
    await this.apply();
  }
  private async apply() {
    const { busy } = this.has.settings;
    this.failed = true;
    await this.parts.wifi.saveStandardHours(busy.map((w) => ({ ...w, planIds: [] })));
    await this.reconcile();
  }
  private async reconcile() {
    const { busy: _, ...rules } = this.has.settings;
    if (this.has.clearing) rules.firewall = [];
    const applied = await this.parts.security(rules).catch(() => false);
    this.failed = !applied && (!!this.has.clearing || this.needsSecurity());
    if (applied && this.has.clearing) {
      const { clearing: _, ...done } = this.has;
      await this.parts.save(done);
      this.has = done;
    }
  }
  /** A hotel without the security service still follows a standard that asks nothing of it. */
  private needsSecurity() {
    const { threats, guests, hotel, countries, safeSearch } = this.has.settings;
    return !!this.has.settings.firewall?.length || threats !== "off" || countries.length > 0 || safeSearch.search || safeSearch.youtube !== "off" || [guests, hotel].some((b) => b.apps.length + b.sites.length + b.files.length + b.categories.length > 0);
  }
}

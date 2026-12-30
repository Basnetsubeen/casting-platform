import type { PmsApplier } from "./apply.js";
import type { PmsClient, PmsConfig } from "./client.js";
import { billOnTv, type PmsSettingsRecord } from "./settings.js";
import type { PmsStore } from "./store.js";

type Log = { info: (msg: string) => void; warn: (msg: string) => void };

const CHECK_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;
const KEEP_DAYS = 30;

/** What pms-service should run for these settings. Manual and webhook don't use it. */
export function serviceConfig(s: PmsSettingsRecord): PmsConfig {
  if (s.adapter === "fias" && s.fias) return { adapter: "fias", fias: { ...s.fias, ...(billOnTv(s) !== "off" ? { guestBill: true } : {}), ...(s.roomStatus ? { roomStatus: true } : {}) } };
  if (s.adapter === "ohip" && s.ohip && s.ohipSecret) return { adapter: "ohip", ohip: { ...s.ohip, clientSecret: s.ohipSecret } };
  return { adapter: "none" };
}

/** Error class and socket code only: messages may carry guest data. */
const describe = (err: unknown) => {
  const e = err as { name?: string; code?: string; cause?: { code?: string } } | null;
  return [e?.name ?? typeof err, e?.cause?.code ?? e?.code].filter(Boolean).join(" ");
};

/**
 * Pulls events from pms-service, applies them in order and acknowledges them. pms-service being
 * down only delays events: nothing is cleared because of it.
 */
export class PmsSync {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private pushPending = true; // push once at start, and again after a failed push
  private checkedAt = -Infinity;
  private purgedAt = -Infinity;
  private failing = new Set<string>();

  constructor(
    private readonly client: PmsClient,
    private readonly applier: PmsApplier,
    private readonly store: PmsStore,
    private readonly log: Log,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** One pass; a call while a pass runs waits for that pass instead of starting another. */
  runOnce(): Promise<void> {
    this.running ??= this.pass().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  start(everyMs = 2000): void {
    this.timer ??= setInterval(() => void this.runOnce(), everyMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async pushConfig(): Promise<void> {
    try {
      await this.client.putConfig(serviceConfig(await this.store.settings()));
      this.pushPending = false;
    } catch (err) {
      this.pushPending = true;
      throw err;
    }
  }

  private async pass() {
    await this.step("purge", () => this.purge());
    await this.step("config", () => this.checkConfig());
    await this.step("events", () => this.pull());
  }

  private async step(what: string, fn: () => Promise<void>) {
    try {
      await fn();
      if (this.failing.delete(what)) this.log.info(`PMS sync ${what}: working again`);
    } catch (err) {
      // One line per outage, not one every 2 s.
      if (!this.failing.has(what)) this.log.warn(`PMS sync ${what} failed: ${describe(err)}`);
      this.failing.add(what);
    }
  }

  private async pull() {
    let after = await this.store.lastSeq();
    let { events, hw } = await this.client.events(after);
    if (hw < after) {
      // pms-service lost its outbox and restarted at 1: our seq would skip everything forever.
      this.log.warn(`PMS sync events: pms-service sequence reset (${hw} < ${after}), starting over`);
      await this.store.saveSeq((after = 0));
      ({ events } = await this.client.events(after));
    }
    if (!events.length) return;
    for (const e of events) {
      await this.applier.apply(e);
      await this.store.saveSeq(e.seq);
    }
    await this.client.ack(events.at(-1)!.seq);
  }

  private async checkConfig() {
    const t = this.now().getTime();
    if (!this.pushPending) {
      if (t - this.checkedAt < CHECK_MS) return;
      this.checkedAt = t;
      const want = serviceConfig(await this.store.settings()).adapter;
      if ((await this.client.status()).adapter === want) return;
    }
    this.checkedAt = t;
    await this.pushConfig();
  }

  private async purge() {
    const t = this.now().getTime();
    if (t - this.purgedAt < DAY_MS) return;
    await this.store.purgeEvents(new Date(t - KEEP_DAYS * DAY_MS));
    this.purgedAt = t;
  }
}

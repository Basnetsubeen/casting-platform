import type { Charge } from "./areas.js";
import type { PmsClient } from "./pms/client.js";
import type { WifiStore } from "./wifi-store.js";

const HOUR = 3_600_000;
/** After this many tries over about a day, a charge that never left goes to the front desk. */
const MAX_TRIES = 30;

/** Puts Wi-Fi, room orders and films on the guest's room bill. A charge that may already be there is never sent again by itself. */
export class ChargePoster {
  private running: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private started = false;
  constructor(
    private readonly store: Pick<WifiStore, "charges" | "moveCharge">,
    private readonly pms: Pick<PmsClient, "charge">,
    private readonly log: { warn: (m: string) => void },
    private readonly now: () => Date = () => new Date(),
  ) {}

  runOnce(): Promise<void> {
    this.running ??= this.pass().catch(() => this.log.warn("Room charges could not be read")).finally(() => { this.running = null; });
    return this.running;
  }
  start(everyMs = 5_000) { this.timer ??= setInterval(() => void this.runOnce(), everyMs); }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  private async pass() {
    // Only this process sends, so one still marked as going out was cut off by a restart.
    if (!this.started) for (const c of await this.store.charges({ state: "SENDING" })) await this.unsure(c);
    this.started = true;
    for (const c of (await this.store.charges({ state: "WAITING", limit: 200 })).reverse()) if (c.nextTry <= this.now()) await this.send(c);
  }
  private unsure(c: Charge) {
    return this.store.moveCharge(c.id, ["SENDING"], { state: "UNSURE", message: "The connection was lost. Check the room bill before adding it." });
  }
  private async send(c: Charge) {
    const attempts = c.attempts + 1;
    if (!(await this.store.moveCharge(c.id, ["WAITING"], { state: "SENDING", attempts }))) return;
    try {
      const r = await this.pms.charge({ number: c.number, room: c.roomNumber, reservationId: c.reservationId, amountCents: c.amountCents, currency: c.currency, text: ((c.kind ?? "WIFI") === "WIFI" ? "Wi-Fi " + c.planName : c.planName).slice(0, 40) });
      const message = r.message ?? null;
      if (r.result === "posted") await this.store.moveCharge(c.id, ["SENDING"], { state: "POSTED", message: null, doneAt: this.now(), doneBy: "PMS" });
      else if (r.result === "refused") await this.store.moveCharge(c.id, ["SENDING"], { state: "REFUSED", message });
      else if (r.result === "unsure") await this.unsure(c);
      else if (attempts >= MAX_TRIES) await this.store.moveCharge(c.id, ["SENDING"], { state: "MANUAL", message });
      else await this.store.moveCharge(c.id, ["SENDING"], { state: "WAITING", message, nextTry: new Date(this.now().getTime() + Math.min(HOUR, 10_000 * 2 ** attempts)) });
    } catch {
      this.log.warn(`Room charge ${c.number}: no answer from the PMS service`);
      await this.unsure(c);
    }
  }
}

declare module "fastify" { interface FastifyInstance { charges?: ChargePoster } }

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const FRESH = 30_000, GRACE = 10 * 60_000, NONCE_LIFE = 15 * 60_000, MAX_WAITING = 20_000;
export type Reach = (url: string) => Promise<boolean>;
/** Any answer that isn't a server fault counts: the brand's page may refuse a bare request. */
export const reach: Reach = (url) => fetch(new URL(url).origin, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(3000) }).then((r) => r.status < 500, () => false);

/** Whether the brand's page answers, so guests are never sent to one that is down. */
export class BrandPages {
  private seen = new Map<string, { at: number; ok: Promise<boolean> }>();
  private down = new Map<string, number>();
  constructor(private readonly ask: Reach = reach) {}
  async up(url: string): Promise<boolean> {
    const last = this.seen.get(url);
    if (last && Date.now() - last.at < FRESH) return last.ok;
    const ok = this.ask(url).then((v) => { if (!v) this.down.set(url, Date.now()); return v; });
    this.seen.set(url, { at: Date.now(), ok });
    return ok;
  }
  /** Someone who opened the hotel's own page while it was down may finish signing in there. */
  wasDown = (url: string) => Date.now() - (this.down.get(url) ?? -Infinity) < GRACE;
}

type Waiting = { ip: string; mac: string; areaId: string; until: number };
const mark = (key: string, ...parts: (string | number)[]) => createHmac("sha256", key).update(parts.join("\n")).digest("hex");

/** The two signed messages between this hotel and the brand's page. docs/PROPERTY_NETWORK_AND_CASTING.md describes them for the brand. */
export class BrandTickets {
  // shortcut: in memory, so a restart asks guests in the middle of signing in to start again.
  private waiting = new Map<string, Waiting>();
  ask(brand: { url: string; key: string }, who: Omit<Waiting, "until">, back: string): string {
    for (const [n, w] of this.waiting) if (w.ip === who.ip || w.until < Date.now()) this.waiting.delete(n);
    if (this.waiting.size >= MAX_WAITING) this.waiting.delete(this.waiting.keys().next().value!);
    const nonce = randomBytes(24).toString("base64url"), ts = Math.floor(Date.now() / 1000), to = back + "/?view=portal", url = new URL(brand.url);
    this.waiting.set(nonce, { ...who, until: Date.now() + NONCE_LIFE });
    for (const [k, v] of Object.entries({ nonce, ts, back: to, sig: mark(brand.key, "ask", nonce, ts, to) })) url.searchParams.set(k, String(v));
    return url.toString();
  }
  /** True once, for the device that was sent there, within the time the brand allowed. */
  accept(key: string, who: Omit<Waiting, "until">, a: { nonce: string; plan: string; exp: number; sig: string }): boolean {
    const w = this.waiting.get(a.nonce), now = Date.now();
    if (!w || w.until < now || w.ip !== who.ip || w.mac !== who.mac || w.areaId !== who.areaId) return false;
    if (a.exp * 1000 < now || a.exp * 1000 > now + NONCE_LIFE) return false;
    const want = Buffer.from(mark(key, "ok", a.nonce, a.plan, a.exp)), got = Buffer.from(a.sig);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return false;
    return this.waiting.delete(a.nonce);
  }
}

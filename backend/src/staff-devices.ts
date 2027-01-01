import { createCipheriv, createECDH, createHash, hkdfSync, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";
import { OidcClient, type Claims, type FetchFn, type Provider } from "./oidc.js";
import { newSecret, type Account, type RoomWifi } from "./room-wifi.js";
import { zodMessage } from "./zod-message.js";

/**
 * Staff add their own phone with the company's Microsoft or Google account, and get a certificate for it.
 * They sign in at the hub, because these companies only answer one fixed public address. The hotel doesn't have to trust the hub:
 * it checks the company's signature itself, and seals the certificate for the browser that started. The signed token names that browser's key.
 */
const DAY = 86_400_000;
const domain = z.string().trim().toLowerCase().max(100).regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/, "Enter a domain such as hotel.com");
/** What a hotel checks a sign-in against. It is kept here once someone at the hotel agreed, so a hub can't swap it later. */
export const offer = z.object({ id: z.enum(["microsoft", "google", "jumpcloud", "custom"]), label: z.string().min(1).max(60), discovery: z.url({ protocol: /^https$/ }).max(300), clientId: z.string().min(1).max(300), issuer: z.string().max(300).optional(), domains: z.array(z.string().max(253)).max(100).optional() });
export type Offer = z.infer<typeof offer>;
const offers = z.object({ page: z.string().max(300).nullable(), providers: z.array(offer).max(8) });
const body = z.object({
  on: z.boolean(), provider: z.enum(["microsoft", "google", "jumpcloud", "custom"]),
  domains: z.array(domain).min(1, "Enter the part after the @ of your work addresses").max(20),
  /** Empty: everyone with such an address. */
  people: z.array(z.email("Enter a work email address on each line").max(200).transform((e) => e.toLowerCase())).max(2000),
  vlan: z.number().int().min(1).max(4094).nullable(), ssid: z.string().trim().max(32),
  perPerson: z.number().int().min(1).max(10), days: z.number().int().min(1).max(365),
}).strict().refine((s) => s.people.every((p) => s.domains.includes(p.split("@")[1])), "Each person’s address has to end in one of the domains");
export type StaffSettings = Omit<z.infer<typeof body>, "provider"> & { provider: Offer };

const key = z.string().regex(/^[\w-]{87}$/), salt = z.string().regex(/^[\w-]{22}$/);
/** One sign-in on its way to a hotel. */
export const request = z.object({ id: z.string().max(64), provider: z.string().max(20), token: z.string().max(16_000), key, salt });
export const starting = z.object({ site: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/), key }).strict();
export type Sealed = { key: string; iv: string; data: string };
export type Reply = { sealed: Sealed } | { refused: string };

/** The nonce ties a sign-in to one hotel and one browser. Swapping either breaks the company's signature. */
export const nonceOf = (site: string, key: string, salt: string) => createHash("sha256").update(["hotel-device", site, key, salt].join("\n")).digest("base64url");

/** Only the browser that made `to` can open it (ECDH on P-256, HKDF and AES-GCM, which every browser has). */
export function sealFor(to: string, value: object): Sealed {
  const mine = createECDH("prime256v1"), iv = randomBytes(12);
  mine.generateKeys();
  const secret = Buffer.from(hkdfSync("sha256", mine.computeSecret(Buffer.from(to, "base64url")), Buffer.alloc(0), "hotel-device", 32));
  const cipher = createCipheriv("aes-256-gcm", secret, iv), data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final(), cipher.getAuthTag()]);
  return { key: mine.getPublicKey("base64url"), iv: iv.toString("base64url"), data: data.toString("base64url") };
}

class No extends Error {}

export class StaffDevices {
  /** Asks the hub. Missing when this hotel reports to none, or takes nothing from it. */
  ask?: (body: object) => Promise<unknown>;
  private busy = false;
  constructor(private readonly app: FastifyInstance, private readonly keys: RoomWifi, private readonly site: string, private readonly fetchFn?: FetchFn) {}

  async offers() {
    if (!this.ask) return null;
    return offers.parse(await this.ask({ do: "offers" }));
  }
  /** The hub said someone is waiting. In turn, so two phones of one person can't both take the last place. */
  async run() {
    if (this.busy || !this.ask) return;
    this.busy = true;
    try {
      for (const job of z.array(request).max(20).parse(await this.ask({ do: "next" }))) {
        const answer: Reply = await this.add(job).catch((error: unknown) => {
          if (!(error instanceof No)) this.app.log.warn({ reason: (error as Error).message }, "A staff device was not added");
          return { refused: error instanceof No ? error.message : "The hotel couldn’t check your sign-in. Try again in a few minutes." };
        });
        await this.ask({ do: "answer", id: job.id, ...answer });
      }
    } finally { this.busy = false; }
  }

  private async add(job: z.infer<typeof request>): Promise<Reply> {
    const OFF = "This hotel doesn’t take phones this way. Ask its manager.", { on, staff: s } = await this.keys.settings();
    if (!on || !s?.on || s.provider.id !== job.provider) throw new No(OFF);
    const claims = await new OidcClient({ ...s.provider, clientSecret: "" } satisfies Provider, this.fetchFn).verifyIdToken(job.token, nonceOf(this.site, job.key, job.salt));
    const email = this.mayAdd(s, claims);
    const room = (list: Account[]) => {
      const mine = list.filter((a) => a.who?.email === email), live = mine.filter((a) => a.cert && a.cert.until > Date.now());
      // An address can pass to somebody new. Their phones never mix with those of the person before.
      if (live.some((a) => a.who!.sub !== claims.sub)) throw new No("Devices of another person are still listed under this address. Ask the hotel’s manager to remove them.");
      if (live.length >= s.perPerson) throw new No(`You already have ${live.length === 1 ? "a device" : live.length + " devices"} here, the most this hotel allows. Ask its manager to remove one.`);
      const rest = list.filter((a) => !mine.includes(a) || live.includes(a));
      if (rest.length >= 2000) throw new No("This hotel’s list is full. Ask its manager.");
      return rest;
    };
    room((await this.keys.settings()).accounts);
    const name = nameFor(email), made = await this.app.portal.certify?.(name, s.days);
    if (!made) throw Error("The gateway makes no certificates");
    // Read again: making one takes a moment, and someone may have saved the list meanwhile.
    const signIn = (await this.app.portal.access?.(0))?.signIn;
    // Before it is saved: an answer nobody can open must not leave a phone in the list.
    const sealed = sealFor(job.key, { name, until: made.until, file: made.file, apple: made.apple, password: made.password, ca: signIn?.ca ?? null, server: signIn?.server ?? null, ssid: s.ssid });
    const now = await this.keys.settings();
    if (!now.on || !now.staff?.on) throw new No(OFF);
    const account: Account = { id: randomBytes(6).toString("hex"), name, vlan: s.vlan, password: newSecret(20), cert: { serial: made.serial, until: made.until }, who: { email, sub: claims.sub } };
    await this.app.wifi.saveAccessSettings({ ...now, accounts: [...room(now.accounts), account] });
    await this.keys.sync();
    await this.app.users.addAudit({ username: email, method: "POST", route: "/api/wifi/access/staff/device", target: name, status: 200 }).catch((error: unknown) => this.app.log.error({ error }, "could not write audit event"));
    return { sealed };
  }
  private mayAdd(s: StaffSettings, claims: Claims) {
    const email = claims.email ?? claims.login;
    if (!email || !s.domains.includes(email.split("@")[1]) || (s.people.length && !s.people.includes(email))) throw new No("Your account isn’t on this hotel’s list. Ask its manager.");
    return email;
  }
}
/** Readable in the list, and different for every device. */
const nameFor = (email: string) => `${email.split("@")[0].replace(/[^a-z0-9._-]/g, "-").slice(0, 32)}-${randomBytes(3).toString("hex")}`;

export function registerStaffDevices(app: FastifyInstance, keys: RoomWifi, site = process.env.FLEET_HOTEL_ID ?? "", fetchFn?: FetchFn) {
  const it = { preHandler: requirePermission("network.manage") }, staff = new StaffDevices(app, keys, site, fetchFn);
  const shown = (s: StaffSettings | undefined) => s && { ...s, provider: s.provider.id, checks: s.provider };
  app.get("/api/wifi/access/staff", it, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const hub = await staff.offers().catch((error: unknown) => { req.log.warn({ error }, "The hub did not say how staff sign in"); return undefined; });
    // Null: no hub. Missing: it didn't answer.
    return { settings: shown((await keys.settings()).staff) ?? null, hub: hub === null ? null : hub && { link: hub.page && `${hub.page}?site=${site}`, providers: hub.providers } };
  });
  app.put("/api/wifi/access/staff", it, async (req, reply) => {
    const parsed = body.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error).replace(/^(domains|people)\.\d+: /, ""));
    const before = (await keys.settings()).staff;
    let provider = before?.provider.id === parsed.data.provider ? before.provider : undefined;
    if (!provider) {
      provider = (await staff.offers().catch(() => null))?.providers.find((p) => p.id === parsed.data.provider);
      if (!provider) return reply.code(502).send({ message: "The hub didn’t say how to check this kind of account. Try again in a moment." });
    }
    const saved = { ...parsed.data, provider };
    await app.wifi.saveAccessSettings({ ...(await keys.settings()), staff: saved });
    return { settings: shown(saved) };
  });
  return staff;
}

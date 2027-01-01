import { createHash, createHmac, pbkdf2, timingSafeEqual, X509Certificate } from "node:crypto";
import { createSocket, type RemoteInfo, type Socket } from "node:dgram";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { inSubnet } from "./generators.js";
import { keep, kept } from "./kept.js";
import { account, attr, certify, conceal, identity, mppe, SERVER_NAME, SignIn, type Account, type Attr, type Identity } from "./sign-in.js";

const vlan = z.number().int().min(1).max(4094).nullable();
export const macText = (v: string) => {
  const hex = v.toLowerCase().replace(/[^0-9a-f]/g, "");
  return hex.length === 12 && /^[0-9a-f:.-]+$/i.test(v) ? hex.match(/../g)!.join(":") : null;
};
/** Everything the backend decides. This service only answers with it. */
export const accessSetup = z.object({
  on: z.boolean(),
  ssid: z.string().max(32),
  clients: z.array(z.object({ name: z.string().max(60), address: z.string().regex(/^\d{1,3}(\.\d{1,3}){3}\/(?:[89]|[12]\d|3[012])$/), secret: z.string().min(16).max(64), unsigned: z.boolean().default(false) }).strict()).max(200),
  /** A guest's access code, which is also their Wi-Fi password. */
  keys: z.array(z.object({ id: z.string().max(64), key: z.string().min(8).max(63), vlan }).strict()).max(10_000),
  devices: z.array(z.object({ mac: z.string().regex(/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/), vlan }).strict()).max(10_000),
  /** For a wired device nobody has listed. Null refuses it. */
  unknown: vlan,
  /** The hotel's own devices and staff, which sign in with a name (802.1X). */
  accounts: z.array(account).max(2000).default([]),
  /** Hotspot 2.0. The hotel's own domain name: with it, a guest's code also signs in by name, as `<id of the code>@<domain>`. */
  passpoint: z.string().max(100).regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/).optional(),
}).strict();
export type AccessSetup = z.infer<typeof accessSetup>;
export const NOTHING: AccessSetup = { on: false, ssid: "", clients: [], keys: [], devices: [], unknown: null, accounts: [] };
export type Answer = { n: number; at: number; mac: string | null; from: string; ok: boolean; why: "key" | "known-key" | "own-key" | "device" | "unknown" | "wrong-key" | "no-key" | "unsigned" | "bad-secret" | "not-listed" | "sign-in" | "account" | "certificate" | "passpoint" | "wrong-account"; id?: string; account?: string; vlan?: number | null };

const REQUEST = 1, ACCEPT = 2, REJECT = 3, CHALLENGE = 11, ACCOUNTING = 4, ACCOUNTED = 5, STATUS = 12;
const USER = 1, CALLED = 30, CALLING = 31, VENDOR = 26, EAP = 79, SIGNED = 80, EXTENDED = 245;
const RUCKUS = 25053, FREERADIUS = 11344, KEPT = 300, SCANS = 25;
export const md5 = (...parts: Buffer[]) => createHash("md5").update(Buffer.concat(parts)).digest();
const derive = promisify(pbkdf2);
export const pmkOf = (key: string, ssid: string) => derive(key, ssid, 4096, 32, "sha1");

export function readAttributes(packet: Buffer): Attr[] | null {
  const out: Attr[] = [];
  for (let i = 20; i < packet.length; ) {
    const length = packet[i + 1];
    if (!(length >= 2) || i + length > packet.length) return null;
    out.push({ type: packet[i], value: packet.subarray(i + 2, i + length) });
    i += length;
  }
  return out;
}
/** What a phone proved during its handshake, as hostapd or a Ruckus controller passes it on. */
function handshake(attrs: Attr[]) {
  const evs: Record<number, Buffer[]> = {}, tlv: Record<number, Buffer> = {};
  let bssid: Buffer | undefined;
  for (const { type, value } of attrs) {
    // RFC 6929 long extended: type 26, flags, vendor, vendor type, then a piece of the value.
    if (type === EXTENDED && value.length > 7 && value[0] === 26 && value.readUInt32BE(2) === FREERADIUS) (evs[value[6]] ??= []).push(value.subarray(7));
    if (type !== VENDOR || value.length < 6 || value.readUInt32BE(0) !== RUCKUS) continue;
    const inner = value.subarray(6, 4 + value[5]);
    if (value[4] === 14 && inner.length === 6) bssid = inner;
    if (value[4] === 153) for (let i = 0; i + 1 < inner.length && inner[i + 1] >= 2; i += inner[i + 1]) tlv[inner[i]] = inner.subarray(i + 2, i + inner[i + 1]);
  }
  const ruckus = !!tlv[3], anonce = tlv[3] ?? (evs[1] && Buffer.concat(evs[1])), frame = tlv[4] ?? (evs[2] && Buffer.concat(evs[2]));
  return anonce?.length === 32 && frame && frame.length >= 99 && frame.length <= 512 ? { anonce, frame, ruckus, bssid } : null;
}
/** True when this handshake was made with this key (802.11i, HMAC-SHA1). */
export function madeWith(pmk: Buffer, ap: Buffer, phone: Buffer, anonce: Buffer, frame: Buffer) {
  const snonce = frame.subarray(17, 49), order = (a: Buffer, b: Buffer) => (Buffer.compare(a, b) < 0 ? [a, b] : [b, a]);
  const kck = createHmac("sha1", pmk).update(Buffer.concat([Buffer.from("Pairwise key expansion\0"), ...order(ap, phone), ...order(anonce, snonce), Buffer.from([0])])).digest().subarray(0, 16);
  const blank = Buffer.from(frame);
  blank.fill(0, 81, 97);
  return timingSafeEqual(createHmac("sha1", kck).update(blank).digest().subarray(0, 16), frame.subarray(81, 97));
}
const hidden = (key: string, secret: Buffer, authenticator: Buffer) => Buffer.concat([Buffer.from([0]), conceal(Buffer.from(key), secret, authenticator)]);
const tagged = (n: number) => Buffer.from([0, 0, 0, n]);
/** Asked again every hour, so a device that was taken off the list is out within one. */
const HOUR = Buffer.from([0, 0, 0x0e, 0x10]);
const onVlan = (id: number | null) => (id === null ? [] : [attr(64, tagged(13)), attr(65, tagged(6)), attr(81, Buffer.from(String(id)))]);

/** A guest without a network of their own is left out: on another Wi-Fi that asks us, such as the staff's, they would land on its network. */
const guestsOf = (s: AccessSetup): Account[] => !s.passpoint ? [] : s.keys.flatMap((k) => k.vlan === null || !/^[A-Za-z0-9_-]{1,64}$/.test(k.id) || !/^[A-Za-z0-9-]{8,63}$/.test(k.key) ? []
  : [{ id: createHash("sha256").update("guest:" + k.id).digest("hex").slice(0, 12), name: `${k.id}@${s.passpoint}`, password: k.key, vlan: k.vlan, guest: k.id }]);

/** Tells access points and switches which devices may join, with which key and on which VLAN. */
export class Access {
  private setup = NOTHING;
  /** Everyone who signs in with a name, by the number FreeRADIUS answers with. */
  private people = new Map<string, Account>();
  /** With `mac`, only that device may use it. */
  private keys: { id: string; key: string; vlan: number | null; mac?: string; pmk: Buffer }[] = [];
  private made = new Map<string, Buffer>();
  private known = new Map<string, string>();
  private listed = new Map<string, number | null>();
  private log: Answer[] = [];
  private n = 0;
  private waiting = new Set<() => void>();
  private scans = { second: 0, left: SCANS };
  private socket: Socket[] = [];
  private version = 0;
  private proof: Identity | null = null;
  private starting: Promise<void> = Promise.resolve();
  /** Sign-ins being answered, so a question asked again isn't taken as a second one. */
  private asked = new Map<string, Promise<Buffer | null>>();
  error: string | null = null;
  constructor(private readonly dir: string, private readonly ports = [1812, 1813], private readonly signIn: Pick<SignIn, "apply" | "ask" | "close" | "up" | "error"> = new SignIn("/run/portal-signin/radius"), private readonly prove = identity) {}
  private get file() { return path.join(this.dir, "access.json"); }

  /** The last setup, so a restart without the backend doesn't lock everyone out. */
  async start() {
    const saved = await kept(this.file, (t) => JSON.parse(t) as { setup: unknown; known: [string, string][]; proof?: Identity }).catch(() => null);
    const setup = accessSetup.safeParse(saved?.setup);
    if (!setup.success) return;
    this.known = new Map(saved!.known);
    this.proof = saved!.proof ?? null;
    await this.apply(setup.data);
  }
  async apply(setup: AccessSetup) {
    const version = ++this.version, made = new Map<string, Buffer>(), keys: typeof this.keys = [];
    const every = setup.on ? [...setup.keys, ...setup.accounts.flatMap((a) => (a.mac ? [{ id: a.id, key: a.password, vlan: a.vlan, mac: a.mac }] : []))] : [];
    // Each key takes about a millisecond of work, done away from the main thread and only once.
    for (let i = 0; i < every.length; i += 64)
      await Promise.all(every.slice(i, i + 64).map(async (k, at) => { const name = setup.ssid + "\0" + k.key, pmk = this.made.get(name) ?? (await pmkOf(k.key, setup.ssid)); made.set(name, pmk); keys[i + at] = { ...k, pmk }; }));
    if (version !== this.version) return;
    this.setup = setup; this.keys = keys; this.made = made;
    this.people = new Map((setup.on ? [...guestsOf(setup), ...setup.accounts] : []).map((a) => [a.id, a]));
    const people = [...this.people.values()];
    this.listed = new Map(setup.devices.map((d) => [d.mac, d.vlan]));
    const live = new Map(keys.map((k) => [k.id, k]));
    if (setup.on) for (const [mac, id] of this.known) if (!live.has(id) || (live.get(id)!.mac ?? mac) !== mac) this.known.delete(mac);
    for (const k of keys) if (k.mac) this.known.set(k.mac, k.id);
    if (setup.on && (people.length || setup.passpoint)) this.proof = await this.prove(this.proof, Date.now(), setup.passpoint).catch((e: Error) => { console.error(`device sign-in has no certificate: ${e.message}`); return this.proof; });
    await this.keep();
    await this.listen(setup.on);
    // Not waited for: guests' passwords work without it, and `read` says when it is up.
    this.starting = this.starting.then(() => version === this.version ? this.signIn.apply(people, this.proof) : undefined).catch((e: Error) => console.error(`device sign-in failed to start: ${e.message}`));
  }
  /** Worth nothing until the backend lists its number with the device. */
  async certify(name: string, days?: number) {
    this.proof = await this.prove(this.proof, Date.now(), this.setup.passpoint);
    await this.keep();
    return certify(this.proof, name, days);
  }
  private saving: Promise<void> = Promise.resolve();
  /** One at a time, because each goes through the same new file. */
  private keep() { return (this.saving = this.saving.catch(() => {}).then(() => this.write())); }
  private write() { return keep(this.file, JSON.stringify({ setup: this.setup, known: [...this.known], ...(this.proof && { proof: this.proof }) })); }
  private async listen(on: boolean) {
    if (!on) return this.close();
    if (this.socket.length) return;
    this.error = null;
    for (const port of this.ports) {
      const s = createSocket("udp4");
      try {
        await new Promise<void>((done, fail) => { s.once("error", fail); s.bind(port, () => { s.off("error", fail); done(); }); });
        s.on("error", (e) => { this.error = e.message; });
        s.on("message", (packet, from) => { const send = (r: Buffer | null) => { if (r) s.send(r, from.port, from.address, () => {}); }; send(this.answer(packet, from, send)); });
        this.socket.push(s);
      } catch (e) { this.error = `Port ${port} is in use on this gateway (${(e as Error).message}).`; s.close(); }
    }
  }
  get addresses() { return this.socket.map((s) => s.address()); }
  close() { for (const s of this.socket) s.close(); this.socket = []; for (const w of this.waiting) w(); }
  /** For a service that is ending: the sign-in program ends too. */
  async end() { this.close(); await this.signIn.close(); }

  private record(a: Omit<Answer, "n" | "at">) {
    // The same trouble again counts once, so one loud device can't push the rest out.
    const last = this.log.at(-1), same = last && last.mac === a.mac && last.from === a.from && last.why === a.why && last.id === a.id && last.account === a.account;
    if (same) this.log.pop();
    this.log.push({ n: ++this.n, at: Date.now(), ...a });
    if (this.log.length > KEPT) this.log.shift();
    if (a.ok) for (const w of this.waiting) w();
  }
  /** What was answered after `after`. Waits up to `wait` ms for a device to be let in. */
  async read(after = 0, wait = 0) {
    const fresh = () => this.log.filter((a) => a.n > after || this.n < after);
    if (wait && !fresh().some((a) => a.ok))
      await new Promise<void>((done) => { const end = () => { clearTimeout(timer); this.waiting.delete(end); done(); }, timer = setTimeout(end, wait); this.waiting.add(end); });
    return { on: this.setup.on, listening: this.socket.length === this.ports.length, error: this.error, keys: this.keys.length, n: this.n, answers: fresh(),
      signIn: { on: this.people.size > 0, up: this.signIn.up, error: this.signIn.error, server: SERVER_NAME, ca: this.proof?.ca ?? null, print: this.proof ? new X509Certificate(this.proof.ca).fingerprint256 : null } };
  }

  /** Null says nothing, which is the right answer to a packet that isn't provably from one of our devices. */
  answer(packet: Buffer, { address, port = 0 }: Pick<RemoteInfo, "address"> & { port?: number }, later: (reply: Buffer | null) => void = () => {}): Buffer | null {
    if (packet.length < 20 || packet.readUInt16BE(2) < 20 || packet.readUInt16BE(2) > packet.length) return null;
    packet = packet.subarray(0, packet.readUInt16BE(2));
    const attrs = readAttributes(packet), code = packet[0], authenticator = packet.subarray(4, 20);
    if (!attrs) return null;
    const client = this.setup.clients.filter((c) => inSubnet(address, c.address)).sort((a, b) => Number(b.address.split("/")[1]) - Number(a.address.split("/")[1]))[0];
    if (!client) { this.record({ mac: null, from: address, ok: false, why: "not-listed" }); return null; }
    const secret = Buffer.from(client.secret), from = client.name;
    const signed = attrs.find((a) => a.type === SIGNED);
    if (signed) {
      const at = signed.value.byteOffset - packet.byteOffset, blank = Buffer.from(packet);
      if (signed.value.length !== 16) return null;
      blank.fill(0, at, at + 16);
      // An accounting request signs itself with its own field still empty (RFC 2869, 5.14).
      if (code === ACCOUNTING) blank.fill(0, 4, 20);
      if (!timingSafeEqual(createHmac("md5", secret).update(blank).digest(), signed.value)) { this.record({ mac: null, from, ok: false, why: "bad-secret" }); return null; }
    }
    const reply = (type: number, body: Buffer[] = []) => {
      const head = Buffer.alloc(20);
      // The signature goes first (CVE-2024-3596). Accounting has its own, and FreeRADIUS refuses a second one.
      const signs = type !== ACCOUNTED, rest = Buffer.concat([...(signs ? [attr(SIGNED, Buffer.alloc(16))] : []), ...body]);
      head[0] = type; head[1] = packet[1]; head.writeUInt16BE(20 + rest.length, 2); authenticator.copy(head, 4);
      if (signs) createHmac("md5", secret).update(Buffer.concat([head, rest])).digest().copy(rest, 2);
      md5(head, rest, secret).copy(head, 4);
      return Buffer.concat([head, rest]);
    };
    if (code === ACCOUNTING) {
      const blank = Buffer.from(packet);
      blank.fill(0, 4, 20);
      return timingSafeEqual(md5(blank, secret), authenticator) ? reply(ACCOUNTED) : null;
    }
    const eap = attrs.some((a) => a.type === EAP);
    // RFC 3579, 3.1: a sign-in is always signed.
    if (!signed && (code === STATUS || eap || !client.unsigned)) { this.record({ mac: null, from, ok: false, why: "unsigned" }); return null; }
    if (code === STATUS) return reply(ACCEPT);
    if (code !== REQUEST) return null;
    const text = (type: number) => attrs.find((a) => a.type === type)?.value.toString("utf8") ?? "";
    const mac = macText(text(CALLING)) ?? macText(text(USER));
    const no = (why: Answer["why"]) => { this.record({ mac, from, ok: false, why }); return reply(REJECT); };
    if (eap && mac && this.people.size) {
      const key = [address, port, packet[1], authenticator.toString("hex")].join();
      let step = this.asked.get(key);
      if (!step) {
        step = this.signIn.ask(attrs, authenticator).then((r) => {
          if (!r) return null;
          const pass = r.pass.map((a) => attr(a.type, a.value));
          if (r.code === CHALLENGE) return reply(CHALLENGE, pass);
          const who = this.people.get(r.account ?? "");
          if (r.code !== ACCEPT || !who) { this.record({ mac, from, ok: false, why: "wrong-account" }); return reply(REJECT, r.code === ACCEPT ? [] : pass); }
          this.record({ mac, from, ok: true, vlan: who.vlan, ...(who.guest ? { why: "passpoint", id: who.guest } : { why: who.cert ? "certificate" : "account", account: who.id }) });
          return reply(ACCEPT, [...pass, ...r.keys.map((k) => mppe(k.type, k.key, secret, authenticator)), ...onVlan(who.vlan), attr(27, HOUR), attr(29, tagged(1))]);
        }).catch(() => null);
        this.asked.set(key, step);
        setTimeout(() => this.asked.delete(key), 10_000).unref();
      }
      void step.then(later);
      return null;
    }
    if (!mac || eap) return no("sign-in");
    const called = /^([0-9a-f]{2}(?:[-:]?[0-9a-f]{2}){5})(?::(.+))?$/i.exec(text(CALLED)), ssid = called?.[2];
    const proof = handshake(attrs), letIn = (k: (typeof this.keys)[number], why: "key" | "known-key") => {
      this.record({ mac, from, ok: true, vlan: k.vlan, ...(k.mac ? { why: "own-key", account: k.id } : { why, id: k.id }) });
      return reply(ACCEPT, [...onVlan(k.vlan), attr(69, hidden(k.key, secret, authenticator)), ...(proof?.ruckus ? [attr(VENDOR, Buffer.concat([Buffer.from([0, 0, 0x61, 0xdd, 142, 35, 0]), k.pmk]))] : [])]);
    };
    const mine = this.keys.find((k) => k.id === this.known.get(mac));
    if (proof) {
      const ap = proof.bssid ?? (called && Buffer.from(called[1].replace(/[-:]/g, ""), "hex")), phone = Buffer.from(mac.replaceAll(":", ""), "hex");
      if (!ap) return no("no-key");
      const fits = (k: (typeof this.keys)[number]) => madeWith(k.pmk, ap, phone, proof.anonce, proof.frame);
      if (mine && fits(mine)) return letIn(mine, "known-key");
      const second = Math.floor(Date.now() / 1000);
      if (this.scans.second !== second) this.scans = { second, left: SCANS };
      // Trying every key is work a stranger can ask for. The access point asks again in a moment.
      if (this.scans.left-- <= 0) return null;
      const found = this.keys.find((k) => (k.mac ?? mac) === mac && fits(k));
      if (!found) return no("wrong-key");
      this.known.set(mac, found.id);
      void this.keep().catch(() => {});
      return letIn(found, "key");
    }
    if (ssid !== undefined && mine?.mac) return letIn(mine, "known-key");
    if (this.listed.has(mac)) {
      const to = this.listed.get(mac)!;
      this.record({ mac, from, ok: true, why: "device", vlan: to });
      return reply(ACCEPT, onVlan(to));
    }
    // An access point that can't pass the handshake on can only be told the key of a device seen before.
    if (ssid !== undefined) return mine ? letIn(mine, "known-key") : no("no-key");
    if (this.setup.unknown === null) return no("unknown");
    this.record({ mac, from, ok: true, why: "unknown", vlan: this.setup.unknown });
    return reply(ACCEPT, onVlan(this.setup.unknown));
  }
}

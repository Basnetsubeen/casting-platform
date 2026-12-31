import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash, createHmac, randomBytes, timingSafeEqual, X509Certificate } from "node:crypto";
import { createSocket } from "node:dgram";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";

/** A device or person that signs in to the hotel's own networks with a name and password (802.1X). The backend makes every password. */
export const account = z.object({ id: z.string().regex(/^[0-9a-f]{12}$/), name: z.string().regex(/^[A-Za-z0-9._-]{1,40}$/), password: z.string().regex(/^[A-Za-z0-9]{16,64}$/), vlan: z.number().int().min(1).max(4094).nullable(),
  /** With a hardware address, the password is also this one device's own Wi-Fi password. WPA3 asks for it before the device proves anything. */
  mac: z.string().regex(/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/).optional(),
  /** The number of the only certificate it may use. With one, its password no longer signs it in. */
  cert: z.string().regex(/^[0-9a-f]{30}$/).optional() }).strict();
export type Account = z.infer<typeof account> & { /** The access code this is, for a guest. */ guest?: string };
/** What devices check before they give a password away. Kept with the settings, so a restored gateway is still trusted. */
export type Identity = { ca: string; caKey: string; cert: string; key: string };
export const SERVER_NAME = "signin.hotel.internal";
export type Attr = { type: number; value: Buffer };

/** FreeRADIUS keeps a copy of its settings from every reload, so now and then it starts anew. */
const RELOADS = 300, GAP = 6_100;
const DAY = 86_400_000, WAIT = 6_000, BIN = "/usr/sbin/freeradius", MICROSOFT = 311;
const run = promisify(execFile);
const md5 = (...parts: Buffer[]) => createHash("md5").update(Buffer.concat(parts)).digest();
export const attr = (type: number, value: Buffer) => Buffer.concat([Buffer.from([type, value.length + 2]), value]);

/** RFC 2868, 3.5 and RFC 2548, 2.4.2: only who knows the secret can read it. Starts with the salt. */
export function conceal(text: Buffer, secret: Buffer, authenticator: Buffer) {
  const salt = randomBytes(2), plain = Buffer.alloc(Math.ceil((text.length + 1) / 16) * 16);
  salt[0] |= 0x80; plain[0] = text.length; text.copy(plain, 1);
  let last = Buffer.concat([authenticator, salt]);
  const out: Buffer[] = [salt];
  for (let i = 0; i < plain.length; i += 16) { const pad = md5(secret, last); last = Buffer.from(pad.map((b, k) => b ^ plain[i + k])); out.push(last); }
  return Buffer.concat(out);
}
export function reveal(hidden: Buffer, secret: Buffer, authenticator: Buffer): Buffer | null {
  if (hidden.length < 18 || (hidden.length - 2) % 16) return null;
  let last: Buffer = Buffer.concat([authenticator, hidden.subarray(0, 2)]);
  const out: Buffer[] = [];
  for (let i = 2; i < hidden.length; i += 16) { const pad = md5(secret, last), part = hidden.subarray(i, i + 16); out.push(Buffer.from(pad.map((b, k) => b ^ part[k]))); last = part; }
  const plain = Buffer.concat(out);
  return plain[0] < plain.length ? plain.subarray(1, 1 + plain[0]) : null;
}

/** A folder for `openssl` that is gone afterwards. */
async function withFolder<T>(work: (at: (f: string) => string, ssl: (...args: string[]) => Promise<unknown>) => Promise<T>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "signin-"));
  try { return await work((f) => path.join(dir, f), (...args) => run("openssl", args, { timeout: 60_000 })); }
  finally { await fs.rm(dir, { recursive: true, force: true }); }
}
const serial = () => randomBytes(15).toString("hex").replace(/^./, "4");

/** A certificate and its key for one device, in the one file every system can open. Nothing of it is kept here. */
export async function certify(id: Identity, name: string, days = 730): Promise<{ serial: string; until: number; file: string; apple: string; password: string }> {
  return withFolder(async (at, ssl) => {
    const number = serial(), password = randomBytes(12).toString("base64url");
    await fs.writeFile(at("ca.pem"), id.ca); await fs.writeFile(at("ca.key"), id.caKey, { mode: 0o600 }); await fs.writeFile(at("word"), password, { mode: 0o600 });
    await ssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", at("key.pem"), "-out", at("ask.pem"), "-subj", "/CN=" + name);
    await fs.writeFile(at("ext"), "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\n");
    await ssl("x509", "-req", "-in", at("ask.pem"), "-CA", at("ca.pem"), "-CAkey", at("ca.key"), "-set_serial", "0x" + number, "-days", String(days), "-extfile", at("ext"), "-out", at("cert.pem"));
    // Apple's systems and older Windows can't open a file made with OpenSSL's newer defaults.
    const pack = async (...more: string[]) => {
      await ssl("pkcs12", "-export", "-inkey", at("key.pem"), "-in", at("cert.pem"), ...more, "-name", name, "-keypbe", "PBE-SHA1-3DES", "-certpbe", "PBE-SHA1-3DES", "-macalg", "sha1", "-passout", "file:" + at("word"), "-out", at("all.p12"));
      return (await fs.readFile(at("all.p12"))).toString("base64");
    };
    return { serial: number, until: Date.parse(new X509Certificate(await fs.readFile(at("cert.pem"))).validTo), file: await pack("-certfile", at("ca.pem")),
      // Apple's setup file allows one certificate in here, and carries the hotel's own beside it.
      apple: await pack(), password };
  });
}

/** Makes what is missing or runs out within two months. The authority stays, so devices that trust it keep working. */
export async function identity(old: Identity | null, now = Date.now(), domain?: string): Promise<Identity> {
  const left = (pem: string) => Date.parse(new X509Certificate(pem).validTo) - now;
  if (old && left(old.cert) > 60 * DAY && (!domain || new X509Certificate(old.cert).checkHost(domain))) return old;
  return withFolder(async (at, ssl) => {
    if (old && left(old.ca) > 900 * DAY) { await fs.writeFile(at("ca.pem"), old.ca); await fs.writeFile(at("ca.key"), old.caKey, { mode: 0o600 }); }
    else await ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", at("ca.key"), "-out", at("ca.pem"), "-days", "7300", "-subj", "/CN=Hotel device sign-in", "-addext", "basicConstraints=critical,CA:TRUE,pathlen:0", "-addext", "keyUsage=critical,keyCertSign,cRLSign");
    await ssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", at("key.pem"), "-out", at("ask.pem"), "-subj", "/CN=" + SERVER_NAME);
    await fs.writeFile(at("ext"), `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:${SERVER_NAME}${domain ? ",DNS:" + domain : ""}\n`);
    // Phones refuse a server certificate that lasts longer than 825 days.
    await ssl("x509", "-req", "-in", at("ask.pem"), "-CA", at("ca.pem"), "-CAkey", at("ca.key"), "-set_serial", "0x" + serial(), "-days", "800", "-extfile", at("ext"), "-out", at("cert.pem"));
    const [ca, caKey, cert, key] = await Promise.all(["ca.pem", "ca.key", "cert.pem", "key.pem"].map((f) => fs.readFile(at(f), "utf8")));
    return { ca, caKey, cert, key };
  });
}

/** Everything FreeRADIUS reads. Only this program can ask it, and it only knows PEAP, TTLS and certificates. */
export function files(dir: string, port: number, secret: string, accounts: Account[], id: Identity): Record<string, string> {
  const tunnel = `tls = common\n default_eap_type = mschapv2\n copy_request_to_tunnel = no\n use_tunneled_reply = yes\n virtual_server = inner`;
  return {
    "dictionary": "# Only the standard names.\n",
    // The names and passwords allow no quotes, spaces or line ends (see `account`).
    "accounts": accounts.filter((a) => !a.cert).map((a) => `"${a.name}" Cleartext-Password := "${a.password}"\n\tClass := 0x${a.id}\n\n`).join(""),
    // By number, so a certificate that was replaced, or whose device was removed, opens nothing.
    "devices": accounts.flatMap((a) => (a.cert ? [`"${a.cert}" Auth-Type := Accept\n\tClass := 0x${a.id}\n\n`] : [])).join(""),
    "cert.pem": id.cert + id.ca, "key.pem": id.key, "ca.pem": id.ca,
    "radiusd.conf": `prefix = /usr
libdir = /usr/lib/freeradius
raddbdir = ${dir}
logdir = ${dir}
run_dir = ${dir}
max_request_time = 10
cleanup_delay = 2
max_requests = 1024
hostname_lookups = no
proxy_requests = no
log {
 destination = stdout
}
security {
 max_attributes = 200
 reject_delay = 0
 status_server = no
}
client gateway {
 ipaddr = 127.0.0.1
 secret = ${secret}
 require_message_authenticator = yes
}
thread pool {
 start_servers = 2
 max_servers = 4
 min_spare_servers = 1
 max_spare_servers = 3
 max_requests_per_server = 0
}
modules {
 files {
  filename = ${dir}/accounts
 }
 files devices {
  filename = ${dir}/devices
  key = "%{TLS-Client-Cert-Serial}"
 }
 pap {
 }
 mschap {
  use_mppe = yes
  require_encryption = yes
  require_strong = yes
 }
 eap {
  default_eap_type = peap
  timer_expire = 30
  ignore_unknown_eap_types = no
  max_sessions = 1024
  tls-config common {
   private_key_file = ${dir}/key.pem
   certificate_file = ${dir}/cert.pem
   ca_file = ${dir}/ca.pem
   tls_min_version = "1.2"
   tls_max_version = "1.2"
   cipher_list = "ECDHE+AESGCM:ECDHE+AES:!aNULL:!eNULL:!MD5"
   cipher_server_preference = yes
   ecdh_curve = "prime256v1"
   fragment_size = 1024
  }
  tls {
   tls = common
   virtual_server = certificates
  }
  ttls {
   ${tunnel}
  }
  peap {
   ${tunnel}
  }
  mschapv2 {
  }
 }
}
server default {
 listen {
  type = auth
  ipaddr = 127.0.0.1
  port = ${port}
 }
 authorize {
  eap {
   ok = return
  }
 }
 authenticate {
  eap
 }
}
server certificates {
 authorize {
  devices
 }
 authenticate {
 }
}
server inner {
 authorize {
  files
  mschap
  eap {
   ok = return
  }
  pap
 }
 authenticate {
  Auth-Type PAP {
   pap
  }
  Auth-Type MS-CHAP {
   mschap
  }
  eap
 }
}
`,
  };
}

/** Runs FreeRADIUS for the sign-in itself. Our own server still talks to the access points and picks the network. */
export class SignIn {
  private child: ChildProcess | null = null;
  private secret = Buffer.from("");
  private running = "";
  /** The certificate it was started with. A new one needs a new start, new names don't. */
  private shown = "";
  /** The end of what it printed. */
  private said = "";
  private hup = { at: 0, times: 0 };
  private wanted: (() => Promise<void>) | null = null;
  private busy = 0;
  error: string | null = null;
  constructor(private readonly dir: string, readonly port = 18120, private readonly bin = BIN) {}
  get up() { return !!this.child && this.child.exitCode === null; }

  async apply(accounts: Account[], id: Identity | null) {
    const next = accounts.length && id ? createHash("sha256").update(JSON.stringify([accounts, id.cert])).digest("hex") : "";
    if (next === this.running && (!next || this.up)) return;
    this.running = next;
    // Right after a start it is quicker to start again, and FreeRADIUS would ignore a reload.
    if (next && this.up && this.shown === id!.cert && this.hup.times < RELOADS && (this.hup.times || Date.now() - this.hup.at > GAP)) return this.reload(accounts, id!);
    await this.stop();
    if (!next) { this.error = null; await fs.rm(this.dir, { recursive: true, force: true }); return; }
    this.wanted = () => this.launch(accounts, id!);
    await this.wanted();
  }
  /** New names without ending the sign-ins under way. */
  private async reload(accounts: Account[], id: Identity) {
    this.wanted = () => this.launch(accounts, id);
    const child = this.child!;
    // FreeRADIUS ignores a second request within five seconds, and one that finds its own settings file unchanged.
    await new Promise((r) => setTimeout(r, Math.max(0, this.hup.at + GAP - Date.now())));
    if (this.child !== child || !this.up) return;
    await this.write(accounts, id);
    this.hup = { at: Date.now(), times: this.hup.times + 1 }; this.said = "";
    child.kill("SIGHUP");
    for (let i = 0; i < 60 && this.child === child && !/Loaded virtual server inner/.test(this.said); i++) await new Promise((r) => setTimeout(r, 50));
    if (this.child !== child || /Loaded virtual server inner/.test(this.said)) return;
    // Someone who checked out would still get in with the old list.
    await this.stop();
    await (this.wanted = () => this.launch(accounts, id))();
  }
  private async write(accounts: Account[], id: Identity) {
    const { uid, gid } = this.user!;
    for (const [name, body] of Object.entries(files(this.dir, this.port, this.secret.toString(), accounts, id))) {
      const f = path.join(this.dir, name), text = name === "radiusd.conf" ? `# ${Date.now()}\n${body}` : body;
      if (name !== "radiusd.conf" && (await fs.readFile(f, "utf8").catch(() => null)) === text) continue;
      await fs.writeFile(f + ".new", text, { mode: 0o600 }); await fs.chown(f + ".new", uid, gid); await fs.rename(f + ".new", f);
    }
  }
  private user: { uid: number; gid: number } | null = null;
  private async launch(accounts: Account[], id: Identity) {
    // It reads what strangers send before anyone has signed in, so it never runs as root.
    const who = (await fs.readFile("/etc/passwd", "utf8").catch(() => "")).split("\n").map((l) => l.split(":")).find((l) => l[0] === "freerad");
    if (!who || !(await fs.stat(this.bin).then(() => true, () => false))) { this.error = "This gateway needs a software update before devices can sign in with a name."; return; }
    const uid = Number(who[2]), gid = Number(who[3]);
    this.user = { uid, gid }; this.secret = Buffer.from(randomBytes(24).toString("hex")); this.shown = id.cert; this.hup = { at: Date.now(), times: 0 };
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    await this.write(accounts, id);
    await fs.chown(this.dir, uid, gid);
    const child = spawn(this.bin, ["-f", "-l", "stdout", "-n", "radiusd", "-d", this.dir], { uid, gid, stdio: ["ignore", "pipe", "pipe"], env: { PATH: "/usr/sbin:/usr/bin:/sbin:/bin" } });
    this.child = child;
    this.said = "";
    for (const s of [child.stdout, child.stderr]) s!.on("data", (d: Buffer) => { this.said = (this.said + d).slice(-4000); });
    child.on("error", (e) => { this.said = e.message; });
    const ready = new Promise<void>((ok) => { const t = setInterval(() => { if (/Ready to process requests/.test(this.said) || child.exitCode !== null) end(); }, 50), limit = setTimeout(end, 10_000); function end() { clearInterval(t); clearTimeout(limit); ok(); } });
    child.on("exit", () => {
      if (this.child !== child) return;
      this.child = null; this.error = "The sign-in service stopped. It is starting again.";
      console.error("device sign-in stopped: " + this.said.split("\n").filter((l) => /error|fail/i.test(l)).slice(-3).join(" "));
      setTimeout(() => { if (!this.child) void this.wanted?.().catch((e: Error) => { this.error = e.message; }); }, 5_000).unref();
    });
    await ready;
    if (this.up) this.error = null;
  }
  private async stop() {
    const child = this.child; this.child = null; this.wanted = null;
    if (!child || child.exitCode !== null) return;
    await new Promise<void>((ok) => { const t = setTimeout(() => child.kill("SIGKILL"), 3_000); child.once("exit", () => { clearTimeout(t); ok(); }); child.kill("SIGTERM"); });
  }
  close() { return this.stop(); }

  /** One step of a sign-in. Null when there is no answer to pass on. */
  async ask(attrs: Attr[], authenticator: Buffer, secret = this.secret): Promise<{ code: number; pass: Attr[]; keys: { type: number; key: Buffer }[]; account: string | null } | null> {
    if (this.busy >= 200 || !secret.length) return null;
    this.busy++;
    const rest = Buffer.concat([attr(80, Buffer.alloc(16)), ...attrs.filter((a) => a.type !== 80).map((a) => attr(a.type, a.value))]), head = Buffer.alloc(20);
    head[0] = 1; head[1] = randomBytes(1)[0]; head.writeUInt16BE(20 + rest.length, 2); authenticator.copy(head, 4);
    createHmac("md5", secret).update(Buffer.concat([head, rest])).digest().copy(rest, 2);
    const socket = createSocket("udp4");
    try {
      const got = await new Promise<Buffer | null>((ok) => {
        const timer = setTimeout(() => ok(null), WAIT);
        socket.on("error", () => ok(null));
        socket.on("message", (m, from) => { if (from.port === this.port && m.length >= 20 && m[1] === head[1]) { clearTimeout(timer); ok(m); } });
        socket.send(Buffer.concat([head, rest]), this.port, "127.0.0.1");
      });
      if (!got || got.readUInt16BE(2) > got.length) return null;
      const m = got.subarray(0, got.readUInt16BE(2)), signed = Buffer.from(m);
      authenticator.copy(signed, 4);
      if (!timingSafeEqual(md5(signed, secret), m.subarray(4, 20))) return null;
      const pass: Attr[] = [], keys: { type: number; key: Buffer }[] = [];
      let who: string | null = null;
      for (let i = 20; i + 1 < m.length && m[i + 1] >= 2; i += m[i + 1]) {
        const type = m[i], value = m.subarray(i + 2, i + m[i + 1]);
        // EAP, its state and how long to wait for it. Everything else is ours to decide.
        if ([24, 27, 79].includes(type)) pass.push({ type, value });
        if (type === 25 && value.length === 6) who = value.toString("hex");
        if (type === 26 && value.length > 6 && value.readUInt32BE(0) === MICROSOFT && [16, 17].includes(value[4])) { const key = reveal(value.subarray(6, 4 + value[5]), secret, authenticator); if (key) keys.push({ type: value[4], key }); }
      }
      return { code: m[0], pass, keys, account: who };
    } finally { this.busy--; socket.close(); }
  }
}
export const mppe = (type: number, key: Buffer, secret: Buffer, authenticator: Buffer) => { const v = conceal(key, secret, authenticator), head = Buffer.alloc(6); head.writeUInt32BE(MICROSOFT, 0); head[4] = type; head[5] = v.length + 2; return attr(26, Buffer.concat([head, v])); };

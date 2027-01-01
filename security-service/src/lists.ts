import { lookup } from "node:dns/promises";
import { promises as fs } from "node:fs";
import https from "node:https";
import { isIPv6 } from "node:net";
import path from "node:path";
import { z } from "zod";
import { isPublic, number, plain, sixNumber } from "./address.js";
import { ALWAYS_ALLOWED } from "./catalog.js";
import { SITE } from "./site.js";

/** Names, addresses and fingerprints of files from one of the hotel's lists. */
export interface ListData { names: string[]; addresses: string[]; hashes: string[] }
const MAX_BYTES = 20 * 1024 * 1024, MAX_ENTRIES = 200_000, HOUR = 3_600_000;
const IP = /^\d{1,3}(?:\.\d{1,3}){3}$/, isIp = (v: string) => IP.test(v) && v.split(".").every((p) => Number(p) < 256);

/** The first and last address of `1.2.3.4`, `1.2.3.0/24` or `1.2.3.4-1.2.3.9`. */
function span(value: string): [number, number] | null {
  const [a, b] = value.split("-");
  if (b !== undefined) return isIp(a) && isIp(b) && number(a) <= number(b) ? [number(a), number(b)] : null;
  const [base, bits] = value.split("/");
  if (!isIp(base) || (bits !== undefined && !(/^\d{1,2}$/.test(bits) && Number(bits) <= 32))) return null;
  const size = 2 ** (32 - Number(bits ?? 32)), first = Math.floor(number(base) / size) * size;
  return [first, first + size - 1];
}
/** Hotel networks, this computer and anything wider than 16 million addresses are never taken from a list. */
const PRIVATE_SPANS = ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16", "224.0.0.0/3"].map((p) => span(p)!);
const safe = ([from, to]: [number, number]) => to - from < 2 ** 24 && !PRIVATE_SPANS.some(([a, b]) => from <= b && to >= a);

/** An IPv6 address or block in its usual form, when it is on the internet and no wider than a /16. */
function six(entry: string) {
  const [ip, bits = "128"] = entry.split("/"), n = Number(bits);
  return isIPv6(ip) && /^\d{1,3}$/.test(bits) && n >= 16 && n <= 128 && sixNumber(ip) >> 125n === 1n ? plain(ip) + (n < 128 ? "/" + n : "") : null;
}
const sixHas = (entry: string, ip: string) => { const [at, bits = "128"] = entry.split("/"), rest = BigInt(128 - Number(bits)); return sixNumber(at) >> rest === sixNumber(ip) >> rest; };

/** Reads the usual ways such lists are written: one entry a line, hosts files, web addresses and ad-block rules. */
export function parseList(text: string): ListData & { skipped: number } {
  const names = new Set<string>(), addresses = new Set<string>(), hashes = new Set<string>();
  let skipped = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(?:^|\s)[#;!].*$|^\/\/.*$/, "").trim().toLowerCase();
    if (!line) continue;
    if (names.size + addresses.size + hashes.size >= MAX_ENTRIES) { skipped++; continue; }
    const hash = /^"?([0-9a-f]{64})(?:["\s,;*]|$)/.exec(line);
    if (hash) { hashes.add(hash[1]); continue; }
    const hosts = /^(?:0\.0\.0\.0|127\.0\.0\.1)\s+(\S+)$/.exec(line), entry = (hosts?.[1] ?? line).replace(/^\|\|/, "").replace(/\^.*$/, "").replace(/\s*-\s*/, "-");
    if (isIPv6(entry.split("/")[0])) { const block = six(entry); if (block) addresses.add(block); else skipped++; continue; }
    const range = span(entry.replace(/:\d+$/, ""));
    if (range) { if (safe(range)) addresses.add(entry.replace(/:\d+$/, "").replace(/\/32$/, "")); continue; }
    const name = entry.replace(/^[a-z]+:\/\//, "").replace(/[/:?].*$/, "").replace(/^\*?\./, "").replace(/\.$/, "");
    // A list that named one of these by mistake would tell every phone it has no internet.
    if (SITE.test(name)) { if (!ALWAYS_ALLOWED.some((a) => a === name || a.endsWith("." + name))) names.add(name); }
    else if (isIp(name)) { if (safe(span(name)!)) addresses.add(name); }
    else if (name !== "localhost") skipped++;
  }
  return { names: [...names], addresses: [...addresses], hashes: [...hashes], skipped };
}

/** Fetches a list over HTTPS. The address is looked up once and must be public, so a list can't be pointed at the hotel. */
export async function downloadList(url: string): Promise<string> {
  const { hostname } = new URL(url), found = await lookup(hostname, { family: 4 });
  if (!isPublic(found.address)) throw Error("that name leads to a private address");
  return new Promise((resolve, reject) => {
    const req = https.get(url, { lookup: (_host, options, done) => (options.all ? (done as unknown as (e: null, a: object[]) => void)(null, [found]) : done(null, found.address, 4)), headers: { "user-agent": "hotel-gateway" }, signal: AbortSignal.timeout(60_000) }, (res) => {
      if (res.statusCode !== 200) { res.destroy(); return reject(Error(`the server answered ${res.statusCode}`)); }
      const parts: Buffer[] = [];
      let size = 0;
      res.on("data", (part: Buffer) => { if ((size += part.length) > MAX_BYTES) res.destroy(Error("the list is too large")); else parts.push(part); })
        .on("end", () => resolve(Buffer.concat(parts).toString("utf8"))).on("error", reject);
    });
    req.on("error", reject);
  });
}

const saved = z.object({ url: z.string(), at: z.number(), names: z.array(z.string()), addresses: z.array(z.string()), hashes: z.array(z.string()).default([]), skipped: z.number() });
interface Wanted { id: string; url: string }

/** Keeps a copy of each list, so a server that is away never empties one. */
export class Lists {
  private data = new Map<string, z.infer<typeof saved>>();
  private errors = new Map<string, string>();
  private tried = new Map<string, number>();
  constructor(private readonly dir: string, private readonly now: () => number, private readonly fetch: (url: string) => Promise<string>) {}
  private file = (id: string) => path.join(this.dir, id + ".json");
  async start(wanted: Wanted[]) {
    await fs.mkdir(this.dir, { recursive: true });
    for (const { id } of wanted) {
      // Fetched again when it is missing or damaged.
      const old = await fs.readFile(this.file(id), "utf8").then((t) => saved.parse(JSON.parse(t))).catch(() => null);
      if (old) this.data.set(id, old);
    }
  }
  /** New lists at once, the others every six hours. A server that is away is asked again after an hour. */
  due(wanted: Wanted[]) {
    return wanted.filter((l) => {
      const old = this.data.get(l.id), tried = this.tried.get(l.id + l.url) ?? 0;
      return (old?.url !== l.url || this.now() - old.at > 6 * HOUR) && this.now() - tried > HOUR;
    });
  }
  /** True when any list changed. */
  async refresh(wanted: Wanted[]) {
    let changed = false;
    for (const l of this.due(wanted)) {
      this.tried.set(l.id + l.url, this.now());
      try {
        const { names, addresses, hashes, skipped } = parseList(await this.fetch(l.url)), old = this.data.get(l.id);
        if (!names.length && !addresses.length && !hashes.length) throw Error("nothing in it could be read as a name, an address or a fingerprint");
        const next = { url: l.url, at: this.now(), names: names.sort(), addresses, hashes: hashes.sort(), skipped };
        await fs.writeFile(this.file(l.id) + ".tmp", JSON.stringify(next), { flush: true });
        await fs.rename(this.file(l.id) + ".tmp", this.file(l.id));
        this.data.set(l.id, next);
        this.errors.delete(l.id);
        changed ||= !old || JSON.stringify([old.names, old.addresses, old.hashes]) !== JSON.stringify([next.names, next.addresses, next.hashes]);
      } catch (error) { this.errors.set(l.id, `Couldn’t be updated: ${(error as Error).message}.`); }
    }
    return changed;
  }
  /** What a list holds now. A list whose address was changed is empty until the new one arrives. */
  of(l: Wanted): ListData { const d = this.data.get(l.id); return d?.url === l.url ? d : { names: [], addresses: [], hashes: [] }; }
  /** Which list named an address. */
  named(wanted: Wanted[], ip: string) {
    if (isIPv6(ip)) return wanted.find((l) => this.of(l).addresses.some((a) => a.includes(":") && sixHas(a, ip)))?.id;
    const n = number(ip);
    return wanted.find((l) => this.of(l).addresses.some((a) => { if (a.includes(":")) return false; const [from, to] = span(a)!; return n >= from && n <= to; }))?.id;
  }
  summary(wanted: Wanted[]) {
    return wanted.map((l) => { const d = this.data.get(l.id), mine = d?.url === l.url ? d : undefined; return { id: l.id, names: mine?.names.length ?? 0, addresses: mine?.addresses.length ?? 0, hashes: mine?.hashes.length ?? 0, skipped: mine?.skipped ?? 0, updated: mine?.at ?? null, error: this.errors.get(l.id) ?? null }; });
  }
}

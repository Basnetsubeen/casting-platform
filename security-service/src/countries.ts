import { number } from "./address.js";
import { promises as fs } from "node:fs";
import { isIPv6 } from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { z } from "zod";
import { plain, sixNumber } from "./address.js";

/**
 * Which country each address was given to, from the five regional registries' own joint file. It says where an address
 * is registered, not where its user sits, and a VPN hides both.
 */
export const COUNTRIES_URL = "https://ftp.ripe.net/pub/stats/ripencc/nro-stats/latest/nro-delegated-stats";
export const country = z.string().regex(/^[A-Z]{2}$/, "Unknown country");
/** The file has carried well over 150,000 IPv4 rows for years. Far fewer means a broken download. */
const MIN_ROWS = 100_000;
const MAX_BYTES = 256 * 1024 * 1024;
const saved = z.object({ at: z.number(), ranges: z.record(country, z.array(z.tuple([z.number(), z.number()]))),
  /** IPv6 blocks, such as `2001:db8::/32`. Missing in a file from before IPv6. */
  six: z.record(country, z.array(z.string())).optional() });
type Saved = z.infer<typeof saved>;

const address = (n: number) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join(".");

type Spans = [number | bigint, number | bigint, string][];

/** Reads the registries' lines, joining neighbouring blocks of one country. */
export async function parseRegistry(lines: AsyncIterable<string>, least = MIN_ROWS): Promise<Pick<Saved, "ranges"> & Required<Pick<Saved, "six">>> {
  const ranges: Saved["ranges"] = {}, six: Record<string, string[]> = {};
  let rows = 0;
  for await (const line of lines) {
    const [, cc, kind, start, count, , state] = line.split("|");
    if (kind === "ipv6" && (state === "allocated" || state === "assigned") && /^[A-Z]{2}$/.test(cc) && cc !== "ZZ" && isIPv6(start) && /^\d{1,3}$/.test(count) && Number(count) >= 8 && Number(count) <= 128) (six[cc] ??= []).push(`${plain(start)}/${count}`);
    if (kind !== "ipv4" || (state !== "allocated" && state !== "assigned") || !/^[A-Z]{2}$/.test(cc) || cc === "ZZ" || !/^\d{1,3}(\.\d{1,3}){3}$/.test(start)) continue;
    const from = number(start), to = from + Number(count) - 1;
    if (!Number.isInteger(to) || to < from || to > 0xffffffff) continue;
    rows++;
    (ranges[cc] ??= []).push([from, to]);
  }
  if (rows < least) throw Error(`only ${rows} address blocks arrived`);
  for (const cc in ranges) {
    const joined: [number, number][] = [];
    for (const [from, to] of ranges[cc].sort((a, b) => a[0] - b[0])) {
      const last = joined.at(-1);
      if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to); else joined.push([from, to]);
    }
    ranges[cc] = joined;
  }
  return { ranges, six };
}

/** Fetched only by hotels that block a country or measure traffic, and kept for a month. */
export class Countries {
  private data: Saved | null = null;
  error: string | null = null;
  private tried = 0;
  constructor(private readonly file: string, private readonly now: () => number, private readonly lines: () => Promise<AsyncIterable<string>>, private readonly least?: number) {}

  async start() { this.data = await fs.readFile(this.file, "utf8").then((t) => saved.parse(JSON.parse(t))).catch(() => null); }
  get at() { return this.data?.at ?? null; }
  get due() { return (this.now() - (this.at ?? 0) > 30 * 86_400_000 || !this.data?.six) && this.now() - this.tried > 3_600_000; }

  /** True when a new list is in use. */
  async refresh() {
    this.tried = this.now();
    try {
      const data = { at: this.now(), ...(await parseRegistry(await this.lines(), this.least)) };
      await fs.writeFile(this.file + ".tmp", JSON.stringify(data), { flush: true });
      await fs.rename(this.file + ".tmp", this.file);
      this.data = data;
      this.error = null;
      return true;
    } catch (error) {
      this.error = `The country list couldn’t be updated: ${(error as Error).message}. ${this.data ? "The previous list is in use." : "Countries aren’t blocked yet."}`;
      return false;
    }
  }
  private order: { from: object; list: Spans; six: Spans } | null = null;
  /** Where an address is registered. Empty when that isn't known. */
  of(ip: string) {
    if (!this.data) return "";
    if (this.order?.from !== this.data) {
      const sorted = (all: Spans) => all.sort((a, b) => (a[0] < b[0] ? -1 : 1));
      this.order = { from: this.data, list: sorted(Object.entries(this.data.ranges).flatMap(([cc, all]) => all.map(([a, b]): Spans[number] => [a, b, cc]))),
        six: sorted(Object.entries(this.data.six ?? {}).flatMap(([cc, all]) => all.map((block): Spans[number] => { const [at, bits] = block.split("/"), from = sixNumber(at); return [from, from + 2n ** BigInt(128 - Number(bits)) - 1n, cc]; }))) };
    }
    const six = isIPv6(ip), list = six ? this.order.six : this.order.list, n = six ? sixNumber(ip) : number(ip);
    let low = 0, high = list.length - 1;
    while (low <= high) { const mid = (low + high) >> 1, [a, b, cc] = list[mid]; if (n < a) high = mid - 1; else if (n > b) low = mid + 1; else return cc; }
    return "";
  }
  /** The chosen countries' addresses, ready for the firewall. */
  blocks(chosen: string[]) { return chosen.flatMap((cc) => [...(this.data?.ranges[cc] ?? []).map(([from, to]) => (from === to ? address(from) : `${address(from)}-${address(to)}`)), ...(this.data?.six?.[cc] ?? [])]); }
}

export async function downloadRegistry(url: string): Promise<AsyncIterable<string>> {
  // About 57 MB, from a server that is slow on some days. Nobody waits for it, so a slow line gets its time.
  const res = await fetch(url, { signal: AbortSignal.timeout(600_000) });
  if (!res.ok || !res.body) throw Error(`the registry answered ${res.status}`);
  let size = 0;
  const body = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
  body.on("data", (part: Buffer) => { if ((size += part.length) > MAX_BYTES) body.destroy(Error("the download is too large")); });
  return createInterface({ input: body });
}
export const countriesFile = (stateDir: string) => path.join(stateDir, "countries.json");

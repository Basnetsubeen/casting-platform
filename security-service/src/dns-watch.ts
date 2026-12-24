import { LIBRARY, WEB, appOf } from "./catalog.js";

/** `co.uk` and its like are shared, so the owner's part is one longer. */
const SHARED = new Set(["co", "com", "net", "org", "gov", "edu", "ac", "or", "ne", "go"]);
export function ownedName(name: string) {
  const parts = name.toLowerCase().replace(/\.$/, "").split(".");
  return parts.slice(parts.length > 2 && parts.at(-1)!.length === 2 && SHARED.has(parts.at(-2)!) ? -3 : -2).join(".");
}

// How often each letter follows another in the names of real websites. Malware that makes its own names doesn't follow it.
let pairs: Map<string, number> | null = null;
function learned() {
  const count = new Map<string, number>(), first = new Map<string, number>();
  for (const entry of [...LIBRARY, ...WEB])
    for (const name of entry.domains) {
      const word = ownedName(name).split(".")[0];
      for (let i = 1; i < word.length; i++) { const a = word[i - 1], ab = a + word[i]; count.set(ab, (count.get(ab) ?? 0) + 1); first.set(a, (first.get(a) ?? 0) + 1); }
    }
  return new Map([...count].map(([ab, n]) => [ab, Math.log((n + 0.5) / (first.get(ab[0])! + 19))]));
}
/** Too unlike a word to have been chosen by a person. One such name proves nothing; many from one device do. */
export function looksRandom(name: string) {
  const word = ownedName(name).split(".")[0].replace(/^xn--.*/, "");
  if (word.length < 10) return false;
  pairs ??= learned();
  let sum = 0;
  for (let i = 1; i < word.length; i++) sum += pairs.get(word[i - 1] + word[i]) ?? -7;
  return sum / (word.length - 1) < LIMIT;
}
const LIMIT = -3.35;

export type DnsHit = { kind: "random"; name: string } | { kind: "tunnel"; name: string };
const MINUTE = 60_000, RANDOM = { many: 15, within: 10 * MINUTE }, TUNNEL = { many: 60, within: 5 * MINUTE, length: 40 }, QUIET = 60 * MINUTE, MAX = 2000;
/** Security tools and address lookups put data in names for good reasons. */
const HONEST = ["arpa", "sophosxl.net", "sophosxl.com", "mcafee.com", "trendmicro.com", "spamhaus.org", "avast.com", "avcdn.net", "e5.sk", "barracudabrts.com", "amazonaws.com", "akamai.net", "akadns.net", "cloudfront.net", "cedexis-radar.net", "fastly.net", "windows.net", "azure.com"];

/**
 * Watches the lookups the engine finds unusual. Names stay in memory for minutes and are forgotten, except the one that
 * received hidden data.
 */
export class DnsWatch {
  private seenBy = new Map<string, Map<string, number>>();
  private told = new Map<string, number>();
  constructor(private readonly now: () => number) {}
  get size() { return this.seenBy.size; }

  private count(key: string, value: string, within: number, many: number) {
    const now = this.now(), all = this.seenBy.get(key) ?? new Map<string, number>();
    // The least recently used device goes first.
    this.seenBy.delete(key); this.seenBy.set(key, all);
    if (this.seenBy.size > MAX) this.seenBy.delete(this.seenBy.keys().next().value!);
    all.set(value, now);
    for (const [v, at] of all) if (now - at > within) all.delete(v);
    if (all.size < many) return false;
    this.seenBy.delete(key);
    if (now - (this.told.get(key) ?? 0) < QUIET) return false;
    for (const [k, at] of this.told) if (now - at > QUIET) this.told.delete(k);
    this.told.set(key, now);
    return true;
  }

  seen(device: string, query: string): DnsHit | null {
    const name = query.toLowerCase().replace(/\.$/, ""), owner = ownedName(name);
    if (HONEST.some((h) => owner === h || owner.endsWith("." + h)) || appOf(name)) return null;
    const carried = name.slice(0, -owner.length - 1);
    if (carried.length > TUNNEL.length && this.count(`${device} t ${owner}`, carried, TUNNEL.within, TUNNEL.many)) return { kind: "tunnel", name: owner };
    if (looksRandom(owner) && this.count(`${device} r`, owner, RANDOM.within, RANDOM.many)) return { kind: "random", name: owner };
    return null;
  }
}

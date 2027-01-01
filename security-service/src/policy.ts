import { z } from "zod";
import { ALWAYS_ALLOWED, APP_IDS as known, APPS, WEB_IDS } from "./catalog.js";
import { FILE_IDS } from "./files.js";
import type { Network } from "./networks.js";
import { ownSchema } from "./own.js";
import { firewall } from "./firewall.js";
import { country } from "./countries.js";
import { CATEGORY_IDS } from "./threats.js";
import { SITE } from "./site.js";
import { GROUP_IDS } from "./tls/groups.js";

const site = z.string().trim().toLowerCase().max(253)
  .regex(SITE, "Enter a website name such as example.com");
const network = z.strictObject({
  mode: z.enum(["block", "allow"]),
  apps: z.array(z.string().refine((id) => known.has(id), "Unknown app")).max(APPS.length),
  sites: z.array(site).max(500),
  /** Whole kinds of website, blocked. */
  categories: z.array(z.string().refine((id) => WEB_IDS.has(id), "Unknown category")).max(WEB_IDS.size).optional(),
  /** Websites that open even when an app, category or list would block them. */
  except: z.array(site).max(500).optional(),
}).refine((n) => n.mode === "block" || n.apps.length + n.sites.length > 0, "Choose at least one app or website to allow");

/** A list of harmful names or addresses that someone else keeps. */
const list = z.strictObject({
  id: z.string().regex(/^[a-z0-9]{1,12}$/), name: z.string().trim().min(1).max(60),
  url: z.string().max(500).refine((v) => { try { const u = new URL(v); return u.protocol === "https:" && !u.username && !u.password && SITE.test(u.hostname) && !/\s/.test(v); } catch { return false; } }, "Enter a secure web address that starts with https://"),
  action: z.enum(["watch", "block"]),
});

export const policySchema = z.strictObject({
  /** off: no threat checks. watch: report only. block: also stop high-confidence threats. */
  threats: z.enum(["off", "watch", "block"]).default("off"),
  /** What happens to internet traffic while the engine isn't running. */
  onFailure: z.enum(["continue", "stop"]).default("continue"),
  /** Cuts off a device by itself when it is clearly infected, scanning, or pretending to be the gateway. */
  autoIsolate: z.boolean().default(false),
  respond: z.strictObject({
    /** review: stays cut off until a person decides. hour: comes back by itself. */
    hotel: z.enum(["review", "hour"]).default("review"),
    guests: z.enum(["review", "hour"]).default("review"),
    /** Devices that are only ever reported. */
    never: z.array(z.string().regex(/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/)).max(200).default([]),
  }).prefault({}),
  /** Networks where a device nobody approved can't get anywhere. */
  approve: z.array(z.string().regex(/^[a-z0-9]{1,15}$/)).max(64).default([]),
  /** block: whoever attacks from the internet stays out, longer each time. */
  visitors: z.enum(["off", "block"]).default("off"),
  networks: z.record(z.string().regex(/^[a-z0-9]{1,15}$/), network).default({}),
  /** SSL inspection: opens encrypted connections on hotel-owned networks so everything above can read them. */
  tls: z.strictObject({
    networks: z.array(z.string().regex(/^[a-z0-9]{1,15}$/)).max(64).default([]),
    /** Groups and websites that stay closed. */
    groups: z.array(z.enum(GROUP_IDS)).max(GROUP_IDS.length).default([...GROUP_IDS]),
    sites: z.array(site).max(1000).default([]),
    badCertificates: z.enum(["block", "pass"]).default("block"),
  }).prefault({}),
  /** File types that can't be downloaded on each network. */
  files: z.record(z.string().regex(/^[a-z0-9]{1,15}$/), z.array(z.enum(FILE_IDS)).max(FILE_IDS.length)).default({}),
  /** Hotel networks where every downloaded program is known by its fingerprint. Whole downloads are read then. */
  programs: z.array(z.string().regex(/^[a-z0-9]{1,15}$/)).max(64).default([]),
  /** start: the first megabyte of each connection, where nearly every threat shows. full: all of it, for more processor time. */
  depth: z.enum(["start", "full"]).default("start"),
  /** Counts what each network uses, by app. */
  traffic: z.boolean().default(false),
  /** Learns what each hotel-owned device usually does and reports what doesn't fit. */
  habits: z.boolean().default(false),
  /** Signatures the hotel wrote or was given. */
  own: ownSchema.default([]),
  /** Whole categories treated differently from `threats`. */
  categories: z.partialRecord(z.enum(CATEGORY_IDS), z.enum(["off", "watch", "block"])).default({}),
  /** Single signatures staff turned on, whatever their category. `ignored` turns them off. */
  signatures: z.record(z.string().regex(/^2\d{6}$/), z.enum(["watch", "block"])).refine((r) => Object.keys(r).length <= 1000, "At most 1,000 signatures can be changed").default({}),
  /** Countries nothing may come from or go to, on every network. */
  countries: z.array(country).max(250).default([]),
  /** Locks search and YouTube on guest networks. */
  safeSearch: z.strictObject({ search: z.boolean().default(false), youtube: z.enum(["off", "moderate", "strict"]).default("off") }).prefault({}),
  /** An unused address on a network. Nothing has a reason to call it, so whatever does is looking around. */
  decoys: z.record(z.string().regex(/^[a-z0-9]{1,15}$/), z.ipv4()).default({}),
  /** Lists from other providers, checked on every network. */
  lists: z.array(list).max(10).refine((l) => new Set(l.map((v) => v.id)).size === l.length, "Two lists have the same id").default([]),
  /** New connections a second before a device, or one visitor from the internet, counts as a flood. */
  flood: z.strictObject({ mode: z.enum(["off", "watch", "block"]).default("off"), device: z.number().int().min(50).max(5000).default(300), visitor: z.number().int().min(10).max(5000).default(50) }).prefault({}),
  /** Threat rules staff have silenced after a false alarm. */
  ignored: z.array(z.number().int().positive()).max(1000).default([]),
}).refine((p) => p.traffic || !p.habits, "Device habits are learned from traffic, so turn on traffic measuring too");
export type Policy = z.infer<typeof policySchema>;
export type NetworkPolicy = z.infer<typeof network>;
export const DEFAULT_POLICY: Policy = policySchema.parse({});

/** True when anything needs the engine. A blocking list with nothing on it does not. */
export const inspects = (p: Policy, ids: string[]) =>
  p.threats !== "off" || p.traffic || p.lists.length > 0 || p.own.length > 0 || ids.some((id) => p.files[id]?.length || p.programs.includes(id)) || ids.some((id) => p.tls.networks.includes(id)) || ids.some((id) => p.networks[id] && p.networks[id].apps.length + p.networks[id].sites.length + (p.networks[id].categories?.length ?? 0) > 0);

const RANK = { off: 0, watch: 1, block: 2 }, YOUTUBE = ["off", "moderate", "strict"] as const;
/** What head office blocks on one kind of network. Apps and files this version doesn't know yet are skipped, not refused. */
const blocked = z.object({
  apps: z.array(z.string().max(40)).max(500).default([]).transform((l) => l.filter((id) => known.has(id))),
  sites: z.array(site).max(2000).default([]),
  categories: z.array(z.string().max(40)).max(100).optional().transform((l) => l?.filter((id) => WEB_IDS.has(id))),
  files: z.array(z.string().max(40)).max(50).default([]).transform((l) => l.filter((id) => (FILE_IDS as readonly string[]).includes(id))),
}).prefault({});
/** Rules from the hub. They add to the hotel's own policy and never change what is saved here. */
export const standardSchema = z.object({ firewall, threats: z.enum(["off", "watch", "block"]).default("off"), guests: blocked, hotel: blocked,
  countries: z.array(country).max(250).default([]), safeSearch: policySchema.shape.safeSearch });
export type Standard = z.infer<typeof standardSchema>;
const union = <T>(a: T[], b: T[]) => [...new Set([...a, ...b])];

const without = (sites: string[], names: string[]) => sites.filter((s) => !names.some((n) => s === n || s.endsWith("." + n)));

/** The policy that is enforced: the hotel's own, plus everything head office asks for. */
export function withStandard(own: Policy, standard: Standard, nets: Network[]): Policy {
  const stronger = RANK[standard.threats] > RANK[own.threats];
  const p: Policy = {
    ...own,
    threats: stronger ? standard.threats : own.threats,
    // Turning a category down locally would undo the standard.
    categories: Object.fromEntries(Object.entries(own.categories).filter(([, mode]) => RANK[mode!] >= RANK[standard.threats])),
    networks: { ...own.networks }, files: { ...own.files },
    countries: union(own.countries, standard.countries),
    safeSearch: { search: own.safeSearch.search || standard.safeSearch.search, youtube: YOUTUBE[Math.max(YOUTUBE.indexOf(own.safeSearch.youtube), YOUTUBE.indexOf(standard.safeSearch.youtube))] },
  };
  for (const { id, role } of nets) {
    const add = role === "HOTSPOT" ? standard.guests : standard.hotel, mine = own.networks[id];
    if (add.files.length) p.files[id] = union(own.files[id] ?? [], add.files) as Policy["files"][string];
    if (!add.apps.length && !add.sites.length && !add.categories?.length) continue;
    const names = [...add.sites, ...APPS.filter((a) => add.apps.includes(a.id)).flatMap((a) => a.domains ?? [])];
    if (mine?.mode !== "allow") { p.networks[id] = { mode: "block", apps: union(mine?.apps ?? [], add.apps), sites: union(mine?.sites ?? [], add.sites),
      ...(mine?.categories || add.categories ? { categories: union(mine?.categories ?? [], add.categories ?? []) } : {}),
      // An exception made here doesn't open what head office blocks.
      ...(mine?.except ? { except: without(mine.except, names) } : {}) }; continue; }
    const apps = mine.apps.filter((a) => !add.apps.includes(a)), sites = without(mine.sites, names);
    // An empty allow list would let everything through, so one harmless name keeps it closed.
    p.networks[id] = { mode: "allow", apps, sites: apps.length || sites.length ? sites : [ALWAYS_ALLOWED[0]] };
  }
  return p;
}

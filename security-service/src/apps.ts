import { createHash } from "node:crypto";
import { ALWAYS_ALLOWED, APPS, CATALOG, LIBRARY, WEB } from "./catalog.js";
import { INNER_PORT } from "./address.js";
import type { ListData } from "./lists.js";
import type { Network } from "./networks.js";
import type { Policy } from "./policy.js";

/** Where each protocol shows the name of the service it is connecting to. */
const NAMES = [["tls", "tls.sni"], ["quic", "quic.sni"], ["http", "http.host"], ["dns", "dns.query"]] as const;
export const SEEN_SID = 8_950_000;
const LOG_ONCE = "threshold:type limit, track by_src, count 1, seconds 60;";

/** `example.com` and its subdomains, never `badexample.com`. */
const pattern = (domains: string[]) => `"/^(?:[^\\/]*\\.)?(?:${domains.map((d) => d.replaceAll(".", "\\.")).join("|")})\\.?$/i"`;
function chunks<T>(list: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
}

/** Rule numbers for the hotel's lists, names held after a tunnel, and lookups worth a closer look. */
export const LIST_SID = 8_000_000, HELD_SID = 8_000_900, LOOKUP_SID = 8_000_950;
type Lists = Record<string, ListData>;
/** The engine reads one name a line, written in base64. */
const encoded = (names: string[]) => names.map((n) => Buffer.from(n).toString("base64")).join("\n") + "\n";
/** A changed list gets a new name, so the engine never goes on with the old table. */
const setOf = (id: string, names: string[]) => `${id}-${createHash("sha256").update(names.join()).digest("hex").slice(0, 8)}`;
/** Matches a name on the list, and everything under a name someone registered. One table look-up, however long the list. */
const listed = (field: string, set: string, but = "") => ["", " domain;"].map((part) => `${but && `${field};${but} `}${field}; to_lowercase;${part} dataset:isset,${set},type string,load ${set}.lst,hashsize 4096;`);

/** The tables the rules below look names up in, by file name. */
export function listFiles(policy: Policy, held: string[], lists: Lists = {}): Record<string, string> {
  const used = new Set(Object.values(policy.networks).flatMap((n) => (n.mode === "block" ? n.categories ?? [] : [])));
  return Object.fromEntries([
    ...WEB.filter((c) => used.has(c.id)).map((c) => [`web-${c.id}.lst`, encoded(c.domains)]),
    ...policy.lists.filter((l) => lists[l.id]?.names.length).map((l) => [setOf("list-" + l.id, lists[l.id].names) + ".lst", encoded(lists[l.id].names)]),
    ...(held.length ? [[setOf("held", held) + ".lst", encoded(held)]] : []),
  ]);
}

/** Engine rules that block or allow apps and websites on each network. */
export function appRules(policy: Policy, networks: Network[], lists: Lists = {}, held: string[] = []): string {
  const lines: string[] = [];
  const place = new Map([...APPS.map((a) => a.id), ...WEB.map((c) => "in-" + c.id)].map((id, i) => [id, i]));
  // The engine limits reports by rule number, so an app keeps its number when others are added or removed.
  const used = new Map<number, number>();
  const sid = (net: number, app: string) => {
    const known = place.get(app) ?? -1;
    const first = 9_000_000 + net * 20_000 + (known >= 0 ? known : place.size + (app === "site" ? 0 : 1)) * 20;
    const next = used.get(first) ?? first;
    used.set(first, next + 1);
    return next;
  };
  for (const [position, net] of networks.entries()) {
    const chosen = policy.networks[net.id];
    if (!chosen) continue;
    const home = net.inner ? `[${net.subnet},${net.inner}]` : net.subnet, web = net.inner ? `[80,443,${INNER_PORT}]` : "[80,443]";
    const rule = (path: string, app: string, match: string) =>
      lines.push(`drop ${path} (msg:"App control"; ${match} ${LOG_ONCE} metadata:app ${app}, net ${net.id}; sid:${sid(position, app)}; rev:1;)`);
    const add = (proto: string, port: string, app: string, match: string) => rule(`${proto} ${home} any -> any ${port}`, app, match);
    const apps = APPS.filter((a) => chosen.apps.includes(a.id));
    const but = chosen.except?.length ? chunks(chosen.except, 100).map((part) => ` pcre:!${pattern(part)};`).join("") : "";
    if (chosen.mode === "allow") {
      const allowed = [...ALWAYS_ALLOWED, ...apps.flatMap((a) => a.domains ?? []), ...chosen.sites];
      // Every part of the list must miss, so the parts share one rule.
      const miss = chunks(allowed, 100).map((part) => `pcre:!${pattern(part)};`).join(" ");
      for (const [proto, field] of NAMES) if (proto !== "dns") add(proto, "any", "other", `flow:to_server; ${field}; ${miss}`);
      // A connection that shows no name is refused: TLS at its first message, the others when the server answers.
      // QUIC may need a few packets to show one.
      rule(`tls:client_hello_done ${home} any -> any any`, "other", "flowbits:isnotset,hotel.named;");
      for (const [proto, ready] of [["http", "dsize:>0;"], ["quic", "flow.pkts_toserver:>4;"]])
        rule(`${proto} any any -> ${home} any`, "other", `flow:to_client; flowbits:isnotset,hotel.named; ${ready}`);
      add("tcp", web, "other", "flow:established,to_server; app-layer-protocol:!tls|http|http2;");
      add("tcp", web, "other", "flow:established,to_server; app-layer-protocol:failed;");
      add("udp", "443", "other", "flow:to_server; app-layer-protocol:failed;");
      continue;
    }
    for (const app of apps) {
      if (app.domains) for (const [proto, field] of NAMES) add(proto, "any", app.id, `flow:to_server; ${field};${but} pcre:${pattern(app.domains)};`);
      for (const r of app.rules ?? []) add(r.proto, r.port ?? "any", app.id, r.match ?? "flow:to_server;");
    }
    for (const id of chosen.categories ?? [])
      for (const [proto, field] of NAMES) for (const match of listed(field, "web-" + id, but)) add(proto, "any", "in-" + id, `flow:to_server; ${match}`);
    for (const part of chunks(chosen.sites, 100))
      for (const [proto, field] of NAMES) add(proto, "any", "site", `flow:to_server; ${field}; pcre:${pattern(part)};`);
  }
  for (const [i, l] of policy.lists.entries()) {
    const names = lists[l.id]?.names;
    if (!names?.length) continue;
    for (const [j, [proto, field]] of NAMES.entries()) for (const [k, match] of listed(field, setOf("list-" + l.id, names)).entries())
      lines.push(`${l.action === "block" ? "drop" : "alert"} ${proto} $HOME_NET any -> any any (msg:"On a list"; flow:to_server; ${match} ${LOG_ONCE} metadata:list ${l.id}, signature_severity Major, confidence High; sid:${LIST_SID + i * 10 + j * 2 + k}; rev:1;)`);
  }
  if (held.length) for (const [i, [proto, field]] of NAMES.entries())
    lines.push(`drop ${proto} $HOME_NET any -> any any (msg:"Held name"; flow:to_server; ${listed(field, setOf("held", held))[1]} noalert; sid:${HELD_SID + i}; rev:1;)`);
  // Long names and long owners only. dns-watch.ts decides, by how many one device asks for.
  if (policy.threats !== "off")
    for (const [i, match] of ["bsize:>55;", "domain; bsize:>13;"].entries()) lines.push(`alert dns $HOME_NET any -> any any (msg:"Lookup"; flow:to_server; dns.query; ${match} metadata:lookup ${i}; sid:${LOOKUP_SID + i}; rev:1;)`);
  // Names the app of each connection for the traffic page (traffic.ts), which keeps totals only.
  if (policy.traffic) {
    for (const [index, app] of CATALOG.entries()) {
      if (app.domains) for (const [i, [proto, field]] of NAMES.entries()) if (proto !== "dns") lines.push(`alert ${proto} $HOME_NET any -> any any (msg:"App seen"; flow:to_server; ${field}; pcre:${pattern(app.domains)}; metadata:seen ${app.id}; sid:${SEEN_SID + index * 10 + i}; rev:1;)`);
      for (const [i, r] of (app.rules ?? []).entries()) lines.push(`alert ${r.proto} $HOME_NET any -> any ${r.port ?? "any"} (msg:"App seen"; ${r.match ?? "flow:to_server;"} flowbits:isnotset,hotel.seen${index}; flowbits:set,hotel.seen${index}; metadata:seen ${app.id}; sid:${SEEN_SID + index * 10 + 5 + i}; rev:1;)`);
    }
    // One plain text match for each name, which the engine searches for all at once.
    let next = SEEN_SID + 10_000;
    for (const app of LIBRARY) for (const d of app.domains) for (const [proto, field] of NAMES) if (proto !== "dns") lines.push(`alert ${proto} $HOME_NET any -> any any (msg:"App seen"; flow:to_server; ${field}; dotprefix; content:".${d}"; nocase; endswith; fast_pattern; metadata:seen ${app.id}; sid:${next++}; rev:1;)`);
  }
  // engine-config.ts runs alerts before drops, so these have marked the connection by the time a drop looks.
  const named = lines.some((l) => l.includes("hotel.named"));
  if (named)
    for (const [i, [proto, field]] of NAMES.entries())
      if (proto !== "dns") lines.push(`alert ${proto} any any -> any any (msg:"Name seen"; flow:to_server; ${field}; bsize:>0; flowbits:set,hotel.named; noalert; sid:${8_999_000 + i}; rev:1;)`);
  // Video over QUIC is encrypted after its first packets, and TCP is only read to 1 MiB. Past those points the
  // kernel forwards the flow by itself. Without this, most of the processor would go on unreadable packets.
  // Where a flow must show its name, it isn't handed over until it has.
  if (lines.length || policy.threats !== "off")
    for (const [i, [proto, packets]] of [["quic", 20], ...(policy.depth === "full" ? [] : [["udp", 800], ...(policy.threats === "off" ? [["tcp", 800]] : [])])].entries())
      lines.push(`alert ${proto} $HOME_NET any -> any any (msg:"Offload"; ${named && proto === "quic" ? "flowbits:isset,hotel.named; " : ""}flow.pkts:either,>${packets}; bypass; noalert; sid:${8_999_010 + i}; rev:1;)`);
  return lines.join("\n") + (lines.length ? "\n" : "");
}

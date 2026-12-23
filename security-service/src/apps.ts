import { ALWAYS_ALLOWED, CATALOG } from "./catalog.js";
import type { Network } from "./networks.js";
import type { Policy } from "./policy.js";

/** Where each protocol shows the name of the service it is connecting to. */
const NAMES = [["tls", "tls.sni"], ["quic", "quic.sni"], ["http", "http.host"], ["dns", "dns.query"]] as const;
const LOG_ONCE = "threshold:type limit, track by_src, count 1, seconds 60;";

/** `example.com` and its subdomains, never `badexample.com`. */
const pattern = (domains: string[]) => `"/^(?:[^\\/]*\\.)?(?:${domains.map((d) => d.replaceAll(".", "\\.")).join("|")})\\.?$/i"`;
function chunks<T>(list: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
}

/** Engine rules that block or allow apps and websites on each network. */
export function appRules(policy: Policy, networks: Network[]): string {
  const lines: string[] = [];
  let sid = 9_000_000;
  for (const net of networks) {
    const chosen = policy.networks[net.id];
    if (!chosen) continue;
    const rule = (path: string, app: string, match: string) =>
      lines.push(`drop ${path} (msg:"App control"; ${match} ${LOG_ONCE} metadata:app ${app}, net ${net.id}; sid:${++sid}; rev:1;)`);
    const add = (proto: string, port: string, app: string, match: string) => rule(`${proto} ${net.subnet} any -> any ${port}`, app, match);
    const apps = CATALOG.filter((a) => chosen.apps.includes(a.id));
    if (chosen.mode === "allow") {
      const allowed = [...ALWAYS_ALLOWED, ...apps.flatMap((a) => a.domains ?? []), ...chosen.sites];
      // Every part of the list must miss, so the parts share one rule.
      const miss = chunks(allowed, 100).map((part) => `pcre:!${pattern(part)};`).join(" ");
      for (const [proto, field] of NAMES) if (proto !== "dns") add(proto, "any", "other", `flow:to_server; ${field}; ${miss}`);
      // A connection that shows no name is refused: TLS at its first message, the others when the server answers.
      // QUIC may need a few packets to show one.
      rule(`tls:client_hello_done ${net.subnet} any -> any any`, "other", "flowbits:isnotset,hotel.named;");
      for (const [proto, ready] of [["http", "dsize:>0;"], ["quic", "flow.pkts_toserver:>4;"]])
        rule(`${proto} any any -> ${net.subnet} any`, "other", `flow:to_client; flowbits:isnotset,hotel.named; ${ready}`);
      add("tcp", "[80,443]", "other", "flow:established,to_server; app-layer-protocol:!tls|http|http2;");
      add("tcp", "[80,443]", "other", "flow:established,to_server; app-layer-protocol:failed;");
      add("udp", "443", "other", "flow:to_server; app-layer-protocol:failed;");
      continue;
    }
    for (const app of apps) {
      if (app.domains) for (const [proto, field] of NAMES) add(proto, "any", app.id, `flow:to_server; ${field}; pcre:${pattern(app.domains)};`);
      for (const r of app.rules ?? []) add(r.proto, r.port ?? "any", app.id, r.match ?? "flow:to_server;");
    }
    for (const part of chunks(chosen.sites, 100))
      for (const [proto, field] of NAMES) add(proto, "any", "site", `flow:to_server; ${field}; pcre:${pattern(part)};`);
  }
  // engine-config.ts runs alerts before drops, so these have marked the connection by the time a drop looks.
  if (lines.some((l) => l.includes("hotel.named")))
    for (const [proto, field] of NAMES)
      if (proto !== "dns") lines.push(`alert ${proto} any any -> any any (msg:"Name seen"; flow:to_server; ${field}; bsize:>0; flowbits:set,hotel.named; noalert; sid:${++sid}; rev:1;)`);
  return lines.join("\n") + (lines.length ? "\n" : "");
}

import { z } from "zod";
import { firewall } from "./firewall.js";
import { EMPTY, type StandardSettings } from "./standards.js";

const unit = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const manifest = z.strictObject({
  version:z.literal(1), unit, seen:z.string().nullable(), firewall:firewall.unwrap().max(12),
});
type Row = {unitId:string; settings:StandardSettings; updatedAt:string};
type Overview = {firewallVersion:number; standards:Row[]; behind:number; hotels:unknown[]; counts:unknown};

/** The same restricted resource and optimistic revision as Fleet → Standards. */
export async function control(origin:string, token:string, action:string, input:unknown, request:typeof fetch = fetch) {
  const server = new URL(origin);
  if (server.username || server.password || server.pathname !== "/" || server.search || server.hash ||
      (server.protocol !== "https:" && !(server.protocol === "http:" && ["127.0.0.1","[::1]"].includes(server.hostname))))
    throw Error("Set AURORA_FLEET to an HTTPS origin or local loopback address.");
  if (!token) throw Error("Set AURORA_TOKEN to a short-lived administrator token.");
  async function call(path:string, body?:unknown) {
    const response = await request(new URL("/api/fleet/standards"+path, server), {
      redirect:"error", signal:AbortSignal.timeout(15000),
      headers:{authorization:"Bearer "+token,"content-type":"application/json"},
      method:body?"PUT":"GET", body:body?JSON.stringify(body):undefined,
    });
    if (!response.ok) throw Error("Fleet rejected the operation (HTTP "+response.status+").");
    return response.json();
  }
  const data: Overview = await call("");
  if (data.firewallVersion !== 1) throw Error("Update the fleet controller before managing firewall groups.");
  if (action === "status") return {counts:data.counts,behind:data.behind,hotels:data.hotels};
  const id = action === "get" ? unit.parse(input) : manifest.parse(input).unit;
  const saved = data.standards.find(s=>s.unitId===id);
  const previous = {version:1,unit:id,seen:saved?.updatedAt??null,firewall:saved?.settings.firewall??[]};
  if (action === "get") return previous;
  const desired = manifest.parse(input);
  if (previous.seen !== desired.seen) throw Error("Revision changed. Fetch and review the new policy.");
  if (new Set(desired.firewall.map(g => g.name.toLowerCase())).size !== desired.firewall.length)
    throw Error("Use up to 12 distinct address group names.");
  if (action === "diff") return {before:previous,after:desired};
  if (action !== "apply") throw Error("Unknown command");
  const result = await call("/"+id,{settings:{...(saved?.settings??EMPTY),firewall:desired.firewall},seen:desired.seen});
  return {...previous,seen:result.updatedAt};
}

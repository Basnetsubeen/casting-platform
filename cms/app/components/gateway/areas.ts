import { api } from "../../lib/api";
import type { Area } from "../wifi/shared";

/** Moves a guest network to a service area, or out of all of them. Areas are saved apart from the gateway's plan. */
export async function putInArea(token: string, areas: Area[], n: { id: string; subnet: string }, to: string) {
  const save = (a: Area, bindings: Area["bindings"]) => { const { id, passwordNow: _now, brand, ...rest } = a; return api(token, "/api/wifi/areas/" + id, { method: "PUT", body: { ...rest, bindings, brand: brand && { url: brand.url, fallback: brand.fallback } } }); };
  const mine = areas.find((a) => a.bindings.some((b) => b.network === n.id)), next = areas.find((a) => a.id === to);
  if (mine?.id === next?.id) return;
  if (mine) await save(mine, mine.bindings.filter((b) => b.network !== n.id));
  // Without this the network would be left in no area when the new one refuses it.
  if (next) await save(next, [...next.bindings, { network: n.id, subnet: n.subnet }]).catch(async (e) => { if (mine) await save(mine, mine.bindings); throw e; });
}

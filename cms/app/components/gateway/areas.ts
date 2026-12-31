import { api } from "../../lib/api";
import type { Area } from "../wifi/shared";

/** Moves a guest network to a service area, or out of all of them. Areas are saved apart from the gateway's plan. */
export async function putInArea(token: string, areas: Area[], n: { id: string }, to: string) {
  const mine = areas.find((a) => a.bindings.some((b) => b.network === n.id))?.id ?? null;
  if (mine !== (to || null)) await api(token, "/api/wifi/areas/reassign", { method: "POST", body: { network: n.id, from: mine, to: to || null } });
}

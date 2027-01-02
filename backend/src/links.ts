import { acceptsCode, areaFor, type Area, type Promo, type SignInPage, type Way } from "./areas.js";
import type { GuestNetwork } from "./portal-networks.js";
import { codeStatus, type PortalSettings, type WifiCode, type WifiPlan } from "./wifi.js";

export type LinkInput = { networks: GuestNetwork[]; areas: Area[]; pages: SignInPage[]; plans: WifiPlan[]; codes: WifiCode[]; promos: Promo[]; settings: PortalSettings; /** Text messages are set up and on. */ texts: boolean; now: Date };
export type NetworkLinks = Pick<GuestNetwork, "id" | "name" | "subnet" | "signIn" | "dhcp" | "nat" | "off"> & {
  area: { id: string; name: string } | null; page: string; ways: (Way | "brand")[]; plans: string[]; codes: number; problems: string[];
};
export const codesOnly = (n: number, where: string) => `${n} access ${n === 1 ? "code only works" : "codes only work"} ${where}`;
const them = (n: number) => (n === 1 ? "it" : "them");
export const liveCodes = (codes: WifiCode[], plans: WifiPlan[], now: Date) => {
  const by = new Map(plans.map((p) => [p.id, p]));
  return codes.filter((c) => { const plan = by.get(c.planId); return plan && !c.roomNumber && !["revoked", "expired"].includes(codeStatus(c, plan, now)); });
};
/** The first of these areas when none of them lets guests type a code. */
export const noCodesIn = (areas: Area[], ids: string[]) => { const mine = areas.filter((a) => ids.includes(a.id)); return mine.length && !mine.some((a) => a.methods.includes("code")) ? mine[0] : undefined; };

/** Follows every guest network to the area, page, ways to sign in, plans and codes a guest there meets, and says what is broken on the way. */
export function howItLinks({ networks, areas, pages, plans, codes, promos, settings, texts, now }: LinkInput): { networks: NetworkLinks[]; problems: string[] } {
  const live = liveCodes(codes, plans, now), on = (id: string | null) => plans.find((p) => p.id === id && p.active), known = new Set(areas.map((a) => a.id));
  const rows = networks.map((n): NetworkLinks => {
    const area = areaFor(areas, n.subnet.split("/")[0]), problems: string[] = [];
    const row = { id: n.id, name: n.name, subnet: n.subnet, signIn: n.signIn, dhcp: n.dhcp, nat: n.nat, off: n.off, area: area ? { id: area.id, name: area.name } : null, page: pages.find((p) => p.id === area?.portalId)?.name ?? "The hotel’s page" };
    if (!n.signIn || n.off) return { ...row, ways: [], plans: [], codes: 0, problems };
    const ways: Way[] = area ? area.methods : (["terms", "room", "code"] as const).filter((m) => settings[m === "terms" ? "methodTerms" : m === "room" ? "methodRoom" : "methodCode"]);
    const free = area?.freePlanId ? on(area.freePlanId) : plans.find((p) => p.isFreePlan && p.active), rooms = (area ? area.roomPlanIds : [settings.roomPlanId]).flatMap((id) => on(id) ?? []);
    const here = live.filter((c) => acceptsCode(area,c.areaIds)), only = area ? live.filter((c) => c.areaIds.length === 1 && c.areaIds[0] === area.id).length : 0;
    if (!n.internet) problems.push("Guests can sign in, but this network has no internet.");
    const forFree = ways.includes("terms") || ways.includes("sms");
    if (forFree && !free) problems.push("Free sign-in has no plan that is on.");
    if (ways.includes("sms") && !texts) problems.push("Text messages are switched off or not set up.");
    if (ways.includes("room") && !rooms.length) problems.push("Room sign-in has no plan that is on.");
    if (only && !ways.includes("code")) problems.push(codesOnly(only, "here") + ", but codes are switched off.");
    const offered = [...(forFree && free ? [free] : []), ...(ways.includes("room") ? rooms : [])];
    return { ...row, ways: area?.brand ? ["brand"] : ways, plans: [...new Set(offered.map((p) => p.name))], codes: ways.includes("code") ? here.length : 0, problems };
  });
  const lost = live.filter((c) => c.areaIds.length && !c.areaIds.some((a) => known.has(a))).length, dead = promos.filter((p) => p.areaIds.length && !p.areaIds.some((a) => known.has(a)));
  return {
    networks: rows,
    problems: [
      ...areas.filter((a) => a.bindings.some((b) => b.network && !networks.some((n) => n.id === b.network))).map((a) => `${a.name} is on a network that no longer exists.`),
      ...(lost ? [`${codesOnly(lost, "in an area that no longer exists")}. Revoke ${them(lost)} and make ${lost === 1 ? "another" : "new ones"}.`] : []),
      ...dead.map((p) => `Promotion ${p.code} only works in an area that no longer exists.`),
    ],
  };
}

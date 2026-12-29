import type { FastifyInstance } from "fastify";
import { gatewayRequest } from "./network-config-client.js";
import { randomBytes } from "node:crypto";
import type { Area, Binding } from "./areas.js";
import type { PortalDesign } from "./wifi-schema.js";
import type { WifiStore } from "./wifi-store.js";
import { DEFAULT_PORTAL_SETTINGS, type PortalSettings } from "./wifi.js";

type Pool = { start: string; end: string; lease: number };
type Net = { subnet?: string; name?: string; internet?: boolean; pool?: Pool; signIn?: boolean; dhcp?: boolean; nat?: boolean; off?: boolean; preAuthSites?: string[] };
type Port = Net & { role: string; interfaceName: string; tags?: (Net & { id: number; service?: string })[] };
export type GuestNetwork = { id: string; name: string; subnet: string; internet: boolean; pool: Pool | null; signIn: boolean; dhcp: boolean; nat: boolean; off: boolean; preAuthSites: string[] };

/** Every guest network the gateway has, on a port of its own or on a VLAN. */
export function guestNetworksOf(ports: Port[]): GuestNetwork[] {
  const entry = (id: string, fallback: string, n: Net) =>
    n.subnet ? [{ id, name: n.name ?? fallback, subnet: n.subnet, internet: !!n.internet, pool: n.pool ? { start: n.pool.start, end: n.pool.end, lease: n.pool.lease } : null,
      signIn: n.signIn !== false, dhcp: n.dhcp !== false, nat: n.nat !== false, off: !!n.off, preAuthSites: n.preAuthSites ?? [] }] : [];
  return ports.flatMap((p) =>
    p.role === "HOTSPOT"
      ? entry(p.interfaceName, "Guest Wi-Fi", p)
      : (p.tags ?? []).filter((t) => t.service === "GUEST").flatMap((t) => entry("vlan" + t.id, "Guest VLAN " + t.id, t)),
  );
}
export const portsOf = (body: unknown) => (body as { config?: { ports?: Port[] } } | null)?.config?.ports;

export async function readGuestNetworks(socketPath: string): Promise<GuestNetwork[]> {
  const ports = portsOf((await gatewayRequest(socketPath)).body);
  if (!ports) throw Error("The gateway returned no networks");
  return guestNetworksOf(ports);
}

/** An area's networks follow the gateway's addresses. One that is gone keeps its last range, so nothing is lost. */
export function rebind(areas: Area[], networks: GuestNetwork[]): { id: string; bindings: Binding[] }[] {
  const real = (b: Binding) => networks.find((n) => n.id === b.network);
  const taken = new Set(areas.flatMap((a) => a.bindings).flatMap((b) => real(b)?.subnet ?? []));
  return areas.map((a) => ({
    id: a.id,
    // Two areas for one range can't be told apart. The one bound to a real network stays.
    bindings: a.bindings.map((b) => ({ ...b, subnet: real(b)?.subnet ?? b.subnet })).filter((b) => real(b) || !taken.has(b.subnet)),
  }));
}

/** Runs after every gateway answer, so it also catches a trial change that undid itself. */
export async function followNetworks(app: FastifyInstance, body: unknown): Promise<void> {
  const ports = portsOf(body);
  if (!ports || !app.wifi) return;
  const areas = await app.wifi.areas();
  if (!areas.some((a) => a.bindings.some((b) => b.network))) return;
  const changes = rebind(areas, guestNetworksOf(ports)).filter((next, i) =>
    JSON.stringify(next.bindings) !== JSON.stringify(areas[i].bindings));
  // A concurrent edit wins. The next gateway read will reconcile the latest bindings.
  if (changes.length) await app.wifi.commitBindings(areas, changes);
}

type OldDesign = Binding & { access?: "terms" | "room" | "code"; networkName: string } & PortalDesign;
/** Before areas, a network could have a page of its own inside the hotel page's settings. Moves those over once. */
export async function adoptDesigns(store: WifiStore): Promise<void> {
  const settings = { ...DEFAULT_PORTAL_SETTINGS, ...(await store.getPortalSettings()) } as PortalSettings & { networkDesigns?: OldDesign[] };
  const old = settings.networkDesigns ?? [];
  if (!old.length) return;
  const names = new Set([...(await store.areas()), ...(await store.portals())].map((v) => v.name)), done = (await store.areas()).flatMap((a) => a.bindings.map((b) => b.subnet));
  for (const { network, subnet, access, ...design } of old) {
    if (done.includes(subnet)) continue; // stopped half way last time
    let name = design.networkName;
    for (let i = 2; names.has(name); i++) name = design.networkName + " " + i;
    names.add(name);
    const methods = (["terms", "room", "code"] as const).filter((m) => (access ? m === access : m === "terms" ? settings.methodTerms : m === "room" ? settings.methodRoom : settings.methodCode));
    const page = await store.createPortal({ name, design });
    await store.createArea({ name, kind: "OTHER", bindings: [network ? { network, subnet } : { subnet }], portalId: page.id, methods, freePlanId: null, roomPlanIds: settings.roomPlanId ? [settings.roomPlanId] : [], vip: [], rememberDays: 0, landingUrl: null, stayOnPage: false, brand: null, password: null, secret: randomBytes(32).toString("hex") });
  }
  await store.savePortalSettings({ networkDesigns: undefined } as object);
}

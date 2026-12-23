import type { FastifyInstance } from "fastify";
import { gatewayRequest } from "./network-config-client.js";
import type { PortalSettings } from "./wifi.js";

type Pool = { start: string; end: string; lease: number };
type Net = { subnet?: string; name?: string; internet?: boolean; pool?: Pool };
type Port = Net & { role: string; interfaceName: string; tags?: (Net & { id: number; service?: string })[] };
export type GuestNetwork = { id: string; name: string; subnet: string; internet: boolean; pool: Pool | null };
type Designs = NonNullable<PortalSettings["networkDesigns"]>;

/** Every guest network the gateway has, on a port of its own or on a VLAN. */
export function guestNetworksOf(ports: Port[]): GuestNetwork[] {
  const entry = (id: string, fallback: string, n: Net) =>
    n.subnet ? [{ id, name: n.name ?? fallback, subnet: n.subnet, internet: !!n.internet, pool: n.pool ? { start: n.pool.start, end: n.pool.end, lease: n.pool.lease } : null }] : [];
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

/** Pages follow their network's current addresses. One whose network is gone keeps its design for later. */
export function rebind(designs: Designs, networks: GuestNetwork[]): Designs {
  const bound = designs.map((d) => ({ ...d, subnet: networks.find((n) => n.id === d.network)?.subnet ?? d.subnet }));
  const taken = new Set(bound.filter((d) => networks.some((n) => n.id === d.network)).map((d) => d.subnet));
  // Two pages for one subnet can't be told apart. The one bound to a real network stays.
  return bound.filter((d) => networks.some((n) => n.id === d.network) || !taken.has(d.subnet));
}

/** Runs after every gateway answer, so it also catches a trial change that undid itself. */
export async function followNetworks(app: FastifyInstance, body: unknown): Promise<void> {
  const ports = portsOf(body);
  if (!ports || !app.wifi) return;
  const { networkDesigns } = await app.wifi.getPortalSettings();
  if (!networkDesigns?.some((d) => d.network)) return;
  const next = rebind(networkDesigns, guestNetworksOf(ports));
  if (JSON.stringify(next) !== JSON.stringify(networkDesigns)) await app.wifi.savePortalSettings({ networkDesigns: next });
}

import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import type { PortConfig, PortsConfig } from "./types.js";

export type JoinedPort = { portId: string; state: "working" | "waiting" | "not-joined" | "no-link" };

/** A shared port whose networks also have sockets of their own, so all of them meet on a switch inside this device. */
export const bridged = (p: PortConfig) => p.native !== undefined || !!p.tags?.some((t) => t.ports?.length);
/** The cable, or the one link made of several. */
export const cable = (p: PortConfig) => (p.bond ? "lag" + p.portId.slice(4) : p.interfaceName);
/** The device a trunk's VLANs sit on. Never "br-…": the firewall takes those for Docker's. */
export const trunkDevice = (p: PortConfig) => (bridged(p) ? "sw" + p.portId.slice(4) : cable(p));
const made = (p: PortConfig) => [...(bridged(p) ? [trunkDevice(p)] : []), ...(p.bond ? [cable(p)] : [])];
/** What a trunk's links are made of. networkd leaves a socket on its old VLAN, so a switch is always made again. */
export const layout = (p: PortConfig) => ({ bond: p.bond, ...(bridged(p) ? { native: p.native, sockets: p.tags!.map((t) => [t.id, t.ports ?? []]) } : {}) });

/** VLANs whose link moves, and joined links that change or go. systemd-networkd keeps the old ones until they are deleted. */
export function staleLinks(old: PortsConfig, next: PortsConfig): string[] {
  const trunks = (c: PortsConfig) => c.ports.filter((p) => p.role === "VLAN_TRUNK");
  const same = (p: PortConfig) => trunks(next).some((n) => trunkDevice(n) === trunkDevice(p) && isDeepStrictEqual(layout(n), layout(p)));
  const vlans = trunks(old).flatMap((p) => p.vlanIds.filter((id) => !same(p) || !trunks(next).some((n) => trunkDevice(n) === trunkDevice(p) && n.vlanIds.includes(id))));
  return [...vlans.map((id) => "vlan" + id), ...trunks(old).filter((p) => !same(p)).flatMap(made)];
}

/**
 * Ports that need a second start so networkd puts a moved VLAN back on them. Never an internet line: networkd 252 loses
 * the address of a line it starts twice in a row, when the provider answers before the old address is gone.
 */
export const rebuild = (old: PortsConfig, next: PortsConfig): string[] =>
  staleLinks(old, next).length ? next.ports.filter((p) => p.role === "VLAN_TRUNK").map(trunkDevice) : [];

/** /proc/net/bonding/lagN. With LACP a port counts only once the switch has joined it to the same link. */
export function readBond(text: string): JoinedPort[] {
  const [head, ...ports] = text.split("Slave Interface: ");
  const field = (part: string, name: string) => new RegExp(`^\\s*${name}: (.+)$`, "m").exec(part)?.[1].trim();
  const lacp = head.includes("802.3ad"), group = field(head, "Aggregator ID"), first = field(head, "Currently Active Slave");
  const answered = !["00:00:00:00:00:00", undefined].includes(field(head, "Partner Mac Address"));
  return ports.map((part) => {
    const portId = part.split("\n")[0].trim();
    if (field(part, "MII Status") !== "up") return { portId, state: "no-link" };
    if (lacp) return { portId, state: answered && field(part, "Aggregator ID") === group ? "working" : "not-joined" };
    return { portId, state: portId === first ? "working" : "waiting" };
  });
}

/** Null when the link can't be read, which is not the same as healthy. */
export const joinedLinks = (config: PortsConfig) =>
  Promise.all(config.ports.filter((p) => p.bond).map(async (p) => {
    const ports = await readFile("/proc/net/bonding/" + cable(p), "utf8").then(readBond, () => []);
    return { portId: p.portId, mode: p.bond!.mode, ports: ports.length ? ports.sort((a, b) => a.portId.localeCompare(b.portId)) : null };
  }));

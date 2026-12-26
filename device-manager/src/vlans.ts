import type { Snmp } from "./snmp.js";

/** Which networks (VLANs) each socket of a switch carries, from the standard table that most makers offer. */
const Q = "1.3.6.1.2.1.17.7.1.4.";
export const SET = Q + "3.1.2.", FORBIDDEN = Q + "3.1.3.", UNTAGGED = Q + "3.1.4.";
export interface GatewayNetwork { vlan: number; name: string; guest: boolean }
/** Sockets are counted from the left of the first byte. */
export const holds = (list: Buffer, port: number) => !!((list[(port - 1) >> 3] ?? 0) & (0x80 >> ((port - 1) & 7)));
export function withPort(list: Buffer, port: number, on: boolean): Buffer {
  const at = (port - 1) >> 3, bit = 0x80 >> ((port - 1) & 7), next = Buffer.concat([list, Buffer.alloc(Math.max(0, at + 1 - list.length))]);
  next[at] = on ? next[at] | bit : next[at] & ~bit;
  return next;
}
/** By VLAN, the interfaces that carry it, tagged or not. Null when the switch doesn't say, which is not the same as none. */
export async function readVlans(s: Snmp, bridge: Map<number, number>): Promise<Map<number, Set<number>> | null> {
  let table = await s.walk(Q + "2.1.4");
  if (!table.size) table = await s.walk(Q + "3.1.2");
  const found = new Map<number, Set<number>>();
  for (const [index, list] of table) if (Buffer.isBuffer(list)) found.set(Number(index.split(".").pop()), new Set([...bridge].filter(([port]) => holds(list, port)).map(([, i]) => i)));
  return found.size && bridge.size ? found : null;
}

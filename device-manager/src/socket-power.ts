import { SnmpRefused, type Snmp } from "./snmp.js";

/** The standard list of powered sockets (RFC 3621): whether each may give power, and whether it does. */
const PSE = "1.3.6.1.2.1.105.1.1.1.", OPER = "1.3.6.1.2.1.2.2.1.8", ON = 1, OFF = 2, GIVES_POWER = 3, SECONDS = 5;
export class PowerError extends Error {}
/** The power went, and could not be put back. */
export class StillOff extends PowerError {}

const numbers = (name: string) => (name.match(/\d+/g) ?? []).map(Number);
/**
 * Which entry of the power list belongs to a socket. The standard doesn't say, so it comes from the socket's name:
 * unit first, socket last. Null when more than one answer is possible.
 */
export function powerOf(name: string, sockets: string[], list: string[]): string | null {
  const own = numbers(name), units = [...new Set(list.map((at) => at.split(".")[0]))];
  if (!own.length) return null;
  const unit = units.length === 1 ? units[0] : own.length > 1 ? String(own[0]) : null, at = `${unit}.${own.at(-1)}`;
  if (!unit || !list.includes(at)) return null;
  // The first module carries the powered sockets. An uplink module counts from one again.
  const first = sockets.map((s) => ({ s, n: numbers(s) })).filter(({ n }) => n.length && n.at(-1) === own.at(-1) && (units.length === 1 ? true : n[0] === own[0]))
    .sort((a, b) => a.n.length - b.n.length || a.n.map((v, i) => v - b.n[i]).find(Boolean) || 0)[0];
  return first?.s === name ? at : null;
}

export async function findPower(s: Snmp, name: string, sockets: string[]): Promise<string> {
  const may = await s.walk(PSE + "3"), does = await s.walk(PSE + "6"), at = powerOf(name, sockets, [...may.keys()]);
  if (!at) throw new PowerError("The switch doesn’t say which power belongs to this socket.");
  if (Number(may.get(at)) !== ON || Number(does.get(at)) !== GIVES_POWER) throw new PowerError("It doesn’t get its power from the socket. Restart it at its own power supply.");
  return at;
}

export async function powerOn(s: Snmp, at: string, wait: (ms: number) => Promise<unknown>, tries = 5) {
  for (let i = 1; ; i++) {
    try { await s.set(PSE + "3." + at, ON); if (Number((await s.get([PSE + "3." + at]))[0]) === ON) return; } catch (error) { if (i >= tries) throw error; }
    if (i >= tries) throw new Error("The switch kept the power off.");
    await wait(1000);
  }
}

/** Off for five seconds and on again, whatever happens in between. False when the socket kept its link, so another one lost its power. */
export async function cycle(s: Snmp, at: string, port: number, wasUp: boolean, wait: (ms: number) => Promise<unknown>): Promise<boolean> {
  let dark = !wasUp, failed: unknown;
  try {
    await s.set(PSE + "3." + at, OFF);
    for (let i = 0; i < SECONDS; i++) { await wait(1000); dark ||= Number((await s.walk(OPER)).get(String(port))) !== 1; }
  } catch (error) { failed = error; }
  // A refusal changed nothing. Silence may have.
  if (failed instanceof SnmpRefused) throw new PowerError("The switch refused, because its SNMP user may only read. Let that user write pethPsePortAdminEnable, and nothing else.");
  try { await powerOn(s, at, wait); } catch { throw new StillOff("The power is still off. It is tried again every minute. If that doesn’t help, switch the socket’s power on at the switch."); }
  if (failed) throw new PowerError("The switch stopped answering, so it isn’t known whether the restart worked.");
  return dark;
}

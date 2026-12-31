import type { ServiceZone } from "./workload-plan";

export type Forward = { bind: string; host: number; target: number; protocol: "tcp" | "udp" };
/** One approved container, as the appliance reports it. */
export type Workload = {
  name: string; image: string; state: string; health: string; memory: number; cpu: number; persistent: boolean;
  /** "console" when the network is chosen here, otherwise what its profile says. */
  network: string; vlan: number | null; address: string | null; problem: "choose" | "gone" | "changed" | null;
  /** Set when its network comes from its profile. */
  ip?: string; forwards?: Forward[]; serviceZone?: ServiceZone | null;
  /** Made on this page, so it can be removed here too. */
  managed?: boolean;
};
export const isOn = (w: Workload) => ["running", "restarting"].includes(w.state);
export const chosenHere = (w: Workload) => w.network === "console";

export function statusOf(w: Workload): [string, string] {
  if (w.state === "blocked") return ["status-offline", "Not the approved container"];
  if (w.problem === "choose") return ["", "Choose a network"];
  if (w.problem === "gone") return ["status-offline", "Its network was removed"];
  if (w.problem === "changed") return ["status-degraded", "Its network has other addresses now"];
  if (w.state === "restarting") return ["status-degraded", "Keeps restarting"];
  if (w.state === "running") return w.health === "unhealthy" ? ["status-degraded", "Running, but not healthy"] : w.health === "starting" ? ["status-online", "Starting"] : ["status-online", "Running"];
  return ["approved", "created", "exited"].includes(w.state) ? ["", "Off"] : ["status-offline", "Stopped by a fault"];
}

export type Step = { method: "PUT" | "POST"; path: string; body?: { vlan: number; address: string | null } };
/** What to ask the appliance for, in order. A running container that moves is started again by the appliance itself. */
export function steps(w: Workload, want: { on: boolean; vlan?: number; address: string }): Step[] {
  const path = "/" + w.name + "/", list: Step[] = [], address = want.address.trim();
  if (isOn(w) && !want.on) list.push({ method: "POST", path: path + "stop" });
  const typed = address && address !== w.address ? address : null;
  if (chosenHere(w) && want.vlan && (want.vlan !== w.vlan || typed || w.problem)) list.push({ method: "PUT", path: path + "network", body: { vlan: want.vlan, address: typed } });
  if (want.on && !isOn(w)) list.push({ method: "POST", path: path + (w.state === "approved" ? "deploy" : "start") });
  return list;
}

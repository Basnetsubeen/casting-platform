import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Network } from "./networks.js";
import type { Policy } from "./policy.js";

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** More than this and the fault is more likely ours than theirs: the rest is reported, not held. */
const PER_HOUR = 10, SAME_CAUSE = 3;
/** How long a visitor from the internet stays out, longer each time it returns. */
const BANS = [HOUR, 6 * HOUR, DAY, 7 * DAY, 30 * DAY], MAX_BANS = 5_000;
const MAX_WAITING = 500, MAX_ADMITTED = 20_000, MAX_LOG = 300;

export type Signal = "malware" | "decoy" | "impostor" | "incident" | "system" | "staff";
export type Decision = "release" | "trust" | "keep";
/** A device that is cut off. Without `until` only a person can let it back in. */
export interface Hold {
  mac: string; ip: string | null; until: number | null; by: "staff" | "automatic"; reason: string; at: number; network: string | null; signal: Signal; cause: string;
  /** Someone looked and chose to leave it cut off. */
  kept?: { at: number; by: string; note: string };
}
const scope = z.object({
  id: z.uuid(), network: z.string().regex(/^[a-z0-9]{1,15}$/), subnet: z.string(), role: z.string(),
  mac: z.string().regex(/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/), at: z.number(),
});
export const admission = scope.extend({ until: z.number().nullable(), by: z.string() });
export const newcomer = scope.extend({ ip: z.union([z.ipv4(), z.ipv6()]).nullable(), last: z.number() });
export type Admission = z.infer<typeof admission>;
export type Newcomer = z.infer<typeof newcomer>;
export const matches = (grant: Pick<Admission,"network"|"subnet"|"role">, n: Network) =>
  n.id === grant.network && n.subnet === grant.subnet && n.role === grant.role;
const binding = (n: Network, mac: string, at: number) =>
  ({ id: randomUUID(), network: n.id, role: n.role, subnet: n.subnet, mac, at });
export interface Ban { ip: string; until: number; times: number; at: number; reason: string }
export interface Decided { at: number; by: string; decision: Decision | "temporary" | "revoke" | "lapsed" | "admit" | "refuse" | "contain" | "expired"; mac: string; reason: string; network: string | null; note: string; held: number }

/** Networks where a device may be cut off or made to wait. Never the one kept for managing the gateway. */
export const holdable = (n: Network) => n.role !== "MGMT";
/** Guests come and go all day, so their network never waits for approval. */
export const approvable = (n: Network) => holdable(n) && n.role !== "HOTSPOT";

export interface HoldState { automatic?: { at:number; cause:string }[]; isolated: Hold[]; admitted: Admission[]; waiting: Newcomer[]; banned: Ban[]; cleared: Record<string, number>; decided: Decided[] }

/** Who is cut off, who waits at the door, and what people decided. Changes the state it is given and touches nothing else. */
export class Holds {
  /** Set when a limit stopped an automatic hold, so staff can see the platform stepped back. */
  paused: { at: number; reason: string } | null = null;
  constructor(private readonly state: () => HoldState, private readonly now: () => number) {}

  held = (mac: string) => this.state().isolated.some((d) => d.mac === mac);
  /** Cuts a device off by itself. False when the hotel didn't ask for that, or a limit says to only report it. */
  hold(policy: Policy, network: Network | undefined, d: { mac: string; ip: string | null; reason: string; signal: Signal; cause: string }): boolean {
    const now = this.now(), state = this.state();
    if (!policy.autoIsolate || !network || !holdable(network) || policy.respond.never.includes(d.mac) || this.held(d.mac)) return false;
    // Persist the circuit breaker, including releases. A service restart
    // during an incident must not grant a second isolation budget.
    state.automatic = (state.automatic ?? state.isolated.filter(d => d.by === "automatic")
      .map(({ at, cause }) => ({ at, cause }))).filter(a => now - a.at < DAY);
    if (state.automatic.filter((a) => now - a.at < HOUR).length >= PER_HOUR || state.automatic.filter((a) => a.cause === d.cause).length >= SAME_CAUSE) {
      this.paused = { at: now, reason: d.reason };
      return false;
    }
    state.automatic.push({ at: now, cause: d.cause });
    const review = policy.respond[network.role === "HOTSPOT" ? "guests" : "hotel"] === "review";
    this.log({ by:"Aurora", decision:"contain", mac:d.mac, reason:d.reason, network:network.id,
      note:review ? "Awaiting staff review" : "One hour", held:0 });
    state.isolated.push({ ...d, by: "automatic", at: now, network: network.id, until: review ? null : now + HOUR });
    return true;
  }
  expire() {
    const now = this.now(), state = this.state(), before = state.isolated.length;
    for (const d of state.isolated) {
      if (d.until === null || d.until > now) continue;
      this.log({by:"Aurora", decision:"expired", mac:d.mac, reason:d.reason, network:d.network, note:"Timer elapsed", held:d.until-d.at});
      state.cleared[d.mac] = d.until;
    }
    state.isolated = state.isolated.filter((d) => d.until === null || d.until > now);
    if (this.paused && now - this.paused.at > DAY) this.paused = null;
    const beforeAccess = state.admitted.length, waiting = state.waiting.length;
    state.waiting = state.waiting.filter((w) => now - w.last < DAY);
    state.admitted = state.admitted.filter(d => {
      if (d.until === null || (now >= d.at && now < d.until)) return true;
      this.removed(d, "lapsed", "Aurora", "Temporary access ended");
      return false;
    });
    // A ban that ran out is remembered for a while, so the next one is longer.
    state.banned = state.banned.filter((b) => now - b.until < 30 * DAY);
    for (const [mac, at] of Object.entries(state.cleared)) if (now - at > 7 * DAY) delete state.cleared[mac];
    return before !== state.isolated.length || beforeAccess !== state.admitted.length || waiting !== state.waiting.length;
  }
  /** A person's answer about a held device. */
  decide(mac: string, decision: Decision, by: string, note: string) {
    const now = this.now(), state = this.state(), d = state.isolated.find((h) => h.mac === mac);
    if (!d) return false;
    this.log({ by, decision, mac, reason: d.reason, network: d.network, note, held: now - d.at });
    if (decision === "keep") { d.until = null; d.kept = { at: now, by, note }; return true; }
    state.isolated = state.isolated.filter((h) => h.mac !== mac);
    // What happened before was looked at. Only something new may cut it off again.
    state.cleared[mac] = now;
    return true;
  }
  /** Never recycle a decision when a port changes role, subnet or policy. */
  reconcile(doors: Network[]) {
    const state = this.state(), size = state.admitted.length + state.waiting.length;
    state.waiting = state.waiting.filter(w => doors.some(n => matches(w, n)));
    state.admitted = state.admitted.filter(d => {
      if (doors.some(n => matches(d, n))) return true;
      this.removed(d, "revoke", "Aurora", "Network or approval policy changed");
      return false;
    });
    return size !== state.admitted.length + state.waiting.length;
  }
  private removed(d: Admission, decision: "lapsed" | "revoke", by: string, note: string) {
    this.log({ decision, by, note, network:d.network, mac:d.mac, reason:"Network access", held:Math.max(0, this.now()-d.at) });
  }
  revoke(id: string, by: string) {
    const state = this.state(), d = state.admitted.find(g => g.id === id);
    if (!d) return false;
    state.admitted = state.admitted.filter(g => g.id !== id);
    this.removed(d, "revoke", by, "Approval withdrawn");
    return true;
  }
  /** The request ID binds a review to one observation, even if the MAC reappears later. */
  answer(mac: string, id: string, decision: "admit" | "temporary" | "refuse", by: string, note: string) {
    const now = this.now(), state = this.state(), w = state.waiting.find(x => x.id === id && x.mac === mac);
    if (!w || this.held(mac) || now - w.last >= DAY) return false;
    if (decision !== "refuse") {
      if (state.admitted.length >= MAX_ADMITTED) return false;
      state.admitted.push({ id: randomUUID(), network:w.network, role:w.role, subnet:w.subnet, mac, by, at:now,
        until: decision === "temporary" ? now + HOUR : null });
      state.waiting = state.waiting.filter(x => x.id !== id);
    } else {
      state.waiting = state.waiting.filter(x => x.mac !== mac);
      state.isolated.push({ mac, ip:w.ip, until:null, by:"staff", reason:"Not allowed on this network", at:now, network:w.network,
        signal:"staff", cause:"staff", kept:{ at:now, by, note } });
    }
    this.log({ by, decision, mac, reason:"New device", network:w.network, note, held:now - w.at });
    return true;
  }
  /** Preserve existing neighbours only on the interface where they were seen. */
  seed(seen: { net: Network; mac: string }[]) {
    const state = this.state(), now = this.now();
    const known = new Set(state.admitted.map(g => g.network + "/" + g.mac));
    const additions: Admission[] = [];
    for (const {net,mac} of seen) {
      const key = net.id + "/" + mac;
      if (known.has(key) || this.held(mac)) continue;
      known.add(key);
      additions.push({ ...binding(net,mac,now), by:"Existing device", until:null });
    }
    if (known.size > MAX_ADMITTED) return false;
    state.admitted.push(...additions);
    return true;
  }
  knocked(seen: { mac: string; net: Network; ip: string | null }[]) {
    const now = this.now(), state = this.state();
    const allowed = new Set(state.admitted.filter(g => g.until === null || g.until > now).map(g => g.network + "/" + g.mac));
    for (const {mac,net,ip} of seen) {
      if (allowed.has(net.id + "/" + mac) || this.held(mac)) continue;
      const w = state.waiting.find(x => x.mac === mac && matches(x, net));
      if (w) Object.assign(w, { last: now, ip: ip ?? w.ip });
      else if (state.waiting.length < MAX_WAITING) state.waiting.push({ ...binding(net,mac,now), ip, last:now });
    }
  }
  /** Keeps a visitor from the internet out. Null when it already is. */
  ban(ip: string, reason: string): Ban | null {
    const now = this.now(), state = this.state(), old = state.banned.find((b) => b.ip === ip);
    if (old && old.until > now) return null;
    const times = (old?.times ?? 0) + 1, ban = { ip, times, at: now, reason, until: now + BANS[Math.min(times, BANS.length) - 1] };
    state.banned = [ban, ...state.banned.filter((b) => b.ip !== ip)].slice(0, MAX_BANS);
    return ban;
  }
  unban(ip: string) {
    const state = this.state(), found = state.banned.some((b) => b.ip === ip);
    state.banned = state.banned.filter((b) => b.ip !== ip);
    return found;
  }
  private log(d: Omit<Decided, "at">) { const state = this.state(); state.decided = [{ at: this.now(), ...d }, ...state.decided].slice(0, MAX_LOG); }
}

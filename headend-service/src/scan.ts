import type { Tuning } from "./config.js";
import type { Mux, Other } from "./tables.js";

/** TV bands by country group: every channel a rooftop aerial could receive. */
export const PLANS = {
  "europe": { label: "Europe, UHF 21 to 48", bandwidth: 8 as const, from: [[474_000, 690_000]] },
  "australia": { label: "Australia, VHF 6 to 12 and UHF 28 to 51", bandwidth: 7 as const, from: [[177_500, 226_500], [529_500, 690_500]] },
  "new-zealand": { label: "New Zealand, UHF 27 to 48", bandwidth: 8 as const, from: [[522_000, 690_000]] },
};
export type Plan = keyof typeof PLANS;
export const planned = (plan: Plan, systems: ("DVBT" | "DVBT2")[]) =>
  PLANS[plan].from.flatMap(([a, b]) => { const out: number[] = []; for (let f = a; f <= b; f += PLANS[plan].bandwidth * 1000) out.push(f); return out; })
    .flatMap((frequency) => systems.map((system) => ({ system, frequency, bandwidth: PLANS[plan].bandwidth })));

export type ScanState = {
  running: boolean; tuner: { adapter: number; frontend: number }; done: number; total: number;
  found: { tuning: Tuning; mux: Mux }[]; startedAt: string; stopped: boolean;
};

const place = (t: { system: string; frequency: number; polarisation?: string }) => `${/S/.test(t.system.slice(3)) ? t.polarisation : ""}${Math.round(t.frequency / 2000)}`;

/** Tries each frequency in turn on one free tuner. With `follow`, it also tries the ones the network itself lists. */
export async function scan(state: ScanState, list: Tuning[], follow: boolean, look: (t: Tuning) => Promise<Mux | null>): Promise<void> {
  const queue = [...list];
  const locked = new Set<string>(), queued = new Set(list.map((t) => t.system + place(t)));
  state.total = queue.length;
  for (let t; !state.stopped && (t = queue.shift()); state.done++) {
    // Found with one system, so the other can't be there.
    if (locked.has(place(t))) continue;
    const mux = await look(t);
    if (!mux || state.stopped) continue;
    locked.add(place(t));
    if (mux.services.length) state.found.push({ tuning: t, mux });
    if (follow) for (const o of mux.others) {
      const next = merge(t, o), key = next.system + place(next);
      if (!sameCable(t, o) || queued.has(key) || queued.size >= 300) continue;
      queued.add(key); queue.push(next); state.total++;
    }
  }
  state.running = false;
}
const sameCable = (t: Tuning, o: Other) => t.system.slice(0, 4) === o.system.slice(0, 4);
const merge = (t: Tuning, o: Other): Tuning => ({ ...t, ...o, modulation: "auto", plp: 0 });

import { localDay } from "./local-time";

export type Amount = { name: string; value: number };
/** How often each value comes up. */
export const tally = (list: string[]): Amount[] => [...list.reduce((m, v) => m.set(v, (m.get(v) ?? 0) + 1), new Map<string, number>())].map(([name, value]) => ({ name, value }));
/** How many fall on each day of the reader's calendar, with the quiet days between. */
export function perDay(times: number[]): Amount[] {
  if (!times.length) return [];
  const count = new Map(tally(times.map((t) => localDay(new Date(t)))).map((a) => [a.name, a.value]));
  const day = new Date(times.reduce((a, b) => Math.min(a, b))), last = localDay(new Date(times.reduce((a, b) => Math.max(a, b)))), out: Amount[] = [];
  // Noon, so that a change of the clocks never skips or repeats a day.
  for (day.setHours(12, 0, 0, 0); out.at(-1)?.name !== last; day.setDate(day.getDate() + 1)) { const name = localDay(day); out.push({ name, value: count.get(name) ?? 0 }); }
  return out;
}
/** Average, highest and lowest of the readings there are. */
export function figures(values: (number | null)[]) {
  const v = values.filter((x): x is number => x !== null);
  return v.length ? { average: v.reduce((a, b) => a + b, 0) / v.length, highest: v.reduce((a, b) => Math.max(a, b)), lowest: v.reduce((a, b) => Math.min(a, b)) } : null;
}

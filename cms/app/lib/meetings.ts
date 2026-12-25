/** Mirrors GET /api/meetings in backend/src/meetings.ts. */
export type Meeting = {
  id: string; title: string; place: string; startsAt: string; endsAt: string; openMinutes: number; codeId: string; code: string | null; planId: string; areaIds: string[];
  devices: number; downKbps: number | null; upKbps: number | null; online: number; onScreens: boolean; closed: boolean; clashes: string[]; wantMbps: number; castRooms?: string[];
};
export type Report = { cast?: number; devices: number; signIns: number; peak: number; bytes: number; online: [number, number][] };

/** Eight midnights: the Monday of that week, and the seven after it. */
export function weekOf(at: Date): Date[] {
  const monday = at.getDate() - ((at.getDay() + 6) % 7);
  return Array.from({ length: 8 }, (_, n) => new Date(at.getFullYear(), at.getMonth(), monday + n));
}
/** How far across the week a moment is, from 0 to 100. Counted in days, so a clock change doesn't shift the rest. */
export function across(days: Date[], at: number): number {
  if (at <= +days[0]) return 0;
  const n = days.findIndex((d) => +d > at) - 1;
  return n < 0 ? 100 : ((n + (at - +days[n]) / (+days[n + 1] - +days[n])) / (days.length - 1)) * 100;
}
export type Bar = { meeting: Meeting; left: number; width: number; lane: number };
export type Row = { id: string; name: string; lanes: number; bars: Bar[] };
/** A bar is never narrower than this, or a short event could not show its name. */
const SHORT = 9;
/** One row for each place, with events that would cover each other on lines of their own. A meeting room shows even when it is free. */
export function board(events: Meeting[], areas: { id: string; name: string; kind: string }[], days: Date[]): Row[] {
  const row = (id: string, name: string, mine: Meeting[]): Row => {
    const ends: number[] = [], bars = [...mine].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt)).map((meeting) => {
      const from = across(days, Date.parse(meeting.startsAt)), width = Math.max(SHORT, across(days, Date.parse(meeting.endsAt)) - from), left = Math.min(from, 100 - width);
      const free = ends.findIndex((e) => e <= left), lane = free < 0 ? ends.length : free;
      ends[lane] = left + width;
      return { meeting, lane, left, width };
    });
    return { id, name, lanes: Math.max(1, ends.length), bars };
  };
  const known = new Set(areas.map((a) => a.id)), loose = events.filter((e) => !e.areaIds.some((a) => known.has(a)));
  return [...areas.map((a) => ({ a, mine: events.filter((e) => e.areaIds.includes(a.id)) })).filter(({ a, mine }) => a.kind === "MEETING" || mine.length).map(({ a, mine }) => row(a.id, a.name, mine)),
    ...(loose.length ? [row("", "Every area", loose)] : [])];
}
/** What each device gets when all of them pull at once. Null when nothing is known or the lines are enough. */
export const share = (planMbps: number, wantMbps: number, lineMbps: number | null) => (lineMbps && wantMbps > lineMbps ? (planMbps * lineMbps) / wantMbps : null);

/** The text a phone camera reads to join a network. */
const plain = (s: string) => s.replace(/([\\;,":])/g, "\\$1");
export const joinCode = (network: string, password?: string) => `WIFI:T:${password ? "WPA" : "nopass"};S:${plain(network)};${password ? `P:${plain(password)};` : ""};`;

/** For a date and time field, in this browser's time. */
export const forField = (at: Date) => new Date(+at - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

import type { PrismaClient } from "@prisma/client";

const text = (value: string) => value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
/** The same three minutes after which the dashboard calls a hotel offline. */
const FRESH = 180_000;
const row = { id: true, name: true, region: true, brand: true, received: true, healthScore: true, healthSimulated: true, rooms: true, devices: true, faults: true, tablets: true, overdue: true, requests: true, serviceChecks: true } as const;

/** Every reporting hotel for Prometheus. Hotels only connect outwards, so a collector can't read them itself. */
export function fleetMetrics(db: PrismaClient) {
  let at = 0, last: Promise<string> | null = null;
  async function read(now: number) {
    const [hotels, copies] = await Promise.all([
      db.fleetHotel.findMany({ where: { keyHash: { not: null }, received: { not: null }, healthSimulated: false }, select: row, orderBy: { id: "asc" } }),
      db.fleetCopy.groupBy({ by: ["hotelId"], where: { upload: null }, _max: { taken: true } }),
    ]), taken = new Map(copies.map((c) => [c.hotelId, c._max.taken!]));
    const seen = hotels.map((h) => ({ ...h, fresh: now - +h.received! < FRESH, who: `hotel="${text(h.id)}"` })), out: string[] = [];
    const gauge = (name: string, help: string, lines: string[]) => { if (lines.length) out.push(`# HELP aurora_${name} ${help}`, `# TYPE aurora_${name} gauge`, ...lines.map((l) => `aurora_${name}${l}`)); };
    const live = seen.filter((h) => h.fresh);
    gauge("hotel_info", "Names of each hotel, to join with the other readings.", seen.map((h) => `{${h.who},name="${text(h.name)}",region="${text(h.region)}",brand="${text(h.brand ?? "")}"} 1`));
    gauge("hotel_up", "One when the hotel reported in the last three minutes.", seen.map((h) => `{${h.who}} ${Number(h.fresh)}`));
    gauge("hotel_last_report_timestamp_seconds", "When the hotel last reported.", seen.map((h) => `{${h.who}} ${Math.floor(+h.received! / 1000)}`));
    // An offline hotel's last readings are old news, so they stop instead of looking current.
    gauge("hotel_health_score", "Health from 0 to 100.", live.flatMap((h) => h.healthScore === null ? [] : [`{${h.who}} ${h.healthScore}`]));
    for (const [key, help] of [["rooms", "Rooms."], ["devices", "Managed devices."], ["faults", "Managed devices with a fault."], ["tablets", "Room iPads."], ["overdue", "Room iPads that stopped checking in."], ["requests", "Guest requests still open."]] as const)
      gauge("hotel_" + key, help, live.map((h) => `{${h.who}} ${h[key]}`));
    gauge("hotel_service_problem", "One for each service that is down, degraded or not checked.", live.flatMap((h) => h.serviceChecks.flatMap((s) => { const [service, state] = s.split(":"); return state === "up" ? [] : [`{${h.who},service="${text(service)}",state="${text(state)}"} 1`]; })));
    gauge("hotel_newest_copy_timestamp_seconds", "When the newest backup outside the hotel was made.", seen.flatMap((h) => taken.has(h.id) ? [`{${h.who}} ${Math.floor(+taken.get(h.id)! / 1000)}`] : []));
    return out.join("\n") + "\n";
  }
  return {
    /** Two collectors asking together cost one reading. */
    metrics(now: number) {
      if (!last || now - at >= 10_000 || now < at) { at = now; last = read(now); last.catch(() => { last = null; }); }
      return last;
    },
  };
}

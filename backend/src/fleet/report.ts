import { hotelId } from "./access.js";
import { casting } from "./casting.js";
import { usage } from "./trends.js";
import { uptime } from "./uptime.js";
import { hourly } from "./history.js";
import { images } from "./image-report.js";
import { journeyReport } from "./journeys.js";
import { security } from "../alerts/security.js";
import { directory } from "./directory.js";
import { quality } from "../alerts/quality.js";
import { causes } from "./causes.js";
import { gateway } from "./gateway.js";
import { place } from "./place.js";
import { signals } from "../alerts/signals.js";
import { classifyRecovery, recovery } from "./recovery.js";
import { configuration } from "./commands.js";
import { z } from "zod";

export { hotelId };
const room = z.string().min(1).max(128);
const stamp = z.string().datetime().nullable();
const detail = z.string().min(1).max(80).regex(/^[^\u0000-\u001f\u007f]*$/).optional();
const count = z.number().int().min(0).max(100000);
const device = z
  .object({
    id: z.guid(),
    room: room.nullable(),
    kind: z.enum(["tv", "cast-dongle", "stb"]),
    platform: z.enum(["chromecast", "android-tv", "samsung-tizen", "lg-webos", "philips", "generic"]),
    status: z.enum(["online", "degraded", "offline", "unknown"]),
    checked: stamp,
    seen: stamp,
    brand: detail,
    model: detail,
    firmware: detail,
  })
  .strict();
const control = z
  .object({
    room,
    kind: z.enum(["light", "shade", "climate", "media"]),
    label: z.enum([
      "Left pendant",
      "Right pendant",
      "Cove",
      "Ceiling",
      "Night",
      "Bath",
      "Curtain",
      "Sheer",
      "Climate",
      "TV",
    ]),
    status: z.enum(["online", "unavailable", "unknown"]),
    checked: stamp,
  })
  .strict();
export type Observation = z.infer<typeof control>;
const alert = z
  .object({
    kind: z.string().max(40),
    severity: z.enum(["critical", "warning"]),
    title: z.string().max(200),
    since: z.string().datetime(),
    acknowledged: z.boolean(),
  })
  .strict();
export const report = z
  .object({
    version: z.literal(1),
    directory: directory.optional(),
    security: security.optional(),
    gateway: gateway.optional(),
    quality: quality.optional(),
    casting: casting.optional(),
    usage: usage.optional(),
    uptime: uptime.optional(),
    causes: causes.optional(),
    place: place.optional(),
    images: images.nullable().optional(),
    journeys: journeyReport.optional(),
    history: hourly.optional(),
    signals: signals.optional(),
    recovery: recovery.optional(),
    configuration: configuration.optional(),
    alerts: z.array(alert).max(200).optional(),
    captured: z.string().datetime(),
    rooms: z
      .array(
        z
          .object({
            number: room,
            active: z.boolean(),
            tablet: stamp,
            requests: z.number().int().min(0).max(10000),
          })
          .strict(),
      )
      .max(5000),
    devices: z.array(device).max(15000).nullable(),
    controls: z.array(control).max(35000),
    // Devices staff entered that have not arrived, and devices that arrived without being entered.
    setup: z.object({ expected: count, waiting: count }).strict().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const unique = (keys: string[]) => new Set(keys).size === keys.length;
    if (
      !unique(data.rooms.map((r) => r.number)) ||
      !unique((data.devices ?? []).map((d) => d.id)) ||
      !unique(data.controls.map((c) => JSON.stringify([c.room, c.kind, c.label])))
    ) {
      ctx.addIssue({ code: "custom", message: "Duplicate inventory entry" });
    }
    if(data.history){
      const j=data.journeys;
      const end=j && Math.floor(j.at/3600000)*3600000;
      if(!j || !end || data.history.rows.some(r=>(r.hour!==end && r.hour!==end-3600000) || !j.paths.some(p=>p.id===r.service)))
        ctx.addIssue({code:"custom",message:"Invalid service or reporting hour"});
    }
    if(data.journeys){
      const active = new Set(data.rooms.filter(r=>r.active).map(r=>r.number));
      if(data.journeys.events.some(e=>e.room!==null && !active.has(e.room)))
        ctx.addIssue({code:"custom",message:"Journey outside active inventory"});
    }
    const max = Date.parse(data.captured) + 30000;
    const future = (time: string | null) => time && Date.parse(time) > max;
    if (
      data.rooms.some((r) => future(r.tablet)) ||
      data.devices?.some((d) => future(d.checked) || future(d.seen)) ||
      data.controls.some((c) => future(c.checked))
    )
      ctx.addIssue({ code: "custom", message: "Future observation" });
  });
export type Report = z.infer<typeof report>;

// Status belongs to the time of this snapshot. A late hotel heartbeat overrides
// all of these readings in the console. A missing source is never a healthy zero.
export function inventory(input: Report, previous: Report["devices"] = []) {
  const at = Date.parse(input.captured);
  const { recoveryStatus, recovery } = classifyRecovery(input.recovery, at);
  const stale = (t: string | null, ms: number) => !t || at - Date.parse(t) > ms;
  const managerDown = input.devices === null;
  const devices = (input.devices ?? previous ?? []).map((d) => ({
    ...d,
    status: managerDown || stale(d.checked, 300000) ? ("unknown" as const) : d.status,
  }));
  const controls = input.controls.map((c) => ({
    ...c,
    status: stale(c.checked, 120000) ? ("unknown" as const) : c.status,
  }));
  const rooms = input.rooms.map((r) => ({
    ...r,
    status: !r.tablet ? "unassigned" : stale(r.tablet, 100000) ? "overdue" : "online",
  }));
  const overdue = rooms.filter((r) => r.status === "overdue").length;
  const all = [...devices, ...controls];
  const faults = all.filter((d) => ["offline", "degraded", "unavailable"].includes(d.status)).length;
  const unknown = all.filter((d) => d.status === "unknown").length;
  return {
    recoveryStatus,
    inventory: {
      ...(recovery ? { recovery } : {}),
      rooms,
      devices,
      controls,
      ...(input.configuration ? { configuration: input.configuration } : {}),
      ...(input.alerts ? { alerts: input.alerts } : {}),
      ...(input.setup ? { setup: input.setup } : {}),
      ...(input.place ? { place: input.place } : {}),
    },
    rooms: rooms.length,
    inactive: rooms.filter((r) => !r.active).length,
    tablets: rooms.filter((r) => r.tablet).length,
    overdue,
    requests: rooms.reduce((n, r) => n + r.requests, 0),
    devices: all.length,
    faults,
    unknown,
    managerDown,
    issues: !!(recoveryStatus === "incident" || recoveryStatus === "unknown" || overdue || faults || managerDown || devices.some((d) => d.status === "unknown") ||
      input.alerts?.some((a) => a.severity === "critical")),
  };
}

import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import type { Reading } from "./alerts/checks.js";
import { requirePermission } from "./auth.js";
import type { ChannelHealth } from "./iptv/routes.js";
import type { RoomFacts } from "./room-ready.js";

const MIN = 60_000, DAY = 86_400_000, TESTED = 30 * DAY;
/** Everything the check looks at. Null is what could not be read. */
export interface OpeningFacts {
  now: number; services: Reading[] | null; /** A network change nobody has kept yet. */ pending: boolean | null;
  lines: { name: string; measured: boolean }[] | null; plans: number | null; rooms: RoomFacts[] | null;
  channels: { on: number; off: string[]; unchecked: number } | null; email: boolean | null;
  backup: { lastSuccessAt: string | null; failing: boolean; verified: boolean } | null;
  weakKey: boolean; firstPassword: boolean | null; admins: number | null; /** When the emergency message was last shown. Undefined when unknown. */ drill: Date | null | undefined;
}
/** `bad` stops the opening. `part` works, and would be better finished. `unused` is something this hotel doesn't have. */
export type OpeningState = "good" | "part" | "bad" | "unknown" | "unused";
export type OpeningCheck = { id: string; area: string; name: string; state: OpeningState; now: string; fix: string; href: string };

const many = (n: number, one: string) => `${n.toLocaleString("en")} ${one}${n === 1 ? "" : "s"}`;
const listed = (names: string[]) => (names.length > 6 ? [...names.slice(0, 5), `${names.length - 5} more`] : names).join(", ").replace(/, ([^,]*)$/, " and $1");
const inRooms = (rooms: RoomFacts[]) => (rooms.length === 1 ? "room " : "rooms ") + listed(rooms.map((r) => r.room));

/** Is this hotel ready for its first guest? What could not be checked is never counted as fine. */
export function opening(f: OpeningFacts) {
  const checks: OpeningCheck[] = [], unread: [OpeningState, string] = ["unknown", "Can’t be read right now"];
  const add = (area: string, id: string, name: string, href: string, fix: string, [state, now]: [OpeningState, string]) => checks.push({ id, area, name, state, now, href, fix: now === unread[1] ? "Check that the service behind it is running." : fix });
  const service = (id: string) => f.services?.find((s) => s.id === id);
  const since = (t: number) => f.now - t <= TESTED;

  let a = "Internet and network";
  add(a, "change", "Network settings are kept", "/network/networks", "Check that staff and guests are online, then choose Keep. Otherwise the change undoes itself.", f.pending === null ? unread : f.pending ? ["bad", "A change waits for an answer"] : ["good", "Nothing is waiting"]);
  const guests = service("guest-check");
  add(a, "guest-test", "Guest network test", "/network/guest-test", "Run the test and follow its advice.", !f.services ? unread : !guests || guests.detail === "No guest network is set up" ? ["unused", "No guest network"]
    : [guests.state === "up" ? "good" : guests.state === "down" ? "bad" : guests.state === "warning" && !guests.incomplete ? "part" : "unknown", guests.detail]);
  const slow = f.lines?.filter((l) => !l.measured) ?? [];
  add(a, "speed", "Internet speed measured", "/network/lines", "Run a speed test, so a slow line is found before guests find it.", !f.lines ? unread : !f.lines.length ? ["unused", "No internet line"] : slow.length ? ["part", "Not measured on " + listed(slow.map((l) => l.name))] : ["good", many(f.lines.length, "line") + " measured"]);
  add(a, "spare-line", "A second internet line", "/network/interfaces", "Connect a second line or a USB modem. Without one, everyone is offline when the line fails.", !f.lines ? unread : !f.lines.length ? ["bad", "No internet line is set up"] : f.lines.length === 1 ? ["part", "Only " + f.lines[0].name] : ["good", many(f.lines.length, "line")]);
  add(a, "plans", "A plan for guests", "/gateway/plans", "Add at least one Wi-Fi plan, or nobody can get online.", f.plans === null ? unread : f.plans ? ["good", many(f.plans, "active plan")] : ["bad", "No active plan"]);

  a = "Rooms";
  const rooms = f.rooms, empty = rooms?.filter((r) => !r.devices.length) ?? [], wrong = rooms?.filter((r) => r.wrong.length) ?? [];
  add(a, "rooms", "Rooms and their devices", "/rooms/floors", "Add the missing rooms and devices, or remove rooms you don’t use.", !rooms ? unread : !rooms.length ? ["bad", "No rooms yet"] : empty.length ? ["part", `${many(rooms.length, "room")}. No TV or Chromecast in ${inRooms(empty)}`] : ["good", many(rooms.length, "room")]);
  add(a, "places", "Devices are in the right room", "/rooms/ready", "Move the device, or correct its room. Otherwise a guest casts to someone else’s TV.", !rooms ? unread : wrong.length ? ["bad", `Seems wrong in ${inRooms(wrong)}`] : ["good", "Nothing found in the wrong room"]);
  const casts = (r: RoomFacts) => r.devices.filter((d) => d.kind === "cast"), casting = rooms?.filter((r) => casts(r).length) ?? [];
  const failed = casting.filter((r) => casts(r).some((d) => d.test && since(d.test.at) && !d.test.ok)), untested = casting.filter((r) => casts(r).some((d) => !d.test || !since(d.test.at)));
  add(a, "casting", "Casting tested in every room", "/casting/quality", "Test the rooms. The test plays a short clip on the TV.", !rooms ? unread : !casting.length ? ["unused", "No Chromecasts"]
    : failed.length ? ["bad", "Failed in " + inRooms(failed)] : untested.length ? ["unknown", "Not tested in the last 30 days: " + inRooms(untested)] : ["good", many(casting.length, "room") + " passed"]);
  const pads = rooms?.filter((r) => r.tablet !== null) ?? [], quiet = pads.filter((r) => f.now - r.tablet! > 10 * MIN);
  add(a, "ipads", "Room iPads are online", "/rooms/tablets", "Check the power and Wi-Fi of these iPads.", !rooms ? unread : !pads.length ? ["unused", "No iPads"] : quiet.length ? ["bad", "Offline in " + inRooms(quiet)] : ["good", many(pads.length, "iPad") + " online"]);
  const c = f.channels;
  add(a, "channels", "TV channels have a signal", "/iptv/channels", "Check the source of these channels, or hide them.", !c ? unread : !c.on ? ["unused", "No channels"] : c.off.length ? ["bad", "No signal on " + listed(c.off)] : c.unchecked ? ["unknown", many(c.unchecked, "channel") + " not checked yet"] : ["good", many(c.on, "channel")]);

  a = "This device and its links";
  const own = f.services?.filter((s) => !["guest-check", "pms-service", "security-service"].includes(s.id)) ?? [], down = own.filter((s) => s.state === "down"), ill = own.filter((s) => s.state === "warning");
  add(a, "services", "Every service works", "/system/monitor", "Open the service monitor for the cause and the next step.", !f.services ? unread : down.length ? ["bad", "Stopped: " + listed(down.map((s) => s.name))] : ill.length ? ["part", "Needs attention: " + listed(ill.map((s) => s.name))] : ["good", "No problem found"]);
  const pms = service("pms-service");
  add(a, "pms", "Link to the property system", "/system/pms", "Check the address and the interface licence, then connect again.", !f.services ? unread : !pms || pms.state === "unknown" ? ["unused", "Not connected"] : [pms.state === "up" ? "good" : pms.state === "down" ? "bad" : "unknown", pms.state === "up" ? "Connected" : pms.detail]);

  a = "When something goes wrong";
  add(a, "email", "Someone is told", "/system/alerts", "Add a mail server and the people who should hear about faults.", f.email === null ? unread : f.email ? ["good", "Alerts go out by email"] : ["bad", "Nobody gets alert emails"]);
  const b = f.backup, fresh = b?.lastSuccessAt ? f.now - Date.parse(b.lastSuccessAt) <= 2 * DAY : false;
  add(a, "backup", "Backups run", "/system/backups", "Run a backup now, and check why the last one failed.", !b ? unread : !b.lastSuccessAt ? ["bad", "None has finished"] : b.failing || !fresh ? ["bad", "The last one failed or is older than two days"] : ["good", "The last one finished"]);
  add(a, "restore", "A backup was checked", "/system/backups", "Check one, so you know it can be restored.", !b ? unread : b.verified ? ["good", "In the last 30 days"] : ["part", "Not in the last 30 days"]);
  const guard = service("security-service");
  add(a, "threats", "Threat protection", "/security/threats", "Turn on threat protection and choose what to block.", !f.services ? unread : !guard || (guard.state === "unknown" && guard.detail !== "Starting") ? ["part", "Off"] : [guard.state === "up" ? "good" : guard.state === "down" ? "bad" : guard.state === "warning" ? "part" : "unknown", guard.state === "up" ? "Running" : guard.detail]);
  add(a, "key", "Sign-in key", "/security/attacks", "Set a new random JWT_SECRET of at least 32 characters on the server.", f.weakKey ? ["bad", "Missing or too short"] : ["good", "Strong"]);
  add(a, "password", "First password", "/system/users", "Change the first administrator’s password. Every system made from the same image has it.", f.firstPassword === null ? unread : f.firstPassword ? ["bad", "Still the one the system came with"] : ["good", "Changed"]);
  add(a, "admins", "A second administrator", "/system/users", "Give one more person this role, so nobody is locked out when the first one is away.", f.admins === null ? unread : f.admins > 1 ? ["good", many(f.admins, "administrator")] : ["part", "Only one person"]);
  add(a, "drill", "Emergency message tried", "/rooms/emergency", "Start a drill, and check that it shows on TVs and iPads.", f.drill === undefined ? unread : f.drill ? ["good", "Last shown " + f.drill.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })] : ["part", "Never shown"]);

  const todo = checks.filter((v) => v.state === "bad").length, unknown = checks.filter((v) => v.state === "unknown").length, things = (n: number) => `${n} thing${n === 1 ? "" : "s"}`;
  return { ready: todo ? false : unknown ? null : true, todo, unknown, checks,
    say: todo ? things(todo) + " to finish" : unknown ? things(unknown) + " could not be checked" : "Ready to open" };
}

export interface OpeningSources {
  services: () => { stale: boolean; services: Reading[] }; gateway: (path?: string) => Promise<unknown>; rooms: () => Promise<RoomFacts[]>; health: ChannelHealth;
  weakKey: () => boolean; firstPassword: () => Promise<boolean>; backup: () => Promise<OpeningFacts["backup"]>;
}
export function registerOpening(app: FastifyInstance, db: PrismaClient, from: OpeningSources, clock = Date.now) {
  const quiet = <T,>(work: Promise<T>): Promise<T | null> => work.catch((error) => { app.log.debug({ error }, "a source of the opening check did not answer"); return null; });
  async function facts(): Promise<OpeningFacts> {
    const monitor = from.services();
    const [gateway, lines, plans, rooms, channels, mail, backup, admins, drill, firstPassword] = await Promise.all([
      quiet(from.gateway() as Promise<{ pending?: unknown; config: { ports: { portId: string; role: string; name?: string }[] } }>), quiet(from.gateway("/lines") as Promise<{ lines: { id: string; tests: { down: number | null }[] }[] }>),
      quiet(db.wifiPlan.count({ where: { active: true } })), quiet(from.rooms()), quiet(db.iptvChannel.findMany({ where: { isActive: true }, orderBy: { number: "asc" }, select: { id: true, name: true, kind: true, source: true, backupSource: true } })),
      quiet(db.siteConfig.findUnique({ where: { id: "alerts" } }).then((r) => (r?.payload ?? {}) as { host?: string; from?: string; recipients?: string[] })), quiet(from.backup()),
      quiet(db.user.count({ where: { active: true, role: "ADMINISTRATOR" } })), db.auditEvent.findFirst({ where: { route: "/api/ops/emergency", method: "POST", status: { lt: 300 } }, orderBy: { at: "desc" }, select: { at: true } }).catch(() => undefined),
      quiet(from.firstPassword()),
    ]);
    const stale = from.health.probeStale(), seen = channels?.map((c) => { const v = from.health.view(c); return { name: c.name, up: !stale && [v.primary, v.backup].some((s) => s?.status === "healthy"), off: !stale && v.primary.status === "unhealthy" && (!v.backup || v.backup.status === "unhealthy") }; });
    return {
      now: clock(), services: monitor.stale || !monitor.services.length ? null : monitor.services, pending: gateway && !!gateway.pending, plans, rooms, admins, backup, weakKey: from.weakKey(), firstPassword, drill: drill === undefined ? undefined : drill?.at ?? null,
      lines: gateway && lines && gateway.config.ports.filter((p) => p.role === "WAN").map((p) => ({ name: p.name || "Internet (port " + p.portId.replace("port", "") + ")", measured: !!lines.lines.find((l) => l.id === p.portId)?.tests.some((t) => t.down !== null) })),
      channels: seen ? { on: seen.length, off: seen.filter((s) => s.off).map((s) => s.name), unchecked: seen.filter((s) => !s.off && !s.up).length } : null, email: mail && !!(mail.host && mail.from && mail.recipients?.length),
    };
  }
  app.get("/api/ops/opening", { preHandler: requirePermission("system.view") }, async (_req, reply) => reply.header("Cache-Control", "no-store").send(opening(await facts())));
}

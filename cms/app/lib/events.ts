import { clock } from "./local-time";

// Mirrors backend/src/events.ts and automation.ts. The server checks everything; this gives it names.
export const LEVELS = ["info", "low", "medium", "high", "critical"] as const;
export type Level = (typeof LEVELS)[number];
export const LEVEL: Record<Level, [text: string, status: string]> = { info: ["Information", ""], low: ["Low", ""], medium: ["Medium", "status-degraded"], high: ["High", "status-offline"], critical: ["Critical", "status-offline"] };
export const PRODUCT = { security: "Security", gateway: "Internet", tv: "TV", casting: "Casting", guests: "Guests", system: "System" } as const;
export type ProductId = keyof typeof PRODUCT;
/** Everything that can set off an automation, in the order staff read it. */
export const KINDS = {
  threat: "A threat is found", "device.unknown": "An unknown device joins a hotel network", "wifi.stranger": "An access point copies the hotel’s Wi-Fi, or is on a hotel cable", "line.down": "An internet line stops", "line.up": "An internet line works again",
  "equipment.down": "A switch or access point stops answering", "equipment.up": "A switch or access point comes back", "equipment.restarted": "A switch or access point restarts",
  "device.offline": "A TV or Chromecast goes offline", "device.online": "A TV or Chromecast comes back", "device.action": "Someone controls a TV or Chromecast", "casting.failed": "A casting test fails", alert: "A fault starts", "alert.cleared": "A fault ends",
  "guest.arrived": "A guest checks in", "guest.left": "A guest checks out", "guest.request": "A guest asks for something", "guest.order": "A guest orders", "signin.failed": "A console sign-in fails", change: "Staff change a setting",
} as const;
export type Kind = keyof typeof KINDS;
export type HotelEvent = { id: string; at: number; kind: Kind; product: ProductId; level: Level; title: string; detail?: string; room?: string; network?: string; count?: number; guest?: boolean; device?: { mac?: string; id?: string; name?: string; ip?: string }; change?: { user: string; method: string; route: string; target: string | null; status: number } };

/** Devices that went away or came back within five minutes become one line. Newest first, as the server sends them. */
export function gather(events: HotelEvent[]): HotelEvent[] {
  const out: HotelEvent[] = [], used = new Set<HotelEvent>();
  for (const e of events) {
    if (used.has(e)) continue;
    const own = e.kind === "device.offline" || e.kind === "device.online" ? events.filter((x) => x.kind === e.kind && !used.has(x) && e.at - x.at >= 0 && e.at - x.at <= 300_000) : [e];
    if (own.length < 3) { out.push(e); continue; }
    own.forEach((x) => used.add(x));
    const rooms = [...new Set(own.flatMap((x) => (x.room ? [x.room] : [])))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })), most = rooms.length > 6 ? [...rooms.slice(0, 5), `${rooms.length - 5} more`] : rooms;
    const { device: _device, room: _room, ...rest } = e;
    out.push({ ...rest, title: `${own.length} devices ${e.kind === "device.offline" ? "went offline" : "came back"}`, ...(rooms.length ? { detail: (rooms.length === 1 ? "Room " : "Rooms ") + (most.length > 1 ? most.slice(0, -1).join(", ") + " and " : "") + most.at(-1) } : {}) });
  }
  return out;
}

/** Where staff look into it. */
export function hrefFor(e: Pick<HotelEvent, "kind" | "product" | "device">): string {
  if (e.kind === "threat") return "/security/threats";
  if (e.kind === "device.unknown") return "/network/connected";
  if (e.kind === "wifi.stranger") return "/network/wifi";
  if (e.kind === "line.down" || e.kind === "line.up") return "/network/lines";
  if (e.kind.startsWith("equipment.")) return "/network/equipment" + (e.device?.id ? "?id=" + encodeURIComponent(e.device.id) : "");
  if (e.kind === "casting.failed") return "/casting/quality";
  if (e.kind.startsWith("device.")) return "/rooms/devices" + (e.device?.id ? "?device=" + encodeURIComponent(e.device.id) : "");
  if (e.kind === "guest.order") return "/rooms/orders";
  if (e.kind === "guest.request") return "/rooms/requests";
  if (e.kind.startsWith("guest.")) return "/rooms/guests";
  if (e.kind === "change" || e.kind === "signin.failed") return "/system/audit";
  return e.product === "tv" ? "/iptv/channels" : "/system/monitor";
}

export type Action =
  | { do: "isolate"; /** Null until someone decides under Review. */ minutes: number | null } | { do: "restart" } | { do: "off" } | { do: "screen"; text: string; minutes: number }
  | { do: "message"; title: string; body: string; rooms: "event" | "all" } | { do: "task"; title: string } | { do: "email" };
export type Do = Action["do"];
export type Rule = { name: string; on: boolean; trial: boolean; when: { kind: Kind; level?: Level; network?: string; text?: string; count: number; minutes: number; from?: number; to?: number }; actions: Action[]; cooldown: number; perHour: number };
export const ACTIONS: Record<Do, { label: string; note: string; start: Action }> = {
  isolate: { label: "Cut the device off", note: "Blocks it from every network until someone decides, or for a while.", start: { do: "isolate", minutes: null } },
  restart: { label: "Restart the device", note: "At most once in six hours, and never while a guest is casting. An access point is restarted through its switch socket, if you allowed that on the switch.", start: { do: "restart" } },
  off: { label: "Switch the room’s TV off", note: "Android TVs, and Samsung hotel TVs that are on. Never when a guest is checked in.", start: { do: "off" } },
  screen: { label: "Show a message on lobby screens", note: "Never replaces an urgent message that is already showing.", start: { do: "screen", text: "", minutes: 30 } },
  message: { label: "Message guests", note: "On the room’s TV and iPad. You can write {guest} and {room}.", start: { do: "message", title: "", body: "", rooms: "event" } },
  task: { label: "Add a job for staff", note: "Appears with the guest requests for that room.", start: { do: "task", title: "" } },
  email: { label: "Email the alert list", note: "The people chosen under Alert email. Never includes a guest’s room or device.", start: { do: "email" } },
};
const MANAGED: Kind[] = ["device.offline", "device.online", "device.action", "casting.failed"], ROOM: Kind[] = [...MANAGED, "guest.arrived", "guest.left", "guest.request", "guest.order"];
export const hasRoom = (k: Kind) => ROOM.includes(k);
/** What can be done about this kind of event. */
export const fits = (k: Kind, d: Do) => (d === "isolate" ? k === "threat" || k === "device.unknown" : d === "restart" ? MANAGED.includes(k) || k === "equipment.down" : d === "off" ? k === "guest.left" : d === "task" ? hasRoom(k) : true);

const rule = (name: string, when: Partial<Rule["when"]> & { kind: Kind }, actions: Action[], more: Partial<Rule> = {}): Rule => ({ name, on: true, trial: true, when: { count: 1, minutes: 10, ...when }, actions, cooldown: 60, perHour: 10, ...more });
/** Starting points that join two products. All of them start on trial. */
export const RECIPES: { rule: Rule; note: string }[] = [
  { note: "Security and network", rule: rule("Cut off infected hotel devices", { kind: "threat", level: "high" }, [{ do: "isolate", minutes: null }, { do: "email" }]) },
  { note: "Security and network", rule: rule("Hold unknown devices", { kind: "device.unknown" }, [{ do: "isolate", minutes: null }, { do: "email" }]) },
  { note: "Casting and rooms", rule: rule("Look after offline Chromecasts", { kind: "device.offline" }, [{ do: "restart" }, { do: "task", title: "Check the Chromecast or TV" }], { cooldown: 720, perHour: 20 }) },
  { note: "Casting and rooms", rule: rule("Repair Chromecasts that fail their test", { kind: "casting.failed" }, [{ do: "restart" }, { do: "task", title: "Try casting in this room, and check the Chromecast" }], { cooldown: 720, perHour: 10 }) },
  { note: "Security and Wi-Fi", rule: rule("Warn about copied Wi-Fi names", { kind: "wifi.stranger" }, [{ do: "email" }]) },
  { note: "Network and Wi-Fi", rule: rule("Restart access points that stop answering", { kind: "equipment.down" }, [{ do: "restart" }, { do: "email" }], { cooldown: 360, perHour: 6 }) },
  { note: "Internet and lobby screens", rule: rule("Tell guests when the internet is down", { kind: "line.down" }, [{ do: "screen", text: "Our internet connection has a fault. We are working on it.", minutes: 30 }, { do: "email" }]) },
  { note: "Property system and TV", rule: rule("Welcome guests on their TV", { kind: "guest.arrived" }, [{ do: "message", title: "Welcome", body: "Welcome {guest}. Scan the code on this TV to play your own films and music.", rooms: "event" }], { perHour: 60 }) },
  { note: "Property system and TV", rule: rule("Switch TVs off in empty rooms", { kind: "guest.left" }, [{ do: "off" }], { perHour: 300 }) },
  { note: "Console and email", rule: rule("Warn about password guessing", { kind: "signin.failed", count: 10, minutes: 10 }, [{ do: "email" }]) },
];
/** One sentence that says what an automation does. */
export function describe(r: Rule, network: (id: string) => string) {
  const w = r.when;
  return KINDS[w.kind] + (w.count > 1 ? ` ${w.count} times in ${w.minutes} minutes` : "") + (w.level && w.level !== "info" ? `, ${w.level === "critical" ? "critical only" : LEVEL[w.level][0].toLowerCase() + " or worse"}` : "") + (w.network ? `, on ${network(w.network)}` : "") + (w.text ? `, with “${w.text}”` : "") + (w.from !== undefined && w.to !== undefined ? `, from ${clock(w.from)} to ${clock(w.to)}` : "");
}

import type { ActiveSessionRow } from "../hooks/useCastSessions";
import type { Device } from "../hooks/useDeviceManager";

/** `ok: null` means not measured or not reached yet. It is never shown as healthy. */
export type Step = { id: string; label: string; ok: boolean | null; detail: string; hint?: string; href?: string; link?: string };

/** Rooms from text such as "401-420, 512, 6*". Anything that matches no room is named back. */
export function pickRooms(text: string, all: string[]): { rooms: string[]; unknown: string[] } {
  const rooms = new Set<string>(), unknown: string[] = [];
  for (const part of text.split(/[\s,;]+/).filter(Boolean)) {
    const range = /^(\d{1,9})-(\d{1,9})$/.exec(part), start = /^(.+)\*$/.exec(part)?.[1].toLowerCase();
    const found = all.filter((r) => range ? /^\d+$/.test(r) && Number(r) >= Number(range[1]) && Number(r) <= Number(range[2]) : start ? r.toLowerCase().startsWith(start) : r.toLowerCase() === part.toLowerCase());
    if (found.length) found.forEach((r) => rooms.add(r));
    else unknown.push(part);
  }
  return { rooms: [...rooms], unknown };
}

const waiting = "Waiting for the step above.";
const names = (d: Device[]) => d.map((v) => v.name).join(", ");

function network(devices: Device[]): Step {
  const step = { id: "network", label: "It answers on the network" };
  const off = devices.filter((d) => d.state.status === "offline"), unknown = devices.filter((d) => d.state.status === "unknown");
  if (off.length) return { ...step, ok: false, detail: names(off) + (off.length === 1 ? " doesn’t answer." : " don’t answer."), hint: "Check the power and the network cable or Wi-Fi in the room. Then check that its address hasn’t changed." };
  if (unknown.length) return { ...step, ok: null, detail: names(unknown) + ": not checked yet." };
  return { ...step, ok: true, detail: devices.map((d) => d.ip).join(", ") };
}
function control(devices: Device[]): Step {
  const step = { id: "control", label: "Its own checks pass" };
  for (const d of devices) {
    const bad = d.state.checks.find((c) => c.ok === false);
    if (bad) return { ...step, ok: false, detail: d.name + ", " + bad.label + ": " + bad.detail, hint: bad.hint };
  }
  return devices.every((d) => d.state.checks.some((c) => c.ok)) || devices.every((d) => d.state.status === "online")
    ? { ...step, ok: true, detail: "Remote control answers." } : { ...step, ok: null, detail: "Not checked yet." };
}
/** Steps after the first failure can't be judged, so they wait instead of adding noise. */
function inOrder(steps: Step[], blocks: string[]): Step[] {
  const stop = steps.findIndex((s) => s.ok === false && blocks.includes(s.id));
  return steps.map((s, i) => stop >= 0 && i > stop ? { id: s.id, label: s.label, ok: null, detail: waiting } : s);
}

export function castSteps(devices: Device[], sessions: ActiveSessionRow[] | null, now = Date.now()): Step[] {
  const cast = devices.filter((d) => d.platform === "chromecast" || d.castBuiltIn);
  const weak = cast.filter((d) => d.state.wifiSignal != null && d.state.wifiSignal < -75), measured = cast.every((d) => d.state.wifiSignal != null);
  const phones = sessions?.filter((s) => Date.parse(s.expiresAt) > now);
  return inOrder([
    cast.length ? { id: "receiver", label: "The room has a Chromecast", ok: true, detail: names(cast) }
      : { id: "receiver", label: "The room has a Chromecast", ok: false, detail: "No Chromecast is set to this room.", hint: "Find it on the network, then give it this room number.", href: "/casting/discovery", link: "Find Chromecasts" },
    network(cast),
    control(cast),
    { id: "wifi", label: "Its Wi-Fi is strong enough", ...(weak.length ? { ok: false, detail: weak.map((d) => d.name + " at " + d.state.wifiSignal + " dBm").join(", "), hint: "Move the access point closer, or use a wired adapter." }
      : measured ? { ok: true, detail: cast.map((d) => d.state.wifiSignal + " dBm").join(", ") } : { ok: null, detail: "This device doesn’t report its Wi-Fi strength." }) },
    { id: "phone", label: "The guest’s phone is paired", ...(!phones ? { ok: null, detail: "Your role can’t see paired phones." }
      : phones.length ? { ok: true, detail: phones.length + (phones.length === 1 ? " phone paired" : " phones paired") }
      : { ok: null, detail: "No phone is paired now.", hint: "Ask the guest to join the guest Wi-Fi, scan the code on the TV and enter the 4 digits it shows." }) },
  ], ["receiver", "network"]);
}

type Health = { status: "healthy" | "unhealthy" | "unchecked" };
type Channel = { isActive: boolean; health: { primary: Health; backup: Health | null } };
type Cls = { id: string; name: string; published: unknown; isDefault: boolean };
export const channelState = (c: Channel): Health["status"] => {
  const feeds = [c.health.primary, c.health.backup].map((h) => h?.status);
  return feeds.includes("healthy") ? "healthy" : feeds.includes("unchecked") ? "unchecked" : "unhealthy";
};

export function tvSteps({ devices, roomClass, overrides, classes, channels, stale }: {
  devices: Device[]; roomClass: string | null; overrides: { deviceId: string; tvClassId: string }[]; classes: Cls[] | null; channels: Channel[] | null; stale: boolean;
}): Step[] {
  const tvs = devices.filter((d) => d.kind !== "cast-dongle");
  const used = tvs.map((d) => overrides.find((o) => o.deviceId === d.id)?.tvClassId ?? roomClass).map((id) => classes?.find((c) => id ? c.id === id : c.isDefault));
  const draft = used.find((c) => c && !c.published);
  const live = channels?.filter((c) => c.isActive), bad = live?.filter((c) => channelState(c) === "unhealthy"), blind = live?.filter((c) => channelState(c) === "unchecked");
  return inOrder([
    tvs.length ? { id: "tv", label: "The room has a TV", ok: true, detail: names(tvs) }
      : { id: "tv", label: "The room has a TV", ok: false, detail: "No TV is set to this room.", hint: "Add it by serial number or address, then give it this room number.", href: "/management/setup", link: "Device setup" },
    network(tvs),
    control(tvs),
    { id: "screen", label: "Its screen design is published", ...(!classes ? { ok: null, detail: "Your role can’t see classes." }
      : draft ? { ok: false, detail: "“" + draft.name + "” was never published, so guests see the default.", hint: "Open the class and publish it.", href: "/iptv/classes", link: "Classes" }
      : used.every(Boolean) ? { ok: true, detail: [...new Set(used.map((c) => c!.name))].join(", ") } : { ok: null, detail: "The class for this room wasn’t found." }) },
    { id: "channels", label: "TV channels have a signal", ...(!live ? { ok: null, detail: "Your role can’t see channels." } : stale ? { ok: null, detail: "The channel check is out of date." }
      : !live.length ? { ok: null, detail: "No channels are turned on.", href: "/iptv/channels", link: "Channels" }
      : bad!.length ? { ok: false, detail: bad!.length + " of " + live.length + " channels have no signal.", hint: "Check the headend, then the cable to the TV port.", href: "/iptv/channels", link: "Channels" }
      : blind!.length ? { ok: null, detail: blind!.length + " of " + live.length + " channels were not checked." } : { ok: true, detail: "All " + live.length + " channels" }) },
  ], ["tv", "network"]);
}

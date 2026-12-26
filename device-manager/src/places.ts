import type { Equipment } from "./equipment.js";
import { keep, kept } from "./kept.js";
import type { Monitor } from "./monitor.js";
import { title } from "./setup.js";
import type { DeviceStore } from "./store.js";
import type { Device } from "./types.js";

type Socket = { room: string; device: string; since: number; seen: number };
type Wrong = { room: string; seems: string; by: "label" | "usual"; key: string; equipment: string; name: string; socket: string; since: number; checks: number };
type Saved = { sockets: Record<string, Socket>; wrong: Record<string, Wrong>; kept: Record<string, string> };

const EVERY = 5 * 60_000, SURE = 3 * 86_400_000, FORGET = 400 * 86_400_000;
/** A room has a TV, a Chromecast, a phone and perhaps a tablet. More than that is a corridor. */
const IN_A_ROOM = 4;

/** The room a switch's own text for a socket names. A bare number counts only when it is a room here and comes first, because "VLAN 101" is no room. */
function roomIn(label: string, rooms: Set<string>) {
  const said = /\b(?:room|rm)[\s.#:-]*([a-z]?\d{1,5}[a-z]?)\b/i.exec(label)?.[1].toUpperCase(), bare = /^\s*([a-z]?\d{1,5}[a-z]?)\b/i.exec(label)?.[1].toUpperCase();
  return said ?? (bare && rooms.has(bare) ? bare : undefined);
}

/**
 * A guest in one room must never cast to the TV of another, so this notices when a wired TV or
 * Chromecast stands in a room other than the one it is set up for. It learns which room each switch
 * socket serves, or reads it from the switch. It only tells: staff decide what is right.
 */
export class Places {
  private data: Saved = { sockets: {}, wrong: {}, kept: {} };
  private timer?: NodeJS.Timeout;
  constructor(private readonly file: string, private readonly store: DeviceStore, private readonly monitor: Monitor, private readonly equipment: Pick<Equipment, "nearest">, private readonly now: () => number = Date.now) {}

  async load() { this.data = { ...this.data, ...(await kept(this.file, (t) => JSON.parse(t) as Partial<Saved>)) }; }
  start() { this.timer = setInterval(() => void this.check().catch((error) => console.error("Could not check which room each device is in", error)), EVERY); }
  stop() { clearInterval(this.timer); }

  async check() {
    const { sockets, wrong, kept: answers } = this.data, before = JSON.stringify(this.data), now = this.now(), all = this.store.devices(), known = new Set(all.flatMap((d) => (d.roomNumber ? [d.roomNumber.toUpperCase()] : [])));
    const on = new Map<string, { at: NonNullable<ReturnType<Equipment["nearest"]>>; devices: Device[] }>();
    for (const d of all) {
      // One on Wi-Fi is seen wherever the access point it uses now is plugged in.
      const at = d.mac && d.roomNumber && typeof d.state.wifiSignal !== "number" ? this.equipment.nearest(d.mac) : undefined;
      if (!at?.live) continue;
      const key = at.equipment + "/" + at.port;
      if (wrong[d.id] && wrong[d.id].key !== key) delete wrong[d.id];
      on.set(key, { at, devices: [...(on.get(key)?.devices ?? []), d] });
    }
    for (const [key, { at, devices }] of on) {
      if (at.through || at.devices > IN_A_ROOM) continue;
      const label = roomIn(at.label, known), room = devices[0].roomNumber!, one = devices.every((d) => d.roomNumber === room);
      // Two rooms behind one socket: a switch in between that nobody reads. The socket says nothing then.
      if (!label && !one) { delete sockets[key]; continue; }
      const was = sockets[key], agreed = devices.some((d) => answers[d.id] === key + "|" + d.roomNumber), moved = was && was.room !== room && was.seen - was.since >= SURE && !devices.some((d) => d.id === was.device);
      if (!label && (!moved || agreed)) { sockets[key] = was?.room === room ? { ...was, device: devices[0].id, seen: now - was.seen > 3_600_000 ? now : was.seen } : { room, device: devices[0].id, since: now, seen: now }; }
      const seems = label ?? (moved && !agreed ? was.room : room);
      for (const d of devices) {
        if (d.roomNumber!.toUpperCase() === seems.toUpperCase() || answers[d.id] === key + "|" + d.roomNumber) { delete wrong[d.id]; continue; }
        const old = wrong[d.id];
        wrong[d.id] = { room: d.roomNumber!, seems, by: label ? "label" : "usual", key, equipment: at.equipment, name: at.name, socket: at.port, since: old?.since ?? now, checks: Math.min((old?.checks ?? 0) + 1, 2) };
        if (old?.checks === 1) await this.store.mutate((data) => this.store.log(data, { deviceId: d.id, level: "warn", type: "device", message: `Set up for room ${d.roomNumber}, but plugged in at room ${seems}.` }));
      }
    }
    for (const id of new Set([...Object.keys(wrong), ...Object.keys(answers)])) if (!this.store.get(id)) { delete wrong[id]; delete answers[id]; }
    for (const [key, s] of Object.entries(sockets)) if (now - s.seen > FORGET) delete sockets[key];
    if (JSON.stringify(this.data) !== before) await this.save();
  }

  /** Two checks have to agree, because a switch remembers for a few minutes where something was. */
  view() {
    return Object.entries(this.data.wrong).flatMap(([id, { checks, key: _key, ...w }]) => {
      const d = this.store.get(id);
      return d && checks > 1 && d.roomNumber === w.room ? [{ device: id, deviceName: d.name, kind: d.kind, ...w }] : [];
    });
  }

  async answer(id: string, answer: "move" | "keep", actor: string) {
    const w = this.data.wrong[id], d = this.store.get(id);
    if (!w || !d || !this.view().some((v) => v.device === id)) return false;
    if (answer === "move") await this.monitor.update(id, { roomNumber: w.seems, ...(d.name === title(w.room, d.kind) ? { name: title(w.seems, d.kind) } : {}) }, actor);
    else this.data.kept[id] = w.key + "|" + w.room;
    delete this.data.wrong[id];
    await this.save();
    return true;
  }

  private writing: Promise<unknown> = Promise.resolve();
  private save() { return (this.writing = this.writing.catch(() => undefined).then(() => keep(this.file, JSON.stringify(this.data)))); }
}

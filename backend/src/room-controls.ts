import type { Experience } from "./alerts/experience.js";
import type { Observation } from "./fleet/report.js";
import { z } from "zod";

export const scene = z.enum(["Bright", "Cinema", "Reading", "All off", "Sleep"]);
export const temperature = z.number().min(18).max(26).multipleOf(0.5);
const light = z.enum(["Left pendant", "Right pendant", "Cove", "Ceiling", "Night", "Bath"]);
const shade = z.enum(["Curtain", "Sheer"]);
const mode = z.enum(["cool", "heat", "auto", "off"]);
const fan = z.enum(["low", "medium", "high", "auto"]);
const remote = z.enum(["volume_up", "volume_down", "turn_on", "turn_off", "media_play_pause", "media_next_track", "media_previous_track"]);
export const control = z.discriminatedUnion("type", [
  z.object({ type: z.literal("scene"), name: scene }).strict(),
  z.object({ type: z.literal("light"), name: light, on: z.boolean() }).strict(),
  z.object({ type: z.literal("shade"), name: shade, action: z.enum(["open", "stop", "close"]) }).strict(),
  z.object({ type: z.literal("temperature"), value: temperature }).strict(),
  z.object({ type: z.literal("mode"), value: mode }).strict(),
  z.object({ type: z.literal("fan"), value: fan }).strict(),
  z.object({ type: z.literal("tv"), action: remote }).strict(),
  z.object({ type: z.literal("mute"), value: z.boolean() }).strict(),
  z.object({ type: z.literal("channel"), number: z.number().int().min(1).max(9999) }).strict(),
]);
type Command = z.infer<typeof control>;
const entity = (domain: string) => z.string().regex(new RegExp("^" + domain + "[.][a-z0-9_]+$"));
const mapping = z.object({
  // Partial: a room maps only the scenes, lights and shades it has.
  scenes: z.partialRecord(scene, entity("scene")).default({}),
  lights: z.partialRecord(light, entity("light")).default({}),
  shades: z.partialRecord(shade, entity("cover")).default({}),
  climate: entity("climate").optional(),
  tv: entity("media_player").optional(),
  tuneByNumber: z.boolean().default(false),
  channels: z.record(z.string().regex(/^[0-9]+$/), z.string().min(1)).default({}),
}).strict();
type Mapping = z.infer<typeof mapping>;
const telemetry = z.object({ state: z.string(), attributes: z.record(z.string(), z.unknown()) });

function service(m: Mapping, command: Command) {
  switch (command.type) {
    case "scene": return [m.scenes[command.name], "turn_on", {}] as const;
    case "light": return [m.lights[command.name], command.on ? "turn_on" : "turn_off", {}] as const;
    case "shade": return [m.shades[command.name], command.action + "_cover", {}] as const;
    case "temperature": return [m.climate, "set_temperature", { temperature: command.value }] as const;
    case "mode": return [m.climate, "set_hvac_mode", { hvac_mode: command.value }] as const;
    case "fan": return [m.climate, "set_fan_mode", { fan_mode: command.value }] as const;
    case "tv": return [m.tv, command.action, {}] as const;
    case "mute": return [m.tv, "volume_mute", { is_volume_muted: command.value }] as const;
    case "channel": {
      // The tablet route checks active lineup membership and hotel policy before dispatch.
      const channel = m.channels[command.number] ?? (m.tuneByNumber ? String(command.number) : undefined);
      return [channel ? m.tv : undefined, "play_media",
        { media_content_type: "channel", media_content_id: channel }] as const;
    }
  }
}

/** The tablet never supplies a controller URL, entity ID, service name or stream URL. */

function expected(command: Command) {
  switch (command.type) {
    case "light": return (s:string) => s === (command.on ? "on" : "off");
    case "shade": return command.action === "stop" ? undefined :
      (s:string) => s === (command.action === "open" ? "open" : "closed");
    case "mode": return (s:string) => s === command.value;
    case "temperature": return (_:string,a:Record<string,unknown>) => a.temperature === command.value;
    case "fan": return (_:string,a:Record<string,unknown>) => a.fan_mode === command.value;
    case "mute": return (_:string,a:Record<string,unknown>) => a.is_volume_muted === command.value;
    case "tv": return command.action === "turn_off" ? (s:string) => s === "off" :
      command.action === "turn_on" ? (s:string) => ["on","idle","playing","paused"].includes(s) : undefined;
  }
}
export function roomControls(env: NodeJS.ProcessEnv, experience?: Experience) {
  const mappings = new Map<string, Mapping>();
  const url = env.ROOM_CONTROL_URL ? new URL(env.ROOM_CONTROL_URL) : null;
  if (url) {
    if (!env.ROOM_CONTROL_TOKEN || (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1"))) {
      throw new Error("Room control requires HTTPS and a controller token.");
    }
    const ids = new Set<string>();
    const rooms = z.record(z.string(), mapping).parse(JSON.parse(env.ROOM_CONTROL_MAP || "{}"));
    for (const [number, m] of Object.entries(rooms)) {
      for (const id of [...Object.values(m.lights), ...Object.values(m.scenes), ...Object.values(m.shades), m.tv, m.climate]) {
        if (!id) continue;
        if (ids.has(id)) throw new Error("Duplicate room controller entity " + id);
        ids.add(id);
      }
      mappings.set(number, m);
    }
  }
  async function call(path: string, body?: object, signal = AbortSignal.timeout(3000)) {
    const response = await fetch(new URL("/api/" + path, url!), {
      method: body ? "POST" : "GET", redirect: "error", signal,
      headers: { authorization: "Bearer " + env.ROOM_CONTROL_TOKEN, "content-type": "application/json" },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status >= 500 || response.status === 429) throw new ControllerBusy();
      throw new Error("Controller unavailable");
    }
    return response.json();
  }
  // Bound background reads across the property. Commands never wait behind
  // polling, and queued reads share the original room snapshot deadline.
  class ControllerBusy extends Error {}
  const waiting = new Set<() => void>();
  let active = 0, failures = 0, retryAt = 0;
  async function read(id: string, signal: AbortSignal, recheck=false) {
    const verify = experience?.readback(id);
    if (active >= 48) {
      if (waiting.size >= 4096) return;
      const acquired = await new Promise<boolean>(resolve => {
        function resume() {
          waiting.delete(resume);
          signal.removeEventListener("abort", abort);
          active++;
          resolve(true);
        }
        function abort() {
          waiting.delete(resume);
          resolve(false);
        }
        waiting.add(resume);
        signal.addEventListener("abort", abort, { once: true });
      });
      if (!acquired) return;
    } else active++;
    try {
      if (signal.aborted || Date.now() < retryAt) return;
      const get = async () => telemetry.parse(await call("states/" + id, undefined, signal));
      let data, retried=recheck;
      try { data = await get(); }
      catch (error) {
        if (recheck || !(error instanceof TypeError) || signal.aborted || !await experience?.retry("room",async () => {
          data = await get();
          return data.state !== "unavailable" && data.state !== "unknown";
        })) throw error;
        retried=true;
      }
      failures = 0;
      if (!data) return;
      const matched=verify?.(data.state,data.attributes,retried);
      return recheck && !matched ? undefined : data;
    } catch (error) {
      // A missing entity or malformed reading must not trip a property outage.
      if ((error instanceof ControllerBusy || error instanceof TypeError || signal.aborted) && ++failures >= 6) {
        retryAt = Date.now() + 2000;
        failures = 0;
      }
    } finally {
      active--;
      waiting.values().next().value?.();
    }
  }
  // Reuse tablet readings. Central monitoring must never poll physical equipment.
  const observed = new Map<string, Pick<Observation, "status" | "checked">>();
  return {
    coverage(now:number) {
      let recent=0, unavailable=0;
      for (const row of observed.values()) {
        const age=now-Date.parse(row.checked ?? "");
        if (!(age>=0 && age<=300000)) continue;
        recent++;
        if (row.status==="unavailable") unavailable++;
      }
      return {configured:mappings.size>0,recent,unavailable};
    },
    observations(): Observation[] {
      const rows: Observation[] = [];
      for (const [room, m] of mappings) {
        const add = (kind: Observation["kind"], label: Observation["label"], id?: string) => {
          if (id) rows.push({ room, kind, label, ...(observed.get(id) ?? { status: "unknown", checked: null }) });
        };
        for (const [name,id] of Object.entries(m.lights)) add("light",name as Observation["label"],id);
        for (const [name,id] of Object.entries(m.shades)) add("shade",name as Observation["label"],id);
        add("climate", "Climate", m.climate);
        add("media", "TV", m.tv);
      }
      return rows;
    },
    async snapshot(room: string) {
      const m = mappings.get(room);
      if (!m) return null;
      // Limit bursts, only read this room, and give the entire refresh one deadline.
      const queue = [m.climate, m.tv, ...Object.values(m.lights), ...Object.values(m.shades),
        ...Object.values(m.scenes)].filter((id): id is string => !!id);
      const readings = new Map<string, z.infer<typeof telemetry>>();
      const signal = AbortSignal.timeout(3000);
      async function poll() {
        while (queue.length && !signal.aborted && Date.now() >= retryAt) {
          const id = queue.shift()!;
          const value = await read(id, signal);
          // Unused scenes have no last activation timestamp.
          if (value && value.state !== "unavailable" && (value.state !== "unknown" || id.startsWith("scene."))) {
            readings.set(id, value);
          }
        }
      }
      await Promise.all(Array.from({ length: 4 }, poll));
      if (env.FLEET_URL || experience) {
        const checked = new Date().toISOString();
        for (const id of [m.climate, m.tv, ...Object.values(m.lights), ...Object.values(m.shades)]) {
          if (id) observed.set(id, { status: readings.has(id) ? "online" : "unavailable", checked });
        }
      }
      const group = (items: Record<string, string>) =>
        Object.entries(items).map(([name, id]) => ({ name, state: readings.get(id)?.state ?? null }));
      const climate = readings.get(m.climate ?? "");
      const tv = readings.get(m.tv ?? "") ?? null;
      const temp = climate?.attributes.temperature;
      const title = tv?.attributes.media_title;
      const volume = tv?.attributes.volume_level;
      const available = (a: unknown, allowed: string[]) => allowed.filter(v => Array.isArray(a) && a.includes(v));
      return {
        lights: group(m.lights), shades: group(m.shades), scenes: group(m.scenes),
        tuneByNumber: m.tuneByNumber, channels: Object.keys(m.channels).map(Number),
        climate: climate && typeof temp === "number" && temp >= 10 && temp <= 35 ? {
          temp, mode: climate.state, fan: String(climate.attributes.fan_mode ?? ""),
          modes: available(climate.attributes.hvac_modes, mode.options),
          fans: available(climate.attributes.fan_modes, fan.options),
        } : null,
        tv: tv && { on: tv.state !== "off", title: typeof title === "string" ? title : "Room TV",
          paused: tv.state === "paused",
          volume: typeof volume === "number" && volume >= 0 && volume <= 1 ? Math.round(volume * 100) : null,
          muted: tv.attributes.is_volume_muted === true,
          channel: Number(Object.keys(m.channels).find(n => m.channels[n] === String(tv.attributes.media_content_id)
            || n === String(tv.attributes.media_channel)) ?? (m.tuneByNumber ? tv.attributes.media_channel ?? tv.attributes.media_content_id : null)) || null },
      };
    },
    async send(room: string, command: Command, stayId?:string) {
      const m = mappings.get(room);
      if (!m) return false;
      const [id, action, data] = service(m, command);
      if (!id) return false;
      const matches = expected(command);
      try {
        await call("services/" + id.split(".")[0] + "/" + action, { entity_id: id, ...data });
      } catch (error) {
        if (matches) {
          experience?.begin("room",id,matches,room,undefined,stayId);
          experience?.finish("room",id,false);
        }
        throw error;
      }
      if (matches) experience?.begin("room",id,matches,room,
        async()=>!!(await read(id,AbortSignal.timeout(3000),true)),stayId);
      return true;
    },
  };
}

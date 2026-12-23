import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Device, DeviceEvent, EventLevel, EventType, StoreData } from "./types.js";

/** Oldest events are dropped past this many; enough for weeks of status changes on a site. */
export const MAX_EVENTS = 5000;

/**
 * Device inventory and event log in one JSON file. Every mutation goes through a promise-chain
 * mutex and an atomic temp-file rename, so concurrent API calls and the poller never interleave
 * read-modify-write cycles and a crash never leaves a torn file.
 */
export class DeviceStore {
  private data: StoreData = { devices: [], events: [], networks: [], expected: [], arrivals: [] };
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  async load(): Promise<void> {
    try {
      const raw = await fs.readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<StoreData>;
      this.data = {
        devices: parsed.devices ?? [], events: parsed.events ?? [],
        networks: parsed.networks ?? [], expected: parsed.expected ?? [], arrivals: parsed.arrivals ?? [],
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  devices(): Device[] {
    return this.data.devices;
  }

  setup(): Pick<StoreData, "networks" | "expected" | "arrivals"> {
    const { networks, expected, arrivals } = this.data;
    return { networks, expected, arrivals };
  }

  get(id: string): Device | undefined {
    return this.data.devices.find((d) => d.id === id);
  }

  /** Accepts an id, IP, MAC, exact name or room number — what a support engineer types. */
  resolve(ref: string): Device | undefined {
    const r = ref.trim();
    const lower = r.toLowerCase();
    return (
      this.get(r) ??
      this.data.devices.find((d) => d.ip === r) ??
      this.data.devices.find((d) => d.mac?.toLowerCase() === lower) ??
      this.data.devices.find((d) => d.name.toLowerCase() === lower) ??
      this.data.devices.find((d) => d.roomNumber === r)
    );
  }

  events(filter: { deviceId?: string; limit?: number } = {}): DeviceEvent[] {
    const list = filter.deviceId
      ? this.data.events.filter((e) => e.deviceId === filter.deviceId)
      : this.data.events;
    return list.slice(-(filter.limit ?? 200)).reverse();
  }

  /** Run a mutation under the lock and persist the result. */
  mutate<T>(fn: (data: StoreData) => T): Promise<T> {
    const run = async () => {
      const result = fn(this.data);
      if (this.data.events.length > MAX_EVENTS) {
        this.data.events = this.data.events.slice(-MAX_EVENTS);
      }
      await this.persist();
      return result;
    };
    const scheduled = this.queue.then(run, run);
    this.queue = scheduled.then(
      () => undefined,
      () => undefined,
    );
    return scheduled;
  }

  log(
    data: StoreData,
    entry: { deviceId?: string; level?: EventLevel; type: EventType; message: string },
  ): DeviceEvent {
    const event: DeviceEvent = {
      id: randomUUID(),
      at: new Date().toISOString(),
      level: entry.level ?? "info",
      type: entry.type,
      message: entry.message,
      ...(entry.deviceId ? { deviceId: entry.deviceId } : {}),
    };
    data.events.push(event);
    return event;
  }

  private async persist(): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(this.data, null, 2), "utf8");
    await fs.rename(tmp, this.filePath);
  }
}

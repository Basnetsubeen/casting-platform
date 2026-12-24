import { randomUUID } from "node:crypto";
import { ADAPTERS, actionsFor, adaptersFor, UnknownActionError, type ActionResult, type Adapter, type AdapterContext, type ProbeResult } from "./adapters/index.js";
import { mapLimit, ping } from "./net.js";
import type { DeviceStore } from "./store.js";
import {
  DEFAULT_BRAND,
  normalizeMac,
  type CheckResult,
  type Device,
  type DeviceCreate,
  type DeviceStatus,
  type DeviceUpdate,
} from "./types.js";

export interface ProbeOutcome {
  status: DeviceStatus;
  checks: CheckResult[];
  info: ProbeResult["info"];
  state: ProbeResult["state"];
}

/**
 * offline  — nothing answered at all.
 * degraded — the device is on the network but a control path is broken (an admin must act).
 * online   — every applicable check passed.
 */
export function deriveStatus(checks: CheckResult[]): DeviceStatus {
  const reachable = checks.find((c) => c.id === "reachability");
  const anyOk = checks.some((c) => c.ok === true);
  if (!anyOk && reachable?.ok !== true) return "offline";
  if (checks.some((c) => c.ok === false)) return "degraded";
  return "online";
}

const LOST = "Another device uses its last known address.";

export class DeviceNotFoundError extends Error {}
export class DuplicateDeviceError extends Error {}

export class Monitor {
  private timer: NodeJS.Timeout | null = null;
  private sweeping = false;

  constructor(
    private readonly store: DeviceStore,
    private readonly ctx: AdapterContext,
    private readonly adapters: Adapter[] = ADAPTERS,
  ) {}

  async probe(device: Device): Promise<ProbeOutcome> {
    if (device.addressLost) {
      const check: CheckResult = { id: "reachability", label: "Network reachability", ok: false, detail: LOST, hint: "Check the device is powered and connected. It is found again by its MAC address." };
      return { status: "offline", checks: [check], info: {}, state: { nowPlaying: null, volume: null, power: null, wifiSignal: null } };
    }
    const [pingResult, ...adapterResults] = await Promise.all([
      ping(this.ctx.runner, device.ip),
      ...adaptersFor(device, this.adapters).map((a) =>
        a.probe(device, this.ctx).catch(
          (error): ProbeResult => ({
            checks: [{ id: `${a.id}-error`, label: a.label, ok: false, detail: `Probe failed: ${(error as Error).message}` }],
          }),
        ),
      ),
    ]);
    const adapterChecks = adapterResults.flatMap((r) => r.checks);
    const servicesAnswer = adapterChecks.some((c) => c.ok === true);
    const reachability: CheckResult = pingResult.ok
      ? { id: "reachability", label: "Network reachability", ok: true, detail: `Answers ping${pingResult.rttMs !== undefined ? ` in ${pingResult.rttMs} ms` : ""}.` }
      : servicesAnswer
        ? { id: "reachability", label: "Network reachability", ok: true, detail: "Ping is blocked, but the device's services answer." }
        : {
            id: "reachability",
            label: "Network reachability",
            ok: false,
            detail: `No answer from ${device.ip}.`,
            hint: "Check the device is powered (not in deep standby), plugged into the TV network, and that its IP has not changed (DHCP reservation recommended).",
          };
    const checks = [reachability, ...adapterChecks];
    return {
      status: deriveStatus(checks),
      checks,
      info: Object.assign({}, ...adapterResults.map((r) => r.info ?? {})),
      state: Object.assign({}, ...adapterResults.map((r) => r.state ?? {})),
    };
  }

  async refresh(id: string): Promise<Device> {
    const device = this.store.get(id);
    if (!device) throw new DeviceNotFoundError(id);
    const outcome = await this.probe(device);
    return this.store.mutate((data) => {
      const current = data.devices.find((d) => d.id === id);
      if (!current) throw new DeviceNotFoundError(id);
      const before = current.state.status;
      const now = new Date().toISOString();
      const { firmware } = outcome.info ?? {};
      if (firmware && firmware !== current.firmware) {
        if (current.firmware) this.store.log(data, { deviceId: id, type: "device", message: `Firmware changed from ${current.firmware} to ${firmware}.` });
        current.firmware = firmware;
      }
      for (const [k, v] of Object.entries(outcome.info ?? {})) {
        // Learned facts fill gaps; they never overwrite what an admin typed.
        if (v && !(current as unknown as Record<string, unknown>)[k]) (current as unknown as Record<string, unknown>)[k] = v;
      }
      current.state = {
        ...current.state,
        ...outcome.state,
        status: outcome.status,
        checks: outcome.checks,
        lastChecked: now,
        ...(outcome.status !== "offline" ? { lastSeen: now } : {}),
      };
      // The first check of a device that works is not news.
      if (before !== outcome.status && !(before === "unknown" && outcome.status === "online")) {
        const failed = outcome.checks.filter((c) => c.ok === false).map((c) => c.label).join(", ");
        const [level, said] = { online: ["info", "Back online"], degraded: ["warn", "Needs attention"], offline: ["error", "Went offline"], unknown: ["warn", "Can’t be checked"] }[outcome.status] as ["info" | "warn" | "error", string];
        this.store.log(data, { deviceId: id, type: "status", level, message: said + (failed && outcome.status !== "online" ? ": " + failed : "") + "." });
      }
      return current;
    });
  }

  async refreshAll(concurrency = 16): Promise<void> {
    const ids = this.store.devices().map((d) => d.id);
    await mapLimit(ids, concurrency, (id) => this.refresh(id).catch(() => undefined));
  }

  start(intervalMs: number): void {
    const sweep = async () => {
      if (this.sweeping) return;
      this.sweeping = true;
      try {
        await this.refreshAll();
      } finally {
        this.sweeping = false;
      }
    };
    void sweep();
    this.timer = setInterval(() => void sweep(), intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async diagnose(id: string): Promise<{ device: Device; checks: CheckResult[]; summary: string; nextStep?: string }> {
    const device = await this.refresh(id);
    const checks = device.state.checks;
    const failed = checks.filter((c) => c.ok === false);
    const summary = failed.length === 0 ? "All checks passed." : `${failed.length} of ${checks.filter((c) => c.ok !== null).length} checks failed.`;
    await this.store.mutate((data) =>
      this.store.log(data, {
        deviceId: id,
        type: "diagnostic",
        level: failed.length ? "warn" : "info",
        message: `Diagnostics: ${summary}${failed[0] ? ` First failure: ${failed[0].label}.` : ""}`,
      }),
    );
    return { device, checks, summary, nextStep: failed[0]?.hint };
  }

  actions(id: string) {
    const device = this.store.get(id);
    if (!device) throw new DeviceNotFoundError(id);
    return actionsFor(device, this.adapters);
  }

  async runAction(id: string, key: string, args: Record<string, string>, actor = "console"): Promise<ActionResult> {
    const device = this.store.get(id);
    if (!device) throw new DeviceNotFoundError(id);
    if (device.addressLost) return { ok: false, message: LOST + " Nothing was sent." };
    const [adapterId, actionId] = key.includes(":") ? key.split(":", 2) : ["", key];
    const available = actionsFor(device, this.adapters);
    const match = available.find((a) => (adapterId ? a.key === key : a.id === actionId));
    if (!match) throw new UnknownActionError(key);
    const adapter = this.adapters.find((a) => a.id === match.adapter)!;
    let result: ActionResult;
    try {
      result = await adapter.run(device, match.id, args, this.ctx);
    } catch (error) {
      if (error instanceof UnknownActionError) throw error;
      result = { ok: false, message: (error as Error).message };
    }
    await this.store.mutate((data) =>
      this.store.log(data, {
        deviceId: id,
        type: "action",
        level: result.ok ? "info" : "warn",
        message: `${match.label} (${actor}): ${result.message}`,
      }),
    );
    return result;
  }

  async create(input: DeviceCreate, actor = "console"): Promise<Device> {
    return this.store.mutate((data) => {
      if (data.devices.some((d) => d.ip === input.ip && !d.addressLost)) throw new DuplicateDeviceError(`A device with IP ${input.ip} already exists.`);
      if (input.mac && data.devices.some((d) => d.mac && d.mac === normalizeMac(input.mac!))) {
        throw new DuplicateDeviceError(`A device with MAC ${input.mac} already exists.`);
      }
      const now = new Date().toISOString();
      const device: Device = {
        id: randomUUID(),
        name: input.name ?? (input.roomNumber ? `Room ${input.roomNumber} ${input.kind === "tv" ? "TV" : "Cast"}` : input.ip),
        kind: input.kind,
        platform: input.platform,
        brand: input.brand || DEFAULT_BRAND[input.platform],
        castBuiltIn: input.castBuiltIn ?? input.platform === "android-tv",
        ip: input.ip,
        ...(input.model ? { model: input.model } : {}),
        ...(input.roomNumber ? { roomNumber: input.roomNumber } : {}),
        ...(input.mac ? { mac: normalizeMac(input.mac) } : {}),
        ...(input.serial ? { serial: input.serial } : {}),
        ...(input.castId ? { castId: input.castId } : {}),
        ...(input.notes ? { notes: input.notes } : {}),
        createdAt: now,
        updatedAt: now,
        state: { status: "unknown", checks: [] },
      };
      data.devices.push(device);
      this.store.log(data, { deviceId: device.id, type: "device", message: `Added by ${actor} (${device.ip}).` });
      return device;
    });
  }

  async update(id: string, patch: DeviceUpdate, actor = "console"): Promise<Device> {
    return this.store.mutate((data) => {
      const device = data.devices.find((d) => d.id === id);
      if (!device) throw new DeviceNotFoundError(id);
      if (patch.ip && data.devices.some((d) => d !== device && d.ip === patch.ip && !d.addressLost)) {
        throw new DuplicateDeviceError(`A device with IP ${patch.ip} already exists.`);
      }
      const changed = Object.keys(patch).filter((k) => (patch as Record<string, unknown>)[k] !== undefined);
      if (patch.ip) delete device.addressLost;
      if (patch.mac) delete device.macSeen;
      Object.assign(device, patch, patch.mac ? { mac: normalizeMac(patch.mac) } : {}, { updatedAt: new Date().toISOString() });
      if (changed.length) this.store.log(data, { deviceId: id, type: "device", message: `Edited by ${actor}: ${changed.join(", ")}.` });
      return device;
    });
  }

  async remove(id: string, actor = "console"): Promise<void> {
    await this.store.mutate((data) => {
      const device = data.devices.find((d) => d.id === id);
      if (!device) throw new DeviceNotFoundError(id);
      data.devices = data.devices.filter((d) => d.id !== id);
      this.store.log(data, { type: "device", message: `${device.name} (${device.ip}) removed by ${actor}.` });
    });
  }

  summary() {
    const devices = this.store.devices();
    const count = <K extends string>(pick: (d: Device) => K) =>
      devices.reduce<Record<string, number>>((acc, d) => {
        const k = pick(d);
        acc[k] = (acc[k] ?? 0) + 1;
        return acc;
      }, {});
    return {
      total: devices.length,
      byStatus: { online: 0, degraded: 0, offline: 0, unknown: 0, ...count((d) => d.state.status) },
      byPlatform: count((d) => d.platform),
      byKind: count((d) => d.kind),
      casting: devices.filter((d) => d.state.nowPlaying).length,
      lastSweep: devices.map((d) => d.state.lastChecked).filter(Boolean).sort().pop() ?? null,
    };
  }
}

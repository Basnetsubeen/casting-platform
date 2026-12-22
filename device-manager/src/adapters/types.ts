import type { CheckResult, Device, DeviceState } from "../types.js";
import type { CommandRunner } from "../runner.js";

export interface AdapterContext {
  runner: CommandRunner;
  adbPath: string;
}

export interface ProbeResult {
  checks: CheckResult[];
  /** Facts learned about the device (only filled-in fields are applied). */
  info?: Partial<Pick<Device, "model" | "firmware" | "serial" | "mac" | "brand">>;
  state?: Partial<Pick<DeviceState, "nowPlaying" | "volume" | "power" | "adbState" | "wifiSignal">>;
}

export interface ActionDef {
  id: string;
  label: string;
  description: string;
  /** Confirm before running (reboots, anything a guest would notice). */
  disruptive?: boolean;
  /** Argument names the action accepts, with a short description each. */
  args?: Record<string, string>;
}

export interface ActionResult {
  ok: boolean;
  message: string;
  /** Text output (logs) or base64 data (screenshots). */
  output?: string;
  contentType?: "text/plain" | "image/png";
}

export interface Adapter {
  id: "cast" | "adb" | "vendor";
  label: string;
  appliesTo(device: Device): boolean;
  probe(device: Device, ctx: AdapterContext): Promise<ProbeResult>;
  actions(device: Device): ActionDef[];
  run(device: Device, actionId: string, args: Record<string, string>, ctx: AdapterContext): Promise<ActionResult>;
}

export class UnknownActionError extends Error {}

import type { Device } from "../types.js";
import { adbAdapter } from "./adb.js";
import { castAdapter } from "./cast.js";
import type { ActionDef, Adapter } from "./types.js";
import { vendorAdapter } from "./vendor.js";

export const ADAPTERS: Adapter[] = [castAdapter, adbAdapter, vendorAdapter];

export function adaptersFor(device: Device, adapters: Adapter[] = ADAPTERS): Adapter[] {
  return adapters.filter((a) => a.appliesTo(device));
}

/** Actions a device supports, keyed `adapter:action` so cast and adb reboots stay distinct. */
export function actionsFor(device: Device, adapters: Adapter[] = ADAPTERS): (ActionDef & { key: string; adapter: string })[] {
  return adaptersFor(device, adapters).flatMap((a) =>
    a.actions(device).map((action) => ({ ...action, key: `${a.id}:${action.id}`, adapter: a.id })),
  );
}

export * from "./types.js";

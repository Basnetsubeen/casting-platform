import { wakeOnLan } from "../net.js";
import type { Platform } from "../types.js";
import { UnknownActionError, type Adapter } from "./types.js";

const VENDOR_SDK: Partial<Record<Platform, string>> = {
  "samsung-tizen": "Samsung LYNK / Tizen hospitality",
  "lg-webos": "LG Pro:Centric",
  philips: "Philips CMND",
};

/**
 * Hospitality TV brands whose control APIs need a vendor partner SDK. Until one is integrated the
 * device is tracked and monitored for reachability, and can be switched on with the standard wake signal.
 * The console says so instead of offering actions that would not work.
 */
export const vendorAdapter: Adapter = {
  id: "vendor",
  label: "Vendor control",
  appliesTo: (d) => d.platform in VENDOR_SDK,
  actions: () => [{ id: "wake", label: "Switch on", description: "Send the wake signal. The TV must allow it in its own menu, and it never answers, so check that it came on." }],
  async probe(device) {
    return {
      checks: [
        {
          id: "vendor-control",
          label: "Vendor control",
          ok: null,
          detail: `${VENDOR_SDK[device.platform]} control is not integrated yet; this TV is monitored for reachability only.`,
        },
      ],
    };
  },
  async run(device, actionId) {
    if (actionId !== "wake") throw new UnknownActionError(actionId);
    if (!device.mac) return { ok: false, message: "The MAC address of this TV isn't known yet. It is read when the TV is on." };
    return wakeOnLan(device.mac, device.ip);
  },
};

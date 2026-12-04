import type { Platform } from "../types.js";
import type { Adapter } from "./types.js";

const VENDOR_SDK: Partial<Record<Platform, string>> = {
  "samsung-tizen": "Samsung LYNK / Tizen hospitality",
  "lg-webos": "LG Pro:Centric",
  philips: "Philips CMND",
};

/**
 * Hospitality TV brands whose control APIs need a vendor partner SDK. Until one is integrated the
 * device is tracked and monitored for reachability, and the console says so instead of offering
 * actions that would not work.
 */
export const vendorAdapter: Adapter = {
  id: "vendor",
  label: "Vendor control",
  appliesTo: (d) => d.platform in VENDOR_SDK,
  actions: () => [],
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
  async run() {
    return { ok: false, message: "Vendor control is not integrated for this brand yet." };
  },
};

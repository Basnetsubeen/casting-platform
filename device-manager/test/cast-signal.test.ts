import { expect, it, vi } from "vitest";
import type { Device } from "../src/types.js";

const net = vi.hoisted(() => ({ open: true, body: {} as unknown, url: "" }));
vi.mock("../src/net.js", () => ({
  tcpOpen: async () => net.open,
  httpJson: async (url: string) => ((net.url = url), { status: 200, body: net.body }),
}));
vi.mock("../src/castv2.js", () => ({ receiverRequest: async () => ({}), activeApp: () => undefined }));
const { castAdapter } = await import("../src/adapters/cast.js");
const probe = () => castAdapter.probe({ ip: "192.0.2.1", platform: "chromecast" } as Device);

it("keeps the Wi-Fi strength a cast device reports, and nothing else about the network", async () => {
  net.body = { wifi: { signal_level: -81, noise_level: -90, ssid: "Private", bssid: "aa:bb" } };
  const result = await probe();
  expect(net.url).toContain("wifi");
  expect(result.state!.wifiSignal).toBe(-81);
  expect(JSON.stringify(result)).not.toMatch(/Private|aa:bb/);
});

it("shows strength as unknown when it is missing, impossible or the device is gone", async () => {
  for (const wifi of [undefined, {}, { signal_level: 0 }, { signal_level: -200 }, { signal_level: "-60" }]) {
    net.body = { wifi };
    expect((await probe()).state!.wifiSignal).toBeNull();
  }
  net.open = false;
  expect((await probe()).state!.wifiSignal).toBeNull();
});

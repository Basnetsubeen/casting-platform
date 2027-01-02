import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";

const asked = vi.hoisted(() => ({ times: 0 }));
// Wi-Fi lost the first question, as it did with two real devices.
vi.mock("multicast-dns", () => ({ default: () => Object.assign(new EventEmitter(), {
  destroy() {},
  query(this: EventEmitter) {
    if (++asked.times < 2) return;
    const name = "Chromecast-1._googlecast._tcp.local";
    this.emit("response", { answers: [{ type: "PTR", name: "_googlecast._tcp.local", data: name }], additionals: [
      { type: "SRV", name, data: { port: 8009, target: "one.local" } }, { type: "TXT", name, data: [Buffer.from("fn=Lobby"), Buffer.from("md=Chromecast")] }, { type: "A", name: "one.local", data: "192.0.2.5" }] });
  } }) }));
vi.mock("node:os", () => ({ default: { networkInterfaces: () => ({ en0: [{ family: "IPv4", internal: false, address: "192.0.2.1" }] }) } }));

it("asks again when the network loses the first question", async () => {
  const { discoverCastDevices } = await import("../src/discovery.js");
  expect(await discoverCastDevices(1300)).toMatchObject([{ name: "Lobby", ip: "192.0.2.5", port: 8009 }]);
});

import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { watchArrival } from "../src/arrival.js";

const create = vi.hoisted(() => vi.fn());
vi.mock("node:dgram", () => ({ createSocket: create }));

function listener() {
  const socket = Object.assign(new EventEmitter(), {
    bind: vi.fn((_opts: unknown, ready: () => void) => ready()),
    addMembership: vi.fn(),
    close: vi.fn(),
  });
  create.mockReturnValue(socket);
  return socket;
}

describe("primary packet observation", () => {
  afterEach(() => { vi.useRealTimers(); create.mockReset(); });

  it("does not mistake bind delays for silence and stops at the first datagram", () => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    const socket = listener();
    socket.bind.mockImplementation((_opts, ready) => { setTimeout(ready, 1000); });
    const observer = watchArrival("rtp://239.2.3.4:5004", "10.0.0.3")!;
    expect(socket.bind.mock.calls[0][0]).toEqual({ address: "239.2.3.4", port: 5004 });
    vi.advanceTimersByTime(2499);
    expect(socket.addMembership).toHaveBeenCalledWith("239.2.3.4", "10.0.0.3");
    expect(observer.silent()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(observer.silent()).toBe(true);
    socket.emit("message", Buffer.alloc(188));
    expect(observer.silent()).toBe(false);
    observer.close();
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it.each(["bind", "membership", "error", "cancel"])("preserves normal grace on %s", mode => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    const socket = listener();
    if (mode === "bind") socket.bind.mockImplementation(() => { throw Error("bind failed"); });
    if (mode === "membership") socket.addMembership.mockImplementation(() => { throw Error("join failed"); });
    const observer = watchArrival("udp://239.1.1.1:1234", "10.0.0.3")!;
    if (mode === "error") socket.emit("error", Error("failed"));
    if (mode === "cancel") observer.close();
    vi.advanceTimersByTime(5000);
    expect(observer.silent()).toBe(false);
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it("keeps tuning if the optional socket cannot be created", () => {
    create.mockImplementation(() => { throw Error("unavailable"); });
    expect(watchArrival("udp://239.1.1.1:1234", "10.0.0.3")).toBeUndefined();
  });

  it("ignores unicast", () => {
    expect(watchArrival("udp://192.0.2.1:5000", "10.0.0.3")).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
  });
});

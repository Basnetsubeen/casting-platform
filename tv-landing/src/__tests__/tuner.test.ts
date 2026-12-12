import { afterEach, describe, expect, it, vi } from "vitest";
import { getTuner } from "../tuner";
import { createHcapTuner, parseSource } from "../tuner/hcap";

afterEach(() => { delete (window as unknown as { hcap?: unknown }).hcap; });

describe("tuner", () => {
  it("getTuner returns the stand-in without window.hcap", () => {
    vi.useFakeTimers();
    const t = getTuner();
    const seen: string[] = [];
    t.subscribe((e) => seen.push(e.type));
    t.tune("udp://239.1.1.5:1234");
    expect(document.body.textContent).toContain("Live TV plays on the hotel TV");
    vi.advanceTimersByTime(500);
    expect(seen).toEqual(["playing"]);
    localStorage.setItem("tuner.fail", "udp://239.1.1.5:1234");
    t.tune("udp://239.1.1.5:1234");
    vi.advanceTimersByTime(500);
    expect(seen).toEqual(["playing", "failed"]);
    t.stop();
    expect(document.body.textContent).not.toContain("Live TV plays");
    localStorage.clear();
    vi.useRealTimers();
  });

  it("splits sources into ip and port and maps rtp", () => {
    expect(parseSource("udp://239.1.1.5:1234")).toEqual({ protocol: "udp", ip: "239.1.1.5", port: 1234 });
    expect(parseSource("rtp://239.1.1.6:5004")?.protocol).toBe("rtp");
    expect(parseSource("http://x")).toBeNull();
  });

  it("hcap tuner calls requestChangeCurrentChannel with the right type", () => {
    const calls: Record<string, unknown>[] = [];
    (window as unknown as { hcap: unknown }).hcap = {
      channel: {
        ChannelType: { IP: "IP" },
        IpBroadcastType: { UDP: "UDP", RTP: "RTP" },
        requestChangeCurrentChannel: (o: Record<string, unknown> & { onSuccess(): void }) => { calls.push(o); o.onSuccess(); },
        stopCurrentChannel: vi.fn(),
      },
    };
    const t = createHcapTuner();
    const seen: string[] = [];
    t.subscribe((e) => seen.push(e.type));
    t.tune("rtp://239.1.1.5:1234");
    expect(calls[0]).toMatchObject({ channelType: "IP", ip: "239.1.1.5", port: 1234, ipBroadcastType: "RTP" });
    expect(seen).toEqual(["playing"]);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { getTuner } from "../tuner";
import { createHcapTuner, parseSource } from "../tuner/hcap";

afterEach(() => { delete (window as unknown as { hcap?: unknown }).hcap; });

describe("tuner", () => {
  it("getTuner returns the stand-in without window.hcap", () => {
    vi.useFakeTimers();
    const t = getTuner();
    const seen: string[] = [];
    const sources: unknown[] = [];
    t.subscribe((e) => { seen.push(e.type); sources.push((e as { source?: string }).source); });
    t.tune("udp://239.1.1.5:1234");
    expect(document.body.textContent).toContain("Live TV plays on the hotel TV");
    vi.advanceTimersByTime(500);
    expect(seen).toEqual(["playing"]);
    localStorage.setItem("tuner.fail", "udp://239.1.1.5:1234");
    t.tune("udp://239.1.1.5:1234");
    vi.advanceTimersByTime(500);
    expect(seen).toEqual(["playing", "failed"]);
    expect(sources).toEqual(["udp://239.1.1.5:1234", "udp://239.1.1.5:1234"]);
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
    const sources: unknown[] = [];
    t.subscribe((e) => { seen.push(e.type); sources.push((e as { source?: string }).source); });
    t.tune("rtp://239.1.1.5:1234");
    expect(calls[0]).toMatchObject({ channelType: "IP", ip: "239.1.1.5", port: 1234, ipBroadcastType: "RTP" });
    expect(seen).toEqual(["playing"]);
  });

  describe("hcap tune timeout", () => {
    const setup = () => {
      vi.useFakeTimers();
      const calls: { onSuccess(): void; onFailure(): void }[] = [];
      const stop = vi.fn();
      (window as unknown as { hcap: unknown }).hcap = {
        channel: { ChannelType: { IP: "IP" }, IpBroadcastType: { UDP: "UDP", RTP: "RTP" }, requestChangeCurrentChannel: (o: never) => { calls.push(o); }, stopCurrentChannel: stop },
      };
      const t = createHcapTuner();
      const seen: unknown[] = [];
      t.subscribe((e) => seen.push(e));
      return { t, calls, seen };
    };
    afterEach(() => vi.useRealTimers());

    it("no callback within 10 s fails once with no_signal", () => {
      const { t, seen } = setup();
      t.tune("udp://239.1.1.5:1234");
      vi.advanceTimersByTime(9_999);
      expect(seen).toEqual([]);
      vi.advanceTimersByTime(30_000);
      expect(seen).toEqual([{ type: "failed", reason: "no_signal", source: "udp://239.1.1.5:1234" }]);
    });

    it("a callback before 10 s means no timeout event", () => {
      const { t, calls, seen } = setup();
      t.tune("udp://239.1.1.5:1234");
      vi.advanceTimersByTime(5_000);
      calls[0].onSuccess();
      vi.advanceTimersByTime(20_000);
      expect(seen.map((e) => (e as { type: string }).type)).toEqual(["playing"]);
    });

    it("a late callback after the timeout, or a second callback, emits nothing more", () => {
      const { t, calls, seen } = setup();
      t.tune("udp://239.1.1.5:1234");
      vi.advanceTimersByTime(10_000);
      calls[0].onSuccess();
      calls[0].onFailure();
      expect(seen).toEqual([{ type: "failed", reason: "no_signal", source: "udp://239.1.1.5:1234" }]);
      t.tune("udp://239.1.1.6:1234");
      calls[1].onSuccess();
      calls[1].onFailure();
      expect(seen.slice(1)).toEqual([{ type: "playing", source: "udp://239.1.1.6:1234" }]);
    });

    it("stop() or a retune before 10 s cancels the old timer", () => {
      const { t, seen } = setup();
      t.tune("udp://239.1.1.5:1234");
      t.stop();
      vi.advanceTimersByTime(20_000);
      expect(seen).toEqual([]);
      t.tune("udp://239.1.1.5:1234");
      vi.advanceTimersByTime(6_000);
      t.tune("udp://239.1.1.6:1234");
      vi.advanceTimersByTime(6_000);
      expect(seen).toEqual([]);
      vi.advanceTimersByTime(5_000);
      expect(seen).toEqual([{ type: "failed", reason: "no_signal", source: "udp://239.1.1.6:1234" }]);
    });
  });
});

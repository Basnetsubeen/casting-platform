// NOTE: every hcap.* name below (channel.requestChangeCurrentChannel, ChannelType.IP, IpBroadcastType.UDP/RTP,
// channel.stopCurrentChannel) must be confirmed against LG's Pro:Centric HCAP SDK before shipping to hardware.
// Keep every hcap reference in this file.
import type { Tuner, TunerEvent } from "./types";

type Hcap = {
  channel: {
    ChannelType: { IP: unknown };
    IpBroadcastType: { UDP: unknown; RTP: unknown };
    requestChangeCurrentChannel(o: { channelType: unknown; ip: string; port: number; ipBroadcastType: unknown; onSuccess: () => void; onFailure: (e?: unknown) => void }): void;
    stopCurrentChannel(o: { onSuccess?: () => void; onFailure?: () => void }): void;
  };
};
const api = () => (window as unknown as { hcap: Hcap }).hcap;

/** "udp://239.1.1.5:1234" -> its protocol, group and port. Sources are validated and normalised by the backend. */
export function parseSource(source: string) {
  const m = /^(udp|rtp):\/\/(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(source);
  return m ? { protocol: m[1] as "udp" | "rtp", ip: m[2], port: Number(m[3]) } : null;
}

export function createHcapTuner(): Tuner {
  const listeners = new Set<(e: TunerEvent) => void>();
  const emit = (e: TunerEvent) => listeners.forEach((cb) => cb(e));
  let generation = 0; // a late answer for an abandoned tune must not reach the screen
  return {
    tune(source) {
      const mine = ++generation;
      const s = parseSource(source);
      if (!s) return void queueMicrotask(() => mine === generation && emit({ type: "failed", reason: "tune_failed", source }));
      const { channel } = api();
      channel.requestChangeCurrentChannel({
        channelType: channel.ChannelType.IP,
        ip: s.ip,
        port: s.port,
        ipBroadcastType: s.protocol === "rtp" ? channel.IpBroadcastType.RTP : channel.IpBroadcastType.UDP,
        onSuccess: () => mine === generation && emit({ type: "playing", source }),
        onFailure: () => mine === generation && emit({ type: "failed", reason: "tune_failed", source }),
      });
    },
    stop() {
      generation++;
      api().channel.stopCurrentChannel({});
    },
    subscribe(cb) {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
  };
}

/** True on an LG Pro:Centric TV. */
export const hasHcap = () => "hcap" in window;

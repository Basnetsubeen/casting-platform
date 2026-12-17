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
const TUNE_TIMEOUT_MS = 10_000; // HCAP can answer neither way on a dead stream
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
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    tune(source) {
      const mine = ++generation;
      clearTimeout(timer);
      const s = parseSource(source);
      if (!s) return void queueMicrotask(() => mine === generation && emit({ type: "failed", reason: "tune_failed", source }));
      const { channel } = api();
      let settled = false; // one answer per tune: drop HCAP's late or repeated callbacks
      const settle = (e: TunerEvent) => { if (settled || mine !== generation) return; settled = true; clearTimeout(timer); emit(e); };
      timer = setTimeout(() => settle({ type: "failed", reason: "no_signal", source }), TUNE_TIMEOUT_MS);
      channel.requestChangeCurrentChannel({
        channelType: channel.ChannelType.IP,
        ip: s.ip,
        port: s.port,
        ipBroadcastType: s.protocol === "rtp" ? channel.IpBroadcastType.RTP : channel.IpBroadcastType.UDP,
        onSuccess: () => settle({ type: "playing", source }),
        onFailure: () => settle({ type: "failed", reason: "tune_failed", source }),
      });
    },
    stop() {
      generation++;
      clearTimeout(timer);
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

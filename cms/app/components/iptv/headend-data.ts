import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api";
import { backendUrl } from "../../lib/cms-config";
import { useCmsAuth } from "../../providers/CmsAuthProvider";

export type System = "DVBT" | "DVBT2" | "DVBC" | "DVBS" | "DVBS2";
/** Frequency in kHz and symbol rate a second, as the headend service keeps them. Forms show MHz and thousands. */
export type Tuning = { system: System; frequency: number; bandwidth?: 6 | 7 | 8; plp?: number; symbolRate?: number; modulation?: string; polarisation?: "H" | "V" | "L" | "R"; satellite?: number; lnb?: string; streamId?: number };
export type Source = { type: "tuner"; adapter: number; frontend: number; tuning: Tuning } | { type: "ip"; address: string; port: number; rtp: boolean; interfaceName: string | null };
export type Signal = { id: string; name: string; enabled: boolean; source: Source };
export type Found = { sid: number; name: string; provider: string; kind: "TV" | "RADIO" | "DATA"; scrambled: boolean; video: "h264" | "h265" | "mpeg2" | "other" | null; audio: string[]; number: number | null; state?: State; bitrate?: number };
type State = "ok" | "no-signal" | "missing" | "silent" | "scrambled";
export type Check = { id: "lock" | "pat" | "continuity" | "pmt" | "pid" | "transport"; ok: boolean; count?: number };
export type LiveSignal = { id: string; state: string; restarts: number; signal: { strength: number; quality: number } | null; bitrate: number; cam: { ready: boolean; name: string | null } | null; checks: Check[]; networkName: string | null; services: Found[] };
export type Tuner = { adapter: number; frontend: number; name: string; systems: System[]; cardSlot: boolean };
export type Search = { running: boolean; stopped: boolean; done: number; total: number; tuner: { adapter: number; frontend: number }; found: { tuning: Tuning; mux: { networkName: string | null; services: Found[] } }[] };
export type Channel = { id: string; name: string; inputId: string; sid: number; address: string; port: number; backup: { inputId: string; sid: number } | null; channel: { id: string; number: number; name: string; isActive: boolean } | null };
export type Output = { interfaceName: string | null; ttl?: number; rtp: boolean; networkId?: number; networkName?: string; provider?: string };
export type Headend = {
  version: number; output: Output; inputs: Signal[]; services: Channel[];
  live: { engine: string | null; sending: boolean; tuners: Tuner[]; scan: Search | null; inputs: LiveSignal[]; services: { id: string; on: "main" | "backup"; state: State; bitrate: number; moves: number; programmes: number }[] } | null;
};
export type Point = { t: number; strength: number | null; quality: number | null; errors: number; mbps: number; ok: boolean };

export const SYSTEMS: Record<System, string> = { DVBT2: "Aerial (DVB-T2)", DVBT: "Aerial (DVB-T)", DVBC: "Cable (DVB-C)", DVBS2: "Satellite (DVB-S2)", DVBS: "Satellite (DVB-S)" };
export const satellite = (s: System) => s === "DVBS" || s === "DVBS2";
export const aerial = (s: System) => s === "DVBT" || s === "DVBT2";
const LIVE: Record<string, [string, "online" | "degraded" | "offline" | "unknown"]> = {
  ok: ["Receiving", "online"], starting: ["Starting", "unknown"], off: ["Switched off", "unknown"], "no-signal": ["No signal", "offline"], "no-data": ["Signal, but no TV data", "offline"],
  "no-tuner": ["Tuner not connected", "offline"], "no-port": ["Port is down", "offline"], failed: ["Restarting", "offline"], "no-engine": ["Receiver missing", "offline"],
};
const ON_AIR: Record<string, [string, "online" | "degraded" | "offline" | "unknown"]> = {
  ok: ["On air", "online"], "no-signal": ["No signal", "offline"], missing: ["Not in the signal", "offline"], silent: ["No picture or sound", "offline"], scrambled: ["Locked, needs a TV card", "degraded"],
};
export const signalState = (s?: string) => (s && LIVE[s]) || (["Not known", "unknown"] as const);
export const channelState = (s?: string) => (s && ON_AIR[s]) || (["Not known", "unknown"] as const);
export const CHECKS: Record<Check["id"], [string, string]> = {
  lock: ["Locked to the signal", "Check the aerial cable, the dish or the frequency."],
  pat: ["Channel list arrives in time", "The list of channels is missing or late. Check the signal quality."],
  pmt: ["Channel details arrive in time", "TVs change channel slowly or fail when these are late."],
  pid: ["Picture and sound arrive", "A channel in use has stopped sending."],
  continuity: ["No lost packets", "Lost packets cause blocks on screen. Check cables, connectors and signal level."],
  transport: ["No damaged packets", "The signal is too weak or too strong. Check the level at the tuner."],
};
export const VIDEO = { h264: "H.264", h265: "H.265", mpeg2: "MPEG-2", other: "Other" };
export const mbps = (bits?: number) => (bits ? (bits / 1e6).toFixed(1) + " Mbps" : "—");
export function sourceName(s: Source, tuners: Tuner[] = []): string {
  if (s.type === "ip") return `IP ${s.address}, port ${s.port}`;
  const t = s.tuning, name = tuners.find((x) => x.adapter === s.adapter && x.frontend === s.frontend)?.name ?? "Tuner " + (s.adapter + 1);
  return `${name}, ${place(t)}`;
}
export const place = (t: Tuning) => `${t.frequency / 1000} MHz${satellite(t.system) ? " " + (t.polarisation ?? "H") : ""}`;
export const tunerKey = (t: { adapter: number; frontend: number }) => t.adapter + "/" + t.frontend;
/** Not randomUUID: browsers offer that only on HTTPS pages, and a console can be opened over HTTP. */
export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");

/** The headend's settings with its live readings, read again every few seconds. */
export function useHeadend() {
  const { token, can } = useCmsAuth();
  const [data, setData] = useState<Headend>(), [error, setError] = useState("");
  const load = useCallback(async () => {
    if (!token) return;
    try { setData(await api<Headend>(token, "/api/headend")); setError(""); } catch (e) { setError((e as Error).message); }
  }, [token]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (document.visibilityState !== "hidden") void load(); }, 4_000);
    return () => clearInterval(timer);
  }, [load]);
  const send = async (method: string, path: string, body?: unknown) => { const next = await api<Headend>(token!, "/api/headend" + path, { method, body }); setData(next); return next; };
  const save = (change: Partial<Pick<Headend, "output" | "inputs">>) => send("PUT", "", { version: data!.version, output: data!.output, inputs: data!.inputs, ...change });
  return { data, error, load, send, save, token: token!, manage: can("config.manage") };
}
export type Use = ReturnType<typeof useHeadend>;

export async function download(token: string, file: string) {
  const res = await fetch(`${backendUrl}/api/admin/iptv/export/${file}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error("The file couldn’t be made. Try again.");
  const url = URL.createObjectURL(await res.blob()), a = document.createElement("a");
  a.href = url; a.download = file; a.click();
  URL.revokeObjectURL(url);
}

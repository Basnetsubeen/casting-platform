import { useEffect, useState } from "react";
import type { SystemInfo } from "../hooks/useSystemInfo";
import type { PmsStatus } from "./pms/types";
import { backendUrl } from "../lib/cms-config";

type Health = { status: "healthy" | "unhealthy" | "unchecked" };
type Lineup = {
  probeStale: boolean;
  channels: {
    name: string;
    isActive: boolean;
    kind: "TV" | "RADIO";
    health: { primary: Health; backup: Health | null; preferred: "primary" | "backup" };
  }[];
};
type Rooms = { roomNumber: string; requests: { id: string; title: string; createdAt: string }[] }[];
type Snapshot = {
  info: SystemInfo | null;
  pms: PmsStatus | null;
  lineup: Lineup | null;
  rooms: Rooms | null;
  at: number;
};

// Run at most one poll at a time, suspend in background tabs, and never
// substitute a healthy reading for an unavailable service.
export function usePropertyPulse(token: string, content: boolean, guest: boolean) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [busy, setBusy] = useState(false);
  const [rate, setRate] = useState(30);
  const [revision, bump] = useState(0);
  const [samples, record] = useState<{ at: number; heap: number; casts: number }[]>([]);
  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    let request: AbortController | undefined;
    const poll = async () => {
      if (stopped || document.hidden || request) return;
      window.clearTimeout(timer);
      const control = new AbortController();
      request = control;
      const timeout = window.setTimeout(() => control.abort(), 10000);
      setBusy(true);
      async function read<T>(path: string): Promise<T | null> {
        try {
          const r = await fetch(backendUrl + path, {
            headers: { Authorization: "Bearer " + token },
            cache: "no-store",
            signal: control.signal,
          });
          return r.ok ? ((await r.json()) as T) : null;
        } catch {
          return null;
        }
      }
      const [info, pms, lineup, rooms] = await Promise.all([
        read<SystemInfo>("/api/ops/system-info"),
        read<PmsStatus>("/api/pms/status"),
        content ? read<Lineup>("/api/admin/iptv/channels") : null,
        guest ? read<Rooms>("/api/ops/tablets") : null,
      ]);
      window.clearTimeout(timeout);
      request = undefined;
      if (stopped) return;
      const at = Date.now();
      setSnapshot({ info, pms, lineup, rooms, at });
      setBusy(false);
      if (info)
        record((history) => [
          ...history.slice(-29),
          { at, heap: info.runtimeMemory.heapUsed / 1048576, casts: info.hotelData.activeCastSessions },
        ]);
      if (rate) timer = window.setTimeout(poll, rate * 1000);
    };
    const resume = () => {
      if (rate) void poll();
    };
    void poll();
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    return () => {
      stopped = true;
      request?.abort();
      window.clearTimeout(timer);
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [token, rate, revision, content, guest]);
  return { snapshot, busy, rate, setRate, samples, refresh: () => bump((n) => n + 1) };
}

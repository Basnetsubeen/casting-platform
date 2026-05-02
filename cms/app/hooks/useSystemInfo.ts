"use client";

import { useEffect, useState } from "react";
import { backendUrl } from "../lib/cms-config";

export type SystemInfo = {
  release: string;
  process: { uptimeSeconds: number; node: string; pid: number };
  host: {
    platform: string;
    hostname: string;
    loadAvg: number[];
    memory: { totalBytes: number; freeBytes: number };
  };
  runtimeMemory: { rss: number; heapUsed: number; heapTotal: number };
  hotelData: {
    roomCount: number;
    activeCastSessions: number;
    roomsWithGuestName: number;
  };
  castingProxyConfiguredUrl: string;
};

export function useSystemInfo(token: string | null, pollMs = 15000) {
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;

    const load = () => {
      fetch(`${backendUrl}/api/ops/system-info`, {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then((r) => {
          if (!r.ok) throw new Error(String(r.status));
          return r.json();
        })
        .then((d: SystemInfo) => {
          if (!cancelled) {
            setInfo(d);
            setError(null);
          }
        })
        .catch(() => {
          if (!cancelled) setError("Could not load system info");
        });
    };

    load();
    const id = setInterval(load, pollMs);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [token, pollMs]);

  return { info, error };
}

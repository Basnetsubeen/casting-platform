"use client";

import { useEffect, useState } from "react";
import { backendUrl } from "../lib/cms-config";

export type ActiveSessionRow = {
  guestSessionId: string;
  guestDeviceId: string;
  roomNumber: string;
  chromecastIp: string;
  createdAt: string;
  expiresAt: string;
};

export function useCastSessions(token: string | null, pollMs = 10000) {
  const [sessions, setSessions] = useState<ActiveSessionRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;

    const load = () => {
      fetch(`${backendUrl}/api/ops/active-sessions`, {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then((r) => {
          if (!r.ok) throw new Error(String(r.status));
          return r.json();
        })
        .then((d: ActiveSessionRow[]) => {
          if (!cancelled) {
            setSessions(Array.isArray(d) ? d : []);
            setError(null);
          }
        })
        .catch(() => {
          if (!cancelled) setError("Could not load sessions");
        });
    };

    load();
    const id = setInterval(load, pollMs);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [token, pollMs]);

  return { sessions, error };
}

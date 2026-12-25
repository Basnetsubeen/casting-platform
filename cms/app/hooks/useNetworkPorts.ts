"use client";

import { useCallback, useEffect, useState } from "react";
import { backendUrl } from "../lib/cms-config";

export type PortRole = "WAN" | "HOTSPOT" | "VLAN_TRUNK" | "CORPORATE" | "SPARE" | "IPTV" | "PMS" | "LAN" | "MGMT" | "PAIR";
export type PortMode = "ACCESS" | "TRUNK";

export type PortConfig = {
  portId: string;
  interfaceName: string;
  role: PortRole;
  mode: PortMode;
  vlanIds: number[];
};

type PortsConfig = { ports: PortConfig[] };

export function useNetworkPorts(token: string | null) {
  const [ports, setPorts] = useState<PortConfig[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingPortId, setSavingPortId] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!token) return;
    setLoadError(null);
    try {
      const res = await fetch(`${backendUrl}/api/network/ports`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error("Load failed");
      const data: PortsConfig = await res.json();
      setPorts(data.ports);
    } catch {
      setLoadError("Network configuration service unavailable.");
    } finally {
      setLoaded(true);
    }
  }, [token]);

  useEffect(() => {
    load();
  }, [load]);

  const savePort = useCallback(
    async (
      portId: string,
      update: { role: PortRole; mode: PortMode; vlanIds: number[] },
    ): Promise<boolean> => {
      if (!token) return false;
      setSavingPortId(portId);
      setRowErrors((prev) => ({ ...prev, [portId]: "" }));
      try {
        const res = await fetch(`${backendUrl}/api/network/ports/${portId}`, {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(update),
        });
        const data = await res.json();
        if (!res.ok) {
          const message =
            typeof data?.message === "string" ? data.message : "Could not save port.";
          setRowErrors((prev) => ({ ...prev, [portId]: message }));
          return false;
        }
        setPorts((data as PortsConfig).ports);
        return true;
      } catch {
        setRowErrors((prev) => ({
          ...prev,
          [portId]: "Network configuration service unavailable.",
        }));
        return false;
      } finally {
        setSavingPortId(null);
      }
    },
    [token],
  );

  return { ports, loaded, loadError, savingPortId, rowErrors, savePort };
}

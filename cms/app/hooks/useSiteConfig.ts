"use client";

import { useCallback, useEffect, useState } from "react";
import { backendUrl } from "../lib/cms-config";

export type SitePayload = {
  managementNetwork?: {
    address?: string;
    netmask?: string;
    gateway?: string;
    dnsPrimary?: string;
    dnsSecondary?: string;
  };
  iptvNetwork?: {
    address?: string;
    netmask?: string;
    gateway?: string;
    dhcpMin?: string;
    dhcpMax?: string;
    leaseSeconds?: number;
    dhcpEnabled?: boolean;
  };
  hotspot?: {
    portalTitle?: string;
    welcomeText?: string;
  };
  tvInventory?: {
    vendor: string;
    modelCode: string;
    cloneZipName?: string;
    firmwareNote?: string;
  }[];
  modules?: Record<string, boolean>;
};

export function useSiteConfig(token: string | null) {
  const [payload, setPayload] = useState<SitePayload>({});
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    fetch(`${backendUrl}/api/admin/site-config`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("Load failed"))))
      .then((d: { payload?: SitePayload }) => {
        if (!cancelled) {
          setPayload((d.payload as SitePayload) ?? {});
          setLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const save = useCallback(async () => {
    if (!token) return false;
    setSaving(true);
    setSaveMessage(null);
    try {
      const res = await fetch(`${backendUrl}/api/admin/site-config`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(await res.text());
      setSaveMessage("Saved.");
      return true;
    } catch (e) {
      setSaveMessage("Could not save. Check API logs.");
      return false;
    } finally {
      setSaving(false);
    }
  }, [token, payload]);

  return {
    payload,
    setPayload,
    loaded,
    saving,
    saveMessage,
    save,
  };
}

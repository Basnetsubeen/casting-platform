"use client";

import { useCallback, useEffect, useState } from "react";
import { backendUrl } from "../lib/cms-config";

export function useCmsData(token: string | null) {
  const [menus, setMenus] = useState<any[]>([]);
  const [services, setServices] = useState<any[]>([]);
  const [pages, setPages] = useState<any[]>([]);
  const [schedules, setSchedules] = useState<any[]>([]);
  const [media, setMedia] = useState<any[]>([]);

  const reloadMenus = useCallback(async () => {
    try {
      const res = await fetch(`${backendUrl}/api/admin/menus`, { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setMenus(await res.json());
    } catch (e) {
      console.error(e);
    }
  }, [token]);

  const loadAllData = useCallback(async () => {
    try {
      const [
        menusRes,
        servicesRes,
        pagesRes,
        schedulesRes,
        mediaRes,
      ] = await Promise.all([
        fetch(`${backendUrl}/api/admin/menus`, { headers: { Authorization: `Bearer ${token}` } }),
        fetch(`${backendUrl}/api/services`),
        fetch(`${backendUrl}/api/admin/pages`, { headers: { Authorization: `Bearer ${token}` } }),
        fetch(`${backendUrl}/api/schedules`),
        fetch(`${backendUrl}/api/media`),
      ]);
      if (menusRes.ok) setMenus(await menusRes.json());
      if (servicesRes.ok) setServices(await servicesRes.json());
      if (pagesRes.ok) setPages(await pagesRes.json());
      if (schedulesRes.ok) setSchedules(await schedulesRes.json());
      if (mediaRes.ok) setMedia(await mediaRes.json());
    } catch (error) {
      console.error("Data load error:", error);
    }
  }, [token]);

  useEffect(() => {
    if (!token) return;
    loadAllData();
    const interval = setInterval(loadAllData, 15000);
    return () => clearInterval(interval);
  }, [token, loadAllData]);

  return {
    menus,
    services,
    pages,
    schedules,
    media,
    reloadMenus,
    loadAllData,
  };
}

"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import { backendUrl } from "../lib/cms-config";

export function useCmsData(token: string | null) {
  const [menus, setMenus] = useState<any[]>([]);
  const [announcements, setAnnouncements] = useState<any[]>([]);
  const [services, setServices] = useState<any[]>([]);
  const [pages, setPages] = useState<any[]>([]);
  const [schedules, setSchedules] = useState<any[]>([]);
  const [media, setMedia] = useState<any[]>([]);
  const [newAnnouncement, setNewAnnouncement] = useState({
    title: "",
    message: "",
    priority: "NORMAL",
  });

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
        announcementsRes,
        servicesRes,
        pagesRes,
        schedulesRes,
        mediaRes,
      ] = await Promise.all([
        fetch(`${backendUrl}/api/admin/menus`, { headers: { Authorization: `Bearer ${token}` } }),
        fetch(`${backendUrl}/api/announcements`),
        fetch(`${backendUrl}/api/services`),
        fetch(`${backendUrl}/api/admin/pages`, { headers: { Authorization: `Bearer ${token}` } }),
        fetch(`${backendUrl}/api/schedules`),
        fetch(`${backendUrl}/api/media`),
      ]);
      if (menusRes.ok) setMenus(await menusRes.json());
      if (announcementsRes.ok)
        setAnnouncements(await announcementsRes.json());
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

  const [announcementError, setAnnouncementError] = useState<string | null>(null);
  const failed = (e: unknown) => setAnnouncementError(e instanceof Error ? e.message : "Something went wrong. Try again.");

  const handleAddAnnouncement = async () => {
    if (!token || !newAnnouncement.title) return;
    setAnnouncementError(null);
    try {
      const a = await api<Record<string, unknown>>(token, "/api/announcements", { method: "POST", body: newAnnouncement });
      setAnnouncements((prev) => [...prev, a]);
      setNewAnnouncement({ title: "", message: "", priority: "NORMAL" });
    } catch (e) {
      failed(e);
    }
  };

  const handleDeleteAnnouncement = async (id: string) => {
    if (!token) return;
    setAnnouncementError(null);
    try {
      await api(token, `/api/announcements/${id}`, { method: "DELETE" });
      setAnnouncements((prev) => prev.filter((a) => a.id !== id));
    } catch (e) {
      failed(e);
      void loadAllData();
    }
  };

  return {
    menus,
    announcements,
    services,
    pages,
    schedules,
    media,
    newAnnouncement,
    setNewAnnouncement,
    reloadMenus,
    loadAllData,
    handleAddAnnouncement,
    handleDeleteAnnouncement,
    announcementError,
  };
}

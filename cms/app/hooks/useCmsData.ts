"use client";

import { useCallback, useEffect, useState } from "react";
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

  const handleAddAnnouncement = async () => {
    if (!token || !newAnnouncement.title) return;
    try {
      const res = await fetch(`${backendUrl}/api/announcements`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(newAnnouncement),
      });
      if (res.ok) {
        const a = await res.json();
        setAnnouncements((prev) => [...prev, a]);
        setNewAnnouncement({ title: "", message: "", priority: "NORMAL" });
      }
    } catch (error) {
      console.error("Error adding announcement:", error);
    }
  };

  const handleDeleteAnnouncement = async (id: string) => {
    if (!token) return;
    try {
      const res = await fetch(`${backendUrl}/api/announcements/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setAnnouncements((prev) => prev.filter((a) => a.id !== id));
      }
    } catch (error) {
      console.error("Error deleting announcement:", error);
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
  };
}

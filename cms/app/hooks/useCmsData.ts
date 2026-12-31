"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";

export function revision(row: { updatedAt: string }) {
  return "?revision=" + encodeURIComponent(row.updatedAt);
}

// Only read the collection this page needs. Older polls must never replace
// the result of a refresh following a write.
export function useCmsData<T>(token: string, collection: "menus"|"services"|"pages"|"schedules"|"media") {
  const [rows, setRows] = useState<T[]>([]);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const current = useRef<AbortController | null>(null);
  const reload = useCallback(async () => {
    current.current?.abort();
    const request = new AbortController();
    current.current = request;
    try {
      const data = await api<T[]>(token, "/api/admin/" + collection, {noCache:true, signal:request.signal});
      if (!request.signal.aborted) { setRows(data); setError(""); setReady(true); }
    } catch {
      if (!request.signal.aborted) setError("Couldn’t refresh " + collection + ". Check the latest records before making another change.");
    } finally {
      if (current.current===request) current.current=null;
    }
  }, [token, collection]);

  useEffect(() => {
    void reload();
    const poll = () => { if (!document.hidden && !current.current) void reload(); };
    const timer = setInterval(poll, 15000);
    document.addEventListener("visibilitychange",poll);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange",poll);
      current.current?.abort();
    };
  }, [reload]);
  return { rows, error, ready, reload };
}

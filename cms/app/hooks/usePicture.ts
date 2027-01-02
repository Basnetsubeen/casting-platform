"use client";

import { useEffect, useState } from "react";
import { useCmsAuth } from "../providers/CmsAuthProvider";

/** A picture only staff may see, as an address the page can show. Empty while it loads or when `path` is null, and null when it can't be read. */
export function usePicture(path: string | null) {
  const { token, backendUrl } = useCmsAuth(), [src, set] = useState<string | null>("");
  useEffect(() => {
    set("");
    if (!path) return;
    const ctrl = new AbortController();
    let url = "";
    fetch(backendUrl + path, { headers: { Authorization: "Bearer " + token }, signal: ctrl.signal })
      .then(async (r) => {
        if (!r.ok) return set(null);
        const blob = await r.blob();
        if (!ctrl.signal.aborted) set(url = URL.createObjectURL(blob));
      })
      .catch(() => { if (!ctrl.signal.aborted) set(null); });
    return () => { ctrl.abort(); if (url) URL.revokeObjectURL(url); };
  }, [path, token, backendUrl]);
  return src;
}

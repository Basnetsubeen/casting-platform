"use client";

import { useEffect, useRef, useState } from "react";
import { tvAppOrigin } from "../../lib/cms-config";
import type { PreviewHome } from "./types";

/** The real TV app in preview mode, scaled from 1920×1080 to the panel width; the draft home is posted in. */
export default function TvPreview({ home, error, hour }: { hour?: number; home: PreviewHome | null; error?: string | null }) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const post = () => {
    if (home) frame.current?.contentWindow?.postMessage({ type: "tv-preview", hour, home }, new URL(tvAppOrigin, location.href).origin);
  };
  useEffect(post, [home, hour]);

  return (
    <div style={{ display: "grid", gap: 8 }}>
      {error && <p className="notice notice-error" role="alert" style={{ margin: 0 }}>Preview unavailable: {error}</p>}
      {home?.themeHasDraft && <p className="notice" role="status" style={{ margin: 0 }}>Preview includes unpublished theme changes</p>}
      <div ref={box} style={{ position: "relative", width: "100%", height: (width * 9) / 16, overflow: "hidden", borderRadius: 8, border: "1px solid var(--line)", background: "#000" }}>
        <iframe
          ref={frame}
          title="TV home preview"
          src={`${tvAppOrigin}/?view=tv&room=101&preview=1`}
          onLoad={post}
          tabIndex={-1}
          style={{ width: 1920, height: 1080, border: 0, transform: `scale(${width / 1920})`, transformOrigin: "0 0", position: "absolute", top: 0, left: 0 }}
        />
      </div>
    </div>
  );
}

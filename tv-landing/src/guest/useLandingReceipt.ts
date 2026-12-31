import { useEffect, useRef } from "react";
import type { TvHome } from "../types/tvHome";
import { getToken, roomFetch } from "./roomTv";

// A background refresh, editor preview or idle screensaver must never count.
export function useLandingReceipt(proof: TvHome["delivery"], blocked: boolean) {
  const root = useRef<HTMLDivElement>(null);
  const sent = useRef("");
  useEffect(() => {
    const node = root.current;
    if (!proof || !node || blocked || new URLSearchParams(location.search).get("preview") === "1" ||
      typeof IntersectionObserver === "undefined") return;
    let token: string | null;
    try { token = getToken(); } catch { return; }
    if (!token) return;
    const key = token + "/" + proof.ref + "/" + proof.revision;
    if (sent.current === key) return;
    let timer: number | undefined;
    function cancel() { window.clearTimeout(timer); }
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        cancel();
        if (document.hidden || !entry.isIntersecting || entry.intersectionRatio < 0.5) continue;
        timer = window.setTimeout(async () => {
          if (document.hidden || !node.isConnected || !node.getClientRects().length || sent.current === key) return;
          try {
            if (getToken() !== token) return;
            const res = await roomFetch("/api/tv/landing-receipt", {
              method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(proof),
            });
            if (res.ok) sent.current = key;
          } catch { /* The next home refresh retries. */ }
        }, 1000);
      }
    }, { threshold: [0, 0.5] });
    function watch() {
      cancel();
      observer.disconnect();
      if (!document.hidden && node) observer.observe(node);
    }
    watch();
    document.addEventListener("visibilitychange", watch);
    return () => { cancel(); observer.disconnect(); document.removeEventListener("visibilitychange", watch); };
  }, [proof, blocked]);
  return root;
}

import { useEffect, useRef, type RefObject } from "react";
import { isBack } from "../utils/mediaUrl";

/** Remote navigation: Up/Down between rows, Left/Right within one, OK presses. `onBack` returns true when it closed something. Bubble phase, so the room overlay wins. */
export function useRemoteRows(root: RefObject<HTMLElement | null>, onBack: () => boolean, onMove?: () => void) {
  const latest = useRef({ onBack, onMove });
  latest.current = { onBack, onMove };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!root.current) return; // On a phone there is no remote, and its keys belong to the text boxes.
      if (e.key.startsWith("Arrow")) latest.current.onMove?.();
      if (e.defaultPrevented) return;
      if (isBack(e.key) || e.key === "Back") {
        e.preventDefault();
        if (!latest.current.onBack()) document.querySelector<HTMLAnchorElement>("a.tv-sub-back, a.mv-back")?.click();
        return;
      }
      const all = Array.from(root.current?.querySelectorAll<HTMLElement>("[data-row]") ?? []);
      if (!all.length) return;
      const rows: HTMLElement[][] = [];
      all.forEach((el, i) => (i && all[i - 1].dataset.row === el.dataset.row ? rows[rows.length - 1].push(el) : rows.push([el])));
      const active = document.activeElement as HTMLElement;
      const r = rows.findIndex((row) => row.includes(active));
      const c = r < 0 ? 0 : rows[r].indexOf(active);
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        const next = r < 0 ? rows[0] : rows[r + (e.key === "ArrowUp" ? -1 : 1)];
        next?.[Math.min(c, next.length - 1)].focus();
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        (r < 0 ? rows[0][0] : rows[r][c + (e.key === "ArrowLeft" ? -1 : 1)])?.focus();
      } else if (["Enter", "Select", "OK"].includes(e.key)) {
        if (!e.repeat && r >= 0 && active.tagName === "BUTTON") active.click();
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [root]);
  // Keep the remote's focus inside the screen as sections appear and disappear.
  useEffect(() => focusInside(root.current));
}

/** Puts the remote on the screen's first choice, unless it is already on the screen. A part that loads by itself calls this once loaded. */
export function focusInside(root: HTMLElement | null) {
  // A PIN pad or photo over the screen keeps it.
  if (root && !root.contains(document.activeElement) && !document.activeElement?.closest("[role=dialog]")) (root.querySelector<HTMLElement>("[data-autofocus]") ?? root.querySelector<HTMLElement>("[data-row]"))?.focus();
}

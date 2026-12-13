import { useEffect, useRef, useState } from "react";

// Keep timers independent of the API refresh. Replacing the home object every
// 30 seconds must not restart a longer idle countdown.
export function useTvShowcase(
  media: string | null,
  source: string | null,
  delay: number,
  motion: boolean,
  announced: boolean,
) {
  const [playing, setPlaying] = useState<string | null>(null);
  const [reduced, setReduced] = useState(
    () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
  );
  const previous = useRef<HTMLElement | null>(null);
  const [automatic, setAutomatic] = useState(false);
  const clock = playing === "clock";
  const animate = motion && !reduced;
  const active =
    !!playing && !announced && (automatic ? !!delay && animate && source === playing : media === playing);

  useEffect(() => {
    const query = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!query) return;
    const change = () => {
      setReduced(query.matches);
      if (query.matches) setPlaying(null);
    };
    query.addEventListener?.("change", change);
    return () => query.removeEventListener?.("change", change);
  }, []);

  function start(item: string | null, idle = false) {
    if (item && !announced && !document.hidden) {
      previous.current = document.activeElement as HTMLElement | null;
      setAutomatic(idle);
      setPlaying(item);
    }
  }

  useEffect(() => {
    if (!active) {
      setPlaying(null);
      previous.current?.focus({ preventScroll: true });
      previous.current = null;
    }
    if (active || !delay || !source || announced || !animate) return;
    let timer: number;
    const reset = () => {
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(() => start(source, true), delay * 1000);
    };
    reset();
    const events = ["pointermove", "pointerdown", "click", "keydown", "focusin", "visibilitychange"];
    events.forEach((name) => document.addEventListener(name, reset, true));
    return () => {
      window.clearTimeout(timer);
      events.forEach((name) => document.removeEventListener(name, reset, true));
    };
  }, [delay, source, announced, active, animate]);

  useEffect(() => {
    if (!active) return;
    const wake = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      setPlaying(null);
    };
    window.addEventListener("keydown", wake, true);
    document.addEventListener("visibilitychange", wake);
    return () => {
      window.removeEventListener("keydown", wake, true);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [active]);

  return { active, clock, animate, start, stop: () => setPlaying(null) };
}

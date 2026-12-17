import { useEffect, useRef, useState } from "react";

/** Delay before the next try after `failures` failed attempts in a row: 2 s, 4 s, 8 s … capped at `everyMs`. */
export function retryDelay(failures: number, everyMs: number): number {
  return Math.min(everyMs, 2000 * 2 ** Math.max(0, failures - 1));
}

export type LiveData<T> = {
  /** Last value that loaded successfully; kept while later refreshes fail. */
  data: T | null;
  /** The latest attempt failed (the loader is retrying). */
  failing: boolean;
};

/**
 * Loads data and keeps it fresh for screens that stay on for days (room TVs).
 * - Keeps the last good value when a refresh fails, so a network blip never blanks a working screen.
 * - Retries failures quickly with backoff, and at once when the device comes back online or into view.
 * - `nextInMs` lets a value decide its own refresh time (e.g. a pairing code that expires).
 */
export function useLiveData<T>(
  load: (() => Promise<T>) | null,
  everyMs: number,
  deps: unknown[],
  nextInMs?: (value: T) => number | null,
  sensitive = false,
): LiveData<T> {
  const [state, setState] = useState<LiveData<T>>({ data: null, failing: false });
  const loadRef = useRef(load);
  loadRef.current = load;
  const nextRef = useRef(nextInMs);
  nextRef.current = nextInMs;

  useEffect(() => {
    setState({ data: null, failing: false });
    if (!loadRef.current) return;
    let cancelled = false;
    let timer: number | undefined;
    let failures = 0;
    let running = false;
    let generation = 0;
    let suspended = false;
    let resumePending = false;
    const conceal = () => {
      if (!sensitive) return;
      generation++;
      suspended = true;
      window.clearTimeout(timer);
      setState({ data: null, failing: true });
    };

    const schedule = (ms: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(run, ms);
    };

    async function run() {
      const fn = loadRef.current;
      if (cancelled || suspended || !fn) return;
      if (running) { resumePending = true; return; }
      const request = generation;
      running = true;
      try {
        const value = await fn();
        if (cancelled || generation !== request) return;
        failures = 0;
        setState({ data: value, failing: false });
        const custom = nextRef.current?.(value);
        schedule(custom != null ? Math.max(1000, Math.min(custom, everyMs)) : everyMs);
      } catch {
        if (cancelled || generation !== request) return;
        failures += 1;
        setState((s) => ({ data: sensitive ? null : s.data, failing: true }));
        schedule(retryDelay(failures, everyMs));
      } finally {
        running = false;
        if (resumePending && !cancelled && !suspended) schedule(0);
        resumePending = false;
      }
    }

    const now = () => {
      if (document.visibilityState !== "visible") return conceal();
      suspended = false;
      schedule(0);
    };
    if (sensitive && document.hidden) conceal();
    else run();
    if (sensitive) window.addEventListener("offline", conceal);
    window.addEventListener("online", now);
    document.addEventListener("visibilitychange", now);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.removeEventListener("offline", conceal);
      window.removeEventListener("online", now);
      document.removeEventListener("visibilitychange", now);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [everyMs, sensitive, ...deps]);

  return state;
}

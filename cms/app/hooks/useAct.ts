"use client";

import { useState } from "react";
import { api } from "../lib/api";
import { useCmsAuth } from "../providers/CmsAuthProvider";

/** Runs one change at a time and keeps the server's own words when it fails. `version` goes up after each, so a poll that uses it reads again. */
export function useAct() {
  const { token } = useCmsAuth();
  const [busy, setBusy] = useState(false), [version, setVersion] = useState(0), [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  async function act<T = unknown>(method: string, path: string, body?: unknown, done?: string | ((r: T) => string)): Promise<T | undefined> {
    setBusy(true); setSaid(null);
    try {
      const r = await api<T>(token!, path, { method, body });
      if (done) setSaid({ ok: true, text: typeof done === "string" ? done : done(r) });
      return r ?? ({} as T);
    } catch (e) { setSaid({ ok: false, text: (e as Error).message }); }
    finally { setVersion((v) => v + 1); setBusy(false); }
  }
  return { act, busy, version, said, clear: () => setSaid(null) };
}

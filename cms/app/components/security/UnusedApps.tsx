"use client";

import { useEffect, useState } from "react";
import s from "../security.module.css";
import type { Ready } from "./useSecurity";

/** Two weeks show what a network is used for. The same time is asked before a firewall policy is narrowed. */
const LEARN_DAYS = 14;

/** Offers to block the apps a hotel network has not used for a month. */
export default function UnusedApps({ use, network, blocked, onBlock }: { use: Ready; network: string; blocked: string[]; onBlock: (apps: string[]) => void }) {
  const { status, call } = use, [used, setUsed] = useState<{ days: number; of: number; apps: string[] } | null>(null), [error, setError] = useState("");
  const measuring = status.policy.traffic;
  useEffect(() => {
    let live = true;
    setUsed(null); setError("");
    if (measuring) call<NonNullable<typeof used>>("/api/security/used-apps?network=" + encodeURIComponent(network)).then((u) => live && setUsed(u)).catch((e: Error) => live && setError(e.message));
    return () => { live = false; };
  }, [network, measuring]); // eslint-disable-line react-hooks/exhaustive-deps
  const unused = used ? status.catalog.filter((a) => !used.apps.includes(a.id) && !blocked.includes(a.id)) : [];
  return <fieldset><legend>Apps nobody uses here</legend>
    {error ? <p className="notice notice-error" role="alert">{error}</p>
      : !measuring ? <p className="muted">Turn on traffic measuring under Traffic. After two weeks this can block the apps this network never uses.</p>
      : !used ? <p className="muted">Loading…</p>
      : used.days < LEARN_DAYS ? <p className="muted">Learning what this network uses: day {used.days} of {LEARN_DAYS}.</p>
      : !unused.length ? <p className="muted">Every app that isn’t blocked was used in the last {used.of} days.</p>
      : <><p className="muted" style={{ fontSize: 13, marginBottom: 8 }}>Not used in the last {used.of} days{used.days < used.of ? ` (measured on ${used.days})` : ""}: {unused.map((a) => a.name).join(", ")}.</p>
        <div className={s.actions}><button type="button" className="btn btn-sm" onClick={() => onBlock(unused.map((a) => a.id))}>Block {unused.length === 1 ? "it" : `these ${unused.length}`}</button><span className={s.hint}>Nothing changes until you save. Untick any you want to keep.</span></div></>}
  </fieldset>;
}

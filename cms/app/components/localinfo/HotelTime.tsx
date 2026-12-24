"use client";

import { useEffect, useState } from "react";
import { useAct } from "../../hooks/useAct";
import { usePoll } from "../console/bits";
import { Panel, Pick } from "../gateway/kit";
import Said from "../Said";

/** The clock behind kitchen hours, lobby screens and daily Wi-Fi passwords. */
export default function HotelTime() {
  const { act, busy, version, said } = useAct(), t = usePoll<{ timeZone: string; now: string; set: boolean }>("/api/hotel-time?v=" + version, 60_000), [zone, setZone] = useState("");
  useEffect(() => { if (t && !zone) setZone(t.set ? t.timeZone : Intl.DateTimeFormat().resolvedOptions().timeZone); }, [t, zone]);
  const zones = [...new Set(["UTC", ...(zone ? [zone] : []), ...(Intl.supportedValuesOf?.("timeZone") ?? [])])];
  return <><Said said={said} /><Panel title="Time zone" note="Kitchen hours, lobby screens and daily Wi-Fi passwords follow this clock."><form className="cx-pad" onSubmit={(e) => { e.preventDefault(); void act("PUT", "/api/hotel-time", { timeZone: zone }, "Saved."); }}>
    {t && !t.set && <p className="notice">Not chosen yet, so the server uses {t.timeZone}. Your browser’s time zone is filled in below.</p>}
    <div className="form-grid"><Pick label="Time zone" value={zone} onChange={setZone} options={zones.map((z) => [z, z.replaceAll("_", " ")])} hint={t ? "At the server it is now " + t.now + "." : t === null ? "Can’t be read right now." : "Loading…"} /></div>
    <div className="cx-actions"><span className="cx-grow" /><button className="btn btn-primary" disabled={busy || !t || !zone || (t.set && zone === t.timeZone)}>Save time zone</button></div></form></Panel></>;
}

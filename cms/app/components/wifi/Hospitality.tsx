"use client";

import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import styles from "./Express.module.css";

type Hotel = {
  hotel: string; address: string; contact: string; thanks: string; desk: string; localize: boolean; useMarket: boolean; delivery: boolean;
  welcome: string; farewell: string; films: boolean; arrival: string; departure: string;
};
type Media = { id: string; uploaded: boolean; isActive: boolean; mime: string; title: string };
const path = "/api/wifi/express/hotel";

export function Hospitality() {
  const { token } = useCmsAuth();
  const [h, set] = useState<Hotel>();
  const [status, notify] = useState("");
  const [saving, pending] = useState(false);
  const [open, toggle] = useState(false);
  const library = usePoll<{ items: Media[] }>(open ? "/api/library" : null);
  useEffect(() => {
    if (!token) return;
    let current = true;
    api<Hotel>(token, path).then(x => current && set(x), () => current && notify("Hotel settings unavailable."));
    return () => { current = false; };
  }, [token]);
  if (!h) return <p role="status">{status}</p>;
  function change(patch: Partial<Hotel>) { set(prev => ({ ...prev!, ...patch })); notify("Unsaved changes"); }
  const input = (name: keyof Hotel, title: string, max: number) => <label>{title}
    <input className="input" value={String(h[name])} maxLength={max} type={name === "desk" ? "email" : "text"}
      onChange={e => change({ [name]: e.target.value })} /></label>;
  const clip = (name: "arrival" | "departure", title: string) => <label>{title}
    <select className="input" value={h[name]} onChange={e => change({ [name]: e.target.value })}>
      <option value="">{name === "arrival" ? "Default · First light" : "Default · Evening tide"}</option>
      {library?.items.filter(m => m.uploaded && m.isActive && m.mime === "video/mp4").map(m => <option key={m.id} value={m.id}>{m.title}</option>)}
    </select></label>;
  return <details className={styles.hotel} onToggle={e => toggle(e.currentTarget.open)}>
    <summary>Hotel messages, receipts & TV films</summary>
    <form className={styles.editor} onSubmit={async event => {
      event.preventDefault(); if (saving || !token) return;
      pending(true);
      try { set(await api<Hotel>(token, path, { method: "PUT", body: h })); notify("Hotel settings saved."); }
      catch (e) { notify((e as Error).message); } finally { pending(false); }
    }}>
      <fieldset disabled={saving}>
        <legend>Receipt details</legend>
        {input("hotel","Hotel name",80)}{input("address","Address",180)}
        {input("contact","Guest support",100)}{input("desk","Front desk email",254)}
        {input("thanks","Thank-you note",280)}
        <label><input type="checkbox" checked={h.delivery} onChange={e=>change({delivery:e.target.checked})} />
          Send test receipts and desk alerts via hotel SMTP</label>
      </fieldset>
      <fieldset disabled={saving}>
        <legend>Arrival & departure</legend>
        <label><input type="checkbox" checked={h.localize} onChange={e=>change({localize:e.target.checked})} />
          Match greetings to the guest’s language or booking locale</label>
        {h.localize && <label><input type="checkbox" checked={h.useMarket} onChange={e=>change({useMarket:e.target.checked})} />
          Use the booking country as a hint when no language is provided</label>}
        <p>{h.localize ? "For example, Spanish bookings see ¡Hola! and Japanese bookings see ようこそ. Unmatched stays use your messages below." : "These messages play for every stay."}</p>
        {input("welcome","Welcome message",90)}{input("farewell","Goodbye message",90)}
        {clip("arrival","Welcome film")}{clip("departure","Goodbye film")}
        <label><input type="checkbox" checked={h.films} onChange={e=>change({films:e.target.checked})} /> Play films on paired TVs</label>
        <p>Use landscape MP4, H.264, 1920 × 1080, 24–30 fps. The TV plays up to 8 seconds without audio.</p>
        <a href="/iptv/media" className="btn">Upload in Media library ↗</a>
      </fieldset>
      <div className={styles.preview}><b>{h.hotel}</b><h3>Here’s your receipt</h3>
        <p>{h.thanks}</p><small>{[h.address,h.contact].filter(Boolean).join(" · ")}</small></div>
      <div><button type="submit" disabled={saving} className="btn btn-primary">Save hotel settings</button> <span role="status">{status}</span></div>
    </form>
  </details>;
}

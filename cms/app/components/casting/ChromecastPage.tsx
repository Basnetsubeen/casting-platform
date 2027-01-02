"use client";

import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import { Panel, Pick, Tick } from "../gateway/kit";

type Device = { id: string; name: string; room: string | null; busy: boolean; page: boolean; hold: string | null };
type Data = { on: boolean; address: boolean; example: string | null; devices: Device[] | null };
const called = (d: Device) => (d.room ? "Room " + d.room + ", " + d.name : d.name);

/** The hotel's page on the Chromecast itself, in place of Google's pictures. */
export default function ChromecastPage() {
  const { can } = useCmsAuth(), { act, busy, version, said } = useAct();
  const data = usePoll<Data>("/api/cast-page?v=" + version, 15_000), [id, choose] = useState("");
  if (!data) return <Panel title="On an idle Chromecast"><div className="empty" role={data === null ? "alert" : undefined}>{data === null ? "This can’t be read right now." : "Loading…"}</div></Panel>;
  const devices = data.devices ?? [], one = devices.find((d) => d.id === id) ?? devices[0], showing = devices.filter((d) => d.page).length, held = devices.filter((d) => d.hold);
  const show = (on: boolean) => void act<{ message: string }>("POST", "/api/cast-page/show", { id: one.id, show: on }, (r) => r.message);
  return <Panel title="On an idle Chromecast" note="Replaces Google’s own pictures with the welcome line, the steps and the room’s pairing code.">
    <div className="cx-pad" style={{ display: "grid", gap: 16 }}>
      <Tick label="Show it in rooms with a guest" checked={data.on} onChange={(on) => void act("PUT", "/api/cast-page", { on }, on ? "On. Idle Chromecasts show it within half a minute." : "Off. The page goes within half a minute.")}
        hint="It makes way when a guest casts, comes back afterwards, and goes at checkout. Some TVs switch on or change input when a Chromecast opens something, so try it on one TV first." />
      {!data.address && <p className="notice" style={{ margin: 0 }}>There is no QR code yet. Fill in “Address in the QR code” below and save.</p>}
      {data.example && <img alt="Example of the page, with room 101 and code 1234" src={"data:image/svg+xml;charset=utf-8," + encodeURIComponent(data.example)} style={{ width: "100%", maxWidth: 640, aspectRatio: "16 / 9", borderRadius: 8, border: "1px solid var(--line)" }} />}
      {data.devices === null ? <p className="notice notice-error" role="alert" style={{ margin: 0 }}>The Chromecasts can’t be reached right now.</p>
        : !one ? <p className="cx-hint" style={{ margin: 0 }}>No Chromecast is connected. TVs with Cast built in use the TV page instead.</p>
        : <>
          <p style={{ margin: 0 }}>On screen now: {showing} of {devices.length} connected {devices.length === 1 ? "Chromecast" : "Chromecasts"}.</p>
          {can("devices.control") && <div className="cx-line"><Pick label="Try it on one" value={one.id} options={devices.map((d) => [d.id, called(d)])} onChange={choose}
              hint={one.busy ? "Something is being cast there now." : one.room ? "Without a guest in the room it stays ten minutes." : "This one is in no room, so the page stays until you take it off or someone casts."} />
            <button type="button" className="btn" disabled={busy || one.busy} onClick={() => show(true)}>Show it now</button>
            <button type="button" className="btn" disabled={busy || !one.page} onClick={() => show(false)}>Take it off</button></div>}
          {held.map((d) => <p key={d.id} className="notice" style={{ margin: 0 }}>{called(d)}: {d.hold}</p>)}
        </>}
      {said && <p className={"notice" + (said.ok ? "" : " notice-error")} role="status" style={{ margin: 0 }}>{said.text}</p>}
    </div>
  </Panel>;
}

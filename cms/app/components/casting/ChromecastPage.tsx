"use client";

import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import { hub } from "../../lib/cms-config";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import { Panel, Pick, Text, Tick } from "../gateway/kit";

type Device = { id: string; name: string; room: string | null; busy: boolean; page: boolean; hold: string | null };
type Data = { on: boolean; two: boolean; exit: string; address: boolean; wrongAddress: { ip: string; own: string[] } | null; example: string | null; devices: Device[] | null; preparing: number; failed: { title: string; why: string }[]; links: number };
const called = (d: Device) => (d.room ? "Room " + d.room + ", " + d.name : d.name);

/** The hotel's page on the Chromecast itself, in place of Google's pictures. */
export default function ChromecastPage({ onAddress }: { onAddress: (host: string) => void }) {
  const { can } = useCmsAuth(), { act, busy, version, said } = useAct();
  const data = usePoll<Data>("/api/cast-page?v=" + version, 5000), [id, choose] = useState(""), [exit, setExit] = useState<string | null>(null);
  if (!data) return <Panel title="On an idle Chromecast"><div className="empty" role={data === null ? "alert" : undefined}>{data === null ? "This can’t be read right now." : "Loading…"}</div></Panel>;
  const devices = data.devices ?? [], one = devices.find((d) => d.id === id) ?? devices[0], showing = devices.filter((d) => d.page).length, held = devices.filter((d) => d.hold);
  const show = (on: boolean) => void act<{ message: string }>("POST", "/api/cast-page/show", { id: one.id, show: on }, (r) => r.message);
  const own = data.wrongAddress?.own[0];
  return <Panel title="On an idle Chromecast" note="Your photos and films above, and the steps, the QR code and the room’s code below. It replaces Google’s own pictures.">
    <div className="cx-pad" style={{ display: "grid", gap: 16 }}>
      {data.example && <img alt="Example of the page, with room 101 and code 1234" src={hub + data.example} style={{ width: "100%", maxWidth: 860, aspectRatio: "16 / 9", borderRadius: 8, background: "var(--canvas)" }} />}
      <Tick label="Show it in rooms with a guest" checked={data.on} onChange={(on) => void act("PUT", "/api/cast-page", { on }, on ? "On. Idle Chromecasts show it within half a minute." : "Off. The page goes within half a minute.")}
        hint="It makes way when a guest casts, comes back afterwards, and goes at checkout. Some TVs switch on or change input when a Chromecast opens something, so try it on one TV first." />
      <div className="cx-line">
        <Pick label="Pictures" value={data.two ? "two" : "one"} options={[["one", "One across the whole width"], ["two", "Two side by side"]]} onChange={(v) => void act("PUT", "/api/cast-page", { two: v === "two" }, "Saved.")}
          hint="Choose photos and films under “Casting screen” below. The first three steps are shown. With two side by side, the first goes left and the second right, and more take turns. Films play without sound, up to 15 seconds of each." />
        <Text label="How guests go back to TV" value={exit ?? data.exit} onChange={setExit} hint="On an HDMI input most TVs keep BACK for themselves. Write the button that works on your TVs." />
        <button type="button" className="btn" disabled={busy || exit === null || !exit.trim() || exit.trim() === data.exit} onClick={() => void act("PUT", "/api/cast-page", { exit: exit!.trim() }, "Saved.").then(() => setExit(null))}>Save</button>
      </div>
      {data.preparing > 0 && <p className="notice" role="status" style={{ margin: 0 }}>Preparing {data.preparing === 1 ? "one picture" : data.preparing + " pictures"} for the Chromecasts. The example changes by itself.</p>}
      {data.failed.map((f) => <p key={f.title + f.why} className="notice notice-error" role="alert" style={{ margin: 0 }}>“{f.title}” is not on the page. {f.why}</p>)}
      {data.links > 0 && <p className="notice" style={{ margin: 0 }}>{data.links === 1 ? "One picture is a web link, which is" : data.links + " pictures are web links, which are"} not shown on a Chromecast. Upload {data.links === 1 ? "it" : "them"} to the media library instead.</p>}
      {!data.address && <p className="notice" style={{ margin: 0 }}>There is no QR code yet. Fill in “Address in the QR code” below and save.</p>}
      {data.wrongAddress && <div className="notice notice-error" role="alert" style={{ margin: 0 }}>The QR code leads to {data.wrongAddress.ip}, and this system does not have that address. Phones will not get through. It answers at {data.wrongAddress.own.join(", ")}.
        {data.wrongAddress.own.length === 1 && <> <button type="button" className="btn" onClick={() => onAddress(own + ":5173")}>Use {own}</button></>}</div>}
      {data.devices === null ? <p className="notice notice-error" role="alert" style={{ margin: 0 }}>The Chromecasts can’t be reached right now.</p>
        : !one ? <p className="cx-hint" style={{ margin: 0 }}>No Chromecast is connected. TVs with Cast built in use the TV page instead.</p>
        : <>
          <p style={{ margin: 0 }}>On screen now: {showing} of {devices.length} connected {devices.length === 1 ? "Chromecast" : "Chromecasts"}.</p>
          {can("devices.control") && <div className="cx-line"><Pick label="Try it on one" value={one.id} options={devices.map((d) => [d.id, called(d)])} onChange={choose}
              hint={one.busy ? "Something is being cast there now." : one.room ? "Without a guest in the room it stays ten minutes." : "This one is in no room, so it has no QR code. The page stays until you take it off or someone casts."} />
            <button type="button" className="btn" disabled={busy || one.busy} onClick={() => show(true)}>Show it now</button>
            <button type="button" className="btn" disabled={busy || !one.page} onClick={() => show(false)}>Take it off</button></div>}
          {held.map((d) => <p key={d.id} className="notice" style={{ margin: 0 }}>{called(d)}: {d.hold}</p>)}
        </>}
      {said && <p className={"notice" + (said.ok ? "" : " notice-error")} role="status" style={{ margin: 0 }}>{said.text}</p>}
    </div>
  </Panel>;
}

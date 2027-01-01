"use client";

import { useState } from "react";
import { useAct } from "../../hooks/useAct";
import Drawer from "../Drawer";
import Said from "../Said";
import { Num, Pick, Text, Tick } from "./kit";
import type { Air } from "./WifiAir";

type Place = { id: string; name: string };
type Seen = { places: Place[] } | { print: string; name: string; until: string };

/** Connects the hotel's Wi-Fi controller, or changes how it is used. The key goes to the server and never comes back. */
export default function WifiController({ now, onClose, onSaved }: { now: Air["controller"]; onClose: () => void; onSaved: () => void }) {
  const { act, busy, said } = useAct(), [again, setAgain] = useState(!now);
  const [kind, setKind] = useState<"meraki" | "unifi">(now?.kind ?? "meraki"), [key, setKey] = useState(""), [address, setAddress] = useState(now?.address ?? ""), [port, setPort] = useState(now?.port ?? 443), [changes, setChanges] = useState(now?.changes ?? false);
  const [cert, setCert] = useState<Extract<Seen, { print: string }> | null>(null), [places, setPlaces] = useState<Place[] | null>(null), [place, setPlace] = useState("");
  const login = { kind, key: key.trim(), ...(kind === "unifi" && { address: address.trim(), port }) };
  // What was seen belongs to what was typed.
  const typed = (set: () => void) => { set(); setCert(null); setPlaces(null); setPlace(""); };
  const look = async (print?: string) => {
    const r = await act<Seen>("POST", "/api/dm/air/look", { ...login, ...(print && { print }) });
    if (r && "places" in r) { setPlaces(r.places); setPlace(r.places.length === 1 ? r.places[0].id : ""); } else if (r && "print" in r) setCert(r);
  };
  const save = async () => { if (await act("POST", "/api/dm/air", { ...login, ...(cert && { print: cert.print }), place: places!.find((p) => p.id === place), changes: kind === "meraki" && changes })) onSaved(); };
  const allow = <Tick label="Allow channel changes from this console" checked={changes} onChange={setChanges} hint="Only when someone asks. Each change is tried for 15 minutes and undone if the air gets worse. The key must be allowed to change access points." />;

  if (now && !again) return <Drawer title="Wi-Fi controller" onClose={onClose}><Said said={said} />
    <dl className="facts"><dt>Controller</dt><dd>{now.kind === "meraki" ? "Cisco Meraki" : "UniFi"}</dd><dt>Hotel</dt><dd>{now.place}</dd>{now.address && <><dt>Address</dt><dd>{now.address}:{now.port}</dd></>}</dl>
    {now.can.change ? <div className="form-grid wa-allow">{allow}</div> : <p className="cx-hint">UniFi doesn’t let other systems change channels, so this page only reads.</p>}
    <div className="cx-actions"><button type="button" className="btn btn-danger" disabled={busy} onClick={() => confirm("Disconnect the Wi-Fi controller? Its key and what was learned are deleted here. The Wi-Fi itself is not changed.") && void act("DELETE", "/api/dm/air").then((r) => r && onSaved())}>Disconnect</button><span className="cx-grow" />
      <button type="button" className="btn" disabled={busy} onClick={() => setAgain(true)}>New key or hotel</button>{now.can.change && <button type="button" className="btn btn-primary" disabled={busy || changes === now.changes} onClick={() => void act("PATCH", "/api/dm/air", { changes }).then((r) => r && onSaved())}>Save</button>}</div></Drawer>;

  return <Drawer title="Connect a Wi-Fi controller" onClose={onClose}><Said said={said} /><form onSubmit={(e) => { e.preventDefault(); void (places ? save() : look(cert?.print)); }}>
    <div className="form-grid">
      <Pick label="Controller" value={kind} options={[["meraki", "Cisco Meraki"], ["unifi", "UniFi, version 10.1 or newer"]]} onChange={(v) => typed(() => setKind(v as "meraki"))} />
      <label className="field"><span>API key</span><input className="input" type="password" autoComplete="new-password" value={key} required minLength={20} maxLength={300} onChange={(e) => typed(() => setKey(e.target.value))} />
        <small className="cx-hint">{kind === "meraki" ? "In the Meraki dashboard, under your profile, API access. A read-only account is enough to read." : "In UniFi, under Settings, Control Plane, Integrations."}</small></label>
      {kind === "unifi" && <><Text label="Address inside the hotel" mono value={address} required placeholder="10.10.10.2" onChange={(v) => typed(() => setAddress(v))} /><Num label="Port" value={port} min={1} max={65535} onChange={(v) => typed(() => setPort(v))} /></>}
    </div>
    {cert && !places && <div className="notice" role="status"><p>The controller shows this certificate. Compare it with the one in UniFi. Your key is sent only after you accept it.</p><p className="mono" style={{ overflowWrap: "anywhere" }}>{cert.print}</p><p className="cx-hint">{cert.name}, until {new Date(cert.until).toLocaleDateString()}</p></div>}
    {places && (places.length ? <div className="form-grid"><Pick label="This hotel" value={place} none="Choose" options={places.map((p) => [p.id, p.name])} onChange={setPlace} />{kind === "meraki" && allow}</div> : <p className="notice notice-error" role="alert">This key sees no network with Wi-Fi.</p>)}
    <div className="cx-actions"><button type="button" className="btn" onClick={onClose}>Cancel</button><span className="cx-grow" />
      <button type="submit" className="btn btn-primary" disabled={busy || (!!places && !place)}>{busy ? "Asking the controller…" : places ? "Connect" : cert ? "This is my controller" : "Continue"}</button></div>
  </form></Drawer>;
}

"use client";

import { Building2, Server } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { Dock, useDock } from "../components/console/Dock";
import OsTerminal, { endShell } from "../components/console/OsTerminal";
import ShellCode from "../components/console/ShellCode";
import { placeOf, type Tree } from "./tree";

type Hotel = { id: string; name: string };
const MOST = 60;
/** The hub's own server. No hotel can have this ID. */
const HUB: Hotel = { id: "@hub", name: "this hub’s server" };
const OFF = "The command line of this hub is off. It can only be turned on at the server itself: see “The hub’s own command line” in the Fleet guide.";

/** The command line in the hub: a root shell on the device of any hotel that allows it, or on the hub's own server. */
export default function FleetTerminal({ tree, current }: { tree: Tree | null | undefined; current?: string }) {
  const { token } = useCmsAuth(), [hotel, setHotel] = useState<Hotel | null>(null), [session, setSession] = useState(""), [proven, setProven] = useState(false), [error, setError] = useState(""), [find, setFind] = useState(""), live = useRef(token), turn = useRef(0);
  useEffect(() => { live.current = token; });
  const own = hotel?.id === HUB.id, at = hotel && { hotel: hotel.id, via: own ? "" : "/api/fleet/remote/" + session };

  const connect = useCallback(async (to: Hotel) => {
    const mine = ++turn.current;
    setHotel(to); setSession(""); setProven(false); setError("");
    try {
      if (to.id === HUB.id) {
        const { on } = await api<{ on: boolean }>(live.current!, "/api/fleet/hub-shell");
        if (mine === turn.current) { if (on) setSession(HUB.id); else setError(OFF); }
        return;
      }
      const made = await api<{ session: string }>(live.current!, `/api/fleet/hotels/${encodeURIComponent(to.id)}/console`, { method: "POST" });
      if (mine === turn.current) setSession(made.session);
      else void api(live.current!, "/api/fleet/remote/" + made.session, { method: "DELETE" }).catch(() => {});
    } catch (e) { if (mine === turn.current) setError((e as Error).message); }
  }, []);
  /** Ends the shell and what runs in it, then the visit that carried it. */
  const leave = async () => {
    const old = session, place = at;
    turn.current++;
    setHotel(null); setSession(""); setProven(false); setError("");
    if (!old || !place) return;
    await endShell(live.current, place);
    if (place.via) await api(live.current!, place.via, { method: "DELETE" }).catch(() => {});
  };
  const rows = tree?.rows ?? [], named = (id: string) => rows.find((h) => h.id === id);
  const dock = useDock(true, (id) => { const h = named(id); if (h && h.id !== hotel?.id) void leave().then(() => connect(h)); });
  const stopped = useCallback((status: number) => { setProven(false); if (status !== 428) { setSession(""); setError("The connection has ended. What runs in the shell goes on for four hours."); } }, []);
  if (!dock.open || !token) return null;

  const words = find.toLowerCase().split(/\s+/).filter(Boolean), hits = rows.filter((h) => words.every((w) => [h.name, h.id, placeOf(h)].join(" ").toLowerCase().includes(w)));
  // The hotel on the page is the likely one.
  hits.sort((a, b) => Number(b.id === current) - Number(a.id === current));
  return <Dock dock={dock} closes={proven ? "Close and end the shell" : "Close"} onClose={() => { void leave(); dock.close(); }} head={<>
    <strong>{own ? "This hub’s server" : hotel ? hotel.name : "Command line"}</strong>
    <span>{proven ? own ? "Full control of the hub’s server, as root" : "Full control of this hotel’s device, as root" : hotel ? "" : "Choose a hotel"}</span>
    {hotel && <button type="button" title={proven ? "Ends this shell first" : undefined} onClick={() => void leave()}><Building2 size={15} aria-hidden />{own ? "Choose a hotel" : "Another hotel"}</button>}</>}>
    {!hotel ? <div className="cl-ask">
      <h2>Which hotel’s device?</h2>
      <label htmlFor="cl-hotel">Hotel name, ID or place</label>
      <input id="cl-hotel" type="search" autoFocus autoComplete="off" value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && hits[0]) { e.preventDefault(); void connect(hits[0]); } }} />
      {!find && <div><button type="button" onClick={() => void connect(HUB)}><Server size={16} aria-hidden />This hub’s own server</button></div>}
      <ul>{hits.slice(0, MOST).map((h) => <li key={h.id}><button type="button" onClick={() => void connect(h)}><b>{h.name}</b><small>{placeOf(h)}</small></button></li>)}</ul>
      {!hits.length && <p role="status">{tree ? "No hotel matches." : "Loading the hotels…"}</p>}
      {hits.length > MOST && <p>{hits.length - MOST} more. Type part of the name.</p>}
    </div>
      : error ? <div className="cl-ask"><h2>Not connected to {hotel.name}</h2><p role="alert" data-tone="bad">{error}</p><div><button type="button" onClick={() => void connect(hotel)}>Try again</button></div></div>
      : !session ? <div className="cl-ask"><p role="status">Connecting to {hotel.name}…</p></div>
      : !proven ? <ShellCode token={token} hotel={hotel} session={own ? undefined : session} done={() => setProven(true)} />
      : <OsTerminal key={session} token={token} shown={!dock.small} at={at!} stopped={stopped} />}
  </Dock>;
}

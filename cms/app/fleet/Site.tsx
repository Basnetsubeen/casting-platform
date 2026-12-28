import { useCallback, useEffect, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { api } from "../lib/api";
import { SITE_RIGHTS, type SiteRight } from "../lib/permissions";
import { Badge, type Client, type Detail } from "./Dashboard";
import { ActiveSessions } from "./ActiveSessions";
import { FleetTop } from "./FleetShell";
import { SiteContent } from "./SiteContent";
import { SiteDevices } from "./SiteDevices";
import { SiteReview } from "./SiteReview";
import { SiteWifi } from "./SiteWifi";

type SiteHotel = { id: string; name: string; region: string; status: string; captured: string | null; rights: SiteRight[] };
const labelOf = (r: string) => SITE_RIGHTS.find(([k]) => k === r)?.[1] ?? r;

function Rights({ rights }: { rights: SiteRight[] }) {
  return rights.length
    ? <ul className="fs-rights">{rights.map(r => <li key={r}>{labelOf(r)}</li>)}</ul>
    : <p className="fl-note">No access is turned on here yet. Ask central operations.</p>;
}

/** The hub as hotel staff see it: their own hotels, nothing else. */
export function SiteConsole({ token, account }: { token: string; account: ReactNode }) {
  const [hotels, setHotels] = useState<SiteHotel[]>();
  const [id, show] = useState("");
  const [detail, setDetail] = useState<Detail & { rights: SiteRight[] }>();
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setError("");
    try {
      const list = await api<SiteHotel[]>(token, "/api/site/hotels");
      setHotels(list);
      const only = list.length === 1 ? list[0] : undefined;
      if (only && !id) show(only.id);
      const open = id || only?.id;
      const hotel = list.find(h => h.id === open);
      setDetail(hotel?.rights.includes("site.devices.view")
        ? await api<Detail & { rights: SiteRight[] }>(token, "/api/site/hotels/" + encodeURIComponent(hotel.id)) : undefined);
    } catch (e) { setError((e as Error).message); }
  }, [token, id]);
  useEffect(() => { load(); }, [load]);
  const hotel = hotels?.find(h => h.id === id);

  const [sessions,toggleSessions]=useState(false);
  if(sessions)return <div className="console fleet"><FleetTop home={()=>toggleSessions(false)}>{account}</FleetTop>
    <main className="cx-main"><button className="fl-link" onClick={()=>toggleSessions(false)}>Back to hotels</button><ActiveSessions/></main></div>;
  return <div className="console fleet">
    <FleetTop home={() => show("")}>{account}</FleetTop>
    <main className="cx-main">
      {hotel && (hotels?.length ?? 0) > 1 &&
        <nav aria-label="Location"><ol className="dt-crumbs"><li><button type="button" onClick={() => show("")}>Your hotels</button></li></ol></nav>}
      <div className="fl-flex cx-head">
        <div>
          <h1>{hotel ? hotel.name : "Your hotels"}</h1>
          {hotel && <div className="fl-sub"><Badge status={hotel.status} /><span>ID {hotel.id}</span></div>}
        </div>
        <div className="fl-actions"><button className="fl-link" onClick={()=>toggleSessions(true)}>Active sessions</button>
          <button className="fl-btn" aria-label="Refresh" onClick={load}><RefreshCw size={16} /></button>
        </div>
      </div>
      {error && <p className="fl-warning" role="alert">{error} <button className="fl-link" onClick={load}>Retry</button></p>}
      {!hotel && hotels && (hotels.length
        ? <section className="fl-panel"><div className="fl-scroll"><table>
            <thead><tr><th>Hotel</th><th>Region</th><th>Status</th><th>Your access</th></tr></thead>
            <tbody>{hotels.map(h => <tr key={h.id} className="fl-row" onClick={() => show(h.id)}>
              <td><button className="fl-name">{h.name}</button><small>{h.id}</small></td>
              <td>{h.region}</td>
              <td><Badge status={h.status} /></td>
              <td>{h.rights.length} of {SITE_RIGHTS.length}</td>
            </tr>)}</tbody>
          </table></div></section>
        : <p className="fl-panel fl-empty">No hotels are assigned to you yet. Ask central operations.</p>)}
      {hotel && <>
        {detail?.id === hotel.id
          ? <SiteDevices key={hotel.id} token={token} hotel={detail} rights={hotel.rights} />
          : hotel.rights.length > 0 && !hotel.rights.includes("site.devices.view") &&
            <p className="fl-panel fl-empty">Your access here doesn’t include TVs and devices.</p>}
        <SiteReview key={"review-" + hotel.id} token={token} hotel={hotel.id} rights={hotel.rights} />
        <SiteWifi key={"wifi-" + hotel.id} token={token} hotel={hotel.id} rights={hotel.rights} />
        <SiteContent key={"content-" + hotel.id} token={token} hotel={hotel.id} rights={hotel.rights} />
        <section className="fl-panel fs-access"><h2>Your access here</h2><Rights rights={hotel.rights} /></section>
      </>}
    </main>
  </div>;
}

/** Administrators: which rights this hotel lets its own staff hold. */
export function StaffRights({ id, value, call, saved }: { id: string; value: string[]; call: Client; saved: () => void }) {
  const [rights, setRights] = useState(value);
  const [state, setState] = useState("");
  useEffect(() => setRights(value), [value]);
  const changed = rights.join() !== value.join();
  async function save() {
    setState("Saving…");
    try {
      await call("/" + encodeURIComponent(id) + "/staff-rights", { rights });
      setState("Saved.");
      saved();
    } catch (e) { setState((e as Error).message); }
  }
  return <section className="fl-panel fs-access" aria-label="Site staff rights">
    <h2>Site staff at this hotel</h2>
    <p className="fl-note">Staff assigned to this hotel get only what is ticked here and on their own account.</p>
    <fieldset className="fa-rights">
      {SITE_RIGHTS.map(([right, label]) => <label key={right}>
        <input type="checkbox" checked={rights.includes(right)}
          onChange={e => setRights(SITE_RIGHTS.map(([r]) => r as string).filter(r => r === right ? e.target.checked : rights.includes(r)))} />
        {label}
      </label>)}
    </fieldset>
    <div className="fl-flex">
      <button className="fl-btn fl-primary" disabled={!changed || state === "Saving…"} onClick={save}>Save staff rights</button>
      <span className="fl-note" role="status">{state}</span>
    </div>
  </section>;
}

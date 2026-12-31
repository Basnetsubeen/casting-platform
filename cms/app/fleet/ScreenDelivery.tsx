import { useEffect, useState } from "react";
import { ChevronDown, MonitorCheck, RefreshCw } from "lucide-react";
import type { Client } from "./Dashboard";
import styles from "./delivery.module.css";

export type ScreenResult = {
  hotelId: string;
  received: string | null;
  ready: number;
  rooms: number;
  total: number;
  confirmed: number;
  blocked: { room: string; reason: string; seen: number; total: number }[];
};

export function ScreenDelivery({ call, hotel, batch }: { call: Client; hotel: string; batch: string }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<ScreenResult>();
  const [error, setError] = useState(false);
  const [version, reload] = useState(0);
  const [search, filter] = useState("");
  const [limit, show] = useState(10);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const path = "/bulk/history/" + encodeURIComponent(batch) + "/displays/" + encodeURIComponent(hotel);
        const next = await call(path, undefined, controller.signal) as ScreenResult;
        if (controller.signal.aborted) return;
        if (next.hotelId !== hotel || !Array.isArray(next.blocked)) throw Error();
        setData(next);
        setError(false);
      } catch {
        if (controller.signal.aborted) return;
        setData(undefined);
        setError(true);
      }
      timer = setTimeout(refresh, 30000);
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [call, hotel, batch, version, open]);
  const rows = data?.blocked.filter(row => (row.room + " " + row.reason).toLowerCase().includes(search.trim().toLowerCase())) ?? [];
  return <section className={styles.card}>
    <button type="button" className={styles.toggle} aria-expanded={open}
      onClick={() => { setOpen(!open); setData(undefined); setError(false); }}>
      <MonitorCheck size={18}/> Check TV delivery <ChevronDown size={16}/>
    </button>
    {open && <div className={styles.body}>
      {error ? <span role="alert">No current TV report. Check the hotel connection.</span> : !data ?
        <span role="status">Checking the latest report…</span> : <>
        <div className={styles.metrics} role="status">
          <strong>{data.ready} / {data.rooms} rooms confirmed</strong>
          <span>{data.confirmed} / {data.total} enrolled TVs</span>
        </div>
        <progress aria-label="Rooms confirmed" max={data.rooms || 1} value={data.ready}/>
        <p>A TV must have shown this revision for one second and checked in recently. A hidden screen or preview does not count.</p>
        {data.blocked.length > 0 && <>
          <input type="search" className="input" aria-label="Find a room or issue" placeholder="Find a room or issue"
            value={search} onChange={event => { filter(event.target.value); show(10); }}/>
          <ul className={styles.list}>
            {rows.slice(0, limit).map(row => <li key={row.room}>
              <strong>Room {row.room}</strong><span>{row.reason}</span><span>{row.seen} / {row.total} TVs</span>
            </li>)}
          </ul>
          {!rows.length && <p>No rooms match that search.</p>}
          {limit < rows.length && <button className="fl-btn" type="button" onClick={() => show(limit + 25)}>Show more rooms</button>}
        </>}
      </>}
      <div className={styles.metrics}>
        <small>{data?.received ? "Last hotel report " + new Date(data.received).toLocaleString() : "Waiting for a report"}</small>
        <button className="fl-btn" type="button" onClick={() => { setData(undefined); setError(false); reload(version + 1); }}><RefreshCw size={15}/> Refresh</button>
      </div>
    </div>}
  </section>;
}

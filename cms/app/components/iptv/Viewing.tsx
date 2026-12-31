"use client";

import {MediaTrends} from "../console/MediaTrends";
import type {Audience} from "../../lib/media-trends";
import { useState } from "react";
import { usePoll } from "../console/bits";
import { Panel, Table } from "../gateway/kit";

type Channel = { id: string; number: number; name: string; kind: "TV" | "RADIO"; category: string | null; isActive: boolean; starts: number; minutes: number; last: string | null };
type View = { audience?: Audience[]; from: string; since: string | null; channels: Channel[]; days: { day: string; minutes: number; starts: number }[] };
const RANGE: [number, string][] = [[7, "7 days"], [30, "30 days"], [90, "90 days"], [365, "A year"]];
const time = (minutes: number) => (minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 60).toLocaleString()} h`);
const date = (day: string) => new Date(day + "T12:00").toLocaleDateString([], { day: "numeric", month: "short" });

/** TV and IPTV → Channels → What guests watch. Counted for the whole hotel only. */
export default function Viewing() {
  const [days, setDays] = useState(30), data = usePoll<View>("/api/admin/iptv/viewing?days=" + days, 60_000);
  if (!data) return <Panel title="Channels by time watched"><div className="empty">{data === null ? <p role="alert">Couldn’t read the viewing figures.</p> : "Loading…"}</div></Panel>;
  const on = data.channels.filter((c) => c.isActive || c.starts || c.minutes), total = on.reduce((n, c) => n + c.minutes, 0), most = Math.max(1, ...on.map((c) => c.minutes));
  const list = [...on].sort((a, b) => b.minutes - a.minutes || b.starts - a.starts || a.number - b.number), idle = on.filter((c) => c.isActive && !c.starts && !c.minutes);
  const late = data.since && data.since > data.from;
  return <>
    <div className="cx-tools" role="group" aria-label="Period">{RANGE.map(([n, label]) => <button key={n} type="button" className="btn btn-sm" aria-pressed={days === n} onClick={() => setDays(n)}>{label}</button>)}</div>
    {!data.since ? <p className="notice">Nothing counted yet. TVs start counting once they have the new TV app.</p> : late && <p className="notice">Counting began on {date(data.since)}, so this is not the whole period.</p>}
    <Panel title="Channels by time watched" note={`${time(total)} watched on ${on.length} channels. Minutes count in steps of five and tune-ins count every change of channel. No room or guest is recorded.`}>
      <Table head={["Channel", "Group", "Watched", "Share", "Tune-ins", "Last watched"]} empty="No channels are switched on.">{list.map((c) => <tr key={c.id} style={{ cursor: "default" }}>
        <td><strong>{c.number} {c.name}</strong>{c.kind === "RADIO" && <small className="cx-hint" style={{ display: "block" }}>Radio</small>}</td><td>{c.category || "—"}</td><td className="cx-num">{time(c.minutes)}</td>
        <td><span className="cx-meter"><span>{total ? Math.round((c.minutes / total) * 100) : 0}%</span><i aria-hidden><b style={{ width: (c.minutes / most) * 100 + "%" }} /></i></span></td><td className="cx-num">{c.starts.toLocaleString()}</td><td>{c.last ? date(c.last) : "Not in this period"}</td></tr>)}</Table>
    </Panel>
    {data.audience&&<MediaTrends kind="channel" samples={data.audience}/>}
    {!!data.since && !late && idle.length > 0 && <Panel title="No recorded viewing" note="Worth checking before you renew what they cost."><p className="cx-pad">{idle.map((c) => `${c.number} ${c.name}`).join(", ")}</p></Panel>}
  </>;
}

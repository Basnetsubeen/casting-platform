"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useAct } from "../../hooks/useAct";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import { Panel, Pick, Table, Tick } from "../gateway/kit";
import Said from "../Said";

type Kept = { id: string; number: number; name: string; guide: boolean; from: number | null; to: number | null; bytes: number; state: string };
type Reply = { hours: number; answering: boolean; bytes: number | null; maxBytes: number | null; free: number | null; channels: Kept[] };
type Settings = { catchupHours: number; catchupGb: number; catchupChannels: string[] };
type Channel = { id: string; number: number; name: string; isActive: boolean };
const gb = (n: number) => (n / 1024 ** 3).toLocaleString(undefined, { maximumFractionDigits: n < 1024 ** 4 / 100 ? 1 : 0 }) + " GB";
const when = (ms: number) => new Date(ms).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });
const STATE: Record<string, [string, string]> = {
  recording: ["status-online", "Recording"], starting: ["status-degraded", "Starting"], busy: ["status-offline", "No room for another channel"], "no-interface": ["status-offline", "TV network port not found"],
  unchecked: ["status-degraded", "Waiting for the signal check"], unsupported: ["status-offline", "Can’t be converted for these TVs"], off: ["status-offline", "Channel is switched off"], unknown: ["status-degraded", "Unknown, the recorder isn’t answering"],
};

/** TV and IPTV, Earlier programmes: which channels stay on disk, and what is there now. */
export default function CatchUp() {
  const { token, can } = useCmsAuth(), manage = can("config.manage"), { act, busy, version, said } = useAct();
  const now = usePoll<Reply>(`/api/admin/iptv/recordings?v=${version}`, 10_000), saved = usePoll<Settings>(manage ? `/api/admin/iptv/settings?v=${version}` : null, 60_000);
  const [draft, setDraft] = useState<Settings | null>(null), [lineup, setLineup] = useState<Channel[]>([]);
  useEffect(() => { if (token && manage) api<Channel[] | { channels: Channel[] }>(token, "/api/admin/iptv/channels").then((r) => setLineup(Array.isArray(r) ? r : r.channels), () => {}); }, [token, manage]);
  const s = draft ?? saved, set = (patch: Partial<Settings>) => setDraft({ ...s!, ...patch }), size = s?.catchupChannels.length ?? 0;
  return <>
    <Said said={said} />
    {now && now.hours > 0 && !now.answering && <p className="notice notice-error" role="alert">The recorder isn’t answering, so guests can’t watch earlier programmes. Check IPTV streaming under Management, Service health.</p>}
    <Panel title="On disk now" note="Guests open these from Schedule in Live TV, and can start the programme on air again.">
      <Table head={["Channel", "State", "From", "Size"]} empty={now === undefined ? "Reading…" : now === null ? "This couldn’t be read. Trying again." : "No channels are kept."}>
        {(now?.channels ?? []).map((c) => { const [cls, text] = STATE[c.state] ?? ["status-degraded", c.state]; return <tr key={c.id} style={{ cursor: "default" }}>
          <td>{c.number} {c.name}{!c.guide && <small className="cx-hint cx-warn">No programme guide, so guests see nothing to choose.</small>}</td>
          <td><span className={"status " + cls}>{text}</span></td><td>{c.from ? when(c.from) : "—"}</td><td>{c.bytes ? gb(c.bytes) : "—"}</td></tr>; })}
      </Table>
      {now?.bytes != null && now.hours > 0 && <p className="cx-hint cx-pad">{gb(now.bytes)} used of {gb(now.maxBytes!)} allowed. {gb(now.free!)} free on the disk. The oldest goes first, and the hotel’s own data always keeps a tenth of the disk.</p>}
    </Panel>
    {manage && s && <Panel title="What to keep" note={<>Record only channels your TV agreement allows. Channels need a <Link href="/iptv/channels">programme guide</Link>.</>}>
      <form className="cx-pad" onSubmit={(e) => { e.preventDefault(); void act("PUT", "/api/admin/iptv/settings", { catchupHours: s.catchupHours, catchupGb: s.catchupGb, catchupChannels: s.catchupChannels }, "Saved. Recording follows within half a minute.").then((ok) => ok && setDraft(null)); }}>
        <fieldset className="cx-plain" disabled={busy}><div className="form-grid">
          <Pick label="Keep programmes for" value={String(s.catchupHours)} options={[["0", "Off"], ["6", "6 hours"], ["24", "1 day"], ["48", "2 days"], ["72", "3 days"]]} onChange={(v) => set({ catchupHours: Number(v) })} hint="Turning this off deletes what is kept." />
          <label className="field"><span>Disk space to use (GB)</span><input className="input" type="number" min={20} max={20000} required value={s.catchupGb || ""} onChange={(e) => set({ catchupGb: Number(e.target.value) })} />
            <small className="cx-hint">{size && s.catchupHours ? `About ${Math.round(size * s.catchupHours * 2.2).toLocaleString()} GB for ${size} ${size === 1 ? "channel" : "channels"} at 5 Mbps.` : "One day of a 5 Mbps channel is about 53 GB."}</small></label>
        </div>
        <fieldset className="cx-plain"><legend className="cx-hint">Channels to keep. Each uses one of the channels streaming at once, all day.</legend>
          <div className="form-grid">{lineup.map((c) => <Tick key={c.id} label={`${c.number} ${c.name}${c.isActive ? "" : " (off)"}`} checked={s.catchupChannels.includes(c.id)} onChange={(on) => set({ catchupChannels: on ? [...s.catchupChannels, c.id] : s.catchupChannels.filter((v) => v !== c.id) })} />)}</div>
          {!lineup.length && <p className="cx-hint">No channels in the lineup yet.</p>}</fieldset>
        <div className="cx-actions"><span className="cx-grow" />{draft && <button type="button" className="btn" onClick={() => setDraft(null)}>Cancel</button>}<button className="btn btn-primary" disabled={!draft}>Save</button></div></fieldset>
      </form>
    </Panel>}
  </>;
}

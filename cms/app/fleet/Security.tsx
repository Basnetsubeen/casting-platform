import { useEffect, useState } from "react";
import { ChevronDown, RefreshCw } from "lucide-react";
import { FLEET, TrendPanel, type View } from "../components/charts";
import { City } from "./City";
import type { Client } from "./Dashboard";
import "./security.css";
import "./gateways.css";

type Site = {
  id: string; name: string; region: string; simulated: boolean; heldAt?: string; holdReason?: string;
  sample: { at:number; login:number|null; denied:number|null; ssh:number|null; firewall:string; blocked?:number|null; changed?:number|null; suspicious?:number|null } | null;
  findings: {title:string;severity:string}[];
  rating:number|null; day?:{threats:number;blocked:number}|null; partial:boolean; critical:boolean; faults:{id:string;state:string}[]; steps:string[];
};
type Result = { admin: boolean; rows:Site[]; total:number; review:number; missing:number; matched:number; local:boolean };
type Advice = { source:string; steps:{key:string; text:string}[] };
const sources:Record<string,string> = {
  local:"Prioritized by local Gemma", rules:"Standard checklist", busy:"Local model busy. Standard checklist",
  unavailable:"Model unavailable. Standard checklist", policy:"Priority set by safety rules",
};

function Review({ site, call, local, open, admin, reload }: { admin:boolean; reload:()=>void; site:Site; call:Client; local:boolean; open:()=>void }) {
  const [advice, setAdvice] = useState<Advice>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [ticket, setTicket] = useState(""), [problem, setProblem] = useState("");
  const [more, show] = useState(false);
  const sample = site.sample, n = (v?: number | null) => v == null ? <span className="muted">Not known</span> : v ? <b>{v.toLocaleString()}</b> : 0;
  const [tone, state] = site.heldAt ? ["red", "Support suspended"] : site.critical ? ["red", "Urgent"] : site.findings.length ? ["amber", "Review"] : site.partial ? ["none", "Not complete"] : ["green", "Nothing found"];
  async function review() {
    setBusy(true);
    setError(false);
    try {
      setAdvice(await call("/"+site.id+"/triage",{}) as unknown as Advice);
    } catch {
      setError(true);
    } finally { setBusy(false); }
  }
  return <tbody>
    <tr className="fl-row" onClick={() => show(!more)}>
      <td><button className="fl-name" aria-expanded={more} onClick={(e) => { e.stopPropagation(); show(!more); }}>{site.name}</button><small>{site.region}{site.simulated && ", simulation"}</small></td>
      <td><span className="gw-state"><i data-colour={tone} aria-hidden />{state}</span></td>
      <td>{site.rating === null ? <span className="muted">Not known</span> : <><b>{Math.round(site.rating)}</b> <span className="muted">of 100</span></>}</td>
      <td>{!site.day ? <span className="muted">Not known</span> : site.day.threats ? <><b>{site.day.threats.toLocaleString()}</b> <span className="muted">{site.day.blocked.toLocaleString()} blocked</span></> : "None"}</td>
      <td>{n(sample?.login)}</td><td>{n(sample?.denied)}</td><td>{n(sample?.ssh)}</td><td>{n(sample?.blocked)}</td><td className="fl-wrap">{sample?.changed == null || sample.suspicious == null ? n(null) : sample.changed + sample.suspicious === 0 ? "None" : <b className="sg-attention">{[[sample.suspicious, "suspicious program"], [sample.changed, "changed file"]].flatMap(([v, name]) => v ? [`${v} ${name}${v === 1 ? "" : "s"}`] : []).join(", ")}</b>}</td>
      <td>{sample?.firewall === "drop" ? "Blocks by default" : sample?.firewall === "changed" ? <b>Changed</b> : <span className="muted">Not known</span>}</td>
      <td><ChevronDown size={17} data-open={more} aria-hidden /></td>
    </tr>
    {more && <tr className="gw-more"><td colSpan={11}><div>
      {site.heldAt && <section className="notice" aria-label="Support suspended">
        <strong>{site.holdReason} · {new Date(site.heldAt).toLocaleString()}</strong>
        <p>New support sessions are blocked. Existing VPN leases can take up to 60 seconds to expire. Investigate locally and verify a fresh, clean report before releasing. Old grants remain revoked.</p>
        {admin && <form className="fl-actions" onSubmit={async e => {
          e.preventDefault(); setBusy(true); setProblem("");
          try { await call("/" + site.id + "/security/release", { heldAt: site.heldAt, ticket }); reload(); }
          catch (e) { setProblem((e as Error).message); }
          finally { setBusy(false); }
        }}>
          <input className="input" placeholder="Incident ticket" aria-label="Incident ticket" required minLength={4} maxLength={64} value={ticket} onChange={e => setTicket(e.target.value)} />
          <button className="fl-btn" disabled={busy}>Release support hold</button>
        </form>}
        {problem && <p role="alert">{problem}</p>}
      </section>}
      <div className="fl-actions">{!!site.steps.length && !advice && <button disabled={busy} className="fl-btn fl-primary" onClick={review}>{busy ? "Checking…" : local ? "Put checks in order" : "Show checklist"}</button>}<button className="fl-btn" onClick={open}>Open hotel</button></div>
      {site.findings.map((f) => <p key={f.title} className="sg-attention"><b>{f.severity === "critical" ? "Urgent" : "Review"}:</b> {f.title}</p>)}
      {!!site.faults.length && <p>Services with a problem: {site.faults.map((s) => s.id + " (" + s.state + ")").join(", ")}</p>}
      <p className="muted">{sample ? "Checked at " + new Date(sample.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + "." : "No current reading."}</p>
      {site.partial && <p>Some checks did not report, so this hotel can’t be called safe.</p>}
      {!site.partial && !site.findings.length && <p>No reading crossed its limit in the last five minutes.</p>}
      {error && <p role="alert">The checklist can’t be made right now. Refresh and try again.</p>}
      {advice && <div className="sg-plan" role="status">
        <strong>{sources[advice.source]}. Advice only.</strong>
        <ol>{advice.steps.map((step) => <li key={step.key}>{step.text}</li>)}</ol>
        {!advice.steps.length && <p>No outstanding checks.</p>}
        <button className="fl-btn" onClick={() => setAdvice(undefined)}>Close checklist</button>
      </div>}
    </div></td></tr>}
  </tbody>;
}

const VIEWS: View[] = [{ id: "rating", label: "Average security rating", lines: [["Rating", "rating"]] }, { id: "threats", label: "Threats", lines: [["Found", "threats"], ["Blocked", "blocked"]] }];
/** Hotels on one page, as the hub sends them. */
const SIZE = 50;
export function Security({call,showHotel}:{call:Client;showHotel:(id:string)=>void}) {
  const [filter,setFilter]=useState("all"), [q,search]=useState(""), [page,go]=useState(1);
  const [version,refresh]=useState(0);
  const [data,setData]=useState<Result>();
  const [error,fail]=useState(false);
  useEffect(()=>{
    const ac=new AbortController();
    let poll:ReturnType<typeof setTimeout>;
    async function load(){
      try {
        const query=new URLSearchParams({q,filter,page:String(page)});
        const next=await call("/portfolio/security?"+query,undefined,ac.signal);
        if(!ac.signal.aborted){setData(next as unknown as Result); fail(false);}
      } catch {
        if(!ac.signal.aborted){fail(true);setData(undefined);}
      }
      if (!ac.signal.aborted) poll=setTimeout(load,30000);
    }
    setData(undefined);
    const timer=setTimeout(load,200);
    return ()=>{ac.abort();clearTimeout(timer);clearTimeout(poll);};
  },[call,q,page,filter,version]);
  return <>
    <header className="cx-head fl-flex"><div><h1>Security</h1><p>Threats are for the last 24 hours. Everything else is the last five minutes at each hotel. A high number needs a look. It does not prove a break-in.</p></div>
      <button className="fl-btn" onClick={() => refresh((v) => v + 1)}><RefreshCw size={16} /> Refresh</button></header>
    <div className="wf-report" role="group" aria-label="Security status">
      {([["all", "Hotels", data?.total], ["review", "To review", data?.review], ["missing", "Incomplete", data?.missing]] as const).map(([value,label,count]) =>
        <button key={value} type="button" aria-pressed={filter === value} onClick={() => { setFilter(value); go(1); }}>
          {label}<strong>{count?.toLocaleString() ?? "…"}</strong>
        </button>)}
    </div>
    <TrendPanel title="Security at all hotels" path={FLEET} views={VIEWS} ranges={["24h", "7d", "30d", "60d"]} />
    {data && <City title="Security of these hotels" note="A taller tower has a better rating. A low one has none." measure="Rating" show={showHotel} hotels={data.rows.map((h) => ({ id: h.id, name: h.name, region: h.region, score: h.rating,
      tone: h.heldAt || h.critical ? "bad" as const : h.partial || !h.sample ? "none" as const : h.steps.length || h.findings.length ? "warn" as const : "ok" as const,
      text: h.heldAt ? "Remote support is on hold" : h.day?.threats ? `${h.day.threats.toLocaleString("en")} threats in 24 hours, ${h.day.blocked.toLocaleString("en")} blocked` : !h.sample ? "No report" : h.day ? "No threats in 24 hours" : "Threats not known" }))} />}
    <section className="fl-panel">
      <div className="fl-tools">
        <h2>Hotel security reports</h2>
        {(q || filter !== "all") && <button type="button" className="fl-btn" onClick={() => { search(""); setFilter("all"); go(1); }}>Clear filters</button>}
        <label className="fl-search"><input type="search" aria-label="Search security reports" placeholder="Hotel name, ID or region" maxLength={100} value={q} onChange={(e) => { search(e.target.value); go(1); }} /></label>
      </div>
      {error ? <p className="fl-empty" role="alert">Security reports are unavailable. Refresh to retry.</p> : !data ? <p className="fl-empty">Checking reports…</p> : !data.rows.length ? <p className="fl-empty">No matching hotels.</p>
        : <div className="fl-scroll"><table><thead><tr>{["Hotel", "State", "Rating", "Threats, 24 hours", "Failed sign-ins", "Denied actions", "SSH failures", "Devices blocked", "On the server", "Firewall"].map((h) => <th key={h}>{h}</th>)}<th aria-label="Details" /></tr></thead>
          {data.rows.map((site) => <Review reload={() => refresh(v => v + 1)} admin={data.admin} key={site.id + JSON.stringify([site.heldAt, site.steps, site.faults, site.findings, site.partial])} site={site} local={data.local} call={call} open={() => showHotel(site.id)} />)}</table></div>}
      {data && (page > 1 || data.matched > SIZE) && <footer className="fl-flex fl-pager"><span>{((page - 1) * SIZE + 1).toLocaleString()} to {Math.min(page * SIZE, data.matched).toLocaleString()} of {data.matched.toLocaleString()}</span><div>
        <button className="fl-btn" disabled={page === 1} onClick={() => go(page - 1)}>Previous</button>
        <button className="fl-btn" disabled={page * SIZE >= data.matched} onClick={() => go(page + 1)}>Next</button></div></footer>}
    </section>
    {data && <p className="fl-note">{data.local ? "A local model can put approved checks in order. It gets counts and service states only." : "Checklists come from fixed rules."} Checklists are advisory. Live reports of suspicious processes or missing default firewall protection automatically suspend remote support.</p>}
  </>;
}

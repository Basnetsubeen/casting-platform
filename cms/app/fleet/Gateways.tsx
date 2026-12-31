import { useEffect, useState, type FormEvent } from "react";
import { ChevronDown, RefreshCw } from "lucide-react";
import { FLEET, Spark, TrendPanel, type View } from "../components/charts";
import { Device3d, useSolid } from "../components/scene/View";
import type { Jack } from "../components/scene/device";
import type { Client } from "./Dashboard";
import "./security.css";
import "./gateways.css";

type Finding = { id: string; level: "urgent" | "soon"; title: string; because: string[]; checks: string[]; explainedBy?: string };
type Port = { id: string; role: string; light: string; speed: number; devices: number | null; mbpsIn: number | null; mbpsOut: number | null };
type Site = {
  id: string; name: string; region: string; simulated: boolean; received: string | null; state: string; findings: Finding[];
  gateway: null | { internet: string; latencyMs: number | null; ports: Port[]; release: string | null; uptimeSeconds: number; pendingChange: boolean; hours: { at: number; checks: number; failed: number; ms: number | null }[] };
};
type Pattern = { key: string; title: string; detail: string; region?: string; count: number; hotels: { id: string; name: string }[] };
type Result = { rows: Site[]; total: number; trouble: number; unknown: number; matched: number; assistant: boolean; patterns: Pattern[] };
type Answer = { source: string; summary: string; missing: string[]; causes: { hotel: string | null; name: string | null; cause: string; confidence: string; evidence: string[]; checks: string[] }[] };

const STATE: Record<string, [label: string, colour: string]> = {
  healthy: ["Healthy", "green"], attention: ["Needs attention", "amber"], offline: ["No internet", "red"], fault: ["Fault", "red"], alarm: ["Security alarm", "purple"],
  starting: ["Starting", "white"], working: ["Working on a change", "blue"], locate: ["Being located", "blue"], silent: ["Not reporting", "red"], unknown: ["No readings", "none"],
};
const ROLE: Record<string, string> = { WAN: "internet", HOTSPOT: "guest Wi-Fi", VLAN_TRUNK: "shared networks (VLANs)", IPTV: "TV headend", CORPORATE: "staff", PMS: "booking system", LAN: "private", MGMT: "management", PAIR: "spare device", SPARE: "not used" };
const PORT: Record<string, string> = { ok: "working", attention: "needs attention", lost: "no link", off: "empty" };
const INTERNET: Record<string, string> = { ok: "Works", names: "Names fail", down: "No answer", unknown: "Not checked" };
const NO_ANSWER: Record<string, string> = {
  declined: "Claude declined this question. Reword it to ask about the network.", unsupported: "Claude’s answer had no evidence in the readings, so it isn’t shown. Use the findings below.",
  unavailable: "Claude didn’t answer. Try again in a minute. The findings below don’t depend on it.", key: "Claude refused the hub’s key. Ask whoever runs the hub to check it.",
};
/** Hotels on one page, as the hub sends them. */
const SIZE = 50;
const EXAMPLES = ["What should I fix first?", "Do these faults have one cause?", "Why is the internet slow?"];

function Ask({ call, hotel, close }: { call: Client; hotel?: Site; close: () => void }) {
  const [question, write] = useState(""), [busy, work] = useState(false), [error, fail] = useState(""), [answer, show] = useState<Answer>();
  async function send(e: FormEvent) {
    e.preventDefault();
    work(true); fail(""); show(undefined);
    try { show(await call("/portfolio/ask", { question, ...(hotel && { hotel: hotel.id }) }) as unknown as Answer); }
    catch (x) { fail((x as Error).message); }
    finally { work(false); }
  }
  return <section className="fl-panel gw-ask">
    <form onSubmit={send}>
      <label htmlFor="gw-question">{hotel ? "Ask about " + hotel.name : "Ask about all gateways"}</label>
      <div className="gw-line">
        <input id="gw-question" value={question} minLength={3} maxLength={500} required placeholder={EXAMPLES[0]} onChange={(e) => write(e.target.value)} />
        <button className="fl-btn fl-primary" disabled={busy}>{busy ? "Thinking…" : "Ask Claude"}</button>
        {hotel && <button type="button" className="fl-btn" onClick={close}>All hotels</button>}
      </div>
      <div className="gw-examples">{EXAMPLES.map((x) => <button type="button" key={x} onClick={() => write(x)}>{x}</button>)}</div>
      <small>Claude gets the readings below with hotel names replaced by numbers. Don’t type guest or staff names. It can’t change anything.</small>
    </form>
    <div role="status">
      {error && <p className="sg-attention">{error}</p>}
      {answer && (answer.source !== "claude" ? <p>{NO_ANSWER[answer.source] ?? NO_ANSWER.unavailable}</p> : <div className="sg-plan">
        <p><strong>{answer.summary}</strong></p>
        {answer.causes.map((c, i) => <article key={i}>
          <h3>{c.name && <>{c.name}: </>}{c.cause}</h3>
          <small>{c.confidence[0].toUpperCase() + c.confidence.slice(1)} confidence</small>
          <p>Because: {c.evidence.join(" ")}</p>
          {!!c.checks.length && <ol>{c.checks.map((x) => <li key={x}>{x}</li>)}</ol>}
        </article>)}
        {!!answer.missing.length && <p>Not known: {answer.missing.join(" ")}</p>}
        <small>Advice from Claude. Check it before you act.</small>
      </div>)}
    </div>
  </section>;
}

/** "4 working, 1 no link", worst first. */
const portText = (ports: Port[]) => ["lost", "attention", "ok"].flatMap((l) => { const n = ports.filter((p) => p.light === l).length; return n ? [n + " " + PORT[l]] : []; }).join(", ") || "No cable";

function Gateway({ site, open, ask }: { site: Site; open: () => void; ask?: () => void }) {
  const [more, show] = useState(false), [port, choose] = useState<string | null>(null), { solid, lost, button } = useSolid("fl-btn");
  const g = site.gateway, [label, colour] = STATE[site.state] ?? STATE.unknown, silent = site.state === "silent";
  const checks = g?.hours.reduce((n, h) => n + h.checks, 0) ?? 0, failed = g?.hours.reduce((n, h) => n + h.failed, 0) ?? 0, first = site.findings[0];
  return <tbody>
    <tr className="fl-row" onClick={() => show(!more)}>
      <td><button className="fl-name" aria-expanded={more} onClick={(e) => { e.stopPropagation(); show(!more); }}>{site.name}</button><small>{site.region}{site.simulated && ", simulation"}</small></td>
      <td><span className="gw-state"><i data-colour={colour} aria-hidden />{label}</span></td>
      <td className="fl-wrap">{first ? <span className="gw-first" data-level={first.level}>{first.title}{site.findings.length > 1 && <small>and {site.findings.length - 1} more</small>}</span> : site.state === "unknown" ? "Not known" : "None"}</td>
      <td>{g && !silent ? <>{INTERNET[g.internet]}{g.latencyMs !== null && <small>{g.latencyMs} ms</small>}</> : "—"}</td>
      <td className="gw-day">{g ? <><Spark values={g.hours.map((h) => h.ms)} /><small>{checks ? `${Math.round((1000 * failed) / checks) / 10}% failed` : "No history yet"}</small></> : "—"}</td>
      <td className="fl-wrap">{g ? portText(g.ports) : "—"}{g?.pendingChange && !silent && <small>Change waiting for confirmation</small>}</td>
      <td>{g?.release ?? "—"}</td>
      <td><ChevronDown size={17} data-open={more} aria-hidden /></td>
    </tr>
    {more && <tr className="gw-more"><td colSpan={8}><div>
      <div className="fl-actions">{ask && <button className="fl-btn" onClick={ask}>Ask about it</button>}{g && button}<button className="fl-btn" onClick={open}>Open hotel</button>{!silent && <a className="fl-btn" href={"/fleet/open?hotel=" + site.id} target="_blank" rel="opener">Open controller</a>}</div>
      {g && solid && <div className="gw-solid"><Device3d chosen={port} pick={choose} lost={lost} lamp={{ colour: silent ? "off" : colour === "none" ? "off" : colour, signal: site.state === "locate" ? "fast" : "steady" }}
        jacks={g.ports.filter((p) => p.light !== "absent" && p.id !== "port8").map((p) => ({ id: p.id, name: ROLE[p.role] ?? p.role, state: (silent ? "off" : p.light) as Jack["state"], usb: p.id === "port7", mbpsIn: silent ? null : p.mbpsIn, mbpsOut: silent ? null : p.mbpsOut }))} /></div>}
      {g && <ul className="gw-ports" aria-label={silent ? "Ports in the last report" : "Ports"}>{g.ports.filter((p) => p.light !== "absent").map((p) => <li key={p.id} data-light={silent ? "off" : p.light} data-chosen={port === p.id || undefined}>
        <b>{p.id.replace("port", "")}</b> {ROLE[p.role]}<small>{PORT[p.light]}{!!p.devices && `, ${p.devices} devices`}</small></li>)}</ul>}
      {silent && <p>This hotel stopped reporting. The readings above are from its last report.</p>}
      {site.state === "unknown" && <p>This hotel hasn’t sent gateway readings{site.received ? ". Update its software, or check that the device service runs." : " yet."}</p>}
      {site.received && <p>Last report · {new Date(site.received).toLocaleString()}</p>}
      {g && !site.findings.length && <p>Nothing is wrong in the last report.</p>}
      {!!site.findings.length && <ul className="gw-findings">{site.findings.map((f) => <li key={f.id} data-level={f.level}>
        <strong>{f.level === "urgent" ? "Urgent" : "Soon"}: {f.title}</strong>
        <span>{f.because.join(" ")}</span>
        {f.explainedBy ? <span>Caused by: {site.findings.find((x) => x.id === f.explainedBy)?.title.toLowerCase()}.</span>
          : <ol>{f.checks.map((c) => <li key={c}>{c}</li>)}</ol>}
      </li>)}</ul>}
    </div></td></tr>}
  </tbody>;
}

const VIEWS: View[] = [
  { id: "use", label: "Internet use", unit: "Mbps", lines: [["Download", "down"], ["Upload", "up"]] },
  { id: "delay", label: "Response time", unit: "ms", lines: [["Average", "delay"]] },
  { id: "guests", label: "Guest devices", lines: [["Signed in", "guests"]] },
];
export function Gateways({ call, showHotel }: { call: Client; showHotel: (id: string) => void }) {
  const [filter, setFilter] = useState("all"), [q, search] = useState(""), [page, go] = useState(1), [version, refresh] = useState(0);
  const [report, setReport] = useState<{key:string; data:Result}>(), [error, fail] = useState(false), [about, setAbout] = useState<Site>();
  const key = new URLSearchParams({ q, filter, page: String(page) }).toString();
  const data = report?.key === key ? report.data : undefined;
  useEffect(() => {
    const ac = new AbortController();
    let poll: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const next = await call("/portfolio/gateways?" + key, undefined, ac.signal);
        if (!ac.signal.aborted) { setReport({key, data: next as unknown as Result}); fail(false); }
      } catch { if (!ac.signal.aborted) { fail(true); setReport(undefined); } }
      if (!ac.signal.aborted) poll = setTimeout(load, 30_000);
    }
    const timer = setTimeout(load, 200);
    return () => { ac.abort(); clearTimeout(timer); clearTimeout(poll); };
  }, [call, key, version]);
  return <>
    <header className="cx-head fl-flex"><div><h1>Gateways</h1><p>What each hotel’s gateway reports, what is probably wrong and what to check first.</p></div>
      <button className="fl-btn" onClick={() => refresh((v) => v + 1)}><RefreshCw size={16} /> Refresh</button></header>
    <div className="wf-report" role="group" aria-label="Gateway status">
      {([["all", "Gateways", data?.total], ["trouble", "With faults", data?.trouble], ["unknown", "No readings", data?.unknown]] as const).map(([value,label,count]) =>
        <button type="button" key={value} aria-pressed={filter === value} onClick={() => { setFilter(value); go(1); }}>
          {label}<strong>{count?.toLocaleString() ?? "…"}</strong>
        </button>)}
    </div>
    {data?.patterns.map((p) => <div key={p.key + p.title + (p.region ?? "")} className="fl-panel gw-pattern" role="status">
      <strong>{p.title}{p.region && ` (${p.region})`}</strong><p>{p.detail}</p>
      <small>{p.hotels.map((h) => h.name).join(", ")}{p.count > p.hotels.length && ` and ${p.count - p.hotels.length} more`}</small></div>)}
    {data?.assistant && <Ask key={about?.id ?? "all"} call={call} hotel={about} close={() => setAbout(undefined)} />}
    <TrendPanel title="All gateways over time" path={FLEET} views={VIEWS} ranges={["24h", "7d", "30d", "60d"]} />
    <section className="fl-panel">
      <div className="fl-tools">
        <h2>Hotel diagnostics</h2>
        {(q || filter !== "all") && <button className="fl-btn" type="button" onClick={() => { search(""); setFilter("all"); go(1); }}>Clear filters</button>}
        <label className="fl-search"><input type="search" aria-label="Search gateways" placeholder="Hotel name, ID or region" maxLength={100} value={q} onChange={(e) => { search(e.target.value); go(1); }} /></label>
      </div>
      {error ? <p className="fl-empty" role="alert">Gateway readings are unavailable. Refresh to retry.</p> : !data ? <p className="fl-empty">Reading gateways…</p> : !data.rows.length ? <p className="fl-empty">No matching hotels.</p>
        : <div className="fl-scroll"><table><thead><tr>{["Hotel", "State", "Problem", "Internet", "Response, 24 hours", "Ports", "Release"].map((h) => <th key={h}>{h}</th>)}<th aria-label="Details" /></tr></thead>
          {data.rows.map((site) => <Gateway key={site.id} site={site} open={() => showHotel(site.id)} ask={data.assistant ? () => { setAbout(site); window.scrollTo({ top: 0 }); } : undefined} />)}</table></div>}
      {data && (page > 1 || data.matched > SIZE) && <footer className="fl-flex fl-pager"><span>{((page - 1) * SIZE + 1).toLocaleString()} to {Math.min(page * SIZE, data.matched).toLocaleString()} of {data.matched.toLocaleString()}</span><div>
        <button className="fl-btn" disabled={page === 1} onClick={() => go(page - 1)}>Previous</button>
        <button className="fl-btn" disabled={page * SIZE >= data.matched} onClick={() => go(page + 1)}>Next</button></div></footer>}
    </section>
    {data && !data.assistant && <p className="fl-note">Questions to Claude are off. Problems come from built-in rules and nothing leaves this hub.</p>}
  </>;
}

import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, RefreshCw, Router } from "lucide-react";
import type { Client } from "./Dashboard";
import "./security.css";
import "./gateways.css";

type Finding = { id: string; level: "urgent" | "soon"; title: string; because: string[]; checks: string[]; explainedBy?: string };
type Port = { id: string; role: string; light: string; speed: number; devices: number | null };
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
const ROLE: Record<string, string> = { WAN: "internet", HOTSPOT: "guest Wi-Fi", VLAN_TRUNK: "shared networks (VLANs)", IPTV: "TV headend", CORPORATE: "staff", PMS: "booking system", LAN: "private", MGMT: "management", SPARE: "not used" };
const PORT: Record<string, string> = { ok: "working", attention: "needs attention", lost: "no link", off: "empty" };
const INTERNET: Record<string, string> = { ok: "Works", names: "Names fail", down: "No answer", unknown: "Not checked" };
const NO_ANSWER: Record<string, string> = {
  declined: "Claude declined this question. Reword it to ask about the network.", unsupported: "Claude’s answer had no evidence in the readings, so it isn’t shown. Use the findings below.",
  unavailable: "Claude didn’t answer. Try again in a minute. The findings below don’t depend on it.", key: "Claude refused the hub’s key. Ask whoever runs the hub to check it.",
};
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

function Gateway({ site, open, ask }: { site: Site; open: () => void; ask?: () => void }) {
  const g = site.gateway, [label, colour] = STATE[site.state] ?? STATE.unknown, silent = site.state === "silent";
  const checks = g?.hours.reduce((n, h) => n + h.checks, 0) ?? 0, failed = g?.hours.reduce((n, h) => n + h.failed, 0) ?? 0;
  return <article className="fl-panel sg-site">
    <div className="fl-flex">
      <div><small>{site.region} · {site.id}{site.simulated && " · Simulation"}</small>
        <h2>{site.name}</h2><span className="gw-state"><i data-colour={colour} aria-hidden />{label}</span></div>
      <div className="fl-actions">{ask && <button className="fl-btn" onClick={ask}>Ask about it</button>}<button className="fl-btn" onClick={open}>Open hotel <ArrowRight size={16} /></button></div>
    </div>
    {g && <>
      <ul className="gw-ports" aria-label={silent ? "Ports in the last report" : "Ports"}>{g.ports.filter((p) => p.light !== "absent").map((p) => <li key={p.id} data-light={silent ? "off" : p.light}>
        <b>{p.id.replace("port", "")}</b> {ROLE[p.role]}<small>{PORT[p.light]}{!!p.devices && ` · ${p.devices} devices`}</small></li>)}</ul>
      <p className="gw-facts">{silent && "Last report: "}Internet {INTERNET[g.internet].toLowerCase()}{g.latencyMs !== null && ` (${g.latencyMs} ms)`} · {checks ? `${Math.round((1000 * failed) / checks) / 10}% of checks failed in 24 hours` : "No 24-hour history"} · Version {g.release ?? "not reported"} · On for {g.uptimeSeconds >= 172_800 ? Math.floor(g.uptimeSeconds / 86_400) + " days" : Math.floor(g.uptimeSeconds / 3600) + " hours"}{g.pendingChange && " · A network change waits for confirmation"}</p>
    </>}
    {site.state === "unknown" && <p>This hotel hasn’t sent gateway readings{site.received ? ". Update its software, or check that the device service runs." : " yet."}</p>}
    {!!site.findings.length && <ul className="gw-findings">{site.findings.map((f) => <li key={f.id} data-level={f.level}>
      <strong>{f.level === "urgent" ? "Urgent" : "Soon"} · {f.title}</strong>
      <span>{f.because.join(" ")}</span>
      {f.explainedBy ? <span>Caused by: {site.findings.find((x) => x.id === f.explainedBy)?.title.toLowerCase()}.</span>
        : <details><summary>What to do</summary><ol>{f.checks.map((c) => <li key={c}>{c}</li>)}</ol></details>}
    </li>)}</ul>}
  </article>;
}

export function Gateways({ call, showHotel }: { call: Client; showHotel: (id: string) => void }) {
  const [filter, setFilter] = useState("all"), [q, search] = useState(""), [page, go] = useState(1), [version, refresh] = useState(0);
  const [data, setData] = useState<Result>(), [error, fail] = useState(false), [about, setAbout] = useState<Site>();
  useEffect(() => {
    const ac = new AbortController();
    let poll: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const next = await call("/portfolio/gateways?" + new URLSearchParams({ q, filter, page: String(page) }), undefined, ac.signal);
        if (!ac.signal.aborted) { setData(next as unknown as Result); fail(false); }
      } catch { if (!ac.signal.aborted) { fail(true); setData(undefined); } }
      if (!ac.signal.aborted) poll = setTimeout(load, 30_000);
    }
    const timer = setTimeout(load, 200);
    return () => { ac.abort(); clearTimeout(timer); clearTimeout(poll); };
  }, [call, q, page, filter, version]);
  return <section className="sg">
    <div className="fl-flex">
      <h1><Router size={28} /> Gateways</h1>
      <button className="fl-btn" onClick={() => refresh((v) => v + 1)}><RefreshCw size={16} /> Refresh</button>
    </div>
    <p>What each hotel’s gateway reports, what is probably wrong and what to check first.</p>
    {data?.patterns.map((p) => <div key={p.key + p.title + (p.region ?? "")} className="fl-panel gw-pattern" role="status">
      <strong>{p.title}{p.region && ` (${p.region})`}</strong><p>{p.detail}</p>
      <small>{p.hotels.map((h) => h.name).join(", ")}{p.count > p.hotels.length && ` and ${p.count - p.hotels.length} more`}</small></div>)}
    {data && (data.assistant ? <Ask key={about?.id ?? "all"} call={call} hotel={about} close={() => setAbout(undefined)} />
      : <p>Questions to Claude are off. The findings below come from built-in rules and nothing leaves this hub.</p>)}
    <div className="fl-flex sg-bar">
      <div className="fl-actions">{([["all", "Hotels", data?.total], ["trouble", "With faults", data?.trouble], ["unknown", "No readings", data?.unknown]] as const).map(([key, title, count]) =>
        <button key={key} className="fl-btn" aria-pressed={key === filter} onClick={() => { setFilter(key); go(1); }}>{title} · {count ?? "…"}</button>)}</div>
      <input type="search" aria-label="Search gateways" placeholder="Hotel name, ID or region" maxLength={100} value={q} onChange={(e) => { search(e.target.value); go(1); }} />
    </div>
    {error ? <p role="alert">Gateway readings are unavailable. Refresh to retry.</p> : !data ? <p>Reading gateways…</p> : <>
      {!data.rows.length && <p>No matching hotels.</p>}
      {data.rows.map((site) => <Gateway key={site.id} site={site} open={() => showHotel(site.id)} ask={data.assistant ? () => { setAbout(site); window.scrollTo({ top: 0 }); } : undefined} />)}
      {(page > 1 || data.matched > 20) && <div className="fl-flex">
        <button className="fl-btn" disabled={page === 1} onClick={() => go(page - 1)}>Previous</button>Page {page}
        <button className="fl-btn" disabled={page * 20 >= data.matched} onClick={() => go(page + 1)}>Next</button></div>}
    </>}
  </section>;
}

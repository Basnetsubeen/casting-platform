import { useCallback, useEffect, useMemo, useState } from "react";
import { Firewall, cleanGroups, type AddressGroup } from "./Firewall";
import { Globe2 } from "lucide-react";
import Drawer from "../components/Drawer";
import { Open, Panel, Pick, Table, Tick } from "../components/gateway/kit";
import CountryPicker from "../components/security/CountryPicker";
import type { SafeSearch } from "../components/security/useSecurity";
import BusyHours from "../components/wifi/BusyHours";
import type { BusyWindow } from "../components/wifi/shared";
import { api } from "../lib/api";
import { countryName } from "../lib/countries";
import catalog from "../lib/app-catalog.json";
import library from "../lib/app-library.json";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { UNIT_ICON } from "./Organisation";
import { indexTree, KINDS, type Tree } from "./tree";
import { plural } from "../lib/live";

/** `categories` is missing on a standard saved by an older hub. */
type Blocked = { apps: string[]; sites: string[]; files: string[]; categories?: string[] };
type Threats = "off" | "watch" | "block";
type Settings = { firewall?: AddressGroup[]; busy: Omit<BusyWindow, "planIds">[]; threats: Threats; guests: Blocked; hotel: Blocked; countries: string[]; safeSearch: SafeSearch };
type State = "following" | "stale" | "waiting" | "problem" | "unsupported";
type Data = { standards: { unitId: string; settings: Settings; updatedBy: string; updatedAt: string }[]; counts: Record<string, Partial<Record<State, number>>>; behind: number;
  hotels: { id: string; name: string; unitId: string | null; state: State; received: string | null; problem?: string }[] };
const ALL = "all", none = (): Blocked => ({ apps: [], sites: [], files: [] });
const EMPTY: Settings = { busy: [], threats: "off", guests: none(), hotel: none(), countries: [], safeSearch: { search: false, youtube: "off" } };
const YOUTUBE = { off: "Each hotel decides", moderate: "Moderate", strict: "Strict" };
const THREATS: Record<Threats, string> = { off: "Each hotel decides", watch: "Watch and report", block: "Block" };
const STATE: Record<State, [label: string, style: string, why: string]> = {
  stale: ["Stale", "status-degraded", "No current confirmation from this site. Check the last report and connectivity."],
  following: ["Follows", "status-online", ""], waiting: ["Waiting", "status-degraded", "It takes the change with its next report. Hotels that are offline catch up when they return."],
  problem: ["Not applied", "status-offline", "The hotel has not confirmed enforcement. Check the service version and health. It will retry."], unsupported: ["Can’t follow yet", "status-degraded", "Update this hotel, and turn on changes from the hub."],
};
const appName = new Map([...library.apps, ...catalog.apps].map((a) => [a.id, a.name])), kindName = new Map(library.categories.map((c) => [c.id, c.name])), fileName = new Map(catalog.files.map((f) => [f.id, f.name]));
const names = (b: Blocked) => [...(b.categories ?? []).map((c) => kindName.get(c) ?? c), ...b.apps.map((a) => appName.get(a) ?? a), ...b.files.map((f) => fileName.get(f) ?? f), ...b.sites];
const hotels = (n: number) => plural(n, "hotel");
const flip = (list: string[], v: string, on: boolean) => (on ? [...list, v] : list.filter((x) => x !== v));

/** Rules set once for a part of the organisation. Every hotel inside follows them. */
export function Standards({ tree, showHotel }: { tree: Tree | null | undefined; showHotel: (id: string) => void }) {
  const { token } = useCmsAuth();
  const index = useMemo(() => tree && indexTree(tree), [tree]);
  const [data, setData] = useState<Data | null>(), [at, setAt] = useState(ALL), [draft, setDraft] = useState<Settings | null>(null), [q, search] = useState("");
  const [busy, setBusy] = useState(false), [note, setNote] = useState<{ text: string; bad?: boolean }>(), [picking, setPicking] = useState<"guests" | "hotel" | "countries" | null>(null);
  const load = useCallback(() => (token ? api<Data>(token, "/api/fleet/standards").then(setData, () => setData((old) => old ?? null)) : Promise.resolve()), [token]);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 20_000); return () => clearInterval(t); }, [load]);
  const head = <header className="cx-head"><h1>Standards</h1><p>Set a rule once and every hotel inside follows it, new hotels too. Rules add to what a hotel sets itself, and a lower level can’t weaken a higher one.</p></header>;
  if (!index || !data) return <>{head}<section className="panel"><div className="empty">{tree === null || data === null ? <><p role="alert">Couldn’t load the standards.</p><button type="button" className="btn" onClick={() => void load()}>Try again</button></> : "Loading…"}</div></section></>;

  // A standard saved by an older hub has fewer parts.
  const saved = data.standards.find((s) => s.unitId === at), here = draft ?? { ...EMPTY, ...saved?.settings };
  const above = at === ALL ? [] : [ALL, ...index.path(at).slice(0, -1).map((u) => u.id)].flatMap((id) => { const s = data.standards.find((x) => x.unitId === id); return s ? [{ from: id === ALL ? "Every hotel" : index.unit(id)!.name, s: { ...EMPTY, ...s.settings } }] : []; });
  const name = at === ALL ? "Every hotel" : index.unit(at)?.name ?? "", reach = at === ALL ? tree!.rows.length : index.count(at);
  const inside = (unitId: string | null) => at === ALL || index.path(unitId).some((u) => u.id === at);
  const total = (Object.entries(data.counts) as [string, Partial<Record<State, number>>][]).filter(([id]) => inside(id)).reduce((n, [, c]) => { for (const k of Object.keys(c) as State[]) n[k] = (n[k] ?? 0) + c[k]!; return n; }, {} as Partial<Record<State, number>>);
  const edit = (patch: Partial<Settings>) => { setDraft({ ...here, ...patch }); setNote(undefined); };
  const go = (id: string) => { if (draft && !confirm("Leave without saving your changes to " + name + "?")) return; setAt(id); setDraft(null); setNote(undefined); };
  const save = async (settings: Settings) => {
    if (settings.firewall) settings = { ...settings, firewall: cleanGroups(settings.firewall) };
    if (JSON.stringify(settings.firewall ?? []) !== JSON.stringify(saved?.settings.firewall ?? []) &&
        !confirm(`Publish firewall changes to ${hotels(reach)} under ${name}? Review addresses and service ports before continuing.`)) return;
    setBusy(true);
    try {
      await api(token!, "/api/fleet/standards/" + encodeURIComponent(at), { method: "PUT", body: { settings, seen: saved?.updatedAt ?? null } });
      setDraft(null);
      setNote({ text: `Saved for ${hotels(reach)}. Check the status below for confirmation.` });
      await load();
    } catch (e) { setNote({ text: (e as Error).message, bad: true }); }
    setBusy(false);
  };
  const needle = q.trim().toLowerCase();
  const rows = [...tree!.units].map((u) => ({ u, path: index.path(u.id) })).sort((a, b) => a.path.map((p) => p.name).join("\u0000").localeCompare(b.path.map((p) => p.name).join("\u0000")));
  const Item = ({ id, label, depth, icon: Mark, count }: { id: string; label: string; depth: number; icon: typeof Globe2; count: number }) => <li><button type="button" aria-current={at === id || undefined} style={{ paddingLeft: 12 + depth * 16 }} onClick={() => go(id)}>
    <Mark size={16} aria-hidden /><span>{label}</span>{data.standards.some((s) => s.unitId === id) && <em>Has rules</em>}<small>{count.toLocaleString()}</small></button></li>;
  const block = (key: "guests" | "hotel" | "countries", title: string, text: string) => {
    const list = (s: Settings) => (key === "countries" ? s.countries.map(countryName) : names(s[key]));
    const mine = list(here), from = above.map((a) => [a.from, list(a.s)] as const).filter(([, l]) => l.length);
    return <Panel title={title} note={text} action={<button type="button" className="btn btn-sm" onClick={() => setPicking(key)}>Choose what to block</button>}>
      <div className="cx-pad"><p className="cx-chips">{mine.length ? mine.map((n) => <span key={n}>{n}</span>) : <span className="muted" data-plain>Nothing blocked here.</span>}</p>
        {from.map(([who, list]) => <p key={who} className="cx-chips"><strong>Also from {who}:</strong>{list.map((n) => <span key={n} data-from>{n}</span>)}</p>)}</div>
    </Panel>;
  };
  const from = (asks: (s: Settings) => boolean) => { const who = above.filter((a) => asks(a.s)).map((a) => a.from); return who.length ? `Already asked for by ${who.join(" and ")}.` : undefined; };
  const strongest = above.filter((a) => a.s.threats !== "off").sort((a, b) => (a.s.threats === "block" ? 0 : 1) - (b.s.threats === "block" ? 0 : 1))[0];
  const late = data.hotels.filter((h) => inside(h.unitId));
  return <>{head}
    <div className="st">
      <nav className="panel st-places" aria-label="Parts of the organisation">
        <input className="input" type="search" aria-label="Find a part" placeholder="Find a part" value={q} onChange={(e) => search(e.target.value)} />
        <ul>{!needle && <Item id={ALL} label="Every hotel" depth={0} icon={Globe2} count={tree!.rows.length} />}
          {rows.filter(({ u }) => !needle || u.name.toLowerCase().includes(needle)).map(({ u, path }) => <Item key={u.id} id={u.id} label={needle ? path.map((p) => p.name).join(" / ") : u.name} depth={needle ? 0 : path.length} icon={UNIT_ICON[u.kind]} count={index.count(u.id)} />)}</ul>
      </nav>
      <div className="st-main">
        <div className="st-title"><div><h2>{name}</h2><p className="cx-hint">{at === ALL ? "" : KINDS[index.unit(at)!.kind] + (index.path(at).length > 1 ? " in " + index.path(at).slice(0, -1).map((u) => u.name).join(" / ") : "") + ", "}{hotels(reach)}{saved ? `. Changed ${new Date(saved.updatedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })} by ${saved.updatedBy}` : ""}</p></div>
          <div className="st-counts">{(Object.keys(STATE) as State[]).filter((k) => total[k]).map((k) => <span key={k} className={"status " + STATE[k][1]}>{STATE[k][0]} {total[k]!.toLocaleString()}</span>)}</div></div>
        {note && <p className={"notice" + (note.bad ? " notice-error" : " notice-ok")} role={note.bad ? "alert" : "status"}>{note.text}</p>}
        <BusyHours list={here.busy.map((w) => ({ ...w, planIds: [] }))} above={above.flatMap((a) => a.s.busy.map((w) => ({ from: a.from, w: { ...w, planIds: [] } })))} note="Guest plans slow down at these times, by each hotel’s own clock."
          save={async (list) => edit({ busy: list.map(({ planIds: _, ...w }) => w) })} />
        <Firewall groups={here.firewall ?? []} inherited={above.flatMap(a => (a.s.firewall ?? []).map(group => ({from:a.from,group})))}
          change={firewall => edit({firewall})} />
        <Panel title="Threat checks" note="The least every hotel does. A hotel can choose something stronger."><div className="cx-pad st-one">
          <Pick label="At least" value={here.threats} options={Object.entries(THREATS)} onChange={(v) => edit({ threats: v as Threats })} hint={strongest ? `${strongest.from} already asks for: ${THREATS[strongest.s.threats].toLowerCase()}.` : undefined} /></div></Panel>
        {block("guests", "Blocked for guests", "On every guest network.")}
        {block("hotel", "Blocked on hotel networks", "Staff, TV and other networks the hotel owns.")}
        {block("countries", "Blocked countries", "No connection to or from these, on every network.")}
        <Panel title="Safe search for guests" note="Leaves adult results out of search and YouTube on guest networks."><div className="cx-pad"><div className="form-grid">
          <Pick label="Google, Bing and DuckDuckGo" value={here.safeSearch.search ? "on" : "off"} options={[["off", "Each hotel decides"], ["on", "Always safe"]]} onChange={(v) => edit({ safeSearch: { ...here.safeSearch, search: v === "on" } })} hint={from((s) => s.safeSearch.search)} />
          <Pick label="YouTube, at least" value={here.safeSearch.youtube} options={Object.entries(YOUTUBE)} onChange={(v) => edit({ safeSearch: { ...here.safeSearch, youtube: v as SafeSearch["youtube"] } })} hint={from((s) => s.safeSearch.youtube !== "off")} /></div></div></Panel>
        <Panel title={late.length ? `Not following yet: ${(at === ALL ? data.behind : late.length).toLocaleString()}` : total.following ? "Every hotel here follows" : "No rules reach a hotel here yet"} note={late.length ? "They keep their last rules until they catch up." : total.following ? "New hotels follow as soon as they report." : "Set one above, or higher up."}>
          {late.length > 0 && <Table head={["Hotel", "State", "Why", "Last report"]} empty="">{late.map((h) => <tr key={h.id} onClick={() => showHotel(h.id)}><td><Open onClick={() => showHotel(h.id)}>{h.name}</Open></td><td><span className={"status " + STATE[h.state][1]}>{STATE[h.state][0]}</span></td>
            <td style={{ whiteSpace: "normal" }}>{STATE[h.state][2]}</td><td>{h.received ? new Date(h.received).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "Never"}</td></tr>)}</Table>}
        </Panel>
        {draft && <div className="st-save" role="region" aria-label="Unsaved changes"><span>Not saved yet. This reaches {hotels(reach)}.</span>
          <button type="button" className="btn" disabled={busy} onClick={() => setDraft(null)}>Discard</button><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save(here)}>{busy ? "Saving…" : "Save for " + name}</button></div>}
      </div>
    </div>
    {picking === "countries" && <CountryPicker value={here.countries} close={() => setPicking(null)} done={(countries) => { edit({ countries }); setPicking(null); }} />}
    {picking && picking !== "countries" && <BlockDrawer title={picking === "guests" ? "Block for guests" : "Block on hotel networks"} value={here[picking]} close={() => setPicking(null)} done={(b) => { edit({ [picking]: b }); setPicking(null); }} />}
  </>;
}

function BlockDrawer({ title, value, close, done }: { title: string; value: Blocked; close: () => void; done: (b: Blocked) => void }) {
  const [apps, setApps] = useState(value.apps), [files, setFiles] = useState(value.files), [sites, setSites] = useState(value.sites.join("\n")), [bad, setBad] = useState(""), [kinds, setKinds] = useState(value.categories ?? []);
  return <Drawer title={title} onClose={close}><form onSubmit={(e) => {
    e.preventDefault();
    const list = [...new Set(sites.toLowerCase().split(/[\s,]+/).map((s) => s.replace(/^https?:\/\//, "").replace(/\/.*$/, "")).filter(Boolean))], wrong = list.find((s) => !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(s));
    if (wrong) return setBad(`“${wrong}” isn’t a website name. Use a name like example.com.`);
    done({ apps, files, sites: list, categories: kinds });
  }}>
    <label className="field"><span>Websites</span><textarea className="input" rows={4} value={sites} onChange={(e) => { setSites(e.target.value); setBad(""); }} placeholder="example.com" /><small className="cx-hint">One on each line. Their subdomains are blocked too.</small></label>
    {bad && <p className="notice notice-error" role="alert">{bad}</p>}
    <fieldset className="cx-plain cx-picks"><legend className="cx-label">Kinds of website</legend>{library.categories.map((c) => <Tick key={c.id} label={c.name} checked={kinds.includes(c.id)} onChange={(on) => setKinds(flip(kinds, c.id, on))} />)}</fieldset>
    <fieldset className="cx-plain cx-picks"><legend className="cx-label">Downloads</legend>{catalog.files.map((f) => <Tick key={f.id} label={f.name} checked={files.includes(f.id)} onChange={(on) => setFiles(flip(files, f.id, on))} />)}</fieldset>
    {[...new Set(catalog.apps.map((a) => a.group))].map((g) => <fieldset key={g} className="cx-plain cx-picks"><legend className="cx-label">{g}</legend>{catalog.apps.filter((a) => a.group === g).map((a) => <Tick key={a.id} label={a.name} checked={apps.includes(a.id)} onChange={(on) => setApps(flip(apps, a.id, on))} />)}</fieldset>)}
    <div className="cx-actions"><span className="cx-grow" /><button type="button" className="btn" onClick={close}>Cancel</button><button className="btn btn-primary">Use these</button></div>
  </form></Drawer>;
}

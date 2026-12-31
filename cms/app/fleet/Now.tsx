import { TriangleAlert, X } from "lucide-react";
import { useState } from "react";
import { timeAgo } from "../hooks/useDeviceManager";
import { LEVEL, SURE, type Cause } from "../lib/live";
import { usePoll } from "../components/console/bits";
import { Mark } from "../components/console/Live";
import { City3d, Globe3d, saysHere, useSolid, type Place } from "../components/scene/View";
import "../live.css";

type FleetCause = Pick<Cause, "id" | "level" | "sure" | "title" | "since" | "explains"> & { first?: string; hotels: { id: string; name: string }[]; count: number };
type State = "silent" | "waiting" | "revoked" | "bad" | "warn" | "ok";
type Reply = { now: number; total: number; reporting: number; silent: number; old: number; problems: number; causes: FleetCause[]; causesTotal: number;
  hotels: { id: string; name: string; region: string; state: State; score: number | null; problems: number | null; worst: string | null; /** Null until the hotel says where it is. */ place: Place | null }[] };

const LOOK: Record<State, { as: string; name: string; Shape?: typeof X }> = {
  ok: { as: "ok", name: "No large fault" }, warn: { as: "warn", name: "Needs a look", Shape: TriangleAlert }, bad: { as: "bad", name: "Serious fault", Shape: X },
  silent: { as: "off", name: "Not reporting", Shape: X }, waiting: { as: "none", name: "No report yet" }, revoked: { as: "none", name: "Key revoked" },
};
const KEY: State[] = ["ok", "warn", "bad", "silent", "waiting"];
const n = (v: number, one: string) => `${v.toLocaleString("en")} ${v === 1 ? one : one + "s"}`;

function headline(d: Reply) {
  if (!d.total) return "No hotels here yet";
  const wide = d.causes.filter((c) => c.count > 1);
  if (wide.length) { const top = wide.reduce((a, b) => (b.count > a.count ? b : a)); return `One cause affects ${top.count === d.total ? "every hotel" : n(top.count, "hotel")}`; }
  const hotels = d.hotels.filter((h) => h.state === "bad").length + Math.max(d.silent, d.hotels.filter((h) => h.state === "silent").length);
  return hotels ? `${n(hotels, "hotel")} ${hotels === 1 ? "needs" : "need"} you now` : d.causesTotal ? "Only small faults" : !d.reporting ? "No hotel has reported yet" : d.reporting < d.total ? "Some hotels have no current report" : "Nothing needs attention";
}

/** What is wrong in the chosen part of the organisation: the causes, and every hotel at a glance. */
export function Now({ scope, show }: { /** "&unit=…&brand=…" */ scope: string; show: (hotel: string) => void }) {
  const [chosen, view] = useState<"map" | "city">(), [group, gatherAt] = useState<string[]>([]);
  const [expanded, expand] = useState<boolean>(), { solid, lost, button } = useSolid("bd-mode");
  const data = usePoll<Reply>("/api/fleet/now" + scope.replace("&", "?"), 30_000), [open, setOpen] = useState(""), [over, setOver] = useState<FleetCause | null>(null);
  if (!data) return <p className={data === null ? "fl-warning" : "fl-note"} role={data === null ? "alert" : "status"}>{data === null ? "What is wrong across hotels can’t be read right now." : "Looking at every hotel…"}</p>;
  const lit = over ?? data.causes.find((c) => c.id === open), only = lit && new Set(lit.hotels.map((h) => h.id)), all = !lit || lit.count > lit.hotels.length;
  // The map comes first as soon as one hotel is on it.
  const placed = data.hotels.filter((h) => h.place), map = (chosen ?? (placed.length ? "map" : "city")) === "map", dim = (id: string) => !all && !only!.has(id), here = data.hotels.filter((h) => group.includes(h.id));
  const detailed = expanded ?? data.hotels.length <= 12;
  const regions = new Map<string, Reply["hotels"]>();
  for (const h of data.hotels) regions.set(h.region, [...(regions.get(h.region) ?? []), h]);
  return <div className="hm nw">
    <header className="hm-head"><h2>{headline(data)}</h2><p>{data.reporting.toLocaleString("en")} of {n(data.total, "hotel")} reporting.{data.old ? ` ${n(data.old, "hotel")} ${data.old === 1 ? "sends" : "send"} no causes. Update ${data.old === 1 ? "it" : "them"} to include ${data.old === 1 ? "it" : "them"} here.` : ""}</p></header>
    <div className="hm-main">
      <section className="hm-causes panel" aria-label="Causes"><header><h3>What is wrong, and why</h3></header>
        {!data.causes.length ? <div className="empty">{data.reporting > data.old ? "No reported causes in the latest checks." : "No hotel has sent this yet."}</div> : <ol>{data.causes.map((c, i) => { const [word, state] = LEVEL[c.level], shown = open === c.id; return <li key={c.id}>
          <button type="button" className="hm-cause" data-first={!i || undefined} data-state={state} aria-expanded={shown} onClick={() => setOpen(shown ? "" : c.id)} onPointerEnter={() => setOver(c)} onPointerLeave={() => setOver(null)}>
            <Mark state={state} /><span className="hm-what"><strong>{c.title}</strong>{(shown || !i) && c.first && <span><b>Do first</b> {c.first}</span>}
              <small>{c.count === 1 && !c.title.startsWith(c.hotels[0].name) ? c.hotels[0].name + ", " + word.toLowerCase() : word}, {SURE[c.sure].toLowerCase()}{c.since ? ", " + timeAgo(new Date(c.since).toISOString()) : ""}</small></span>
            <span className="hm-n">{c.count > 1 ? <><b>{c.count.toLocaleString("en")}</b> hotels</> : c.explains > 1 ? <><b>{c.explains}</b> problems</> : null}</span></button>
          {shown && <div className="nw-hotels">{c.hotels.map((h) => <button key={h.id} type="button" onClick={() => show(h.id)}>{h.name}</button>)}{c.count > c.hotels.length && <span>and {n(c.count - c.hotels.length, "more hotel")}</span>}</div>}</li>; })}</ol>}
        {data.causesTotal > data.causes.length && <p className="nw-more">The worst {data.causes.length} of {data.causesTotal.toLocaleString("en")}</p>}</section>
      <section className="bd" aria-label="Every hotel" data-detail={(detailed && !solid) || undefined} data-solid={solid || undefined} data-many={(!detailed && data.hotels.length > 150) || undefined}>
        <header><h3>Every hotel now</h3><ul aria-label="What the colours mean">{KEY.map((k) => { const { as, name, Shape } = LOOK[k]; return <li key={k}><i className="bd-key" data-state={as} aria-hidden>{Shape && <Shape size={10} strokeWidth={3} />}</i>{name}</li>; })}</ul>
          {!!data.hotels.length && button}
          {solid && !!data.hotels.length && <span className="nw-views" role="group" aria-label="3D picture">{([["map", "On the globe"], ["city", "By health"]] as const).map(([k, name]) => <button key={k} type="button" className="bd-mode" aria-pressed={map === (k === "map")} onClick={() => view(k)}>{name}</button>)}</span>}
          {!!data.hotels.length && !solid && <button type="button" className="bd-mode" aria-pressed={detailed} onClick={() => expand(!detailed)}>Hotel details</button>}
        </header>
        {solid && !!data.hotels.length && map ? <><p className="nw-more">{placed.length ? "Hotels at their real place, with day and night as they are now. A ring means the hotel reports. The small lights are towns with an airport." : "No hotel has said where it is yet."}{placed.length < data.hotels.length && ` ${n(data.hotels.length - placed.length, "hotel")} ${data.hotels.length - placed.length === 1 ? "has" : "have"} no location: set it in the hotel’s console under Hotel settings.`}</p>
          {!!placed.length && <Globe3d lost={lost} open={(ids) => (ids.length === 1 ? show(ids[0]) : gatherAt(ids))} places={new Map(placed.map((h) => [h.id, h.place!]))}
            pins={placed.map((h) => ({ id: h.id, name: h.name, text: h.worst ?? LOOK[h.state].name, tone: LOOK[h.state].as as "ok", score: h.score, dim: dim(h.id), lat: h.place!.lat, lon: h.place!.lon, live: !["silent", "waiting", "revoked"].includes(h.state) }))} />}
          {!!here.length && <div className="nw-here" role="region" aria-label="Hotels at this place"><header><h4>{n(here.length, "hotel")} here</h4><button type="button" className="bd-mode" onClick={() => gatherAt([])}>Close</button></header>
            <ul>{here.map((h) => <li key={h.id}><button type="button" onClick={() => show(h.id)}><b>{h.name}</b><span>{h.worst ?? LOOK[h.state].name}</span><small>{h.place && saysHere(h.place)}</small></button></li>)}</ul></div>}</>
        : solid && !!data.hotels.length ? <><p className="nw-more">A taller tower is a healthier hotel. A low one has no reading.</p><City3d open={show} lost={lost} regions={[...regions].map(([name, own]) => ({ name, hotels: own.map((h) => h.id).sort() }))}
          towers={data.hotels.map((h) => ({ id: h.id, name: h.name, text: h.worst ?? LOOK[h.state].name, tone: LOOK[h.state].as as "ok", score: h.score, dim: dim(h.id) }))} /></> :
        <div className="nw-regions">{[...regions].map(([region, own]) => { const off = own.filter((h) => h.state === "bad" || h.state === "silent").length; return <div key={region}><h4>{region}<small>{off ? `${off} of ${own.length} in trouble` : n(own.length, "hotel")}</small></h4>
          <div className="nw-wall">{own.map((h) => { const { as, name, Shape } = LOOK[h.state]; return <button key={h.id} type="button" data-state={as} data-dim={(!all && !only!.has(h.id)) || undefined} title={`${h.name}: ${h.worst ?? name}`} aria-label={`${h.name}: ${name}${h.worst ? ", " + h.worst : ""}`} onClick={() => show(h.id)}>
            {Shape && <Shape size={13} strokeWidth={2.6} aria-hidden />}<b>{h.name}</b><small>{h.score === null ? name : "Health " + h.score}</small>{detailed && (h.score !== null || (h.worst && h.worst !== name)) && <span>{h.worst ?? name}</span>}</button>; })}</div></div>; })}</div>}
        {data.total > data.hotels.length && <p className="nw-more">The {data.hotels.length.toLocaleString("en")} that need you most, of {data.total.toLocaleString("en")}</p>}
      </section>
    </div>
  </div>;
}

/** The causes one hotel sent, on its own page. */
export function HotelCauses({ value, live }: { value: unknown; live: boolean }) {
  const own = value as { problems: number; total: number; rows: (Omit<FleetCause, "id" | "hotels" | "count">)[] } | undefined;
  if (!live || !own) return null;
  return <div className="hm nw"><section className="hm-causes panel" aria-label="Causes"><header><h3>What is wrong, and why</h3>{own.problems > 0 && <p>{n(own.problems, "problem")} from {n(own.total, "cause")}</p>}</header>
    {!own.rows.length ? <div className="empty">Nothing needs attention.</div> : <ol>{own.rows.map((c, i) => { const [word, state] = LEVEL[c.level]; return <li key={i}><div className="hm-cause" data-state={state}><Mark state={state} /><span className="hm-what"><strong>{c.title}</strong>{c.first && <span><b>Do first</b> {c.first}</span>}
      <small>{word}, {SURE[c.sure].toLowerCase()}{c.since ? ", " + timeAgo(new Date(c.since).toISOString()) : ""}</small></span>{c.explains > 1 && <span className="hm-n"><b>{c.explains}</b> problems</span>}</div></li>; })}</ol>}</section></div>;
}

"use client";

import { useCallback, useState } from "react";
import { Radio as RadioIcon, ShieldAlert, Smartphone, Wifi } from "lucide-react";
import { useAct } from "../../hooks/useAct";
import { localDateTime as when } from "../../lib/local-time";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { Tile, usePoll } from "../console/bits";
import Drawer from "../Drawer";
import Said from "../Said";
import { Open, Panel, Pick, Table } from "./kit";
import WifiController from "./WifiController";

/** Mirrors `view()` in device-manager/src/air.ts. */
type Band = "2.4" | "5" | "6";
type Radio = { band: Band; channel: number | null; width: number | null; power: number | null; busy: number | null; other: number | null; retries: number | null; covers: number[]; options: number[]; full: number };
type Point = { id: string; name: string; model: string; online: boolean | null; phones: number | null; radios: Radio[] };
type Stranger = { id: string; name: string; channels: number[]; at: number; maker: string; plugged: boolean; copies: boolean; near: string[]; known: boolean };
type Trial = { point: string; name: string; band: Band; from: number | null; to: number | null; at: number; by: string; before: number | null; after: number | null; state: "trying" | "kept" | "back"; problem?: string };
export type Air = {
  controller: { kind: "meraki" | "unifi"; place: string; address?: string; port?: number; changes: boolean; can: { change: boolean; strangers: boolean }; at: number | null; problem: string | null } | null;
  points: Point[]; strangers: { others: number; channels: number[]; list: Stranger[] } | null; findings: { id: string; level: "warning" | "critical"; text: string; point?: string; band?: Band; try?: number }[]; trials: Trial[];
};

const steps = (from: number, to: number) => Array.from({ length: (to - from) / 4 + 1 }, (_, i) => from + i * 4);
const SCALE: Record<Band, number[]> = { "2.4": Array.from({ length: 13 }, (_, i) => i + 1), "5": [...steps(36, 64), ...steps(100, 144), ...steps(149, 177)], "6": steps(1, 233) };
const named = (c: number | null) => (c === null ? "Automatic" : "channel " + c), count = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
/** How full, in words. Retries stand in where a controller doesn't measure the air. */
const use = (r: Radio) => (r.busy !== null ? r.busy + "% in use" : r.retries !== null ? r.retries + "% sent again" : "Not measured");
const tone = (r: Pick<Radio, "busy" | "retries">) => { const v = r.busy ?? (r.retries === null ? null : r.retries * 2.8); return v === null ? undefined : v >= 70 ? "bad" : v >= 50 ? "warn" : "good"; };

/** One band: every channel in use, which access points share it, and what is heard from next door. */
function Spectrum({ band, points, heard, picked, onPick }: { band: Band; points: Point[]; heard: number[] | null; picked: string; onPick: (key: string) => void }) {
  const scale = SCALE[band], blocks = new Map<string, { from: number; to: number; on: number[]; radios: Radio[] }>();
  for (const p of points) for (const r of p.radios) {
    const at = r.covers.map((c) => scale.indexOf(c)).filter((i) => i >= 0);
    if (r.band !== band || !at.length) continue;
    const key = band + ":" + r.covers.join(), b = blocks.get(key) ?? { from: at[0], to: at.at(-1)!, on: [], radios: [] };
    b.on.push(r.channel!); b.radios.push(r); blocks.set(key, b);
  }
  if (!blocks.size) return null;
  // Blocks that overlap go below each other.
  const rows: number[] = [], placed = [...blocks].sort(([, a], [, b]) => a.from - b.from || b.to - a.to).map(([key, b]) => { let row = rows.findIndex((end) => end < b.from); if (row < 0) row = rows.push(0) - 1; rows[row] = b.to; return { key, row, ...b }; });
  const near = scale.map((c) => heard?.filter((h) => h === c && (band === "2.4") === (h <= 14)).length ?? 0), others = band !== "6" && near.some(Boolean);
  return <figure className="wa-band"><figcaption>{band} GHz</figcaption><div className="wa-scroll"><div className="wa-grid" style={{ gridTemplateColumns: `repeat(${scale.length}, minmax(${band === "2.4" ? 44 : 26}px, 1fr))` }}>
    {scale.map((c, i) => <span key={c} className="wa-ch" style={{ gridColumn: i + 1, gridRow: 1 }} data-gap={i > 0 && c - scale[i - 1] > 4 || undefined}>{c}</span>)}
    {placed.map((b) => { const worst = b.radios.reduce((a, r) => ((r.busy ?? r.retries ?? -1) > (a.busy ?? a.retries ?? -1) ? r : a)), on = [...new Set(b.on)].sort((x, y) => x - y);
      return <button key={b.key} type="button" className="wa-block" data-tone={tone(worst)} aria-pressed={picked === b.key} style={{ gridColumn: `${b.from + 1} / ${b.to + 2}`, gridRow: b.row + 2 }} onClick={() => onPick(picked === b.key ? "" : b.key)}
        title={`${band} GHz, channel ${on.join(" and ")}: ${count(b.radios.length, "access point", "access points")}, up to ${use(worst)}`}><strong>{b.radios.length}</strong><span>{worst.busy === null ? "" : worst.busy + "%"}</span></button>; })}
    {others && near.map((n, i) => n > 0 && <span key={i} className="wa-near" style={{ gridColumn: i + 1, gridRow: rows.length + 2 }} title={`Channel ${scale[i]}: ${count(n, "access point that isn’t yours", "access points that aren’t yours")}`}>{n}</span>)}
  </div></div></figure>;
}

function PointDetails({ point, first, trial, air, onClose, act, busy, said }: { point: Point; /** What to offer at once. */ first: Partial<Record<Band, string>>; trial?: Trial; air: Air; onClose: () => void } & Pick<ReturnType<typeof useAct>, "act" | "busy" | "said">) {
  const { can } = useCmsAuth(), may = can("network.manage") && !!air.controller?.changes && point.online === true && !trial, [to, setTo] = useState(first);
  return <Drawer title={point.name} onClose={onClose}><Said said={said} />
    {trial && <p className="notice" role="status">Trying {named(trial.to)} on {trial.band} GHz since {when(trial.at)}. The old one comes back by itself if the air gets worse.</p>}
    <dl className="facts">{([["State", point.online === null ? "Unknown" : point.online ? "Working" : "Not answering"], ["Model", point.model], ["Phones and laptops", point.phones]] as [string, string | number | null][]).filter(([, v]) => v !== null && v !== "").map(([k, v]) => <div key={k} style={{ display: "contents" }}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
    {point.radios.map((r) => <section key={r.band}><h3 className="eq-h">{r.band} GHz</h3>
      <dl className="facts">{([["Channel", r.channel === null ? "Not known" : r.channel + (r.width ? `, ${r.width} MHz wide` : "")], ["Air", use(r)], ["Not Wi-Fi", r.other === null ? null : r.other + "%"], ["Full in the last day", count(r.full, "hour", "hours")], ["Power", r.power === null ? null : r.power + " dBm"]] as [string, string | null][]).filter(([, v]) => v).map(([k, v]) => <div key={k} style={{ display: "contents" }}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {may && r.channel !== null && <div className="wa-move"><Pick label="Try another channel" value={to[r.band] ?? ""} none="Choose" options={[...r.options.map((c, i): [string, string] => [String(c), `${c}${i ? "" : ", emptiest"}`]), ["auto", "Let the controller choose"]]} onChange={(v) => setTo({ ...to, [r.band]: v })} />
        <button type="button" className="btn btn-primary" disabled={busy || !to[r.band]} onClick={() => confirm(`Change ${point.name} to ${to[r.band] === "auto" ? "an automatic channel" : "channel " + to[r.band]}? Phones on it reconnect, which takes a few seconds.`) && void act("POST", "/api/dm/air/move", { point: point.id, band: r.band, channel: to[r.band] === "auto" ? null : Number(to[r.band]) })}>Try it</button></div>}
    </section>)}
    {can("network.manage") && air.controller?.can.change && !air.controller.changes && <p className="cx-hint">To change channels from here, allow it under Controller settings.</p>}
  </Drawer>;
}

/** Network → Wi-Fi radio. */
export default function WifiAir() {
  const { can } = useCmsAuth(), manage = can("network.manage"), { act, busy, version, said, clear } = useAct(), air = usePoll<Air>("/api/dm/air?n=" + version, 30_000);
  const [open, setOpen] = useState(""), [first, setFirst] = useState<Partial<Record<Band, string>>>({}), [picked, pick] = useState(""), [settings, setSettings] = useState(false), close = useCallback(() => { setOpen(""); setSettings(false); }, []);
  if (!air) return <Panel title="Wi-Fi radio"><div className="empty">{air === null ? <p role="alert">The service that reads the Wi-Fi isn’t answering. Update this server, or look at it under System, Services.</p> : "Loading…"}</div></Panel>;
  const { controller: c, points, strangers, findings, trials } = air, form = settings && <WifiController now={c} onClose={close} onSaved={() => { close(); void act("GET", "/api/dm/air"); }} />;
  if (!c) return <><Said said={said} /><Panel title="Connect the hotel’s Wi-Fi controller"><div className="empty"><p>This page reads Cisco Meraki or UniFi: which channel every access point uses, how full the air is, and, with Meraki, who copies the hotel’s Wi-Fi name.</p>
    {manage ? <button type="button" className="btn btn-primary" onClick={() => setSettings(true)}>Connect a controller</button> : <p>Ask someone who runs the network to connect it.</p>}</div></Panel>{form}</>;

  const on = points.filter((p) => p.online), off = points.filter((p) => p.online === false), radios = on.flatMap((p) => p.radios), measured = radios.filter((r) => r.busy !== null), most = measured.reduce<Radio | null>((a, r) => (!a || r.busy! > a.busy! ? r : a), null);
  const wrong = strangers?.list.filter((s) => !s.known).length ?? 0, phones = points.some((p) => p.phones !== null) ? points.reduce((n, p) => n + (p.phones ?? 0), 0) : null, point = points.find((p) => p.id === open);
  const shown = points.filter((p) => !picked || p.radios.some((r) => r.band + ":" + r.covers.join() === picked)), trying = (id: string) => trials.find((t) => t.point === id && t.state === "trying");
  const see = (id: string, band?: Band, to?: number) => { clear(); setFirst(band && to !== undefined ? { [band]: String(to) } : {}); setOpen(id); };
  const cell = (p: Point, band: Band) => { const r = p.radios.find((x) => x.band === band); return <td key={band}>{!r || r.channel === null ? <span className="muted">—</span> : <span className="wa-cell"><span>{r.channel}{r.width ? <small>{r.width} MHz</small> : null}</span><span className={"status " + { good: "status-online", warn: "status-degraded", bad: "status-offline", none: "" }[tone(r) ?? "none"]}>{use(r)}</span></span>}</td>; };
  const bands = (["2.4", "5", "6"] as const).filter((b) => points.some((p) => p.radios.some((r) => r.band === b)));
  return <>
    {c.problem && <p className="notice notice-error" role="alert">{c.problem}{c.at ? ` What you see is from ${when(c.at)}.` : ""}</p>}{!point && <Said said={said} />}
    <div className="kpis">
      <Tile icon={<Wifi size={16} aria-hidden />} label="Access points working" value={on.length} of={points.length} note={off.length ? count(off.length, "doesn’t answer", "don’t answer") : "All answer"} tone={off.length ? "bad" : "good"} href="#wa-points" />
      <Tile icon={<Smartphone size={16} aria-hidden />} label="Phones and laptops" value={phones ?? "—"} note="On Wi-Fi now" href="#wa-points" />
      <Tile icon={<RadioIcon size={16} aria-hidden />} label="Fullest channel" value={most ? most.busy + "%" : "—"} note={most ? `Channel ${most.channel}, ${most.band} GHz` : "Not measured by this controller"} tone={most ? tone(most) : undefined} href="#wa-air" />
      <Tile icon={<ShieldAlert size={16} aria-hidden />} label="Not yours, and a risk" value={strangers ? wrong : "—"} note={strangers ? count(strangers.others, "harmless neighbour", "harmless neighbours") : "UniFi doesn’t tell this"} tone={!strangers ? undefined : wrong ? "bad" : "good"} href="#wa-strangers" />
    </div>
    <Panel title="What to look at" note={c.at ? `Read from ${c.kind === "meraki" ? "Meraki" : "UniFi"}, ${c.place}, ${when(c.at)}` : undefined} action={manage && <button type="button" className="btn" onClick={() => { clear(); setSettings(true); }}>Controller settings</button>}>
      <Table head={["Level", "What", ""]} empty={c.problem ? "Nothing can be said until the controller answers." : "Nothing stands out. Channels that were full for two hours or more in a day appear here."}>{findings.map((f) => <tr key={f.id} style={{ cursor: "default" }}>
        <td><span className={"status " + (f.level === "critical" ? "status-offline" : "status-degraded")}>{f.level === "critical" ? "Act now" : "Improve"}</span></td><td className="eq-text">{f.text}</td>
        <td>{f.point && <button type="button" className="btn btn-sm" onClick={() => see(f.point!, f.band, f.try)}>{f.try !== undefined && c.changes && manage ? `Move to ${f.try}` : "Look"}</button>}</td></tr>)}</Table>
    </Panel>
    <Panel id="wa-air" title="Channels in use" note={<>Each bar is a channel, with how many of your access points share it and how full it is at most. Choose one to see them below.{strangers?.channels.length ? " Grey numbers are access points that aren’t yours." : ""}</>}>
      <div className="cx-pad">{bands.length ? bands.map((b) => <Spectrum key={b} band={b} points={on} heard={strangers?.channels ?? null} picked={picked} onPick={pick} />) : <p className="cx-hint">No access point says which channel it uses.</p>}</div>
    </Panel>
    <Panel id="wa-points" title="Access points" action={picked && <button type="button" className="btn btn-sm" onClick={() => pick("")}>Show all {points.length}</button>}>
      <Table head={["Access point", "State", "Phones", ...bands.map((b) => b + " GHz")]} empty="The controller has no access points for this hotel.">{shown.map((p) => <tr key={p.id} onClick={() => see(p.id)}>
        <td><Open onClick={() => see(p.id)}>{p.name}</Open></td><td><span className={"status " + (p.online ? "status-online" : p.online === false ? "status-offline" : "")}>{trying(p.id) ? "Trying a channel" : p.online ? "Working" : p.online === false ? "Not answering" : "Unknown"}</span></td><td>{p.phones ?? "—"}</td>{bands.map((b) => cell(p, b))}</tr>)}</Table>
    </Panel>
    {strangers && <Panel id="wa-strangers" title="Access points that aren’t yours" note={`${count(strangers.others, "harmless neighbour is", "harmless neighbours are")} counted and not named.`}>
      <Table head={["Name", "Why it matters", "Heard best at", "Channel", ""]} empty="None copies the hotel’s Wi-Fi name, and none is on a hotel cable.">{strangers.list.map((s) => <tr key={s.id} style={{ cursor: "default" }}><td>{s.name || "Hidden name"}<br /><small className="mono muted">{s.id}</small></td>
        <td className="eq-text"><span className={"status " + (s.known ? "" : "status-offline")}>{s.known ? "You know it" : s.copies ? "Copies your Wi-Fi name" : "On a hotel cable"}</span></td><td>{s.near.slice(0, 2).join(", ") || "—"}</td><td>{s.channels.join(", ") || "—"}</td>
        <td>{manage && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void act("POST", "/api/dm/air/known", { id: s.id, known: !s.known })}>{s.known ? "Watch it again" : "I know it"}</button>}</td></tr>)}</Table>
    </Panel>}
    {trials.length > 0 && <Panel title="Channel changes"><Table head={["When", "Access point", "Change", "Result", ""]} empty="">{trials.map((t) => { const latest = trials.find((x) => x.point === t.point && x.band === t.band) === t;
      return <tr key={t.point + t.at} style={{ cursor: "default" }}><td>{when(t.at)}<br /><small className="muted">{t.by.replace(/^console:/, "")}</small></td><td>{t.name}, {t.band} GHz</td><td>{t.from ?? "Automatic"} to {t.to ?? "automatic"}</td>
        <td className="eq-text"><span className={"status " + (t.state === "kept" ? "status-online" : t.state === "trying" ? "status-degraded" : "")}>{t.state === "kept" ? "Kept" : t.state === "trying" ? "Trying" : "Put back"}</span>{t.before !== null && t.after !== null && ` ${t.before}% before, ${t.after}% after.`}{t.problem && " " + t.problem}</td>
        <td>{manage && latest && t.state !== "back" && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void act("POST", "/api/dm/air/back", { point: t.point, band: t.band }, "The old channel is back.")}>Put back</button>}</td></tr>; })}</Table></Panel>}
    {point && <PointDetails point={point} first={first} trial={trying(point.id)} air={air} onClose={close} act={act} busy={busy} said={said} />}{form}
  </>;
}

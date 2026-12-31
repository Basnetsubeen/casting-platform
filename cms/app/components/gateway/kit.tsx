"use client";

import { useEffect, useState } from "react";
import { lineName, lines, groupText, listOf, networksOf, remotes, SERVICE_GROUPS, SERVICES, serviceName, type Net, type Plan, type Rule, type Service, type ServiceGroup } from "../../lib/gateway";
import Drawer from "../Drawer";
import { useGateway } from "./GatewayProvider";

/** Waits for the gateway, then hands its page a plan that is always there. */
export function WithPlan({ children }: { children: (plan: Plan) => React.ReactNode }) {
  const { plan, state, error, busy, load } = useGateway();
  if (plan && state) return <>
    {state.simulation && <p className="notice">This server has no gateway hardware. Changes go to a simulator.</p>}
    {plan.ports.length < 3 && <p className="notice notice-error" role="alert">At least three network ports are needed. Check the port map on the server.</p>}
    {children(plan)}
  </>;
  return <section className="panel"><div className="empty">{busy && !error ? "Reading the gateway…" : <>
    <p role="alert">{error || "The gateway hasn’t answered."}</p><button type="button" className="btn" onClick={load}>Try again</button></>}</div></section>;
}

export function Text({ label, value, onChange, hint, placeholder, wide, mono, required }: { label: string; value: string; onChange: (v: string) => void; hint?: React.ReactNode; placeholder?: string; wide?: boolean; mono?: boolean; required?: boolean }) {
  return <label className={"field" + (wide ? " span-2" : "")}><span>{label}</span>
    <input className={"input" + (mono ? " mono" : "")} value={value} placeholder={placeholder} spellCheck={false} required={required} onChange={(e) => onChange(e.target.value)} />
    {hint && <small className="cx-hint">{hint}</small>}</label>;
}
export function Num({ label, value, onChange, hint, min, max, wide }: { label: string; value?: number; onChange: (v: number) => void; hint?: React.ReactNode; min?: number; max?: number; wide?: boolean }) {
  return <label className={"field" + (wide ? " span-2" : "")}><span>{label}</span>
    <input className="input" type="number" min={min} max={max} value={value ?? ""} onChange={(e) => onChange(Number(e.target.value))} />
    {hint && <small className="cx-hint">{hint}</small>}</label>;
}
/** Comma-separated values. Keeps what was typed while the list behind it stays clean. */
export function List({ label, value, onChange, ...rest }: { label: string; value?: string[]; onChange: (v: string[]) => void; hint?: React.ReactNode; placeholder?: string; wide?: boolean; mono?: boolean }) {
  return <Text label={label} value={(value ?? []).join(", ")} onChange={(v) => onChange(listOf(v))} {...rest} />;
}
export function Pick({ label, value, onChange, options, hint, wide, none }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][]; hint?: React.ReactNode; wide?: boolean; none?: string }) {
  return <label className={"field" + (wide ? " span-2" : "")}><span>{label}</span>
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
      {none !== undefined && <option value="">{none}</option>}
      {!!value && !options.some(([id]) => id === value) && <option value={value}>Choose again</option>}
      {options.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select>
    {hint && <small className="cx-hint">{hint}</small>}</label>;
}
export function Tick({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: React.ReactNode }) {
  return <label className="cx-tick span-2"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /><span>{label}{hint && <small className="cx-hint">{hint}</small>}</span></label>;
}
export const hours = (s: number) => s % 86400 === 0 ? s / 86400 + (s === 86400 ? " day" : " days") : s % 3600 === 0 ? s / 3600 + (s === 3600 ? " hour" : " hours") : Math.round(s / 60) + " min";
const LEASES = [900, 3600, 14400, 43200, 86400, 259200, 604800];
export const LeasePick = ({ value, onChange }: { value: number; onChange: (v: number) => void }) => <Pick label="Lease time" value={String(value)} options={[...new Set([...LEASES, value])].sort((a, b) => a - b).map((v) => [String(v), hours(v)])} onChange={(v) => onChange(Number(v))} hint="How long a device keeps its address. Shorter suits busy guest networks." />;
/** Opens the thing another page linked to, such as /network/networks?open=vlan30. */
export function useOpened(open: (id: string) => void) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { const id = new URLSearchParams(location.search).get("open"); if (id) { open(id); history.replaceState(null, "", location.pathname); } }, []);
}
/** `groups` and `onGroup` add service groups to the list: the hotel's own, then the ready-made ones. */
export function ServicePick({ value, onChange, groups, onGroup }: { value: Partial<Rule>; onChange: (v: Service) => void; groups?: ServiceGroup[]; onGroup?: (g: ServiceGroup) => void }) {
  const group = value.protocol === "group", [custom, setCustom] = useState(!group && !serviceName(value));
  const s: Service = { protocol: value.protocol === "group" ? "any" : value.protocol ?? "any", port: value.port, portEnd: value.portEnd };
  const all = onGroup ? [...(groups ?? []), ...SERVICE_GROUPS.filter((g) => !groups?.some((v) => v.name === g.name))] : [];
  return <>
    <Pick label="Service" value={group ? "group:" + value.service : custom ? "custom" : serviceName(value) ?? ""} options={[...Object.keys(SERVICES).map((k): [string, string] => [k, k]), ...all.map((g): [string, string] => ["group:" + g.name, "Group: " + g.name]), ["custom", "Another port…"]]}
      hint={group ? groupText(all.find((g) => g.name === value.service) ?? { name: "" }) : undefined}
      onChange={(v) => { const g = all.find((o) => "group:" + o.name === v); setCustom(v === "custom"); if (g) onGroup!(g); else onChange(v === "custom" ? { protocol: "tcp", port: s.port ?? 8443 } : SERVICES[v]); }} wide={custom} />
    {custom && <>
      <Pick label="Protocol" value={s.protocol} options={[["tcp", "TCP"], ["udp", "UDP"]]} onChange={(v) => onChange({ ...s, protocol: v as "tcp" })} />
      <Text label="Port or range" value={s.port ? s.port + (s.portEnd !== undefined ? "-" + (s.portEnd || "") : "") : ""} placeholder="8443 or 5000-5010" onChange={(v) => {
        const [a, b] = v.replace(/[^\d-]/g, "").split("-");
        onChange({ protocol: s.protocol, port: a ? Number(a) : undefined, ...(b === undefined ? {} : { portEnd: Number(b) }) });
      }} />
    </>}
  </>;
}

export const local = (at: number) => new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
export const when = (at: number) => new Date(at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
/** Something that ends by itself, so nobody has to remember to close it. */
export function Ends({ value, onChange }: { value?: number; onChange: (v?: number) => void }) {
  return <>
    <Pick label="Ends" value={value ? "at" : ""} none="Never" options={[["1", "In 1 hour"], ["8", "In 8 hours"], ["24", "In 1 day"], ["168", "In 1 week"], ["at", value && value <= Date.now() ? "Ended" : "At this time"]]}
      onChange={(v) => onChange(!v ? undefined : v === "at" ? value ?? Date.now() + 3_600_000 : Math.round(Date.now() / 60_000 + Number(v) * 60) * 60_000)} />
    {value ? <label className="field"><span>Until</span><input className="input" type="datetime-local" value={local(value)} onChange={(e) => { const at = Date.parse(e.target.value); if (at) onChange(at); }} /><small className="cx-hint">On your own clock. Open connections are ended too.</small></label> : <span />}
  </>;
}
export const zoneOptions = (d: Plan, keep: (n: Net) => boolean = () => true): [string, string][] => (d.zones ?? []).filter((z) => z.name && z.networks.length && z.networks.every((id) => networksOf(d).some((n) => n.id === id && keep(n)))).map((z) => ["zone:" + z.name, "Zone: " + z.name]);
export const netOptions = (d: Plan, keep: (n: Net) => boolean = () => true): [string, string][] => networksOf(d).filter(keep).map((n) => [n.id, n.name + ", " + n.subnet]);
export const lineOptions = (d: Plan): [string, string][] => lines(d).map((p) => [p.portId, lineName(p)]);
export const remoteOptions = (d: Plan, keep: (id: string) => boolean = () => true): [string, string][] => remotes(d).filter((r) => keep(r.id)).map((r) => [r.id, (r.id === "vpn" ? "" : r.id.startsWith("vpn") ? "VPN: " : "IPsec: ") + r.name]);
/** Lists with names only fit where traffic goes to the internet. */
export const listOptions = (d: Plan, names = false): [string, string][] => (d.addressLists ?? []).filter((l) => l.name && (names || !l.hosts?.length)).map((l) => [l.name, l.name]);

/** What is open in the side panel, and the plan from before it opened. */
export function useEditing<K>() {
  const { plan, update } = useGateway();
  const [at, set] = useState<{ key: K; before: Plan } | null>(null);
  return {
    key: at?.key, before: at?.before, close: () => set(null), move: (key: K) => set((old) => old && { ...old, key }),
    open: (key: K) => set({ key, before: plan! }),
    add: (change: (d: Plan) => void, key: K) => { set({ key, before: plan! }); update(change); },
  };
}
/** Edits one thing in a side panel. The table behind shows it straight away. Cancel puts back what was there before. */
export function Editor({ title, edit, onRemove, blocked, children }: { title: string; edit: { before?: Plan; close: () => void }; onRemove?: () => void; blocked?: string[]; children: React.ReactNode }) {
  const { replace, locked, saveDraft, unsaved, failed } = useGateway();
  return <Drawer title={title} onClose={() => { if (!locked) edit.close(); }}>
    <fieldset className="cx-plain" disabled={locked}><div className="form-grid">{children}</div></fieldset>
    {unsaved && <p className="cx-hint">Save all network edits together on the gateway. The running rules stay unchanged until you review, apply and confirm.</p>}
    {failed && <p role="alert" className="notice notice-error">{failed}</p>}
    <div className="cx-actions">
      {onRemove && <button type="button" className="btn btn-danger" disabled={locked || !!blocked?.length} onClick={() => { edit.close(); onRemove(); }}>Remove</button>}
      <span className="cx-grow" />
      <button type="button" className="btn" disabled={locked} onClick={() => { if (edit.before) replace(edit.before); edit.close(); }}>Cancel</button>
      <button type="button" className="btn" disabled={locked} onClick={edit.close}>{unsaved ? "Continue editing" : "Done"}</button>
      {unsaved && <button type="button" className="btn btn-primary" disabled={locked}
        onClick={async () => { if (await saveDraft()) edit.close(); }}>Save draft</button>}
    </div>
    {!!blocked?.length && onRemove && <p className="cx-hint">To remove this, first change: {blocked.join(", ")}.</p>}
  </Drawer>;
}

export function Panel({ id, title, note, action, children }: { id?: string; title: string; note?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode }) {
  return <section className="panel" id={id}><div className="panel-head"><div><h2 className="panel-title">{title}</h2>{note && <div className="cx-hint">{note}</div>}</div>{action}</div>{children}</section>;
}
export function Table({ head, children, empty }: { head: string[]; children: React.ReactNode[]; empty: React.ReactNode }) {
  if (!children.length) return <div className="empty">{empty}</div>;
  return <div className="table-wrap"><table className="dtable"><thead><tr>{head.map((h, i) => h ? <th key={i}>{h}</th> : <th key={i} aria-label="Actions" />)}</tr></thead><tbody>{children}</tbody></table></div>;
}
/** The first cell of a row that opens an editor, so the row works from a keyboard too. */
export const Open = ({ onClick, children }: { onClick: () => void; children: React.ReactNode }) => <button type="button" className="cx-open" onClick={onClick}>{children}</button>;

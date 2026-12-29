"use client";

import { useState } from "react";
import { lineName, lines, listOf, networksOf, SERVICES, serviceName, type Net, type Plan, type Service } from "../../lib/gateway";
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
export function ServicePick({ value, onChange }: { value: Partial<Service>; onChange: (v: Service) => void }) {
  const [custom, setCustom] = useState(!serviceName(value));
  const s: Service = { protocol: value.protocol ?? "any", port: value.port, portEnd: value.portEnd };
  return <>
    <Pick label="Service" value={custom ? "custom" : serviceName(value) ?? ""} options={[...Object.keys(SERVICES).map((k): [string, string] => [k, k]), ["custom", "Another port…"]]}
      onChange={(v) => { setCustom(v === "custom"); onChange(v === "custom" ? { protocol: "tcp", port: s.port ?? 8443 } : SERVICES[v]); }} wide={custom} />
    {custom && <>
      <Pick label="Protocol" value={s.protocol} options={[["tcp", "TCP"], ["udp", "UDP"]]} onChange={(v) => onChange({ ...s, protocol: v as "tcp" })} />
      <Text label="Port or range" value={s.port ? s.port + (s.portEnd !== undefined ? "-" + (s.portEnd || "") : "") : ""} placeholder="8443 or 5000-5010" onChange={(v) => {
        const [a, b] = v.replace(/[^\d-]/g, "").split("-");
        onChange({ protocol: s.protocol, port: a ? Number(a) : undefined, ...(b === undefined ? {} : { portEnd: Number(b) }) });
      }} />
    </>}
  </>;
}

export const netOptions = (d: Plan, keep: (n: Net) => boolean = () => true): [string, string][] => networksOf(d).filter(keep).map((n) => [n.id, n.name + ", " + n.subnet]);
export const lineOptions = (d: Plan): [string, string][] => lines(d).map((p) => [p.portId, lineName(p)]);
export const listOptions = (d: Plan): [string, string][] => (d.addressLists ?? []).filter((l) => l.name).map((l) => [l.name, l.name]);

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

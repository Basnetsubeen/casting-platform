"use client";

import { localDateTime as time } from "../../lib/local-time";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api";
import library from "../../lib/app-library.json";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import s from "../security.module.css";

export type Action = "off" | "watch" | "block";
/** `categories` and `except` are missing on an older security service. */
export type Rules = { mode: "block" | "allow"; apps: string[]; sites: string[]; categories?: string[]; except?: string[] };
export type ThreatList = { id: string; name: string; url: string; action: "watch" | "block" };
export type Flood = { mode: Action; device: number; visitor: number };
export type Policy = {
  threats: Action; onFailure: "continue" | "stop"; autoIsolate: boolean; networks: Record<string, Rules>; ignored: number[];
  tls: { networks: string[]; groups: string[]; sites: string[]; badCertificates: "block" | "pass" };
  files: Record<string, string[]>; /** Missing on an older security service. */ programs?: string[]; depth: "start" | "full"; traffic: boolean; categories: Record<string, Action>; signatures: Record<string, "watch" | "block">;
  /** Missing on an older security service. */
  countries?: string[]; safeSearch?: SafeSearch; decoys?: Record<string, string>; lists?: ThreatList[]; flood?: Flood; habits?: boolean; own?: OwnSignature[];
  respond?: { hotel: "review" | "hour"; guests: "review" | "hour"; never: string[] }; approve?: string[]; visitors?: "off" | "block";
};
export type OwnSignature = { id: number; name: string; action: "watch" | "block"; rule: string };
export type SafeSearch = { search: boolean; youtube: "off" | "moderate" | "strict" };
export type Threat = { id: number; last: number; count: number; sid: number; title: string; category: string; severity: string; blocked: boolean; outgoing: boolean; network: string; device: { ip: string; mac: string | null }; remote: string; host?: string | null };
type Named = { id: string; name: string; note: string };
type Asked = { apps: string[]; sites: string[]; files: string[]; categories?: string[] };
export type Status = {
  /** Rules from the hub, already enforced on top of `policy`. Missing on an older security service. */
  standard?: { threats: "off" | "watch" | "block"; guests: Asked; hotel: Asked; countries?: string[]; safeSearch?: SafeSearch };
  countries?: { updated: number | null; error: string | null; stopped: { in: number; out: number } };
  safeSearch?: { on: boolean; missing: string[] };
  lists?: { id: string; names: number; addresses: number; hashes?: number; skipped: number; updated: number | null; error: string | null }[];
  held?: { name: string; until: number }[]; stopped?: { listed_in: number; flood_in: number; odd_packets: number };
  state: "off" | "starting" | "running" | "down"; applying: boolean; error: string | null; policy: Policy;
  networks: { id: string; role: string; subnet: string; name?: string; mayOpen: boolean; mayApprove?: boolean }[];
  catalog: { id: string; name: string; group: string; note?: string }[];
  categories: Named[]; fileTypes: Named[];
  traffic: { mbps: number | null; loaded: number; failed?: number } | null;
  reloadUnconfirmed?: boolean;
  containmentPending?: boolean;
  ruleShortfall?: number | null;
  rules: { count: number; blocking: number; updated: number | null; error: string | null };
  isolated: { mac: string; ip: string | null; /** Null until someone decides. */ until: number | null; by: "staff" | "automatic"; reason: string }[];
  /** Missing on an older security service. */
  waiting?: { mac: string }[]; banned?: { ip: string; until: number; times: number; reason: string }[]; paused?: { at: number; reason: string } | null;
  tls: { state: "off" | "starting" | "running" | "down"; counts: Record<string, Record<string, number>>; problems: { host: string; network: string; action: string; reason: string | null; count: number; last: number }[]; groups: (Named & { domains: string[] })[] };
  /** The last is missing on an older security service. */
  certificate: { name: string; fingerprint: string; from: number; until: number; signedBy?: string | null } | null; certificateAsked?: boolean;
};
export type Data = { status: Status; events: { threats: Threat[]; apps: { network: string; app: string; count: number }[] } };

const MORE = new Map(library.apps.map((a) => [a.id, a.name])), CATEGORY = new Map(library.categories.map((c) => [c.id, c.name]));
const ROLE: Record<string, string> = { HOTSPOT: "Guest Wi-Fi", CORPORATE: "Staff network", LAN: "Local network", IPTV: "TV network", PMS: "Property system" };
export { time };
export const ACTIONS: Record<Action, string> = { off: "Off", watch: "Report only", block: "Block" };
/** Staff paste whole addresses. Keep the website name, which covers everything under it. */
export const siteNames = (text: string) => [...new Set(text.split(/[\s,]+/).map((v) => v.toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/:?#].*$/, "").replace(/^(\*\.|www\.)+/, "")).filter(Boolean))];

/** Every security page edits the one policy the inspection service runs, so they share how it is read, changed and saved. */
export function useSecurity() {
  const { token } = useCmsAuth();
  const [data, setData] = useState<Data | null>(null), [draft, setDraft] = useState<Policy | null>(null);
  const [error, setError] = useState(""), [failed, setFailed] = useState(""), [busy, setBusy] = useState(false);
  const load = useCallback(() => (token ? api<Data>(token, "/api/security").then((d) => { setData(d); setError(""); }).catch((e: Error) => setError(e.message)) : Promise.resolve()), [token]);
  const status = data?.status, working = !!status && (status.applying || status.state === "starting" || status.tls.state === "starting");
  useEffect(() => {
    void load();
    const timer = setInterval(load, working ? 3_000 : 30_000);
    return () => clearInterval(timer);
  }, [load, working]);

  const call = <T,>(path: string, method = "GET", body?: unknown) => api<T>(token!, path, { method, body });
  async function act(work: () => Promise<unknown>) {
    setBusy(true); setFailed("");
    try { await work(); await load(); return true; }
    catch (e) { setFailed((e as Error).message); return false; }
    finally { setBusy(false); }
  }
  const put = (next: Policy) => call("/api/security/policy", "PUT", { ...next,
    networks: Object.fromEntries(Object.entries(next.networks).filter(([, r]) => r.mode === "allow" || r.apps.length || r.sites.length || r.categories?.length)),
    files: Object.fromEntries(Object.entries(next.files).filter(([, types]) => types.length)) });
  const nameOf = (id: string) => {
    const n = status?.networks.find((v) => v.id === id);
    return n ? n.name ?? (n.id.startsWith("vlan") ? ({ HOTSPOT: "Guest network ", LAN: "Private network " }[n.role] ?? "TV network ") + n.id.slice(4) : ROLE[n.role] ?? n.role) : id;
  };
  const appName = (id: string) => {
    if (id.startsWith("file:")) return "Downloads: " + (status?.fileTypes.find((t) => t.id === id.slice(5))?.name.toLowerCase() ?? id.slice(5));
    if (id.startsWith("in-")) return "Category: " + (CATEGORY.get(id.slice(3)) ?? id.slice(3));
    return ({ site: "Listed websites", other: "Anything not allowed", web: "Other websites", names: "Name lookups", mail: "Mail", unknown: "Other traffic" } as Record<string, string>)[id] ?? status?.catalog.find((a) => a.id === id)?.name ?? MORE.get(id) ?? id;
  };
  return {
    data, status, policy: draft ?? status?.policy, dirty: !!draft, error, failed, busy, act, call, put, nameOf, appName,
    edit: (change: Partial<Policy>) => status && setDraft({ ...(draft ?? status.policy), ...change }),
    discard: () => setDraft(null), forget: () => setFailed(""),
    save: async () => { const ok = !!draft && await act(() => put(draft)); if (ok) setDraft(null); return ok; },
    /** Applied at once, from the saved policy, so a half-finished edit isn't applied by accident. */
    now: (change: (p: Policy) => Partial<Policy>) => act(() => put({ ...status!.policy, ...change(status!.policy) })),
  };
}
export type Security = ReturnType<typeof useSecurity>;
/** The same, once the first answer has arrived. */
export type Ready = Security & { data: Data; status: Status; policy: Policy };

export function Frame({ use, children, blocked, onDiscard }: { use: Security; children: (use: Ready) => React.ReactNode; blocked?: string | null; onDiscard?: () => void }) {
  const { status, error, failed, busy } = use;
  if (!status) return <section className="panel"><div className="empty">{error ? <p role="alert">{error}</p> : "Loading…"}</div></section>;
  return <div className={s.root}>
    {[...new Set([error, status.error])].filter(Boolean).map((text) => <p key={text} className="notice notice-error" role="alert" style={{ margin: 0 }}>{text}</p>)}
    {children(use as Ready)}
    {use.dirty && <div className={s.save}>
      <span>{blocked || "You have unsaved changes."}</span>
      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => { use.discard(); onDiscard?.(); }}>Discard</button>
      <button type="button" className="btn btn-primary btn-sm" disabled={busy || !!blocked} onClick={async () => { if (await use.save()) onDiscard?.(); }}>{busy ? "Saving…" : "Save"}</button>
    </div>}
    {failed && <div className={s.save} role="alert"><span>{failed}</span><button type="button" className="btn btn-sm" onClick={use.forget}>Dismiss</button></div>}
  </div>;
}

/** Two or three choices side by side. */
export function Choice<T extends string>({ label, value, options, onChange, disabled, hidden }: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void; disabled?: boolean; hidden?: boolean }) {
  const buttons = <div className="segmented" role="group" aria-label={label}>{options.map(([id, name]) => <button key={id} type="button" className="btn btn-sm" disabled={disabled} aria-pressed={value === id} onClick={() => onChange(id)}>{name}</button>)}</div>;
  return hidden ? buttons : <fieldset><legend>{label}</legend>{buttons}</fieldset>;
}
export const Check = ({ label, hint, checked, onChange, disabled }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) =>
  <label className={s.check}><input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /><span>{label}{hint && <span className={s.hint}>{hint}</span>}</span></label>;

"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { Num, Open, Panel, Pick, Table, Text, Tick } from "../gateway/kit";
import SaveDrawer from "./SaveDrawer";
import { AREA_KINDS, METHODS, money, when, type Area, type GuestNetwork, type Plan, type PortalSettings, type SignInPage } from "./shared";

const NEW: Omit<Area, "id" | "passwordNow"> = { name: "", kind: "ROOMS", bindings: [], portalId: null, methods: ["terms"], freePlanId: null, roomPlanIds: [], vip: [], rememberDays: 0, landingUrl: null, password: null };
const EVERY = { day: "Every day", week: "Every Monday", month: "Every month" };

/** Guest gateway → Service areas: which networks belong together, and what guests there see, use and pay. */
export default function AreasPanel() {
  const { token, can } = useCmsAuth(), mine = can("network.manage");
  const [data, setData] = useState<{ areas: Area[]; pages: SignInPage[]; plans: Plan[]; networks: GuestNetwork[] | null; currency: string }>();
  const [error, setError] = useState(""), [open, setOpen] = useState<Area | "new" | null>(null);
  const load = useCallback(async () => {
    if (!token) return;
    try {
      const [areas, pages, plans, networks, settings] = await Promise.all([
        api<Area[]>(token, "/api/wifi/areas"), api<SignInPage[]>(token, "/api/wifi/portals"), api<Plan[]>(token, "/api/wifi/plans"),
        // The page still opens when the gateway can't list its networks.
        mine ? api<GuestNetwork[]>(token, "/api/wifi/networks").catch(() => null) : null, mine ? api<PortalSettings>(token, "/api/wifi/portal") : null]);
      setData({ areas, pages, plans, networks, currency: settings?.currency ?? "USD" });
      setError("");
    } catch (e) { setError((e as Error).message); }
  }, [token, mine]);
  useEffect(() => { void load(); }, [load]);
  if (!data) return <section className="panel"><div className="empty" role={error ? "alert" : undefined}>{error || "Loading…"}</div></section>;
  const { areas, pages, plans, networks } = data, named = (id?: string) => networks?.find((n) => n.id === id)?.name ?? id;
  const planName = (id: string | null) => plans.find((p) => p.id === id)?.name ?? "A plan that was removed";
  const free = networks?.filter((n) => !areas.some((a) => a.bindings.some((b) => b.network === n.id))) ?? [];
  return <>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    <Panel title="Areas" note="A network belongs to one area. Guests on any other network see the hotel’s own page and sign-in options."
      action={mine && <button type="button" className="btn btn-primary btn-sm" onClick={() => setOpen("new")}>Add an area</button>}>
      <Table head={["Area", "Networks", "Sign-in page", "Guests sign in with", "Password now"]} empty="No areas yet. Add one for guest rooms, another for meeting rooms, and give each its own page, plans and codes.">
        {areas.map((a) => <tr key={a.id} style={{ cursor: "default" }}>
          <td>{mine ? <Open onClick={() => setOpen(a)}>{a.name}</Open> : <strong>{a.name}</strong>}<small className="cx-hint">{AREA_KINDS[a.kind]}</small></td>
          <td>{a.bindings.length ? a.bindings.map((b) => <span key={b.subnet} className="cx-line-item">{b.network ? named(b.network) : "Part of a network"}<small className="cx-hint mono">{b.subnet}</small></span>) : "None yet"}</td>
          <td>{pages.find((p) => p.id === a.portalId)?.name ?? "Hotel page"}</td>
          <td style={{ whiteSpace: "normal" }}>{a.methods.map((m) => <span key={m} className="cx-line-item">{METHODS[m]}{m === "room" && <small className="cx-hint">{a.roomPlanIds.map(planName).join(", ")}</small>}</span>)}</td>
          <td>{a.passwordNow ? <><strong className="mono">{a.passwordNow.text}</strong><small className="cx-hint">Until {when(a.passwordNow.until)}</small></> : "None"}</td>
        </tr>)}
      </Table>
    </Panel>
    {mine && <Panel title="Networks without an area" note={<>Networks come from <Link href="/network/networks">Networks and VLANs</Link>.</>}>
      <Table head={["Network", "Addresses", "Internet"]} empty={networks ? "Every guest network belongs to an area." : "The gateway can’t list its networks right now."}>
        {free.map((n) => <tr key={n.id} style={{ cursor: "default" }}><td><strong>{n.name}</strong></td><td className="mono">{n.subnet}</td><td>{n.internet ? "After sign-in" : "Off"}</td></tr>)}
      </Table>
    </Panel>}
    {open && token && <AreaDrawer key={open === "new" ? "new" : open.id} token={token} area={open === "new" ? null : open} {...data} onClose={() => setOpen(null)} onSaved={load} />}
  </>;
}

function AreaDrawer({ token, area, areas, pages, plans, networks, currency, onClose, onSaved }: {
  token: string; area: Area | null; areas: Area[]; pages: SignInPage[]; plans: Plan[]; networks: GuestNetwork[] | null; currency: string; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const [f, setF] = useState(() => { if (!area) return NEW; const { id: _id, passwordNow: _now, ...rest } = area; return rest; });
  const [range, setRange] = useState(""), [now, setNow] = useState(area?.passwordNow ?? null), [note, setNote] = useState("");
  const set = (patch: Partial<typeof f>) => setF((v) => ({ ...v, ...patch }));
  const live = plans.filter((p) => p.active), options = live.map((p): [string, string] => [p.id, p.name + (p.priceCents ? ", " + money(p.priceCents, currency) : "")]);
  const has = (m: keyof typeof METHODS) => f.methods.includes(m);
  const taken = (id: string) => areas.find((a) => a.id !== area?.id && a.bindings.some((b) => b.network === id));
  const save = async () => {
    // The parts of a way to sign in that is switched off would be refused or never used.
    const body = { ...f, bindings: range.trim() ? [...f.bindings, { subnet: range.trim() }] : f.bindings, landingUrl: f.landingUrl?.trim() || null, freePlanId: has("terms") ? f.freePlanId : null,
      roomPlanIds: has("room") ? f.roomPlanIds : [], vip: has("room") ? f.vip : [], password: has("code") ? f.password : null, rememberDays: has("terms") ? f.rememberDays : 0 };
    await api(token, "/api/wifi/areas" + (area ? "/" + area.id : ""), { method: area ? "PUT" : "POST", body });
    await onSaved();
  };
  return <SaveDrawer title={area?.name ?? "Add an area"} onClose={onClose} save={save} action={area ? "Save" : "Add area"}
    remove={area ? { ask: `Delete ${area.name}? Guests on its networks will see the hotel’s own page. Codes made only for this area stop working.`, run: async () => { await api(token, "/api/wifi/areas/" + area.id, { method: "DELETE" }); await onSaved(); } } : undefined}>
    <div className="form-grid">
      <Text label="Name" value={f.name} placeholder="Meeting rooms" onChange={(name) => set({ name })} />
      <Pick label="Kind of area" value={f.kind} options={Object.entries(AREA_KINDS)} onChange={(kind) => set({ kind: kind as Area["kind"] })} />
      <fieldset className="cx-sub cx-plain span-2"><legend className="cx-subhead">Networks</legend>
        {!networks && <p className="cx-hint">The gateway can’t list its networks right now. You can still use an address range.</p>}
        {(networks ?? []).map((n) => { const other = taken(n.id); return <Tick key={n.id} label={n.name + " (" + n.subnet + ")"} checked={f.bindings.some((b) => b.network === n.id)} hint={other ? "Already in " + other.name : undefined}
          onChange={(on) => set({ bindings: on ? [...f.bindings, { network: n.id, subnet: n.subnet }] : f.bindings.filter((b) => b.network !== n.id) })} />; })}
        {f.bindings.filter((b) => !b.network || (networks && !networks.some((n) => n.id === b.network))).map((b) => <div key={b.subnet} className="cx-row"><span className="mono cx-grow">{b.subnet}{b.network && " (network removed)"}</span>
          <button type="button" className="btn btn-sm" onClick={() => set({ bindings: f.bindings.filter((v) => v !== b) })}>Remove</button></div>)}
        <div className="cx-line"><Text label="Part of a network, by address" value={range} placeholder="10.10.20.128/25" mono onChange={setRange} />
          <button type="button" className="btn" disabled={!range.trim()} onClick={() => { set({ bindings: [...f.bindings, { subnet: range.trim() }] }); setRange(""); }}>Add</button></div>
      </fieldset>
      <fieldset className="cx-sub cx-plain span-2"><legend className="cx-subhead">What guests see</legend><div className="form-grid">
        <Pick label="Sign-in page" value={f.portalId ?? ""} none="Hotel page" options={pages.map((p) => [p.id, p.name])} onChange={(v) => set({ portalId: v || null })} hint={<Link href="/gateway/portals">Design pages</Link>} />
        <Text label="Open after sign-in" value={f.landingUrl ?? ""} placeholder="https://" onChange={(landingUrl) => set({ landingUrl })} hint="Leave empty to use the hotel’s website." />
      </div></fieldset>
      <fieldset className="cx-sub cx-plain span-2"><legend className="cx-subhead">How guests sign in</legend>
        {(Object.keys(METHODS) as (keyof typeof METHODS)[]).map((m) => <div key={m}>
          <Tick label={METHODS[m]} checked={has(m)} onChange={(on) => set({ methods: on ? [...f.methods, m] : f.methods.filter((v) => v !== m) })} />
          {has(m) && <div className="cx-nested form-grid">
            {m === "terms" && <>
              <Pick label="Plan" value={f.freePlanId ?? ""} none={"The hotel’s free plan" + (live.some((p) => p.isFreePlan) ? "" : " (none is set)")} options={live.filter((p) => !p.priceCents).map((p) => [p.id, p.name])} onChange={(v) => set({ freePlanId: v || null })} />
              <Num label="Remember devices for (days)" min={0} max={90} value={f.rememberDays} onChange={(rememberDays) => set({ rememberDays })} hint="They are signed in again by themselves. 0 asks every time." />
            </>}
            {m === "room" && <>
              <div className="span-2"><span className="cx-label">Plans guests choose from</span>
                {options.map(([id, name]) => <Tick key={id} label={name} checked={f.roomPlanIds.includes(id)} onChange={(on) => set({ roomPlanIds: on ? [...f.roomPlanIds, id] : f.roomPlanIds.filter((v) => v !== id) })} />)}
                <span className="cx-hint">Guests agree to the exact price first. It then goes on the room bill through the property system.</span></div>
              <div className="span-2"><span className="cx-label">Included for VIP guests</span>
                {f.vip.map((v, i) => <div key={i} className="cx-row"><Text label="VIP level" value={v.level} onChange={(level) => set({ vip: f.vip.map((w, j) => (j === i ? { ...w, level } : w)) })} />
                  <Pick label="Plan without charge" value={v.planId} options={options} onChange={(planId) => set({ vip: f.vip.map((w, j) => (j === i ? { ...w, planId } : w)) })} />
                  <button type="button" className="btn" onClick={() => set({ vip: f.vip.filter((_, j) => j !== i) })}>Remove</button></div>)}
                <button type="button" className="btn btn-sm" disabled={!live.length} onClick={() => set({ vip: [...f.vip, { level: "", planId: live[0].id }] })}>Add a VIP level</button>
                <span className="cx-hint">Write the level as the property system sends it.</span></div>
            </>}
            {m === "code" && <>
              <Pick label="Shared password" value={f.password?.every ?? ""} none="None, codes only" options={Object.entries(EVERY).map(([k, v]) => [k, "Changes " + v.toLowerCase()])}
                onChange={(every) => set({ password: every ? { every: every as "day", planId: f.password?.planId ?? live.find((p) => !p.priceCents)?.id ?? live[0]?.id ?? "" } : null })} hint="One password for everyone here, typed where a code goes." />
              {f.password && <Pick label="Its plan" value={f.password.planId} options={options} onChange={(planId) => set({ password: { ...f.password!, planId } })} />}
              {area && f.password && now && <div className="span-2 cx-row"><span className="cx-grow">Now <strong className="mono">{now.text}</strong> until {when(now.until)}</span>
                <button type="button" className="btn btn-sm" onClick={async () => {
                  if (!confirm("Change the password now? Guests already online stay online.")) return;
                  try { setNow((await api<Area>(token, `/api/wifi/areas/${area.id}/password`, { method: "POST" })).passwordNow); void onSaved(); } catch (e) { setNote((e as Error).message); }
                }}>Change it now</button>{note && <span role="alert">{note}</span>}</div>}
              <p className="cx-hint span-2">To make codes that only work here, choose this area under <Link href="/gateway/codes">Access codes</Link>.</p>
            </>}
          </div>}
        </div>)}
      </fieldset>
    </div>
  </SaveDrawer>;
}

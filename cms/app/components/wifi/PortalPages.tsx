"use client";

import {ArrowUpRight, Copy, Languages, Layers3, MapPin, Paintbrush, Plus, Sparkles, Wifi} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api";
import { backendUrl } from "../../lib/cms-config";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { Text } from "../gateway/kit";
import PortalEditor from "./PortalEditor";
import SaveDrawer from "./SaveDrawer";
import "./studio.css";
import type { Area, Plan, PortalDesign, PortalSettings, SignInPage } from "./shared";

/** Starting points. Each changes the look and the words; photos, logo and terms stay the hotel's. */
const TEMPLATES: [name: string, use: string, design: PortalDesign][] = [
  ["Same as the hotel page", "Change only what you need", {}],
  ["Meeting rooms", "For delegates with a code from the organiser", { layout: "split", theme: "light", brandColor: "#1d4e89", buttonShape: "square", headline: "Ready when you are.", welcomeText: "Enter the code from your meeting organiser to get online.", primaryMethod: "code", codeLabel: "Meeting code", codeHeading: "Your meeting code", codeHint: "Ask your organiser if you don’t have one.", welcomeCast: false, welcomeTv: false }],
  ["Conference or event", "A branded page with the programme below", { layout: "cover", theme: "dark", brandColor: "#f2a541", headline: "Welcome, everyone.", welcomeText: "One password for the whole event.", primaryMethod: "code", codeLabel: "Event password", codeHeading: "Event password", codeHint: "It is on the screens and on your badge.", blocksHeading: "Today", blocks: [{ title: "Programme", text: "Add a link to today’s sessions", url: "", imageAssetId: null }], welcomeCast: false, welcomeTv: false }],
  ["Club lounge", "Quiet and dark, by room number", { layout: "card", theme: "dark", brandColor: "#dfb788", headline: "Good to see you again.", welcomeText: "Your faster connection is included with your stay.", primaryMethod: "room", roomHeading: "Confirm your room" }],
  ["Pool and beach", "Bright, one tap, with offers", { layout: "cover", theme: "light", brandColor: "#0b7a86", buttonShape: "pill", headline: "Sun’s out.", welcomeText: "Free Wi-Fi by the water.", primaryMethod: "terms", blocksHeading: "While you’re here", blocks: [{ title: "Order to your lounger", text: "Drinks and light meals until sunset", url: "", imageAssetId: null }], welcomeCast: false, welcomeTv: false }],
  ["Restaurant and bar", "Free access that leads to the menus", { layout: "split", theme: "light", brandColor: "#7a2e2e", headline: "Make yourself at home.", welcomeText: "Free Wi-Fi while you dine with us.", primaryMethod: "terms", welcomeMenus: true, welcomeCast: false, welcomeTv: false }],
  ["Staff", "Plain, with no guest content", { layout: "card", theme: "light", brandColor: "#3a4252", buttonShape: "square", headline: "Staff Wi-Fi", welcomeText: "", primaryMethod: "code", codeLabel: "Staff password", codeHeading: "Staff password", codeHint: "Ask your manager.", welcomeCast: false, welcomeMenus: false, welcomePages: false, welcomeTv: false }],
];

/** A small likeness of a page, drawn from its settings. */
function Likeness({ look }: { look: PortalSettings }) {
  const photo = look.backgroundAssetId ? `linear-gradient(#10121e66, #10121e66), url(${backendUrl}/api/portal/assets/${look.backgroundAssetId})` : `linear-gradient(145deg, ${look.brandColor}, #10162d)`;
  return <span className="pp-look" data-layout={look.layout} data-theme={look.theme} aria-hidden>
    <span className="pp-scene" style={{ backgroundImage: photo }}><b>{look.headline || look.hotelName}</b></span>
    <span className="pp-form"><i /><i /><i style={{ background: look.brandColor }} /></span>
  </span>;
}

/** Guest gateway → Sign-in pages: every page the hotel has, who sees it, and the designer. */
export default function PortalPages() {
  const { token } = useCmsAuth();
  const [data, setData] = useState<{ hotel: PortalSettings; pages: SignInPage[]; plans: Plan[]; areas: Area[] }>();
  const [search,find] = useState("");
  const [error, setError] = useState(""), [open, setOpen] = useState<string | null>(null), [making, setMaking] = useState<{ name: string; design: PortalDesign; template: number } | null>(null);
  const load = useCallback(async () => {
    if (!token) return;
    try {
      const [hotel, pages, plans, areas] = await Promise.all([api<PortalSettings>(token, "/api/wifi/portal"), api<SignInPage[]>(token, "/api/wifi/portals"), api<Plan[]>(token, "/api/wifi/plans"), api<Area[]>(token, "/api/wifi/areas")]);
      setData({ hotel, pages, plans, areas });
      setError("");
    } catch (e) { setError((e as Error).message); }
  }, [token]);
  useEffect(() => { void load(); }, [load]);
  if (!data) return <section className="panel"><div className="empty" role={error ? "alert" : undefined}>{error || "Loading…"}</div></section>;
  const { hotel, pages, areas } = data, page = pages.find((p) => p.id === open) ?? null;
  if (open) return <div className="portal-studio"><PortalEditor key={open} {...data} page={page} onSaved={load} onClose={() => setOpen(null)} /></div>;

  const used = (id: string | null) => areas.filter((a) => a.portalId === id).map((a) => a.name);
  const remove = async (p: SignInPage) => {
    if (!confirm(`Delete the page “${p.name}”?`)) return;
    try { await api(token!, "/api/wifi/portals/" + p.id, { method: "DELETE" }); await load(); } catch (e) { setError((e as Error).message); }
  };
  const languages = (look: PortalSettings) => 1 + Object.keys(look.translations).length;
  const matches = pages.filter(p=>[p.name,...used(p.id)].some(v=>v.toLowerCase().includes(search.trim().toLowerCase())));
  const card = (p: SignInPage | null) => {
    const look = { ...hotel, ...p?.design }, where = used(p?.id ?? null), name = p?.name ?? "Hotel page";
    return <li key={p?.id ?? "hotel"} className={"panel pp-card"+(!p?" pp-feature":"")}>
      <button type="button" className="pp-open" aria-label={"Design " + name} onClick={() => setOpen(p?.id ?? "hotel")}><Likeness look={look} /></button>
      <div className="pp-about">
        <span className="pp-type"><Wifi size={15}/>{!p?"Default portal":where.length?"Assigned":"Unassigned"}</span>
        <h2>{name}</h2>
        <p>{p ? (where.length ? "Shown in " + where.join(", ") : "Not shown anywhere yet") : where.length ? "Shown in " + where.join(", ") + " and on every network without an area" : "Shown on every network without a page of its own"}</p>
        <p className="pp-language"><Languages size={15}/>{languages(look) === 1 ? "One language" : languages(look) + " languages"}{look.blocks.length ? `, ${look.blocks.length} ${look.blocks.length === 1 ? "offer" : "offers"}` : ""}</p>
        <div className="cx-buttons"><button type="button" className="btn btn-sm btn-primary" onClick={() => setOpen(p?.id ?? "hotel")}><Paintbrush size={15}/>Design</button>
          <button type="button" className="btn btn-sm" onClick={() => setMaking({ name: name + " copy", design: p?.design ?? {}, template: -1 })}><Copy size={15}/>Duplicate</button>
          {p && <button type="button" className="btn btn-sm btn-danger" disabled={!!where.length} title={where.length ? "Choose another page under Service areas first" : undefined} onClick={() => void remove(p)}>Delete</button>}</div>
      </div>
    </li>;
  };
  return <>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    <div className="pp-routing">
      <div><strong><Layers3 size={18}/>Portal library</strong><span>{pages.length+1} {pages.length?"pages":"page"} · {areas.length} service {areas.length===1?"area":"areas"}</span></div>
      <Link className="btn pp-areas" href="/gateway/areas"><MapPin size={17}/>Service areas <ArrowUpRight size={17}/></Link>
      <button type="button" className="btn btn-primary" onClick={() => setMaking({ name: "", design: {}, template: 0 })}><Plus size={17}/>Add a page</button>
    </div>
    <ul className="pp-primary">{card(null)}</ul>
    {pages.length>0 && <>
      <div className="pp-bar"><strong>Custom pages</strong>
        <input className="input" type="search" aria-label="Find a page or service area" placeholder="Find a page or service area" value={search} onChange={e=>find(e.target.value)}/>
      </div>
      <ul className="pp-cards">{matches.map(card)}</ul>
      {search && !matches.length&&<p role="status">No matching pages. <button type="button" className="btn btn-sm" onClick={()=>find("")}>Clear search</button></p>}
    </>}
    <section className="pp-start">
      <h2><Sparkles size={18}/>Start from a template</h2>
      <p>Keep your hotel’s photos, logo and terms. Choose a design to customise before assigning it.</p>
      <div>{TEMPLATES.slice(1).map(([name,use,design],i)=><button type="button" key={name} onClick={()=>setMaking({name,design,template:i+1})}>
        <span style={{background:design.brandColor}}/><strong>{name}</strong><ArrowUpRight size={17}/><small>{use}</small>
      </button>)}</div>
    </section>
    {making && <SaveDrawer title={making.template < 0 ? "Duplicate a page" : "Add a page"} action={making.template < 0 ? "Duplicate" : "Add page"} onClose={() => setMaking(null)}
      save={async () => { const made = await api<SignInPage>(token!, "/api/wifi/portals", { method: "POST", body: { name: making.name, design: making.design } }); await load(); setOpen(made.id); }}>
      <Text label="Page name" value={making.name} placeholder="Meeting rooms" hint="For staff. Guests don’t see it." onChange={(name) => setMaking({ ...making, name })} />
      {making.template >= 0 && <fieldset className="cx-plain pp-templates"><legend className="cx-label">Start from</legend>
        {TEMPLATES.map(([name, use, design], i) => <label key={name}><input type="radio" name="template" checked={making.template === i} onChange={() => setMaking({ name: !making.name || TEMPLATES.some(([n]) => n === making.name) ? (i ? name : "") : making.name, design, template: i })} />
          <Likeness look={{ ...hotel, ...design }} /><span><strong>{name}</strong><small className="cx-hint">{use}</small></span></label>)}</fieldset>}
    </SaveDrawer>}
  </>;
}

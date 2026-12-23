"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { guardLeaving } from "../../lib/leave";
import { UNSAVED } from "../tv/types";
import { api } from "../../lib/api";
import { Panel, Table } from "../gateway/kit";
import { backendUrl, tvAppOrigin } from "../../lib/cms-config";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import "./studio.css";
import { prepareImage } from "./prepareImage";
import type { LogoAlign, Plan, PortalFont, PortalLayout, PortalSettings, PortalTheme } from "./shared";

const PHOTO_SIZES = [
  { px: 1600, label: "1600 px (fastest)" },
  { px: 1920, label: "1920 px (recommended)" },
  { px: 2560, label: "2560 px (sharpest)" },
];
const LOGO_MAX_SIDE = 800;
/** Bigger files than this are almost certainly not a photo or logo. */
const MAX_PICK_BYTES = 30 * 1024 * 1024;
const assetUrl = (id: string) => `${backendUrl}/api/portal/assets/${id}`;
const kb = (n: number) => (n < 1024 * 1024 ? `${Math.round(n / 1024)} kB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

const LAYOUTS: { id: PortalLayout; label: string; hint: string }[] = [
  { id: "card", label: "Card", hint: "A card centred over your photo" },
  { id: "cover", label: "Cover", hint: "Full-bleed photo and floating form" },
  { id: "split", label: "Split", hint: "Photo beside the sign-in form" },
];

type FreePlan = { name: string; durationMinutes: number; downKbps: number; upKbps: number };

const FONTS: { id: PortalFont; label: string }[] = [
  { id: "system", label: "System sans" },
  { id: "serif", label: "Serif" },
  { id: "rounded", label: "Rounded" },
  { id: "mono", label: "Monospace" },
];

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const isHex = (s: string) => /^#[0-9a-fA-F]{6}$/.test(s);
/** Contrast of the brand colour against the portal's white card (button edges, focus ring). */
const contrastOnWhite = (hex: string) => 1.05 / (luminance(hex) + 0.05);

type GuestNetwork = { id: string; name: string; subnet: string; internet: boolean; pool: { start: string; end: string } | null };
/** Guest gateway → Captive portals: the sign-in page guests see, with a live preview. */
export default function PortalDesignPanel() {
  const { token } = useCmsAuth();
  const [form, setForm] = useState<PortalSettings | null>(null);
  const [freePlan, setFreePlan] = useState<FreePlan | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState<"logoAssetId" | "backgroundAssetId" | null>(null);
  const [photoMax, setPhotoMax] = useState(1920);
  const frame = useRef<HTMLIFrameElement>(null);
  const [saved, setSaved] = useState<PortalSettings | null>(null);
  const [designIndex,selectNetwork]=useState(-1);
  const [networks, setNetworks] = useState<GuestNetwork[]>([]);
  const wanted = useSearchParams().get("network");
  const [tab, setTab] = useState("Style");
  const [connected, setConnected] = useState(false);
  const [previewMethod, setPreviewMethod] = useState<PortalSettings["primaryMethod"] | "">("");
  const [desktop, setDesktop] = useState(false);
  const [width, setWidth] = useState(390);
  const [ready, setReady] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const loaded = !!form;
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const origin = typeof window !== "undefined" && !process.env.NEXT_PUBLIC_TV_APP_URL
    ? window.location.protocol + "//" + window.location.hostname + ":5173" : tvAppOrigin;

  useEffect(() => {
    if (!stage.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(stage.current);
    return () => observer.disconnect();
  }, [loaded]);

  useEffect(() => {
    guardLeaving(dirty ? UNSAVED : null);
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => { guardLeaving(null); window.removeEventListener("beforeunload", warn); };
  }, [dirty]);

  useEffect(() => {
    if (!token) return;
    // The page still opens when the gateway can’t list its networks.
    Promise.all([api<PortalSettings>(token, "/api/wifi/portal"), api<Plan[]>(token, "/api/wifi/plans"), api<GuestNetwork[]>(token, "/api/wifi/networks").catch(() => [])]).then(
      ([s, plans, nets]) => {
        setNetworks(nets);
        selectNetwork((s.networkDesigns ?? []).findIndex((d) => d.network === wanted || nets.some((n) => n.id === wanted && n.subnet === d.subnet)));
        setSaved(s);
        setForm(s);
        setPlans(plans.filter((p) => p.active));
        const free = plans.find((p) => p.isFreePlan && p.active);
        setFreePlan(free ? { name: free.name, durationMinutes: free.durationMinutes, downKbps: free.downKbps, upKbps: free.upKbps } : null);
      },
      (e) => setMessage({ ok: false, text: (e as Error).message }),
    );
  }, [token]);

  const send = useCallback(() => {
    if (!form) return;
    const {networkDesigns,...base}=form;
    const variant=networkDesigns?.[designIndex];
    const config = { ...base, brandColor: isHex(form.brandColor) ? form.brandColor : "#1f6f5c", ...variant, freePlan };
    if(variant?.access){
      config.primaryMethod=variant.access;
      config.methodTerms &&= variant.access==="terms";
      config.methodCode &&= variant.access==="code";
      config.methodRoom &&= variant.access==="room";
    }
    frame.current?.contentWindow?.postMessage({ type: "portal-preview", config, connected, method: variant?.access || previewMethod || form.primaryMethod }, origin);
  }, [form, freePlan, connected, origin, previewMethod,designIndex]);

  useEffect(send, [send]);
  useEffect(() => {
    const onReady = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.origin !== origin || e.data?.type !== "portal-preview-ready") return;
      setReady(true);
      send();
    };
    window.addEventListener("message", onReady);
    return () => window.removeEventListener("message", onReady);
  }, [send, origin]);

  if (!form) {
    return message ? <p className="notice notice-error">{message.text}</p> : <div className="empty">Loading…</div>;
  }

  const nameOf = (d: NonNullable<PortalSettings["networkDesigns"]>[number]) => { const n = networks.find((v) => v.id === d.network); return n ? n.name + " · " + n.subnet : d.network ? "Removed network" : d.subnet || "New page"; };
  const set = <K extends keyof PortalSettings>(key: K, value: PortalSettings[K]) => {
    if (key === "primaryMethod" || key.startsWith("method")) setPreviewMethod("");
    setForm((f) => f && { ...f, [key]: value });
    setMessage(null);
  };

  async function upload(key: "logoAssetId" | "backgroundAssetId", file: File | undefined) {
    if (!file || !token) return;
    if (file.size > MAX_PICK_BYTES) return setMessage({ ok: false, text: "That file is over 30 MB. Pick a photo or logo image." });
    setUploading(key);
    setMessage(null);
    try {
      const isLogo = key === "logoAssetId";
      const img = await prepareImage(file, isLogo ? "logo" : "photo", isLogo ? LOGO_MAX_SIDE : photoMax);
      const { id } = await api<{ id: string }>(token, "/api/wifi/assets", { method: "POST", body: { mime: img.mime, dataBase64: img.dataBase64 } });
      setForm((f) => f && { ...f, [key]: id, ...(isLogo ? {} : { backgroundFocusX: 50, backgroundFocusY: 50 }) });
      setMessage({ ok: true, text: `${isLogo ? "Logo" : "Photo"} uploaded (${img.width}×${img.height}, ${kb(img.bytes)}). Save to show it to guests.` });
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    } finally {
      setUploading(null);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !form || uploading || busy || !dirty || invalid) return;
    setBusy(true);
    try {
      const result = await api<PortalSettings>(token, "/api/wifi/portal", { method: "PUT", body: form });
      setForm(result);
      setSaved(result);
      setMessage({ ok: true, text: "Saved. Guests see the new page on their next visit." });
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const lowContrast = isHex(form.brandColor) && contrastOnWhite(form.brandColor) < 3;

  const invalid =
    !form.hotelName.trim() ? "Enter a hotel name in Welcome." :
    !isHex(form.brandColor) ? "Choose a six-digit brand colour in Style." :
    !form.methodCode && !form.methodRoom && !(form.methodTerms && freePlan) ? "Enable a sign-in method with an available plan." :
    form.methodRoom && !plans.some(p => p.id === form.roomPlanId) ? "Choose an active room plan in Sign-in." :
    form.methodTerms && !form.termsText.trim() ? "Enter terms of use in Sign-in." : "";
  const scale = Math.min(1, width / (desktop ? 1280 : 390));
  const field = (key: keyof PortalSettings, label: string, maxLength: number, optional = false) => (
    <label className="field"><span>{label}</span>
      <input className="input" value={String(form[key] ?? "")} required={!optional} maxLength={maxLength}
        onChange={e => set(key, e.target.value)} />
    </label>
  );
  const toggle = (key: keyof PortalSettings, label: string) => (
    <label className="toggle"><input type="checkbox" checked={!!form[key]} onChange={e => set(key, e.target.checked)} /><span>{label}</span></label>
  );
  const row = form.networkDesigns?.[designIndex];
  const edit = (patch: Partial<NonNullable<typeof row>>) => set("networkDesigns", form.networkDesigns!.map((r, j) => j === designIndex ? { ...r, ...patch } : r));
  const add = (n?: GuestNetwork) => {
    const { networkName, headline, welcomeText, brandColor, theme, layout } = form;
    selectNetwork(form.networkDesigns?.length ?? 0);
    set("networkDesigns", [...(form.networkDesigns ?? []), { ...(n ? { network: n.id, subnet: n.subnet } : { subnet: "" }), networkName: n?.name.slice(0, 32) ?? networkName, headline, welcomeText, brandColor, theme, layout }]);
  };
  const full = (form.networkDesigns?.length ?? 0) >= 32;
  const rest = (form.networkDesigns ?? []).map((d, i) => ({ d, i })).filter(({ d }) => !networks.some((n) => n.id === d.network));
  const ACCESS = { code: "Access code", room: "Room and surname", terms: "Free Wi-Fi" };
  const page = (i: number) => <button type="button" className="btn btn-sm" aria-pressed={designIndex === i} onClick={() => selectNetwork(i)}>{designIndex === i ? "Editing" : "Edit"}</button>;
  return (<>
    <Panel title="Which page each network shows" note={<>Networks and their DHCP come from <Link href="/management/networks">Networks and VLANs</Link>. Without a page of its own, a network shows the hotel’s.</>}
      action={<button type="button" className="btn btn-sm" disabled={full} onClick={() => add()}>Add a page by address</button>}>
      <Table head={["Network", "Addresses", "DHCP range", "Page", "Sign-in", ""]} empty="">
        <tr style={{ cursor: "default" }}><td><strong>All other networks</strong></td><td>—</td><td>—</td><td>Hotel page</td><td>All hotel options</td><td>{page(-1)}</td></tr>
        {networks.map((n) => { const i = (form.networkDesigns ?? []).findIndex((d) => d.network === n.id), d = form.networkDesigns?.[i]; return <tr key={n.id} style={{ cursor: "default" }}><td><strong>{n.name}</strong></td><td className="mono">{n.subnet}</td><td className="mono">{n.pool ? n.pool.start + " – " + n.pool.end : "Automatic"}</td><td>{d ? d.networkName : "Hotel page"}</td><td>{d?.access ? ACCESS[d.access] + " only" : "All hotel options"}</td>
          <td>{d ? page(i) : <button type="button" className="btn btn-sm" disabled={full} onClick={() => add(n)}>Give it its own page</button>}</td></tr>; })}
        {rest.map(({ d, i }) => <tr key={"x" + i} style={{ cursor: "default" }}><td><strong>{d.network ? "A network that was removed" : "By address"}</strong></td><td className="mono">{d.subnet || "—"}</td><td>—</td><td>{d.networkName}</td><td>{d.access ? ACCESS[d.access] + " only" : "All hotel options"}</td><td>{page(i)}</td></tr>)}
      </Table>
    </Panel>
    <div className="ps-grid">
      <form className="ps-editor" onSubmit={save} onInvalid={event => {
        const pane = (event.target as HTMLElement).closest<HTMLElement>("[data-tab]")?.dataset.tab;
        if (pane) { selectNetwork(-1); setTab(pane); }
      }}>
        <button type="button" className="ps-jump btn btn-sm" onClick={() => stage.current?.closest("aside")?.scrollIntoView()}>Show live preview ↓</button>
        {row && <fieldset disabled={busy} className="ps-options ps-own">
                <h2>{nameOf(row)}</h2>
                <p className="muted">Everything not set here, such as the terms, photos and button text, comes from the hotel’s own page.</p>
                <label className="field"><span>Guest network</span><select className="input" value={row.network ?? "custom"} onChange={e=>{ const n=networks.find(v=>v.id===e.target.value); edit(n?{network:n.id,subnet:n.subnet}:{network:undefined}); }}>
                  {networks.map(n=><option key={n.id} value={n.id} disabled={form.networkDesigns!.some((d,j)=>j!==designIndex&&d.network===n.id)}>{n.name} · {n.subnet}</option>)}
                  {row.network && !networks.some(n=>n.id===row.network) && <option value={row.network}>A network that was removed</option>}
                  <option value="custom">Part of a network, by address…</option></select></label>
                {(["subnet","networkName","headline","welcomeText","brandColor"] as const).map((key,j)=> key==="subnet" && row.network ? null :
                  <label key={key} className="field"><span>{["Guest addresses","Name guests see","Headline","Welcome message","Brand colour"][j]}</span>
                    <input className="input" value={row[key]} type={key==="brandColor"?"color":"text"}
                      maxLength={[18,32,64,300,7][j]} placeholder={j===0?"10.10.20.128/25":undefined}
                      onChange={e=>edit({[key]:e.target.value})}/></label>)}
                <label className="field"><span>Theme</span><select className="input" value={row.theme} onChange={e=>edit({theme:e.target.value as PortalTheme})}>
                  <option value="light">Light</option><option value="dark">Dark</option></select></label>
                <label className="field"><span>Network sign-in</span><select className="input" value={row.access??""} onChange={e=>edit({access:(e.target.value||undefined) as typeof row.access})}>
                  <option value="">All hotel options</option>
                  <option value="code" disabled={!form.methodCode}>Access code only</option>
                  <option value="room" disabled={!form.methodRoom}>Room only</option>
                  <option value="terms" disabled={!form.methodTerms||!freePlan}>Free Wi-Fi only</option>
                </select></label>
                <label className="field"><span>Layout</span><select className="input" value={row.layout} onChange={e=>edit({layout:e.target.value as PortalLayout})}>
                  {LAYOUTS.map(l=><option key={l.id} value={l.id}>{l.label}</option>)}</select></label>
                <button className="btn btn-danger" type="button" onClick={()=>{set("networkDesigns",form.networkDesigns!.filter((_,j)=>j!==designIndex));selectNetwork(-1)}}>Remove this page</button>
              </fieldset>}
        <div role="group" className="ps-tabs" aria-label="Edit portal" hidden={!!row}>
          {["Style", "Welcome", "Sign-in", "Connected"].map(name =>
            <button key={name} type="button" aria-pressed={tab === name} onClick={() => {
              setTab(name); setConnected(name === "Connected"); setPreviewMethod("");
            }}>{name}</button>
          )}
        </div>
        <fieldset disabled={busy} className="ps-options" hidden={!!row}>
        <section hidden={tab !== "Style"} data-tab="Style">
          <h2>Choose a look</h2>
          <div className="ps-looks">
            {([
              ["Dune", "#985038", "light", "cover", "pill"],
              ["Lagoon", "#12615b", "light", "split", "soft"],
              ["Midnight", "#dfb788", "dark", "card", "square"],
            ] as const).map(([name, brandColor, theme, layout, buttonShape]) =>
              <button type="button" key={name} onClick={() => {
                setForm({ ...form, brandColor, theme, layout, buttonShape }); setMessage(null);
              }} aria-pressed={form.brandColor === brandColor && form.theme === theme && form.layout === layout && form.buttonShape === buttonShape}>
                <span style={{ background: "linear-gradient(140deg, " + brandColor + ", " + (theme === "dark" ? "#151622" : "#f8ecdb") + ")" }} />{name}
              </button>
            )}
          </div>
          <div className="muted">Presets change the palette, layout and button shape. Your content and photos stay in place.</div>
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="field" style={{ marginBottom: 8 }}>Layout</legend>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 }}>
            {LAYOUTS.map((l) => (
              <label key={l.id} className={`panel choice-card${form.layout === l.id ? " is-selected" : ""}`}>
                <input type="radio" name="layout" className="visually-hidden" checked={form.layout === l.id} onChange={() => set("layout", l.id)} />
                <span style={{ display: "block", fontWeight: 600, fontSize: 14 }}>{l.label}</span>
                <span className="muted" style={{ display: "block", fontSize: 12, marginTop: 2 }}>{l.hint}</span>
              </label>
            ))}
          </div>
          {form.layout !== "card" && !form.backgroundAssetId && (
            <p className="muted" style={{ fontSize: 12, margin: "6px 0 0" }}>This layout looks best with a background photo. Without one, the portal uses artwork in your brand colour.</p>
          )}
        </fieldset>

        <div className="form-grid">
          <label className="field">
            <span>Theme</span>
            <select className="input" value={form.theme} onChange={(e) => set("theme", e.target.value as PortalTheme)}>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>
          <label className="toggle" style={{ alignSelf: "end", minHeight: 38 }}>
            <input type="checkbox" checked={form.showSpeed} onChange={(e) => set("showSpeed", e.target.checked)} />
            <span>Show Wi-Fi speed to guests</span>
          </label>
        </div>

        <div className="form-grid">
          <label className="field">
            <span>Brand colour</span>
            <div style={{ display: "flex", gap: 8 }}>
              <input type="color" aria-label="Pick brand colour" value={isHex(form.brandColor) ? form.brandColor : "#1f6f5c"} onChange={(e) => set("brandColor", e.target.value)} style={{ width: 44, height: 38, padding: 2, border: "1px solid var(--line)", borderRadius: 8, background: "none" }} />
              <input className="input mono" aria-label="Brand colour code" value={form.brandColor} onChange={(e) => set("brandColor", e.target.value)} aria-invalid={!isHex(form.brandColor)} />
            </div>
          </label>
          <label className="field">
            <span>Font</span>
            <select className="input" value={form.font} onChange={(e) => set("font", e.target.value as PortalFont)}>
              {FONTS.map((f) => (
                <option key={f.id} value={f.id}>{f.label}</option>
              ))}
            </select>
          </label>
        </div>
        {lowContrast && (
          <p className="notice" style={{ margin: 0 }}>This colour is hard to see on the white card. A darker shade keeps buttons and focus outlines visible.</p>
        )}


          <label className="field"><span>Button shape</span>
            <select className="input" value={form.buttonShape} onChange={e => set("buttonShape", e.target.value as PortalSettings["buttonShape"])}>
              <option value="pill">Pill</option><option value="soft">Rounded</option><option value="square">Square</option>
            </select>
          </label>
        <fieldset className="design-group">
          <legend>Logo</legend>
          <div className="design-media">
            <div className={`design-thumb design-thumb-logo${form.logoPlate ? " is-plate" : ""}`} style={{ background: isHex(form.brandColor) ? form.brandColor : undefined }}>
              {form.logoAssetId ? <img src={assetUrl(form.logoAssetId)} alt="Current logo" /> : <span className="muted">No logo</span>}
            </div>
            <div className="design-actions">
              <FilePick label={form.logoAssetId ? "Replace logo" : "Upload logo"} busy={uploading === "logoAssetId"} onFile={(f) => upload("logoAssetId", f)} />
              {form.logoAssetId && <button type="button" className="btn btn-sm" onClick={() => set("logoAssetId", null)}>Remove</button>}
              <span className="muted" style={{ fontSize: 12 }}>PNG with a transparent background works best. Any size; we resize it.</span>
            </div>
          </div>
          {form.logoAssetId && (
            <>
              <label className="field">
                <span>Logo size <span className="muted mono">{form.logoSize} px</span></span>
                <input type="range" min={24} max={160} step={2} value={form.logoSize} onChange={(e) => set("logoSize", Number(e.target.value))} />
              </label>
              <div className="field">
                <span id="logo-pos">Position</span>
                <div className="segmented" role="group" aria-labelledby="logo-pos">
                  {(["left", "center", "right"] as LogoAlign[]).map((a) => (
                    <button key={a} type="button" className="btn btn-sm" aria-pressed={form.logoAlign === a} onClick={() => set("logoAlign", a)}>
                      {a === "left" ? "Left" : a === "center" ? "Centre" : "Right"}
                    </button>
                  ))}
                </div>
              </div>
              <label className="toggle">
                <input type="checkbox" checked={form.logoPlate} onChange={(e) => set("logoPlate", e.target.checked)} />
                <span>White backing behind the logo (for dark logos)</span>
              </label>
              <label className="toggle">
                <input type="checkbox" checked={form.showHotelName} onChange={(e) => set("showHotelName", e.target.checked)} />
                <span>Show the hotel name under the logo</span>
              </label>
            </>
          )}
        </fieldset>

        <fieldset className="design-group">
          <legend>Background photo</legend>
          <div className="design-media">
            {form.backgroundAssetId ? (
              <button
                type="button"
                className="design-thumb design-thumb-photo"
                aria-label="Click the part of the photo to keep in view"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  set("backgroundFocusX", Math.round(((e.clientX - r.left) / r.width) * 100));
                  setForm((f) => f && { ...f, backgroundFocusY: Math.round(((e.clientY - r.top) / r.height) * 100) });
                }}
              >
                <img src={assetUrl(form.backgroundAssetId)} alt="" />
                <span className="design-focus" style={{ left: `${form.backgroundFocusX}%`, top: `${form.backgroundFocusY}%` }} aria-hidden="true" />
              </button>
            ) : (
              <div className="design-thumb design-thumb-photo"><span className="muted">No photo</span></div>
            )}
            <div className="design-actions">
              <FilePick label={form.backgroundAssetId ? "Replace photo" : "Upload photo"} busy={uploading === "backgroundAssetId"} onFile={(f) => upload("backgroundAssetId", f)} />
              {form.backgroundAssetId && <button type="button" className="btn btn-sm" onClick={() => set("backgroundAssetId", null)}>Remove</button>}
              <label className="field" style={{ marginTop: 4 }}>
                <span>Maximum size</span>
                <select className="input" value={photoMax} onChange={(e) => setPhotoMax(Number(e.target.value))}>
                  {PHOTO_SIZES.map((p) => (
                    <option key={p.px} value={p.px}>{p.label}</option>
                  ))}
                </select>
              </label>
              <span className="muted" style={{ fontSize: 12 }}>Any photo works. It is resized to this size before upload, so the page loads fast for guests.</span>
            </div>
          </div>
          {form.backgroundAssetId && (
            <>
              <p className="muted" style={{ fontSize: 12, margin: 0 }}>Click the photo to choose the part that stays in view on phones, or use the sliders.</p>
              <div className="form-grid">
                <label className="field">
                  <span>Focus left–right <span className="muted mono">{Math.round(form.backgroundFocusX)}%</span></span>
                  <input type="range" min={0} max={100} value={form.backgroundFocusX} onChange={(e) => set("backgroundFocusX", Number(e.target.value))} />
                </label>
                <label className="field">
                  <span>Focus top–bottom <span className="muted mono">{Math.round(form.backgroundFocusY)}%</span></span>
                  <input type="range" min={0} max={100} value={form.backgroundFocusY} onChange={(e) => set("backgroundFocusY", Number(e.target.value))} />
                </label>
              </div>
              <label className="field">
                <span>Darken photo <span className="muted mono">{form.backgroundDim}%</span></span>
                <input type="range" min={0} max={80} step={5} value={form.backgroundDim} onChange={(e) => set("backgroundDim", Number(e.target.value))} />
              </label>
            </>
          )}
        </fieldset>

        </section>
        <section hidden={tab !== "Welcome"} data-tab="Welcome">
          <h2>Hotel and welcome</h2>
        <div className="form-grid">
          <label className="field">
            <span>Hotel name</span>
            <input className="input" required maxLength={80} value={form.hotelName} onChange={(e) => set("hotelName", e.target.value)} />
          </label>
          <label className="field">
            <span>Wi-Fi name</span>
            <input className="input" maxLength={32} value={form.networkName} onChange={(e) => set("networkName", e.target.value)} placeholder="Printed on code cards" />
          </label>
        </div>

          {toggle("showNetwork", "Display the Wi-Fi name on the portal")}
          {field("headline", "Welcome headline", 64, true)}
          <label className="field"><span>Headline font</span>
            <select className="input" value={form.headlineFont} onChange={e => set("headlineFont", e.target.value as PortalFont)}>
              {FONTS.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
          </label>
        <label className="field">
          <span>Welcome text</span>
          <textarea className="input" rows={2} maxLength={300} value={form.welcomeText} onChange={(e) => set("welcomeText", e.target.value)} />
        </label>

          {toggle("showHelp", "Show a help button")}
          {field("helpHeading", "Help button", 40)}
          <label className="field"><span>Reception and support instructions</span>
            <textarea className="input" rows={5} maxLength={600} required value={form.helpText} onChange={e => set("helpText", e.target.value)} />
          </label>
        </section>
        <section hidden={tab !== "Sign-in"} data-tab="Sign-in">
          <h2>Guest access</h2>
          {form.methodTerms && !freePlan && <div className="notice">Free access is hidden until you activate a free plan under Plans.</div>}
          <label className="field"><span>Preferred method when available</span>
            <select className="input" value={form.primaryMethod} onChange={e => set("primaryMethod", e.target.value as PortalSettings["primaryMethod"])}>
              <option value="terms">Free Wi-Fi</option><option value="room">Room number</option><option value="code">Access code</option>
            </select>
          </label>
        <fieldset style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 8 }}>
          <legend className="field" style={{ marginBottom: 8 }}>Sign-in options</legend>
          <label className="toggle">
            <input type="checkbox" checked={form.methodCode} onChange={(e) => set("methodCode", e.target.checked)} />
            <span>Access code</span>
          </label>
          <label className="toggle">
            <input type="checkbox" checked={form.methodTerms} onChange={(e) => set("methodTerms", e.target.checked)} />
            <span>Accept the terms{freePlan ? ` (free plan: ${freePlan.name})` : " (needs a free plan under Plans)"}</span>
          </label>
          <label className="toggle">
            <input type="checkbox" checked={form.methodRoom} onChange={(e) => set("methodRoom", e.target.checked)} />
            <span>Room number and surname (checked against the guest name entered at check-in)</span>
          </label>
        </fieldset>

        {form.methodRoom && (
          <div className="form-grid">
            <label className="field">
              <span>Plan for room sign-in</span>
              <select className="input" required value={form.roomPlanId ?? ""} onChange={(e) => set("roomPlanId", e.target.value || null)}>
                <option value="">Choose a plan</option>
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Room sign-in heading</span>
              <input className="input" required maxLength={80} value={form.roomHeading} onChange={(e) => set("roomHeading", e.target.value)} />
            </label>
            <label className="field">
              <span>Room sign-in button</span>
              <input className="input" required maxLength={40} value={form.roomButton} onChange={(e) => set("roomButton", e.target.value)} />
            </label>
          </div>
        )}

        <div className="form-grid">
          <label className="field">
            <span>Code button</span>
            <input className="input" required maxLength={40} value={form.codeButton} onChange={(e) => set("codeButton", e.target.value)} />
          </label>
          <label className="field">
            <span>Terms button</span>
            <input className="input" required maxLength={40} value={form.termsButton} onChange={(e) => set("termsButton", e.target.value)} />
          </label>
        </div>

        <div className="form-grid">
          <label className="field">
            <span>Free option note</span>
            <input className="input" maxLength={200} value={form.freeNote} onChange={(e) => set("freeNote", e.target.value)} />
          </label>
          <label className="field">
            <span>Access code heading</span>
            <input className="input" maxLength={80} value={form.codeHeading} onChange={(e) => set("codeHeading", e.target.value)} />
          </label>
        </div>
        <div className="form-grid">
          <label className="field">
            <span>Access code hint</span>
            <input className="input" maxLength={200} value={form.codeHint} onChange={(e) => set("codeHint", e.target.value)} />
          </label>
          {field("codePlaceholder", "Code placeholder", 40)}
          {field("planHeading", "Free heading (optional)", 65, true)}
          {field("termsLabel", "Free tab", 24)}
          {field("termsIntro", "Consent text before link", 64)}
          {field("termsTitle", "Terms link", 60)}
          {field("termsAccept", "Accept terms button", 40)}
          {field("codeLabel", "Access code tab", 24)}
          {field("roomLabel", "Room tab", 24)}
          {field("roomField", "Room field", 40)}
          {field("surnameField", "Surname field", 40)}
        </div>
        <label className="field">
          <span>Terms of use</span>
          <textarea className="input" rows={6} maxLength={5000} value={form.termsText} onChange={(e) => set("termsText", e.target.value)} />
        </label>

        </section>
        <section hidden={tab !== "Connected"} data-tab="Connected">
          <h2>After sign-in</h2>
          {field("onlineHeading", "Connected heading", 80)}
          {field("onlineText", "Message once online", 200, true)}
        <fieldset style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 8 }}>
          <legend className="field" style={{ marginBottom: 8 }}>After guests connect, also show</legend>
          <label className="toggle">
            <input type="checkbox" checked={form.welcomeCast} onChange={(e) => set("welcomeCast", e.target.checked)} />
            <span>A button to cast to their room TV</span>
          </label>
          <label className="toggle">
            <input type="checkbox" checked={form.welcomeMenus} onChange={(e) => set("welcomeMenus", e.target.checked)} />
            <span>Menus (from TV and IPTV)</span>
          </label>
          <label className="toggle">
            <input type="checkbox" checked={form.welcomePages} onChange={(e) => set("welcomePages", e.target.checked)} />
            <span>Hotel information pages (from TV and IPTV)</span>
          </label>
        </fieldset>

          {toggle("welcomeTv", "Show live TV for eligible guests")}
          <div className="form-grid">
            {field("tvHeading", "TV button", 60)}
            {field("castHeading", "Casting button", 80)}
            {field("castNote", "Casting description", 160, true)}
            {field("menusHeading", "Menu heading", 50)}
            {field("pagesHeading", "Hotel information heading", 50)}
          </div>
        </section>
        </fieldset>
        <div className="ps-save">
          {(invalid || message) && <div className={invalid || !message?.ok ? "notice notice-error" : "notice notice-ok"} role="status">{invalid || message?.text}</div>}
          <span className="muted">{dirty ? "Unsaved changes" : "Saved"}</span>
          <button type="button" className="btn btn-sm" disabled={!dirty || busy || !!uploading} onClick={() => { setForm(saved); setPreviewMethod(""); setMessage(null); }}>Revert</button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !!uploading || !dirty || !!invalid}>
            {busy ? "Saving…" : "Save changes"}
          </button>
        </div>
      </form>
      <aside className="ps-preview">
        <div className="ps-toolbar">
          <h2>Live preview</h2>
          <button type="button" className="ps-jump btn btn-sm" onClick={e => e.currentTarget.closest(".ps-grid")?.scrollIntoView()}>Edit ↑</button>
          <a href={origin + "/?view=portal"} target="_blank" rel="noopener noreferrer">Open saved portal ↗</a>
        </div>
        <div className="ps-toolbar">
          <div role="group" className="ps-tabs" aria-label="Preview size">
            <button type="button" aria-pressed={!desktop} onClick={() => setDesktop(false)}>Phone</button>
            <button type="button" aria-pressed={desktop} onClick={() => setDesktop(true)}>Desktop</button>
          </div>
          <select className="input" aria-label="Preview screen" value={connected ? "connected" : previewMethod || "signin"} onChange={e => {
            const choice = e.target.value;
            setConnected(choice === "connected");
            setPreviewMethod(choice === "code" || choice === "room" || choice === "terms" ? choice : "");
          }}>
            <option value="signin">Sign-in</option>
            {form.methodTerms && freePlan && <option value="terms">Free Wi-Fi</option>}
            {form.methodCode && <option value="code">Access code</option>}
            {form.methodRoom && <option value="room">Room</option>}
            <option value="connected">Connected</option>
          </select>
        </div>
        <div className="ps-stage" ref={stage}>
          {!ready && <div role="status">Waiting for the guest portal…</div>}
          <div className="ps-frame" style={{ width: scale * (desktop ? 1280 : 390), height: scale * (desktop ? 800 : 844) }}>
            <iframe ref={frame} title="Portal preview" src={origin + "/?view=portal&preview=1"} onLoad={send}
              width={desktop ? 1280 : 390} height={desktop ? 800 : 844}
              style={{ transform: "scale(" + scale + ")" }} />
          </div>
        </div>
        <div className="muted">{connected ? "Sample connection. TV requires guest access. Links are disabled." : "Try the sign-in options here. Connecting is disabled in preview."}</div>
      </aside>
    </div>
  </>);
}

function FilePick({ label, busy, onFile }: { label: string; busy: boolean; onFile: (f: File | undefined) => void }) {
  return (
    <label className={`btn btn-sm${busy ? " is-busy" : ""}`} style={{ whiteSpace: "nowrap" }} aria-disabled={busy}>
      {busy ? "Uploading…" : label}
      <input
        type="file"
        accept="image/*"
        className="visually-hidden"
        disabled={busy}
        onChange={(e) => {
          onFile(e.target.files?.[0]);
          e.target.value = ""; // allow picking the same file again
        }}
      />
    </label>
  );
}

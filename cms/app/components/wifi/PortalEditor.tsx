"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {ArrowUpRight as PortalArrow} from "lucide-react";
import { guardLeaving, mayLeave } from "../../lib/leave";
import { UNSAVED } from "../tv/types";
import { api } from "../../lib/api";
import { Text } from "../gateway/kit";
import { backendUrl, tvAppOrigin } from "../../lib/cms-config";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import "./studio.css";
import { prepareImage } from "./prepareImage";
import { LANGUAGES, WORDING, type Area, type Language, type LogoAlign, type Plan, type PortalDesign, type PortalFont, type PortalLayout, type PortalSettings, type PortalTheme, type SignInPage, type Wording } from "./shared";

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

/** Set for the whole hotel, or by the area that shows the page. */
const NOT_ON_A_PAGE = ["currency", "methodTerms", "methodCode", "methodRoom", "roomPlanId"];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const languageName = (code: string) => new Intl.DisplayNames(undefined, { type: "language" }).of(code) ?? code;
const CURRENCIES = Intl.supportedValuesOf("currency");
type Block = PortalSettings["blocks"][number];

/** Designs one sign-in page beside a live preview. `page` is null for the hotel's own page, which the others start from. */
export default function PortalEditor({ hotel, page, plans: allPlans, areas, onSaved, onClose }: { hotel: PortalSettings; page: SignInPage | null; plans: Plan[]; areas: Area[]; onSaved: () => Promise<void>; onClose: () => void }) {
  const { token } = useCmsAuth();
  const start: PortalSettings = { ...hotel, ...page?.design };
  const [form, setForm] = useState<PortalSettings>(start);
  const [saved, setSaved] = useState<PortalSettings>(start);
  const [name, setName] = useState(page?.name ?? ""), [savedName, setSavedName] = useState(name);
  const [language, setLanguage] = useState<Language | "">("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState<"logoAssetId" | "backgroundAssetId" | number | null>(null);
  const [photoMax, setPhotoMax] = useState(1920);
  const plans = allPlans.filter((p) => p.active), users = areas.filter((a) => a.portalId === page?.id), area = page ? users[0] : undefined;
  const free = plans.find((p) => (area?.freePlanId ? p.id === area.freePlanId : p.isFreePlan));
  const freePlan = free ? { name: free.name, durationMinutes: free.durationMinutes, downKbps: free.downKbps, upKbps: free.upKbps } : null;
  // A page nobody shows yet is previewed with every way to sign in.
  const ways = page ? area?.methods ?? ["terms", "room", "code"] : (["terms", "room", "code"] as const).filter((m) => ({ terms: form.methodTerms, room: form.methodRoom, code: form.methodCode })[m]);
  const offered = page ? (area ? area.roomPlanIds : plans.map((p) => p.id).slice(0, 3)) : [form.roomPlanId];
  const frame = useRef<HTMLIFrameElement>(null);
  const [tab, setTab] = useState("Style");
  const [connected, setConnected] = useState(false);
  const [previewMethod, setPreviewMethod] = useState<PortalSettings["primaryMethod"] | "sms" | "">("");
  const [desktop, setDesktop] = useState(false);
  const [width, setWidth] = useState(390);
  const [ready, setReady] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const dirty = !same(form, saved) || name !== savedName;
  const origin = typeof window !== "undefined" && !process.env.NEXT_PUBLIC_TV_APP_URL
    ? window.location.protocol + "//" + window.location.hostname + ":5173" : tvAppOrigin;

  useEffect(() => {
    if (!stage.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(stage.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    guardLeaving(dirty ? UNSAVED : null);
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => { guardLeaving(null); window.removeEventListener("beforeunload", warn); };
  }, [dirty]);

  const config = JSON.stringify({
    ...form, brandColor: isHex(form.brandColor) ? form.brandColor : "#1f6f5c", freePlan, plans: plans.filter((p) => offered.includes(p.id)),
    methodTerms: ways.includes("terms"), methodRoom: ways.includes("room"), methodCode: ways.includes("code"),
    methodSms: ways.includes("sms") && !!freePlan, textCountries: [{ iso: "US", dial: "1" }, { iso: "GB", dial: "44" }],
  });
  const send = useCallback(() => {
    frame.current?.contentWindow?.postMessage({ type: "portal-preview", config: JSON.parse(config), connected, method: previewMethod || JSON.parse(config).primaryMethod }, origin);
  }, [config, connected, origin, previewMethod]);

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

  const set = <K extends keyof PortalSettings>(key: K, value: PortalSettings[K]) => {
    if (key === "primaryMethod" || key.startsWith("method")) setPreviewMethod("");
    setForm((f) => ({ ...f, [key]: value }));
    setMessage(null);
  };
  const setBlock = (i: number, patch: Partial<Block>) => set("blocks", form.blocks.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  const moveBlock = (i: number, by: number) => { const next = [...form.blocks]; [next[i], next[i + by]] = [next[i + by], next[i]]; set("blocks", next); };

  async function upload(key: "logoAssetId" | "backgroundAssetId" | number, file: File | undefined) {
    if (!file || !token) return;
    if (file.size > MAX_PICK_BYTES) return setMessage({ ok: false, text: "That file is over 30 MB. Pick a photo or logo image." });
    setUploading(key);
    setMessage(null);
    try {
      const isLogo = key === "logoAssetId";
      const img = await prepareImage(file, isLogo ? "logo" : "photo", isLogo ? LOGO_MAX_SIDE : typeof key === "number" ? 640 : photoMax);
      const { id } = await api<{ id: string }>(token, "/api/wifi/assets", { method: "POST", body: { mime: img.mime, dataBase64: img.dataBase64 } });
      if (typeof key === "number") setBlock(key, { imageAssetId: id });
      else setForm((f) => ({ ...f, [key]: id, ...(isLogo ? {} : { backgroundFocusX: 50, backgroundFocusY: 50 }) }));
      setMessage({ ok: true, text: `${isLogo ? "Logo" : "Photo"} uploaded (${img.width}×${img.height}, ${kb(img.bytes)}). Save to show it to guests.` });
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    } finally {
      setUploading(null);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!token || uploading !== null || busy || !dirty || invalid) return;
    setBusy(true);
    try {
      if (page) {
        // Only what differs is kept, so a later change to the hotel's page reaches this one too.
        const design = Object.fromEntries(Object.entries(form).filter(([k, v]) => !NOT_ON_A_PAGE.includes(k) && !same(v, hotel[k as keyof PortalSettings]))) as PortalDesign;
        await api(token, "/api/wifi/portals/" + page.id, { method: "PUT", body: { name, design } });
        setSaved(form);
        setSavedName(name);
      } else {
        const result = await api<PortalSettings>(token, "/api/wifi/portal", { method: "PUT", body: form });
        setForm(result);
        setSaved(result);
      }
      await onSaved();
      setMessage({ ok: true, text: "Saved. Guests see the new page on their next visit." });
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const lowContrast = isHex(form.brandColor) && contrastOnWhite(form.brandColor) < 3;

  const invalid =
    page && !name.trim() ? "Give this page a name." :
    !form.hotelName.trim() ? "Enter a hotel name in Welcome." :
    !isHex(form.brandColor) ? "Choose a six-digit brand colour in Style." :
    form.blocks.some((b) => !b.title.trim()) ? "Give every offer a title." :
    form.blocks.some((b) => b.url && !b.url.startsWith("https://")) ? "Offer links start with https://." :
    !page && !form.methodCode && !form.methodRoom && !(form.methodTerms && freePlan) ? "Enable a sign-in method with an available plan." :
    !page && form.methodRoom && !plans.some(p => p.id === form.roomPlanId) ? "Choose an active room plan in Sign-in." :
    ways.includes("terms") && !form.termsText.trim() ? "Enter terms of use in Sign-in." : "";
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
  return (<>
    <div className="ps-back"><button type="button" className="btn btn-sm" onClick={() => { if (mayLeave()) onClose(); }}>All pages</button><h2>{page ? savedName : "Hotel page"}</h2>
      <span className="muted">{page ? (users.length ? "Shown in " + users.map((a) => a.name).join(", ") : "Not shown anywhere yet. Choose it under Service areas.") : "Shown wherever an area has no page of its own. Other pages start from this one."}</span></div>
    <div className="ps-grid">
      <form className="ps-editor" onSubmit={save} onInvalid={event => {
        const pane = (event.target as HTMLElement).closest<HTMLElement>("[data-tab]")?.dataset.tab;
        if (pane) setTab(pane);
      }}>
        <button type="button" className="ps-jump btn btn-sm" onClick={() => stage.current?.closest("aside")?.scrollIntoView()}>Show live preview</button>
        {page && <Text label="Page name" value={name} onChange={(v) => { setName(v); setMessage(null); }} hint="For staff. Guests don’t see it." />}
        <div role="group" className="ps-tabs" aria-label="Edit portal">
          {["Style", "Welcome", "Sign-in", "Connected", "Offers", "Languages"].map(name =>
            <button key={name} type="button" aria-pressed={tab === name} onClick={() => {
              setTab(name); setConnected(name === "Connected" || name === "Offers"); setPreviewMethod("");
            }}>{name}</button>
          )}
        </div>
        <fieldset disabled={busy} className="ps-options">
        <section hidden={tab !== "Style"} data-tab="Style">
          <h2>Choose a look</h2>
          <div className="ps-looks">
            {([
              ["Dune", "#985038", "light", "cover", "pill"],
              ["Lagoon", "#12615b", "light", "split", "soft"],
              ["Midnight", "#dfb788", "dark", "card", "square"],
              ["Harbour", "#1d4e89", "light", "split", "square"],
              ["Orchard", "#4b6b2f", "light", "card", "soft"],
              ["Velvet", "#c08bd6", "dark", "cover", "pill"],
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
                  setForm((f) => ({ ...f, backgroundFocusY: Math.round(((e.clientY - r.top) / r.height) * 100) }));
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
          {!page && <label className="field"><span>Currency for paid plans</span><select className="input" value={form.currency} onChange={(e) => set("currency", e.target.value)}>
            {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</select></label>}
          {!page && form.methodTerms && !freePlan && <div className="notice">Free access is hidden until you activate a free plan under Plans.</div>}
          <label className="field"><span>Preferred method when available</span>
            <select className="input" value={form.primaryMethod} onChange={e => set("primaryMethod", e.target.value as PortalSettings["primaryMethod"])}>
              <option value="terms">Free Wi-Fi</option><option value="room">Room number</option><option value="code">Access code</option>
            </select>
          </label>
        {page ? <p className="notice" style={{ margin: 0 }}>Ways to sign in and the plans offered are set by the area that shows this page, under <Link className="btn btn-sm pp-areas" href="/gateway/areas">Service areas <PortalArrow size={15}/></Link>.</p> :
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
        </fieldset>}

        {(page || form.methodRoom) && (
          <div className="form-grid">
            {!page && <label className="field">
              <span>Plan for room sign-in</span>
              <select className="input" required value={form.roomPlanId ?? ""} onChange={(e) => set("roomPlanId", e.target.value || null)}>
                <option value="">Choose a plan</option>
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </label>}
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
        <section hidden={tab !== "Offers"} data-tab="Offers">
          <h2>Offers and services</h2>
          <p className="muted" style={{ margin: 0 }}>Shown once a guest is online, in this order. Use them for the spa, a restaurant or the event programme.</p>
          {field("blocksHeading", "Heading", 60, true)}
          {form.blocks.map((b, i) => <fieldset key={i} className="design-group"><legend>{b.title || "New offer"}</legend>
            <div className="design-media">
              <div className="design-thumb design-thumb-photo">{b.imageAssetId ? <img src={assetUrl(b.imageAssetId)} alt="" /> : <span className="muted">No picture</span>}</div>
              <div className="design-actions"><FilePick label={b.imageAssetId ? "Replace picture" : "Upload picture"} busy={uploading === i} onFile={(f) => upload(i, f)} />
                {b.imageAssetId && <button type="button" className="btn btn-sm" onClick={() => setBlock(i, { imageAssetId: null })}>Remove picture</button>}</div>
            </div>
            <label className="field"><span>Title</span><input className="input" required maxLength={60} value={b.title} onChange={(e) => setBlock(i, { title: e.target.value })} /></label>
            <label className="field"><span>Text</span><input className="input" maxLength={160} value={b.text} onChange={(e) => setBlock(i, { text: e.target.value })} /></label>
            <label className="field"><span>Link (optional)</span><input className="input" type="url" maxLength={500} placeholder="https://" value={b.url} onChange={(e) => setBlock(i, { url: e.target.value })} /></label>
            <div className="cx-buttons"><button type="button" className="btn btn-sm" disabled={!i} onClick={() => moveBlock(i, -1)}>Move up</button><button type="button" className="btn btn-sm" disabled={i === form.blocks.length - 1} onClick={() => moveBlock(i, 1)}>Move down</button>
              <button type="button" className="btn btn-sm btn-danger" onClick={() => set("blocks", form.blocks.filter((_, j) => j !== i))}>Remove offer</button></div>
          </fieldset>)}
          <button type="button" className="btn" disabled={form.blocks.length >= 8} onClick={() => set("blocks", [...form.blocks, { title: "", text: "", url: "", imageAssetId: null }])}>{form.blocks.length >= 8 ? "Eight offers is the most" : "Add an offer"}</button>
        </section>
        <section hidden={tab !== "Languages"} data-tab="Languages">
          <h2>Languages</h2>
          <p className="muted" style={{ margin: 0 }}>Guests see their phone’s language when it is here, and can switch. Wording you leave empty stays in the main language.</p>
          <label className="field"><span>Main language</span><select className="input" value={form.language} onChange={(e) => { setLanguage(""); set("language", e.target.value as Language); }}>
            {LANGUAGES.map((l) => <option key={l} value={l}>{languageName(l)}</option>)}</select></label>
          <div className="cx-buttons">{(Object.keys(form.translations) as Language[]).map((l) => <button key={l} type="button" className="btn btn-sm" aria-pressed={language === l} onClick={() => setLanguage(l)}>{languageName(l)}</button>)}
            <select className="input" aria-label="Add a language" value="" onChange={(e) => { const l = e.target.value as Language; set("translations", { ...form.translations, [l]: {} }); setLanguage(l); }}>
              <option value="">Add a language…</option>{LANGUAGES.filter((l) => l !== form.language && !form.translations[l]).map((l) => <option key={l} value={l}>{languageName(l)}</option>)}</select></div>
          {language && form.translations[language] && <>
            {(Object.keys(WORDING) as Wording[]).filter((k) => form[k]).map((k) => {
              const value = form.translations[language]![k] ?? "", long = k === "termsText" || k === "helpText" || k === "welcomeText";
              const stale = page && value && form[k] !== hotel[k] && value === hotel.translations[language]?.[k];
              const props = { className: "input", lang: language, dir: "auto", maxLength: k === "termsText" ? 5000 : k === "helpText" ? 600 : 300, value, onChange: (e: { target: { value: string } }) => set("translations", { ...form.translations, [language]: { ...form.translations[language], [k]: e.target.value } }) };
              return <label key={k} className="field"><span>{WORDING[k]}</span><small className="cx-hint ps-original">{form[k]}</small>{long ? <textarea rows={k === "termsText" ? 6 : 3} {...props} /> : <input {...props} />}
                {stale && <small className="cx-hint">This still translates the hotel page’s wording, not this page’s.</small>}</label>;
            })}
            <button type="button" className="btn btn-danger" onClick={() => { const { [language]: _gone, ...rest } = form.translations; set("translations", rest); setLanguage(""); }}>Remove {languageName(language)}</button>
          </>}
        </section>
        </fieldset>
        <div className="ps-save">
          {(invalid || message) && <div className={invalid || !message?.ok ? "notice notice-error" : "notice notice-ok"} role="status">{invalid || message?.text}</div>}
          <span className="muted">{dirty ? "Unsaved changes" : "Saved"}</span>
          <button type="button" className="btn btn-sm" disabled={!dirty || busy || uploading !== null} onClick={() => { setForm(saved); setName(savedName); setPreviewMethod(""); setMessage(null); }}>Revert</button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || uploading !== null || !dirty || !!invalid}>
            {busy ? "Saving…" : "Save changes"}
          </button>
        </div>
      </form>
      <aside className="ps-preview">
        <div className="ps-toolbar">
          <h2>Live preview</h2>
          <button type="button" className="ps-jump btn btn-sm" onClick={e => e.currentTarget.closest(".ps-grid")?.scrollIntoView()}>Edit</button>
          {!page && <a href={origin + "/?view=portal"} target="_blank" rel="noopener noreferrer">Open the saved page</a>}
        </div>
        <div className="ps-toolbar">
          <div role="group" className="ps-tabs" aria-label="Preview size">
            <button type="button" aria-pressed={!desktop} onClick={() => setDesktop(false)}>Phone</button>
            <button type="button" aria-pressed={desktop} onClick={() => setDesktop(true)}>Desktop</button>
          </div>
          <select className="input" aria-label="Preview screen" value={connected ? "connected" : previewMethod || "signin"} onChange={e => {
            const choice = e.target.value;
            setConnected(choice === "connected");
            setPreviewMethod(choice === "code" || choice === "room" || choice === "terms" || choice === "sms" ? choice : "");
          }}>
            <option value="signin">Sign-in</option>
            {ways.includes("terms") && freePlan && <option value="terms">Free Wi-Fi</option>}
            {ways.includes("code") && <option value="code">Access code</option>}
            {ways.includes("room") && <option value="room">Room</option>}
            {ways.includes("sms") && freePlan && <option value="sms">Text message</option>}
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

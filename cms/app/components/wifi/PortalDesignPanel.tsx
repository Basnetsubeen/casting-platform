"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { backendUrl, tvAppOrigin } from "../../lib/cms-config";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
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
  { id: "cover", label: "Cover", hint: "Full-screen photo, sign-in at the bottom" },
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

/** Configuration → Guest Wi-Fi → Portal design: the sign-in page guests see, with a live preview. */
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

  useEffect(() => {
    if (!token) return;
    Promise.all([api<PortalSettings>(token, "/api/wifi/portal"), api<Plan[]>(token, "/api/wifi/plans")]).then(
      ([s, plans]) => {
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
    const config = { ...form, brandColor: isHex(form.brandColor) ? form.brandColor : "#1f6f5c", freePlan };
    frame.current?.contentWindow?.postMessage({ type: "portal-preview", config }, tvAppOrigin);
  }, [form, freePlan]);

  useEffect(send, [send]);
  useEffect(() => {
    const onReady = (e: MessageEvent) => e.origin === tvAppOrigin && e.data?.type === "portal-preview-ready" && send();
    window.addEventListener("message", onReady);
    return () => window.removeEventListener("message", onReady);
  }, [send]);

  if (!form) {
    return message ? <p className="notice notice-error">{message.text}</p> : <div className="empty">Loading…</div>;
  }

  const set = <K extends keyof PortalSettings>(key: K, value: PortalSettings[K]) => {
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
    if (!token || !form) return;
    setBusy(true);
    try {
      setForm(await api<PortalSettings>(token, "/api/wifi/portal", { method: "PUT", body: form }));
      setMessage({ ok: true, text: "Saved. Guests see the new page on their next visit." });
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const lowContrast = isHex(form.brandColor) && contrastOnWhite(form.brandColor) < 3;

  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 24, alignItems: "flex-start" }}>
      <form className="panel" style={{ flex: "1 1 360px", maxWidth: 520, padding: 20, display: "grid", gap: 16 }} onSubmit={save}>
        <div>
          <h2 className="panel-title">Portal design</h2>
          <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>The page guests see when they join the Wi-Fi</div>
        </div>
        {message && <p className={`notice ${message.ok ? "notice-ok" : "notice-error"}`} role="status" style={{ margin: 0 }}>{message.text}</p>}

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
            <p className="muted" style={{ fontSize: 12, margin: "6px 0 0" }}>This layout looks best with a background photo. Without one, the brand colour fills the space.</p>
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
              <input className="input mono" value={form.brandColor} onChange={(e) => set("brandColor", e.target.value)} aria-invalid={!isHex(form.brandColor)} />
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

        <label className="field">
          <span>Welcome text</span>
          <textarea className="input" rows={2} maxLength={300} value={form.welcomeText} onChange={(e) => set("welcomeText", e.target.value)} />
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
          <label className="field">
            <span>Message once online</span>
            <input className="input" maxLength={200} value={form.onlineText} onChange={(e) => set("onlineText", e.target.value)} />
          </label>
        </div>

        <fieldset style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 8 }}>
          <legend className="field" style={{ marginBottom: 8 }}>After guests connect, also show</legend>
          <label className="toggle">
            <input type="checkbox" checked={form.welcomeCast} onChange={(e) => set("welcomeCast", e.target.checked)} />
            <span>A button to cast to their room TV</span>
          </label>
          <label className="toggle">
            <input type="checkbox" checked={form.welcomeMenus} onChange={(e) => set("welcomeMenus", e.target.checked)} />
            <span>Menus (from Guest content)</span>
          </label>
          <label className="toggle">
            <input type="checkbox" checked={form.welcomePages} onChange={(e) => set("welcomePages", e.target.checked)} />
            <span>Hotel information pages (from Guest content)</span>
          </label>
        </fieldset>

        <label className="field">
          <span>Terms of use</span>
          <textarea className="input" rows={6} maxLength={5000} value={form.termsText} onChange={(e) => set("termsText", e.target.value)} />
        </label>

        <div>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !isHex(form.brandColor) || (!form.methodCode && !form.methodTerms && !form.methodRoom) || (form.methodRoom && !form.roomPlanId)}>
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </form>

      <div style={{ position: "sticky", top: 16, flex: "0 1 390px" }}>
        <div className="muted" style={{ fontSize: 13, marginBottom: 8 }}>Preview on a phone</div>
        <iframe
          ref={frame}
          title="Portal preview"
          src={`${tvAppOrigin}/?view=portal&preview=1`}
          onLoad={send}
          style={{ width: 390, maxWidth: "100%", height: 720, border: "1px solid var(--line)", borderRadius: 24, background: "#fff" }}
        />
      </div>
    </div>
  );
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

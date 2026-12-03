"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { tvAppOrigin } from "../../lib/cms-config";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import type { Plan, PortalFont, PortalSettings } from "./shared";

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

function readImage(file: File): Promise<{ mime: string; dataBase64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ mime: file.type, dataBase64: String(reader.result).split(",")[1] ?? "" });
    reader.onerror = () => reject(new Error("Couldn't read the file"));
    reader.readAsDataURL(file);
  });
}

/** Configuration → Guest Wi-Fi → Portal design: the sign-in page guests see, with a live preview. */
export default function PortalDesignPanel() {
  const { token } = useCmsAuth();
  const [form, setForm] = useState<PortalSettings | null>(null);
  const [freePlan, setFreePlan] = useState<{ name: string; durationMinutes: number } | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    if (!token) return;
    Promise.all([api<PortalSettings>(token, "/api/wifi/portal"), api<Plan[]>(token, "/api/wifi/plans")]).then(
      ([s, plans]) => {
        setForm(s);
        const free = plans.find((p) => p.isFreePlan && p.active);
        setFreePlan(free ? { name: free.name, durationMinutes: free.durationMinutes } : null);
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
    if (file.size > 2 * 1024 * 1024) return setMessage({ ok: false, text: "Images must be 2 MB or smaller." });
    try {
      const { id } = await api<{ id: string }>(token, "/api/wifi/assets", { method: "POST", body: await readImage(file) });
      set(key, id);
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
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

        <div className="form-grid">
          <ImageField label="Logo" assetId={form.logoAssetId} onFile={(f) => upload("logoAssetId", f)} onClear={() => set("logoAssetId", null)} />
          <ImageField label="Background photo" assetId={form.backgroundAssetId} onFile={(f) => upload("backgroundAssetId", f)} onClear={() => set("backgroundAssetId", null)} />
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
        </fieldset>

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

        <label className="field">
          <span>Terms of use</span>
          <textarea className="input" rows={6} maxLength={5000} value={form.termsText} onChange={(e) => set("termsText", e.target.value)} />
        </label>

        <div>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !isHex(form.brandColor) || (!form.methodCode && !form.methodTerms)}>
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

function ImageField({ label, assetId, onFile, onClear }: { label: string; assetId: string | null; onFile: (f: File | undefined) => void; onClear: () => void }) {
  return (
    <div className="field">
      <span>{label}</span>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <label className="btn btn-sm" style={{ whiteSpace: "nowrap" }}>
          {assetId ? "Replace" : "Upload"}
          <input type="file" accept="image/png,image/jpeg,image/webp" className="visually-hidden" onChange={(e) => onFile(e.target.files?.[0])} />
        </label>
        {assetId && (
          <button type="button" className="btn btn-sm" onClick={onClear}>Remove</button>
        )}
      </div>
    </div>
  );
}

"use client";

import { useEffect, useState } from "react";
import SceneEditor from "./SceneEditor";
import { api } from "../../lib/api";
import type { Library, MediaItem } from "../media/types";
import { STALE, type ThemeJson, type ThemeOut } from "./types";

const COLOURS = [["primary", "Primary"], ["secondary", "Secondary"], ["tertiary", "Tertiary"], ["quaternary", "Quaternary"], ["text", "Text"]] as const;

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** WCAG contrast ratio between two #rrggbb colours (1–21). */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Edits one theme's draft. The panel remounts it (keyed by version) after every change. */
export default function ThemeEditor({ token, theme, onChanged, onDirty }: { token: string; theme: ThemeOut; onChanged: (note?: string) => void; onDirty: (dirty: boolean) => void }) {
  const [name, setName] = useState(theme.name);
  const [draft, setDraft] = useState<ThemeJson>(theme.draft);
  const [ver, setVer] = useState(theme.version);
  const [videos, setVideos] = useState<MediaItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    api<Library>(token, "/api/library").then((l) => setVideos(l.items.filter((i) => i.type === "VIDEO" && i.uploaded))).catch((e) => setMsg({ ok: false, text: `Could not load videos: ${(e as Error).message}` }));
  }, [token]);

  const dirty = name !== theme.name || JSON.stringify(draft) !== JSON.stringify(theme.draft);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  const set = (p: Partial<ThemeJson>) => setDraft((d) => ({ ...d, ...p }));
  const url = (v: string) => v.trim() || null;
  const lowContrast = contrast(draft.colors.text, draft.colors.primary) < 4.5;

  async function run(kind: "save" | "publish" | "discard") {
    if (kind === "discard" && !confirm(`Discard the draft changes to "${theme.name}"?`)) return;
    setBusy(true);
    setMsg(null);
    try {
      let version = ver;
      if (kind !== "discard" && dirty) {
        version = (await api<ThemeOut>(token, `/api/tv/themes/${theme.id}`, { method: "PUT", body: { version, name: name.trim(), draft } })).version;
        setVer(version); // a failed publish after this save retries with the new version
      }
      if (kind !== "save") await api(token, `/api/tv/themes/${theme.id}/${kind}`, { method: "POST", body: { version } });
      onChanged(kind === "save" ? "Draft saved." : kind === "publish" ? "Theme published." : "Draft discarded.");
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2 className="panel-title">Theme: {theme.name}</h2>
        <span className="muted" style={{ fontSize: 13 }}>Used by {theme.classes} {theme.classes === 1 ? "class" : "classes"}</span>
      </div>
      <form onSubmit={(e) => { e.preventDefault(); run("save"); }} style={{ display: "grid", gap: 16, padding: 16 }}>
        {msg && (
          <p className="notice notice-error" role="alert" style={{ margin: 0 }}>
            {msg.text}{" "}
            {msg.text === STALE && <button type="button" className="btn btn-sm" onClick={() => onChanged()}>Reload</button>}
          </p>
        )}
        <SceneEditor draft={draft} set={set}/>
        <label className="field">
          <span>Name</span>
          <input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        </label>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
          {COLOURS.map(([key, label]) => (
            <label key={key} className="field">
              <span>{label}</span>
              <input type="color" value={draft.colors[key]} onChange={(e) => set({ colors: { ...draft.colors, [key]: e.target.value } })} style={{ width: 64, height: 36 }} />
            </label>
          ))}
        </div>
        {lowContrast && <p className="notice notice-error" role="status" style={{ margin: 0 }}>Text on tiles may be hard to read</p>}
        <div className="form-grid">
          <label className="field">
            <span>Logo image URL</span>
            <input className="input mono" value={draft.logoUrl ?? ""} maxLength={500} onChange={(e) => set({ logoUrl: url(e.target.value) })} placeholder="https://" />
          </label>
          <label className="field">
            <span>TV home image URL</span>
            <input className="input mono" value={draft.backgroundImageUrl ?? ""} maxLength={500} onChange={(e) => set({ backgroundImageUrl: url(e.target.value) })} placeholder="https://" />
          </label>
          <label className="field">
            <span>TV home video</span>
            <select className="select" value={draft.backgroundVideoId ?? ""} onChange={(e) => set({ backgroundVideoId: e.target.value || null })}>
              <option value="">None</option>
              {draft.backgroundVideoId && !videos.some((v) => v.id === draft.backgroundVideoId) && <option value={draft.backgroundVideoId}>(removed video)</option>}
              {videos.map((v) => <option key={v.id} value={v.id}>{v.title}</option>)}
            </select>
            <small className="muted">Guests can play the film full screen. It loops silently and falls back to the image if playback fails.</small>
          </label>
          <label className="field">
            <span>Font</span>
            <select className="select" value={draft.font} onChange={(e) => set({ font: e.target.value as ThemeJson["font"] })}>
              <option value="classic">Classic</option>
              <option value="modern">Modern</option>
              <option value="rounded">Rounded</option>
            </select>
          </label>
          <label className="field">
            <span>Tile style</span>
            <select className="select" value={draft.tileStyle} onChange={(e) => set({ tileStyle: e.target.value as ThemeJson["tileStyle"] })}>
              <option value="rounded">Rounded</option>
              <option value="square">Square</option>
              <option value="pill">Pill</option>
            </select>
          </label>
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          {theme.hasDraft && <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => run("discard")}>Discard draft</button>}
          <button type="submit" className="btn btn-sm" disabled={busy || !dirty}>Save draft</button>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy || (!dirty && !theme.hasDraft && !!theme.published)} onClick={() => run("publish")}>Publish</button>
        </div>
      </form>
    </section>
  );
}

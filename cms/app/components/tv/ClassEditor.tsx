"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import TileCard from "./TileCard";
import type { Library } from "../media/types";
import TvPreview from "./TvPreview";
import { STALE, UNSAVED, TILE_TYPES, TV_LANGUAGES, TYPE_LABEL, move, type ClassJson, type ClassOut, type ContentLists, type PickItem, type PreviewHome, type ThemeOut, type Tile, type TileType } from "./types";

type Row = { id: string; isActive?: boolean; name?: string; title?: string };
const pick = (rows: Row[]): PickItem[] => rows.map((r) => ({ id: r.id, name: r.name ?? r.title ?? r.id, hidden: r.isActive === false }));
const EMPTY: ContentLists = { menus: [], services: [], events: [], page: [], gallery: [], videos: [], music: [], documents: [] };
const DEFAULT_ICON: Partial<Record<TileType, string>> = { iptv: "tv", "guest-services": "concierge", films: "videos", phone: "phone" };
const newId = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const languages = new Intl.DisplayNames(["en"], { type: "language" });
const SWITCHES = [["showWelcome", "Welcome line"], ["showClock", "Clock"], ["showWeather", "Weather"], ["showAnnouncements", "Announcements banner"]] as const;

/** Edits one class's draft: theme, switches and tiles, with a live preview. The panel remounts it (keyed by version) after every change. */
export default function ClassEditor({ token, cls, themes, onChanged, onDirty }: { token: string; cls: ClassOut; themes: ThemeOut[]; onChanged: (note?: string) => void; onDirty: (dirty: boolean) => void }) {
  const [name, setName] = useState(cls.name);
  const [draft, setDraft] = useState<ClassJson>(cls.draft);
  const [ver, setVer] = useState(cls.version);
  const [content, setContent] = useState<ContentLists>(EMPTY);
  const [preview, setPreview] = useState<PreviewHome | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [addType, setAddType] = useState<TileType>("menus");
  const [addPage, setAddPage] = useState("");
  const [busy, setBusy] = useState(false);
  const [libFailed, setLibFailed] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const dragFrom = useRef<number | null>(null);

  useEffect(() => {
    const get = (path: string) => api<Row[]>(token, path).then(pick);
    Promise.all([get("/api/admin/menus"), get("/api/services"), get("/api/schedules"), get("/api/admin/pages"), get("/api/media")])
      .then(([menus, services, events, page, links]) => {
        setContent((c) => ({ ...c, menus, services, events, page, gallery: [...links, ...c.gallery.filter((g) => !links.some((l) => l.id === g.id))] }));
        setAddPage((p) => p || page[0]?.id || "");
      })
      .catch((e) => setMsg(`Could not load content to pick from: ${(e as Error).message}`));
    api<Library>(token, "/api/library").catch(() => null).then((lib) => {
      if (!lib) return setLibFailed(true);
      const up = (f: (i: Library["items"][number]) => boolean) => lib.items.filter(f).map((i) => ({ id: i.id, name: i.title, hidden: !i.isActive }));
      const pl = (k: "VIDEO" | "AUDIO") => lib.playlists.filter((p) => p.kind === k).map((p) => ({ id: p.id, name: p.name, hidden: false }));
      setContent((c) => ({
        ...c, videos: pl("VIDEO"), music: pl("AUDIO"), documents: up((i) => i.type === "PDF" && i.uploaded),
        gallery: [...c.gallery, ...up((i) => i.type === "IMAGE" && i.uploaded).filter((u) => !c.gallery.some((g) => g.id === u.id))],
      }));
    });
    api<PreviewHome>(token, `/api/tv/preview?class=${encodeURIComponent(cls.id)}`).then(setPreview).catch((e) => setPreviewError((e as Error).message));
  }, [token, cls.id]);

  const dirty = name !== cls.name || JSON.stringify(draft) !== JSON.stringify(cls.draft);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  const set = (p: Partial<ClassJson>) => setDraft((d) => ({ ...d, ...p }));
  const setTiles = (f: (t: Tile[]) => Tile[]) => setDraft((d) => ({ ...d, tiles: f(d.tiles) }));

  function addTile() {
    const page = addType === "page" ? content.page.find((p) => p.id === addPage) : undefined;
    if (addType === "page" && !page) return;
    const tile: Tile = {
      id: newId(), type: addType, icon: DEFAULT_ICON[addType] ?? addType,
      label: (page ? page.name : TYPE_LABEL[addType]).slice(0, 24),
      items: page ? [page.id] : "all",
      ...(addType === "wifi" && { wifi: { networkName: "" } }),
    };
    setTiles((t) => [...t, tile]);
  }

  async function run(kind: "save" | "publish" | "discard" | "default") {
    if (kind === "default" && dirty && !confirm(UNSAVED)) return;
    if (kind === "discard" && !confirm(`Discard the draft changes to "${cls.name}"?`)) return;
    setBusy(true);
    setMsg(null);
    try {
      let version = ver;
      if ((kind === "save" || kind === "publish") && dirty) {
        version = (await api<ClassOut>(token, `/api/tv/classes/${cls.id}`, { method: "PUT", body: { version, name: name.trim(), draft } })).version;
        setVer(version); // a failed publish after this save retries with the new version
      }
      if (kind === "publish") {
        const r = await api<{ removed: string[] }>(token, `/api/tv/classes/${cls.id}/publish`, { method: "POST", body: { version } });
        return onChanged(r.removed.length ? `Published. ${r.removed.length} picked items no longer exist and were left out.` : "Published.");
      }
      if (kind === "discard") await api(token, `/api/tv/classes/${cls.id}/discard`, { method: "POST", body: { version } });
      if (kind === "default") await api(token, `/api/tv/classes/${cls.id}/default`, { method: "PUT" });
      onChanged(kind === "save" ? "Draft saved." : kind === "discard" ? "Draft discarded." : `${cls.name} is now the default class.`);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const warningsFor = (t: Tile) => cls.warnings.filter((w) => w.includes(`"${t.label}"`));

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Class: {cls.name}</h2>
          <span className="muted" style={{ fontSize: 13 }}>{cls.rooms} {cls.rooms === 1 ? "room" : "rooms"}{cls.isDefault ? ", Default" : ""}{cls.hasDraft ? ", Unpublished changes" : ""}</span>
        </div>
        <form onSubmit={(e) => { e.preventDefault(); run("save"); }} style={{ display: "grid", gap: 16, padding: 16 }}>
          {libFailed && <p className="notice notice-error" role="status" style={{ margin: 0 }}>Couldn't load the media library. Videos, Music and Documents can't be picked right now.</p>}
          {msg && (
            <p className="notice notice-error" role="alert" style={{ margin: 0 }}>
              {msg}{" "}
              {msg === STALE && <button type="button" className="btn btn-sm" onClick={() => onChanged()}>Reload</button>}
            </p>
          )}
          <div className="form-grid">
            <label className="field">
              <span>Name</span>
              <input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="field">
              <span>Theme</span>
              <select className="select" value={draft.themeId} onChange={(e) => set({ themeId: e.target.value })}>
                {!themes.some((t) => t.id === draft.themeId) && <option value={draft.themeId}>(missing theme)</option>}
                {themes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </label>
          </div>
          <div style={{ display: "flex", gap: 20, flexWrap: "wrap" }}>
            {SWITCHES.map(([key, label]) => (
              <label key={key} className="toggle">
                <input type="checkbox" role="switch" checked={draft[key]} onChange={(e) => set({ [key]: e.target.checked })} />
                <span>{label}</span>
              </label>
            ))}
          </div>
          <label className="field">
            <span>Live TV playback</span>
            <select className="select" value={draft.liveTv ?? "off"} onChange={(e) => set({ liveTv: e.target.value as ClassJson["liveTv"] })}>
              <option value="lg-native">LG Pro:Centric player</option>
              <option value="appliance-hls">Stream from the appliance (Samsung, Android TV)</option>
              <option value="off">Off</option>
            </select>
          </label>
          <label className="field">
            <span>Language of the menus</span>
            <select className="select" value={draft.language ?? "en"} onChange={(e) => set({ language: e.target.value })}>
              {TV_LANGUAGES.map((l) => <option key={l} value={l}>{languages.of(l)}</option>)}
            </select>
            <small className="muted">A guest whose booking has another language sees that one, and anyone can change it on the TV. Your own texts stay as you wrote them.</small>
          </label>

          <h3 style={{ margin: 0, fontSize: 15 }}>Tiles ({draft.tiles.length} of 12)</h3>
          {draft.tiles.length === 0 && <p className="muted" style={{ margin: 0 }}>No tiles yet. Add one below.</p>}
          <ol style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: 10 }}>
            {draft.tiles.map((t, i) => (
              <li
                key={t.id}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  const from = dragFrom.current;
                  dragFrom.current = null;
                  if (from === null || from === i) return;
                  setTiles((list) => { const next = [...list]; const [m] = next.splice(from, 1); next.splice(i, 0, m); return next; });
                }}
              >
                {/* Up/Down in the card are the keyboard alternative. */}
                <div draggable aria-hidden="true" onDragStart={() => { dragFrom.current = i; }} className="muted" style={{ cursor: "grab", fontSize: 12, padding: "2px 4px", userSelect: "none" }}>⋮⋮ Drag to reorder</div>
                <TileCard
                  tile={t} index={i} count={draft.tiles.length} content={content} warnings={warningsFor(t)}
                  onChange={(nt) => setTiles((list) => list.map((x) => (x.id === t.id ? nt : x)))}
                  onMove={(d) => setTiles((list) => move(list, i, d))}
                  onRemove={() => setTiles((list) => list.filter((x) => x.id !== t.id))}
                />
              </li>
            ))}
          </ol>
          <div style={{ display: "flex", gap: 8, alignItems: "end", flexWrap: "wrap" }}>
            <label className="field">
              <span>Add tile</span>
              <select className="select" value={addType} onChange={(e) => setAddType(e.target.value as TileType)}>
                {TILE_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
              </select>
            </label>
            {addType === "page" && (
              <label className="field">
                <span>Which page</span>
                <select className="select" value={addPage} onChange={(e) => setAddPage(e.target.value)}>
                  {content.page.length === 0 && <option value="">No pages yet</option>}
                  {content.page.map((p) => <option key={p.id} value={p.id}>{p.name}{p.hidden ? " (hidden)" : ""}</option>)}
                </select>
              </label>
            )}
            <button type="button" className="btn btn-sm" disabled={draft.tiles.length >= 12 || (addType === "page" && !addPage)} onClick={addTile}>Add tile</button>
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
            {!cls.isDefault && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => run("default")}>Make default</button>}
            {cls.hasDraft && <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => run("discard")}>Discard draft</button>}
            <button type="submit" className="btn btn-sm" disabled={busy || !dirty}>Save draft</button>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy || (!dirty && !cls.hasDraft && !!cls.published)} onClick={() => run("publish")}>Publish to {cls.rooms} {cls.rooms === 1 ? "room" : "rooms"}</button>
          </div>
          {dirty && <p className="muted" style={{ margin: 0, fontSize: 13, textAlign: "right" }}>Publishing saves your changes first.</p>}
        </form>
      </section>

      <section className="panel">
        <div className="panel-head"><h2 className="panel-title">Preview of the saved draft</h2></div>
        <div style={{ padding: 16 }}><TvPreview home={preview} error={previewError} /></div>
      </section>
    </div>
  );
}

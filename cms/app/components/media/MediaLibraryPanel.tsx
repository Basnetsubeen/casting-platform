"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { move } from "../tv/types";
import { uploadFile } from "./upload";
import type { Library, MediaItem, OpenUpload, Playlist } from "./types";

const FILTERS = [
  { id: "all", label: "All" },
  { id: "VIDEO", label: "Videos" },
  { id: "AUDIO", label: "Music" },
  { id: "IMAGE", label: "Images" },
  { id: "PDF", label: "Documents" },
] as const;
const KIND: Record<MediaItem["type"], string> = { VIDEO: "Video", AUDIO: "Music", IMAGE: "Image", PDF: "Document" };
const ACCEPT = "video/mp4,audio/mpeg,audio/aac,audio/mp4,image/jpeg,image/png,image/webp,application/pdf,.mp4,.m4a,.mp3,.aac,.jpg,.jpeg,.png,.webp,.pdf";

function size(n: number | null) {
  if (n === null) return "";
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

type Msg = { ok: boolean; text: string };
type Up = { key: string; name: string; sent: number; total: number };

export default function MediaLibraryPanel({ token }: { token: string }) {
  const [lib, setLib] = useState<Library | null>(null);
  const [open, setOpen] = useState<OpenUpload[]>([]);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("all");
  const [q, setQ] = useState("");
  const [ups, setUps] = useState<Up[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const resumeFor = useRef<OpenUpload | null>(null);
  const resumeInput = useRef<HTMLInputElement>(null);

  const say = (text: string, ok = false) => setMsgs((m) => [...m, { ok, text }]);
  const fail = (e: unknown) => say((e as Error).message);
  const refresh = useCallback(async () => {
    try {
      const [l, o] = await Promise.all([api<Library>(token, "/api/library"), api<OpenUpload[]>(token, "/api/library/uploads")]);
      setLib(l);
      setOpen(o);
    } catch (e) { fail(e); }
  }, [token]);
  useEffect(() => { refresh(); }, [refresh]);

  async function run(file: File, resumeId?: string) {
    const key = `${file.name}-${Date.now()}-${Math.random()}`;
    setUps((u) => [...u, { key, name: file.name, sent: 0, total: file.size }]);
    try {
      const r = await uploadFile(token, file, {
        resumeId,
        onProgress: (sent, total) => setUps((u) => u.map((x) => (x.key === key ? { ...x, sent, total } : x))),
      });
      say(`${file.name} uploaded.`, true);
      r.warnings.forEach((w) => say(`${file.name}: ${w}`, true));
    } catch (e) {
      say(`${file.name}: ${(e as Error).message}`);
    } finally {
      setUps((u) => u.filter((x) => x.key !== key));
      refresh();
    }
  }

  const pick = (files: FileList | null) => { if (files) Array.from(files).forEach((f) => run(f)); };

  function resume(files: FileList | null) {
    const f = files?.[0], o = resumeFor.current;
    if (!f || !o) return;
    if (f.name !== o.name || f.size !== o.size) return say("Pick the same file to resume");
    run(f, o.id);
  }

  async function cancelUpload(o: OpenUpload) {
    if (!confirm(`Cancel the upload of ${o.name}?`)) return;
    try { await api(token, `/api/library/uploads/${o.id}`, { method: "DELETE" }); } catch (e) { fail(e); }
    refresh();
  }

  async function del(path: string, what: string) {
    if (!confirm(`Delete ${what}? This can't be undone.`)) return;
    try {
      await api(token, path, { method: "DELETE" });
      say(`${what} deleted.`, true);
    } catch (e) {
      // The server's message says where it is used; the usedBy lines are in it.
      fail(e);
    }
    refresh();
  }

  const items = (lib?.items ?? []).filter((i) => i.uploaded);
  const shown = items.filter((i) => (filter === "all" || i.type === filter) && i.title.toLowerCase().includes(q.trim().toLowerCase()));

  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Media library</h2>
      <p style={{ color: "var(--muted)" }}>
        {lib ? `Used ${size(lib.storage.usedBytes)} · Free ${size(lib.storage.freeBytes)}` : "Loading…"}
      </p>
      <div aria-live="polite">
        {msgs.map((m, i) => (
          <div key={i} className={`notice ${m.ok ? "notice-ok" : "notice-error"}`} role={m.ok ? "status" : "alert"}>{m.text}</div>
        ))}
        {msgs.length > 0 && <button type="button" className="btn btn-sm" onClick={() => setMsgs([])}>Dismiss messages</button>}
      </div>

      <div className="field">
        <label htmlFor="media-upload">Upload files</label>
        <input id="media-upload" className="input" type="file" multiple accept={ACCEPT} onChange={(e) => { pick(e.target.files); e.target.value = ""; }} />
      </div>
      {ups.map((u) => (
        <div key={u.key} className="field">
          <label htmlFor={`p-${u.key}`}>{u.name}</label>
          <progress id={`p-${u.key}`} aria-label={`Uploading ${u.name}`} value={u.sent} max={u.total} />
        </div>
      ))}

      {open.length > 0 && (
        <section className="panel" style={{ padding: 16, margin: "16px 0" }} aria-label="Unfinished uploads">
          <h3 style={{ marginTop: 0 }}>Unfinished uploads</h3>
          <input ref={resumeInput} type="file" accept={ACCEPT} hidden aria-label="Pick the same file to resume" onChange={(e) => { resume(e.target.files); e.target.value = ""; }} />
          {open.map((o) => (
            <div key={o.id} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span>{o.name} ({size(o.received)} of {size(o.size)})</span>
              <button type="button" className="btn btn-sm" aria-label={`Resume ${o.name}`} onClick={() => { resumeFor.current = o; resumeInput.current?.click(); }}>Resume</button>
              <button type="button" className="btn btn-sm btn-danger" aria-label={`Cancel upload of ${o.name}`} onClick={() => cancelUpload(o)}>Cancel</button>
            </div>
          ))}
        </section>
      )}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "16px 0" }} role="group" aria-label="Filter by kind">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" className={`btn btn-sm${filter === f.id ? " btn-primary" : ""}`} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</button>
        ))}
        <input className="input" type="search" aria-label="Search by title" placeholder="Search by title" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 240 }} />
      </div>

      {lib && shown.length === 0 && <p className="empty">No files yet.</p>}
      {shown.map((it) => (
        <div key={it.id} className="panel" style={{ padding: 12, marginBottom: 8 }}>
          <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
            <strong>{it.title}</strong>
            <span>{KIND[it.type]}</span>
            <span>{size(it.bytes)}</span>
            <button type="button" className="btn btn-sm" aria-expanded={editing === it.id} onClick={() => setEditing(editing === it.id ? null : it.id)}>Edit</button>
            <button type="button" className="btn btn-sm btn-danger" aria-label={`Delete ${it.title}`} onClick={() => del(`/api/library/items/${it.id}`, it.title)}>Delete</button>
          </div>
          {editing === it.id && (
            <EditForm key={it.id} token={token} item={it} images={items.filter((i) => i.type === "IMAGE")}
              onDone={(m) => { setEditing(null); if (m) say(m, true); refresh(); }} onError={fail} />
          )}
        </div>
      ))}

      {lib && <Playlists token={token} lib={lib} onChanged={refresh} say={say} fail={fail} del={del} />}
    </div>
  );
}

function EditForm({ token, item, images, onDone, onError }: { token: string; item: MediaItem; images: MediaItem[]; onDone: (m?: string) => void; onError: (e: unknown) => void }) {
  const [title, setTitle] = useState(item.title);
  const [description, setDescription] = useState(item.description);
  const [posterId, setPosterId] = useState(item.posterId ?? "");
  async function save() {
    try {
      await api(token, `/api/library/items/${item.id}`, {
        method: "PATCH",
        body: { title, description, ...(item.type === "VIDEO" ? { posterId: posterId || null } : {}) },
      });
      onDone("Saved.");
    } catch (e) { onError(e); }
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); save(); }} style={{ marginTop: 12 }}>
      <div className="field"><label htmlFor={`t-${item.id}`}>Title</label><input id={`t-${item.id}`} className="input" value={title} onChange={(e) => setTitle(e.target.value)} /></div>
      <div className="field"><label htmlFor={`d-${item.id}`}>Description</label><input id={`d-${item.id}`} className="input" value={description} onChange={(e) => setDescription(e.target.value)} /></div>
      {item.type === "VIDEO" && (
        <div className="field">
          <label htmlFor={`po-${item.id}`}>Poster</label>
          <select id={`po-${item.id}`} className="select" value={posterId} onChange={(e) => setPosterId(e.target.value)}>
            <option value="">No poster</option>
            {images.map((i) => <option key={i.id} value={i.id}>{i.title}</option>)}
          </select>
        </div>
      )}
      <button type="submit" className="btn btn-sm btn-primary">Save</button>{" "}
      <button type="button" className="btn btn-sm" onClick={() => onDone()}>Close</button>
    </form>
  );
}

function Playlists({ token, lib, onChanged, say, fail, del }: {
  token: string; lib: Library; onChanged: () => void; say: (t: string, ok?: boolean) => void; fail: (e: unknown) => void; del: (path: string, what: string) => void;
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<Playlist["kind"]>("VIDEO");
  async function create() {
    try {
      await api(token, "/api/library/playlists", { method: "POST", body: { name, kind, itemIds: [] } });
      setName("");
      onChanged();
    } catch (e) { fail(e); }
  }
  return (
    <section style={{ marginTop: 32 }} aria-label="Playlists">
      <h3>Playlists</h3>
      <form onSubmit={(e) => { e.preventDefault(); create(); }} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input className="input" aria-label="New playlist name" placeholder="Playlist name" value={name} onChange={(e) => setName(e.target.value)} style={{ maxWidth: 240 }} />
        <select className="select" aria-label="Playlist kind" value={kind} onChange={(e) => setKind(e.target.value as Playlist["kind"])}>
          <option value="VIDEO">Videos</option>
          <option value="AUDIO">Music</option>
        </select>
        <button type="submit" className="btn btn-sm btn-primary" disabled={!name.trim()}>Create playlist</button>
      </form>
      {lib.playlists.length === 0 && <p className="empty">No playlists yet.</p>}
      {lib.playlists.map((p) => <PlaylistCard key={p.id} token={token} p={p} lib={lib} onChanged={onChanged} say={say} fail={fail} del={del} />)}
    </section>
  );
}

function PlaylistCard({ token, p, lib, onChanged, say, fail, del }: {
  token: string; p: Playlist; lib: Library; onChanged: () => void; say: (t: string, ok?: boolean) => void; fail: (e: unknown) => void; del: (path: string, what: string) => void;
}) {
  const [name, setName] = useState(p.name);
  const [ids, setIds] = useState(p.itemIds);
  const byId = new Map(lib.items.map((i) => [i.id, i]));
  const want = p.kind === "VIDEO" ? "VIDEO" : "AUDIO";
  const choices = lib.items.filter((i) => i.uploaded && i.type === want && !ids.includes(i.id));
  async function save() {
    try {
      await api(token, `/api/library/playlists/${p.id}`, { method: "PUT", body: { name, itemIds: ids } });
      say(`${name} saved.`, true);
      onChanged();
    } catch (e) { fail(e); }
  }
  return (
    <div className="panel" style={{ padding: 12, marginTop: 12 }}>
      <div className="field">
        <label htmlFor={`pn-${p.id}`}>{p.kind === "VIDEO" ? "Video" : "Music"} playlist name</label>
        <input id={`pn-${p.id}`} className="input" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <ol>
        {ids.map((id, i) => {
          const t = byId.get(id)?.title ?? "Missing file";
          return (
            <li key={id}>
              {t}{" "}
              <button type="button" className="btn btn-sm" aria-label={`Move ${t} up`} disabled={i === 0} onClick={() => setIds((l) => move(l, i, -1))}>Up</button>{" "}
              <button type="button" className="btn btn-sm" aria-label={`Move ${t} down`} disabled={i === ids.length - 1} onClick={() => setIds((l) => move(l, i, 1))}>Down</button>{" "}
              <button type="button" className="btn btn-sm" aria-label={`Remove ${t}`} onClick={() => setIds((l) => l.filter((x) => x !== id))}>Remove</button>
            </li>
          );
        })}
      </ol>
      <div className="field">
        <label htmlFor={`pa-${p.id}`}>Add {p.kind === "VIDEO" ? "a video" : "a song"}</label>
        <select id={`pa-${p.id}`} className="select" value="" onChange={(e) => e.target.value && setIds((l) => [...l, e.target.value])}>
          <option value="">{choices.length ? "Choose…" : "Nothing to add"}</option>
          {choices.map((i) => <option key={i.id} value={i.id}>{i.title}</option>)}
        </select>
      </div>
      <button type="button" className="btn btn-sm btn-primary" onClick={save}>Save</button>{" "}
      <button type="button" className="btn btn-sm btn-danger" aria-label={`Delete playlist ${p.name}`} onClick={() => del(`/api/library/playlists/${p.id}`, `playlist ${p.name}`)}>Delete</button>
    </div>
  );
}

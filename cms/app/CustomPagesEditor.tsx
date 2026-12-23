"use client";

import { useCallback, useState } from "react";
import { Panel, Table, Text } from "./components/gateway/kit";
import { tvAppOrigin } from "./lib/cms-config";
import { api } from "./lib/api";

export type CustomPageRow = {
  id: string;
  title: string;
  slug: string;
  content: string;
  backgroundColor?: string | null;
  textColor?: string | null;
  isActive?: boolean;
  sortOrder?: number;
};

type Props = {
  backendUrl: string;
  token: string;
  pages: CustomPageRow[];
  onRefresh: () => void;
};

// A colour field accepts only #rrggbb, so an older page saved with a theme colour starts from these.
const PAPER = "#ffffff", INK = "#232333", hex = (v: string | null | undefined, other: string) => (/^#[0-9a-f]{6}$/i.test(v ?? "") ? v! : other);

export default function CustomPagesEditor({
  token,
  pages,
  onRefresh,
}: Props) {
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [content, setContent] = useState("");
  const [bg, setBg] = useState(PAPER);
  const [fg, setFg] = useState(INK);
  const [editing, setEditing] = useState<CustomPageRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const resetForm = useCallback(() => {
    setTitle("");
    setSlug("");
    setContent("");
    setBg(PAPER);
    setFg(INK);
    setEditing(null);
  }, []);

  const startEdit = (p: CustomPageRow) => {
    setEditing(p);
    setTitle(p.title);
    setSlug(p.slug);
    setContent(p.content);
    setBg(hex(p.backgroundColor, PAPER));
    setFg(hex(p.textColor, INK));
  };

  const save = async () => {
    if (!title.trim() || !slug.trim()) {
      setMessage("Enter a title and a short name.");
      return;
    }
    const normalizedSlug = slug
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[^a-z0-9-]/g, "");
    if (!normalizedSlug) {
      setMessage("The short name needs letters or numbers.");
      return;
    }

    setBusy(true);
    setMessage(null);
    try {
      const body = {
        title: title.trim(),
        slug: normalizedSlug,
        content,
        backgroundColor: bg,
        textColor: fg,
        isActive: true,
        sortOrder: editing?.sortOrder ?? pages.length,
      };

      await api(token, editing ? `/api/pages/${editing.id}` : "/api/pages", { method: editing ? "PUT" : "POST", body });
      resetForm();
      onRefresh();
      setMessage("Saved.");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Save failed");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    if (!confirm("Delete this custom page?")) return;
    setBusy(true);
    try {
      await api(token, `/api/pages/${id}`, { method: "DELETE" });
      if (editing?.id === id) resetForm();
      onRefresh();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Could not delete.");
      onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const guestUrl = (s: string) =>
    `${tvAppOrigin}/?view=page&slug=${encodeURIComponent(s)}`;

  return <>
    <Panel title={editing ? "Edit “" + editing.title + "”" : "New page"} note="An extra screen for the TV, opened from a tile in a class.">
      <form className="cx-pad" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="form-grid">
          <Text label="Title" value={title} onChange={setTitle} placeholder="Pillow menu" />
          <Text label="Short name in the address" mono value={slug} onChange={setSlug} placeholder="pillow-menu" />
          <label className="field span-2"><span>Text</span><textarea className="input" rows={8} value={content} onChange={(e) => setContent(e.target.value)} /></label>
          <label className="field"><span>Background</span><input type="color" value={bg} onChange={(e) => setBg(e.target.value)} /></label>
          <label className="field"><span>Text colour</span><input type="color" value={fg} onChange={(e) => setFg(e.target.value)} /></label>
        </div>
        {message && <p className={"notice " + (message === "Saved." ? "notice-ok" : "notice-error")} role={message === "Saved." ? "status" : "alert"}>{message}</p>}
        <div className="cx-actions"><span className="cx-grow" />{editing && <button type="button" className="btn" onClick={resetForm}>Cancel</button>}<button className="btn btn-primary" disabled={busy}>{busy ? "Saving…" : editing ? "Save" : "Add page"}</button></div>
      </form>
    </Panel>
    <Panel title="Pages"><Table head={["Title", "Address", "Text", ""]} empty="No pages yet.">
      {pages.map((p) => <tr key={p.id} style={{ cursor: "default" }}><td><strong>{p.title}</strong></td><td><a href={guestUrl(p.slug)} target="_blank" rel="noreferrer">{p.slug}</a></td><td className="cx-clip">{p.content}</td>
        <td><div className="cx-buttons"><button type="button" className="btn btn-sm" aria-label={"Edit " + p.title} onClick={() => startEdit(p)}>Edit</button><button type="button" className="btn btn-sm btn-danger" aria-label={"Delete " + p.title} onClick={() => remove(p.id)}>Delete</button></div></td></tr>)}</Table></Panel>
  </>;
}

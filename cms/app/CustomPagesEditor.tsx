"use client";

import { useCallback, useState } from "react";
import { tvAppOrigin } from "./lib/cms-config";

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

const teal = "var(--accent)";

export default function CustomPagesEditor({
  backendUrl,
  token,
  pages,
  onRefresh,
}: Props) {
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [content, setContent] = useState("");
  const [bg, setBg] = useState("var(--surface)");
  const [fg, setFg] = useState("var(--ink)");
  const [editing, setEditing] = useState<CustomPageRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const resetForm = useCallback(() => {
    setTitle("");
    setSlug("");
    setContent("");
    setBg("var(--surface)");
    setFg("var(--ink)");
    setEditing(null);
  }, []);

  const startEdit = (p: CustomPageRow) => {
    setEditing(p);
    setTitle(p.title);
    setSlug(p.slug);
    setContent(p.content);
    setBg(p.backgroundColor || "var(--surface)");
    setFg(p.textColor || "var(--ink)");
  };

  const save = async () => {
    if (!title.trim() || !slug.trim()) {
      setMessage("Title and URL slug are required.");
      return;
    }
    const normalizedSlug = slug
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[^a-z0-9-]/g, "");
    if (!normalizedSlug) {
      setMessage("Slug must contain letters or numbers.");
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

      const url = editing
        ? `${backendUrl}/api/pages/${editing.id}`
        : `${backendUrl}/api/pages`;
      const res = await fetch(url, {
        method: editing ? "PUT" : "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(await res.text());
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
      const res = await fetch(`${backendUrl}/api/pages/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error("Delete failed");
      if (editing?.id === id) resetForm();
      onRefresh();
    } catch {
      setMessage("Could not delete.");
    } finally {
      setBusy(false);
    }
  };

  const guestUrl = (s: string) =>
    `${tvAppOrigin}/?view=page&slug=${encodeURIComponent(s)}`;

  return (
    <div>
      <p style={{ color: "var(--muted)", maxWidth: "720px", lineHeight: 1.6 }}>
        <strong>Custom pages</strong> are extra TV-friendly screens with a URL slug (e.g.{" "}
        <code>pillow-menu</code>). They are <strong>not</strong> the main casting landing — edit the
        hero, pairing instructions, and colors under{" "}
        <strong>Guest content → Landing and TV shell</strong>.
      </p>

      <div
        style={{
          marginTop: "20px",
          padding: "20px",
          background: "white",
          borderRadius: "8px",
          boxShadow: "0 1px 3px rgba(0,0,0,0.06)",
          maxWidth: "640px",
        }}
      >
        <h3 style={{ marginTop: 0 }}>
          {editing ? "Edit page" : "New custom page"}
        </h3>
        <div style={{ display: "grid", gap: "12px" }}>
          <div>
            <label style={{ fontSize: "12px", fontWeight: 600, color: "var(--muted)" }}>Title</label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              style={{
                width: "100%",
                padding: "10px",
                marginTop: "4px",
                borderRadius: "6px",
                border: "1px solid var(--line)",
                boxSizing: "border-box",
              }}
              placeholder="Pillow menu"
            />
          </div>
          <div>
            <label style={{ fontSize: "12px", fontWeight: 600, color: "var(--muted)" }}>
              URL slug (guest URL uses this)
            </label>
            <input
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              style={{
                width: "100%",
                padding: "10px",
                marginTop: "4px",
                borderRadius: "6px",
                border: "1px solid var(--line)",
                boxSizing: "border-box",
              }}
              placeholder="pillow-menu"
            />
          </div>
          <div>
            <label style={{ fontSize: "12px", fontWeight: 600, color: "var(--muted)" }}>Body text</label>
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              rows={8}
              style={{
                width: "100%",
                padding: "10px",
                marginTop: "4px",
                borderRadius: "6px",
                border: "1px solid var(--line)",
                fontFamily: "inherit",
                boxSizing: "border-box",
              }}
              placeholder="Welcome to our pillow menu…"
            />
          </div>
          <div style={{ display: "flex", gap: "16px", flexWrap: "wrap" }}>
            <div>
              <label style={{ fontSize: "12px", fontWeight: 600, color: "var(--muted)" }}>
                Background
              </label>
              <input
                type="color"
                value={bg}
                onChange={(e) => setBg(e.target.value)}
                style={{ display: "block", marginTop: "6px", width: "120px", height: "36px" }}
              />
            </div>
            <div>
              <label style={{ fontSize: "12px", fontWeight: 600, color: "var(--muted)" }}>Text</label>
              <input
                type="color"
                value={fg}
                onChange={(e) => setFg(e.target.value)}
                style={{ display: "block", marginTop: "6px", width: "120px", height: "36px" }}
              />
            </div>
          </div>
          <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
            <button
              type="button"
              disabled={busy}
              onClick={save}
              style={{
                padding: "10px 20px",
                background: teal,
                color: "white",
                border: "none",
                borderRadius: "6px",
                cursor: busy ? "wait" : "pointer",
                fontWeight: 600,
              }}
            >
              {busy ? "Saving…" : editing ? "Update" : "Create"}
            </button>
            {editing && (
              <button
                type="button"
                onClick={resetForm}
                style={{
                  padding: "10px 20px",
                  background: "var(--line)",
                  border: "none",
                  borderRadius: "6px",
                  cursor: "pointer",
                }}
              >
                Cancel edit
              </button>
            )}
          </div>
          {message && (
            <p style={{ margin: 0, fontSize: "14px", color: "var(--muted)" }}>{message}</p>
          )}
        </div>
      </div>

      <h3 style={{ marginTop: "28px" }}>Published pages</h3>
      <div style={{ display: "grid", gap: "12px", marginTop: "12px" }}>
        {pages.length === 0 ? (
          <p style={{ color: "var(--muted)" }}>No custom pages yet — create one above.</p>
        ) : (
          pages.map((p) => (
            <div
              key={p.id}
              style={{
                background: p.backgroundColor || "white",
                color: p.textColor || "var(--ink)",
                padding: "16px",
                borderRadius: "8px",
                border: "1px solid var(--line)",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", gap: "12px", flexWrap: "wrap" }}>
                <div>
                  <strong>{p.title}</strong>
                  <div style={{ fontSize: "13px", opacity: 0.85, marginTop: "4px" }}>
                    Slug: <code>{p.slug}</code>
                  </div>
                  <div style={{ fontSize: "12px", marginTop: "8px", opacity: 0.9 }}>
                    Guest preview:{" "}
                    <a href={guestUrl(p.slug)} style={{ color: "inherit", wordBreak: "break-all" }}>
                      {guestUrl(p.slug)}
                    </a>
                  </div>
                </div>
                <div style={{ display: "flex", gap: "8px" }}>
                  <button
                    type="button"
                    onClick={() => startEdit(p)}
                    style={{
                      padding: "6px 12px",
                      background: teal,
                      color: "white",
                      border: "none",
                      borderRadius: "6px",
                      cursor: "pointer",
                      fontSize: "13px",
                    }}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => remove(p.id)}
                    style={{
                      padding: "6px 12px",
                      background: "var(--danger-soft)",
                      border: "none",
                      borderRadius: "6px",
                      cursor: "pointer",
                      fontSize: "13px",
                    }}
                  >
                    Delete
                  </button>
                </div>
              </div>
              <p
                style={{
                  margin: "12px 0 0",
                  fontSize: "14px",
                  whiteSpace: "pre-wrap",
                  maxHeight: "120px",
                  overflow: "hidden",
                }}
              >
                {p.content}
              </p>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

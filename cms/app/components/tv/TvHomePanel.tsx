"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api } from "../../lib/api";
import ClassEditor from "./ClassEditor";
import ThemeEditor from "./ThemeEditor";
import { UNSAVED, badge, type ClassJson, type ClassOut, type ThemeJson, type ThemeOut } from "./types";

type Sel = { kind: "class" | "theme"; id: string } | null;

const NEW_THEME: ThemeJson = {
  colors: { primary: "#8a6a2f", secondary: "#23262b", tertiary: "#cccc00", quaternary: "#00cc00", text: "#ffffff" },
  font: "modern",
  tileStyle: "rounded",
};
const newClass = (themeId: string): ClassJson => ({ themeId, showWelcome: true, showClock: true, showWeather: true, showAnnouncements: true, liveTv: "off", tiles: [] });
const freeName = (base: string, taken: string[]) => {
  let n = base;
  for (let i = 2; taken.includes(n); i++) n = `${base} ${i}`;
  return n;
};

/** Content → TV home: classes and themes on the left, the selected one's editor on the right. */
export default function TvHomePanel({ token, onDirty }: { token: string; onDirty?: (dirty: boolean) => void }) {
  const [classes, setClasses] = useState<ClassOut[]>([]);
  const [themes, setThemes] = useState<ThemeOut[]>([]);
  const [sel, setSel] = useState<Sel>(null);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  // Every way out of the open editor (other row, New, Duplicate, closing the tab) asks first.
  useEffect(() => { onDirty?.(dirty); return () => onDirty?.(false); }, [dirty, onDirty]);
  const leave = () => !dirty || confirm(UNSAVED);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async (note?: string) => {
    try {
      const [c, t] = await Promise.all([api<ClassOut[]>(token, "/api/tv/classes"), api<ThemeOut[]>(token, "/api/tv/themes")]);
      setClasses(c);
      setThemes(t);
      setSel((s) => s ?? (c[0] ? { kind: "class", id: c[0].id } : null));
      setMsg(note ? { ok: true, text: note } : null);
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  }, [token]);

  useEffect(() => { load(); }, [load]);

  async function act(run: () => Promise<Sel | void>) {
    setBusy(true);
    setMsg(null);
    try {
      const next = await run();
      if (next !== undefined) setSel(next);
      await load();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const create = (kind: "class" | "theme") => leave() && act(async () => {
    if (kind === "theme") {
      const t = await api<ThemeOut>(token, "/api/tv/themes", { method: "POST", body: { name: freeName("New theme", themes.map((x) => x.name)), draft: NEW_THEME } });
      return { kind, id: t.id };
    }
    if (!themes[0]) throw new Error("Create a theme first");
    const c = await api<ClassOut>(token, "/api/tv/classes", { method: "POST", body: { name: freeName("New class", classes.map((x) => x.name)), draft: newClass(themes[0].id) } });
    return { kind, id: c.id };
  });
  const duplicate = (kind: "class" | "theme", id: string) => leave() && act(async () => {
    const r = await api<{ id: string }>(token, `/api/tv/${kind === "class" ? "classes" : "themes"}/${id}/duplicate`, { method: "POST" });
    return { kind, id: r.id };
  });
  const remove = (kind: "class" | "theme", id: string, name: string) => {
    if (!confirm(`Delete the ${kind} "${name}"?`)) return;
    act(async () => {
      await api(token, `/api/tv/${kind === "class" ? "classes" : "themes"}/${id}`, { method: "DELETE" });
      return sel?.id === id ? null : undefined;
    });
  };

  const selClass = sel?.kind === "class" ? classes.find((c) => c.id === sel.id) : undefined;
  const selTheme = sel?.kind === "theme" ? themes.find((t) => t.id === sel.id) : undefined;

  const list = <R extends { id: string; name: string; hasDraft: boolean }>(kind: "class" | "theme", title: string, rows: R[], extra: (r: R) => ReactNode) => (
    <section className="panel">
      <div className="panel-head">
        <h2 className="panel-title">{title}</h2>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => create(kind)}>New</button>
      </div>
      <ul style={{ listStyle: "none", margin: 0, padding: 8, display: "grid", gap: 4 }}>
        {rows.map((r) => {
          const active = sel?.kind === kind && sel.id === r.id;
          return (
            <li key={r.id} style={{ borderRadius: 8, padding: 8, background: active ? "var(--canvas)" : undefined, display: "grid", gap: 6 }}>
              <button type="button" aria-pressed={active} onClick={() => { if (!active && leave()) setSel({ kind, id: r.id }); }} style={{ all: "unset", cursor: "pointer", display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", fontWeight: active ? 600 : 500 }}>
                {r.name} {extra(r)} {r.hasDraft && <span style={badge}>Draft</span>}
              </button>
              <div style={{ display: "flex", gap: 6 }}>
                <button type="button" className="btn btn-sm" disabled={busy} aria-label={`Duplicate ${r.name}`} onClick={() => duplicate(kind, r.id)}>Duplicate</button>
                <button type="button" className="btn btn-sm btn-danger" disabled={busy} aria-label={`Delete ${r.name}`} onClick={() => remove(kind, r.id, r.name)}>Delete</button>
              </div>
            </li>
          );
        })}
        {rows.length === 0 && <li className="muted" style={{ padding: 8, fontSize: 13 }}>None yet.</li>}
      </ul>
    </section>
  );

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="op-hero">
        <span className="op-kicker">Guest experience</span><h1>TV home</h1>
        <p>{classes.length} {classes.length === 1 ? "class" : "classes"} · {themes.length} {themes.length === 1 ? "theme" : "themes"} · Publish a class to update the TVs assigned to it.</p>
      </div>
      {msg && <p className={`notice ${msg.ok ? "notice-ok" : "notice-error"}`} role={msg.ok ? "status" : "alert"} style={{ margin: 0 }}>{msg.text}</p>}
      <div className="op-studio" style={{ display: "grid", gridTemplateColumns: "minmax(240px, 300px) minmax(0,1fr)", gap: 16, alignItems: "start" }}>
        <div style={{ display: "grid", gap: 16 }}>
          {list("class", "Classes", classes, (c) => (
            <>
              <span className="muted" style={{ fontSize: 12, fontWeight: 400 }}>{c.rooms} {c.rooms === 1 ? "room" : "rooms"}</span>
              {c.isDefault && <span style={badge}>Default</span>}
            </>
          ))}
          {list("theme", "Themes", themes, () => null)}
        </div>
        <div>
          {selClass && <ClassEditor key={`${selClass.id}:${selClass.version}`} token={token} cls={selClass} themes={themes} onChanged={load} onDirty={setDirty} />}
          {selTheme && <ThemeEditor key={`${selTheme.id}:${selTheme.version}`} token={token} theme={selTheme} onChanged={load} onDirty={setDirty} />}
          {!selClass && !selTheme && <div className="empty">Pick a class or theme to edit.</div>}
        </div>
      </div>
    </div>
  );
}

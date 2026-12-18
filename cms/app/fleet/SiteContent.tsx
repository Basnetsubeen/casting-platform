import { useState } from "react";
import { ICONS } from "../components/tv/types";
import type { SiteRight } from "../lib/permissions";
import { useRelay } from "./SiteWifi";

type Fields = Record<string, string | null>;
type Tv = {
  themes: { id: string; name: string; logoUrl: string | null; backgroundImageUrl: string | null; pending: boolean }[];
  classes: { id: string; name: string; pending: boolean; tiles: { id: string; label: string; icon: string }[] }[];
};

const CAST: [string, string, "text" | "long" | "image" | "color"][] = [
  ["hotelName", "Hotel name", "text"], ["subtitle", "Subtitle", "text"], ["welcomeTitle", "Welcome title", "text"],
  ["welcomeMessage", "Welcome message", "long"], ["logoUrl", "Logo image link", "image"], ["heroImageUrl", "Main image link", "image"],
  ["backgroundImageUrl", "Background image link", "image"], ["tvBackgroundImageUrl", "TV background image link", "image"],
  ["primaryColor", "Main colour", "color"], ["secondaryColor", "Second colour", "color"],
];
const PORTAL: typeof CAST = [
  ["hotelName", "Hotel name", "text"], ["headline", "Headline", "text"], ["welcomeText", "Welcome text", "long"],
  ["helpText", "Help text", "long"], ["brandColor", "Brand colour", "color"],
];

/** Edits only the listed fields and sends only the ones that changed. */
function PageForm({ fields, values, busy, onSave }: { fields: typeof CAST; values: Fields; busy: boolean; onSave: (changes: Fields) => void }) {
  return <form className="fl-editor" onSubmit={(e) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const changes: Fields = {};
    for (const [key, , kind] of fields) {
      const v = String(f.get(key) ?? "").trim();
      const next = v === "" && (kind === "image" || key === "welcomeMessage") ? null : v;
      if (next !== (values[key] ?? (kind === "image" ? null : ""))) changes[key] = next;
    }
    onSave(changes);
  }}>
    {fields.map(([key, label, kind]) => <label key={key}>{label}
      {kind === "long" ? <textarea name={key} rows={3} defaultValue={values[key] ?? ""} />
        : kind === "color" ? <input name={key} type="color" defaultValue={values[key] ?? "#000000"} />
        : <input name={key} defaultValue={values[key] ?? ""} placeholder={kind === "image" ? "https://…" : undefined} />}
    </label>)}
    <button className="fl-btn fl-primary" disabled={busy}>Save</button>
  </form>;
}

export function SiteContent({ token, hotel, rights }: { token: string; hotel: string; rights: SiteRight[] }) {
  const relay = useRelay(token, hotel);
  const [cast, setCast] = useState<Fields>();
  const [portal, setPortal] = useState<Fields>();
  const [tv, setTv] = useState<Tv>();
  const can = (r: SiteRight) => rights.includes(r);
  if (!can("site.content.cast") && !can("site.content.portal") && !can("site.content.tv")) return null;
  const busy = !!relay.busy;
  const load = async <T,>(label: string, request: object, set: (v: T) => void) => {
    const r = await relay.run(label, request);
    if (r?.state === "completed" && r.data) set(r.data as T);
  };
  const save = (label: string, action: string, set: (v: Fields) => void) => (changes: Fields) =>
    Object.keys(changes).length ? load(label, { action, changes }, set) : undefined;

  return <section className="fl-panel fs-access" aria-label="Screens and pages" aria-busy={busy}>
    <h2>Screens and pages</h2>
    <p className="fl-note">Changes go live at the hotel as soon as it confirms them.</p>
    <div className="fl-flex fs-row">
      {can("site.content.cast") && <button className="fl-btn" disabled={busy} onClick={() => load("cast", { action: "cast.get" }, setCast)}>Edit casting page</button>}
      {can("site.content.portal") && <button className="fl-btn" disabled={busy} onClick={() => load("portal", { action: "portal.get" }, setPortal)}>Edit guest Wi-Fi page</button>}
      {can("site.content.tv") && <button className="fl-btn" disabled={busy} onClick={() => load("tv", { action: "tv.get" }, setTv)}>Edit TV images and icons</button>}
      {busy && <span className="fl-note">Waiting for the hotel…</span>}
    </div>
    {relay.note && <p className={relay.note.ok ? "fl-note" : "fl-warning"} role="status">{relay.note.text}</p>}

    {cast && <><h3>Casting page</h3>
      <PageForm key={JSON.stringify(cast)} fields={CAST} values={cast} busy={busy} onSave={save("cast", "cast.save", setCast)} /></>}
    {portal && <><h3>Guest Wi-Fi page</h3>
      <PageForm key={JSON.stringify(portal)} fields={PORTAL} values={portal} busy={busy} onSave={save("portal", "portal.save", setPortal)} /></>}

    {tv && <>
      <h3>TV images</h3>
      {tv.themes.map((t) => <form key={t.id + JSON.stringify(t)} className="fl-editor" onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const link = (k: string) => String(f.get(k) ?? "").trim() || null;
        load("tv", { action: "tv.theme", theme: t.id, logoUrl: link("logo"), backgroundImageUrl: link("background") }, setTv);
      }}>
        <strong>{t.name}</strong>
        {t.pending && <p className="fl-warning">Head office has unpublished changes to this theme, so it can't be edited here yet.</p>}
        <label>Logo image link <input name="logo" defaultValue={t.logoUrl ?? ""} placeholder="https://…" /></label>
        <label>Background image link <input name="background" defaultValue={t.backgroundImageUrl ?? ""} placeholder="https://…" /></label>
        <button className="fl-btn fl-primary" disabled={busy || t.pending}>Save and publish</button>
      </form>)}
      <h3>TV icons</h3>
      {tv.classes.map((k) => <form key={k.id + JSON.stringify(k)} className="fl-editor" onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        load("tv", { action: "tv.icons", class: k.id, icons: Object.fromEntries(k.tiles.map((t) => [t.id, String(f.get(t.id))])) }, setTv);
      }}>
        <strong>{k.name}</strong>
        {k.pending && <p className="fl-warning">Head office has unpublished changes to this layout, so it can't be edited here yet.</p>}
        {k.tiles.map((t) => <label key={t.id}>{t.label}
          <select name={t.id} defaultValue={t.icon}>
            {!(ICONS as readonly string[]).includes(t.icon) && <option value={t.icon}>{t.icon}</option>}
            {ICONS.map((i) => <option key={i} value={i}>{i}</option>)}
          </select></label>)}
        <button className="fl-btn fl-primary" disabled={busy || k.pending || !k.tiles.length}>Save and publish</button>
      </form>)}
    </>}
  </section>;
}

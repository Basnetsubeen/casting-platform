import { useState } from "react";
import { ICONS } from "../components/tv/types";
import { prepareImage } from "../components/wifi/prepareImage";
import type { SiteRight } from "../lib/permissions";
import { useRelay } from "./SiteWifi";

type Fields = Record<string, string | null>;
type Tv = {
  themes: { id: string; name: string; logoUrl: string | null; backgroundImageUrl: string | null; pending: boolean }[];
  classes: { id: string; name: string; pending: boolean; tiles: { id: string; label: string; icon: string }[] }[];
};

const CAST: [string, string, "text" | "long" | "image" | "color" | "link"][] = [
  ["hotelName", "Hotel name", "text"], ["subtitle", "Subtitle", "text"], ["welcomeTitle", "Welcome title", "text"],
  ["welcomeMessage", "Welcome message", "long"], ["logoUrl", "Logo image link", "image"], ["heroImageUrl", "Main image link", "image"],
  ["backgroundImageUrl", "Background image link", "image"], ["tvBackgroundImageUrl", "TV background image link", "image"],
  ["primaryColor", "Main colour", "color"], ["secondaryColor", "Second colour", "color"],
  ["websiteUrl", "Hotel website, opened after TV pairing and Wi-Fi sign-in", "link"],
];
const PORTAL: typeof CAST = [
  ["hotelName", "Hotel name", "text"], ["headline", "Headline", "text"], ["welcomeText", "Welcome text", "long"],
  ["helpText", "Help text", "long"], ["brandColor", "Brand colour", "color"],
];

type Upload = (file: File, kind: "photo" | "logo") => Promise<string | undefined>;

/** Picks an image and, once the hotel has it, puts its link in the image field next to it. */
function UploadButton({ busy, kind, upload }: { busy: boolean; kind: "photo" | "logo"; upload: Upload }) {
  return <label className={"fl-btn" + (busy ? " fs-disabled" : "")}>Upload
    <input type="file" accept="image/png,image/jpeg,image/webp" hidden disabled={busy} onChange={async (e) => {
      const field = e.target.closest(".fs-image")?.querySelector<HTMLInputElement>("input:not([type=file])");
      const file = e.target.files?.[0];
      e.target.value = "";
      const url = file && (await upload(file, kind));
      if (url && field) field.value = url;
    }} /></label>;
}

function ImageField({ name, value, busy, kind, upload }: { name: string; value: string | null; busy: boolean; kind: "photo" | "logo"; upload: Upload }) {
  return <span className="fs-image">
    <input name={name} defaultValue={value ?? ""} placeholder="https://… or upload" />
    <UploadButton busy={busy} kind={kind} upload={upload} />
  </span>;
}

/** Edits only the listed fields and sends only the ones that changed. */
function PageForm({ fields, values, busy, onSave, upload }: { fields: typeof CAST; values: Fields; busy: boolean; onSave: (changes: Fields) => void; upload?: Upload }) {
  return <form className="fl-editor" onSubmit={(e) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const changes: Fields = {};
    for (const [key, , kind] of fields) {
      const v = String(f.get(key) ?? "").trim();
      const next = v === "" && (kind === "image" || kind === "link" || key === "welcomeMessage") ? null : v;
      if (next !== (values[key] ?? (kind === "image" || kind === "link" ? null : ""))) changes[key] = next;
    }
    onSave(changes);
  }}>
    {fields.map(([key, label, kind]) => <label key={key}>{label}
      {kind === "long" ? <textarea name={key} rows={3} defaultValue={values[key] ?? ""} />
        : kind === "color" ? <input name={key} type="color" defaultValue={values[key] ?? "#000000"} />
        : kind === "image" && upload ? <ImageField name={key} value={values[key]} busy={busy} kind={key === "logoUrl" ? "logo" : "photo"} upload={upload} />
        : <input name={key} defaultValue={values[key] ?? ""} placeholder={kind === "image" || kind === "link" ? "https://…" : undefined} />}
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
  const [imageError, setImageError] = useState<string>();
  const prepared = async (file: File, kind: "photo" | "logo") => {
    setImageError(undefined);
    try {
      return await prepareImage(file, kind, kind === "logo" ? 800 : 1920);
    } catch (e) {
      setImageError((e as Error).message);
    }
  };
  const upload: Upload = async (file, kind) => {
    const img = await prepared(file, kind);
    if (!img) return;
    const r = await relay.run("upload", { action: "media.upload", name: file.name.slice(0, 120) || "Image", mime: img.mime, dataBase64: img.dataBase64 });
    return r?.state === "completed" ? (r.data as { url: string }).url : undefined;
  };
  const portalImage = (slot: "logo" | "background") => async (file: File, kind: "photo" | "logo") => {
    const img = await prepared(file, kind);
    if (img) await load("portal", { action: "portal.image", slot, mime: img.mime, dataBase64: img.dataBase64 }, setPortal);
    return undefined;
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
    {imageError && <p className="fl-warning" role="alert">{imageError}</p>}

    {cast && <><h3>Casting page</h3>
      <PageForm key={JSON.stringify(cast)} fields={CAST} values={cast} busy={busy} onSave={save("cast", "cast.save", setCast)} upload={upload} /></>}
    {portal && <><h3>Guest Wi-Fi page</h3>
      <PageForm key={JSON.stringify(portal)} fields={PORTAL} values={portal} busy={busy} onSave={save("portal", "portal.save", setPortal)} />
      <div className="fl-flex fs-row">
        <span className="fs-image">Logo <UploadButton busy={busy} kind="logo" upload={portalImage("logo")} /></span>
        <span className="fs-image">Background photo <UploadButton busy={busy} kind="photo" upload={portalImage("background")} /></span>
      </div></>}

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
        <label>Logo <ImageField name="logo" value={t.logoUrl} busy={busy || t.pending} kind="logo" upload={upload} /></label>
        <label>Background image <ImageField name="background" value={t.backgroundImageUrl} busy={busy || t.pending} kind="photo" upload={upload} /></label>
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

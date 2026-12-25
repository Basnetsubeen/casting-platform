"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { useAct } from "../../hooks/useAct";
import { api } from "../../lib/api";
import { backendUrl } from "../../lib/cms-config";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import Drawer from "../Drawer";
import { Open, Panel, Pick, Table, Text, Tick } from "../gateway/kit";
import type { Library } from "../media/types";
import { uploadFile } from "../media/upload";
import Said from "../Said";
import { money } from "../wifi/shared";

type Film = { id?: string; title: string; description: string | null; genre: string; year: number | null; minutes: number | null; rating: string | null; language: string | null; mediaId: string; posterId: string | null; priceCents: number; hours: number; locked: boolean; isActive: boolean };
type Row = Film & { id: string; rentals: number; cents: number };
type Reply = { currency: string; pinSet: boolean; films: Row[] };
const NEW: Film = { title: "", description: null, genre: "", year: null, minutes: null, rating: null, language: null, mediaId: "", posterId: null, priceCents: 0, hours: 24, locked: false, isActive: true };
const FIELDS = Object.keys(NEW) as (keyof Film)[];

/** TV and IPTV, Films: what guests can rent, and how each film sells. Never who rented it. */
export default function Films() {
  const { token } = useCmsAuth(), { act, busy, version, said, clear } = useAct();
  const reply = usePoll<Reply>(`/api/admin/films?v=${version}`, 60_000), [library, setLibrary] = useState<Library | null>(null);
  const [one, setOne] = useState<Film | null>(null), [price, setPrice] = useState(""), [sent, setSent] = useState<{ what: string; part: number } | null>(null), [problem, say] = useState("");
  const read = useCallback(() => { if (token) api<Library>(token, "/api/library").then(setLibrary, () => {}); }, [token]);
  useEffect(read, [read]);
  const open = (f: Film) => { clear(); say(""); setPrice(f.priceCents ? (f.priceCents / 100).toFixed(2) : ""); setOne(Object.fromEntries([...FIELDS, "id" as const].map((k) => [k, f[k]])) as Film); };
  const set = (patch: Partial<Film>) => setOne((v) => v && { ...v, ...patch });
  const films = reply?.films ?? [], cents = Math.round(Number(price || 0) * 100), badPrice = !Number.isFinite(cents) || cents < 0;
  const taken = new Set(films.filter((f) => f.id !== one?.id).map((f) => f.mediaId)), inList = new Set(library?.playlists.flatMap((p) => p.itemIds));
  const videos = library?.items.filter((i) => i.uploaded && i.type === "VIDEO" && !taken.has(i.id) && !inList.has(i.id)) ?? [], pictures = library?.items.filter((i) => i.uploaded && i.type === "IMAGE") ?? [];
  async function upload(file: File | undefined, what: "video" | "picture") {
    if (!file || !token) return;
    say(""); setSent({ what, part: 0 });
    try {
      const { item, warnings } = await uploadFile(token, file, { onProgress: (a, b) => setSent({ what, part: a / b }) });
      if (item.type !== (what === "video" ? "VIDEO" : "IMAGE")) throw new Error(what === "video" ? "That file isn’t a video." : "That file isn’t a picture.");
      set(what === "video" ? { mediaId: item.id, ...(!one?.title && { title: item.title }) } : { posterId: item.id });
      if (warnings.length) say(warnings.join(" "));
      read();
    } catch (e) { say((e as Error).message); } finally { setSent(null); }
  }
  const save = async () => { const { id, ...body } = one!; if (await act(id ? "PUT" : "POST", "/api/admin/films" + (id ? "/" + id : ""), { ...body, priceCents: cents }, "Saved.")) setOne(null); };
  const remove = async () => { if (confirm(`Remove “${one!.title}”? Its sales figures go too. The video stays in the Media library.`) && await act("DELETE", "/api/admin/films/" + one!.id, undefined, "Removed.")) setOne(null); };
  const number = (label: string, key: "year" | "minutes", min: number, max: number) => <label className="field"><span>{label}</span><input className="input" type="number" min={min} max={max} value={one![key] ?? ""} onChange={(e) => set({ [key]: e.target.value ? Number(e.target.value) : null })} /></label>;
  const total = films.reduce((n, f) => n + f.cents, 0), rentals = films.reduce((n, f) => n + f.rentals, 0);
  return <>
    {!one && <Said said={said} />}
    <Panel title="Films to rent" note={<>Guests open these from a Films tile, which you add to a <Link href="/iptv/classes">class</Link>. Only show films your licence allows in hotel rooms.</>}
      action={<button type="button" className="btn btn-primary btn-sm" onClick={() => open(NEW)}><Plus size={15} /> Add film</button>}>
      <Table head={["Film", "Price", "On the TV", "Rentals, 30 days", "Sales, 30 days"]} empty={reply === undefined ? "Loading…" : reply === null ? "Films can’t be read right now." : "No films yet. Add the first one."}>
        {films.map((f) => <tr key={f.id} onClick={() => open(f)}><td><Open onClick={() => open(f)}>{f.title}</Open><small className="cx-hint">{[f.genre, f.minutes && f.minutes + " min", f.rating].filter(Boolean).join(", ")}</small></td>
          <td>{f.priceCents ? money(f.priceCents, reply!.currency) : "Included"}<small className="cx-hint">for {f.hours} hours</small></td>
          <td><span className={"status " + (f.isActive ? "status-online" : "")}>{f.isActive ? "Shown" : "Hidden"}</span>{f.locked && <small className="cx-hint">Asks for the PIN</small>}</td>
          <td className="cx-num">{f.rentals.toLocaleString()}</td><td className="cx-num">{money(f.cents, reply!.currency)}</td></tr>)}
      </Table>
      {rentals > 0 && <p className="cx-hint cx-pad">{rentals.toLocaleString()} {rentals === 1 ? "rental" : "rentals"} and {money(total, reply!.currency)} in 30 days. The bill says “In-room film”, never the title, and nobody can look up what a room watched.</p>}
    </Panel>
    {one && <Drawer title={one.id ? "Edit film" : "Add film"} onClose={() => { if (!sent) setOne(null); }}>
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}><fieldset className="cx-plain" disabled={busy || !!sent}>
        <div className="form-grid">
          <Pick wide label="Video" value={one.mediaId} none="Choose a video" options={videos.map((v) => [v.id, v.title])} onChange={(mediaId) => set({ mediaId })} hint="Up to 4 GB, MP4 with H.264 video. Once it is a film, only a room that rents it can open the file." />
          <label className="field span-2"><span>Or upload a video</span><input className="input" type="file" accept="video/mp4" onChange={(e) => void upload(e.target.files?.[0], "video")} /></label>
          <Text wide required label="Title" value={one.title} onChange={(title) => set({ title })} />
          <label className="field span-2"><span>Description</span><textarea className="input" rows={3} maxLength={1000} value={one.description ?? ""} onChange={(e) => set({ description: e.target.value || null })} /></label>
          <label className="field"><span>Genre</span><input className="input" required maxLength={40} list="film-genres" value={one.genre} onChange={(e) => set({ genre: e.target.value })} /><datalist id="film-genres">{[...new Set(films.map((f) => f.genre))].map((g) => <option key={g} value={g} />)}</datalist><small className="cx-hint">Each genre is a row on the TV.</small></label>
          <Text label="Rating" value={one.rating ?? ""} placeholder="PG" onChange={(v) => set({ rating: v || null })} />
          {number("Year", "year", 1890, 2100)}{number("Minutes", "minutes", 1, 900)}
          <Text label="Language" value={one.language ?? ""} onChange={(v) => set({ language: v || null })} />
          <Pick label="Poster" value={one.posterId ?? ""} none="No poster" options={pictures.map((v) => [v.id, v.title])} onChange={(v) => set({ posterId: v || null })} />
          <label className="field span-2"><span>Or upload a poster</span><input className="input" type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => void upload(e.target.files?.[0], "picture")} /></label>
          {one.posterId && <img src={`${backendUrl}/media/files/${one.posterId}`} alt="The poster" style={{ width: 90, aspectRatio: "2 / 3", objectFit: "cover", borderRadius: 6 }} />}
          <label className="field"><span>Price, {reply?.currency ?? ""}</span><input className="input" inputMode="decimal" value={price} placeholder="0.00" aria-invalid={badPrice} onChange={(e) => setPrice(e.target.value)} /><small className="cx-hint">Leave empty to include it with the stay.</small></label>
          <Pick label="Can be watched for" value={String(one.hours)} options={[...new Set([24, 48, 72, 168, one.hours])].map((h) => [String(h), h % 24 ? h + " hours" : h === 24 ? "24 hours" : h / 24 + " days"])} onChange={(v) => set({ hours: Number(v) })} />
          <Tick label="Show on TVs" checked={one.isActive} onChange={(isActive) => set({ isActive })} hint="A guest who has rented it keeps it until their rental ends." />
          <Tick label="Ask for the PIN each time" checked={one.locked} onChange={(locked) => set({ locked })} hint={reply?.pinSet ? "The same PIN as locked channels." : <>Set a PIN under <Link href="/iptv/packages">Packages</Link> first.</>} />
        </div>
        {sent && <p className="notice" role="status">Uploading the {sent.what}, {Math.round(sent.part * 100)}%. Keep this page open.</p>}
        {(problem || (said && !said.ok)) && <p className="notice notice-error" role="alert">{problem || said!.text}</p>}
        <div className="cx-actions">{one.id && <button type="button" className="btn btn-danger" onClick={() => void remove()}>Remove</button>}<span className="cx-grow" />
          <button type="button" className="btn" onClick={() => setOne(null)}>Cancel</button><button className="btn btn-primary" disabled={!one.mediaId || !one.title.trim() || !one.genre.trim() || badPrice}>Save</button></div>
      </fieldset></form>
    </Drawer>}
  </>;
}

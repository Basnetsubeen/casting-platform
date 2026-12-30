import { t, tag } from "../i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { TileFrame, type TileViewProps } from "../components/TileFrame";
import { roomFetch } from "../guest/roomTv";
import { useRemoteRows } from "../guest/useRemoteRows";
import { useRoomState } from "../guest/useRoomState";
import { API_BASE } from "../utils/apiBase";
import { mediaUrl } from "../utils/mediaUrl";
import { VideoPlayer } from "./EarlierPlayer";
import "./films.css";
import "./schedule.css";
import { usePinPad } from "./usePin";

export type Film = {
  id: string; title: string; description: string | null; genre: string; year: number | null; minutes: number | null; rating: string | null; language: string | null;
  priceCents: number; hours: number; locked: boolean; posterUrl: string | null; rented: { until: string; position: number } | null;
};
type Reply = { stay: string | null; currency: string | null; films: Film[] };
type Opened = { url: string; position: number };

const length = (m: number) => (m < 60 ? t("{n} min", { n: m }) : m % 60 ? t("{h} h {m} min", { h: Math.floor(m / 60), m: m % 60 }) : t("{n} h", { n: m / 60 }));
const kept = (h: number) => (h % 24 || h === 24 ? t("{n} hours", { n: h }) : t("{n} days", { n: h / 24 }));
const facts = (f: Film) => [f.year, f.minutes && length(f.minutes), f.rating && t("Rated {rating}", { rating: f.rating }), f.language].filter(Boolean).join(", ");

/** Films to rent. The hotel system decides what is paid for, so this TV only asks. */
export function FilmsView(p: TileViewProps) {
  const { paired, state } = useRoomState(), stay = state?.stay ?? null;
  const [list, setList] = useState<Reply | null>(null), [failed, setFailed] = useState(false);
  const [picked, pick] = useState<string | null>(null), [problem, say] = useState(""), [busy, setBusy] = useState(false);
  const [playing, play] = useState<{ film: Film; first: Opened; pin?: string; again: boolean } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const load = useCallback(async () => {
    try {
      const res = await roomFetch("/api/tv/films");
      if (!res.ok) throw new Error();
      setList(await res.json()); setFailed(false);
    } catch { setFailed(true); }
  }, []);
  // A new stay starts from nothing: whatever was open belonged to the last guest.
  useEffect(() => { play(null); pick(null); say(""); setList(null); if (paired && stay) void load(); }, [paired, stay, load]);
  useEffect(() => { if (!paired || !stay || playing) return; const t = setInterval(load, 60_000); return () => clearInterval(t); }, [paired, stay, playing, load]);

  const film = list?.films.find((f) => f.id === picked) ?? null;
  const money = (cents: number) => new Intl.NumberFormat(tag(), { style: "currency", currency: list?.currency ?? "USD" }).format(cents / 100);
  /** `agreed` is the price on the button the guest pressed. Without it nothing can be charged. */
  const watch = async (f: Film, pin?: string, agreed?: number): Promise<Opened> => {
    const res = await roomFetch(`/api/tv/films/${encodeURIComponent(f.id)}/watch`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ stay, ...(pin && { pin }), ...(agreed !== undefined && { priceCents: agreed }) }) });
    const body = await res.json().catch(() => null) as { url?: string; position?: number; message?: string } | null;
    if (!res.ok || !body?.url) throw new Error((res.status < 500 && body?.message) || "This film can’t be opened right now. Try again.");
    return { url: API_BASE + body.url, position: body.position ?? 0 };
  };
  const begin = async (f: Film, again: boolean, pin?: string) => {
    const first = await watch(f, pin, f.rented ? undefined : f.priceCents);
    return () => play({ film: f, first, pin, again });
  };
  const pad = usePinPad<Film & { again: boolean }>(async (f, pin) => begin(f, f.again, pin).catch((e: Error) => e.message), (f) => f.title);
  const press = async (again: boolean) => {
    if (!film || busy) return;
    say("");
    if (film.locked) return pad.ask({ ...film, again });
    setBusy(true);
    try { (await begin(film, again))(); } catch (e) { say((e as Error).message); void load(); } finally { setBusy(false); }
  };

  const keys = useRef(pad.key);
  keys.current = pad.key;
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (keys.current(e.key)) { e.preventDefault(); e.stopPropagation(); } };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, []);
  useRemoteRows(root, () => { if (!film) return false; say(""); pick(null); return true; });
  // Back from a film, the remote is on the poster it left.
  const last = useRef<string | null>(null);
  useEffect(() => { if (film) last.current = film.id; else if (last.current) Array.from(root.current?.querySelectorAll<HTMLElement>("[data-film]") ?? []).find((el) => el.dataset.film === last.current)?.focus(); }, [film]);

  const save = (f: Film, seconds: number) => void roomFetch(`/api/tv/films/${encodeURIComponent(f.id)}/position`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ stay, seconds }) }).catch(() => {});
  const rows: [string, Film[]][] = [];
  const mine = list?.films.filter((f) => f.rented) ?? [];
  if (mine.length) rows.push([t("Yours to watch"), mine]);
  for (const f of list?.films ?? []) if (!f.rented) { const row = rows.find(([n]) => n === f.genre); if (row) row[1].push(f); else rows.push([f.genre, [f]]); }

  const until = film?.rented && new Date(film.rented.until).toLocaleString(tag() ?? [], { weekday: "long", hour: "numeric", minute: "2-digit" });
  return <TileFrame {...p}>
    <div ref={root} className="films">
      {!paired ? <p className="tv-sub-empty">{t("Films open once this TV is set up for the room. Please call the front desk.")}</p>
        : state && !state.occupied ? <p className="tv-sub-empty">{t("Films open when you check in.")}</p>
        : !list ? <p className="tv-sub-empty" role="status">{failed ? t("Films can’t be reached right now. Trying again.") : t("Loading films…")}</p>
        : film ? <section className="film-one" aria-label={film.title}>
          {film.posterUrl ? <img src={mediaUrl(film.posterUrl)} alt="" /> : <div className="film-blank" aria-hidden>{film.title}</div>}
          <div>
            <h2>{film.title}</h2>
            {facts(film) && <p className="film-facts">{facts(film)}</p>}
            {film.description && <p className="film-about">{film.description}</p>}
            <p className="film-terms">{film.rented ? t("Yours until {time}.", { time: until || "" }) : film.priceCents ? t("{money} goes on the room bill, shown only as “In-room film”. Watch it as often as you like for {time}.", { money: money(film.priceCents), time: kept(film.hours) }) : t("Included with your stay.")}{film.locked ? " " + t("Needs the hotel’s PIN.") : ""}</p>
            {problem && <p className="film-problem" role="alert">{t(problem)}</p>}
            <div className="film-actions">
              <button type="button" data-row="go" data-autofocus aria-disabled={busy} onClick={() => void press(false)}>{busy ? t("Opening…") : film.rented ? (film.rented.position > 60 ? t("Continue") : t("Watch")) : film.priceCents ? t("Rent for {money}", { money: money(film.priceCents) }) : t("Watch")}</button>
              {film.rented && film.rented.position > 60 && <button type="button" data-row="go" onClick={() => void press(true)}>{t("From the start")}</button>}
              <button type="button" data-row="go" onClick={() => { say(""); pick(null); }}>{t("Back to films")}</button>
            </div>
          </div>
        </section>
        : !rows.length ? <p className="tv-sub-empty">{t("No films to show yet.")}</p>
        : rows.map(([name, films]) => <section key={name} className="film-row" aria-label={name}><h2>{name}</h2><div>
          {films.map((f) => <button key={f.id} type="button" className="film-card" data-row={name} data-film={f.id} onClick={() => pick(f.id)} onFocus={(e) => e.currentTarget.scrollIntoView?.({ block: "nearest", inline: "nearest" })}>
            {f.posterUrl ? <img src={mediaUrl(f.posterUrl)} alt="" loading="lazy" /> : <span className="film-blank" aria-hidden>{f.title}</span>}
            <strong>{f.title}</strong><small>{f.rented ? t("Rented") : f.priceCents ? money(f.priceCents) : t("Included")}{f.locked ? ", PIN" : ""}</small></button>)}
        </div></section>)}
    </div>
    {pad.panel}
    {playing && <VideoPlayer id={playing.film.id} title={playing.film.title} kind="film" onPlace={(s) => save(playing.film, s)}
      open={(() => { let first: Opened | null = playing.first; return async () => { const o = first ?? await watch(playing.film, playing.pin); first = null; return { url: o.url, at: playing.again ? 0 : o.position }; }; })()}
      onClose={() => { play(null); void load(); }} />}
  </TileFrame>;
}

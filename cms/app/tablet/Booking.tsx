"use client";

import { ChevronLeft, ChevronRight, Minus, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { t, tag } from "./language";

export type Bookable = { id: string; name: string; about: string; minutes: number; most: number };
export type Booked = { id: string; name: string; at: string; day: string; time: string; people: number };
export type Day = { day: string; times: { at: string; time: string; left: number }[] };

// Noon, so no time zone turns it into the day before.
export const dayName = (day: string) => new Date(day + "T12:00").toLocaleDateString(tag(), { weekday: "long", day: "numeric", month: "long" });
export const people = (n: number) => (n === 1 ? t("1 person") : t("{n} people", { n }));

/** What can be booked, then a free time, then one question. The same steps as on the TV (tv-landing/src/guest/Book.tsx). */
export function Booking({ offers, load, busy, onBook }: { offers: Bookable[]; load: (id: string) => Promise<Day[] | null>; busy: boolean; onBook: (command: object) => Promise<boolean> }) {
  const [what, setWhat] = useState<Bookable | null>(null), [days, setDays] = useState<Day[] | null | undefined>(), [at, setAt] = useState(0), [party, setParty] = useState(1), [pick, setPick] = useState<{ day: string; at: string; time: string } | null>(null), [tries, again] = useState(0);
  const id = what?.id;
  useEffect(() => {
    if (!id) return;
    let here = true;
    void load(id).catch(() => null).then((d) => { if (here) setDays(d); });
    return () => { here = false; };
  }, [id, load, tries]);

  if (!what) return <>{offers.map((o) => <button key={o.id} onClick={() => { setDays(undefined); setAt(0); setParty(1); setWhat(o); }}>{t(o.name)}</button>)}</>;
  if (pick) return <>
    <h3>{t("Book {what} on {day} at {time}?", { what: t(what.name), day: dayName(pick.day), time: pick.time })}</h3>
    <p>{people(party)}</p>
    {/* Someone else may have been quicker, so show what is free now. */}
    <button className="primary" disabled={busy} onClick={async () => { if (!await onBook({ type: "book", bookableId: what.id, at: pick.at, people: party })) { setPick(null); again((n) => n + 1); } }}>{t("Book")}</button>
    <button disabled={busy} onClick={() => setPick(null)}>{t("Back")}</button>
  </>;
  const day = days?.[Math.min(at, days.length - 1)], free = day?.times.filter((x) => x.left >= party) ?? [];
  return <>
    <h3>{t(what.name)}</h3>
    {what.about && <p>{what.about}</p>}
    <p>{t("{n} minutes", { n: what.minutes })}</p>
    {days === undefined ? <p role="status">{t("Loading…")}</p> : days === null ? <p role="alert">{t("This can't be booked right now.")}</p> : !day ? <p role="status">{t("Nothing is free right now.")}</p> : <>
      <div className="qty book-step"><button aria-label={t("Earlier day")} disabled={at === 0} onClick={() => setAt(at - 1)}><ChevronLeft /></button><output>{dayName(day.day)}</output><button aria-label={t("Later day")} disabled={at >= days.length - 1} onClick={() => setAt(at + 1)}><ChevronRight /></button></div>
      {what.most > 1 && <div className="qty book-step"><button aria-label={t("Fewer people")} disabled={party === 1} onClick={() => setParty(party - 1)}><Minus /></button><output>{people(party)}</output><button aria-label={t("More people")} disabled={party >= what.most} onClick={() => setParty(party + 1)}><Plus /></button></div>}
      {free.length ? <div className="book-times">{free.map((x) => <button key={x.at} onClick={() => setPick({ day: day.day, at: x.at, time: x.time })}>{x.time}</button>)}</div> : <p role="status">{t("Nothing is free for that many people on this day.")}</p>}
    </>}
    <button onClick={() => setWhat(null)}>{t("Back")}</button>
  </>;
}

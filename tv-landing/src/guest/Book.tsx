import { useEffect, useRef, useState } from "react";
import { t, tag } from "../i18n";
import type { RoomCommand, RoomState } from "./roomTv";
import { focusInside } from "./useRemoteRows";

type Bookable = NonNullable<RoomState["bookables"]>[number];
type Time = { at: string; time: string; left: number };
type Day = { day: string; times: Time[] };
/** What is being booked, and the time once it is picked. */
export type Booking = { what: Bookable; pick?: { day: string; time: Time; people: number } };

/** The same steps on the room TV and on the guest's phone, each in its own look. */
const LOOK = {
  tv: { section: "gs-section", heading: "gs-heading", sub: "gs-subheading", row: "gs-row gs-row--wrap", card: "gs-card", button: "gs-button", small: "gs-button gs-button--small", on: "", copy: "gs-copy", note: "gs-note", list: "gs-list", item: "gs-list__item", text: "gs-list__text" },
  phone: { section: "mv-section", heading: "mv-h2", sub: "", row: "mv-asks", card: "mv-action", button: "mv-action", small: "mv-step", on: " is-main", copy: "", note: "mv-desc", list: "mv-booked", item: "mv-line", text: "mv-dish" },
};
type Look = keyof typeof LOOK;
// Noon, so no time zone turns it into the day before.
const dayName = (day: string) => new Date(day + "T12:00").toLocaleDateString(tag(), { weekday: "long", day: "numeric", month: "long" });
const people = (n: number) => (n === 1 ? t("1 person") : t("{n} people", { n }));
const PER_ROW = 6;

/**
 * What can be booked, and what this stay has booked. Nothing at all where the hotel offers nothing.
 * `last` is the offer just opened: the remote comes back to it, beside what it booked.
 */
export function BookingList({ room, look, last, open, cancel, busy }: { room: Pick<RoomState, "bookables" | "bookings">; look: Look; last?: string; open(what: Bookable): void; cancel(id: string): void; busy?: boolean }) {
  const s = LOOK[look], offers = room.bookables ?? [], mine = room.bookings ?? [];
  if (!offers.length && !mine.length) return null;
  return <section className={s.section} aria-label={t("Book a time")}>
    <h2 className={s.heading}>{t("Book a time")}</h2>
    {offers.length > 0 && <div className={s.row}>{offers.map((o) => <button key={o.id} type="button" className={s.card} data-row="bookables" data-autofocus={o.id === last ? "" : undefined} onClick={() => open(o)}>{t(o.name)}</button>)}</div>}
    {mine.length > 0 && <>
      <h3 className={s.sub}>{t("My bookings")}</h3>
      <ul className={s.list}>{mine.map((b) => <li key={b.id} className={s.item}>
        <span className={s.text}>{t(b.name)}, {dayName(b.day)}, {b.time}, {people(b.people)}</span>
        <button type="button" className={s.small} data-row={"booking-" + b.id} disabled={busy} aria-label={t("Cancel") + ": " + t(b.name) + ", " + b.time} onClick={() => cancel(b.id)}>{t("Cancel")}</button></li>)}</ul>
    </>}
  </section>;
}

/** Day, people, time, then one question. `send` answers whether it worked. */
export function Book({ value, set, look, load, send, close }: { value: Booking; set(b: Booking): void; look: Look; load(id: string): Promise<Day[] | null>; send(command: RoomCommand): Promise<boolean>; close(): void }) {
  const s = LOOK[look], { what, pick } = value;
  const [days, setDays] = useState<Day[] | null | undefined>(), [at, setAt] = useState(0), [party, setParty] = useState(1), [tries, again] = useState(0), [busy, setBusy] = useState(false);
  useEffect(() => {
    let here = true;
    void load(what.id).catch(() => null).then((d) => { if (here) setDays(d); });
    return () => { here = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [what.id, tries]);
  const section = useRef<HTMLElement>(null);
  useEffect(() => { if (look === "tv" && days !== undefined) focusInside(section.current); }, [days, look]);

  if (pick) return <div>
    <p className={look === "tv" ? "gs-confirm__title" : ""}>{t("Book {what} on {day} at {time}?", { what: t(what.name), day: dayName(pick.day), time: pick.time.time })}</p>
    <p className={s.copy}>{people(pick.people)}</p>
    <div className={s.row}>
      <button type="button" className={s.button + s.on} data-row="confirm" disabled={busy} onClick={async () => {
        setBusy(true);
        const ok = await send({ type: "book", bookableId: what.id, at: pick.time.at, people: pick.people });
        setBusy(false);
        // Someone else may have been quicker, so show what is free now.
        if (ok) close(); else { set({ what }); again((n) => n + 1); }
      }}>{t("Book")}</button>
      {/* In focus first: a quick double OK on a time must not book it. */}
      <button type="button" className={s.button} data-row="confirm" data-autofocus onClick={() => set({ what })}>{t("Back")}</button>
    </div>
  </div>;

  const day = days?.[Math.min(at, days.length - 1)], free = day?.times.filter((x) => x.left >= party) ?? [];
  return <section ref={section} className={s.section} aria-label={t(what.name)}>
    <h2 className={s.heading}>{t(what.name)}</h2>
    {what.about && <p className={s.copy}>{what.about}</p>}
    <p className={s.note}>{t("{n} minutes", { n: what.minutes })}</p>
    {days === undefined ? <p role="status" className={s.copy}>{t("Loading…")}</p> : days === null ? <p role="alert" className={s.copy}>{t("This can't be booked right now.")}</p> : !day ? <p role="status" className={s.copy}>{t("Nothing is free right now.")}</p> : <>
      <div className={s.row}>
        <button type="button" className={s.button} data-row="day" aria-label={t("Earlier day")} aria-disabled={at === 0} onClick={() => setAt((n) => Math.max(0, n - 1))}>‹</button>
        <strong className={s.copy} role="status">{dayName(day.day)}</strong>
        <button type="button" className={s.button} data-row="day" aria-label={t("Later day")} aria-disabled={at >= days.length - 1} onClick={() => setAt((n) => Math.min(days.length - 1, n + 1))}>›</button>
      </div>
      {what.most > 1 && <div className={s.row}>
        <button type="button" className={s.button} data-row="party" aria-label={t("Fewer people")} aria-disabled={party === 1} onClick={() => setParty((n) => Math.max(1, n - 1))}>−</button>
        <strong className={s.copy} role="status">{people(party)}</strong>
        <button type="button" className={s.button} data-row="party" aria-label={t("More people")} aria-disabled={party === what.most} onClick={() => setParty((n) => Math.min(what.most, n + 1))}>+</button>
      </div>}
      {free.length ? <div className={s.row + (look === "tv" ? " gs-times" : "")}>{free.map((x, i) => <button key={x.at} type="button" className={s.small} data-row={"time-" + Math.floor(i / PER_ROW)} data-autofocus={i ? undefined : ""} onClick={() => set({ what, pick: { day: day.day, time: x, people: party } })}>{x.time}</button>)}</div>
        : <p role="status" className={s.copy}>{t("Nothing is free for that many people on this day.")}</p>}
    </>}
    {/* Not while it loads: the remote would land here and stay. */}
    {days !== undefined && <div className={s.row}><button type="button" className={s.button} data-row="book-back" onClick={close}>{t("Back")}</button></div>}
  </section>;
}

import { t } from "../i18n";
import { useEffect, useRef, useState } from "react";
import type { IptvChannel, IptvProgramme } from "../types/tvHome";
import { whenShown } from "../utils/earlier";
import "./schedule.css";

export type Reminder = Pick<IptvProgramme, "startsAt" | "title"> & { channel: string };
export function matches(r: Reminder | null, id: string, item: IptvProgramme) {
  return r?.channel === id && r.startsAt === item.startsAt && r.title === item.title;
}

const clock = new Intl.DateTimeFormat("en-AU", { hour: "2-digit", minute: "2-digit", hour12: false });
export function formatTime(input: number | string) {
  return clock.format(new Date(input));
}

type Props = {
  channel: IptvChannel;
  programmes: IptvProgramme[];
  /** Programmes that can be watched from the start, newest first. The one on air can be among them. */
  earlier?: IptvProgramme[];
  onEarlier?: (item: IptvProgramme) => void;
  now: number;
  reminder: Reminder | null;
  onClose: () => void;
  onPick: (item: IptvProgramme) => void;
};

// Keep focus on the same programme as earlier rows expire. Activation always
// uses a row in the refreshed guide rather than the object from first render.
export function ProgrammeSchedule({ channel, programmes, earlier = [], onEarlier, now, reminder, onClose, onPick }: Props) {
  const [selected, select] = useState(programmes[0]?.startsAt);
  const past = [...earlier].reverse(), kept = past.find(p => "kept" + p.startsAt === selected);
  const current = kept ?? programmes.find(p => p.startsAt === selected) ?? programmes[0];
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    root.current?.querySelector<HTMLButtonElement>("button[aria-current=true]")?.focus();
  }, [current?.startsAt]);
  if (!current) return null;
  const minutes = Math.ceil((Date.parse(current.endsAt) - (kept ? Date.parse(current.startsAt) : Math.max(now, Date.parse(current.startsAt)))) / 60000);
  return (
    <div className="schedule-shade" onClick={onClose}>
      <div ref={root} className="schedule" role="dialog" aria-modal="true" aria-label={t("Programme schedule")}
        onClick={e => e.stopPropagation()}>
        <section>
          <small>CH {channel.number}　/　{channel.name}</small>
          <h2>{current.title}</h2>
          <time>{formatTime(current.startsAt)} – {formatTime(current.endsAt)} · {!kept && Date.parse(current.startsAt) <= now ? t("{n} min left", { n: minutes }) : t("{n} min", { n: minutes })}</time>
          <p>{current.description || (channel.kind === "RADIO" ? t("Live radio") : t("Live television"))}</p>
          <footer role="status">{reminder
            ? <>{t("Reminder set for {time}", { time: formatTime(reminder.startsAt) })}<strong>{reminder.title}</strong></>
            : past.length ? t("Go up for earlier programmes, or select a later one for a reminder.") : t("Select a later programme for a reminder while you’re in Live TV.")}</footer>
        </section>
        <div>
          <header>{t("Schedule")} <button onClick={onClose}>‹ {t("Back")}</button></header>
          <ol>
            {past.map(item => <li key={"kept" + item.startsAt}>
              <button aria-current={item === kept} onFocus={() => select("kept" + item.startsAt)} onClick={() => onEarlier?.(item)}>
                <time>{whenShown(item.startsAt, now)}</time>
                <strong>{item.title}</strong>
                <span>{Date.parse(item.endsAt) > now ? t("From the start") : t("Watch")}</span>
              </button>
            </li>)}
            {programmes.map(item => {
              const live = Date.parse(item.startsAt) <= now;
              const saved = matches(reminder, channel.id, item);
              return <li key={item.startsAt}>
                <button data-saved={saved} aria-current={item === current} onFocus={() => select(item.startsAt)}
                  onClick={() => onPick(item)}>
                  <time>{live ? t("Now") : formatTime(item.startsAt)}</time>
                  <strong>{item.title}</strong>
                  <span>{live ? channel.kind === "RADIO" ? t("Listen") : t("Watch") : saved ? t("Cancel") : reminder ? t("Replace") : t("Remind me")}</span>
                </button>
              </li>;
            })}
          </ol>
          <footer>↑ ↓ {t("Browse")}　 OK {t("Select")}　 {t("Back")} {t("Close")}</footer>
        </div>
      </div>
    </div>
  );
}

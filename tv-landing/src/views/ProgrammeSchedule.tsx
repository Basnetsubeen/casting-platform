import { useEffect, useRef, useState } from "react";
import type { IptvChannel, IptvProgramme } from "../types/tvHome";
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
  now: number;
  reminder: Reminder | null;
  onClose: () => void;
  onPick: (item: IptvProgramme) => void;
};

// Keep focus on the same programme as earlier rows expire. Activation always
// uses a row in the refreshed guide rather than the object from first render.
export function ProgrammeSchedule({ channel, programmes, now, reminder, onClose, onPick }: Props) {
  const [selected, select] = useState(programmes[0]?.startsAt);
  const current = programmes.find(p => p.startsAt === selected) ?? programmes[0];
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    root.current?.querySelector<HTMLButtonElement>("button[aria-current=true]")?.focus();
  }, [current?.startsAt]);
  if (!current) return null;
  const minutes = Math.ceil((Date.parse(current.endsAt) - Math.max(now, Date.parse(current.startsAt))) / 60000);
  return (
    <div className="schedule-shade" onClick={onClose}>
      <div ref={root} className="schedule" role="dialog" aria-modal="true" aria-label="Programme schedule"
        onClick={e => e.stopPropagation()}>
        <section>
          <small>CH {channel.number}　/　{channel.name}</small>
          <h2>{current.title}</h2>
          <time>{formatTime(current.startsAt)} – {formatTime(current.endsAt)} · {minutes} min{Date.parse(current.startsAt) <= now && " left"}</time>
          <p>{current.description || (channel.kind === "RADIO" ? "Live radio" : "Live television")}</p>
          <footer role="status">{reminder
            ? <>Reminder set · {formatTime(reminder.startsAt)}<strong>{reminder.title}</strong></>
            : "Select a later programme for a reminder while you’re in Live TV."}</footer>
        </section>
        <div>
          <header>Schedule <button onClick={onClose}>‹ Back</button></header>
          <ol>
            {programmes.map(item => {
              const live = Date.parse(item.startsAt) <= now;
              const saved = matches(reminder, channel.id, item);
              return <li key={item.startsAt}>
                <button data-saved={saved} aria-current={item === current} onFocus={() => select(item.startsAt)}
                  onClick={() => onPick(item)}>
                  <time>{live ? "Now" : formatTime(item.startsAt)}</time>
                  <strong>{item.title}</strong>
                  <span>{live ? channel.kind === "RADIO" ? "Listen" : "Watch" : saved ? "Cancel" : reminder ? "Replace" : "Remind me"}</span>
                </button>
              </li>;
            })}
          </ol>
          <footer>↑ ↓ Browse　 OK Select　 Back Close</footer>
        </div>
      </div>
    </div>
  );
}

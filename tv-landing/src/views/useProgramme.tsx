import { t } from "../i18n";
import { useEffect, useRef, useState } from "react";
import { isBack } from "../utils/mediaUrl";
import type { IptvChannel, IptvGuide, IptvProgramme } from "../types/tvHome";
import { earlierOn } from "../utils/earlier";
import { formatTime, matches, ProgrammeSchedule, type Reminder } from "./ProgrammeSchedule";

export function useProgramme(
  channels: IptvChannel[], guide: IptvGuide | null, time: number, active: string | undefined,
  play: (channel: IptvChannel) => void,
  playEarlier?: (channel: IptvChannel, programme: IptvProgramme) => void,
  scope = "",
) {
  // Intentionally memory-only. A new visit to Live TV starts with an empty schedule.
  const [scheduleId, show] = useState<string | null>(null);
  const [saved, save] = useState<Reminder | null>(null);
  const [tick, update] = useState(0);
  const [earlier, keep] = useState<IptvProgramme[]>([]);
  useEffect(() => {
    keep([]);
    if (!scheduleId || !playEarlier) return;
    let on = true;
    void earlierOn(scheduleId, scope).then(rows => on && keep(rows));
    return () => { on = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scheduleId, scope]);
  const overlay = useRef<HTMLDivElement>(null);
  const now = Math.max(tick, time);
  const station = channels.find(c => c.id === scheduleId);
  const items = station ? guide?.[station.id]?.filter(p => Date.parse(p.endsAt) > now) ?? [] : [];
  const target = saved && channels.find(c => c.id === saved.channel);
  const item = target && guide?.[target.id]?.find(p => matches(saved, target.id, p));
  const start = item ? Date.parse(item.startsAt) : 0;
  const end = item ? Math.min(start + 60_000, Date.parse(item.endsAt)) : 0;
  const due = !!target && !!item && start <= now && now < end && active !== target.id;
  const open = !!(station && items.length);
  const mode = due ? "reminder" : open ? "schedule" : null;

  useEffect(() => {
    if (scheduleId && !open) show(null);
    if (!saved) return;
    // A withdrawn station, replaced listing or expired reminder can never start another feed.
    if (!item || !target || now >= end || (now >= start && active === target.id)) {
      save(null);
      return;
    }
    const timer = window.setTimeout(() => update(Date.now()), Math.max(0, (now < start ? start : end) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [saved, item, target, now, end, start, active, open, scheduleId]);

  useEffect(() => {
    if (!mode) return;
    const last = document.activeElement as HTMLElement | null;
    const root = overlay.current;
    root?.querySelector<HTMLButtonElement>("button[aria-current=true], .air-prompt button")?.focus();
    return () => { if (last?.isConnected) last.focus({ preventScroll: true }); };
  }, [mode]);

  const close = () => due ? save(null) : show(null);
  function key(name: string) {
    if (!mode) return false;
    const buttons = Array.from(overlay.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (isBack(name) || name === "Back" || name === "ArrowLeft" && open && !due) close();
    else if (name === "Enter") buttons[at]?.click();
    else if (buttons.length && (name.startsWith("Arrow") || name === "Tab")) {
      const delta = name === "ArrowUp" || name === "ArrowLeft" ? -1 : 1;
      buttons[(Math.max(0, at) + delta + buttons.length) % buttons.length].focus();
    }
    return true;
  }

  function pick(p: IptvProgramme) {
    if (!station || Date.parse(p.endsAt) <= Date.now()) return;
    if (Date.parse(p.startsAt) <= Date.now()) {
      show(null);
      play(station);
    } else {
      save(matches(saved, station.id, p) ? null : { channel: station.id, title: p.title, startsAt: p.startsAt });
    }
  }
  const panel = mode && <div ref={overlay}>
    {due && target && item ? (
      <div className="air-prompt" role="dialog" aria-label={t("Programme reminder")} aria-live="polite">
        <small>{t("Starting now")} · {target.name}</small>
        <strong>{item.title}</strong>
        <div>
          <button onClick={() => {
            close();
            if (Date.now() < end) { show(null); play(target); }
          }}>{target.kind === "RADIO" ? t("Listen now") : t("Watch now")}</button>
          <button onClick={close}>{t("Dismiss")}</button>
        </div>
      </div>
    ) : station && <ProgrammeSchedule channel={station} programmes={items} now={now} earlier={earlier}
      onEarlier={p => { show(null); playEarlier?.(station, p); }}
      reminder={saved} onClose={close} onPick={pick} />}
  </div>;
  return {
    panel, key, show, reset: () => { show(null); save(null); },
    label: saved ? t("Reminder at {time}", { time: formatTime(saved.startsAt) }) : "",
  };
}

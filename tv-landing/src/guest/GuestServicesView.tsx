import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { isBack } from "../utils/mediaUrl";
import { TileFrame, type TileViewProps } from "../views/TileListView";
import type { RoomCommand, RoomState } from "./roomTv";
import { SetupTvView } from "./SetupTvView";
import { useRoomState } from "./useRoomState";
import "./guest.css";

const pad = (n: number) => String(n).padStart(2, "0");
const hhmm = (iso: string) => { const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

/** The next h:m on the hotel's wall clock (the TV's timezone), judged by server time; always within 24 hours. */
export function nextWakeAt(h: number, m: number, serverNow: number): string {
  const d = new Date(serverNow);
  d.setHours(h, m, 0, 0);
  if (d.getTime() <= serverNow) d.setDate(d.getDate() + 1);
  return d.toISOString();
}

/** A remote-controlled value: `inc`/`dec` keys step it; other keys fall through to the row navigation. */
function Dial({ role, label, value, min, max, row, inc, dec, step, text, children }: {
  role: "spinbutton" | "slider"; label: string; value: number; min: number; max: number; row: string;
  inc: string; dec: string; step(d: 1 | -1): void; text: string; children: ReactNode;
}) {
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const d = e.key === inc ? 1 : e.key === dec ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    step(d);
  };
  return (
    <div role={role} aria-label={label} aria-valuenow={value} aria-valuemin={min} aria-valuemax={max} aria-valuetext={text}
      tabIndex={0} data-row={row} className="gs-dial" onKeyDown={onKeyDown}>{children}</div>
  );
}

function Survey({ survey, send }: { survey: NonNullable<RoomState["survey"]>; send(answers: number[]): void }) {
  const [answers, setAnswers] = useState(() => survey.questions.map(() => 0));
  return (
    <section className="gs-section" aria-label="Tell us about your stay">
      <h2 className="gs-heading">Tell us about your stay</h2>
      {survey.questions.map((q, i) => (
        <div key={i} className="gs-question">
          <p>{q}</p>
          <Dial role="slider" label={q} value={answers[i]} min={1} max={5} row={`q${i}`} inc="ArrowRight" dec="ArrowLeft"
            text={answers[i] ? `${answers[i]} of 5 stars` : "Not answered"}
            step={(d) => setAnswers((a) => a.map((v, j) => (j === i ? Math.min(5, Math.max(1, v + d)) : v)))}>
            <span className="gs-stars" aria-hidden>{"★".repeat(answers[i])}<span className="gs-stars__off">{"☆".repeat(5 - answers[i])}</span></span>
          </Dial>
        </div>
      ))}
      <button type="button" className="gs-button" data-row="survey-send" aria-label="Send feedback" onClick={() => send(answers)}>Send</button>
    </section>
  );
}

/** Guest services on the room TV: requests to the front desk, the wake-up call and the stay survey, all by remote. */
export function GuestServicesView(p: TileViewProps) {
  const { state, paired, clockOffsetMs, act } = useRoomState();
  const [setup, setSetup] = useState(false);
  const [confirm, setConfirm] = useState<{ id: string; title: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [thanked, setThanked] = useState(false);
  const [hour, setHour] = useState(7);
  const [minute, setMinute] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const latest = useRef({ confirm });
  latest.current = { confirm };

  const run = async (command: RoomCommand, onOk?: () => void) => {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    const r = await act(command);
    busy.current = false;
    if ("error" in r) setError(r.error);
    else onOk?.();
  };

  // Remote navigation: Up/Down between rows, Left/Right within a row, OK presses. Bubble phase, so the room overlay wins.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (isBack(e.key) || e.key === "Back") {
        e.preventDefault();
        if (latest.current.confirm) setConfirm(null);
        else document.querySelector<HTMLAnchorElement>("a.tv-sub-back")?.click();
        return;
      }
      const all = Array.from(root.current?.querySelectorAll<HTMLElement>("[data-row]") ?? []);
      if (!all.length) return;
      const rows: HTMLElement[][] = [];
      all.forEach((el, i) => (i && all[i - 1].dataset.row === el.dataset.row ? rows[rows.length - 1].push(el) : rows.push([el])));
      const active = document.activeElement as HTMLElement;
      const r = rows.findIndex((row) => row.includes(active));
      const c = r < 0 ? 0 : rows[r].indexOf(active);
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        const next = r < 0 ? rows[0] : rows[r + (e.key === "ArrowUp" ? -1 : 1)];
        next?.[Math.min(c, next.length - 1)].focus();
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        (r < 0 ? rows[0][0] : rows[r][c + (e.key === "ArrowLeft" ? -1 : 1)])?.focus();
      } else if (["Enter", "Select", "OK"].includes(e.key)) {
        if (!e.repeat && r >= 0 && active.tagName === "BUTTON") active.click();
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Keep the remote's focus inside the screen as sections appear and disappear.
  useEffect(() => {
    if (root.current && !root.current.contains(document.activeElement)) root.current.querySelector<HTMLElement>("[data-row]")?.focus();
  });

  if (setup) return <SetupTvView onDone={() => setSetup(false)} onCancel={() => setSetup(false)} />;

  let body: ReactNode;
  if (!paired) {
    body = (
      <>
        <p className="gs-copy">This TV isn't set up for guest services yet. The front desk can set it up.</p>
        <button type="button" className="gs-button" data-row="setup" onClick={() => setSetup(true)}>Set up this TV</button>
      </>
    );
  } else if (!state) {
    body = <p className="gs-copy" role="status">Loading…</p>;
  } else if (!state.occupied) {
    body = <p className="gs-copy">Guest services open when you check in.</p>;
  } else if (confirm) {
    body = (
      <div className="gs-confirm">
        <p className="gs-confirm__title">Send “{confirm.title}” to the front desk?</p>
        <div className="gs-row">
          <button type="button" className="gs-button" data-row="confirm"
            onClick={() => void run({ type: "request", optionId: confirm.id }).then(() => setConfirm(null))}>Send</button>
          <button type="button" className="gs-button" data-row="confirm" onClick={() => setConfirm(null)}>Back</button>
        </div>
      </div>
    );
  } else {
    const requests = [...state.requests].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const call = state.wakeUp && (state.wakeUp.state === "upcoming" || state.wakeUp.state === "ringing") ? state.wakeUp : null;
    body = (
      <>
        <section className="gs-section" aria-label="Requests">
          <h2 className="gs-heading">Requests</h2>
          {state.options.length === 0 ? <p className="gs-note">No requests are available right now.</p> : (
            <div className="gs-row gs-row--wrap">
              {state.options.map((o) => (
                <button key={o.id} type="button" className="gs-card" data-row="options" onClick={() => setConfirm(o)}>{o.title}</button>
              ))}
            </div>
          )}
          {requests.length > 0 && (
            <>
              <h3 className="gs-subheading">My requests</h3>
              <ul className="gs-list">
                {requests.map((r) => (
                  <li key={r.id} className="gs-list__item">
                    <span>{r.title}</span>
                    <span className={`gs-status${r.doneAt ? " gs-status--done" : ""}`}>{r.doneAt ? "Done" : "Sent"}</span>
                    {!r.doneAt && (
                      <button type="button" className="gs-button gs-button--small" data-row={`req-${r.id}`} aria-label="Cancel"
                        onClick={() => void run({ type: "cancel", id: r.id })}>Cancel</button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <section className="gs-section" aria-label="Wake-up call">
          <h2 className="gs-heading">Wake-up call</h2>
          {call && (
            <div className="gs-row">
              <p className="gs-copy">Wake-up call set for {hhmm(call.snoozedUntil ?? call.at)}</p>
              <button type="button" className="gs-button gs-button--small" data-row="wake-current" onClick={() => void run({ type: "wake", at: null })}>Clear</button>
            </div>
          )}
          <div className="gs-row">
            <Dial role="spinbutton" label="Hour" value={hour} min={0} max={23} row="wake" inc="ArrowUp" dec="ArrowDown" text={pad(hour)}
              step={(d) => setHour((h) => (h + d + 24) % 24)}>{pad(hour)}</Dial>
            <span className="gs-colon" aria-hidden>:</span>
            <Dial role="spinbutton" label="Minute" value={minute} min={0} max={55} row="wake" inc="ArrowUp" dec="ArrowDown" text={pad(minute)}
              step={(d) => setMinute((m) => (m + d * 5 + 60) % 60)}>{pad(minute)}</Dial>
            <button type="button" className="gs-button" data-row="wake" aria-label="Set wake-up call"
              onClick={() => void run({ type: "wake", at: nextWakeAt(hour, minute, Date.now() + clockOffsetMs) })}>Set</button>
          </div>
          <p className="gs-note">Leave the TV on so it can ring. If you don't answer, the front desk is told.</p>
        </section>

        {thanked ? (
          <section className="gs-section"><p className="gs-copy">Thank you for your feedback.</p></section>
        ) : state.survey && (
          <Survey key={state.survey.id} survey={state.survey} send={(answers) => {
            if (answers.includes(0)) return setError("Answer every question.");
            void run({ type: "survey", surveyId: state.survey!.id, answers }, () => setThanked(true));
          }} />
        )}
      </>
    );
  }

  return (
    <TileFrame {...p}>
      <div ref={root} className="gs">
        {error && <p className="room-overlay__error gs-error" role="alert">{error}</p>}
        {body}
      </div>
    </TileFrame>
  );
}

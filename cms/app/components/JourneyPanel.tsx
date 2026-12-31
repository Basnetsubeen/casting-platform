"use client";
import { Cast, ChevronDown, MonitorPlay, SlidersHorizontal, Tv, Wifi } from "lucide-react";
import css from "./journeyPanel.module.css";

const icons = { wifi: Wifi, cast: Cast, launch: MonitorPlay, iptv: Tv, room: SlidersHorizontal };
const actions = {
  wifi: "Refresh active sessions and resubmit the access list",
  cast: "Recheck the casting proxy with the same pairing",
  launch: "Receiver reports are read-only",
  iptv: "Retry stream startup for the requested channel",
  room: "Read the device state again without resending the command",
};
type Path = {
  id: keyof typeof icons;
  name: string;
  stage: string;
  status: string;
  advice: string;
  confirmed: number;
  failed: number;
  slow: number;
  pending: number;
  unconfirmed: number;
  timedOut?: number;
  retried: number;
  restored: number;
  p95: number | null;
};
export type JourneyReport = { paths: Path[]; retryEnabled: boolean };
const time = (ms: number | null) =>
  ms === null ? "—" : ms < 1000 ? ms + " ms" : (ms / 1000).toFixed(1) + " s";

export function JourneyPanel({ report }: { report: JourneyReport }) {
  return (
    <div className={css.panel}>
      <div className={css.intro}>
        <b>Guest journeys, Last 15 minutes</b>
        <span data-active={report.retryEnabled}>
          Automatic retries {report.retryEnabled ? "enabled" : "paused"}
        </span>
      </div>
      {report.paths.map((p) => {
        const Icon = icons[p.id];
        const risk =
          p.failed > 0 ||
          p.retried > p.restored ||
          p.status === "Check devices" ||
          p.status === "Check dependency" ||
          p.status === "Missing confirmations" ||
          p.status === "Slow confirmations";
        return (
          <details key={p.id} className={css.path} data-risk={risk}>
            <summary>
              <span className={css.name}>
                <Icon size={21} aria-hidden />
                {p.name}
              </span>
              <span className={css.stage}>{p.stage}</span>
              <span className={css.status} data-good={p.status === "Confirmed" && !risk}>
                {p.status}
              </span>
              <span className={css.count}>{p.confirmed.toLocaleString()} confirmed</span>
              <ChevronDown aria-hidden size={18} />
            </summary>
            <dl>
              {Object.entries({
                Failed: p.failed,
                "Awaiting feedback": p.pending,
                Unconfirmed: p.unconfirmed,
                ...(p.timedOut !== undefined && { "Of these, timed out": p.timedOut }),
                Slow: p.slow,
                "95th percentile": time(p.p95),
                "Retries succeeded": p.restored + " / " + p.retried,
              }).map(([label, n]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{n}</dd>
                </div>
              ))}
            </dl>
            <p>{p.advice}</p>
            <p>
              <b>Recovery</b>, {actions[p.id]}
            </p>
          </details>
        );
      })}
      <p>
        Confirmation covers the step shown. Timeouts are part of the unconfirmed count. Only a matching response confirms recovery. Timing includes only confirmed
        journeys. A successful retry records the service response.
      </p>
      {!report.paths.some((p) => p.id === "launch") && (
        <p>Receiver reporting is off. Casting confirms discovery authorisation only.</p>
      )}
    </div>
  );
}

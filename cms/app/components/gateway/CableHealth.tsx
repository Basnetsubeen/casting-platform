"use client";

import { useState } from "react";
import { Cable, ShieldAlert, ShieldCheck } from "lucide-react";
import { ROLES, type State } from "../../lib/gateway";
import s from "./cable.module.css";

const number = (id: string) => id.slice(-1);
export default function CableHealth({ current, stale }: { current: State; stale: boolean }) {
  const [selected, select] = useState("");
  const guard = current.loopGuard;
  const rows = guard?.rows ?? [];
  const ports = current.config.ports;
  const live = !stale && !current.simulation && !current.pending && guard?.phase === "live";
  if (!ports.length) return null;
  const selectedId =
    ports.find((p) => p.portId === selected)?.portId ?? rows[0]?.port ?? guard?.checked[0] ?? ports[0]?.portId;
  const find = (id: string) => rows.find((r) => r.port === id || r.peer === id);
  const issue = find(selectedId);
  const checked = guard?.checked.includes(selectedId);
  const summary = current.simulation
    ? "Simulation"
    : stale
      ? "Updates paused"
      : current.pending
        ? "Network trial"
        : guard?.phase === "starting"
          ? "Starting checks"
          : !live
            ? "Checks unavailable"
            : rows.length
              ? rows.length + (rows.length === 1 ? " cable incident" : " cable incidents")
              : guard?.checked.length
                ? guard.checked.length + (guard.checked.length === 1 ? " port checked" : " ports checked")
                : "No active links";
  const guidance = !live
    ? current.simulation
      ? "Physical cable checks run on the appliance."
      : current.pending
        ? "Monitoring resumes after confirmation or rollback."
        : "Live protection is unverified. Check the gateway service before changing cables."
    : issue
      ? issue.status === "protected"
        ? "Protected pair. Remove the cross-connection manually. Neither port was disabled."
        : issue.status === "failed"
          ? "Isolation unverified. Disconnect the loop and inspect the firewall."
          : issue.status === "checking"
            ? "The port remains isolated while the new connection is checked."
            : "Remove the loop, then reconnect port " +
              number(issue.port) +
              " to the intended network. It reopens after three clean checks."
      : checked
        ? "No reciprocal probe returned on this port. Only direct patch cables are tested."
        : "This port was not sampled. Check the link, bridge or bond membership.";
  return (
    <section className={s.rack} id="cables" aria-label="Cable protection">
      <div className={s.heading}>
        <div>
          <Cable size={20} />
          <h2>Cable protection</h2>
        </div>
        <span role="status" data-tone={rows.length ? "alert" : live && guard?.checked.length ? "ready" : "idle"}>
          {summary}
        </span>
      </div>
      <div className={s.grid}>
        {ports.map((p) => {
          const row = find(p.portId);
          const active = guard?.checked.includes(p.portId);
          const state = !live
            ? "Unverified"
            : row
              ? row.status === "protected"
                ? "Protected"
                : row.status === "failed"
                  ? "Check port"
                  : row.peer === p.portId
                    ? "Peer"
                    : row.status === "checking"
                      ? "Verifying"
                      : "Isolated"
              : active
                ? "Checked"
                : "Unprobed";
          return (
            <button
              type="button"
              key={p.portId}
              aria-pressed={selectedId === p.portId}
              onClick={() => select(p.portId)}
              data-tone={row ? "alert" : live && active ? "ready" : "idle"}
            >
              <b>Port {number(p.portId)}</b>
              <svg viewBox="0 0 72 48" aria-hidden="true">
                <path
                  d="M3 3h66v34H51v8H21v-8H3z"
                  stroke="currentColor"
                  strokeWidth="2"
                  fill="#0d1825"
                  strokeLinejoin="round"
                />
                {Array.from({ length: 8 }, (_, i) => (
                  <path key={i} d={`M${15 + i * 6} 7v9`} stroke="#e3b978" strokeWidth="3" />
                ))}
                <circle cx="12" cy="28" r="3" fill="currentColor" />
              </svg>
              <span>{p.name || ROLES[p.role]}</span>
              <small>{state}</small>
            </button>
          );
        })}
      </div>
      <div className={s.note} aria-live="polite">
        {issue || !live || !checked ? <ShieldAlert size={22} /> : <ShieldCheck size={22} />}
        <div>
          <b>{issue ? "Ports " + number(issue.port) + " ↔ " + number(issue.peer) : "Port " + number(selectedId)}</b>
          <p>{guidance}</p>
        </div>
        {live && issue?.status === "checking" ? (
          <label>
            {issue.clean} / 3 checks
            <progress max="3" value={issue.clean} />
          </label>
        ) : (
          !!guard?.sampledAt && <time>Last scan · {new Date(guard.sampledAt).toLocaleTimeString()}</time>
        )}
      </div>
    </section>
  );
}

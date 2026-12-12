"use client";

import { useEffect, useState } from "react";
import { api } from "../lib/api";

import { useCmsAuth } from "../providers/CmsAuthProvider";

type Attempt = { startedAt: string; finishedAt: string; outcome: "succeeded" | "failed" };
type Verification = {
  id: string; status: "queued" | "running" | "succeeded" | "failed"; actor: { username: string };
  requestedAt: string; finishedAt?: string; message?: string;
};
const verificationLabels = { queued: "Queued", running: "Verifying…", succeeded: "Verified", failed: "Verification failed" };
type BackupRun = Attempt & { archiveAvailable?: boolean; verification?: Verification; id: string; source: "manual" | "automatic" | "unknown"; actor?: { username: string } | null };
type BackupAlert = { kind: "failed" | "overdue"; since: string };
type BackupStatus = { available: false } | {
  available: true;
  observedAt: string;
  configured: boolean;
  runningSince: string | null;
  lastAttempt: Attempt | null;
  lastSuccessAt: string | null;
  overdueAt: string | null;
  alerts: BackupAlert[];
};

const alertCopy = {
  failed: "The last backup attempt failed. Review the appliance backup journal.",
  overdue: "Backup overdue. No successful backup within 30 hours.",
};

function Time({ value }: { value: string | null }) {
  if (!value) return <>—</>;
  return <time dateTime={value}>{new Date(value).toLocaleString(undefined, {
    dateStyle: "medium", timeStyle: "short",
  })}</time>;
}

export default function BackupStatusPanel({ token }: { token: string }) {
  const [report, setReport] = useState<BackupStatus | null>(null);
  const { can } = useCmsAuth();
  const manage = can("backups.manage");
  const [runs, setRuns] = useState<BackupRun[] | null>(null);
  const [historyError, setHistoryError] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [requested, setRequested] = useState(false);
  const [message, setMessage] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  const [startingVerification, setStartingVerification] = useState<string | null>(null);
  const [verificationError, setVerificationError] = useState<{ id: string; message: string } | null>(null);
  const verifying = runs?.some(row => ["queued", "running"].includes(row.verification?.status ?? "")) ?? false;

  async function verifyRestore(id: string) {
    setStartingVerification(id);
    setVerificationError(null);
    try {
      await api(token, `/api/ops/backups/${encodeURIComponent(id)}/verify`, { method: "POST" });
    } catch (error) {
      setVerificationError({ id, message: error instanceof Error ? error.message : "Verification request failed." });
    } finally {
      setRefreshKey(k => k + 1);
      setStartingVerification(null);
    }
  }

  async function runNow() {
    setSubmitting(true);
    try {
      await api(token, "/api/ops/backups", { method: "POST" });
      setRequested(true);
      setMessage("Backup requested.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Backup request failed.");
    } finally {
      setSubmitting(false);
      setRefreshKey(k => k + 1);
    }
  }

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const next = await api<BackupStatus>(token, "/api/ops/backup-status");
        if (live) setReport(next);
      } catch {
        if (live) setReport({ available: false });
      } finally {
        if (live && manage) {
          try {
            const next = await api<BackupRun[]>(token, "/api/ops/backups");
            if (live) { setRuns(next); setHistoryError(false); }
          } catch {
            if (live) setHistoryError(true);
          }
        }
        if (live) timer = setTimeout(refresh, (requested || verifying) ? 2000 : 30_000);
      }
    };
    void refresh();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [token, manage, refreshKey, requested, verifying]);

  useEffect(() => {
    if (!requested) return;
    const timer = setTimeout(() => { setRequested(false); setMessage(""); }, 10000);
    return () => clearTimeout(timer);
  }, [requested]);

  return (
    <section className="panel" aria-labelledby="backup-status-heading" style={{ marginBlock: "24px" }}>
      <div className="panel-head">
        <h2 id="backup-status-heading" className="panel-title">Appliance backups</h2>
        {report?.available===false && <button className="btn" onClick={()=>{setReport(null);setRefreshKey(k=>k+1)}}>Retry backup status</button>}
        {manage && report?.available && <button type="button" className="btn" onClick={runNow}
          disabled={!report?.available || !report.configured || !!report.runningSince || submitting || requested}>
          {submitting ? "Requesting…" : "Run backup now"}
        </button>}
      </div>
      <div style={{ padding: "0 16px 12px" }}>
        {manage && message && <p role="status">{message}</p>}
        {report === null && <p role="status">Loading backup status…</p>}
        {report?.available === false && <p className="notice">The backup service is unreachable. Check the appliance service before starting a backup.</p>}
        {report?.available && !report.configured && <p>Scheduled backups need appliance configuration.</p>}
        {report?.available && report.configured && (
          <>
            {report.alerts.length > 0 && (
              <div className="notice notice-error" role="alert">
                <ul style={{ marginBlock: 0, paddingInlineStart: "20px" }}>
                  {report.alerts.map(({ kind }) => <li key={kind}>{alertCopy[kind]}</li>)}
                </ul>
              </div>
            )}
            {report.runningSince && <p role="status">Backup running since <Time value={report.runningSince} />.</p>}
            <dl style={{ display: "grid", gridTemplateColumns: "max-content 1fr", columnGap: "16px", rowGap: "6px" }}>
              <dt>Last successful backup</dt>
              <dd style={{ margin: 0 }}>{report.lastSuccessAt ? <Time value={report.lastSuccessAt} /> : "None yet"}</dd>
              <dt>Last completed attempt</dt>
              <dd style={{ margin: 0 }}>{report.lastAttempt ? (
                <>{report.lastAttempt.outcome === "succeeded" ? "Succeeded" : "Failed"} · <Time value={report.lastAttempt.finishedAt} /></>
              ) : "None yet"}</dd>
              <dt>Overdue threshold</dt>
              <dd style={{ margin: 0 }}><Time value={report.overdueAt} /></dd>
            </dl>
          </>
        )}
        {manage && <details>
          <summary>Backup history</summary>
          {historyError ? <p role="status">Backup history unavailable.</p> :
            runs === null ? <p>Loading history…</p> :
            runs.length === 0 ? <p>No completed backups yet.</p> :
            <div style={{ overflowX: "auto" }}><table>
              <thead><tr><th>Started</th><th>Finished</th><th>Started by</th><th>Result</th><th>Restore verification</th></tr></thead>
              <tbody>{runs.map(run => <tr key={run.id}>
                <td><Time value={run.startedAt} /></td><td><Time value={run.finishedAt} /></td>
                <td>{run.actor?.username ?? (run.source === "automatic" ? "Appliance service" : "Unknown")}</td>
                <td>{run.outcome === "succeeded" ? "Succeeded" : "Failed"}</td>
                <td>
                  {run.verification && <div role="status">
                    <strong>{verificationLabels[run.verification.status]}</strong>
                    <div>Requested by {run.verification.actor.username} · <Time value={run.verification.requestedAt} /></div>
                    {run.verification.finishedAt && <div>Finished <Time value={run.verification.finishedAt} /></div>}
                    {run.verification.message && <div>{run.verification.message}</div>}
                  </div>}
                  {run.outcome === "succeeded" && (run.archiveAvailable
                    ? <button type="button" className="btn" disabled={!!startingVerification || verifying}
                        onClick={() => verifyRestore(run.id)}>
                        {startingVerification === run.id ? "Requesting…" : "Verify restore"}
                      </button>
                    : <span>Archive unavailable</span>)}
                  {verificationError?.id === run.id && <span role="alert">{verificationError.message}</span>}
                </td>
              </tr>)}</tbody>
            </table></div>}
        </details>}
      </div>
    </section>
  );
}

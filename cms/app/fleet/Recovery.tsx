import { ArchiveRestore, ChevronRight } from "lucide-react";

export type RecoveryStatus = "verified" | "untested" | "incident" | "unknown";
export type Recovery = {
  observedAt: string | null;
  configured: boolean;
  lastSuccessAt: string | null;
  overdueAt: string | null;
  runningSince: string | null;
  failed: boolean;
  overdue: boolean;
  archive: "available" | "missing" | "unknown";
  restore: "untested" | "queued" | "running" | "succeeded" | "failed";
  testedAt: string | null;
};
export const recoveryLabels = {
  incident: "Backup or restore alert",
  unknownRecovery: "No visibility",
  untested: "Awaiting verification",
  verified: "Restore verified",
};
type Filter = keyof typeof recoveryLabels;
const filters = Object.keys(recoveryLabels) as Filter[];
export type RecoveryCounts = Partial<Record<Filter, number>>;
const when = (time: string | null) => time ? new Date(time).toLocaleString(undefined, {
  day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
}) : "—";

export function RecoveryFilters({ counts, current, select }: {
  counts: RecoveryCounts & { online: number }; current: string; select: (key: string) => void;
}) {
  if (counts.verified === undefined) return null;
  return <section className="fl-recovery" aria-label="Backup and restore coverage">
    <div className="fr-legend">
      <strong><ArchiveRestore size={18} /> Backup &amp; restore</strong>
      <small>{counts.online.toLocaleString()} reporting hotels</small>
      <div className="fr-scale" aria-hidden="true">{filters.map(key =>
        <span key={key} className={"fr-" + key} style={{ flex: counts[key] ?? 0 }} />)}</div>
    </div>
    <div className="fr-options">{filters.map(key =>
      <button key={key} type="button" className={"fr-" + key} aria-pressed={current === key}
        onClick={() => select(current === key ? "all" : key)}>
        <strong>{(counts[key] ?? 0).toLocaleString()}<ChevronRight size={15} /></strong>
        {recoveryLabels[key]}
      </button>)}</div>
  </section>;
}

export function RecoveryBadge({ status }: { status?: RecoveryStatus | null }) {
  const key = !status || status === "unknown" ? "unknownRecovery" : status;
  return <span className={"fr-badge fr-" + key}>{recoveryLabels[key]}</span>;
}

function guidance(r?: Recovery) {
  if (!r) return "No backup report yet. Check the property reporter version and next heartbeat.";
  if (!r.observedAt) return "Backup status is missing or stale. Check the backup health timer on the appliance.";
  if (!r.configured) return "Backups are off. Configure a destination on the appliance.";
  const alerts = [
    r.failed && "The last backup failed.",
    r.overdue && "A backup is overdue.",
    r.archive === "missing" && "The latest archive is missing.",
    r.restore === "failed" && "The latest archive failed its restore test.",
  ].filter(Boolean);
  if (alerts.length) return alerts.join(" ") + " Review backup history at the property.";
  if (!r.lastSuccessAt) return "Waiting for the first successful backup.";
  if (r.archive === "unknown" || !r.overdueAt) return "Check the latest backup record and archive at the property.";
  if (r.restore === "queued" || r.restore === "running") return "A restore test for the latest archive is " + r.restore + ".";
  if (r.restore === "succeeded" && r.testedAt && Date.parse(r.testedAt) >= Date.parse(r.lastSuccessAt))
    return "The latest available archive passed a restore test.";
  return "Open the property’s backup history and choose Verify restore for its latest archive.";
}

export function RecoveryDetail({ status, report, live }: {
  status?: RecoveryStatus | null; report?: Recovery; live: boolean;
}) {
  return <section className="fl-recovery fr-detail" aria-label="Backup and restore details">
    <div className="fr-legend">
      <strong><ArchiveRestore size={18} /> Backup &amp; restore</strong>
      {live ? <RecoveryBadge status={status} /> : <small>Historical · no current report</small>}
    </div>
    <div className="fr-body">
      <p>{live ? guidance(report) : "Reconnect the property to check current backup and restore status."}</p>
      {report?.observedAt && <dl>
        <div><dt>Last successful backup</dt><dd>{when(report.lastSuccessAt)}</dd></div>
        <div><dt>{report.runningSince ? "Backup started" : "Next deadline"}</dt>
          <dd>{when(report.runningSince ?? report.overdueAt)}</dd></div>
        <div><dt>Latest archive test</dt>
          <dd>{report.restore === "untested" ? "No result" : report.restore + (report.testedAt ? " · " + when(report.testedAt) : "")}</dd></div>
        <div><dt>Monitor checked</dt><dd>{when(report.observedAt)}</dd></div>
      </dl>}
    </div>
  </section>;
}

import { z } from "zod";
import { readHistory, readStatus } from "../backup-status.js";

const time = z.string().datetime({ offset: true }).nullable();
// A deliberately small wire format. Never include a backup record or its actor.
export const recovery = z.object({
  observedAt: time,
  configured: z.boolean(),
  lastSuccessAt: time,
  overdueAt: time,
  runningSince: time,
  failed: z.boolean(),
  archive: z.enum(["available", "missing", "unknown"]),
  restore: z.enum(["untested", "queued", "running", "succeeded", "failed"]),
  testedAt: time,
}).strict();
type Recovery = z.infer<typeof recovery>;

function unavailable(): Recovery {
  return { observedAt: null, configured: false, lastSuccessAt: null, overdueAt: null,
    runningSince: null, failed: false, archive: "unknown", restore: "untested", testedAt: null };
}

export function classifyRecovery(input: Recovery | undefined, captured: number) {
  if (!input) return { recoveryStatus: null };
  const invalidTime = [input.observedAt, input.lastSuccessAt, input.overdueAt, input.runningSince, input.testedAt]
    .some(t => t && !Number.isFinite(Date.parse(t)));
  const stale = invalidTime || !input.observedAt || captured - Date.parse(input.observedAt) > 900000 ||
    [input.observedAt, input.lastSuccessAt, input.runningSince, input.testedAt]
      .some(t => t && Date.parse(t) > captured + 60000);
  const info = stale ? unavailable() : input;
  const overdue = !!info.overdueAt && captured >= Date.parse(info.overdueAt);
  const incident = info.failed || overdue || info.archive === "missing" || info.restore === "failed";
  const verified = info.restore === "succeeded" && info.lastSuccessAt && info.testedAt &&
    Date.parse(info.testedAt) >= Date.parse(info.lastSuccessAt);
  const recoveryStatus = !info.configured ? "unknown" : incident ? "incident" :
    !info.overdueAt || (info.lastSuccessAt && info.archive === "unknown") ? "unknown" :
    info.archive === "available" && verified ? "verified" : "untested";
  return { recoveryStatus, recovery: { ...info, overdue } };
}

export async function readRecovery(path = process.env.CASTING_BACKUP_STATUS_PATH ??
  "/run/casting-backup-status/status.json", now = Date.now()): Promise<Recovery> {
  const report = await readStatus(path, now);
  if (!report.available) return unavailable();
  const summary: Recovery = {
    ...unavailable(), observedAt: report.observedAt, configured: report.configured,
    lastSuccessAt: report.lastSuccessAt, overdueAt: report.overdueAt,
    runningSince: report.runningSince, failed: report.alerts.some(a => a.kind === "failed"),
  };
  if (!report.configured || !report.lastSuccessAt) return summary;
  try {
    const latest = (await readHistory(path)).find(r => r.outcome === "succeeded");
    // History and status are written separately. Do not credit a different archive.
    if (!latest || Date.parse(latest.finishedAt) !== Date.parse(report.lastSuccessAt)) return summary;
    summary.archive = latest.archiveAvailable === undefined ? "unknown" :
      latest.archiveAvailable ? "available" : "missing";
    summary.restore = latest.verification?.status ?? "untested";
    summary.testedAt = latest.verification?.finishedAt ?? null;
  } catch {
    // Missing or malformed history must not drop device heartbeats or erase backup alerts.
  }
  return summary;
}

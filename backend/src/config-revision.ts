import { createHash } from "node:crypto";

// Derive a stable revision from editable fields. Heartbeats and delivery
// counters must not invalidate a draft that an operator is still editing.
export const configRevision = (...fields: unknown[]) =>
  createHash("sha256").update(JSON.stringify(fields)).digest("hex");

export function staleConfig(req: { query: unknown }, revision: string) {
  const seen = (req.query as { revision?: unknown }).revision;
  // Older integrations do not yet supply a revision.
  return seen !== undefined && seen !== revision;
}

export const conflictMessage = "Another operator changed these settings. Reload and review the current version before trying again.";

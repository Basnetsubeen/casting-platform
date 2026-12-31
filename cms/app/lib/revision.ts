export function revisionQuery(record: { revision?: string }) {
  return record.revision ? "?revision=" + encodeURIComponent(record.revision) : "";
}

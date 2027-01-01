import { saveFile } from "./save-file";

/** Export only columns chosen by the caller. Never serialize an API response. */
export function networkReport(file: string, rows: (string | number | null | undefined)[][]) {
  const cell = (value: string | number | null | undefined) => {
    const text = String(value ?? "");
    const prefix = typeof value === "string" && /^\s*[=+@-]/.test(text) ? "'" : "";
    return '"' + prefix + text.replaceAll('"','""') + '"';
  };
  const csv = rows.map(row => row.map(cell).join(",")).join("\r\n");
  saveFile(file + "-" + new Date().toISOString().slice(0,10) + ".csv", "\uFEFF" + csv, "text/csv;charset=utf-8");
}

/** Export only columns chosen by the caller. Never serialize an API response. */
export function networkReport(file: string, rows: (string | number | null | undefined)[][]) {
  const cell = (value: string | number | null | undefined) => {
    const text = String(value ?? "");
    const prefix = typeof value === "string" && /^\s*[=+@-]/.test(text) ? "'" : "";
    return '"' + prefix + text.replaceAll('"','""') + '"';
  };
  const csv = rows.map(row => row.map(cell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\uFEFF",csv],{type:"text/csv;charset=utf-8"}));
  const a = document.createElement("a");
  a.href = url;
  a.download = file + "-" + new Date().toISOString().slice(0,10) + ".csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url),30000);
}

import { duration, type CodeRow } from "./shared";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function validity(c: CodeRow, planMinutes: number | undefined): string {
  if (c.kind === "SHARED" && c.validUntil) return `Valid until ${new Date(c.validUntil).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`;
  return planMinutes ? `${duration(planMinutes)} from first sign-in` : "";
}

/** Prints one card per code, two columns on A4, from a hidden frame (no pop-up to block). */
export function printCards(codes: CodeRow[], info: { hotelName: string; networkName: string }, planMinutes: Map<string, number>) {
  document.getElementById("wifi-print-frame")?.remove();
  const frame = document.createElement("iframe");
  frame.id = "wifi-print-frame";
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;right:0;bottom:0";
  document.body.appendChild(frame);
  const win = frame.contentWindow!;
  const cards = codes
    .map(
      (c) => `<div class="card">
  <div class="hotel">${esc(info.hotelName)}</div>
  ${info.networkName ? `<div class="row"><span>Wi-Fi</span><b>${esc(info.networkName)}</b></div>` : ""}
  <div class="row"><span>Access code</span></div>
  <div class="code">${esc(c.code)}</div>
  <div class="small">${esc(validity(c, planMinutes.get(c.planId)))}</div>
</div>`,
    )
    .join("");
  win.document.write(`<!doctype html><html><head><title>Wi-Fi codes</title><style>
@page { size: A4; margin: 12mm; }
body { margin: 0; font: 14px system-ui, -apple-system, "Segoe UI", sans-serif; color: #111; }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6mm; }
.card { border: 1px dashed #999; border-radius: 3mm; padding: 6mm; break-inside: avoid; }
.hotel { font-size: 16px; font-weight: 600; margin-bottom: 4mm; }
.row { display: flex; gap: 8px; color: #444; }
.row b { color: #111; font-weight: 500; }
.code { font: 600 26px ui-monospace, Menlo, Consolas, monospace; letter-spacing: 0.12em; margin: 2mm 0 3mm; }
.small { font-size: 12px; color: #555; }
</style></head><body><div class="grid">${cards}</div></body></html>`);
  win.document.close();
  win.focus();
  win.print();
}

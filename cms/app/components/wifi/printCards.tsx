import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QRCodeSVG } from "qrcode.react";
import { joinCode } from "../../lib/meetings";
import { duration, type CodeRow } from "./shared";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function validity(c: CodeRow, planMinutes: number | undefined): string {
  if (c.kind === "SHARED" && c.validUntil) return `Valid until ${new Date(c.validUntil).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`;
  return planMinutes ? `${duration(planMinutes)} from first sign-in` : "";
}

/** Prints a page from a hidden frame, so there is no pop-up to block. */
function printPage(html: string) {
  document.getElementById("wifi-print-frame")?.remove();
  const frame = document.createElement("iframe");
  frame.id = "wifi-print-frame";
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;right:0;bottom:0";
  document.body.appendChild(frame);
  const win = frame.contentWindow!;
  win.document.write(html);
  win.document.close();
  win.focus();
  win.print();
}

/** Drawn off screen, then copied into the page that is printed. */
function qr(value: string) {
  const box = document.createElement("div"), root = createRoot(box);
  flushSync(() => root.render(<QRCodeSVG value={value} level="M" />));
  const drawing = box.innerHTML;
  root.unmount();
  return drawing;
}

/** Prints one card per code, two columns on A4. */
export function printCards(codes: CodeRow[], info: { hotelName: string; networkName: string; join?: string | null }, planMinutes: Map<string, number>) {
  const name = info.join || info.networkName;
  const cards = codes
    .map(
      (c) => `<div class="card">
  <div class="hotel">${esc(info.hotelName)}</div>
  ${name ? `<div class="row"><span>Wi-Fi</span><b>${esc(name)}</b></div>` : ""}
  ${info.join && c.code.length >= 8 ? qr(joinCode(info.join, c.code)) : ""}
  <div class="row"><span>${info.join && c.code.length >= 8 ? "Wi-Fi password" : "Access code"}</span></div>
  <div class="code">${esc(c.code)}</div>
  <div class="small">${esc(validity(c, planMinutes.get(c.planId)))}</div>
</div>`,
    )
    .join("");
  printPage(`<!doctype html><html><head><title>Wi-Fi codes</title><style>
@page { size: A4; margin: 12mm; }
body { margin: 0; font: 14px system-ui, -apple-system, "Segoe UI", sans-serif; color: #111; }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6mm; }
.card { border: 1px dashed #999; border-radius: 3mm; padding: 6mm; break-inside: avoid; }
.hotel { font-size: 16px; font-weight: 600; margin-bottom: 4mm; }
.card svg { float: right; width: 26mm; height: 26mm; }
.row { display: flex; gap: 8px; color: #444; }
.row b { color: #111; font-weight: 500; }
.code { font: 600 26px ui-monospace, Menlo, Consolas, monospace; letter-spacing: 0.12em; margin: 2mm 0 3mm; }
.small { font-size: 12px; color: #555; }
</style></head><body><div class="grid">${cards}</div></body></html>`);
}

/** One A4 page for the door of a meeting room. `qr` is a drawing this app made. */
export function printPoster(p: { hotel: string; network: string; title: string; place: string; time: string; code: string; qr: string }) {
  printPage(`<!doctype html><html><head><title>${esc(p.title)}</title><style>
@page { size: A4; margin: 18mm; }
body { margin: 0; font: 20px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: #111; }
h1 { margin: 22mm 0 4mm; font-size: 52px; line-height: 1.1; font-weight: 600; text-wrap: balance; overflow-wrap: anywhere; }
p { margin: 0; }
.wifi { display: flex; align-items: center; gap: 14mm; margin-top: 22mm; padding-top: 12mm; border-top: 2px solid #111; }
.wifi svg { width: 58mm; height: 58mm; flex: none; }
.code { margin: 2mm 0 6mm; font: 600 44px ui-monospace, Menlo, Consolas, monospace; letter-spacing: 0.06em; overflow-wrap: anywhere; }
.name { font-weight: 600; }
</style></head><body><p>${esc(p.hotel)}</p><h1>${esc(p.title)}</h1><p>${esc(p.place)}</p><p>${esc(p.time)}</p>
<div class="wifi">${p.qr}<div>${p.network ? `<p>1. Join the Wi-Fi</p><p class="name">${esc(p.network)}</p><br><p>2. Enter this code</p>` : "<p>Wi-Fi code</p>"}<p class="code">${esc(p.code)}</p></div></div></body></html>`);
}

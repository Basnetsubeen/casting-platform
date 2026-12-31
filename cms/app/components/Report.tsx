"use client";

import { ChartColumn, Printer, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/** Prints the report alone, from a page of its own, wherever it was opened from. */
async function print(sheet: HTMLElement, title: string) {
  const frame = document.createElement("iframe"), was = document.title;
  frame.title = title; frame.style.cssText = "position:fixed;left:-9999px;width:794px;height:1123px;border:0";
  document.body.append(frame);
  const doc = frame.contentDocument!, win = frame.contentWindow!;
  doc.documentElement.lang = document.documentElement.lang; doc.documentElement.className = document.documentElement.className; doc.body.className = document.body.className;
  const styles = [...document.querySelectorAll('link[rel="stylesheet"], style')].map((n) => doc.importNode(n, true));
  const ready = Promise.all(styles.filter((n) => n instanceof HTMLLinkElement || n.nodeName === "LINK").map((n) => new Promise((ok) => { n.addEventListener("load", ok); n.addEventListener("error", ok); })));
  const scope = doc.createElement("div");
  scope.className = sheet.closest(".console")?.className ?? ""; scope.append(doc.importNode(sheet, true));
  doc.head.append(...styles); doc.body.append(scope);
  await Promise.race([ready, new Promise((ok) => setTimeout(ok, 5000))]);
  win.addEventListener("afterprint", () => { document.title = was; frame.remove(); });
  // Browsers name the PDF after the page.
  document.title = title;
  win.focus(); win.print();
}

/** A button that opens a report with its charts, to read, print or save as a PDF. */
export default function Report({ title, sub, disabled, className = "btn btn-sm", label = "Report with charts", children }: { title: string; sub?: string; disabled?: boolean; className?: string; label?: string; children: () => React.ReactNode }) {
  const [open, show] = useState(false), box = useRef<HTMLDialogElement>(null), sheet = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) box.current!.showModal(); }, [open]);
  return <>
    <button type="button" className={className} disabled={disabled} onClick={() => show(true)}><ChartColumn size={16} aria-hidden /> {label}</button>
    {open && createPortal(<dialog ref={box} className="rp" aria-label={title} onClose={() => show(false)} onKeyDown={(e) => e.stopPropagation()}>
      <div className="rp-tools"><button type="button" className="btn btn-primary" onClick={() => void print(sheet.current!, title)}><Printer size={16} aria-hidden /> Print or save as PDF</button>
        <button type="button" className="icon-btn" aria-label="Close" onClick={() => box.current!.close()}><X size={20} aria-hidden /></button></div>
      <div ref={sheet} className="cx-main rp-sheet"><div className="mr"><header className="mr-head"><h2>{title}</h2>{sub && <p>{sub}</p>}</header>{children()}</div></div>
    </dialog>, document.querySelector(".console") ?? document.body)}
  </>;
}

/** Any chart with a name, beside the line charts. */
export const Chart = ({ title, children }: { title: string; children: React.ReactNode }) => <figure className="lc"><figcaption><strong>{title}</strong></figcaption>{children}</figure>;

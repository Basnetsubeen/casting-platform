import { t } from "../i18n";
import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import type { PublicMedia } from "../types/tvHome";
import { isBack, mediaUrl } from "../utils/mediaUrl";
import { TileFrame, type TileViewProps } from "../components/TileFrame";

// pdf.js is large: load it only when a guest opens a document, never with the TV home.
const loadPdfjs = async () => {
  const [pdfjs, worker] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs;
};

function Reader({ doc: m, onClose }: { doc: PublicMedia; onClose: () => void }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [failed, setFailed] = useState(false);
  const [page, setPage] = useState(1);
  const canvas = useRef<HTMLCanvasElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let task: { promise: Promise<PDFDocumentProxy>; destroy: () => Promise<void> } | null = null;
    let gone = false;
    loadPdfjs()
      .then((pdfjs) => {
        if (gone) return;
        task = pdfjs.getDocument({ url: mediaUrl(m.url) });
        return task.promise.then((d) => { if (!gone) setPdf(d); });
      })
      .catch(() => { if (!gone) setFailed(true); });
    return () => {
      gone = true;
      void task?.destroy(); // also destroys the loaded document
    };
  }, [m.url]);

  useEffect(() => {
    if (!pdf || !canvas.current) return;
    const c = canvas.current;
    let render: RenderTask | null = null;
    let gone = false;
    pdf.getPage(page).then((pg) => {
      if (gone) return;
      const base = pg.getViewport({ scale: 1 });
      const viewport = pg.getViewport({ scale: (scroller.current?.clientWidth || base.width) / base.width });
      c.width = Math.floor(viewport.width);
      c.height = Math.floor(viewport.height);
      render = pg.render({ canvas: c, viewport });
      return render.promise;
    }).catch((e: unknown) => {
      if (!gone && (e as { name?: string })?.name !== "RenderingCancelledException") setFailed(true);
    });
    scroller.current?.scrollTo?.(0, 0);
    // A new page cancels the one still drawing.
    return () => { gone = true; render?.cancel(); };
  }, [pdf, page]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = scroller.current;
      if (isBack(e.key)) onClose();
      else if (e.key === "ArrowLeft") setPage((n) => Math.max(n - 1, 1));
      else if (e.key === "ArrowRight") setPage((n) => Math.min(n + 1, pdf?.numPages ?? 1));
      else if (e.key === "ArrowUp" || e.key === "ArrowDown") s?.scrollBy?.(0, (e.key === "ArrowUp" ? -0.8 : 0.8) * s.clientHeight);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pdf, onClose]);

  return (
    <div className="tv-doc" role="dialog" aria-label={m.title}>
      {failed ? <p className="tv-sub-empty">{t("This document can't be shown right now.")}</p> : (
        <>
          <div className="tv-doc-page" ref={scroller}><canvas ref={canvas} /></div>
          {pdf && <p className="tv-doc-count">{t("Page {n} of {all}", { n: page, all: pdf.numPages })}</p>}
        </>
      )}
    </div>
  );
}

export function DocumentsView(p: TileViewProps) {
  const docs = p.tile.items as PublicMedia[];
  const [focus, setFocus] = useState(0);
  const [open, setOpen] = useState<PublicMedia | null>(null);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!open) list.current?.querySelector<HTMLElement>(`[data-i="${focus}"]`)?.focus();
  }, [focus, open]);

  useEffect(() => {
    if (open || !docs.length) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowUp") setFocus((n) => Math.max(n - 1, 0));
      else if (e.key === "ArrowDown") setFocus((n) => Math.min(n + 1, docs.length - 1));
      else if (e.key === "Enter") setOpen(docs[focus]);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <TileFrame {...p}>
      {docs.length === 0 ? <p className="tv-sub-empty">{t("No documents to show yet.")}</p> : (
        <ul className="tv-sub-list" ref={list} aria-label={p.tile.label}>
          {docs.map((d, i) => (
            <li key={d.id}>
              <button type="button" className="tv-sub-item tv-pick" data-i={i} tabIndex={focus === i ? 0 : -1} onClick={() => { setFocus(i); setOpen(d); }}>
                <h2>{d.title}</h2>
                {d.description && <p>{d.description}</p>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && <Reader doc={open} onClose={() => setOpen(null)} />}
    </TileFrame>
  );
}

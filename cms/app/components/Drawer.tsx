"use client";

import { useEffect, useRef } from "react";
import { Icon } from "./icons";

/** A modal side panel. The browser handles nested focus, Escape and focus return. */
export default function Drawer({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} className="drawer" aria-label={title}
      onCancel={e => { e.preventDefault(); onClose(); }}
      onClick={e => {
        if (e.target === e.currentTarget && e.clientX < e.currentTarget.getBoundingClientRect().left) onClose();
      }}>
      <div className="drawer-head">
        <strong>{title}</strong>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <div className="drawer-body">{children}</div>
    </dialog>
  );
}

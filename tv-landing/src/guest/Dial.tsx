import { useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { isBack } from "../utils/mediaUrl";

/**
 * A remote-controlled value: `inc`/`dec` keys step it; other keys fall through to the row navigation.
 * With `edit`, it changes only after OK (so Up/Down still move between rows); OK or Back leaves edit mode.
 */
export function Dial({ role, label, value, min, max, row, inc, dec, step, text, edit, children }: {
  role: "spinbutton" | "slider"; label: string; value: number; min: number; max: number; row: string;
  inc: string; dec: string; step(d: 1 | -1): void; text: string; edit?: boolean; children: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const live = !edit || editing;
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const d = e.key === inc ? 1 : e.key === dec ? -1 : 0;
    if (edit && (["Enter", "Select", "OK"].includes(e.key) || (editing && (isBack(e.key) || e.key === "Back")))) {
      e.preventDefault();
      if (!e.repeat) setEditing(!editing && ["Enter", "Select", "OK"].includes(e.key));
    } else if (d && live) {
      e.preventDefault();
      step(d);
    }
  };
  return (
    <div role={role} aria-label={label} aria-valuenow={value} aria-valuemin={min} aria-valuemax={max} aria-valuetext={text}
      tabIndex={0} data-row={row} className={`gs-dial${editing ? " is-editing" : ""}`} onKeyDown={onKeyDown} onBlur={() => setEditing(false)}>
      {editing && <span className="gs-dial__arrow" aria-hidden>▲</span>}
      {children}
      {editing && <span className="gs-dial__arrow" aria-hidden>▼</span>}
    </div>
  );
}

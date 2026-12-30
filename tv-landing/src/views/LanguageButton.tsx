import { useEffect, useRef, useState } from "react";
import { choose, language, LANGUAGES, nameOf, t } from "../i18n";
import { isBack } from "../utils/mediaUrl";
import "./schedule.css";

/** Each language by its own name, so a guest who can't read this one still finds theirs. */
export function LanguageButton() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); button.current?.focus(); };
  useEffect(() => {
    if (!open) return;
    const buttons = () => Array.from(box.current!.querySelectorAll<HTMLButtonElement>("button"));
    buttons()[LANGUAGES.indexOf(language())]?.focus();
    // Before the home screen's own keys. Three languages a row.
    const move: Record<string, number> = { ArrowUp: -3, ArrowDown: 3, ArrowLeft: -1, ArrowRight: 1 };
    const on = (e: KeyboardEvent) => {
      e.stopImmediatePropagation(); e.preventDefault();
      const all = buttons(), at = Math.max(0, all.indexOf(document.activeElement as HTMLButtonElement));
      if (isBack(e.key) || e.key === "Back") close();
      else if (["Enter", "Select", "OK"].includes(e.key)) { if (!e.repeat) all[at].click(); }
      else if (move[e.key]) all[(at + move[e.key] + all.length) % all.length].focus();
    };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, [open]);
  return <>
    <button ref={button} type="button" className="tv-cta" onClick={() => setOpen(true)}>
      <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c-5 5.5-5 12.5 0 18M12 3c5 5.5 5 12.5 0 18" /></svg>
      {nameOf(language())}
    </button>
    {open && <div className="air-prompt air-languages" role="dialog" aria-label={t("Choose your language")}>
      <strong>{t("Choose your language")}</strong>
      <div ref={box}>{LANGUAGES.map((l) => <button key={l} type="button" lang={l} aria-pressed={l === language()} onClick={() => { choose(l); close(); }}>{nameOf(l)}</button>)}</div>
    </div>}
  </>;
}

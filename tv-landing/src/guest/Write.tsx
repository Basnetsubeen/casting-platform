import { useEffect, useRef } from "react";
import { language, t } from "../i18n";

const LONGEST = 300;
const ROWS = ["1234567890", "qwertyuiop", "asdfghjkl'", "zxcvbnm,.?"];
// shortcut: Chinese, Japanese and Korean guests write in Latin letters or use a phone, until a TV's own input method is tried.
const ALSO: Record<string, string> = { de: "äöüß", fr: "éèêàçùôî", es: "ñáéíóú¿¡", it: "àèéìòù", pt: "ãõáâàéêíóúç" };

/** A keyboard for the remote. A real one, or the remote's number keys, work too. */
export function Write({ text, setText, onSend, onClose }: { text: string; setText(next: string): void; onSend(): void; onClose(): void }) {
  // Several keys can arrive before the screen is drawn again.
  const now = useRef(text); now.current = text;
  const put = (next: string) => { now.current = next.slice(0, LONGEST); setText(now.current); };
  const type = useRef<(key: string) => boolean>(() => false);
  type.current = (key) => {
    if (key === "Backspace" && now.current) put(now.current.slice(0, -1));
    else if ([...key].length === 1) put(now.current + key);
    else return false;
    return true;
  };
  useEffect(() => {
    // Before the screen's own keys: Backspace also means Back on some TVs, but only once nothing is left to delete.
    const on = (e: KeyboardEvent) => { if (!e.ctrlKey && !e.metaKey && !e.altKey && type.current(e.key)) { e.preventDefault(); e.stopPropagation(); } };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, []);
  const also = ALSO[language()];
  return (
    <section className="gs-section gs-write" aria-label={t("Write to reception")}>
      <h2 className="gs-heading">{t("Write to reception")}</h2>
      <p className="gs-write__text" role="status" aria-label={t("Your message")}>{text}</p>
      {[...ROWS, ...(also ? [also] : [])].map((row, i) => (
        <div key={row} className="gs-write__row">
          {[...row].map((k) => <button key={k} type="button" className="gs-button gs-key" data-row={"key" + i} data-autofocus={k === "q" ? "" : undefined} onClick={() => put(now.current + k)}>{k}</button>)}
        </div>
      ))}
      <div className="gs-row">
        <button type="button" className="gs-button gs-button--small" data-row="write" onClick={() => put(now.current + " ")}>{t("Space")}</button>
        <button type="button" className="gs-button gs-button--small" data-row="write" onClick={() => put(now.current.slice(0, -1))}>{t("Delete")}</button>
        <button type="button" className="gs-button gs-button--small" data-row="write" onClick={onSend}>{t("Send")}</button>
        <button type="button" className="gs-button gs-button--small" data-row="write" onClick={onClose}>{t("Back")}</button>
      </div>
      <p className="gs-note">{t("For anything urgent, please call.")}</p>
    </section>
  );
}

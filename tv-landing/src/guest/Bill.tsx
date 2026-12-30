import { t, tag } from "../i18n";
import { useEffect, useRef, useState } from "react";
import { roomFetch } from "./roomTv";

type BillData = { stay: string; items: { day: string | null; text: string; amountCents: number }[]; balanceCents: number; currency: string; more: boolean; pending: number; canCheckOut: boolean; why: string | null };
const TROUBLE = "The hotel system isn’t answering. Try again in a minute.";
// The hotel's PMS may take half a minute to answer.
const BILL_MS = 45_000, LEAVE_MS = 75_000;

/** The guest's bill as the hotel's PMS has it now, with check-out on the last day. `asking` is lifted so Back leaves the question first. */
export function Bill({ asking, setAsking, leaving, onClose, refresh }: { asking: boolean; setAsking: (v: boolean) => void; leaving: string | null; onClose: () => void; refresh: () => Promise<void> }) {
  const [bill, setBill] = useState<BillData | null>(null), [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false), [answer, setAnswer] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    void (async () => {
      try {
        const res = await roomFetch("/api/tv/room/bill", {}, BILL_MS), body = await res.json().catch(() => null);
        if (on) { if (res.ok && body) setBill(body); else setError(body?.message ?? TROUBLE); }
      } catch { if (on) setError(TROUBLE); }
    })();
    return () => { on = false; };
  }, []);
  // The Close button the guest was on goes away when the bill arrives.
  const box = useRef<HTMLElement>(null);
  useEffect(() => { if (box.current && !box.current.contains(document.activeElement)) box.current.querySelector<HTMLElement>("[data-row]")?.focus(); }, [bill, error]);
  const money = (cents: number) => new Intl.NumberFormat(tag() ?? "en-US", { style: "currency", currency: bill!.currency }).format(cents / 100);
  const day = (d: string) => new Date(d + "T12:00:00").toLocaleDateString(tag() ?? "en-US", { month: "short", day: "numeric" });
  async function leave() {
    if (busy) return;
    setBusy(true);
    try {
      const res = await roomFetch("/api/tv/room/check-out", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ stay: bill!.stay, balanceCents: bill!.balanceCents, currency: bill!.currency }) }, LEAVE_MS);
      const body = await res.json().catch(() => null);
      setAnswer(body?.text ?? body?.message ?? "We couldn’t confirm your check-out. Please ask reception before you leave.");
    } catch { setAnswer("We couldn’t confirm your check-out. Please ask reception before you leave."); }
    await refresh();
    setAsking(false);
    setBusy(false);
  }
  const close = <button type="button" className="gs-button" data-row="bill-end" onClick={onClose}>{t("Close")}</button>;
  if (error) return <section ref={box} className="gs-section" aria-label={t("Your bill")}><h2 className="gs-heading">{t("Your bill")}</h2><p className="gs-copy" role="alert">{t(error)}</p><div className="gs-row">{close}</div></section>;
  if (!bill) return <section className="gs-section" aria-label={t("Your bill")}><h2 className="gs-heading">{t("Your bill")}</h2><p className="gs-copy" role="status">{t("Asking the hotel for your bill…")}</p><div className="gs-row">{close}</div></section>;
  if (asking) return (
    <div className="gs-confirm">
      <p className="gs-confirm__title">{t("Check out of this room now?")}</p>
      <p className="gs-copy">{t("Your bill of {money} will be closed. The TV, casting and room Wi-Fi stop working for you.", { money: money(bill.balanceCents) })}</p>
      <div className="gs-row">
        <button type="button" className="gs-button" data-row="leave" disabled={busy} onClick={() => void leave()}>{busy ? t("Checking out…") : t("Yes, check out")}</button>
        <button type="button" className="gs-button" data-row="leave" data-autofocus disabled={busy} onClick={() => setAsking(false)}>{t("Back")}</button>
      </div>
    </div>
  );
  const said = leaving ?? answer;
  return (
    <section ref={box} className="gs-section" aria-label={t("Your bill")}>
      <h2 className="gs-heading">{t("Your bill")}</h2>
      {said && <p className="gs-copy" role="status">{t(said)}</p>}
      {!bill.items.length && <p className="gs-copy">{t("Nothing is on your bill.")}</p>}
      {/* Every line takes the focus, so the remote can scroll a long bill. */}
      <ul className="gs-bill">{bill.items.map((i, n) => (
        <li key={n} tabIndex={0} data-row={"line" + n}><span className="gs-time">{i.day ? day(i.day) : ""}</span><span>{i.text}</span><span className="gs-amount">{money(i.amountCents)}</span></li>
      ))}</ul>
      <p className="gs-bill__total"><span>{t("To pay")}</span><span>{money(bill.balanceCents)}</span></p>
      {bill.more && <p className="gs-note">{t("Older lines aren’t listed here. The total includes them.")}</p>}
      {bill.why && !leaving && <p className="gs-note">{t(bill.why)}</p>}
      <div className="gs-row">
        {bill.canCheckOut && !leaving && <button type="button" className="gs-button" data-row="bill-end" onClick={() => { setAnswer(null); setAsking(true); }}>{t("Check out")}</button>}
        {close}
      </div>
    </section>
  );
}

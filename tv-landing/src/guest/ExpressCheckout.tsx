import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { t } from "../i18n";
import { inCurrency } from "../utils/money";
import type { RoomState } from "./roomTv";

export function ExpressCheckout({ bill, clockOffsetMs }: { bill: NonNullable<RoomState["express"]>; clockOffsetMs: number }) {
  const [show, reveal] = useState(false);
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!show) return;
    const timer = setTimeout(() => reveal(false), 90_000);
    return () => clearTimeout(timer);
  }, [show]);
  const left = Math.ceil((Date.parse(bill.expiresAt) - now - clockOffsetMs) / 1000);
  const link = bill.state === "OPEN" && left > 0 && bill.url;
  const paid = bill.state === "PAID" || bill.state === "POSTED";
  const heading = t(paid ? "Payment received" : bill.state === "PENDING" ? "Checking payment" : "Express checkout");
  return <section aria-label={t("Express checkout")} className="gs-folio">
    <div>
      <span className="gs-folio-kicker">{t("Your stay")}　 /　 {t("Test mode")}</span>
      <h2 aria-live="polite">{heading}</h2>
      <strong>{inCurrency(bill.currency, "code")(bill.amountCents)}</strong>
      <p>{t(paid ? "Thank you. The front desk will confirm checkout." : bill.state === "PENDING" ?
        "Please wait for confirmation. You don’t need to pay again." : !link ?
        "This code has expired. Please contact the front desk." : show ?
        "Scan with your phone’s camera. Check the amount and pay on Stripe." :
        "Review your balance and finish payment on your phone.")}</p>
      {link && <button className="gs-button" data-row="express" aria-expanded={show} onClick={() => reveal(v => !v)}>
        {show ? t("Hide code") : <>{t("Show payment code")}  →</>}</button>}
    </div>
    {link && show ? <div className="gs-folio-code">
      <QRCodeSVG value={link} size={400} includeMargin level="M" fgColor="#0a2130" role="img" aria-label={t("Test payment code")} />
      <span>{t("Valid for {time}", { time: Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0") })}</span>
    </div> : <svg viewBox="0 0 320 320" aria-hidden="true" className="gs-folio-art">
      <circle cx="160" cy="160" r="154" /><circle cx="160" cy="160" r="140" />
      {paid ? <path d="M90 160l48 48 92-98" strokeWidth="8"/> : <>
        <path d="M80 171a80 80 0 0 1 160 0M48 171h224M76 195h168M105 219h110M134 243h52" strokeWidth="5"/>
        {Array.from({length:13},(_,i) => <path key={i} transform={"rotate(" + (i-6)*14 + " 160 171)"} d="M160 71v-16" strokeWidth="4"/>)}
      </>}
    </svg>}
  </section>;
}

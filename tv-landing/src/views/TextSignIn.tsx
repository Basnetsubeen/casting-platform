import { useState, type ReactNode } from "react";
import { t } from "../i18n";

export type TextCountry = { iso: string; dial: string };
const names = new Intl.DisplayNames(undefined, { type: "region" });

/** A code sent to the guest's phone: first their number, then the code. Signs in to the Wi-Fi, or confirms the number for reception's messages. */
export function TextSignIn({ countries, agreement, agreed, button, busy, invalid, preview = false, title = "Get a code by text", note = "Used for this one text. The hotel doesn’t keep your number. The company that sends the text may.", ask, enter }: {
  countries: TextCountry[]; agreement: ReactNode; agreed: boolean; button: string; busy: boolean; invalid: boolean; preview?: boolean; title?: string; note?: string;
  /** True once the text is on its way. */
  ask: (country: string, number: string) => Promise<boolean>; enter: (code: string) => void;
}) {
  const [country, setCountry] = useState(countries[0].iso), [number, setNumber] = useState(""), [sent, setSent] = useState(false), [code, setCode] = useState("");
  const dial = countries.find((c) => c.iso === country)?.dial ?? countries[0].dial, off = preview || busy;
  const again = async () => { setCode(""); if (await ask(country, number)) setSent(true); };
  const problem = { "aria-invalid": invalid, "aria-describedby": invalid ? "portal-error" : undefined };
  if (sent) return <form className="portal-form" onSubmit={(e) => { e.preventDefault(); if (code.length === 6) enter(code); }}>
    <label className="portal-label" htmlFor="portal-text-code">{t("Code from the text")}</label>
    <p className="portal-muted">{t("Sent to {number}. It can take a minute, and works for ten.", { number })}</p>
    <input id="portal-text-code" className="portal-input portal-text-code" autoFocus inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} {...problem} />
    <button type="submit" className="portal-button" disabled={off || code.length !== 6}>{busy ? t("One moment…") : button}</button>
    <div className="portal-text-more">
      <button type="button" className="portal-quiet" disabled={off} onClick={() => void again()}>{t("Send another")}</button>
      <button type="button" className="portal-quiet" disabled={off} onClick={() => { setSent(false); setCode(""); }}>{t("Use another number")}</button>
    </div>
  </form>;
  return <form className="portal-form" onSubmit={(e) => { e.preventDefault(); void again(); }}>
    <p className="portal-label">{t(title)}</p>
    {countries.length > 1 && <label className="portal-field"><span className="portal-field-label">{t("Country")}</span>
      <select className="portal-input" value={country} onChange={(e) => setCountry(e.target.value)} autoComplete="tel-country-code">
        {countries.map((c) => <option key={c.iso} value={c.iso}>{names.of(c.iso)} +{c.dial}</option>)}
      </select></label>}
    <label className="portal-field"><span className="portal-field-label">{t("Mobile number")}</span>
      <input className="portal-input" type="tel" autoComplete="tel" maxLength={40} value={number} onChange={(e) => setNumber(e.target.value)} placeholder={countries.length > 1 ? undefined : "+" + dial} {...problem} /></label>
    <p className="portal-small">{t(note)}</p>
    {agreement}
    <button type="submit" className="portal-button" disabled={off || !number.trim() || !agreed}>{busy ? t("Sending…") : t("Text me a code")}</button>
  </form>;
}

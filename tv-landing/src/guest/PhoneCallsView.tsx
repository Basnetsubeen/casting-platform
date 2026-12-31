import { useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { TileFrame, type TileViewProps } from "../components/TileFrame";
import { t } from "../i18n";
import { roomFetch } from "./roomTv";
import { useRemoteRows } from "./useRemoteRows";
import { useRoomState } from "./useRoomState";
import "../views/schedule.css";
import "./guest.css";

/** Mirrors GET /api/tv/phone (backend/src/guest-services/phones.ts). */
type Phone = { on: false } | { on: true; stay: null }
  | { on: true; stay: string; system: "3cx" | "8x8" | "other"; name: string; link: string | null; /** The code signs a phone in as this room. */ own: boolean; number: string | null; calls: keyof typeof REACH; note: string; numbers: { label: string; number: string }[] };
const REACH = { internal: "You can call inside the hotel.", national: "You can call inside the hotel and in this country.", international: "You can call inside the hotel, in this country and abroad." };

/** Calls from the guest's own phone, through the hotel's phone system. The TV only shows the way in. */
export function PhoneCallsView(p: TileViewProps) {
  const { state, paired } = useRoomState(), [phone, set] = useState<Phone | null>(), root = useRef<HTMLDivElement>(null), stay = state?.stay;
  useRemoteRows(root, () => false);
  useEffect(() => {
    if (!paired) return;
    let live = true;
    const load = async () => { const r = await roomFetch("/api/tv/phone").then((r) => (r.ok ? r.json() as Promise<Phone> : null)).catch(() => null); if (live) set(r); };
    void load(); const timer = window.setInterval(() => void load(), 30_000);
    return () => { live = false; window.clearInterval(timer); };
  }, [paired, stay]);
  const app = phone?.on && phone.stay ? { "3cx": "3CX", "8x8": "8x8", other: phone.name }[phone.system] : "";
  return <TileFrame {...p}><div ref={root}>
    {!paired ? <p className="tv-sub-empty">{t("Phone calls open once this TV is set up for the room. Please call the front desk.")}</p>
      : state && !state.occupied ? <p className="tv-sub-empty">{t("Phone calls open when you check in.")}</p>
      : phone === undefined || !state ? <p className="tv-sub-empty" role="status">{t("Loading…")}</p>
      // A code from the last stay never shows to the next guest.
      : !phone?.on || !phone.stay || phone.stay !== stay || !(phone.link || phone.numbers.length) ? <p className="tv-sub-empty">{t("Phone calls aren’t available right now. Please ask the front desk.")}</p>
      : <div className="gs-row gs-wifi gs-phone">
        {phone.link && <QRCodeSVG value={phone.link} size={440} includeMargin level="M" fgColor="#171a21" role="img" aria-label={t("Code to call from your phone")} />}
        <section className="gs-section" aria-label={t("Call from your own phone")}>
          <h2 className="gs-heading">{t("Call from your own phone")}</h2>
          {phone.link && <p className="gs-copy">{phone.own && app ? t("Scan with your phone’s camera or the {app} app.", { app }) : t("Scan with your phone’s camera.")} {t(REACH[phone.calls])}</p>}
          {phone.link && phone.own && <p className="gs-note">{t("This code is for this room only. If it was used already, ask the front desk for a new one.")}</p>}
          {phone.number && <p className="gs-copy">{t("Your number here: {number}", { number: phone.number })}</p>}
          {!!phone.numbers.length && <ul className="gs-numbers">{phone.numbers.map((n) => <li key={n.label}><span>{n.label}</span><b>{n.number}</b></li>)}</ul>}
          {phone.note && <p className="gs-note">{phone.note}</p>}
          <p className="gs-note">{t("In an emergency, use the room phone or your mobile network.")}</p>
        </section></div>}
  </div></TileFrame>;
}

"use client";

import { Hospitality } from "./Hospitality";
import { useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import { money } from "./shared";
import styles from "./Express.module.css";

type Room = { id: string; roomNumber: string; stayId: string };
type Bill = { id: string; state: string; paymentId: string | null; folio: string; roomNumber: string;
  amountCents: number; currency: string; createdBy: string; available: boolean; deskMail: string; guestMail: string; checkedOutAt: string | null };
type Desk = { enabled: boolean; rooms: Room[]; bills: Bill[]; currency: string };
const labels: Record<string, string> = {
  POSTED: "Posted to PMS", OPEN: "Ready on TV", CREATING: "Verifying link", PENDING: "Payment pending", PAID: "Payment received",
  CANCELLING: "Confirming cancellation", REVIEW: "Check Stripe before taking any payment",
};
const path = "/api/wifi/express";

export function Express() {
  const { token, can } = useCmsAuth();
  const [version, refresh] = useState(0);
  const data = usePoll<Desk>(path + "?v=" + version, 8000);
  const [room, select] = useState<Room>();
  const [folio, reference] = useState("");
  const [amount, balance] = useState("");
  const [busy, working] = useState(false);
  const [message, notify] = useState("");
  const cents = Math.round(Number(amount) * 100);
  const valid = data?.rooms.some(r => r.id === room?.id && r.stayId === room?.stayId && r.roomNumber === room?.roomNumber);
  const clear = () => { reference(""); balance(""); select(undefined); };
  async function send(suffix: string, question: string, body?: unknown) {
    if (!token || busy || !confirm(question)) return;
    working(true);
    try {
      await api(token, path + suffix, { method: "POST", body });
      if (body) clear();
      notify(body ? "Balance submitted. Check the status below before inviting the guest to scan." :
        suffix.endsWith("cancel") ? "Link hidden. Wait for cancellation to be confirmed." : "Posting recorded. Finish checkout in the property system.");
    } catch (e) { notify((e as Error).message); }
    finally { working(false); refresh(v => v + 1); }
  }
  return <section className={styles.desk} aria-label="Express checkout">
    <header><div><small>GUEST PAYMENTS</small><h2>Express checkout</h2></div>
      <strong>{data ? data.enabled ? "Stripe · Test mode" : "Payments off" : "Checking connection"}</strong></header>
    <div className={styles.body}>
      {can("config.manage") && <Hospitality />}
      {data === null && <p role="alert">Payment status unavailable. Verify with the front desk before taking payment.</p>}
      {data && !data.enabled && <details><summary>Set up Stripe test payments</summary>
        <p>Configure STRIPE_TEST_SECRET and STRIPE_SUCCESS_URL on this Controller, then restart the backend. Never enter a key on the TV. Live keys are blocked.</p></details>}
      {data?.enabled && <>
        <p>Confirm the final balance in the property system. Guests open <b>Guest services</b> on their TV and pay on their phone.</p>
        {data.rooms.length ? <form onSubmit={e => {
          e.preventDefault();
          if (!valid || !room) return;
          void send("", "Show " + money(cents, data.currency) + " for folio " + folio + " on the TV in room " + room.roomNumber + "? Confirm this is the final balance.",
            { roomId: room.id, stayId: room.stayId, folio, amountCents: cents, currency: data.currency });
        }}>
          <label>Occupied room<select className="input" required value={valid ? room?.stayId : ""} onChange={e => {
            clear(); select(data.rooms.find(r => r.stayId === e.target.value)); notify("");
          }}><option value="">Choose room</option>{data.rooms.map(r => <option value={r.stayId} key={r.id}>{r.roomNumber}</option>)}</select></label>
          <label>Folio reference<input className="input" value={folio} required maxLength={48} pattern="[a-zA-Z0-9._\-]+" placeholder="F-1002" onChange={e => reference(e.target.value)} /></label>
          <label>Balance · {data.currency}<input className="input" value={amount} required inputMode="decimal" type="number" min="1" max="999999.99" step="0.01" placeholder="0.00" onChange={e => balance(e.target.value)} /></label>
          <button disabled={busy || !valid} className="btn btn-primary">Send to TV ↗</button>
        </form> : <p>No occupied rooms with a paired TV are ready.</p>}
        {room && !valid && <p role="alert">Stay changed. Choose a room and verify the folio again.</p>}
      </>}
      <div role="status">{message}</div>
      {data?.bills.map(b => <article key={b.id}>
        <div><b>Room {b.roomNumber} · {money(b.amountCents, b.currency)}</b>
          <small>Folio {b.folio} · {b.createdBy}</small>{b.paymentId && <><small>{b.paymentId}</small><small>Receipt · {b.guestMail}　Desk · {b.deskMail}</small></>}</div>
        <strong>{b.checkedOutAt && "Checked out · "}{b.state === "OPEN" && !b.available ? "Link unavailable" : labels[b.state]}</strong>
        {["OPEN", "CREATING"].includes(b.state) && <button className="btn" disabled={busy}
          onClick={() => send("/" + b.id + "/cancel", "Withdraw the payment link for folio " + b.folio + "?")}>Cancel link</button>}
        {b.state === "PAID" && <button className="btn" disabled={busy}
          onClick={() => send("/" + b.id + "/posted", "Have you recorded this test payment against folio " + b.folio + " in the test PMS?")}>Confirm PMS posting</button>}
      </article>)}
    </div>
  </section>;
}

"use client";

import { Minus, Plus } from "lucide-react";
import { useState } from "react";
import { t, tag } from "./language";

export type Dish = { id: string; name: string; price?: string | null; priceCents?: number | null; description?: string | null };
export type Menu = { name: string; category: string; ordering?: boolean; minibar?: boolean; open?: boolean; opensAt?: number | null; closesAt?: number | null; readyMinutes?: number; items: Dish[] };
export type Order = { id: string; number: number; lines: { name: string; qty: number }[]; totalCents: number; currency: string; state: string; minibar?: boolean; createdAt: string; dueAt: string };

export const money = (cents: number, currency: string) => new Intl.NumberFormat(tag(), { style: "currency", currency }).format(cents / 100);
export const ORDER_STATE: Record<string, string> = { NEW: "Sent to the kitchen", PREPARING: "Being prepared", ON_THE_WAY: "On its way", DELIVERED: "Delivered", CANCELLED: "Cancelled" };
const clock = (m: number) => new Date(2000, 0, 1, 0, m).toLocaleTimeString(tag(), { hour: "numeric", minute: "2-digit" });

/** The hotel's menus. Dishes on a menu that takes orders can be added, sent to the kitchen and put on the room bill. */
export function Dining({ menus, currency, busy, onOrder }: { menus: Menu[]; currency: string | null; busy: boolean; onOrder: (command: object, done: string) => Promise<boolean> }) {
  const [basket, setBasket] = useState<Record<string, number>>({}), [note, setNote] = useState("");
  const forSale = (m: Menu, d: Dish) => !!currency && (!!m.minibar || (!!m.ordering && !!m.open)) && d.priceCents != null;
  // A dish that sold out since it was added drops out here, so the total is always what the kitchen will charge.
  const chosen = menus.flatMap((m) => m.items.filter((d) => forSale(m, d) && basket[d.id]).map((d) => ({ ...d, qty: basket[d.id] })));
  const onlyFridge = chosen.every((d) => menus.some((m) => m.minibar && m.items.some((i) => i.id === d.id)));
  const total = chosen.reduce((sum, d) => sum + d.qty * d.priceCents!, 0), count = chosen.reduce((n, d) => n + d.qty, 0);
  const step = (id: string, by: number) => setBasket((b) => ({ ...b, [id]: Math.min(20, Math.max(0, (b[id] ?? 0) + by)) }));
  async function order() {
    const ok = await onOrder({ type: "order", lines: chosen.map((d) => ({ id: d.id, qty: d.qty })), note: note.trim() || undefined, totalCents: total }, onlyFridge ? t("On your room bill") : t("Order sent to the kitchen"));
    if (ok) { setBasket({}); setNote(""); }
  }
  return <>
    {!menus.length && <p>{t("Ask the team about today’s menu.")}</p>}
    {menus.map((m, i) => <article key={i}>
      <h3>{m.name}</h3>
      {m.minibar && currency && <p className="dish-note">{t("Took something? Add it here and it goes on your room bill.")}</p>}
      {m.ordering && !m.minibar && <p className="dish-note">{!m.open && m.opensAt != null && m.closesAt != null ? t("Orders are taken from {from} to {to}.", { from: clock(m.opensAt), to: clock(m.closesAt) }) : t("Ready in about {n} minutes.", { n: m.readyMinutes ?? "" })}</p>}
      {m.items.map((d) => <div className="dish" key={d.id}>
        <div><strong>{d.name}</strong>{d.description && <p>{d.description}</p>}</div>
        <span className="dish-price">{currency && d.priceCents != null ? money(d.priceCents, currency) : d.price}</span>
        {forSale(m, d) && <div className="qty">
          {!!basket[d.id] && <><button aria-label={t("One less {name}", { name: d.name })} disabled={busy} onClick={() => step(d.id, -1)}><Minus /></button><output aria-label={d.name}>{basket[d.id]}</output></>}
          <button aria-label={t("One more {name}", { name: d.name })} disabled={busy} onClick={() => step(d.id, 1)}><Plus /></button></div>}
      </div>)}
    </article>)}
    {count > 0 && <section className="basket" aria-label={t("Your order")}>
      {!onlyFridge && <label>{t("Anything the kitchen should know?")}<input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder={t("Allergies, or no onion")} /></label>}
      <button className="primary" disabled={busy} onClick={order} >{onlyFridge ? t("Put {money} on the room bill", { money: money(total, currency!) }) : t("Order for {money} on the room bill", { money: money(total, currency!) })}</button>
    </section>}
  </>;
}

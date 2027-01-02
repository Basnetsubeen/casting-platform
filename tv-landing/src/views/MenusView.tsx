import { t, tag, language } from "../i18n";
import { inCurrency } from "../utils/money";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { PhoneCode } from "../guest/PhoneCode";
import type { RoomState } from "../guest/roomTv";
import { useRemoteRows } from "../guest/useRemoteRows";
import { useRoomState } from "../guest/useRoomState";
import type { LandingPageData } from "../types/landing";
import type { HomeTile, PublicMenu, PublicMenuItem, ThemeJson } from "../types/tvHome";
import { themeVars } from "../utils/theme";
import { imageSrc } from "../utils/mediaUrl";

type Props = {
  landing: LandingPageData;
  roomNumber: string;
  tile: HomeTile;
  theme: ThemeJson;
  tv: string | null;
};

export function MenusView({ landing, roomNumber, tile, theme, tv }: Props) {
  const menus = tile.items as PublicMenu[];
  const room = useRoomState();
  // A new stay starts with an empty basket.
  return <Menus key={room.state?.stay ?? ""} {...{ landing, roomNumber, theme, tv, menus, room }} />;
}

const STATE = { NEW: "Sent to the kitchen", PREPARING: "Being prepared", ON_THE_WAY: "On its way", DELIVERED: "Delivered", CANCELLED: "Cancelled" };
const clock = (at: Date) => at.toLocaleTimeString(tag() ?? [], { hour: "numeric", minute: "2-digit" });

/** The ordering screen of the room TV and of the guest's own phone. `phone` is what the phone shows below the menus. */
export function Menus({ landing, roomNumber, theme, tv = null, menus, phone, room: { state, act } }: Pick<Props, "landing" | "roomNumber"> & Partial<Pick<Props, "theme" | "tv">> & { menus: PublicMenu[]; phone?: ReactNode; room: Pick<ReturnType<typeof useRoomState>, "act"> & { state: Pick<RoomState, "occupied" | "currency" | "orders"> | null } }) {
  const [basket, setBasket] = useState<Record<string, number>>({});
  const [review, setReview] = useState(false), [wish, setWish] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [sure, setSure] = useState<string | null>(null); // the order whose cancel was pressed once
  const busy = useRef(false);
  const root = useRef<HTMLElement>(null);
  const currency = state?.occupied ? state.currency : null;
  const money = inCurrency(currency ?? "USD");
  const forSale = (m: PublicMenu, i: PublicMenuItem) => Boolean(currency && (m.minibar || (m.ordering && m.open)) && i.priceCents != null);
  const chosen = menus.flatMap((m) => m.items.filter((i) => forSale(m, i) && basket[i.id]).map((i) => ({ ...i, qty: basket[i.id] })));
  const total = chosen.reduce((sum, i) => sum + i.qty * i.priceCents!, 0);
  const fridge = new Set(menus.filter((m) => m.minibar).flatMap((m) => m.items.map((i) => i.id)));
  const onlyFridge = chosen.every((i) => fridge.has(i.id));
  const count = chosen.reduce((n, i) => n + i.qty, 0);
  const step = (id: string, by: number) => { setNote(null); setBasket((b) => ({ ...b, [id]: Math.min(20, Math.max(0, (b[id] ?? 0) + by)) })); };
  const reviewing = review && count > 0;
  // The button that opens or sends the basket can be far down a long menu.
  useEffect(() => { if (phone) window.scrollTo(0, 0); }, [!!phone, reviewing]);
  useRemoteRows(root, () => { if (!reviewing) return false; setReview(false); return true; });
  async function order() {
    if (busy.current) return;
    busy.current = true;
    const r = await act({ type: "order", lines: chosen.map((i) => ({ id: i.id, qty: i.qty })), totalCents: total, ...(wish.trim() && !onlyFridge && { note: wish.trim() }) });
    busy.current = false;
    if ("error" in r) return setNote({ ok: false, text: r.error });
    setBasket({}); setWish("");
    setReview(false);
    setNote({ ok: true, text: onlyFridge ? "It’s on your room bill. We’ll refill the minibar." : "Your order is with the kitchen. It goes on your room bill when it arrives." });
  }
  async function cancel(id: string) {
    const r = await act({ type: "cancel-order", id });
    setNote("error" in r ? { ok: false, text: r.error } : { ok: true, text: "Order cancelled. Nothing was charged." });
  }
  const orders = (state?.orders ?? []).filter((o) => o.state !== "CANCELLED");
  const homeHref = `?view=tv&room=${encodeURIComponent(roomNumber)}${tv ? `&tv=${encodeURIComponent(tv)}` : ""}`;
  const accent = landing.primaryColor?.trim() || "#8a6a2f";

  return (
    <div className={"mv-page" + (phone ? " mv-phone" : "")} style={{ "--ec-accent": accent, ...(theme && themeVars(theme)) } as CSSProperties}>
      <header className="mv-header">
        <div className="mv-header-inner">
          <div className="mv-brand">
            {landing.logoUrl ? (
              <img src={imageSrc(landing.logoUrl)} alt="" className="mv-logo" />
            ) : (
              <span className="mv-hotel">{landing.hotelName}</span>
            )}
          </div>
          {phone ? <a href="#requests" className="mv-back">{t("Requests")}</a> : <a href={homeHref} className="mv-back">
            ← {t("Home")}
          </a>}
        </div>
      </header>

      <main className="mv-main" ref={phone ? undefined : root}>
        <div className="mv-hero-title">
          <div>
            <h1 className="mv-h1">{t("Dining & menus")}</h1>
            <p className="mv-sub">{t("Room {room}", { room: roomNumber })}</p>
          </div>
          {!phone && !reviewing && <PhoneCode landing={landing} />}
        </div>

        {note && <p className={"mv-notice" + (note.ok ? "" : " is-error")} role={note.ok ? "status" : "alert"}>{t(note.text)}</p>}
        {reviewing ? (
          <section className="mv-section" aria-label={t("Your order")}>
            <h2 className="mv-h2">{onlyFridge ? t("From the minibar") : t("Your order")}</h2>
            {chosen.map((i) => (
              <div className="mv-line" key={i.id}>
                <span className="mv-dish">{i.name}</span>
                <button type="button" className="mv-step" data-row={i.id} aria-label={t("One less {name}", { name: i.name })} onClick={() => step(i.id, -1)}>−</button>
                <span className="mv-qty">{i.qty}</span>
                <button type="button" className="mv-step" data-row={i.id} aria-label={t("One more {name}", { name: i.name })} onClick={() => step(i.id, 1)}>+</button>
                <span className="mv-price">{money(i.qty * i.priceCents!)}</span>
              </div>
            ))}
            {phone && !onlyFridge && <label className="mv-note">{t("Anything the kitchen should know?")}<textarea rows={2} maxLength={300} value={wish} onChange={(e) => setWish(e.target.value)} /></label>}
            <div className="mv-bar">
              <button type="button" className="mv-action is-main" data-row="send" data-autofocus onClick={() => void order()}>{onlyFridge ? t("Put {money} on the room bill", { money: money(total) }) : t("Order for {money} on the room bill", { money: money(total) })}</button>
              <button type="button" className="mv-action" data-row="send" onClick={() => setReview(false)}>{t("Add more")}</button>
            </div>
          </section>
        ) : menus.length === 0 ? (
          <div className="mv-empty">
            <p>{t("Menus are not available right now. Please call the front desk.")}</p>
          </div>
        ) : (
          <div className="mv-sections">
            {count > 0 && (
              <div className="mv-bar"><button type="button" className="mv-action is-main" data-row="review" onClick={() => setReview(true)}>{t("Review {n}, {money}", { n: language() === "en" ? count + (count === 1 ? " item" : " items") : count, money: money(total) })}</button></div>
            )}
            {orders.length > 0 && (
              <section className="mv-section" aria-label={t("Your orders")}>
                <h2 className="mv-h2">{t("Your orders")}</h2>
                {orders.slice(0, 3).map((o) => (
                  <div className="mv-line" key={o.id}>
                    <span className="mv-dish">{o.lines.map((l) => (l.qty > 1 ? `${l.qty} × ` : "") + l.name).join(", ")}</span>
                    <span>{t(o.minibar ? "On your room bill" : STATE[o.state])}{o.state === "NEW" || o.state === "PREPARING" ? t(", ready about {time}", { time: clock(new Date(o.dueAt)) }) : ""}</span>
                    {o.state === "NEW" && <button type="button" className="mv-step" data-row={o.id} aria-label={sure === o.id ? undefined : t("Cancel order {n}", { n: o.number })} onBlur={() => setSure(null)} onClick={() => (sure === o.id ? void cancel(o.id) : setSure(o.id))}>{sure === o.id ? t("Press again to cancel") : t("Cancel")}</button>}
                    <span className="mv-price">{money(o.totalCents, o.currency)}</span>
                  </div>
                ))}
              </section>
            )}
            {menus.map((menu) => (
              <section key={menu.id} className="mv-section">
                <div className="mv-section-head">
                  <h2 className="mv-h2">{menu.name}</h2>
                  <span className="mv-cat">{menu.category}</span>
                  {menu.description ? (
                    <p className="mv-desc">{menu.description}</p>
                  ) : null}
                </div>
                {menu.minibar && currency && <p className="mv-desc">{phone ? t("Took something? Tap it here and it goes on your room bill.") : t("Took something? Add it here with OK and it goes on your room bill.")}</p>}
                {menu.ordering && !menu.minibar && currency && (
                  <p className="mv-desc">{menu.open && phone ? t("Tap a dish to add it. Ready in about {n} minutes.", { n: menu.readyMinutes ?? 30 }) : menu.open ? t("Order here with OK. Ready in about {n} minutes.", { n: menu.readyMinutes ?? 30 }) : t("Orders are taken from {from} to {to}.", { from: clock(new Date(2000, 0, 1, 0, menu.opensAt ?? 0)), to: clock(new Date(2000, 0, 1, 0, menu.closesAt ?? 0)) })}</p>
                )}
                <div className="mv-grid">
                  {menu.items?.map((item, n) => {
                    const body = (
                      <>
                        <span className="mv-card-top">
                          <span className="mv-dish">{item.name}</span>
                          {currency && item.priceCents != null ? <span className="mv-price">{money(item.priceCents)}</span> : item.price ? <span className="mv-price">{item.price}</span> : null}
                        </span>
                        {item.description ? <span className="mv-dish-desc">{item.description}</span> : null}
                        {basket[item.id] && forSale(menu, item) ? <span className="mv-added">{t("{n} added", { n: basket[item.id] })}</span> : null}
                      </>
                    );
                    // Two cards a row, so the remote moves the way the screen looks.
                    return forSale(menu, item)
                      ? <button key={item.id} type="button" className="mv-card is-order" data-row={menu.id + (n >> 1)} onClick={() => step(item.id, 1)}>{body}</button>
                      : <article key={item.id} className="mv-card" tabIndex={0} data-row={menu.id + (n >> 1)}>{body}</article>;
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
        {phone}
      </main>

      <footer className="mv-footer">
        <span>{landing.footerCredit ?? "Powered by Hotel Cast"}</span>
      </footer>
    </div>
  );
}

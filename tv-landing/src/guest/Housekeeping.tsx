import { useEffect, useState } from "react";
import { Dial } from "./Dial";
import { roomFetch } from "./roomTv";

type Cleaning = "CLEAN" | "INSPECTED" | "DIRTY";
export type Inside = {
  token: string; name: string; room: string; occupied: boolean; state: Cleaning | null; currency: string;
  items: { id: string; name: string; priceCents: number }[]; refill: { until: string; items: { name: string; qty: number }[] } | null;
};
const SAYS: Record<Cleaning, string> = { CLEAN: "Clean", INSPECTED: "Clean and inspected", DIRTY: "To be cleaned" };
const post = (path: string, body: object) => roomFetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, 15_000);
const TROUBLE = "The hotel’s TV service didn’t answer. Try again.";

/** Answers what was wrong, or what the staff screen shows. */
export async function enterStaff(pin: string): Promise<string | Inside> {
  const res = await post("/api/tv/housekeeping/enter", { pin }), body = await res.json().catch(() => null);
  return res.ok && body?.token ? body : body?.message ?? TROUBLE;
}

export const leaveStaff = (token: string) => void post("/api/tv/housekeeping", { token, command: { type: "leave" } }).catch(() => {});

/** Downloads for up to ten seconds and answers in megabits a second. The first piece only starts the clock. */
export async function measure(res: Response, now = () => performance.now()): Promise<number> {
  const reader = res.body!.getReader();
  let from = 0, bytes = 0, spent = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!from) { from = now(); continue; }
    bytes += value.length; spent = now() - from;
    if (spent > 10_000) { void reader.cancel(); break; }
  }
  if (!bytes || !spent) throw new Error();
  return Math.round(bytes * 8 / spent / 100) / 10;
}
const verdict = (mbps: number) => mbps >= 25 ? "Fast enough for every channel and film." : mbps >= 10 ? "Fast enough for HD, but not for 4K." : "Too slow for smooth TV. Check this TV’s cable or Wi-Fi.";

/** What a housekeeper does on the room’s own TV: say the room is clean, record the minibar, test the connection. */
export function Housekeeping({ first, onClose }: { first: Inside; onClose: () => void }) {
  const [at, setAt] = useState(first), [taken, setTaken] = useState<Record<string, number>>({}), [busy, setBusy] = useState(false), [said, say] = useState("");
  const money = (cents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: at.currency }).format(cents / 100);
  // Left open, the next person in the room would be the housekeeper.
  useEffect(() => { const t = setTimeout(onClose, 120_000); return () => clearTimeout(t); });
  const send = async (command: object, done: string) => {
    if (busy) return;
    setBusy(true); say("");
    try {
      const res = await post("/api/tv/housekeeping", { token: first.token, command }), body = await res.json().catch(() => null);
      if (res.ok) { setAt((a) => ({ ...a, ...body })); setTaken({}); }
      say(res.ok ? done : body?.message ?? TROUBLE);
    } catch { say(TROUBLE); } finally { setBusy(false); }
  };
  const test = async () => {
    if (busy) return;
    setBusy(true); say("Testing. This takes up to ten seconds.");
    try {
      const res = await roomFetch("/api/tv/speed");
      if (!res.ok) return say((await res.json().catch(() => null))?.message ?? TROUBLE);
      const mbps = await measure(res);
      say(`${mbps} Mbps from the hotel’s server to this TV. ${verdict(mbps)}`);
      await post("/api/tv/speed", { mbps }).catch(() => {});
    } catch { say("The test stopped before it finished. Check this TV’s cable or Wi-Fi."); } finally { setBusy(false); }
  };
  // Buttons aren't disabled while busy: a TV would lose its place on the screen.
  const lines = at.items.filter((i) => taken[i.id]).map((i) => ({ id: i.id, qty: taken[i.id] }));
  return <>
    <section className="gs-section" aria-label="Housekeeping">
      <h2 className="gs-heading">Room {at.room}</h2>
      <p className="gs-copy">{at.name}. {at.occupied ? "A guest is staying here. " : "Nobody is checked in. "}{at.state ? SAYS[at.state] + "." : "Not marked yet."}</p>
      <div className="gs-row gs-row--wrap">
        {(["CLEAN", "INSPECTED", "DIRTY"] as const).map((state) => <button key={state} type="button" className="gs-button" data-row="state" aria-pressed={at.state === state} aria-disabled={busy}
          onClick={() => void send({ type: "state", state }, "Saved.")}>{SAYS[state]}</button>)}
      </div>
    </section>
    {at.refill && <section className="gs-section" aria-label="Put back"><h2 className="gs-heading">Put back in the minibar</h2>
      <p className="gs-copy">{at.refill.items.map((i) => `${i.qty} × ${i.name}`).join(", ")}</p>
      <div className="gs-row"><button type="button" className="gs-button" data-row="refill" aria-disabled={busy} onClick={() => void send({ type: "refilled", until: at.refill!.until }, "The minibar is full again.")}>It’s refilled</button></div></section>}
    {at.items.length > 0 && <section className="gs-section" aria-label="Missing from the minibar"><h2 className="gs-heading">Missing from the minibar</h2>
      {at.items.map((i) => <div key={i.id} className="gs-question"><p>{i.name}, {money(i.priceCents)}</p>
        <Dial role="spinbutton" label={i.name} value={taken[i.id] ?? 0} min={0} max={20} row={"item" + i.id} inc="ArrowRight" dec="ArrowLeft" text={`${taken[i.id] ?? 0} missing`}
          step={(d) => setTaken((t) => ({ ...t, [i.id]: Math.min(20, Math.max(0, (t[i.id] ?? 0) + d)) }))}>{taken[i.id] ?? 0}</Dial></div>)}
      <div className="gs-row"><button type="button" className="gs-button" data-row="minibar" aria-disabled={busy || !lines.length} onClick={() => lines.length ? void send({ type: "minibar", lines }, "Recorded on the room’s bill.") : say("Choose what is missing first: left and right change the number.")}>Put on the bill</button></div></section>}
    <div className="gs-row"><button type="button" className="gs-button" data-row="end" aria-disabled={busy} onClick={() => void test()}>Test this TV’s connection</button>
      <button type="button" className="gs-button" data-row="end" onClick={onClose}>Done</button></div>
    {/* Always in view: the buttons are above and below what fits on the screen. */}
    {said && <p className="gs-said" role="status">{said}</p>}
  </>;
}

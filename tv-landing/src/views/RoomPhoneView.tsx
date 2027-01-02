import { useEffect, useRef, useState } from "react";
import { Book, BookingList, type Booking } from "../guest/Book";
import type { RoomCommand, RoomState } from "../guest/roomTv";
import { t } from "../i18n";
import type { LandingPageData } from "../types/landing";
import type { PublicMenu } from "../types/tvHome";
import { API_BASE } from "../utils/apiBase";
import { fetchWithTimeout } from "../utils/fetchWithTimeout";
import { useLiveData } from "../utils/useLiveData";
import { Menus } from "./MenusView";
import { TextSignIn, type TextCountry } from "./TextSignIn";
import "@fontsource/dm-sans/latin-400.css";
import "@fontsource/dm-sans/latin-500.css";
import "@fontsource/newsreader/latin-400.css";
import "../app.css";
import "../polish.css";
import "./room-phone.css";

/** Mirrors GET /api/room-phone (backend/src/guest-services/room-phone.ts). */
type Room = Pick<RoomState, "room" | "occupied" | "orders" | "options" | "requests" | "currency" | "bookables" | "bookings"> & { menus: PublicMenu[]; texts?: { countries: TextCountry[]; number: string | null } | null };
type Act = (command: RoomCommand) => Promise<{ ok: true } | { error: string }>;

const KEY = "roomPhone", POLL_MS = 15_000;
const AWAY = "The hotel can’t be reached right now. Check that your phone is on the hotel Wi-Fi.";
const scanned = () => window.location.hash.match(/^#([\w-]{22})$/)?.[1];

async function call(path: string, token: string | null, body?: object, method = body ? "POST" : "GET") {
  const res = await fetchWithTimeout(`${API_BASE}${path}`, {
    cache: "no-store", method, ...(body && { body: JSON.stringify(body) }),
    headers: { ...(body && { "Content-Type": "application/json" }), ...(token && { Authorization: "Bearer " + token }) },
  }, 10_000);
  const json = await res.json().catch(() => null);
  return { status: res.status, ok: res.ok, json, message: typeof json?.message === "string" ? json.message as string : AWAY };
}

/** The room on the guest's own phone (?view=room): order from the menus and ask the front desk. Opened by the code on the room TV. */
export function RoomPhoneView() {
  const [token, setToken] = useState(() => (scanned() ? null : localStorage.getItem(KEY)));
  const [room, setRoom] = useState<Room | null>(null), [problem, setProblem] = useState<string | null>(() => (scanned() || token ? null : "Scan the code on your room TV."));
  const landing = useLiveData(async () => {
    const r = await call("/api/landing-page", null);
    if (!r.ok) throw Error();
    return r.json as LandingPageData;
  }, 600_000, []).data;
  const seq = useRef(0);
  useEffect(() => { if (landing?.hotelName) document.title = landing.hotelName; }, [landing?.hotelName]);

  useEffect(() => {
    const code = scanned();
    if (!code) return;
    void call("/api/room-phone/join", null, { code }).then((r) => {
      // The code is for one scan: a reload or a shared link must not carry it.
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      if (!r.ok) return setProblem(r.message);
      localStorage.setItem(KEY, r.json.token);
      setToken(r.json.token);
    }).catch(() => setProblem(AWAY)); // The code stays in the address, so a reload tries it again.
  }, []);

  async function load() {
    const mine = ++seq.current;
    const r = await call("/api/room-phone", token).catch(() => null);
    if (mine !== seq.current) return;
    if (r?.ok) { setRoom(r.json); return setProblem(null); }
    setProblem(r?.message ?? AWAY);
    // Checked out, or switched off: nothing of the room stays on the phone.
    if (r?.status === 401) { localStorage.removeItem(KEY); setToken(null); }
    if (r?.status === 401 || r?.status === 403) setRoom(null);
  }
  useEffect(() => {
    if (!token) return;
    const now = () => { if (!document.hidden) void load(); };
    now();
    const timer = window.setInterval(now, POLL_MS);
    document.addEventListener("visibilitychange", now);
    return () => { seq.current++; window.clearInterval(timer); document.removeEventListener("visibilitychange", now); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const act: Act = async (command) => {
    const r = await call("/api/room-phone/actions", token, { command }).catch(() => null);
    if (!r || r.ok || r.status === 401 || r.status === 403) await load();
    return r?.ok ? { ok: true } : { error: r?.message ?? AWAY };
  };

  if (!room || !landing) return (
    <main className="mv-page mv-phone mv-phone-wait">
      {landing && <p className="mv-hotel">{landing.hotelName}</p>}
      {problem ? <p role="alert">{t(problem)}</p> : <p role="status">{t("Loading…")}</p>}
    </main>
  );
  return <Menus landing={landing} roomNumber={room.room} menus={room.menus} room={{ state: room, act }}
    phone={<>{problem && <p className="mv-notice is-error" role="alert">{t(problem)}</p>}<Bookings room={room} act={act} times={async (id) => { const r = await call("/api/room-phone/times/" + encodeURIComponent(id), token); return r.ok ? r.json : null; }} /><Requests room={room} act={act} />{room.texts && <Texts {...room.texts} send={async (path, body, method) => {
      const r = await call("/api/room-phone/texts" + path, token, body, method).catch(() => null);
      // After the code, and after an answer that ends this page. Before, the form still needs what was typed.
      if (!r || path || method || r.status === 401 || r.status === 403) await load();
      return r?.ok ? null : r?.message ?? AWAY;
    }} />}</>} />;
}

function Requests({ room, act }: { room: Room; act: Act }) {
  const [asking, ask] = useState<Room["options"][number] | null>(null), [text, setText] = useState("");
  const [said, say] = useState<{ ok: boolean; text: string } | null>(null), [busy, setBusy] = useState(false);
  async function send(command: RoomCommand, done: () => void) {
    if (busy) return;
    setBusy(true); say(null);
    const r = await act(command);
    setBusy(false);
    if ("error" in r) say({ ok: false, text: r.error }); else done();
  }
  return (
    <section className="mv-section" id="requests" aria-label={t("Requests")}>
      <h2 className="mv-h2">{t("Requests")}</h2>
      {said && <p className={"mv-notice" + (said.ok ? "" : " is-error")} role={said.ok ? "status" : "alert"}>{t(said.text)}</p>}
      {asking ? <>
        <p>{t("Send “{title}” to the front desk?", { title: t(asking.title) })}</p>
        <div className="mv-bar">
          <button type="button" className="mv-action is-main" disabled={busy} onClick={() => void send({ type: "request", optionId: asking.id }, () => undefined).then(() => ask(null))}>{t("Send")}</button>
          <button type="button" className="mv-action" onClick={() => ask(null)}>{t("Back")}</button>
        </div>
      </> : !room.options.length ? <p className="mv-desc">{t("No requests are available right now.")}</p> : <>
        <div className="mv-asks">{room.options.map((o) => <button key={o.id} type="button" className="mv-action" onClick={() => { say(null); ask(o); }}>{t(o.title)}</button>)}</div>
        <form onSubmit={(e) => { e.preventDefault(); if (text.trim()) void send({ type: "write", text: text.trim() }, () => { setText(""); say({ ok: true, text: "Reception has your message." }); }); }}>
          <label className="mv-note">{t("Your message")}<textarea rows={3} maxLength={300} value={text} onChange={(e) => setText(e.target.value)} /></label>
          <button className="mv-action" disabled={busy || !text.trim()}>{t("Send")}</button>
        </form>
      </>}
      {!!room.requests.length && <>
        <h3>{t("My requests")}</h3>
        {room.requests.map((r) => <div className="mv-line" key={r.id}>
          <span className="mv-dish">{r.note ? `“${r.note}”` : t(r.title)}</span>
          <span>{r.doneAt ? t("Done") : t("Sent")}</span>
          {!r.doneAt && <button type="button" className="mv-step" disabled={busy} onClick={() => void send({ type: "cancel", id: r.id }, () => undefined)}>{t("Cancel")}</button>}
        </div>)}
      </>}
    </section>
  );
}

function Bookings({ room, act, times }: { room: Room; act: Act; times: Parameters<typeof Book>[0]["load"] }) {
  const [booking, setBooking] = useState<Booking | null>(null), [problem, setProblem] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const send = async (command: RoomCommand) => {
    setBusy(true); setProblem(null);
    const r = await act(command);
    setBusy(false);
    if ("error" in r) setProblem(r.error);
    return !("error" in r);
  };
  return <>
    {problem && <p className="mv-notice is-error" role="alert">{t(problem)}</p>}
    {booking ? <Book look="phone" value={booking} set={setBooking} close={() => setBooking(null)} load={times} send={send} />
      : <BookingList look="phone" room={room} busy={busy} open={(what) => { setProblem(null); setBooking({ what }); }} cancel={(id) => void send({ type: "cancel-booking", id })} />}
  </>;
}

/** Reception's messages as texts, to a number the guest confirmed. */
function Texts({ countries, number, send }: { countries: TextCountry[]; number: string | null; send: (path: string, body?: object, method?: string) => Promise<string | null> }) {
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null);
  async function go(path: string, body?: object, method?: string) {
    setBusy(true); setProblem(null);
    const wrong = await send(path, body, method);
    setBusy(false); setProblem(wrong);
    return !wrong;
  }
  return (
    <section className="mv-section mv-texts" aria-label={t("Messages on your phone")}>
      <h2 className="mv-h2">{t("Messages on your phone")}</h2>
      {number ? <>
        <p role="status">{t("Reception’s messages also go to {number} until you check out.", { number })}</p>
        <button type="button" className="mv-action" disabled={busy} onClick={() => void go("", undefined, "DELETE")}>{t("Stop the texts")}</button>
      </> : <TextSignIn countries={countries} agreement={null} agreed button={t("Confirm")} busy={busy} invalid={!!problem}
        title="Get reception’s messages as texts until you check out." note="Your number is deleted when you check out. The company that sends the texts may keep it."
        ask={(country, typed) => go("", { country, number: typed })} enter={(code) => void go("/code", { code })} />}
      {problem && <p id="portal-error" className="mv-notice is-error" role="alert">{t(problem)}</p>}
    </section>
  );
}

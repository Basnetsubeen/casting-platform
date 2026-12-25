import { useEffect, useState, type CSSProperties } from "react";
import { QRCodeSVG } from "qrcode.react";
import type { LandingPageData } from "../types/landing";
import { imageSrc } from "../utils/mediaUrl";
import { buildPairingUrl } from "../utils/pairUrl";
import "./meeting-room.css";

type Event = { title: string; startsAt: string; endsAt: string };
/** Mirrors GET /api/rooms/:roomNumber/meeting in backend/src/meeting-casting.ts. */
export type MeetingRoom = { room: string; now: string; on: Event | null; next: Event[] };

const MIN = 60_000;
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const minutes = (n: number) => `${n} ${n === 1 ? "minute" : "minutes"}`;

/** The screen of a meeting room: what is on, what comes next, and how to put a phone or laptop on it. */
export function MeetingRoomView({ landing, room, code, failing }: { landing: LandingPageData; room: MeetingRoom; code: string | null; failing: boolean }) {
  // The hotel's clock, so a TV with the wrong time still says the right thing.
  const [off] = useState(() => Date.parse(room.now) - Date.now()), [now, setNow] = useState(() => Date.now() + off);
  useEffect(() => { const t = setInterval(() => setNow(Date.now() + off), 5000); return () => clearInterval(t); }, [off]);
  const { on, next } = room, starts = on ? Math.ceil((Date.parse(on.startsAt) - now) / MIN) : 0, left = on ? Math.ceil((Date.parse(on.endsAt) - now) / MIN) : 0;
  const soon = next[0] && new Date(next[0].startsAt).toDateString() === new Date(now).toDateString() ? next[0] : null;
  return <div className="meet" style={{ "--meet": landing.primaryColor || "#1f2a44" } as CSSProperties} data-free={!on || undefined}>
    <main>
      <header>{landing.logoUrl ? <img src={imageSrc(landing.logoUrl)} alt={landing.hotelName} /> : <span>{landing.hotelName}</span>}<time>{new Date(now).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time></header>
      <div className="meet-now">
        <h1>{room.room}</h1>
        {on ? <><p className="meet-title">{on.title}</p>
          <p>{starts > 0 ? `Starts in ${minutes(starts)}, until ${clock(on.endsAt)}` : `Until ${clock(on.endsAt)}`}</p>
          {starts <= 0 && left > 0 && left <= 10 && <p className="meet-end" role="status">Ends in {minutes(left)}. Casting stops then.</p>}</>
          : <p className="meet-title">{soon ? `Free until ${clock(soon.startsAt)}` : "Free for the rest of today"}</p>}
      </div>
      {next.length > 0 && <section aria-label="Next in this room"><h2>Next</h2><ol>{next.slice(0, 3).map((e) => <li key={e.startsAt + e.title}><time>{clock(e.startsAt)} to {clock(e.endsAt)}</time><span>{e.title}</span></li>)}</ol></section>}
    </main>
    {on && <aside>
      <h2>Show your screen here</h2>
      {code ? <><div className="meet-qr"><QRCodeSVG value={buildPairingUrl(landing, room.room, code)} size={360} includeMargin level="M" fgColor="#171a21" /></div>
        <p className="meet-code">Code <b>{code}</b></p>
        <ol><li>Join the event’s Wi-Fi.</li><li>Scan this with your phone, or type the code on a laptop.</li><li>Press Cast in your app or browser and choose this room.</li></ol></>
        : <p role="status">{failing ? "The code can’t be read right now. Trying again." : "Getting a code…"}</p>}
    </aside>}
  </div>;
}

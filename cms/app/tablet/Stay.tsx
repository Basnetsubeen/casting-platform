"use client";

import { Dining, money, ORDER_STATE, type Menu, type Order } from "./Dining";
import { useEffect, useRef, useState } from "react";
import {
  AlarmClock,
  Blinds,
  BookOpen,
  Cast,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clapperboard,
  CloudSun,
  ConciergeBell,
  DoorClosed,
  Fan,
  Play,
  Lightbulb,
  Minus,
  Moon,
  Pause,
  Plus,
  Power,
  BedDouble,
  Radio,
  Sparkles,
  Sun,
  Tv,
  Volume1,
  Volume2,
  VolumeX,
  Wifi,
  X,
  ClipboardList,
  Clock3,
  Utensils,
  Wine,
  Plane,
  ArrowUpRight,
  AudioLines,
  SlidersHorizontal,
  Sunrise,
  Snowflake,
} from "lucide-react";
import { RoomMap } from "./RoomMap";
import { RoutineEditor, routines, slots, type Slot, type Saved } from "./Routines";
import { QRCodeSVG } from "qrcode.react";

type Device = { name: string; state: string | null };
export type Hardware = {
  scenes: Device[];
  lights: Device[];
  shades: Device[];
  channels: number[];
  tuneByNumber?: boolean;
  climate: { temp: number; mode: string; modes: string[]; fans: string[]; fan: string } | null;
  tv: { on: boolean; title: string; muted: boolean; paused?: boolean; volume?: number | null; channel: number | null } | null;
};
export type Snapshot = {
  requestOptions?: string[];
  room: string;
  guest: string | null;
  hotel: string;
  image?: string;
  weather?: string;
  stay: string | null;
  hardware: Hardware | null;
  privacy: boolean;
  wakeAt: string | null;
  routines: Saved;
  requests: { createdAt: string; id: string; title: string; doneAt: string | null }[];
  wifi: { ssid: string; password: string } | null;
  features?: {cast:boolean;tv:boolean;radio:boolean};
  pairingHost?: string | null;
  pairingCode?: string | null;
  menus: Menu[];
  orders?: Order[];
  currency?: string | null;
  announcements: { title: string; message: string }[];
  services: { name: string; description?: string; phoneNumber?: string; hours?: string }[];
  channels: { name: string; number: number; kind: string }[];
  flights?: { number: string; place: string; time: string }[];
  attribution: string[];
};
const sceneIcons: Record<string, typeof Sun> = {
  Bright: Sun,
  Cinema: Clapperboard,
  Reading: BookOpen,
  Sleep: Moon,
  "All off": Power,
};
const directory = [
  ["Housekeeping", Sparkles],
  ["Dining", Utensils],
  ["Wine cellar", Wine],
  ["Services", ConciergeBell],
  ["Experiences", Sunrise],
  ["Local information", Plane],
] as const;
const nav = [
  ["My room", BedDouble],
  ["Watch", Tv],
  ["Hotel", ConciergeBell],
  ["Requests", ClipboardList],
] as const;
const formatClock = (date: Date) => date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const timeLabel = (at: string) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const escapeWifi = (s: string) => s.replace(/[\\;,:"]/g, (c) => "\\" + c);

/** Same rule as tv-landing/src/utils/pairUrl.ts: a bare IP address or localhost has no certificate. */
const pairingOrigin = (host: string) =>
  /^https?:\/\//i.test(host) ? host : `${/^(localhost|[\d.]+)(:\d+)?$/i.test(host) ? "http" : "https"}://${host}`;

export function Stay({ data, refresh, dispatch, demo = false }: {
  data: Snapshot;
  refresh: () => Promise<void>;
  dispatch: (command: object) => Promise<void>;
  demo?: boolean;
}) {
  const [tab, setTab] = useState<string>("My room");
  const [running, setRunning] = useState(false);
  const [slot, setSlot] = useState<Slot>("morning");
  const [query, search] = useState("");
  const sheet = useRef<HTMLDialogElement>(null);
  const [modal, open] = useState("");
  const [time, setTime] = useState("07:00");
  const [fahrenheit, setFahrenheit] = useState(false);
  const [submitting, setBusy] = useState(false);
  const busy = submitting || running;
  const [notice, setNotice] = useState("");
  const [now, setNow] = useState(Date.now);
  const audio = useRef<AudioContext | null>(null);
  const hw = data.hardware;
  const tv = hw?.tv;
  const canTune = (n:number) => !!tv && (hw?.tuneByNumber || hw?.channels.includes(n));
  const lineup = data.channels.filter((c) => canTune(c.number));
  const currentChannel = lineup.findIndex((c) => c.number === tv?.channel);
  const climate = hw?.climate;
  const unavailable = (screenName: string) => {
    if (screenName === "TV remote") return !tv;
    if (screenName === "Climate") return !climate;
    if (screenName === "Lighting") return !hw?.lights.some(l => l.state) && !hw?.scenes.some(s => s.state);
    if (screenName === "Shades") return !hw?.shades.some(s => s.state);
    return false;
  };
  const ringing = !!data.wakeAt && Date.parse(data.wakeAt) <= now && now - Date.parse(data.wakeAt) < 300000;
  const pending = data.requests.filter((r) => !r.doneAt);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(timer);
      void audio.current?.close();
    };
  }, []);
  useEffect(() => {
    if (!ringing) return;
    const timer = setInterval(() => {
      const ctx = (audio.current ??= new AudioContext());
      const tone = ctx.createOscillator();
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.15, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.75);
      tone.frequency.value = 660;
      tone.connect(gain).connect(ctx.destination);
      tone.start();
      tone.stop(ctx.currentTime + 0.8);
    }, 1100);
    return () => clearInterval(timer);
  }, [ringing]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  const stayActive = useRef(true);
  useEffect(() => {
    stayActive.current = true;
    return () => {
      stayActive.current = false;
    };
  }, []);
  async function runStep(command: object) {
    if (!stayActive.current || document.hidden) throw Error("Stay unavailable.");
    await dispatch(command);
  }
  async function send(command: object, message = "") {
    if (busy) return false;
    setBusy(true);
    try {
      await runStep(command);
      setNotice(message);
      await refresh();
      return true;
    } catch (e) {
      setNotice((e as Error).message);
      await refresh();
      return false;
    } finally {
      setBusy(false);
    }
  }
  const offered = (title: string) => !data.requestOptions || data.requestOptions.includes(title);
  function request(title: string) {
    const placed = pending.find((r) => r.title === title);
    return (
      <button
        key={title}
        disabled={busy}
        onClick={() =>
          placed
            ? send({ type: "cancel", id: placed.id }, "Request cancelled")
            : send({ type: "request", title }, "Request sent to the front desk")
        }
      >
        {placed ? "Cancel · " + title : title}
      </button>
    );
  }
  function scene(name: string) {
    const Icon = sceneIcons[name];
    return (
      <button
        key={name}
        disabled={busy || !hw?.scenes.find((s) => s.name === name)?.state}
        onClick={() => send({ type: "scene", name }, name + " scene requested")}
      >
        <Icon />
        {name}
      </button>
    );
  }
  const temp = climate ? (fahrenheit ? climate.temp * 1.8 + 32 : climate.temp).toFixed(1) + "°" : "—";
  const temperature = (
    <div className="temperature">
      <button
        className="degree"
        aria-label="Toggle temperature unit"
        disabled={!climate}
        onClick={() => setFahrenheit(!fahrenheit)}
      >
        {temp}
        <small>{fahrenheit ? "F" : "C"}</small>
      </button>
      <div className="pair">
        {[-0.5, 0.5].map((step) => (
          <button
            key={step}
            aria-label={step < 0 ? "Cooler" : "Warmer"}
            disabled={busy || !climate || climate.temp + step < 18 || climate.temp + step > 26}
            onClick={() => climate && send({ type: "temperature", value: climate.temp + step })}
          >
            {step < 0 ? <Minus /> : <Plus />}
          </button>
        ))}
      </div>
    </div>
  );
  const menus = data.menus.filter(
    (m) => /wine|bar|beverage/i.test(m.category + " " + m.name) === (modal === "Wine cellar"),
  );
  useEffect(()=>{if(data.features?.cast===false && modal==="Connect your phone") open("");},[data.features?.cast,modal]);
  const screen = ringing ? "Good morning" : modal;
  useEffect(() => {
    if (screen) {
      if (sheet.current && !sheet.current.open) sheet.current.showModal();
      sheet.current?.scrollTo(0, 0);
    } else sheet.current?.close();
  }, [screen]);
  const date = new Date(now);
  const greeting =
    date.getHours() < 12 ? "Good morning" : date.getHours() < 18 ? "Good afternoon" : "Good evening";
  const alarm = data.wakeAt && Date.parse(data.wakeAt) > now ? timeLabel(data.wakeAt) : null;
  const curtain = hw?.shades.find((s) => s.name === "Curtain")?.state;
  const sheer = hw?.shades.find((s) => s.name === "Sheer")?.state;
  const count = hw?.lights.filter((l) => l.state === "on").length ?? 0;
  const remote = (
    <div className="remote">
      <div className="live">
        <Cast />
        <span>
          <small aria-live="polite">
            {tv?.on ? tv.paused ? "Paused" : "Now playing" : "Room TV"}
            {tv?.on && (tv.muted ? " · Muted" : tv.volume != null ? " · " + tv.volume + "%" : "")}
          </small>
          {tv?.on ? tv.title : tv ? "TV off" : "Remote unavailable"}
        </span>
        <button
          aria-label="TV power"
          disabled={!tv || busy}
          aria-pressed={tv?.on}
          onClick={() => send({ type: "tv", action: tv?.on ? "turn_off" : "turn_on" }, "TV power change requested")}
        >
          <Power />
        </button>
      </div>
      <div className="remote-buttons">
        <button
          aria-label="Mute"
          disabled={!tv?.on || busy}
          aria-pressed={tv?.muted}
          onClick={() => send({ type: "mute", value: !tv?.muted })}
        >
          <VolumeX />
        </button>

        {(
          [
            ["volume_down", Volume1],
            ["volume_up", Volume2],
          ] as const
        ).map(([action, Icon]) => (
          <button
            key={action}
            aria-label={action.replaceAll("_", " ")}
            disabled={!tv?.on || busy}
            onClick={() => send({ type: "tv", action }, action === "volume_up" ? "Volume up requested" : "Volume down requested")}
          >
            <Icon />
          </button>
        ))}
        {[-1, 1].map((step) => {
          const changeChannel = currentChannel >= 0;
          const label = (step < 0 ? "Previous " : "Next ") + (changeChannel ? "channel" : "track");
          return (
            <button
              key={step}
              aria-label={label}
              disabled={!tv?.on || busy}
              onClick={() =>
                changeChannel
                  ? send({
                      type: "channel",
                      number: lineup[(currentChannel + step + lineup.length) % lineup.length].number,
                    })
                  : send({ type: "tv", action: step < 0 ? "media_previous_track" : "media_next_track" })
              }
            >
              {step < 0 ? <ChevronDown /> : <ChevronUp />}
              {changeChannel && <small>CH</small>}
            </button>
          );
        })}
        <button
          aria-label="Play or pause"
          disabled={!tv?.on || busy}
          onClick={() => send({ type: "tv", action: "media_play_pause" }, "Playback change requested")}
        >
          {tv?.paused ? <Play /> : <Pause />}
        </button>
      </div>
    </div>
  );
  const activity = (
    <>
      {!data.requests.length && !data.orders?.length && <p>Requests you send to the hotel will appear here.</p>}
      {data.orders?.map((o) => (
        <article className="activity" key={o.id}>
          {o.state === "DELIVERED" ? <Check /> : <Utensils />}
          <div>
            <h3>{o.lines.map((l) => (l.qty > 1 ? l.qty + " × " : "") + l.name).join(", ")}</h3>
            <p>
              {o.minibar ? "On your room bill" : ORDER_STATE[o.state]}
              {["NEW", "PREPARING"].includes(o.state) && ", ready about " + timeLabel(o.dueAt)}. {money(o.totalCents, o.currency)}
              {o.state === "CANCELLED" ? ", not charged." : " on the room bill."}
            </p>
          </div>
          {o.state === "NEW" && (
            <button aria-label={"Cancel order " + o.number} disabled={busy} onClick={() => send({ type: "cancel-order", id: o.id }, "Order cancelled")}>
              Cancel
            </button>
          )}
        </article>
      ))}
      {data.requests.map((r) => (
        <article className="activity" key={r.id}>
          {r.doneAt ? <Check /> : <Clock3 />}
          <div>
            <h3>{r.title}</h3>
            <p>
              Sent {timeLabel(r.createdAt)} · {r.doneAt ? "Completed " + timeLabel(r.doneAt) : "Waiting for staff"}
            </p>
          </div>
          {!r.doneAt && (
            <button
              aria-label={"Cancel " + r.title}
              disabled={busy}
              onClick={() => send({ type: "cancel", id: r.id }, "Request cancelled")}
            >
              Cancel
            </button>
          )}
        </article>
      ))}
    </>
  );
  return (
    <main className="suite">
      <nav className="rail" aria-label="Guest services">
        <button className="home-mark" aria-label="Return to my room" onClick={() => setTab("My room")}>
        <svg
          className="monogram"
          aria-hidden="true"
          viewBox="0 0 50 50"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
        >
          {[5, 12, 19].map((i) => (
            <path
              key={i}
              d={"M" + i + " 44V25a" + (25 - i) + " " + (25 - i) + " 0 0 1 " + (50 - 2 * i) + " 0V44"}
            />
          ))}
          <path d="M2 44h46M25 28v16" />
        </svg>
        </button>
        <div className="rail-nav">
          {nav.map(([name, Icon]) => (
            <button key={name} aria-label={name} aria-pressed={tab === name} onClick={() => setTab(name)}>
              <Icon />
              {name}
              {name === "Requests" && pending.length > 0 && <b>{pending.length}</b>}
            </button>
          ))}
        </div>
        <button className="bedside" onClick={() => open("Bedside clock")}>
          <Moon />
          Bedside
        </button>
      </nav>
      <div className="canvas">
        <header className="mast">
          <div>
            <div className="eyebrow">
              {data.hotel} <i /> Room {data.room}
            </div>
            <h1>
              {tab === "My room"
                ? greeting + (data.guest ? ", " + data.guest : "")
                : tab === "Hotel"
                  ? "At the hotel"
                  : tab === "Requests"
                    ? "Your requests"
                    : "Watch & listen"}
            </h1>
          </div>
          <div className="utilities">
            <button className="weather" aria-label="Local information" onClick={() => open("Local information")}>
              {data.weather && (
                <>
                  <CloudSun />
                  {data.weather}
                </>
              )}
            </button>
            <button aria-label="Bedside clock" onClick={() => open("Bedside clock")}>
              {formatClock(date)}
            </button>
            <button className="round" aria-label="Wi-Fi" onClick={() => open("Wi-Fi")}>
              <Wifi />
            </button>
          </div>
        </header>
        {tab === "My room" && (
          <>
            <div className="room-grid">
              <div className="stage">
                <RoomMap lights={hw?.lights ?? []} tv={tv?.on} shade={curtain} sheer={sheer} open={open}
                  busy={busy} toggleLamp={(name, on) => send({type: "light", name, on}, name + " change requested")} />
              </div>
              <section className="comfort panel">
                <button className="climate-label" onClick={() => open("Climate")} aria-label="Climate">
                  <Snowflake />
                  Climate<span>{climate?.mode ?? "Unavailable"}</span>
                  <ChevronRight />
                </button>
                {climate && temperature}
                <div className="settings">
                  <button onClick={() => open("Lighting")}>
                    <Lightbulb />
                    Lighting
                    <small className="lamp-count">
                      {hw?.lights.some((l) => l.state)
                        ? count + " on"
                        : hw?.scenes.some((s) => s.state)
                          ? "Scenes"
                          : "Unavailable"}
                    </small>
                    <ChevronRight />
                  </button>
                  <button onClick={() => open("Shades")}>
                    <Blinds />
                    Shades<small>{curtain || sheer || "Unavailable"}</small>
                    <ChevronRight />
                  </button>
                  <button aria-label="Wake-up alarm" onClick={() => open("Wake-up alarm")}>
                    <AlarmClock />
                    Wake-up<small>{alarm || "Off"}</small>
                    <ChevronRight />
                  </button>
                  <button
                    role="switch"
                    aria-checked={data.privacy}
                    disabled={busy}
                    onClick={() =>
                      send(
                        { type: "privacy", value: !data.privacy },
                        data.privacy ? "Privacy off" : "Do not disturb shown at the front desk",
                      )
                    }
                  >
                    <DoorClosed />
                    Do not disturb
                    <span className="toggle" />
                  </button>
                </div>
              </section>
            </div>
            <section className="routine-strip">
              <div className="line">
                <h2>Routines</h2>
                <small>Tap to customise or run</small>
              </div>
              <div className="routines">
                {slots.map((k) => {
                  const { icon: Icon, name } = routines[k];
                  return (
                    <button
                      className={k}
                      aria-label={name}
                      key={k}
                      onClick={() => {
                        setSlot(k);
                        open(name);
                      }}
                    >
                      <Icon />
                      <span>
                        {name}
                        {data.routines?.[k] && <small>Custom</small>}
                      </span>
                      <ChevronRight />
                    </button>
                  );
                })}
              </div>
            </section>
          </>
        )}
        {tab === "Watch" && (
          <div className="watch">
            <section>
              {remote}
              {data.features?.cast!==false && <button className="cast" onClick={() => open("Connect your phone")}>
                <Cast />
                Cast or AirPlay
                <ArrowUpRight />
              </button>}
            </section>
            {(data.features?.tv !== false || data.features.radio) && <section className="panel guide">
              <div className="line">
                <h2>{data.features?.tv === false ? "Radio" : data.features?.radio === false ? "Live TV" : "TV & radio"}</h2>
                <AudioLines />
              </div>
              <input
                aria-label="Search channels"
                type="search"
                placeholder="Find a channel by name or number"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
              {!data.channels.some((c) =>
                (c.number + " " + c.name).toLowerCase().includes(query.toLowerCase()),
              ) && <p>{query ? "No matching channels." : "No channels are currently listed."}</p>}
              {data.channels
                .filter((c) => (c.number + " " + c.name).toLowerCase().includes(query.toLowerCase()))
                .map((c) => (
                  <button
                    key={c.number}
                    aria-pressed={tv?.channel === c.number}
                    disabled={busy || !canTune(c.number)}
                    onClick={() => send({ type: "channel", number: c.number }, "Channel requested")}
                  >
                    {c.kind === "RADIO" ? <Radio /> : <Tv />} {c.number} · {c.name}
                    {canTune(c.number) ? <ChevronRight /> : <small>{tv ? "On TV only" : "TV unavailable"}</small>}
                  </button>
                ))}
            </section>}
          </div>
        )}
        {tab === "Hotel" && (
          <>
            <div className="directory">
              {directory.map(([name, Icon]) => (
                <button key={name} onClick={() => open(name)}>
                  <Icon />
                  {name}
                  <ArrowUpRight />
                </button>
              ))}
            </div>
            <div className="hotel-content">
              {data.image && /^(https:\/\/|\/(?!\/)|data:image\/(jpeg|png|webp);base64,)/.test(data.image) && (
                <img alt="" src={data.image} />
              )}
              <div>
                <h2>Hotel updates</h2>
                {!data.announcements.length && (
                  <p>Need advice or local recommendations? Our concierge can help.</p>
                )}
                {data.announcements.map((a, i) => (
                  <article key={i}>
                    <h3>{a.title}</h3>
                    <p>{a.message}</p>
                  </article>
                ))}
                {offered("Concierge") && request("Concierge")}
              </div>
            </div>
          </>
        )}
        {tab === "Requests" && (
          <>
            <div className="line">
              <h2>{pending.length} pending</h2>
              <button className="primary" onClick={() => open("New request")}>
                New request <Plus />
              </button>
            </div>
            {data.privacy && <p>Do not disturb is on. Staff can see your privacy preference.</p>}
            <section className="panel log">{activity}</section>
          </>
        )}
      </div>
      <dialog
        className={screen === "Bedside clock" ? "room-sheet clock" : "room-sheet"}
        ref={sheet}
        aria-label={screen}
        onCancel={(e) => {
          e.preventDefault();
          if (!ringing && !running) open("");
        }}
        onClick={(e) => {
          if (e.target === sheet.current && !ringing && !running) open("");
        }}
      >
        <section className="sheet">
          <div className="line">
            <h2>{screen}</h2>
            {!ringing && (
              <button className="round" aria-label="Close" disabled={running} onClick={() => open("")}>
                <X />
              </button>
            )}
          </div>
          {screen === "Bedside clock" && (
            <div className="clock-face">
              <span>{date.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}</span>
              <strong>{formatClock(date)}</strong>
              <button onClick={() => open("Wake-up alarm")}>
                <AlarmClock />
                {alarm ? "Alarm · " + alarm : "Set alarm"}
              </button>
              {alarm && <p className="clock-note">Keep the app open, connected and audible.</p>}
            </div>
          )}
          {ringing && (
            <>
              <button className="primary" disabled={busy} onClick={() => send({ type: "alarm", at: null })}>
                Dismiss alarm
              </button>
              <button
                disabled={busy}
                onClick={() =>
                  send(
                    { type: "alarm", at: new Date(Date.now() + 9 * 60000).toISOString() },
                    "Snoozed for 9 minutes",
                  )
                }
              >
                Snooze 9 minutes
              </button>
            </>
          )}
          {screen === routines[slot].name && (
            <RoutineEditor
              key={slot}
              slot={slot}
              hardware={hw}
              saved={data.routines ?? {}}
              busy={busy}
              send={send}
              runStep={runStep}
              finish={refresh}
              running={running}
              setRunning={setRunning}
            />
          )}
          {screen === "TV remote" && (
            <>
              {remote}
              <button
                onClick={() => {
                  open("");
                  setTab("Watch");
                }}
              >
                Browse channels <ChevronRight />
              </button>
            </>
          )}
          {screen === "Lighting" && (
            <>
              <h3>Scenes</h3>
              <div className="scenes">{Object.keys(sceneIcons).map(scene)}</div>
              <h3>Individual lights</h3>
              {hw?.lights.map((l) => (
                <button
                  key={l.name}
                  aria-label={l.name}
                  disabled={!l.state || busy}
                  aria-pressed={l.state === "on"}
                  onClick={() => send({ type: "light", name: l.name, on: l.state !== "on" })}
                >
                  <Lightbulb />
                  {l.name}
                  <small>{l.state || "Unavailable"}</small>
                </button>
              ))}
            </>
          )}
          {screen === "Shades" && (
            <>
              {hw?.shades.map((s) => (
                <article key={s.name}>
                  <h3>
                    {s.name} · {s.state || "Unavailable"}
                  </h3>
                  <div className="segments">
                    {["open", "stop", "close"].map((action) => (
                      <button
                        key={action}
                        disabled={!s.state || busy}
                        onClick={() => send({ type: "shade", name: s.name, action }, s.name + " · " + action + " requested")}
                      >
                        {action}
                      </button>
                    ))}
                  </div>
                </article>
              ))}
            </>
          )}
          {screen === "Climate" && climate && (
              <>
                <h3>Target temperature</h3>
                {temperature}
                <h3>
                  <SlidersHorizontal /> Mode
                </h3>
                <div className="segments">
                  {climate.modes.map((value) => (
                    <button
                      key={value}
                      disabled={busy}
                      aria-pressed={value === climate.mode}
                      onClick={() => send({ type: "mode", value })}
                    >
                      {value}
                    </button>
                  ))}
                </div>
                <h3>
                  <Fan /> Fan
                </h3>
                <div className="segments">
                  {climate.fans.map((value) => (
                    <button
                      key={value}
                      disabled={busy}
                      aria-pressed={value === climate.fan}
                      onClick={() => send({ type: "fan", value })}
                    >
                      {value}
                    </button>
                  ))}
                </div>
              </>
            )}
          {screen === "New request" && (
            <>
              {data.privacy && <p>Do not disturb is on.</p>}
              {(data.requestOptions ?? ["Housekeeping", "Fresh towels", "Water", "Front desk", "Concierge", "Dining assistance"]).map(
                request,
              )}
            </>
          )}
          {screen === "Wi-Fi" &&
            (demo ? (
              <p>Guest Wi-Fi is simulated here. A configured hotel iPad shows the guest network QR code.</p>
            ) : data.wifi ? (
              <>
                <p>{data.wifi.ssid}</p>
                <QRCodeSVG
                  size={185}
                  value={
                    "WIFI:T:" +
                    (data.wifi.password ? "WPA" : "nopass") +
                    ";S:" +
                    escapeWifi(data.wifi.ssid) +
                    ";P:" +
                    escapeWifi(data.wifi.password) +
                    ";;"
                  }
                />
                <p>Scan with your phone to connect.</p>
              </>
            ) : (
              <p>Contact the front desk for guest Wi-Fi access.</p>
            ))}
          {screen === "Housekeeping" && (
            <>
              {data.privacy && <p>Do not disturb is on.</p>}
              {["Housekeeping", "Fresh towels", "Water"].map(request)}
            </>
          )}
          {screen === "Wake-up alarm" && (
            <>
              <p>The alarm sounds on this iPad. Keep the app open, connected and audible.</p>
              <input type="time" aria-label="Alarm time" value={time} onChange={(e) => setTime(e.target.value)} />
              <button
                className="primary"
                disabled={!time || busy}
                onClick={async () => {
                  const ctx = (audio.current ??= new AudioContext());
                  void ctx.resume();
                  const [hour, minute] = time.split(":").map(Number);
                  const at = new Date();
                  at.setHours(hour, minute, 0, 0);
                  if (+at <= Date.now()) at.setDate(at.getDate() + 1);
                  if (await send({ type: "alarm", at: at.toISOString() }, "Alarm set")) open("");
                }}
              >
                Set alarm
              </button>
              {data.wakeAt && (
                <button
                  onClick={async () => {
                    if (await send({ type: "alarm", at: null })) open("");
                  }}
                >
                  Cancel alarm
                </button>
              )}
            </>
          )}
          {screen === "Connect your phone" && (
            <>
              <h3>Cast from your phone</h3>
              {demo && <p>This preview has no receiver. Pairing is available on a configured room TV.</p>}
              <p>
                Connect to guest Wi-Fi and follow the pairing instructions on your room TV. Select Cast or AirPlay
                where available.
              </p>
              {data.pairingCode && data.pairingHost && (
                <QRCodeSVG
                  size={140}
                  value={
                    pairingOrigin(data.pairingHost.trim().replace(/\/+$/, "")) +
                    "/?pair=1&room=" +
                    encodeURIComponent(data.room) +
                    "&code=" +
                    data.pairingCode
                  }
                />
              )}
            </>
          )}
          {(screen === "Dining" || screen === "Wine cellar") && (
            <>
              <Dining menus={menus} currency={data.currency ?? null} busy={busy} onOrder={send} />
              {offered("Dining assistance") && request("Dining assistance")}
            </>
          )}
          {screen === "Services" && (
            <>
              {offered("Front desk") && request("Front desk")}
              {offered("Housekeeping") && request("Housekeeping")}
              {data.services.map((s, i) => (
                <article key={i}>
                  <h3>{s.name}</h3>
                  <p>{s.description}</p>
                  {s.hours} {s.phoneNumber}
                </article>
              ))}
            </>
          )}
          {screen === "Experiences" && (
            <>
              {offered("Concierge") && request("Concierge")}
              {data.announcements.map((a, i) => (
                <article key={i}>
                  <h3>{a.title}</h3>
                  {a.message}
                </article>
              ))}
            </>
          )}
          {screen === "Local information" && (
            <>
              <p>{data.weather}</p>
              <button onClick={() => open("Wi-Fi")}>Guest Wi-Fi</button>
              <button onClick={() => open("Wake-up alarm")}>Wake-up alarm</button>
              {!!data.flights?.length && <h3>Departures</h3>}
              {data.flights?.map((f, i) => (
                <p key={i}>
                  {f.number} · {f.place} · {f.time}
                </p>
              ))}
              <p>{data.attribution?.join(" · ")}</p>
            </>
          )}

          {unavailable(screen) && (
            <>
              <p>We can’t reach this control. Try again or ask the front desk for help.</p>
              <button disabled={busy} onClick={async () => {
                setBusy(true);
                try { await refresh(); } finally { setBusy(false); }
              }}>{busy ? "Checking…" : "Check connection"}</button>
              <button onClick={() => open("New request")}>Request help</button>
            </>
          )}
          {notice && screen && (
            <div role="status" className="toast">
              {notice}
            </div>
          )}
        </section>
      </dialog>
      {notice && !screen && (
        <div role="status" className="toast">
          {notice}
        </div>
      )}
    </main>
  );
}

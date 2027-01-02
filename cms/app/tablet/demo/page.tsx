"use client";

import { useEffect, useRef, useState } from "react";
import { Stay, type Snapshot } from "../Stay";
import type { Day } from "../Booking";
import type { Slot, Saved } from "../Routines";

const devices = (names: string[], active: number[]) =>
  names.map((name, i) => ({ name, state: active.includes(i) ? "on" : "off" }));

function exampleRoom(): Snapshot {
  return {
    hotel: "The Haven · Demo", room: "201", guest: "Alex", stay: "preview",
    weather: "22°C · Partly cloudy", privacy: false, routines: {}, wakeAt: null,
    bookables: [{ id: "spa", name: "Massage", about: "One hour in the spa, on level 1.", minutes: 60, most: 2 }], bookings: [],
    requests: [], attribution: [], wifi: null,
    phone: { system: "3cx", name: "", link: "https://calls.example.com/reception", own: false, number: "1201", calls: "international", note: "Calls abroad go on the room bill.", numbers: [{ label: "Reception", number: "9" }, { label: "Spa", number: "21" }] },
    menus: [
      { name: "Room service", category: "Dining", items: [
        { id: "d1", name: "Ricotta toast", description: "Local honey, fresh figs and sourdough", price: "$16" },
        { id: "d2", name: "Lemon linguine", description: "Garden basil, capers and aged parmesan", price: "$28" },
      ] },
      { name: "Cellar selection", category: "Wine", items: [
        { id: "d3", name: "Hunter Valley Semillon", description: "By the glass", price: "$14" },
      ] },
    ],
    announcements: [{ title: "Sunset on the terrace", message: "Join us on Level 8 for live music from 6 pm." }],
    services: [{ name: "Reception", hours: "24 hours", phoneNumber: "Dial 0" },
      { name: "Pool", hours: "6 am to 9 pm", description: "Level 5" }],
    channels: ["City news", "Ocean discovery", "Classic cinema", "Slow jazz"].map((name, i) =>
      ({ number: i + 1, name, kind: i === 3 ? "RADIO" : "TV" })),
    hardware: {
      lights: devices(["Left pendant", "Right pendant", "Cove", "Ceiling", "Night", "Bath"], [0, 2, 4]),
      shades: ["Curtain", "Sheer"].map(name => ({ name, state: "open" })),
      scenes: ["Bright", "Reading", "Cinema", "Sleep", "All off"].map(name => ({ name, state: "available" })),
      channels: [1, 2, 3, 4],
      climate: { temp: 21, mode: "cool", modes: ["cool", "heat", "auto", "off"], fan: "medium",
        fans: ["low", "medium", "high", "auto"] },
      tv: { on: true, muted: false, title: "Ocean discovery", channel: 2, volume: 30, paused: false },
    },
  };
}

/** The next three days, always the same free times. */
const freeTimes = async (): Promise<Day[]> => [1, 2, 3].map((n) => {
  const d = new Date(); d.setDate(d.getDate() + n);
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return { day, times: ["10:00", "11:00", "14:00", "15:00", "16:00"].map((time, i) => ({ at: day + "T" + time, time, left: 1 + (i % 2) })) };
});

const lightsByScene = {
  Bright: [0, 1, 2, 3, 5], Reading: [0, 1, 2], Cinema: [2, 4], Sleep: [4], "All off": [] as number[],
};
type Action =
  | { type: "light"; name: string; on: boolean }
  | { type: "scene"; name: keyof typeof lightsByScene }
  | { type: "temperature"; value: number }
  | { type: "mode" | "fan"; value: string }
  | { type: "shade"; name: string; action: "open" | "close" | "stop" }
  | { type: "tv"; action: string }
  | { type: "channel"; number: number }
  | { type: "mute" | "privacy"; value: boolean }
  | { type: "routine"; slot: Slot; settings: Saved[Slot] | null }
  | { type: "alarm"; at: string | null }
  | { type: "request"; title: string }
  | { type: "book"; bookableId: string; at: string; people: number }
  | { type: "cancel" | "cancel-booking"; id: string };

// The demo uses only in-memory fixtures and never calls the enrollment or control APIs.
export default function TabletDemo() {
  const [room] = useState(exampleRoom);
  const [data, setData] = useState<Snapshot | null>(null);
  const serial = useRef(0);
  async function refresh() { setData(structuredClone(room)); }
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      let changed = false;
      for (const r of room.requests) {
        if (!r.doneAt && Date.now() - Date.parse(r.createdAt) >= 12000) {
          r.doneAt = new Date().toISOString();
          changed = true;
        }
      }
      for (const s of room.hardware!.shades) {
        if (s.state === "opening" || s.state === "closing") {
          s.state = s.state === "opening" ? "open" : "closed";
          changed = true;
        }
      }
      if (changed) void refresh();
    }, 2000);
    return () => clearInterval(timer);
  }, [room]);

  async function dispatch(command: object) {
    const c = command as Action;
    const { lights, shades, tv, climate } = room.hardware!;
    switch (c.type) {
      case "temperature": climate!.temp = c.value; break;
      case "mode": case "fan": climate![c.type] = c.value; break;
      case "light": lights.find(l => l.name === c.name)!.state = c.on ? "on" : "off"; break;
      case "scene":
        lights.forEach((l, i) => { l.state = lightsByScene[c.name].includes(i) ? "on" : "off"; });
        break;
      case "shade": {
        const shade = shades.find(s => s.name === c.name)!;
        if (c.action !== "stop") shade.state = c.action === "open" ? "opening" : "closing";
        else if (shade.state === "opening" || shade.state === "closing") shade.state = "stopped";
        break;
      }
      case "tv":
        if (c.action.startsWith("turn_")) tv!.on = c.action === "turn_on";
        else if (c.action === "media_play_pause") tv!.paused = !tv!.paused;
        else if (c.action.startsWith("volume_")) {
          tv!.volume = Math.min(100, Math.max(0, tv!.volume! + (c.action === "volume_up" ? 5 : -5)));
        }
        break;
      case "channel":
        Object.assign(tv!, { channel: c.number, on: true, paused: false, title: room.channels[c.number - 1].name });
        break;
      case "mute": tv!.muted = c.value; break;
      case "privacy": room.privacy = c.value; break;
      case "alarm": room.wakeAt = c.at; break;
      case "routine":
        if (c.settings) room.routines[c.slot] = c.settings;
        else delete room.routines[c.slot];
        break;
      case "request":
        room.requests.unshift({ id: String(++serial.current), title: c.title, createdAt: new Date().toISOString(), doneAt: null });
        break;
      case "book":
        room.bookings!.push({ id: String(++serial.current), name: room.bookables![0].name, at: c.at, day: c.at.slice(0, 10), time: c.at.slice(11), people: c.people });
        break;
      case "cancel-booking": room.bookings = room.bookings!.filter(b => b.id !== c.id); break;
      case "cancel": room.requests = room.requests.filter(r => r.id !== c.id); break;
      default: throw new Error("This action is unavailable in the demo.");
    }
  }
  return data ? <Stay data={data} dispatch={dispatch} refresh={refresh} times={freeTimes} demo /> : <p>Opening demo room…</p>;
}

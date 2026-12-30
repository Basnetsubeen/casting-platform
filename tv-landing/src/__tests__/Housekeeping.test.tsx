import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GuestServicesView } from "../guest/GuestServicesView";
import { measure } from "../guest/Housekeeping";
import { WeatherView } from "../views/WeatherView";
import type { HomeTile, TvHome } from "../types/tvHome";

const theme: TvHome["theme"] = { colors: { primary: "#123456", secondary: "#222222", tertiary: "#333333", quaternary: "#444444", text: "#ffffff" }, font: "modern", tileStyle: "pill" };
const tile: HomeTile = { id: "g1", type: "guest-services", label: "Guest services", icon: "concierge", highlight: false, items: [] };
const props = { tile, theme, roomNumber: "204", tv: null };
const inside = { token: "t1", name: "Mia", room: "204", occupied: false, state: null, currency: "AUD", items: [{ id: "i1", name: "Soda", priceCents: 400 }], refill: { until: "2026-12-30T01:00:00.000Z", items: [{ name: "Water", qty: 2 }] } };
let room: Record<string, any>, posts: [string, any][];
const press = (key: string) => act(async () => { fireEvent.keyDown(document.activeElement ?? window, { key }); });

beforeEach(() => {
  localStorage.setItem("roomTvToken", "tok"); posts = [];
  room = { room: "204", occupied: false, stay: null, options: [], requests: [], messages: [], wakeUp: null, survey: null, album: null, staff: true };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return new Response(JSON.stringify({ ...room, now: new Date().toISOString() }));
    const body = JSON.parse(init.body as string); posts.push([new URL(url, "http://x").pathname, body]);
    if (url.endsWith("/enter")) return body.pin === "240816" ? new Response(JSON.stringify(inside)) : new Response(JSON.stringify({ message: "That code isn’t right." }), { status: 403 });
    const c = body.command;
    return new Response(JSON.stringify({ ...inside, state: c.state ?? null, refill: c.type === "refilled" ? null : inside.refill }));
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); });

it("lets staff in with their code, in an empty room too, by remote only", async () => {
  render(<StrictMode><GuestServicesView {...props} /></StrictMode>);
  (await screen.findByRole("button", { name: "Hotel staff" })).focus();
  await press("Enter");
  expect(screen.getByText("Enter your own staff code. Press Back to cancel.")).toBeTruthy();
  for (const d of "111111") await press(d);
  await press("Enter");
  expect(await screen.findByText("That code isn’t right.")).toBeTruthy();
  for (const d of "240816") await press(d);
  await press("Enter");
  expect(await screen.findByRole("heading", { name: "Room 204" })).toBeTruthy();
  expect(posts.at(-1)![0]).toBe("/api/tv/housekeeping/enter"); // still signed in
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Clean" })); });
  expect(posts.at(-1)).toEqual(["/api/tv/housekeeping", { token: "t1", command: { type: "state", state: "CLEAN" } }]);
  screen.getByRole("spinbutton", { name: "Soda" }).focus();
  await press("ArrowRight"); await press("ArrowRight"); await press("ArrowLeft");
  screen.getByRole("button", { name: "Put on the bill" }).focus();
  await press("Enter");
  expect(document.activeElement?.textContent).toBe("Put on the bill"); // the remote keeps its place
  expect(posts.at(-1)![1].command).toEqual({ type: "minibar", lines: [{ id: "i1", qty: 1 }] });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "It’s refilled" })); });
  expect(screen.queryByText("2 × Water")).toBeNull();
  await press("Escape");
  expect(screen.queryByRole("heading", { name: "Room 204" })).toBeNull();
  expect(posts.at(-1)![1].command).toEqual({ type: "leave" });
});

it("closes the staff screen when nobody uses it, and hides it where the hotel has no codes", async () => {
  render(<GuestServicesView {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "Hotel staff" }));
  vi.useFakeTimers();
  for (const d of "240816") await press(d);
  await press("Enter");
  await act(async () => { await vi.advanceTimersByTimeAsync(10); });
  expect(screen.getByRole("heading", { name: "Room 204" })).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(121_000); });
  expect(screen.queryByRole("heading", { name: "Room 204" })).toBeNull();
  vi.useRealTimers(); cleanup();
  room.staff = false;
  render(<GuestServicesView {...props} />);
  await screen.findByText("Guest services open when you check in.");
  expect(screen.queryByRole("button", { name: "Hotel staff" })).toBeNull();
});

it("shows the group's photos full screen, left and right", async () => {
  Object.assign(room, { occupied: true, stay: "s1", album: { name: "Garden wedding", pictures: [{ id: "a", url: "/media/files/a", title: "Arrival" }, { id: "b", url: "/media/files/b", title: "Dinner" }] } });
  render(<GuestServicesView {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "See the photos (2)" }));
  expect(screen.getByAltText("Arrival")).toBeTruthy();
  await press("ArrowRight"); expect(screen.getByAltText("Dinner")).toBeTruthy();
  await press("ArrowRight"); await press("ArrowLeft"); expect(screen.getByAltText("Dinner")).toBeTruthy();
  await press("Backspace"); expect(screen.queryByAltText("Dinner")).toBeNull();
  expect(screen.getByText("Garden wedding")).toBeTruthy();
});

it("measures from the second piece on, and refuses to guess", async () => {
  let t = 0;
  const body = (...sizes: number[]) => new Response(new ReadableStream({ start(c) { for (const n of sizes) c.enqueue(new Uint8Array(n)); c.close(); } }));
  expect(await measure(body(999, 1_000_000, 1_000_000), () => (t += 80))).toBe(100); // 2 MB in 160 ms
  await expect(measure(body(10), () => 1)).rejects.toThrow();
});

it("shows the hotel's news, and none that is two days old", () => {
  const news = [{ title: "Ferry strike", source: "City Daily", at: new Date().toISOString() }, { title: "Old", source: "City Daily", at: new Date(Date.now() - 3 * 86_400_000).toISOString() }];
  render(<WeatherView {...props} info={{ units: "celsius", weather: null, airport: null, flights: null, attribution: [], news }} />);
  expect(screen.getByText("Ferry strike")).toBeTruthy();
  expect(screen.queryByText("Old")).toBeNull();
});

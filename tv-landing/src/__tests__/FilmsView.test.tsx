import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HomeTile, TvHome } from "../types/tvHome";
import { FilmsView, type Film } from "../views/FilmsView";

const theme: TvHome["theme"] = { colors: { primary: "#123456", secondary: "#222222", tertiary: "#333333", quaternary: "#444444", text: "#ffffff" }, font: "modern", tileStyle: "pill" };
const tile: HomeTile = { id: "f1", type: "films", label: "Films", icon: "videos", highlight: false, items: [] };
const film = (p: Partial<Film>): Film => ({ id: "a", title: "Night train", description: "A long one", genre: "Drama", year: 2020, minutes: 95, rating: "M", language: null, priceCents: 1299, hours: 48, locked: false, posterUrl: null, rented: null, ...p });
let films: Film[], stay: string, sent: { url: string; method: string; body: any }[], refuse: string | null;
beforeEach(() => {
  localStorage.setItem("roomTvToken", "tok"); sent = []; refuse = null; stay = "s1";
  films = [film({}), film({ id: "b", title: "Laugh", genre: "Comedy", priceCents: 0 })];
  const ok = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    if (init.method) sent.push({ url: url.replace(/^.*\/api/, "/api"), method: init.method, body: JSON.parse(init.body as string) });
    if (url.endsWith("/watch")) { if (refuse) return ok({ message: refuse }, 409); const f = films.find((v) => url.includes(`/${v.id}/`))!; f.rented ??= { until: new Date(2026, 11, 27, 20).toISOString(), position: 0 }; return ok({ url: "/api/tv/films/stream/t", position: f.rented.position }); }
    if (url.endsWith("/position")) return new Response(null, { status: 204 });
    if (url.endsWith("/api/tv/films")) return ok({ stay, currency: "AUD", films });
    return ok({ room: "204", now: new Date().toISOString(), occupied: true, stay, options: [], requests: [], messages: [], wakeUp: null, survey: null });
  }));
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); });
const press = (key: string) => act(async () => { fireEvent.keyDown(document.activeElement ?? window, { key }); });
const show = async () => { render(<FilmsView tile={tile} theme={theme} roomNumber="204" tv={null} />); await screen.findByText("Laugh", { selector: "strong" });
  // The titles show a moment before the remote is on the first film. A key pressed in between only gets it there.
  await waitFor(() => expect(document.activeElement).not.toBe(document.body)); };
const rents = () => sent.filter((s) => s.url.endsWith("/watch"));

it("rents with the remote, only after showing the price, and remembers the place", async () => {
  await show();
  await press("ArrowDown"); await press("Enter");
  expect(screen.getByRole("region", { name: "Laugh" })).toBeTruthy();
  expect(document.activeElement?.textContent).toBe("Watch");
  await press("Backspace");
  expect(document.activeElement?.textContent).toContain("Laugh");
  fireEvent.click(screen.getByRole("button", { name: /Night train/ }));
  expect(screen.getByText(/12\.99 goes on the room bill, shown only as “In-room film”/)).toBeTruthy();
  expect(rents()).toEqual([]);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Rent for/ })); });
  expect(rents()).toEqual([{ url: "/api/tv/films/a/watch", method: "POST", body: { stay: "s1", priceCents: 1299 } }]);
  const video = document.querySelector("video")!;
  expect(video.src).toContain("/api/tv/films/stream/t");
  video.currentTime = 700; await act(async () => { fireEvent(video, new Event("timeupdate")); });
  await press("Backspace");
  expect(document.querySelector("video")).toBeNull();
  expect(sent.at(-1)).toEqual({ url: "/api/tv/films/a/position", method: "PUT", body: { stay: "s1", seconds: 700 } });
});
it("continues a rented film without offering to charge again", async () => {
  films[0].rented = { until: new Date(2026, 11, 27, 20).toISOString(), position: 600 };
  await show();
  expect(screen.getByRole("region", { name: "Yours to watch" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Night train/ }));
  expect(screen.queryByText(/Rent for/)).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Continue" })); });
  expect(rents()[0].body).toEqual({ stay: "s1" });
  const video = document.querySelector("video")!;
  await act(async () => { fireEvent(video, new Event("loadedmetadata")); });
  expect(video.currentTime).toBe(600);
});
it("says why a film couldn't be rented, and a locked one asks for the PIN first", async () => {
  films[0].locked = true;
  await show();
  fireEvent.click(screen.getByRole("button", { name: /Night train/ }));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Rent for/ })); });
  expect(rents()).toEqual([]);
  refuse = "That PIN isn’t right.";
  for (const k of ["2", "4", "6", "8"]) await press(k);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "OK" })); });
  expect(rents()[0].body).toEqual({ stay: "s1", pin: "2468", priceCents: 1299 });
  expect(screen.getByText("That PIN isn’t right.")).toBeTruthy();
  expect(document.querySelector("video")).toBeNull();
});
it("a TV that isn't set up can't rent", async () => {
  localStorage.clear();
  render(<FilmsView tile={tile} theme={theme} roomNumber="204" tv={null} />);
  expect(screen.getByText(/once this TV is set up/)).toBeTruthy();
});

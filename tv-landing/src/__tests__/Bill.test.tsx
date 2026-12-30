import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GuestServicesView } from "../guest/GuestServicesView";
import type { HomeTile, TvHome } from "../types/tvHome";

const theme: TvHome["theme"] = { colors: { primary: "#123456", secondary: "#222222", tertiary: "#333333", quaternary: "#444444", text: "#ffffff" }, font: "modern", tileStyle: "pill" };
const props = { tile: { id: "g1", type: "guest-services", label: "Guest services", icon: "concierge", highlight: false, items: [] } as HomeTile, theme, roomNumber: "204", tv: null };
let room: Record<string, unknown>, bill: Record<string, unknown>, status: number, posts: { url: string; body: unknown }[];

beforeEach(() => {
  localStorage.setItem("roomTvToken", "tok");
  posts = []; status = 200;
  room = { room: "204", occupied: true, stay: "stay1", options: [], requests: [], messages: [], wakeUp: null, survey: null, bill: "checkout", checkOut: null };
  bill = { stay: "stay1", items: [{ day: "2026-12-29", text: "Dinner", amountCents: 2500 }, { day: "2026-12-30", text: "Paid by card", amountCents: -2500 }], balanceCents: 0, currency: "USD", more: false, pending: 0, canCheckOut: true, why: null };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") { posts.push({ url, body: JSON.parse(init.body as string) }); room.checkOut = { state: "started", text: "Your check-out has started." }; return new Response(JSON.stringify({ state: "started", text: "Your check-out has started." })); }
    if (url.endsWith("/bill")) await new Promise((r) => setTimeout(r, 30)); // the hotel system takes its time
    if (url.endsWith("/bill")) return new Response(JSON.stringify(status === 200 ? bill : { message: "Please ask reception." }), { status });
    return new Response(JSON.stringify({ ...room, now: new Date().toISOString() }));
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });
const press = async (name: string | RegExp) => { const b = await screen.findByRole("button", { name }); await act(async () => { fireEvent.click(b); }); };

it("shows the bill, and checks out only after a second yes with the total that was shown", async () => {
  render(<GuestServicesView {...props} />);
  await press("See your bill");
  expect(await screen.findByText("Dinner")).toBeTruthy();
  expect(screen.getByText("-$25.00")).toBeTruthy();
  expect(document.activeElement?.tagName).toBe("LI");
  await press("Check out");
  expect(posts).toEqual([]);
  expect(document.activeElement?.textContent).toBe("Back");
  await press("Yes, check out");
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ body: { stay: "stay1", balanceCents: 0, currency: "USD" } });
  expect((await screen.findAllByText("Your check-out has started.")).length).toBeGreaterThan(0);
  expect(screen.queryByRole("button", { name: "Check out" })).toBeNull();
});

it("says why check-out isn't offered, and what to do when there is no bill", async () => {
  Object.assign(bill, { canCheckOut: false, why: "Check-out opens on your last day." });
  render(<GuestServicesView {...props} />);
  await press("See your bill");
  expect(await screen.findByText("Check-out opens on your last day.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Check out" })).toBeNull();
  await press("Close");
  status = 503;
  await press("See your bill");
  expect(await screen.findByText("Please ask reception.")).toBeTruthy();
});

it("offers nothing where the hotel keeps the bill at reception", async () => {
  room.bill = "off";
  render(<GuestServicesView {...props} />);
  await screen.findByText("Requests");
  expect(screen.queryByRole("button", { name: "See your bill" })).toBeNull();
});

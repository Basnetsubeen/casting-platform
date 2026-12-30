import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RoomCommand, RoomState } from "../guest/roomTv";
import type { LandingPageData } from "../types/landing";
import type { HomeTile, TvHome } from "../types/tvHome";
import { MenusView } from "../views/MenusView";

const sent = vi.fn<(c: RoomCommand) => Promise<object>>();
let state: RoomState;
vi.mock("../guest/useRoomState", () => ({ useRoomState: () => ({ state, act: sent }) }));

const tile = { id: "t", type: "menus", label: "Dining", items: [{ id: "m", name: "All day", category: "Dining", description: null, ordering: true, open: true, opensAt: null, closesAt: null, readyMinutes: 30,
  items: [{ id: "a", name: "Toast", description: null, price: "$16", priceCents: 1600 }, { id: "b", name: "Pasta", description: null, price: "$28", priceCents: 2800 }] }] } as unknown as HomeTile;
const theme: TvHome["theme"] = { colors: { primary: "#123456", secondary: "#222222", tertiary: "#333333", quaternary: "#444444", text: "#ffffff" }, font: "modern", tileStyle: "pill" };
const view = () => render(<MenusView landing={{} as LandingPageData} roomNumber="101" tile={tile} theme={theme} tv={null} />);
const press = (name: RegExp | string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });

beforeEach(() => { sent.mockReset().mockResolvedValue({ ok: true }); state = { room: "101", now: "", occupied: true, stay: "s", options: [], requests: [], messages: [], wakeUp: null, survey: null, orders: [], currency: "USD" }; });
afterEach(cleanup);

it("orders what was chosen at the price shown", async () => {
  view();
  await press(/Toast/); await press(/Pasta/); await press(/Pasta/);
  await press(/Review/);
  await press(/^Order for/);
  expect(sent).toHaveBeenCalledWith({ type: "order", lines: [{ id: "a", qty: 1 }, { id: "b", qty: 2 }], totalCents: 7200 });
});

it("puts what was taken from the minibar on the bill, without a kitchen", async () => {
  view(); cleanup();
  const menu = (tile.items as { minibar?: boolean; ordering: boolean }[])[0];
  Object.assign(menu, { minibar: true, ordering: false });
  view();
  await press(/Toast/); await press(/Review/); await press(/^Put \$16/);
  expect(sent).toHaveBeenCalledWith({ type: "order", lines: [{ id: "a", qty: 1 }], totalCents: 1600 });
  expect(screen.getByText(/refill the minibar/)).toBeTruthy();
  Object.assign(menu, { minibar: undefined, ordering: true });
});

it("cancels only on a second press, since OK is often pressed twice", async () => {
  state.orders = [{ id: "o", number: 4, lines: [{ name: "Toast", qty: 1 }], totalCents: 1600, currency: "USD", state: "NEW", createdAt: "2026-12-24T01:00:00Z", dueAt: "2026-12-24T01:30:00Z" }];
  view();
  await press("Cancel order 4");
  expect(sent).not.toHaveBeenCalled();
  await press(/Press again/);
  expect(sent).toHaveBeenCalledWith({ type: "cancel-order", id: "o" });
});

it("shows dishes without an order button when the kitchen is closed", () => {
  view(); cleanup();
  (tile.items as { open: boolean }[])[0].open = false;
  view();
  expect(screen.queryByRole("button", { name: /Toast/ })).toBeNull();
  (tile.items as { open: boolean }[])[0].open = true;
});

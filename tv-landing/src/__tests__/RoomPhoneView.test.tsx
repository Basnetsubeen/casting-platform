import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RoomPhoneView } from "../views/RoomPhoneView";

const CODE = "a".repeat(22);
const room = { room: "101", occupied: true, currency: "USD", orders: [], options: [{ id: "o1", title: "Towels" }], requests: [{ id: "r1", title: "Water", note: null, createdAt: "2027-01-02T10:00:00Z", doneAt: null, source: "phone" }],
  menus: [{ id: "m", name: "All day", category: "Dining", description: null, ordering: true, open: true, readyMinutes: 30, items: [{ id: "a", name: "Toast", description: null, price: null, priceCents: 1600 }] }] };
let calls: { path: string; body: unknown; auth: string | null }[], answer: (path: string) => { status: number; body?: unknown };
const said = (path: string) => calls.filter((c) => c.path === path).map((c) => c.body);

beforeEach(() => {
  vi.stubGlobal("scrollTo", vi.fn());
  calls = []; localStorage.clear(); window.history.replaceState(null, "", "/?view=room#" + CODE);
  answer = (path) => ({ status: 200, body: path === "/api/landing-page" ? { hotelName: "Aurora" } : path === "/api/room-phone/join" ? { token: "T" } : path === "/api/room-phone" ? room : { ok: true } });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname, r = answer(path);
    calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined, auth: new Headers(init?.headers).get("authorization") });
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const open = () => act(async () => { render(<RoomPhoneView />); });
const press = (name: RegExp | string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

it("swaps the scanned code for its own pass, takes it out of the address, and orders with a note", async () => {
  await open();
  expect(said("/api/room-phone/join")).toContainEqual({ code: CODE });
  expect(window.location.hash).toBe("");
  expect(screen.getByText("Room 101")).toBeTruthy();
  await press(/Toast/); await press(/Review/);
  type("Anything the kitchen should know?", "No butter");
  await press(/^Order for/);
  expect(said("/api/room-phone/actions")).toEqual([{ command: { type: "order", lines: [{ id: "a", qty: 1 }], totalCents: 1600, note: "No butter" } }]);
  expect(calls.find((c) => c.path === "/api/room-phone/actions")!.auth).toBe("Bearer T");
});

it("asks for things and writes to reception", async () => {
  await open();
  await press("Towels"); await press("Send");
  expect(said("/api/room-phone/actions")).toEqual([{ command: { type: "request", optionId: "o1" } }]);
  type("Your message", "A late check-out?"); await press("Send");
  expect(said("/api/room-phone/actions")[1]).toEqual({ command: { type: "write", text: "A late check-out?" } });
  expect(screen.getByText("Reception has your message.")).toBeTruthy();
  await press("Cancel");
  expect(said("/api/room-phone/actions")[2]).toEqual({ command: { type: "cancel", id: "r1" } });
});

it("opens again without a new scan, until the stay ends", async () => {
  localStorage.setItem("roomPhone", "T"); window.history.replaceState(null, "", "/?view=room#requests");
  await open();
  expect(said("/api/room-phone/join")).toEqual([]);
  expect(screen.getByText("Room 101")).toBeTruthy();
  cleanup();
  answer = (path) => path === "/api/room-phone" ? { status: 401, body: { message: "Scan the code on your room TV again." } } : { status: 200, body: { hotelName: "Aurora" } };
  await open();
  expect(screen.getByRole("alert").textContent).toContain("Scan the code on your room TV again.");
  expect(screen.queryByText("Room 101")).toBeNull();
  expect(localStorage.getItem("roomPhone")).toBeNull();
});

it("keeps what was written and the pass when the hotel can't be reached", async () => {
  await open();
  type("Your message", "Hello"); answer = () => ({ status: 503, body: {} });
  await press("Send");
  expect(screen.getByRole("alert").textContent).toBeTruthy();
  expect((screen.getByLabelText("Your message") as HTMLTextAreaElement).value).toBe("Hello");
  expect(localStorage.getItem("roomPhone")).toBe("T");
});

it("says to scan the TV when opened without a code", async () => {
  window.history.replaceState(null, "", "/?view=room");
  await open();
  expect(screen.getByRole("alert").textContent).toContain("Scan the code on your room TV.");
});

it("takes a number for reception's messages, confirms it with a code, and stops when asked", async () => {
  let number: string | null = null;
  const before = answer;
  answer = (path) => (path === "/api/room-phone" ? { status: 200, body: { ...room, texts: { countries: [{ iso: "AU", dial: "61" }], number } } }
    : path === "/api/room-phone/texts/code" && number === null ? { status: 400, body: { message: "That code isn't right, or it has run out. Check the text, or ask for another." } } : before(path));
  await open();
  type("Mobile number", "0412 345 678"); await press("Text me a code");
  expect(said("/api/room-phone/texts")).toEqual([{ country: "AU", number: "0412 345 678" }]);
  type("Code from the text", "123456"); await press("Confirm");
  expect(screen.getByRole("alert").textContent).toContain("isn't right");
  number = "•••• 678";
  await press("Confirm");
  expect(said("/api/room-phone/texts/code")[1]).toEqual({ code: "123456" });
  expect(screen.getByText("Reception’s messages also go to •••• 678 until you check out.")).toBeTruthy();
  number = null;
  await press("Stop the texts");
  expect(screen.getByLabelText("Mobile number")).toBeTruthy();
});

it("doesn't mention texts where the hotel has none", async () => {
  await open();
  expect(screen.queryByText("Messages on your phone")).toBeNull();
});

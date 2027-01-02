import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GuestServicesView } from "../guest/GuestServicesView";
import { SetupTvView } from "../guest/SetupTvView";
import type { HomeTile, TvHome } from "../types/tvHome";

const theme: TvHome["theme"] = { colors: { primary: "#123456", secondary: "#222222", tertiary: "#333333", quaternary: "#444444", text: "#ffffff" }, font: "modern", tileStyle: "pill" };
const tile: HomeTile = { id: "g1", type: "guest-services", label: "Guest services", icon: "concierge", highlight: false, items: [] };
const props = { tile, theme, roomNumber: "204", tv: null };

let room: Record<string, any>;
let posts: any[];
let reply: (body: any) => Response | null;

beforeEach(() => {
  localStorage.setItem("roomTvToken", "tok");
  posts = [];
  reply = () => null;
  room = { room: "204", occupied: true, stay: "stay1", options: [{ id: "o1", title: "Extra towels" }], requests: [], messages: [], wakeUp: null, survey: null };
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(init.body as string);
      const custom = reply(body);
      if (custom) return custom;
      posts.push(body);
      if (body.command.type === "request") room.requests = [{ id: "r1", title: "Extra towels", createdAt: new Date(2026, 11, 13, 7, 42).toISOString(), doneAt: null, source: "tv" }];
      if (body.command.type === "survey") room.survey = null;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ ...room, now: new Date().toISOString() }), { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); });

const press = (key: string) => act(async () => { fireEvent.keyDown(document.activeElement ?? window, { key }); });

describe("GuestServicesView", () => {
  it("unpaired: explains and offers setup", () => {
    localStorage.clear();
    render(<GuestServicesView {...props} />);
    expect(screen.getByText("This TV isn't set up for guest services yet. The front desk can set it up.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Set up this TV" }));
    expect(screen.getByText(/Enter the 6-digit code/)).toBeTruthy();
  });

  it("vacant room shows only the vacant copy", async () => {
    room.occupied = false;
    room.stay = null;
    render(<GuestServicesView {...props} />);
    expect(await screen.findByText("Guest services open when you check in.")).toBeTruthy();
    expect(screen.queryByText("Extra towels")).toBeNull();
  });

  it("sends a request only after confirming, then shows Sent", async () => {
    render(<GuestServicesView {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Extra towels" }));
    expect(screen.getByText("Send “Extra towels” to the front desk?")).toBeTruthy();
    expect(posts).toEqual([]);
    await press("ArrowLeft");
    await press("Enter");
    await waitFor(() => expect(posts).toEqual([{ stay: "stay1", command: { type: "request", optionId: "o1" } }]));
    expect(await screen.findByText("Sent")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(screen.getByText("07:42")).toBeTruthy(); // local time the request was made
  });

  it("shows the room's own Wi-Fi password only when there is one", async () => {
    const { unmount } = render(<GuestServicesView {...props} />);
    await screen.findByText("Requests");
    expect(screen.queryByText("Your Wi-Fi")).toBeNull();
    unmount();
    room.wifi = { name: "Hotel; Guest", key: "ROOM1207KEYX" };
    render(<GuestServicesView {...props} />);
    expect(await screen.findByText("ROOM1207KEYX")).toBeTruthy();
    expect(screen.getByText("Network: Hotel; Guest")).toBeTruthy();
    expect(screen.getByLabelText("Code to join the Wi-Fi")).toBeTruthy();
  });

  it("books a time with the remote, asks first, and shows what is free when somebody was quicker", async () => {
    room.bookables = [{ id: "b1", name: "Massage", about: "In the spa.", minutes: 60, most: 2 }]; room.bookings = [];
    const days = [{ day: "2027-01-04", times: [{ at: "2027-01-04T09:00:00.000Z", time: "10:00", left: 2 }, { at: "2027-01-04T10:00:00.000Z", time: "11:00", left: 1 }] }];
    const usual = fetch as any;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => (String(url).includes("/room/times/b1") ? new Response(JSON.stringify(days), { status: 200 }) : usual(url, init))));
    reply = () => new Response(JSON.stringify({ message: "That time is no longer free. Please choose another." }), { status: 409 });
    render(<GuestServicesView {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Massage" }));
    await screen.findByRole("button", { name: "11:00" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "10:00" }));
    fireEvent.click(screen.getByRole("button", { name: "More people" }));
    expect(screen.queryByRole("button", { name: "11:00" })).toBeNull(); // one place left
    screen.getByRole("button", { name: "10:00" }).focus();
    await press("Enter");
    expect(screen.getByText(/Book Massage on .*4.* at 10:00\?/)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Back" }));
    await press("ArrowLeft"); await press("Enter");
    expect((await screen.findByRole("alert")).textContent).toBe("That time is no longer free. Please choose another.");
    expect(await screen.findByRole("button", { name: "10:00" })).toBeTruthy();
    reply = () => null;
    fireEvent.click(screen.getByRole("button", { name: "10:00" }));
    fireEvent.click(screen.getByRole("button", { name: "Book" }));
    await waitFor(() => expect(posts).toEqual([{ stay: "stay1", command: { type: "book", bookableId: "b1", at: "2027-01-04T09:00:00.000Z", people: 2 } }]));
    const offer = await screen.findByRole("button", { name: "Massage" });
    await waitFor(() => expect(document.activeElement).toBe(offer)); // beside the booking, not at the top of the page
  });

  it("shows a 409 message as given", async () => {
    reply = () => new Response(JSON.stringify({ message: "Too many open requests." }), { status: 409 });
    render(<GuestServicesView {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Extra towels" }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Too many open requests.")).toBeTruthy();
  });

  it("a 2-question survey posts 2 answers and thanks the guest", async () => {
    room.survey = { id: "s1", title: "Your stay", questions: ["How was your room?", "How was the staff?"] };
    render(<GuestServicesView {...props} />);
    const q1 = await screen.findByRole("slider", { name: "How was your room?" });
    q1.focus();
    await press("ArrowRight"); await press("ArrowRight"); await press("ArrowRight"); await press("ArrowRight");
    expect(q1.getAttribute("aria-valuenow")).toBe("4");
    await press("ArrowDown");
    expect(document.activeElement).toBe(screen.getByRole("slider", { name: "How was the staff?" }));
    await press("ArrowRight"); await press("ArrowRight");
    await press("ArrowDown");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Send feedback" }));
    await press("Enter");
    await waitFor(() => expect(posts).toEqual([{ stay: "stay1", command: { type: "survey", surveyId: "s1", answers: [4, 2] } }]));
    expect(await screen.findByText("Thank you for your feedback.")).toBeTruthy();
  });

  it("sets a wake-up call at the next 07:00 by server time", async () => {
    render(<GuestServicesView {...props} />);
    expect(await screen.findByText(/Leave the TV on so it can ring/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Set wake-up call" }));
    await waitFor(() => expect(posts.length).toBe(1));
    const at = new Date(posts[0].command.at);
    expect(posts[0].command.type).toBe("wake");
    expect([at.getHours(), at.getMinutes()]).toEqual([7, 0]);
    expect(at.getTime()).toBeGreaterThan(Date.now());
    expect(at.getTime() - Date.now()).toBeLessThanOrEqual(26 * 3600_000);
  });

  it("after a message, stays where the guest reads that it arrived", async () => {
    render(<GuestServicesView {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Write to reception" }));
    await press("h");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Reception has your message.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Write to reception" }));
  });

  it("Down moves past the time dials without changing them; OK, Up, OK changes the hour", async () => {
    room.survey = { id: "s1", title: "Your stay", questions: ["How was your room?"] };
    render(<GuestServicesView {...props} />);
    (await screen.findByRole("button", { name: "Extra towels" })).focus();
    const hourDial = screen.getByRole("spinbutton", { name: "Hour" });
    await press("ArrowDown");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Write to reception" }));
    await press("ArrowDown");
    expect(document.activeElement).toBe(hourDial);
    await press("ArrowDown");
    expect(document.activeElement).toBe(screen.getByRole("slider", { name: "How was your room?" }));
    expect(hourDial.getAttribute("aria-valuenow")).toBe("7");
    hourDial.focus();
    await press("Enter"); await press("ArrowUp"); await press("Enter");
    expect(hourDial.getAttribute("aria-valuenow")).toBe("8");
    await press("ArrowUp");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Write to reception" }));
    expect(hourDial.getAttribute("aria-valuenow")).toBe("8");
  });

  it("Back on an editing dial leaves edit mode, not the screen", async () => {
    render(<GuestServicesView {...props} />);
    const hourDial = await screen.findByRole("spinbutton", { name: "Hour" });
    hourDial.focus();
    await press("Enter");
    await press("Escape");
    await press("ArrowUp");
    expect(hourDial.getAttribute("aria-valuenow")).toBe("7");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Write to reception" }));
  });

  it("pickers start at the current call's time", async () => {
    const at = new Date(Date.now() + 3600_000);
    at.setMinutes(30, 0, 0);
    room.wakeUp = { at: at.toISOString(), snoozedUntil: null, answeredAt: null, state: "upcoming" };
    render(<GuestServicesView {...props} />);
    expect((await screen.findByRole("spinbutton", { name: "Hour" })).getAttribute("aria-valuenow")).toBe(String(at.getHours()));
    expect(screen.getByRole("spinbutton", { name: "Minute" }).getAttribute("aria-valuenow")).toBe("30");
  });

  it("the confirm opens on Back, and Back closes it", async () => {
    render(<GuestServicesView {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Extra towels" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Back" }));
    await press("Escape");
    expect(screen.queryByText("Send “Extra towels” to the front desk?")).toBeNull();
    expect(screen.getByRole("button", { name: "Extra towels" })).toBeTruthy();
    expect(posts).toEqual([]);
  });

  it("a second Send press is ignored", async () => {
    render(<GuestServicesView {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Extra towels" }));
    await press("ArrowLeft");
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: "Enter" });
      fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    });
    await screen.findByText("Sent");
    expect(posts.length).toBe(1);
  });

  it("Cancel posts cancel and Clear posts a null wake-up", async () => {
    room.requests = [{ id: "r9", title: "Iron", createdAt: new Date().toISOString(), doneAt: null, source: "tv" }];
    room.wakeUp = { at: new Date(Date.now() + 3600_000).toISOString(), snoozedUntil: null, answeredAt: null, state: "upcoming" };
    render(<GuestServicesView {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(posts).toEqual([{ stay: "stay1", command: { type: "cancel", id: "r9" } }]));
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(posts[1]).toEqual({ stay: "stay1", command: { type: "wake", at: null } }));
  });

  it("clears an error on the next navigation key, and a new stay starts clean", async () => {
    room.survey = { id: "s1", title: "Your stay", questions: ["How was your room?"] };
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<GuestServicesView {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Send feedback" }));
    expect(screen.getByText("Answer every question.")).toBeTruthy();
    await press("ArrowUp");
    expect(screen.queryByText("Answer every question.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Extra towels" }));
    room.stay = "stay2";
    // The next poll brings the new stay: the open confirm is gone.
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(screen.queryByText("Send “Extra towels” to the front desk?")).toBeNull();
    vi.useRealTimers();
  });
});

describe("SetupTvView", () => {
  it("pairs with the 6 digits typed and shows a server error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ message: "That code has expired." }), { status: 400 })));
    const onDone = vi.fn();
    render(<SetupTvView onDone={onDone} onCancel={() => {}} />);
    for (const d of "123456") fireEvent.keyDown(window, { key: d });
    await act(async () => { fireEvent.keyDown(window, { key: "Enter" }); });
    expect(await screen.findByText("That code has expired.")).toBeTruthy();
    const [, init] = (fetch as any).mock.calls[0];
    expect(JSON.parse(init.body)).toEqual({ code: "123456" });
    expect(onDone).not.toHaveBeenCalled();
  });
});

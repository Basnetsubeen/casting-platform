import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RoomOverlay } from "../guest/RoomOverlay";

const SKEW = 7 * 60_000; // the TV clock is 7 minutes behind the server
const serverNow = () => Date.now() + SKEW;
let room: Record<string, unknown>;
let posts: unknown[];
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-13T06:00:00Z"));
  localStorage.setItem("roomTvToken", "tok");
  posts = [];
  room = { room: "204", occupied: true, stay: "stay1", options: [], requests: [], messages: [], wakeUp: null, survey: null };
  fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") { posts.push(JSON.parse(init.body as string)); return new Response(JSON.stringify({ ok: true }), { status: 200 }); }
    return new Response(JSON.stringify({ ...room, now: new Date(serverNow()).toISOString() }), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); });

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

describe("RoomOverlay", () => {
  it("rings when server time reaches the wake-up time, not TV time", async () => {
    const at = new Date(serverNow() + 30_000).toISOString();
    room.wakeUp = { at, snoozedUntil: null, answeredAt: null, state: "upcoming" };
    render(<RoomOverlay />);
    await flush();
    expect(screen.queryByText("Good morning")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    expect(screen.getByText("Good morning")).toBeTruthy();
    expect(screen.getByText("I'm up")).toBeTruthy();
  });

  it("sends the answer the guest picks, and none when they press Back", async () => {
    room.messages = [{ id: "m1", title: "Your car", body: "Bring it now?", sentAt: "2026-12-13T04:00:00Z", choices: ["Yes", "Later"] }];
    render(<RoomOverlay />);
    await flush();
    await act(async () => { fireEvent.keyDown(window, { key: "ArrowRight" }); fireEvent.keyDown(window, { key: "Enter" }); });
    await flush();
    await act(async () => { fireEvent.keyDown(window, { key: "Escape" }); });
    expect(posts).toEqual([{ stay: "stay1", command: { type: "read", id: "m1", reply: "Later" } }, { stay: "stay1", command: { type: "read", id: "m1" } }]);
  });

  it("OK on a message posts read for the oldest unread message", async () => {
    room.messages = [
      { id: "m2", title: "Spa", body: "Newer", sentAt: "2026-12-13T05:00:00Z" },
      { id: "m1", title: "Welcome", body: "Enjoy your stay", sentAt: "2026-12-13T04:00:00Z" },
    ];
    render(<RoomOverlay />);
    await flush();
    expect(screen.getByText("Welcome")).toBeTruthy();
    expect(screen.getByText("Enjoy your stay")).toBeTruthy();
    await act(async () => { fireEvent.keyDown(window, { key: "Enter" }); await vi.advanceTimersByTimeAsync(0); });
    expect(posts).toEqual([{ stay: "stay1", command: { type: "read", id: "m1" } }]);
  });

  it("Snooze 10 min posts snooze", async () => {
    room.wakeUp = { at: new Date(serverNow() - 10_000).toISOString(), snoozedUntil: null, answeredAt: null, state: "ringing" };
    render(<RoomOverlay />);
    await flush();
    await act(async () => { fireEvent.click(screen.getByText("Snooze 10 min")); await vi.advanceTimersByTimeAsync(0); });
    expect(posts).toEqual([{ stay: "stay1", command: { type: "snooze" } }]);
  });

  it("keys go to the overlay, not the screen behind", async () => {
    room.wakeUp = { at: new Date(serverNow() - 10_000).toISOString(), snoozedUntil: null, answeredAt: null, state: "ringing" };
    const behind = vi.fn();
    window.addEventListener("keydown", behind);
    render(<RoomOverlay />);
    await flush();
    await act(async () => { fireEvent.keyDown(document.body, { key: "ArrowRight" }); fireEvent.keyDown(document.body, { key: "Enter" }); await vi.advanceTimersByTimeAsync(0); });
    window.removeEventListener("keydown", behind);
    expect(behind).not.toHaveBeenCalled();
    expect(posts).toEqual([{ stay: "stay1", command: { type: "snooze" } }]);
  });

  it("unpaired: no overlay and no polling", async () => {
    localStorage.clear();
    room.messages = [{ id: "m1", title: "Welcome", body: "Hi", sentAt: "2026-12-13T04:00:00Z" }];
    const { container } = render(<RoomOverlay />);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.innerHTML).toBe("");
  });

  it("answer ok but the reload fails: the alarm and chime stop at once", async () => {
    const closes: number[] = [];
    class FakeAudio {
      currentTime = 0; destination = {};
      resume() { return Promise.resolve(); }
      close() { closes.push(1); return Promise.resolve(); }
      createOscillator() { return { type: "", frequency: { value: 0 }, connect: (n: unknown) => n, start() {}, stop() {} }; }
      createGain() { const g = { gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (n: unknown) => n }; return g; }
    }
    vi.stubGlobal("AudioContext", FakeAudio);
    room.wakeUp = { at: new Date(serverNow() - 10_000).toISOString(), snoozedUntil: null, answeredAt: null, state: "ringing" };
    render(<RoomOverlay />);
    await flush();
    expect(screen.getByText("Good morning")).toBeTruthy();
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") { posts.push(JSON.parse(init.body as string)); return new Response(JSON.stringify({ ok: true }), { status: 200 }); }
      throw new TypeError("network down");
    });
    await act(async () => { fireEvent.click(screen.getByText("I'm up")); await vi.advanceTimersByTimeAsync(0); });
    expect(posts).toEqual([{ stay: "stay1", command: { type: "answer" } }]);
    expect(screen.queryByText("Good morning")).toBeNull();
    expect(closes.length).toBe(1);
  });

  it("an idle TV rings a call that arrives 60 s before its start", async () => {
    render(<RoomOverlay />);
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(3600_000); });
    room.wakeUp = { at: new Date(serverNow() + 60_000).toISOString(), snoozedUntil: null, answeredAt: null, state: "upcoming" };
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); }); // next poll delivers it
    expect(screen.queryByText("Good morning")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(41_000); });
    expect(screen.getByText("Good morning")).toBeTruthy();
  });

  it("an idle TV rings at once for a call whose start passed 30 s ago", async () => {
    render(<RoomOverlay />);
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(3600_000); });
    room.wakeUp = { at: new Date(serverNow() + 20_000 - 30_000).toISOString(), snoozedUntil: null, answeredAt: null, state: "ringing" };
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(screen.getByText("Good morning")).toBeTruthy();
  });
});

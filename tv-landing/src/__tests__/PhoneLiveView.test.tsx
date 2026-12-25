import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Tuner, TunerEvent } from "../tuner";

const subs = new Set<(e: TunerEvent) => void>();
const tuner = { lastMessage: null as string | null, tune: vi.fn(), stop: vi.fn(), subscribe: (cb: (e: TunerEvent) => void) => { subs.add(cb); return () => void subs.delete(cb); } } satisfies Tuner & { lastMessage: string | null };
vi.mock("../tuner/hls", () => ({ createHlsTuner: vi.fn(() => tuner) }));
import { PhoneLiveView } from "../views/PhoneLiveView";

const channels = [{ id: "c1", number: 1, name: "News", kind: "TV" }, { id: "c2", number: 2, name: "Sport", kind: "TV" }];
let channelsRes: Response;
beforeEach(() => {
  tuner.tune.mockClear(); tuner.stop.mockClear(); tuner.lastMessage = null; subs.clear();
  channelsRes = new Response(JSON.stringify(channels), { status: 200 });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.includes("/hls/guide")) {
      const t = Date.now();
      return new Response(JSON.stringify({ c1: [{ title: "Morning show", startsAt: new Date(t - 1000).toISOString(), endsAt: new Date(t + 1000_000).toISOString() }, { title: "Weather", startsAt: new Date(t + 1000_000).toISOString(), endsAt: new Date(t + 2000_000).toISOString() }] }), { status: 200 });
    }
    return channelsRes;
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("PhoneLiveView", () => {
  it("lists channels with now and next and never shows a source address", async () => {
    const { container } = render(<PhoneLiveView />);
    expect(await screen.findByText("News")).toBeTruthy();
    expect(screen.getByText("Hotel TV")).toBeTruthy();
    expect(await screen.findByText(/Morning show/)).toBeTruthy();
    expect(screen.getByText(/Weather/)).toBeTruthy();
    expect(container.textContent).not.toContain("udp://");
  });

  it("tunes the tapped channel", async () => {
    render(<PhoneLiveView />);
    fireEvent.click(await screen.findByRole("button", { name: /Sport/ }));
    expect(tuner.tune).toHaveBeenCalledWith("c2");
  });

  it("offers no pause where the hotel doesn’t allow it", async () => {
    render(<PhoneLiveView />);
    fireEvent.click(await screen.findByRole("button", { name: /News/ }));
    act(() => subs.forEach((cb) => cb({ type: "playing", source: "c1" })));
    expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
  });

  it("pauses, goes back and returns to live", async () => {
    const shift = { read: () => ({ paused: false, behind: 40, back: 300 }), toggle: vi.fn(), skip: vi.fn(), live: vi.fn() };
    Object.assign(tuner, { shift });
    render(<PhoneLiveView />);
    fireEvent.click(await screen.findByRole("button", { name: /News/ }));
    act(() => subs.forEach((cb) => cb({ type: "playing", source: "c1" })));
    expect(screen.getByText("0:40 behind live")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    fireEvent.click(screen.getByRole("button", { name: "Back 30 s" }));
    fireEvent.click(screen.getByRole("button", { name: "Go live" }));
    expect([shift.toggle.mock.calls.length, shift.skip.mock.calls[0][0], shift.live.mock.calls.length]).toEqual([1, -30, 1]);
    delete (tuner as { shift?: unknown }).shift;
  });

  it("offers the languages of a channel that has several", async () => {
    const sound = { read: () => ({ list: [{ id: "eng", name: "English" }, { id: "fra", name: "Français" }], now: "eng" }), choose: vi.fn() };
    Object.assign(tuner, { sound });
    render(<PhoneLiveView />);
    fireEvent.click(await screen.findByRole("button", { name: /News/ }));
    expect(screen.queryByLabelText("Sound")).toBeNull();
    act(() => subs.forEach((cb) => cb({ type: "playing", source: "c1" })));
    fireEvent.change(screen.getByLabelText("Sound"), { target: { value: "fra" } });
    expect(sound.choose).toHaveBeenCalledWith("fra");
    delete (tuner as { sound?: unknown }).sound;
  });

  it("shows why playback failed and keeps the list", async () => {
    render(<PhoneLiveView />);
    fireEvent.click(await screen.findByRole("button", { name: /News/ }));
    act(() => subs.forEach((cb) => cb({ type: "failed", reason: "no_signal", source: "c1" })));
    expect((await screen.findByRole("alert")).textContent).toBe("This channel isn't available right now.");
    expect(screen.getByRole("button", { name: /Sport/ })).toBeTruthy();
  });

  it("a stream that fails after playing shows the tuner's message under the player", async () => {
    render(<PhoneLiveView />);
    fireEvent.click(await screen.findByRole("button", { name: /News/ }));
    act(() => subs.forEach((cb) => cb({ type: "playing", source: "c1" })));
    expect(screen.queryByRole("alert")).toBeNull();
    tuner.lastMessage = "Sign in to the hotel Wi-Fi to watch TV.";
    act(() => subs.forEach((cb) => cb({ type: "failed", reason: "no_signal", source: "c1" })));
    expect((await screen.findByRole("alert")).textContent).toBe("Sign in to the hotel Wi-Fi to watch TV.");
  });

  it("shows the hotel's message on a 403 and no list", async () => {
    channelsRes = new Response(JSON.stringify({ message: "Live TV is for hotel guests. Ask the front desk for a Wi-Fi code." }), { status: 403 });
    render(<PhoneLiveView />);
    expect((await screen.findByRole("alert")).textContent).toBe("Live TV is for hotel guests. Ask the front desk for a Wi-Fi code.");
    expect(screen.queryByRole("button")).toBeNull();
  });

  const reports = () => (fetch as ReturnType<typeof vi.fn>).mock.calls
    .filter(([u]) => String(u).includes("/api/iptv/playback"))
    .map(([, init]) => JSON.parse((init as RequestInit).body as string));

  it("reports started when playing begins and unavailable when it gives up", async () => {
    render(<PhoneLiveView />);
    fireEvent.click(await screen.findByRole("button", { name: /News/ }));
    act(() => subs.forEach((cb) => cb({ type: "playing", source: "c1" })));
    act(() => subs.forEach((cb) => cb({ type: "failed", reason: "no_signal", source: "c1" })));
    expect(reports()).toEqual([
      { event: "started", channelId: "c1", source: "primary" },
      { event: "unavailable", channelId: "c1", source: "primary", reason: "no_signal" },
    ]);
  });

  it("a lost report never disturbs playback", async () => {
    render(<PhoneLiveView />);
    fireEvent.click(await screen.findByRole("button", { name: /News/ }));
    (fetch as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("offline"));
    act(() => subs.forEach((cb) => cb({ type: "playing", source: "c1" })));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

it("updates the phone lineup and stops withdrawn playback without a reload", async () => {
  vi.useFakeTimers();
  try {
    render(<PhoneLiveView />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(screen.getByText("Sport"));
    channelsRes = new Response(JSON.stringify([channels[0]]));
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(tuner.stop).toHaveBeenCalled();
    expect(screen.queryByText("Sport")).toBeNull();
    expect(screen.getByText(/lineup changed/)).toBeTruthy();
    channelsRes = new Response(JSON.stringify({ message: "Sign in again" }), { status: 403 });
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(screen.getByText("Sign in again")).toBeTruthy();
    expect(screen.queryByText("News")).toBeNull();
  } finally { vi.useRealTimers(); }
});

it("finds upcoming programmes, filters radio and stops the tuner on request", async () => {
  channelsRes = new Response(JSON.stringify([channels[0], { ...channels[1], kind: "RADIO" }]));
  render(<PhoneLiveView />);
  await screen.findByText(/Weather/);
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "weather" } });
  expect(screen.queryByText("Sport")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Radio" }));
  expect(screen.getByText(/No matches/)).toBeTruthy();
  fireEvent.click(screen.getByText("Clear filters"));
  fireEvent.click(screen.getByText("Sport"));
  fireEvent.click(screen.getByText("Stop"));
  expect(tuner.stop).toHaveBeenCalled();
  expect(screen.queryByText("Stop")).toBeNull();
});

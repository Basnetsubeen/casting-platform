import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { IptvView } from "../views/IptvView";
import type { Tuner, TunerEvent } from "../tuner";
import type { HomeTile, IptvChannel, TvHome } from "../types/tvHome";

const theme: TvHome["theme"] = { colors: { primary: "#123456", secondary: "#222222", tertiary: "#333333", quaternary: "#444444", text: "#ffffff" }, font: "modern", tileStyle: "pill" };
const tile: HomeTile = { id: "t1", type: "iptv", label: "Live TV", icon: "iptv", highlight: false, items: [] };
const ch = (n: number, over: Partial<IptvChannel> = {}): IptvChannel =>
  ({ id: `c${n}`, number: n, name: `Channel ${n}`, kind: "TV", source: `udp://239.1.1.${n}:1234`, backupSource: `udp://239.2.1.${n}:1234`, preferred: "primary", ...over });

function fakeTuner() {
  const subs = new Set<(e: TunerEvent) => void>();
  const unsubscribe = vi.fn();
  const tuner = { tune: vi.fn(), stop: vi.fn(), subscribe: (cb: (e: TunerEvent) => void) => { subs.add(cb); return () => { unsubscribe(); subs.delete(cb); }; } } satisfies Tuner;
  return { tuner, unsubscribe, emit: (e: TunerEvent) => act(() => subs.forEach((cb) => cb(e))) };
}

let lineup: IptvChannel[];
const posts: Record<string, string>[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  lineup = [ch(2), ch(1), ch(3, { backupSource: null })];
  posts.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") { posts.push(JSON.parse(init.body as string)); return new Response(null, { status: 204 }); }
    return new Response(JSON.stringify(url.includes("/guide") ? {} : lineup), { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function open() {
  const f = fakeTuner();
  render(<IptvView tile={tile} theme={theme} roomNumber="101" tv={null} tuner={f.tuner} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  return f;
}
const key = (k: string) => act(() => { fireEvent.keyDown(window, { key: k }); });

describe("IptvView", () => {
  it("Enter tunes the focused channel's preferred source and hides the list once playing", async () => {
    const f = await open();
    key("ArrowDown"); // channel 2 (sorted 1,2,3)
    key("Enter");
    expect(f.tuner.tune).toHaveBeenCalledWith("udp://239.1.1.2:1234");
    await f.emit({ type: "playing" });
    expect(screen.queryByLabelText("Channel lineup")).toBeNull();
    expect(posts).toEqual([{ event: "started", channelId: "c2", source: "primary" }]);
  });

  it("attributes a recovery to the playing source and rejects obsolete presentation reports", async () => {
    const f = await open();
    key("Enter");
    const event = { type:"recovered", source:"udp://239.1.1.1:1234", evidence:"frame", elapsedMs:690 } as const;
    await f.emit(event);
    await f.emit({type:"playing"});
    await f.emit({...event,source:"udp://239.1.1.2:1234"});
    await f.emit(event);
    expect(posts).toEqual([
      {event:"started",channelId:"c1",source:"primary"},
      {event:"recovered",channelId:"c1",source:"primary",evidence:"frame",elapsedMs:690}
    ]);
  });

  it("pauses live TV with OK, skips with the arrows and returns to live with Up", async () => {
    const f = fakeTuner();
    let at = { paused: false, behind: 0, back: 600 };
    const shift = { read: () => at, toggle: vi.fn(() => { at = { ...at, paused: !at.paused, behind: 65 }; }), skip: vi.fn(), live: vi.fn(() => { at = { paused: false, behind: 0, back: 600 }; }) };
    render(<IptvView tile={tile} theme={theme} roomNumber="101" tv={null} tuner={{ ...f.tuner, shift }} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    key("Enter");
    await f.emit({ type: "playing" });
    expect(screen.getByRole("status").textContent).toContain("Live");
    key("Enter");
    expect(shift.toggle).toHaveBeenCalledOnce();
    // The words stay for as long as it is paused.
    await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
    expect(screen.getByRole("status").textContent).toContain("Paused, 1:05 behind live");
    key("ArrowLeft");
    expect(shift.skip).toHaveBeenCalledWith(-30);
    key("ArrowUp");
    expect(shift.live).toHaveBeenCalledOnce();
    // With the banner gone, OK shows it again before it pauses.
    await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
    key("Enter");
    expect(shift.toggle).toHaveBeenCalledOnce();
  });

  it("Down changes the language, and says which one plays", async () => {
    const f = fakeTuner();
    let at = { list: [{ id: "eng", name: "English" }, { id: "fra", name: "Français" }], now: "eng" };
    const sound = { read: () => at, choose: vi.fn((id: string) => { at = { ...at, now: id }; }) };
    render(<IptvView tile={tile} theme={theme} roomNumber="101" tv={null} tuner={{ ...f.tuner, sound }} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    key("Enter");
    await f.emit({ type: "playing" });
    expect(screen.getByRole("status").textContent).toContain("Sound: English");
    key("ArrowDown");
    expect(screen.getByRole("status").textContent).toContain("Sound: Français");
    key("ArrowDown");
    expect(sound.choose.mock.calls).toEqual([["fra"], ["eng"]]);
  });

  it("Up turns subtitles on, except where Up goes back to live", async () => {
    const f = fakeTuner(), shift = { read: () => ({ paused: false, behind, back: 60 }), toggle: vi.fn(), skip: vi.fn(), live: vi.fn(() => { behind = 0; }) };
    let behind = 0, at = { list: [{ id: "off", name: "Off" }, { id: "eng-h", name: "English, hard of hearing" }], now: "off" };
    const subtitles = { read: () => at, choose: vi.fn((id: string) => { at = { ...at, now: id }; }) };
    render(<IptvView tile={tile} theme={theme} roomNumber="101" tv={null} tuner={{ ...f.tuner, shift, subtitles }} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    key("Enter");
    await f.emit({ type: "playing" });
    expect(screen.getByRole("status").textContent).toContain("Subtitles: OffUp for subtitles.");
    key("ArrowUp");
    expect(screen.getByRole("status").textContent).toContain("Subtitles: English, hard of hearingUp to change subtitles.");
    behind = 90;
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.getByRole("status").textContent).not.toContain("Up to change");
    key("ArrowUp");
    expect(shift.live).toHaveBeenCalledOnce();
    key("Subtitle");
    expect(subtitles.choose.mock.calls).toEqual([["eng-h"], ["off"]]);
  });

  it("tunes the backup first when preferred is backup", async () => {
    lineup = [ch(1, { preferred: "backup" })];
    const f = await open();
    key("Enter");
    expect(f.tuner.tune).toHaveBeenCalledWith("udp://239.2.1.1:1234");
  });

  it("both sources fail: tries each once, shows the unavailable copy, Back returns to the list", async () => {
    const f = await open();
    key("Enter");
    await f.emit({ type: "failed", reason: "no_signal" });
    expect(f.tuner.tune).toHaveBeenLastCalledWith("udp://239.2.1.1:1234");
    await f.emit({ type: "failed", reason: "no_signal" });
    expect(screen.getByText("This channel isn't available right now.")).toBeTruthy();
    expect(f.tuner.tune).toHaveBeenCalledTimes(2);
    expect(posts.map((p) => p.event)).toEqual(["source_error", "fallback", "source_error", "unavailable"]);
    f.tuner.stop.mockClear();
    key("Escape");
    expect(f.tuner.stop).toHaveBeenCalled();
    expect(screen.getByLabelText("Channel lineup")).toBeTruthy();
    expect(f.tuner.tune).toHaveBeenCalledTimes(2);
  });

  it("CH+ and CH- step by number and wrap; PageUp/PageDown work too", async () => {
    const f = await open();
    key("Enter"); // 1
    await f.emit({ type: "playing" });
    key("ChannelDown"); // wraps to 3
    expect(f.tuner.tune).toHaveBeenLastCalledWith("udp://239.1.1.3:1234");
    await f.emit({ type: "playing" });
    key("PageUp"); // wraps to 1
    expect(f.tuner.tune).toHaveBeenLastCalledWith("udp://239.1.1.1:1234");
    await f.emit({ type: "playing" });
    key("PageDown");
    expect(f.tuner.tune).toHaveBeenLastCalledWith("udp://239.1.1.3:1234");
    await f.emit({ type: "playing" });
    key("ChannelUp");
    expect(f.tuner.tune).toHaveBeenLastCalledWith("udp://239.1.1.1:1234");
  });

  it("digits typed within 1.5 s pick that channel; a late digit starts over", async () => {
    const f = await open();
    key("2");
    act(() => { vi.advanceTimersByTime(1000); });
    expect(f.tuner.tune).not.toHaveBeenCalled();
    key("3"); // still inside the window: "23", which does not exist
    act(() => { vi.advanceTimersByTime(1600); });
    expect(f.tuner.tune).not.toHaveBeenCalled();
    expect(screen.getByText(/Channel 23 isn’t in this lineup/)).toBeTruthy();
    key("3");
    act(() => { vi.advanceTimersByTime(1000); });
    expect(f.tuner.tune).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(600); });
    expect(f.tuner.tune).toHaveBeenCalledWith("udp://239.1.1.3:1234");
  });

  it("Back while playing stops and shows the list; Back on the list goes home", async () => {
    const f = await open();
    key("Enter");
    await f.emit({ type: "playing" });
    key("Backspace");
    expect(f.tuner.stop).toHaveBeenCalled();
    expect(screen.getByLabelText("Channel lineup")).toBeTruthy();
    const home = vi.fn((e: Event) => e.preventDefault());
    document.addEventListener("click", home);
    key("Escape");
    document.removeEventListener("click", home);
    expect(home).toHaveBeenCalled();
    expect((home.mock.calls[0][0].target as HTMLAnchorElement).getAttribute("href")).toBe("?view=tv&room=101");
  });

  it("a late playing after Back leaves the list alone and reports nothing", async () => {
    const f = await open();
    key("Enter");
    key("Escape");
    await f.emit({ type: "playing" });
    expect(screen.getByLabelText("Channel lineup")).toBeTruthy();
    expect(document.querySelector(".iptv-live-banner")).toBeNull();
    expect(document.body.classList.contains("iptv-live")).toBe(false);
    expect(posts).toEqual([]);
  });

  it("a stale failure for the channel we left does not touch the new one", async () => {
    const f = await open();
    key("Enter"); // channel 1
    key("ChannelUp"); // channel 2
    await f.emit({ type: "failed", reason: "no_signal", source: "udp://239.1.1.1:1234" });
    expect(f.tuner.tune).toHaveBeenCalledTimes(2);
    expect(posts).toEqual([]);
    expect(screen.getByText(/Channel 2 · Tuning/)).toBeTruthy();
  });

  it("unmounting while playing releases everything", async () => {
    const f = await open();
    key("Enter");
    await f.emit({ type: "playing" });
    expect(document.body.classList.contains("iptv-live")).toBe(true);
    f.tuner.stop.mockClear();
    cleanup();
    expect(document.body.classList.contains("iptv-live")).toBe(false);
    expect(f.tuner.stop).toHaveBeenCalled();
    expect(f.unsubscribe).toHaveBeenCalled();
  });

  it("leaving the view stops the tuner", async () => {
    const f = await open();
    f.tuner.stop.mockClear();
    cleanup();
    expect(f.tuner.stop).toHaveBeenCalled();
  });
});

describe("IptvView with hls", () => {
  const hlsFetch = (rows: unknown[]) => vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") return new Response(null, { status: 204 });
    return new Response(JSON.stringify(url.includes("/guide") ? {} : rows), { status: 200 });
  }));
  const openHls = async () => {
    const f = fakeTuner();
    render(<IptvView hls tile={tile} theme={theme} roomNumber="101" tv={null} tuner={f.tuner} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    return f;
  };

  it("lists /api/iptv/hls/channels and tunes the channel id", async () => {
    hlsFetch([{ id: "c1", number: 1, name: "One", kind: "TV" }]);
    const f = await openHls();
    expect((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.some(([u]) => String(u).includes("/api/iptv/hls/channels?room=101"))).toBe(true);
    key("Enter");
    expect(f.tuner.tune).toHaveBeenCalledWith("c1");
  });

  it("an empty list says Live TV isn't available on this TV yet", async () => {
    hlsFetch([]);
    await openHls();
    expect(screen.getByText("Live TV isn't available on this TV yet.")).toBeTruthy();
  });

  it("the unavailable screen shows the tuner's message", async () => {
    hlsFetch([{ id: "c1", number: 1, name: "One", kind: "TV" }]);
    const f = fakeTuner();
    const tuner = Object.assign(f.tuner, { lastMessage: "This channel is busy right now. Try another channel." });
    render(<IptvView hls tile={tile} theme={theme} roomNumber="101" tv={null} tuner={tuner} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    key("Enter");
    await f.emit({ type: "failed", reason: "tune_failed", source: "c1" });
    expect(screen.getByRole("alert").textContent).toBe("This channel is busy right now. Try another channel.");
  });

  it("a stream that fails while playing shows the unavailable screen and reports it", async () => {
    hlsFetch([{ id: "c1", number: 1, name: "One", kind: "TV" }]);
    const f = await openHls();
    const posted: string[] = [];
    (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (_u: string, init?: RequestInit) => {
      if (init?.method === "POST") posted.push(JSON.parse(init.body as string).event);
      return new Response(JSON.stringify([]), { status: 200 });
    });
    key("Enter");
    await f.emit({ type: "playing", source: "c1" });
    f.tuner.stop.mockClear();
    await f.emit({ type: "failed", reason: "no_signal", source: "c1" });
    expect(screen.getByRole("alert").textContent).toBe("This channel isn't available right now.");
    expect(f.tuner.stop).toHaveBeenCalled();
    expect(posted).toEqual(["started", "source_error", "unavailable"]);
  });
});

describe("App wiring", () => {
  it("shows Live TV only when the class allows it, else the TV home", async () => {
    const home = (liveTv: TvHome["liveTv"]): TvHome => ({ className: "c", theme, showWelcome: false, showClock: false, showWeather: false, liveTv, announcements: [], tiles: [tile] });
    for (const [liveTv, expected] of [["lg-native", "Channel lineup"], ["appliance-hls", "Channel lineup"], ["off", null]] as const) {
      vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(
        url.includes("/api/tv/home") ? home(liveTv) : url.includes("/api/iptv/hls/channels") ? [{ id: "c1", number: 1, name: "One", kind: "TV" }] : url.includes("/api/iptv/channels") ? [ch(1)] : url.includes("/api/landing-page") ? { sections: [], instructions: [{ iconType: "qr" }] } : {}), { status: 200 })));
      window.history.replaceState({}, "", "/?view=iptv&room=101&tile=t1");
      render(<App />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/pairing-code"))).toBe(false);
      if (expected) expect(screen.getByLabelText(expected)).toBeTruthy();
      else { expect(screen.queryByLabelText("Channel lineup")).toBeNull(); expect(screen.getByText("Live TV")).toBeTruthy(); expect(document.querySelector(".tv-sub-back")).toBeNull(); }
      cleanup();
    }
  });

  it("the channel banner hides 5 s after playing and returns on CH+", async () => {
    const f = await open();
    key("Enter");
    await f.emit({ type: "playing" });
    expect(document.querySelector(".iptv-live-banner")).not.toBeNull();
    act(() => { vi.advanceTimersByTime(5_001); });
    expect(document.querySelector(".iptv-live-banner")).toBeNull();
    key("ChannelUp");
    await f.emit({ type: "playing" });
    expect(document.querySelector(".iptv-live-banner")).not.toBeNull();
  });

  it("Enter still tunes after the lineup shrinks under the focus", async () => {
    const f = await open();
    key("ArrowDown"); key("ArrowDown"); // row 3 of 3
    lineup = [ch(1), ch(2)];
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    key("Enter");
    expect(f.tuner.tune).toHaveBeenCalledWith("udp://239.1.1.2:1234");
  });

  it("Enter on an emptied lineup is a no-op", async () => {
    const f = await open();
    key("ArrowDown");
    lineup = [];
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    expect(() => key("Enter")).not.toThrow();
    expect(f.tuner.tune).not.toHaveBeenCalled();
  });
});

describe("Guide controls", () => {
  it("filters radio stations and accepts a TV number outside the filter", async () => {
    lineup = [ch(1), ch(2, { kind: "RADIO" })];
    const f = await open();
    fireEvent.click(screen.getByRole("button", { name: /Radio 1/i }));
    expect(document.querySelectorAll(".air-row")).toHaveLength(1);
    expect(document.querySelector(".air-row")?.textContent).toContain("Channel 2");
    key("1");
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(f.tuner.tune).toHaveBeenCalledWith("udp://239.1.1.1:1234");
    key("Escape");
    expect(document.querySelectorAll(".air-row")).toHaveLength(2);
  });

  it("advances the current programme before the next guide poll", async () => {
    const iso = (offset: number) => new Date(Date.now() + offset).toISOString();
    const guide = { c1: [
      { startsAt: iso(-60000), endsAt: iso(5000), title: "Morning news" },
      { startsAt: iso(5000), endsAt: iso(60000), title: "Early sport" },
    ] };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(url.includes("/guide") ? guide : lineup))));
    await open();
    expect(screen.getByRole("heading", { name: "Morning news" })).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(screen.getByRole("heading", { name: "Early sport" })).toBeTruthy();
  });

  it("stops playback at the deadline and returns to the list", async () => {
    const f = await open();
    fireEvent.click(screen.getByRole("button", { name: /Sleep timer/ }));
    fireEvent.click(document.querySelector(".air-row")!);
    await f.emit({ type: "playing" });
    f.tuner.stop.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(15 * 60_000); });
    expect(f.tuner.stop).toHaveBeenCalled();
    expect(screen.getByText("Sleep timer finished")).toBeTruthy();
    expect(screen.getByLabelText("Channel lineup")).toBeTruthy();
  });

  it("does not submit browser previews as real headend diagnostics", async () => {
    const f = fakeTuner();
    render(<IptvView tile={tile} theme={theme} roomNumber="101" tv={null} tuner={{ ...f.tuner, preview: true }} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    key("Enter");
    await f.emit({ type: "playing" });
    expect(screen.getByText(/Browser preview/)).toBeTruthy();
    expect(posts).toEqual([]);
  });
});

it("reconciles live changes without interrupting a healthy channel on guide refresh", async () => {
  const f = await open();
  key("Enter");
  await f.emit({ type: "playing" });
  lineup = [ch(1, { name: "New name" })];
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(f.tuner.tune).toHaveBeenCalledTimes(1);
  lineup = [ch(1, { source: "udp://239.1.1.8:1234" })];
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(f.tuner.tune).toHaveBeenLastCalledWith("udp://239.1.1.8:1234");
  await f.emit({ type: "playing" });
  lineup = [ch(2)];
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(f.tuner.stop).toHaveBeenCalled();
  expect(screen.getByText(/lineup changed/)).toBeTruthy();
});

it("changes a playing feed on confirmed loss, never on preference alone, and avoids flapping", async () => {
  const f = await open();
  const refresh = async (next: Partial<IptvChannel>) => {
    lineup = [ch(1, next)];
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  };
  key("Enter");
  await f.emit({ type: "playing" });
  await refresh({ preferred: "backup" });
  expect(f.tuner.tune).toHaveBeenCalledTimes(1);
  await refresh({ preferred: "backup", switchTo: "backup" });
  expect(f.tuner.tune).toHaveBeenLastCalledWith(ch(1).backupSource);
  expect(screen.getByText(/Backup feed/)).toBeTruthy();
  await f.emit({ type: "playing", source: ch(1).backupSource! });
  expect(posts.map(p => p.event)).toEqual(["started","source_error","fallback","started"]);
  expect(posts[2].source).toBe("backup");
  await refresh({});
  expect(f.tuner.tune).toHaveBeenCalledTimes(2);
  await refresh({ switchTo: "primary" });
  expect(f.tuner.tune).toHaveBeenLastCalledWith(ch(1).source);
  await f.emit({ type: "failed", reason: "no_signal" });
  await f.emit({ type: "playing" });
  await refresh({ switchTo: "primary" });
  expect(f.tuner.tune).toHaveBeenCalledTimes(4);
  expect(f.tuner.tune).toHaveBeenLastCalledWith(ch(1).backupSource);
});

it("reacts to a single-channel signal before the lineup poll and ignores duplicate decisions",async()=>{
  lineup=[ch(1,{signalId:"test"})];
  const f=await open();
  const original=globalThis.fetch;
  vi.stubGlobal("fetch",vi.fn(async (url:string,init?:RequestInit)=>url.endsWith("/api/iptv/signal/test")
    ? new Response(JSON.stringify({switchTo:"backup"})) : original(url,init)));
  key("Enter");
  await f.emit({type:"playing"});
  await act(async()=>{await vi.advanceTimersByTimeAsync(100);});
  expect(f.tuner.tune).toHaveBeenLastCalledWith(ch(1).backupSource);
  await f.emit({type:"failed",reason:"no_signal"});
  await f.emit({type:"playing"});
  await act(async()=>{await vi.advanceTimersByTimeAsync(6000);});
  expect(f.tuner.tune).toHaveBeenCalledTimes(3);
  expect(f.tuner.tune).toHaveBeenLastCalledWith(ch(1).source);
});

describe("programme schedule", () => {
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  function listings() {
    const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
    const guide = { c1: [
      { startsAt: iso(-60000), endsAt: iso(5000), title: "Morning news", description: "Headlines" },
      { startsAt: iso(5000), endsAt: iso(90000), title: "Early sport", description: "Match highlights" },
      { startsAt: iso(90000), endsAt: iso(3600000), title: "Coastal walks", description: "Local trails" },
    ] };
    vi.stubGlobal("fetch", vi.fn(async (url: string) =>
      new Response(JSON.stringify(url.includes("/guide") ? guide : lineup))));
    return guide;
  }
  afterEach(() => window.history.replaceState({}, "", "/"));

  it("browses the full schedule by remote and asks before switching away from another programme", async () => {
    listings();
    const f = await open();
    key("ArrowRight");
    expect(screen.getByText("Coastal walks")).toBeTruthy();
    key("ArrowDown");
    expect(screen.getByText("Match highlights")).toBeTruthy();
    key("OK");
    expect(screen.getByText(/Reminder set/)).toBeTruthy();
    key("Back");
    key("ChannelUp");
    expect(f.tuner.tune).toHaveBeenCalledTimes(1);
    f.emit({ type: "playing", source: ch(2).source });
    await tick(5000);
    expect(screen.getByRole("dialog", { name: "Programme reminder" })).toBeTruthy();
    expect(f.tuner.tune).toHaveBeenCalledTimes(1);
    key("OK");
    expect(f.tuner.tune).toHaveBeenLastCalledWith(ch(1).source);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("cancels a reminder when a revised listing replaces that programme", async () => {
    const data = listings();
    const f = await open();
    fireEvent.click(screen.getByText("Schedule"));
    key("ArrowDown"); key("ArrowDown"); key("OK"); key("Back");
    data.c1[2].title = "Replacement";
    await tick(91000);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(f.tuner.tune).not.toHaveBeenCalled();
    expect(screen.queryByText(/Reminder ·/)).toBeNull();
  });

  it("only tunes a fresh, room-listed home selection once and clears the shortcut", async () => {
    const data = listings();
    window.history.replaceState({}, "", "/?room=101&watch=c1&starts=" + encodeURIComponent(data.c1[0].startsAt));
    const f = await open();
    expect(f.tuner.tune).toHaveBeenCalledWith(ch(1).source);
    expect(window.location.search).toBe("?room=101");
    key("Back");
    await tick(31000);
    expect(f.tuner.tune).toHaveBeenCalledTimes(1);
  });

  it("refuses a stale shortcut and requests the appliance-specific guide for HLS", async () => {
    listings();
    window.history.replaceState({}, "", "/?watch=c1&starts=old");
    const f = fakeTuner();
    render(<IptvView hls tile={tile} theme={theme} roomNumber="101" tv={null} tuner={f.tuner} />);
    await tick(0);
    expect(vi.mocked(fetch).mock.calls.some(([path]) => String(path).endsWith("/api/iptv/hls/guide?room=101"))).toBe(true);
    expect(screen.getByText(/programme has changed/)).toBeTruthy();
    expect(f.tuner.tune).not.toHaveBeenCalled();
  });
});

describe("locked channels", () => {
  const locked = ch(2, { source: "", backupSource: null, locked: true });
  function answerPin(status: number, body: object) {
    const calls: { url: string; headers: Record<string, string>; body?: string }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, headers, body: init?.body as string });
      if (url.includes("/unlock")) return new Response(JSON.stringify(body), { status });
      if (init?.method === "POST") return new Response(null, { status: 204 });
      return new Response(JSON.stringify(url.includes("/guide") ? {} : headers["X-Live-Unlock"] ? [ch(1), ch(2), ch(3)] : [ch(1), locked, ch(3)]), { status: 200 });
    }));
    return calls;
  }
  const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

  it("asks for the PIN with arrows and OK only, then plays and keeps the channel open", async () => {
    const calls = answerPin(200, { token: "t1", source: "udp://239.1.1.2:1234", backupSource: "udp://239.2.1.2:1234" });
    const f = await open();
    key("ArrowDown"); key("Enter");
    expect(screen.getByRole("dialog", { name: "PIN for Channel 2" })).toBeTruthy();
    expect(f.tuner.tune).not.toHaveBeenCalled();
    key("Enter"); key("Enter"); key("Enter"); key("ArrowUp"); key("Enter"); // 5 5 5 2
    key("ArrowDown"); key("ArrowDown"); key("ArrowDown"); key("ArrowRight"); key("Enter"); // OK
    await settle();
    expect(JSON.parse(calls.find((c) => c.url.includes("/unlock"))!.body!)).toEqual({ channelId: "c2", pin: "5552" });
    expect(f.tuner.tune).toHaveBeenCalledWith("udp://239.1.1.2:1234");
    await f.emit({ type: "playing" });
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    expect(calls.at(-1)!.headers["X-Live-Unlock"]).toBe("t1");
    expect(f.tuner.tune).toHaveBeenCalledTimes(1);
  });

  it("keeps the current channel on while asking, and channel up moves past the locked one", async () => {
    answerPin(403, { message: "That PIN isn’t right. Reception can help." });
    const f = await open();
    key("Enter");
    await f.emit({ type: "playing" });
    key("ChannelUp");
    for (const d of "1234") key(d);
    key("Enter");
    await settle();
    expect(screen.getByRole("alert").textContent).toContain("isn’t right");
    expect(document.activeElement?.textContent).toBe("5"); // arrows and OK still have a place to start
    expect(f.tuner.tune).toHaveBeenCalledTimes(1);
    key("ChannelUp");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(f.tuner.tune).toHaveBeenLastCalledWith("udp://239.1.1.3:1234");
  });
});

it("says it is still watching every five minutes while a channel plays", async () => {
  const f = await open();
  key("Enter");
  await f.emit({ type: "playing" });
  await act(async () => { await vi.advanceTimersByTimeAsync(11 * 60_000); });
  expect(posts.filter((p) => p.event === "watching")).toEqual([1, 2].map(() => ({ event: "watching", channelId: "c1", source: "primary" })));
  key("Escape");
  await act(async () => { await vi.advanceTimersByTimeAsync(11 * 60_000); });
  expect(posts.filter((p) => p.event === "watching")).toHaveLength(2);
});

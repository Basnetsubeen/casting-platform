import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LobbyScreen, Show, type Playing } from "../views/LobbyScreen";

const base: Playing = { name: "Lobby", now: new Date().toISOString(), timeZone: "UTC", alert: null, ticker: null, clock: false, items: [
  { id: "a", url: "/media/files/a", type: "IMAGE", seconds: 5 }, { id: "b", url: "/media/files/b", type: "IMAGE", seconds: 5 }] };
const shown = () => document.querySelector<HTMLImageElement>("img.lobby-item")?.src ?? "";
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("lobby screen", () => {
  it("shows each picture for its time and starts again", async () => {
    render(<Show data={base} />);
    expect(shown()).toContain("/media/files/a");
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(shown()).toContain("/media/files/b");
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(shown()).toContain("/media/files/a");
  });

  it("takes turns between the pictures and today's events", async () => {
    const events = [{ title: "Sales conference", place: "Ballroom", startsAt: "2027-01-11T09:00:00Z", endsAt: "2027-01-11T17:00:00Z" }];
    render(<Show data={{ ...base, items: [base.items[0]], events }} />);
    expect(screen.queryByText("Sales conference")).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(screen.getByText("Sales conference").closest("li")!.textContent).toMatch(/9:00.*Ballroom/);
    expect(shown()).toBe("");
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(shown()).toContain("/media/files/a");
  });

  it("says what is on now, and names the day a long event ends", () => {
    vi.setSystemTime(new Date("2027-01-11T10:00:00Z"));
    render(<Show data={{ ...base, items: [], events: [{ title: "Fair", place: "Terrace", startsAt: "2027-01-10T08:00:00Z", endsAt: "2027-01-13T18:00:00Z" }] }} />);
    expect(screen.getByRole("listitem").textContent).toBe("NowFairTerraceuntil Wed");
  });

  it("splits a long day over more than one page", async () => {
    const events = Array.from({ length: 8 }, (_, n) => ({ title: "Event " + n, place: "", startsAt: "2027-01-11T09:00:00Z", endsAt: "2027-01-11T17:00:00Z" }));
    render(<Show data={{ ...base, items: [], events }} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(6);
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(screen.getAllByRole("listitem").map((e) => e.textContent!.match(/Event \d/)![0])).toEqual(["Event 6", "Event 7"]);
  });

  it("keeps the events up when nothing else plays, and says when there are none", () => {
    render(<Show data={{ ...base, items: [], events: [] }} />);
    expect(screen.getByText("No events today")).toBeTruthy();
  });

  it("puts an urgent message over everything", () => {
    render(<Show data={{ ...base, alert: "Use the stairs" }} />);
    expect(screen.getByRole("alert").textContent).toBe("Use the stairs");
    expect(shown()).toBe("");
  });

  it("keeps playing when the network fails", async () => {
    localStorage.setItem("lobbyScreenToken", "t");
    const net = vi.fn().mockResolvedValueOnce(reply(200, base)).mockRejectedValue(new TypeError("offline"));
    vi.stubGlobal("fetch", net);
    render(<LobbyScreen />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(shown()).toContain("/media/files/a");
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(net.mock.calls.length).toBeGreaterThan(2);
    expect(shown()).toContain("/media/files/");
  });

  it("asks for a code again once staff replace it", async () => {
    localStorage.setItem("lobbyScreenToken", "t");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply(401, { message: "Connect this screen again" })));
    render(<LobbyScreen />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText("Connect this screen")).toBeTruthy();
    expect(localStorage.getItem("lobbyScreenToken")).toBeNull();
  });
});

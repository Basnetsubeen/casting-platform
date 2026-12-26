import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Light App-level test: the screens themselves are stubbed; only the room overlay is real.
vi.mock("../views/EnterpriseCastingView", () => ({ EnterpriseCastingView: () => <p>Cast landing</p> }));
vi.mock("../views/CustomPageView", () => ({ CustomPageView: () => <p>Custom page</p> }));
const { App } = await import("../App");

beforeEach(() => {
  localStorage.setItem("roomTvToken", "tok");
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const now = new Date().toISOString();
    if (url.includes("/api/tv/room")) return new Response(JSON.stringify({ room: "101", now, occupied: true, stay: "s1", options: [],
      requests: [], messages: [], survey: null,
      wakeUp: { at: new Date(Date.now() - 10_000).toISOString(), snoozedUntil: null, answeredAt: null, state: "ringing" } }));
    if (url.includes("/tv/home") || url.includes("/meeting")) return new Response("", { status: 503 });
    if (url.includes("/pairing-code")) return new Response(JSON.stringify({ pairingCode: "ABC123", expiresAt: new Date(Date.now() + 600_000).toISOString() }));
    return new Response(JSON.stringify({}));
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); window.history.replaceState(null, "", "/"); });

describe("App", () => {
  it("keeps a revoked TV out of the guest screens even on reload", async () => {
    window.history.replaceState(null, "", "/?view=cast&room=999");
    vi.mocked(fetch).mockImplementation(async url => new Response(null, {status:String(url).endsWith("/api/tv/room") ? 401 : 204}));
    await act(async () => { render(<App />); });
    expect(screen.getByLabelText("Setup code")).toBeTruthy();
    cleanup();
    await act(async () => { render(<App />); });
    expect(screen.getByLabelText("Setup code")).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("999"))).toBe(false);
  });

  it.each(["cast", "tv", "meeting"])("ignores stale room numbers on enrolled %s screens", async view => {
    window.history.replaceState(null, "", "/?view=" + view + "&room=999");
    await act(async () => { render(<App />); });
    const urls = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
    expect(urls.some(url => url.includes("999"))).toBe(false);
    if (view !== "meeting") {
      const call = vi.mocked(fetch).mock.calls.find(([url]) => String(url).includes("/guest-experience"));
      expect(call?.[1]).toMatchObject({headers:{"X-Room-Tv":"tok"},redirect:"error"});
    }
    expect(urls.some(url => url.includes(view === "meeting" ? "/101/meeting" : "/101/guest-experience"))).toBe(true);
    if (view === "tv") expect(urls.some(url => url.includes("/tv/home?room=101"))).toBe(true);
  });

  it.each([["the cast landing", "?room=101", "Cast landing"], ["a custom page", "?view=page&slug=pillows", "Custom page"]])(
    "rings the wake-up alarm over %s", async (_name, search, screenText) => {
      window.history.replaceState(null, "", "/" + search);
      await act(async () => { render(<App />); });
      expect(await screen.findByText(screenText)).toBeTruthy();
      expect(await screen.findByText("Good morning")).toBeTruthy();
    });
});

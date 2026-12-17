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
    if (url.includes("/pairing-code")) return new Response(JSON.stringify({ pairingCode: "ABC123", expiresAt: new Date(Date.now() + 600_000).toISOString() }));
    return new Response(JSON.stringify({}));
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); window.history.replaceState(null, "", "/"); });

describe("App", () => {
  it.each([["the cast landing", "?room=101", "Cast landing"], ["a custom page", "?view=page&slug=pillows", "Custom page"]])(
    "rings the wake-up alarm over %s", async (_name, search, screenText) => {
      window.history.replaceState(null, "", "/" + search);
      await act(async () => { render(<App />); });
      expect(await screen.findByText(screenText)).toBeTruthy();
      expect(await screen.findByText("Good morning")).toBeTruthy();
    });
});

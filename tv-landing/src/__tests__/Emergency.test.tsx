import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EmergencyGate } from "../guest/Emergency";

const fire = { id: "e1", kind: "emergency", texts: [{ language: "English", title: "Leave now", body: "Use the stairs." }, { language: "Français", title: "Sortez", body: "Prenez les escaliers." }] };
let active: unknown, down: boolean, asked: string[];
beforeEach(() => {
  vi.useFakeTimers(); active = null; down = false; asked = [];
  window.history.replaceState({}, "", "/?view=tv&room=101");
  vi.stubGlobal("fetch", vi.fn(async (url: string) => { asked.push(url); if (down) throw new Error("offline"); return new Response(JSON.stringify({ active })); }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const press = async (key: string) => { act(() => { fireEvent.keyDown(window, { key }); }); await tick(); };

it("replaces whatever is on, survives a network failure and ends only when the hotel says so", async () => {
  const stopped = vi.fn(), Player = () => { useStop(stopped); return <p>Live TV</p>; };
  render(<EmergencyGate><Player /></EmergencyGate>);
  await tick();
  expect(screen.getByText("Live TV")).toBeTruthy();
  active = fire;
  await tick(5000);
  expect(screen.queryByText("Live TV")).toBeNull();
  expect(stopped).toHaveBeenCalled(); // sound and video end with the page
  expect(screen.getByRole("alert").textContent).toContain("Sortez");
  expect(asked.at(-1)).toContain("room=101&shown=e1");
  await press("Escape");
  expect(screen.getByText("Leave now")).toBeTruthy();
  await press("Enter");
  expect(asked.at(-1)).toContain("shown=e1&read=1");
  down = true;
  await tick(60_000);
  expect(screen.getByText("Leave now")).toBeTruthy();
  down = false; active = null;
  await tick(5000);
  expect(screen.getByText("Live TV")).toBeTruthy();
});
it("says when it is a drill, and lets the guest close the all clear", async () => {
  active = { ...fire, kind: "drill" };
  render(<EmergencyGate><p>Home</p></EmergencyGate>);
  await tick();
  expect(screen.getByText("This is a drill")).toBeTruthy();
  active = { id: "c1", kind: "clear", texts: [{ language: "English", title: "All clear", body: "It is safe." }] };
  await tick(5000);
  expect(screen.getByText("All clear")).toBeTruthy();
  expect(asked.at(-1)).toContain("shown=c1");
  await press("OK");
  expect(screen.getByText("Home")).toBeTruthy();
});
import { useEffect } from "react";
function useStop(f: () => void) { useEffect(() => f, []); }

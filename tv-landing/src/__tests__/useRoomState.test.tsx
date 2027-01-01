import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setUnlock, unlockHeader } from "../utils/liveUnlock";
import { useRoomState } from "../guest/useRoomState";

let gets = 0;
let open = true;

beforeEach(() => {
  vi.useFakeTimers();
  gets = 0;
  open = true;
  localStorage.setItem("roomTvToken", "tok");
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") { open = false; return new Response(JSON.stringify({ ok: true })); }
    gets++;
    return new Response(JSON.stringify({ room: "204", now: new Date().toISOString(), occupied: true, stay: "s1", options: [], messages: [],
      wakeUp: null, survey: null, requests: open ? [{ id: "r1", title: "Towels", createdAt: new Date().toISOString(), doneAt: null, source: "tv" }] : [] }));
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); window.history.replaceState(null, "", "/"); });

function Reader({ name }: { name: string }) {
  const { state, act: send } = useRoomState();
  return <button type="button" onClick={() => void send({ type: "cancel", id: "r1" })}>{name}: {state ? state.requests.length : "-"}</button>;
}

it("two screens share one poll, and an action on one updates the other at once", async () => {
  render(<><Reader name="a" /><Reader name="b" /></>);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(gets).toBe(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(gets).toBe(2);
  expect(screen.getByText("b: 1")).toBeTruthy();
  await act(async () => { screen.getByText("a: 1").click(); await vi.advanceTimersByTimeAsync(0); });
  expect(screen.getByText("a: 0")).toBeTruthy();
  expect(screen.getByText("b: 0")).toBeTruthy();
});

it("resets the guest screen on checkout and a new stay, never on a transient poll failure", async () => {
  function Version() {
    return <span>v{useRoomState().generation}</span>;
  }
  render(<Version />);
  const poll = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await poll(0);
  expect(screen.getByText("v0")).toBeTruthy();
  window.history.replaceState(null, "", "?view=iptv&room=204&channel=late&tv=panel");
  sessionStorage.setItem("live.sound", "fra");
  sessionStorage.setItem("live.subtitles", "eng");
  setUnlock("prior");
  expect(unlockHeader()["X-Room-Stay"]).toBe("s1");
  vi.mocked(fetch).mockRejectedValueOnce(Error()).mockResolvedValueOnce(new Response(JSON.stringify({
    room: "204", now: new Date().toISOString(), occupied: false, stay: null,
  })));
  await poll(20000);
  expect(screen.getByText("v0")).toBeTruthy();
  await poll(20000);
  expect(screen.getByText("v1")).toBeTruthy();
  expect(window.location.search).toBe("?view=tv&room=204&tv=panel");
  expect(sessionStorage.getItem("live.sound")).toBeNull();
  expect(sessionStorage.getItem("live.subtitles")).toBeNull();
  expect(unlockHeader()).toEqual({"X-Room-TV":"tok"});
  await poll(20000);
  expect(screen.getByText("v2")).toBeTruthy();
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  await poll(40000);
  expect(screen.getByText("v3")).toBeTruthy();
});

it("hides private content and clears the PIN during a prolonged outage, then resumes polling", async () => {
  render(<Reader name="screen" />);
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await advance(0);
  setUnlock("first");
  sessionStorage.setItem("live.sound", "spa");
  const api = vi.mocked(fetch);
  for (let i = 0; i < 3; i++) api.mockRejectedValueOnce(Error("offline"));
  await advance(59000);
  expect(screen.getByText("screen: 1")).toBeTruthy();
  await advance(1000);
  expect(screen.getByText("screen: -")).toBeTruthy();
  expect(unlockHeader()).toEqual({"X-Room-TV":"tok"});
  expect(sessionStorage.getItem("live.sound")).toBeNull();
  await advance(20000);
  expect(screen.getByText("screen: 1")).toBeTruthy();
});

it("sends a Samsung TV of an empty room to standby once, and says whether it went", async () => {
  const off = vi.fn(), said: unknown[] = [], asked: string[] = [];
  let order: string | undefined = "o1", occupied = true;
  vi.stubGlobal("webapis", { remotepower: { powerOff: off } });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") { said.push(JSON.parse(String(init.body))); return new Response(null, { status: 204 }); }
    asked.push(url);
    return new Response(JSON.stringify({ room: "204", now: new Date().toISOString(), occupied, stay: occupied ? "s1" : null, standby: order, options: [], messages: [], wakeUp: null, survey: null, requests: [] }));
  }));
  render(<Reader name="a" />);
  const poll = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await poll(0);
  expect(asked[0]).toContain("/api/tv/room?standby=1");
  expect(off).not.toHaveBeenCalled();
  occupied = false;
  await poll(20_000); await poll(20_000);
  expect(off).toHaveBeenCalledTimes(1);
  expect(said).toEqual([{ id: "o1", ok: true }]);
  order = "o2"; off.mockImplementation(() => { throw new Error("no right"); });
  await poll(20_000);
  expect(said.at(-1)).toEqual({ id: "o2", ok: false });
});

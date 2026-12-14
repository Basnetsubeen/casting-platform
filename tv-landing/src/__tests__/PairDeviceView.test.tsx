import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PairDeviceView } from "../views/PairDeviceView";

const packet = { roomNumber: "204", chromecastIp: "192.0.2.2", guestSessionId: "demo", proxyToken: "test" };
const json = (data: object) => new Response(JSON.stringify(data));
const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
beforeEach(() => {
  vi.useFakeTimers();
  window.history.replaceState({}, "", "/?pair=1&room=204&code=1234");
  localStorage.setItem("guestDeviceId", "mobile");
});
afterEach(() => {
  cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear();
  window.history.replaceState({}, "", "/");
});
async function pair() {
  render(<PairDeviceView />);
  fireEvent.click(screen.getByText("Pair device"));
  await advance();
}
it("sends the room and retries only discovery after a transient failure", async () => {
  const api = vi.fn().mockResolvedValueOnce(json(packet)).mockRejectedValueOnce(Error()).mockResolvedValueOnce(json(packet));
  vi.stubGlobal("fetch", api);
  await pair();
  expect(JSON.parse(api.mock.calls[0][1].body)).toEqual({ roomNumber: "204", pairingCode: "1234", guestDeviceId: "mobile" });
  expect(screen.getByText(/Finding your TV/)).toBeTruthy();
  await advance(1600);
  expect(screen.getByText("Ready to cast")).toBeTruthy();
  expect(api.mock.calls.filter(c => c[1]?.method === "POST")).toHaveLength(1);
});
it("does not claim success for a different room", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json(packet)).mockResolvedValueOnce(json({ ...packet, roomNumber: "205" })));
  await pair();
  expect(screen.getByText("Check your room code")).toBeTruthy();
  expect(screen.queryByText("Ready to cast")).toBeNull();
});
it("stops after three discovery attempts and permits a manual recheck", async () => {
  const api = vi.fn().mockResolvedValueOnce(json(packet)).mockRejectedValue(Error());
  vi.stubGlobal("fetch", api);
  await pair();
  await advance(30000);
  expect(api).toHaveBeenCalledTimes(4);
  api.mockResolvedValueOnce(json(packet));
  fireEvent.click(screen.getByText("Retry connection"));
  await advance();
  expect(screen.getByText("Ready to cast")).toBeTruthy();
  expect(api.mock.calls[4][0]).toContain("/api/proxy/discovery/");
});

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
  expect(JSON.parse(api.mock.calls[0][1].body)).toEqual({ roomNumber: "204", pairingCode: "1234", guestDeviceId: "mobile", discoveryReceipt: true });
  expect(screen.getByText(/Finding your TV/)).toBeTruthy();
  await advance(1600);
  expect(screen.getByText("Ready to cast")).toBeTruthy();
  expect(api.mock.calls.filter(c => c[1]?.method === "POST")).toHaveLength(1);
});
it("confirms a matched discovery once and honours checkout between lookup and receipt", async () => {
  const api = vi.fn().mockResolvedValueOnce(json({...packet, discoveryReceipt:true}))
    .mockResolvedValueOnce(json(packet)).mockResolvedValueOnce(new Response(null,{status:401}));
  vi.stubGlobal("fetch", api);
  await pair();
  expect(api.mock.calls[2][0]).toContain("/sessions/demo/discovered");
  expect(screen.queryByText("Ready to cast")).toBeNull();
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

it("revalidates a ready mapping, stops on checkout and never repeats pairing", async () => {
  const api = vi.fn().mockResolvedValueOnce(json(packet)).mockResolvedValueOnce(json(packet))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", api);
  await pair();
  expect(screen.getByText("Ready to cast")).toBeTruthy();
  await advance(65000);
  expect(screen.getByText("Check your room code")).toBeTruthy();
  fireEvent(window, new Event("online"));
  await advance(130000);
  expect(api).toHaveBeenCalledTimes(3);
  expect(api.mock.calls[2][1].method).toBeUndefined();
});

it("rechecks after reconnect, ignores a late answer and cancels checks on exit", async () => {
  let late!: (r: Response) => void;
  const api = vi.fn().mockResolvedValueOnce(json(packet))
    .mockReturnValueOnce(new Promise<Response>(resolve => { late = resolve; }))
    .mockResolvedValueOnce(json(packet));
  vi.stubGlobal("fetch", api);
  await pair();
  fireEvent(window, new Event("offline"));
  expect(api.mock.calls[1][1].signal.aborted).toBe(true);
  expect(screen.getByText("TV unavailable")).toBeTruthy();
  fireEvent(window, new Event("online"));
  await advance();
  late(new Response(null, { status: 401 }));
  await advance();
  expect(screen.getByText("Ready to cast")).toBeTruthy();
  api.mockResolvedValueOnce(new Response(null, { status: 204 }));
  fireEvent.click(screen.getByText("End access on this device"));
  await advance(130000);
  expect(api).toHaveBeenCalledTimes(4);
  expect(api.mock.calls[3][0]).toContain("/api/sessions/demo/end");
  expect(api.mock.calls[3][1]).toMatchObject({ method: "POST", headers: {
    Authorization: "Bearer test", "x-guest-device-id": "mobile" } });
  expect(screen.getByText(/discovery access ended/)).toBeTruthy();
  expect((screen.getByPlaceholderText("••••") as HTMLInputElement).value).toBe("");
  expect(window.location.search).not.toContain("code=");
});

it("expires access locally even when the phone is offline", async () => {
  const api = vi.fn().mockResolvedValueOnce(json({ ...packet, expiresAt: new Date(Date.now() + 12000).toISOString() }))
    .mockResolvedValueOnce(json(packet));
  vi.stubGlobal("fetch", api);
  await pair();
  fireEvent(window, new Event("offline"));
  await advance(12000);
  expect(screen.getByText("Check your room code")).toBeTruthy();
  fireEvent(window, new Event("online"));
  expect(api).toHaveBeenCalledTimes(2);
});

it("keeps the current session for retry if revocation is not confirmed", async () => {
  const api = vi.fn().mockResolvedValueOnce(json(packet)).mockResolvedValueOnce(json(packet))
    .mockRejectedValueOnce(Error()).mockResolvedValueOnce(json(packet));
  vi.stubGlobal("fetch", api);
  await pair();
  fireEvent.click(screen.getByText("End access on this device"));
  await advance();
  expect(screen.getByRole("alert").textContent).toContain("Could not confirm");
  expect(screen.queryByText(/access ended/)).toBeNull();
  api.mockResolvedValueOnce(new Response(null, { status: 204 }));
  fireEvent.click(screen.getByText("End access on this device"));
  await advance();
  expect(screen.getByText(/access ended/)).toBeTruthy();
  expect(api.mock.calls.filter(([url]) => url.endsWith("/api/pair"))).toHaveLength(1);
});

it("waits for a slow discovery check without repeating the pairing request", async () => {
  let finish!: (r: Response) => void;
  const api = vi.fn().mockResolvedValueOnce(json(packet))
    .mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", api);
  await pair();
  await advance(15000);
  expect(api.mock.calls[1][1].signal.aborted).toBe(false);
  finish(json(packet));
  await advance();
  expect(screen.getByText("Ready to cast")).toBeTruthy();
  expect(api).toHaveBeenCalledTimes(2);
});

const site = "https://www.example-hotel.com/";
async function pairWithSite(websiteUrl: string | null) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json({ ...packet, websiteUrl })).mockImplementation(async () => json(packet)));
  const opened = vi.fn();
  const watch = (e: MouseEvent) => {
    const a = (e.target as Element).closest("a");
    if (a) { e.preventDefault(); opened(a.href); }
  };
  document.addEventListener("click", watch);
  await pair();
  return { opened, done: () => document.removeEventListener("click", watch) };
}
it("opens the hotel's own website once, shortly after the TV is ready", async () => {
  const { opened, done } = await pairWithSite(site);
  expect(screen.getByText("Ready to cast")).toBeTruthy();
  await advance(7000);
  expect(opened).not.toHaveBeenCalled();
  await advance(1500);
  expect(opened.mock.calls).toEqual([[site]]);
  // Coming back from the website must not send the guest away again.
  fireEvent(document, new Event("visibilitychange"));
  await advance(20000);
  expect(opened).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Open hotel website")).toBeTruthy();
  done();
});
it("lets a guest stay on the page", async () => {
  const { opened, done } = await pairWithSite(site);
  fireEvent.click(screen.getByText("Stay on this page"));
  await advance(20000);
  expect(opened).not.toHaveBeenCalled();
  expect(screen.getByText("Open hotel website")).toBeTruthy();
  done();
});
it.each([null, "javascript:alert(1)", "http://plain.example.com"])("stays put when the hotel has no safe website (%s)", async (url) => {
  const { opened, done } = await pairWithSite(url);
  await advance(20000);
  expect(opened).not.toHaveBeenCalled();
  expect(screen.queryByText("Open hotel website")).toBeNull();
  done();
});

it("recovers discovery after a longer outage without pairing twice", async () => {
  const api = vi.fn().mockResolvedValueOnce(json({...packet, recovery:true}))
    .mockRejectedValueOnce(Error()).mockRejectedValueOnce(Error()).mockRejectedValueOnce(Error())
    .mockResolvedValueOnce(json(packet));
  vi.stubGlobal("fetch", api);
  await pair();
  await advance(31000);
  expect(screen.getByText("Ready to cast")).toBeTruthy();
  expect(api.mock.calls.filter(c => c[1]?.method === "POST")).toHaveLength(1);
  expect(api.mock.calls[4][0]).toContain("?retry=1");
});

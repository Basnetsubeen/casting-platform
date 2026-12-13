import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getToken, pair } from "../guest/roomTv";
import { useRoomState } from "../guest/useRoomState";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); });

describe("roomTv", () => {
  it("pair stores the token and returns the room", async () => {
    fetchMock.mockResolvedValue(json({ token: "tok", room: "204", label: "TV 1" }));
    await expect(pair("123456")).resolves.toEqual({ room: "204", label: "TV 1" });
    expect(getToken()).toBe("tok");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ code: "123456" });
  });

  it("pair rejects with the server message", async () => {
    fetchMock.mockResolvedValue(json({ message: "The setup code is invalid, used or expired." }, 400));
    await expect(pair("000000")).rejects.toThrow("The setup code is invalid, used or expired.");
    expect(getToken()).toBeNull();
  });

  it("a 401 forgets the token and paired becomes false", async () => {
    localStorage.setItem("roomTvToken", "old");
    fetchMock.mockResolvedValue(json({ message: "Set up this TV." }, 401));
    const { result } = renderHook(() => useRoomState());
    expect(result.current.paired).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetchMock.mock.calls[0][1].headers["X-Room-Tv"]).toBe("old");
    expect(localStorage.getItem("roomTvToken")).toBeNull();
    expect(result.current.paired).toBe(false);
    expect(result.current.state).toBeNull();
  });

  it("unpaired: no fetch at all, then pairing starts polling without a reload", async () => {
    const { result } = renderHook(() => useRoomState());
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.paired).toBe(false);
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith("/api/tv/pair") ? json({ token: "tok", room: "204", label: "TV" })
        : json({ room: "204", now: new Date().toISOString(), occupied: false, stay: null, options: [], requests: [], messages: [], wakeUp: null, survey: null }));
    await act(async () => { await pair("123456"); await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.paired).toBe(true);
    expect(result.current.state?.room).toBe("204");
  });
});

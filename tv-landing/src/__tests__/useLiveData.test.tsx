import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { retryDelay, useLiveData } from "../utils/useLiveData";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Let pending promise callbacks run. */
const flush = () => act(async () => {});

describe("retryDelay", () => {
  it("backs off 2 s, 4 s, 8 s and stops at the refresh interval", () => {
    expect([1, 2, 3, 4, 5, 6].map((n) => retryDelay(n, 30_000))).toEqual([2000, 4000, 8000, 16000, 30000, 30000]);
  });
});

describe("useLiveData", () => {
  it("keeps the last good value while a refresh fails, then recovers", async () => {
    const load = vi.fn().mockResolvedValueOnce("first").mockRejectedValueOnce(new Error("blip")).mockResolvedValue("second");
    const { result } = renderHook(() => useLiveData(load, 10_000, []));
    await flush();
    expect(result.current).toEqual({ data: "first", failing: false });

    await act(() => vi.advanceTimersByTimeAsync(10_000)); // scheduled refresh fails
    expect(result.current).toEqual({ data: "first", failing: true });

    await act(() => vi.advanceTimersByTimeAsync(2000)); // quick retry succeeds
    expect(result.current).toEqual({ data: "second", failing: false });
  });

  it("retries a failing first load with backoff instead of giving up", async () => {
    const load = vi.fn().mockRejectedValue(new Error("down"));
    renderHook(() => useLiveData(load, 60_000, []));
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(load).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(4000));
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("refreshes when the value says so, e.g. when a pairing code expires", async () => {
    const load = vi.fn().mockResolvedValueOnce({ code: "1111" }).mockResolvedValue({ code: "2222" });
    const { result } = renderHook(() => useLiveData(load, 60_000, [], () => 5000));
    await flush();
    expect(result.current.data).toEqual({ code: "1111" });
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(result.current.data).toEqual({ code: "2222" });
  });

  it("does nothing without a loader", async () => {
    const { result } = renderHook(() => useLiveData<string>(null, 1000, []));
    await flush();
    expect(result.current).toEqual({ data: null, failing: false });
  });
});
